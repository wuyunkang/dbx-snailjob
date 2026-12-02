package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

type snailPage struct {
	Items any   `json:"items"`
	Total int64 `json:"total"`
}

func (c *snailClient) Call(ctx context.Context, method string, params map[string]any) (any, error) {
	if c.token == "" {
		return nil, errors.New("请先连接 SnailJob")
	}
	if method == "namespaces.list" {
		if selected, _ := params["namespaceId"].(string); selected != "" {
			for _, n := range c.namespaces {
				if n.ID == selected {
					return snailPage{[]snailNamespace{n}, 1}, nil
				}
			}
			return nil, errors.New("请选择当前账号可访问的命名空间")
		}
		return snailPage{c.namespaces, int64(len(c.namespaces))}, nil
	}
	ns, _ := params["namespaceId"].(string)
	permitted := false
	for _, item := range c.namespaces {
		if item.ID == ns {
			permitted = true
			break
		}
	}
	if !permitted {
		return nil, errors.New("请选择当前账号可访问的命名空间")
	}
	if route, known := domainRoutes[method]; known {
		if route.access != "read" && c.readOnly {
			return nil, errors.New("当前连接为只读")
		}
		return route.handle(c, ctx, method, ns, params)
	}
	switch method {
	case "groups.list":
		groups, err := c.groups(ctx, ns)
		return snailPage{groups, int64(len(groups))}, err
	case "jobs.list", "batches.list", "tasks.list":
		return c.page(ctx, ns, method, params)
	case "jobs.get", "jobs.setStatus", "jobs.trigger":
		if method != "jobs.get" && c.readOnly {
			return nil, errors.New("此连接为只读，无法修改或执行任务")
		}
		id, err := snailID(params, "jobId")
		if err != nil {
			return nil, err
		}
		job, err := c.scopedJob(ctx, ns, id)
		if err != nil {
			return nil, err
		}
		if method == "jobs.get" {
			_, err = c.restoreJobSchedule(ctx, ns, job)
			return job, err
		}
		body := map[string]any{}
		verb, path := "POST", "/job/trigger"
		if method == "jobs.setStatus" {
			status, err := snailInteger(params["status"], 0, 1)
			if err != nil {
				return nil, errors.New("任务状态必须为 0 或 1")
			}
			verb, path = "PUT", "/job/status"
			body["id"], body["status"] = json.Number(id), status
		} else {
			body["jobId"] = json.Number(id)
			if v, ok := params["tmpArgsStr"]; ok {
				args, ok := v.(string)
				if !ok {
					return nil, errors.New("临时任务参数必须为文本")
				}
				if args != "" {
					body["tmpArgsStr"] = args
				}
			}
		}
		response, err := c.request(ctx, verb, path, ns, nil, body)
		if err != nil {
			return nil, err
		}
		var success bool
		if json.Unmarshal(response.Data, &success) != nil || string(response.Data) == "null" {
			return nil, unconfirmedSnailRequest(path, errors.New("服务端回执格式无效"))
		}
		if !success {
			return nil, errors.New("SnailJob 未接受此操作，请查看任务状态")
		}
		return true, nil
	default:
		return nil, errors.New("不支持此 SnailJob 操作")
	}
}

func snailID(params map[string]any, key string) (string, error) {
	text, ok := params[key].(string)
	id, err := strconv.ParseInt(text, 10, 64)
	if !ok || err != nil || id <= 0 || strconv.FormatInt(id, 10) != text {
		return "", fmt.Errorf("%s 必须是有效的十进制 ID 字符串", key)
	}
	return text, nil
}

func snailInteger(value any, min, max int) (int, error) {
	v, err := strconv.Atoi(fmt.Sprint(value))
	if err != nil || v < min || v > max {
		return 0, errors.New("参数超出可选范围")
	}
	return v, nil
}

func (c *snailClient) groups(ctx context.Context, ns string) ([]string, error) {
	response, err := c.request(ctx, "GET", "/group/all/group-name/list", ns, nil, nil)
	if err != nil {
		return nil, err
	}
	result := []string{}
	if json.Unmarshal(response.Data, &result) != nil || result == nil {
		return nil, errors.New("SnailJob 未返回有效的分组列表")
	}
	return result, nil
}

func (c *snailClient) checkGroup(ctx context.Context, ns, group string) error {
	names, err := c.groups(ctx, ns)
	if err != nil {
		return err
	}
	for _, name := range names {
		if name == group {
			return nil
		}
	}
	return errors.New("当前账号无权访问此分组")
}

