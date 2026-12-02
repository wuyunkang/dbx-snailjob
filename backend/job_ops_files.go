package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
)

func executorOperation(c *snailClient, ctx context.Context, api, ns string, p map[string]any) (any, error) {
	if api == "executors.list" {
		q := url.Values{"page": {"1"}, "size": {"20"}}
		for _, k := range []string{"page", "size", "executorInfo", "executorType", "groupName"} {
			if v := p[k]; v != nil {
				q.Set(k, fmt.Sprint(v))
			}
		}
		if g := q.Get("groupName"); g != "" {
			if err := c.checkGroup(ctx, ns, g); err != nil {
				return nil, err
			}
		}
		env, e := c.request(ctx, "GET", "/job/executor/page/list", ns, q, nil)
		if e != nil {
			return nil, e
		}
		items, e := c.snailData(env.Data)
		if e != nil {
			return nil, e
		}
		if env.Total == nil {
			return nil, errors.New("执行器列表缺少总数")
		}
		return snailPage{items, *env.Total}, nil
	}
	id, e := snailID(p, "executorId")
	if e != nil {
		return nil, e
	}
	v, e := jobRequest(c, ctx, ns, "GET", "/job/executor/"+id, nil, nil)
	if e != nil {
		return nil, e
	}
	row, ok := v.(map[string]any)
	if !ok || row["id"] != id || row["namespaceId"] != ns {
		return nil, errors.New("当前命名空间找不到执行器")
	}
	if e = c.checkGroup(ctx, ns, jobFieldString(row, "groupName")); e != nil {
		return nil, e
	}
	if api == "executors.get" {
		return row, nil
	}
	return jobMutation(c, ctx, ns, "DELETE", "/job/executor/ids", []json.Number{json.Number(id)}, false)
}

// 2.0.2 matches imports by bizId, with the legacy numeric id used as a fallback.
// A collision must be visible in the account's own scoped listing before any upsert.
func visibleJobBusinessID(c *snailClient, ctx context.Context, ns, biz string) (bool, error) {
	v, err := jobRequest(c, ctx, ns, "GET", "/job/check-biz-id", url.Values{"bizId": {biz}}, nil)
	if err != nil {
		return false, err
	}
	exists, ok := v.(bool)
	if !ok {
		return false, errors.New("服务未返回业务编号检查结果")
	}
	if !exists {
		return false, nil
	}
	for page := 1; ; page++ {
		q := url.Values{"bizId": {biz}, "page": {strconv.Itoa(page)}, "size": {"100"}}
		env, e := c.request(ctx, "GET", "/job/page/list", ns, q, nil)
		if e != nil {
			return false, e
		}
		var rows []struct {
			BizID string `json:"bizId"`
			Group string `json:"groupName"`
		}
		if json.Unmarshal(env.Data, &rows) != nil || env.Total == nil {
			return false, errors.New("业务编号的查询结果无效")
		}
		for _, r := range rows {
			if r.BizID == biz {
				if e := c.checkGroup(ctx, ns, r.Group); e != nil {
					return false, e
				}
				return true, nil
			}
		}
		if len(rows) == 0 || int64(page)*100 >= *env.Total {
			return false, errors.New("相同业务编号不可在当前分组内更新")
		}
	}
}

func jobFile(c *snailClient, ctx context.Context, api, ns string, p map[string]any) (any, error) {
	if api == "jobs.export" {
		body := map[string]any{}
		group := jobFieldString(p, "groupName")
		if group != "" {
			if e := c.checkGroup(ctx, ns, group); e != nil {
				return nil, e
			}
			body["groupName"] = group
		}
		if raw := p["jobIds"]; raw != nil {
			ids, e := asJobIDs(raw)
			if e != nil {
				return nil, e
			}
			if len(ids) == 0 {
				return nil, errors.New("请选择导出的任务")
			}
			for _, id := range ids {
				if _, e = c.scopedJob(ctx, ns, id.String()); e != nil {
					return nil, e
				}
			}
			body["jobIds"] = ids
		}
		if len(body) == 0 {
			return nil, errors.New("请选择分组或导出的任务")
		}
		raw, err := c.exportFile(ctx, ns, "/job/export", body)
		if err != nil {
			return nil, err
		}
		return c.exportJobSchedules(ctx, ns, raw)
	}
	raw := jobFieldString(p, "fileContent")
	var rows []map[string]any
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	if !json.Valid([]byte(raw)) || dec.Decode(&rows) != nil || len(rows) == 0 || len(rows) > 200 {
		return nil, errors.New("每次导入 1 至 200 个任务的 JSON 数组")
	}
	bizAllowed := c.capabilities()["businessId"].(bool)
	groups, err := c.groups(ctx, ns)
	if err != nil {
		return nil, err
	}
	allowed := map[string]bool{}
	for _, g := range groups {
		allowed[g] = true
	}
	preview := make([]map[string]any, 0, len(rows))
	seen := map[string]bool{}
	converted := false
	for i, row := range rows {
		group := jobFieldString(row, "groupName")
		if !allowed[group] {
			return nil, fmt.Errorf("第 %d 项所属分组不可访问", i+1)
		}
		updated, err := convertImportedJobTimes(row, jobFieldString(p, "sourceTimeZone"))
		if err != nil {
			return nil, fmt.Errorf("第 %d 项：%w", i+1, err)
		}
		converted = converted || updated
		originalID, hadID := row["id"]
		delete(row, "id")
		if _, e := jobDefinition(row, nil, bizAllowed); e != nil {
			return nil, fmt.Errorf("第 %d 项：%w", i+1, e)
		}
		if hadID {
			row["id"] = originalID
		}
		biz := jobFieldString(row, "bizId")
		if biz == "" && originalID != nil {
			id, e := jobNumericID(originalID)
			if e != nil {
				return nil, e
			}
			biz = id.String()
		}
		mode := "新增"
		if bizAllowed && biz != "" {
			if seen[biz] {
				return nil, fmt.Errorf("第 %d 项业务编号重复", i+1)
			}
			seen[biz] = true
			existing, e := visibleJobBusinessID(c, ctx, ns, biz)
			if e != nil {
				return nil, e
			}
			if existing {
				mode = "覆盖"
			}
		}
		preview = append(preview, map[string]any{"jobName": row["jobName"], "groupName": group, "action": mode})
	}
	if api == "jobs.importPreview" {
		return snailPage{preview, int64(len(preview))}, nil
	}
	if converted {
		out, err := json.Marshal(rows)
		if err != nil {
			return nil, err
		}
		raw = string(out)
	}
	return c.importFile(ctx, ns, "/job/import", raw)
}

