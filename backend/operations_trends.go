package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"sync"
	"time"
)

type opsTrendPoint struct {
	Time      string `json:"time"`
	Total     int64  `json:"total"`
	Waiting   int64  `json:"waiting"`
	Running   int64  `json:"running"`
	Success   int64  `json:"success"`
	Failed    int64  `json:"failed"`
	Stopped   int64  `json:"stopped"`
	Cancelled int64  `json:"cancelled"`
}

type opsInterval struct {
	start, end time.Time
	label      string
}

func opsIntervals(period string, now time.Time) []opsInterval {
	y, m, d := now.Date()
	midnight := time.Date(y, m, d, 0, 0, 0, 0, now.Location())
	start, count, unit, layout := midnight, 7, "day", "2006-01-02"
	switch period {
	case "DAY":
		count, unit, layout = 24, "hour", "15:04"
	case "WEEK":
		start = midnight.AddDate(0, 0, -6)
	case "MONTH":
		start = midnight.AddDate(0, 0, -29)
		count = 30
	case "YEAR":
		start = time.Date(y, 1, 1, 0, 0, 0, 0, now.Location())
		count, unit, layout = 12, "month", "2006-01"
	}
	slots := make([]opsInterval, 0, count)
	for i := 0; i < count; i++ {
		next := start.AddDate(0, 0, 1)
		if unit == "hour" {
			next = start.Add(time.Hour)
		} else if unit == "month" {
			next = start.AddDate(0, 1, 0)
		}
		slots = append(slots, opsInterval{start, next, start.Format(layout)})
		start = next
	}
	return slots
}

// Affected consoles fail in the group ranking query. Read execution-record
// counts within the exact same group, and identify that different metric.
func opsExecutionTrend(ctx context.Context, c *snailClient, ns, group, period string) (any, error) {
	intervals := opsIntervals(period, time.Now())
	points := make([]opsTrendPoint, len(intervals))
	work, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	var firstErr error
	var once sync.Once
	indexes := make(chan int, len(intervals))
	for i := range intervals {
		indexes <- i
	}
	close(indexes)
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range indexes {
				if work.Err() != nil {
					return
				}
				p, e := opsExecutionPoint(work, c, ns, group, intervals[idx])
				if e != nil {
					once.Do(func() { firstErr = e; cancel() })
					return
				}
				points[idx] = p
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return map[string]any{"metric": "retryExecutions", "groupName": group, "points": points, "start": intervals[0].start.Format("2006-01-02 15:04"), "end": intervals[len(intervals)-1].end.Add(-time.Second).Format("2006-01-02 15:04")}, nil
}

func opsExecutionPoint(ctx context.Context, c *snailClient, ns, group string, slot opsInterval) (opsTrendPoint, error) {
	point := opsTrendPoint{Time: slot.label}
	const layout = "2006-01-02T15:04:05.999999"
	q := url.Values{"groupName": {group}, "size": {"100"}, "page": {"1"}, "datetimeRange": {slot.start.Format(layout), slot.end.Add(-time.Microsecond).Format(layout)}}
	read := func() (snailEnvelope, error) {
		v, e := c.request(ctx, "GET", "/retry-task/list", ns, q, nil)
		if e == nil && v.Total == nil {
			e = errors.New("执行记录响应缺少总数")
		}
		return v, e
	}
	first, e := read()
	if e != nil {
		return point, e
	}
	point.Total = *first.Total
	byStatus := []*int64{nil, &point.Waiting, &point.Running, &point.Success, &point.Failed, &point.Stopped, &point.Cancelled}
	if point.Total <= 100 {
		var rows []struct {
			Group  string `json:"groupName"`
			Status int    `json:"taskStatus"`
		}
		if json.Unmarshal(first.Data, &rows) != nil || int64(len(rows)) != point.Total {
			return point, errors.New("执行记录与统计总数不一致，请刷新")
		}
		for _, r := range rows {
			if r.Group != group {
				return point, errors.New("执行记录范围不一致")
			}
			if r.Status > 0 && r.Status < len(byStatus) {
				*byStatus[r.Status]++
			}
		}
		return point, nil
	}
	// Dense intervals use server-side filtered totals rather than transferring
	// thousands of full execution records into the workbench.
	q.Set("size", "1")
	for status := 1; status < len(byStatus); status++ {
		q.Set("taskStatus", string(rune('0'+status)))
		v, e := read()
		if e != nil {
			return point, e
		}
		*byStatus[status] = *v.Total
	}
	return point, nil
}