// SnailJob 2.0.2's direct ID endpoints do not scope their underlying ID lookup.
// Verify the selected namespace and group through its scoped Web APIs first.
func (c *snailClient) scopedJob(ctx context.Context, ns, id string) (map[string]any, error) {
	scope, err := c.request(ctx, "GET", "/job/job-name/list", ns, url.Values{"jobId": {id}}, nil)
	if err != nil {
		return nil, err
	}
	lookup, err := c.snailData(scope.Data)
	if err != nil {
		return nil, err
	}
	rows, _ := lookup.([]any)
	matches := false
	for _, row := range rows {
		job, _ := row.(map[string]any)
		if job["id"] == id {
			matches = true
			break
		}
	}
	if !matches {
		return nil, errors.New("在当前命名空间找不到此任务")
	}
	response, err := c.request(ctx, "GET", "/job/"+id, ns, nil, nil)
	if err != nil {
		return nil, err
	}
	value, err := c.snailData(response.Data)
	if err != nil {
		return nil, err
	}
	job, ok := value.(map[string]any)
	if !ok || job["id"] != id {
		return nil, errors.New("SnailJob 返回的任务与请求不符")
	}
	group, _ := job["groupName"].(string)
	if err = c.checkGroup(ctx, ns, group); err != nil {
		return nil, err
	}
	return job, nil
}

// Historical batches may outlive their job definition. The 2.0.2 batch list
// applies namespace/group permissions and orders batch IDs descending. Locate
// the exact batch in that list before opening its execution items.
func (c *snailClient) checkBatch(ctx context.Context, ns, jobID, batchID string) error {
	const size int64 = 100
	target, _ := strconv.ParseInt(batchID, 10, 64)
	low, high, page := int64(1), int64(1), int64(1)
	for low <= high {
		query := url.Values{"page": {strconv.FormatInt(page, 10)}, "size": {"100"}, "jobId": {jobID}}
		resp, err := c.request(ctx, "GET", "/job/batch/list", ns, query, nil)
		if err != nil {
			return err
		}
		var rows []struct {
			ID    json.Number `json:"id"`
			JobID json.Number `json:"jobId"`
		}
		if json.Unmarshal(resp.Data, &rows) != nil || resp.Total == nil {
			return errors.New("SnailJob 未返回有效的批次列表")
		}
		if len(rows) == 0 || *resp.Total <= 0 {
			break
		}
		if page == 1 {
			high = (*resp.Total-1)/size + 1
		}
		for _, row := range rows {
			if row.ID.String() == batchID && row.JobID.String() == jobID {
				return nil
			}
		}
		first, errFirst := rows[0].ID.Int64()
		last, errLast := rows[len(rows)-1].ID.Int64()
		if errFirst != nil || errLast != nil || first < last {
			return errors.New("SnailJob 返回的批次顺序无效")
		}
		switch {
		case target > first:
			high = page - 1
		case target < last:
			low = page + 1
		default:
			return errors.New("当前命名空间的任务下找不到此批次")
		}
		page = low + (high-low)/2
	}
	return errors.New("当前命名空间的任务下找不到此批次")
}

func (c *snailClient) page(ctx context.Context, ns, method string, p map[string]any) (snailPage, error) {
	query := url.Values{"page": {"1"}, "size": {"20"}}
	empty := snailPage{}
	for _, key := range []string{"page", "size"} {
		if v := p[key]; v != nil {
			max := 2147483647
			if key == "size" {
				max = 100
			}
			n, err := snailInteger(v, 1, max)
			if err != nil {
				return empty, fmt.Errorf("%s 应在 1 到 %d 之间", key, max)
			}
			query.Set(key, strconv.Itoa(n))
		}
	}
	if group, _ := p["groupName"].(string); group != "" {
		if err := c.checkGroup(ctx, ns, group); err != nil {
			return empty, err
		}
		query.Set("groupName", group)
	}
	route, statusKey, statusMin, statusMax := "/job/page/list", "jobStatus", 0, 1
	switch method {
	case "jobs.list":
		if name, _ := p["jobName"].(string); strings.TrimSpace(name) != "" {
			query.Set("jobName", strings.TrimSpace(name))
		}
	case "batches.list":
		route, statusKey, statusMin, statusMax = "/job/batch/list", "taskBatchStatus", 1, 6
		if p["jobId"] != nil && p["jobId"] != "" {
			id, err := snailID(p, "jobId")
			if err != nil {
				return empty, err
			}
			query.Set("jobId", id)
		}
	case "tasks.list":
		route, statusKey, statusMin, statusMax = "/job/task/list", "taskStatus", 2, 6
		id, err := snailID(p, "jobId")
		if err != nil {
			return empty, err
		}
		batch, err := snailID(p, "taskBatchId")
		if err != nil {
			return empty, err
		}
		if err = c.checkBatch(ctx, ns, id, batch); err != nil {
			return empty, err
		}
		query.Set("jobId", id)
		query.Set("taskBatchId", batch)
	}
	if v := p[statusKey]; v != nil {
		status, err := snailInteger(v, statusMin, statusMax)
		if err != nil {
			return empty, fmt.Errorf("%s 无效", statusKey)
		}
		query.Set(statusKey, strconv.Itoa(status))
	}
	response, err := c.request(ctx, "GET", route, ns, query, nil)
	if err != nil {
		return empty, err
	}
	data, err := c.snailData(response.Data)
	if err != nil {
		return empty, err
	}
	items, ok := data.([]any)
	if !ok || response.Total == nil || *response.Total < 0 {
		return empty, errors.New("SnailJob 未返回有效的分页数据")
	}
	return snailPage{items, *response.Total}, nil
}