func convertImportedJobTimes(job map[string]any, zone string) (bool, error) {
	if fmt.Sprint(job["triggerType"]) != "5" {
		return false, nil
	}
	var stored []struct{ Time json.Number }
	if err := json.Unmarshal([]byte(jobFieldString(job, "triggerInterval")), &stored); err != nil || len(stored) == 0 || stored[0].Time == "" {
		return false, nil
	}
	if strings.TrimSpace(zone) == "" || zone == "Local" {
		return false, errors.New("请指定原 SnailJob 服务器的 IANA 时区，例如 Asia/Shanghai")
	}
	location, err := time.LoadLocation(zone)
	if err != nil {
		return false, errors.New("源服务器时区无效，请输入 IANA 时区，例如 Asia/Shanghai")
	}
	dates := make([]string, len(stored))
	for i, point := range stored {
		ms, err := point.Time.Int64()
		if err != nil {
			return false, errors.New("指定时间的毫秒值无效")
		}
		at := time.UnixMilli(ms).In(location)
		if at.Year() < 1 || at.Year() > 9999 {
			return false, errors.New("指定时间超出范围")
		}
		dates[i] = at.Format(time.DateTime)
	}
	raw, err := json.Marshal(dates)
	if err != nil {
		return false, err
	}
	job["triggerInterval"] = string(raw)
	return true, nil
}

func (c *snailClient) exportJobSchedules(ctx context.Context, ns, raw string) (string, error) {
	var rows []map[string]any
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&rows); err != nil {
		return "", err
	}
	changed := false
	for _, row := range rows {
		updated, err := c.restoreJobSchedule(ctx, ns, row)
		if err != nil {
			return "", err
		}
		changed = changed || updated
	}
	if !changed {
		return raw, nil
	}
	out, err := json.Marshal(rows)
	return string(out), err
}

// The detail and export endpoints return internal timestamps in both supported versions.
// The list endpoint renders them in the server's timezone in the input format required by updates.
func (c *snailClient) restoreJobSchedule(ctx context.Context, ns string, job map[string]any) (bool, error) {
	if fmt.Sprint(job["triggerType"]) != "5" {
		return false, nil
	}
	var times []string
	if json.Unmarshal([]byte(jobFieldString(job, "triggerInterval")), &times) == nil && len(times) > 0 {
		return false, nil
	}
	id, err := jobNumericID(job["id"])
	if err != nil {
		return false, err
	}
	q := url.Values{"size": {"100"}, "groupName": {jobFieldString(job, "groupName")}, "jobName": {jobFieldString(job, "jobName")}}
	for page := 1; ; page++ {
		q.Set("page", strconv.Itoa(page))
		env, err := c.request(ctx, "GET", "/job/page/list", ns, q, nil)
		if err != nil {
			return false, err
		}
		var rows []struct {
			ID              json.Number
			TriggerInterval string
		}
		if err := json.Unmarshal(env.Data, &rows); err != nil {
			return false, err
		}
		for _, row := range rows {
			if row.ID == id {
				if json.Unmarshal([]byte(row.TriggerInterval), &times) != nil || len(times) == 0 {
					return false, errors.New("SnailJob 未返回可编辑的指定时间")
				}
				job["triggerInterval"] = row.TriggerInterval
				return true, nil
			}
		}
		if len(rows) < 100 || (env.Total != nil && int64(page)*100 >= *env.Total) {
			return false, errors.New("当前分组找不到指定时间任务")
		}
	}
}
