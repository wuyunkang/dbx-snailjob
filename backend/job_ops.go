package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

func init() {
	registerDomain([]operation{
		{"create_job", "snail/createJob", "jobs.create", "write", "在指定组创建任务，默认停用。", "", "definition confirmed"},
		{"update_job", "snail/updateJob", "jobs.update", "write", "按 ID 更新指定任务配置，未提供的字段保留。", "", "jobId definition confirmed"},
		{"delete_job", "snail/deleteJob", "jobs.remove", "full", "删除指定的任务。", "", "jobId confirmed"},
		{"preview_cron", "snail/cron", "jobs.cron", "read", "计算 Cron 表达式的后续触发时间。", "", "cron"},
		{"check_job_biz_id", "snail/jobBizId", "jobs.biz", "read", "检查业务编号是否已被其他任务使用。", "jobId", "bizId"},
		{"list_executors", "snail/executors", "executors.list", "read", "分页查询当前命名空间的已注册执行器。", "groupName executorInfo executorType page size", ""},
		{"get_executor", "snail/executor", "executors.get", "read", "查询选定执行器及其注册信息。", "", "executorId"},
		{"delete_executor", "snail/deleteExecutor", "executors.remove", "full", "删除选定执行器的注册记录。", "", "executorId confirmed"},
		{"get_job_batch", "snail/batch", "batches.get", "read", "读取任务批次详情。", "", "jobId taskBatchId"},
		{"get_task_tree", "snail/taskTree", "tasks.tree", "read", "读取任务批次的执行树，可指定父节点。", "parentTaskId workflowId workflowBatchId nodeId", "jobId taskBatchId"},
		{"control_job_batch", "snail/batchControl", "batches.control", "full", "停止或重新执行一个批次。操作为 stop 或 retry。", "", "jobId taskBatchId batchAction confirmed"},
		{"delete_job_batch", "snail/deleteBatch", "batches.remove", "full", "删除指定任务的单个批次。", "", "jobId taskBatchId confirmed"},
		{"export_jobs", "snail/exportJobs", "jobs.export", "read", "以官方文件格式导出所选任务或单个分组的任务。", "jobIds groupName", ""},
		{"import_jobs", "snail/importJobs", "jobs.import", "full", "导入官方 JSON 任务文件。旧文件的指定时间含毫秒对象时需提供源时区。2.0.2 会覆盖匹配业务编号的任务，操作前需核对文件。", "sourceTimeZone", "fileContent confirmed"},
		{"", "snail/previewJobImport", "jobs.importPreview", "read", "检查导入文件及各任务分组。", "sourceTimeZone", "fileContent"},
	}, map[string]fieldRule{
		"definition": {"object", "任务定义；创建时填写 groupName、jobName、executorInfo 和 triggerInterval。", 1, 64},
		"cron":       {"string", "Cron 表达式。", 1, 256}, "bizId": {"string", "任务业务编号。", 1, 256},
		"executorInfo": {"string", "执行器名称关键词。", 1, 256}, "executorType": {"string", "执行器类型。", 1, 32},
		"executorId": {"id", "执行器 ID。", 1, 19}, "parentTaskId": {"id", "父执行项 ID。", 1, 19},
		"batchAction": {"string", "stop 或 retry。", 4, 5}, "jobIds": {"ids", "任务 ID 列表。", 1, 200},
		"fileContent":    {"string", "官方格式的 JSON 文件文本。", 2, configFileLimit},
		"sourceTimeZone": {"string", "旧文件中指定时间的源 SnailJob 服务器 IANA 时区，如 Asia/Shanghai。", 1, 128},
	}, jobOperation)
}

var jobVersionPattern = regexp.MustCompile(`(?i)^v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:[-+].*)?$`)

func hasJobBusinessID(v string) bool {
	m := jobVersionPattern.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return false
	}
	major, _ := strconv.Atoi(m[1])
	minor, _ := strconv.Atoi(m[2])
	patch, _ := strconv.Atoi(m[3])
	return major > 2 || major == 2 && (minor > 0 || patch >= 2)
}
func (c *snailClient) capabilities() map[string]any {
	c.versionOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		ns := ""
		if len(c.namespaces) > 0 {
			ns = c.namespaces[0].ID
		}
		env, e := c.request(ctx, "GET", "/system/version", ns, nil, nil)
		if e == nil {
			_ = json.Unmarshal(env.Data, &c.serverVersion)
		}
	})
	return map[string]any{"serverVersion": c.serverVersion, "businessId": hasJobBusinessID(c.serverVersion)}
}
func jobFieldString(m map[string]any, key string) string { v, _ := m[key].(string); return v }

var jobDefaults = map[string]any{"jobStatus": 0, "routeKey": 4, "executorType": 1, "triggerType": 2, "blockStrategy": 1, "executorTimeout": 60, "maxRetryTimes": 0, "retryInterval": 1, "taskType": 1, "parallelNum": 1, "argsType": 1}
var jobNumberBounds = map[string][2]int{"jobStatus": {0, 1}, "routeKey": {1, 6}, "executorType": {1, 3}, "triggerType": {2, 99}, "blockStrategy": {1, 4}, "executorTimeout": {1, 2147483647}, "maxRetryTimes": {0, 2147483647}, "retryInterval": {0, 2147483647}, "taskType": {1, 5}, "parallelNum": {1, 2147483647}, "argsType": {1, 2}}

const jobTextKeys = "groupName jobName executorInfo triggerInterval argsStr description labels bizId"

func jobDefinition(input, old map[string]any, bizAllowed bool) (map[string]any, error) {
	out := map[string]any{}
	for k, v := range jobDefaults {
		out[k] = v
	}
	textAndIDs := strings.Fields(jobTextKeys + " ownerId notifyIds")
	for _, k := range textAndIDs {
		if v := old[k]; v != nil {
			out[k] = v
		}
	}
	for k := range jobDefaults {
		if v := old[k]; v != nil {
			out[k] = v
		}
	}
	for k, v := range input {
		if _, ok := jobDefaults[k]; !ok && !slices.Contains(textAndIDs, k) {
			return nil, fmt.Errorf("不支持的任务字段 %s", k)
		}
		out[k] = v
	}
	for _, k := range strings.Fields(jobTextKeys) {
		if v := out[k]; v != nil {
			if _, ok := v.(string); !ok {
				return nil, fmt.Errorf("%s 需要文本", k)
			}
		}
	}
	for _, k := range []string{"groupName", "jobName", "executorInfo"} {
		if strings.TrimSpace(jobFieldString(out, k)) == "" {
			return nil, fmt.Errorf("请填写 %s", k)
		}
	}
	if !bizAllowed {
		if b := jobFieldString(input, "bizId"); b != "" {
			return nil, errors.New("此版本不支持任务业务编号")
		}
		delete(out, "bizId")
	}
	for k, b := range jobNumberBounds {
		n, e := snailInteger(out[k], b[0], b[1])
		if e != nil {
			return nil, fmt.Errorf("任务配置 %s 无效", k)
		}
		out[k] = n
	}
	switch out["triggerType"] {
	case 2:
		if _, e := snailInteger(out["triggerInterval"], 1, 2147483647); e != nil {
			return nil, errors.New("固定间隔必须为正整数秒")
		}
	case 3:
		if strings.TrimSpace(jobFieldString(out, "triggerInterval")) == "" {
			return nil, errors.New("请填写 Cron 表达式")
		}
	case 5:
		var times []string
		if json.Unmarshal([]byte(jobFieldString(out, "triggerInterval")), &times) != nil || len(times) == 0 {
			return nil, errors.New("指定时间须为日期时间字符串数组")
		}
		for _, value := range times {
			if _, err := time.Parse(time.DateTime, value); err != nil {
				return nil, errors.New("指定时间的格式应为 YYYY-MM-DD HH:mm:ss")
			}
		}
	case 99:
		if out["triggerInterval"] == nil {
			out["triggerInterval"] = ""
		}
	default:
		return nil, errors.New("调度类型无效")
	}
	if v := out["ownerId"]; v != nil && v != "" {
		id, e := jobNumericID(v)
		if e != nil {
			return nil, e
		}
		out["ownerId"] = id
	} else {
		delete(out, "ownerId")
	}
	if v := out["notifyIds"]; v != nil {
		ids, e := asJobIDs(v)
		if e != nil {
			return nil, e
		}
		out["notifyIds"] = ids
	}
	return out, nil
}

func jobNumericID(v any) (json.Number, error) {
	switch s := v.(type) {
	case json.Number:
		v = s.String()
	case string:
	default:
		return "", errors.New("ID 必须为十进制字符串")
	}
	id := v.(string)
	i, e := strconv.ParseInt(id, 10, 64)
	if e != nil || i <= 0 || strconv.FormatInt(i, 10) != id {
		return "", errors.New("ID 无效")
	}
	return json.Number(id), nil
}
func asJobIDs(v any) ([]json.Number, error) {
	var values []any
	switch ids := v.(type) {
	case []any:
		values = ids
	case []string:
		for _, id := range ids {
			values = append(values, id)
		}
	default:
		return nil, errors.New("请提供 ID 数组")
	}
	out := make([]json.Number, 0, len(values))
	for _, v := range values {
		id, e := jobNumericID(v)
		if e != nil {
			return nil, e
		}
		out = append(out, id)
	}
	return out, nil
}
func jobRequest(c *snailClient, ctx context.Context, ns, method, path string, query url.Values, body any) (any, error) {
	env, e := c.request(ctx, method, path, ns, query, body)
	if e != nil {
		return nil, e
	}
	return c.snailData(env.Data)
}

func jobOperation(c *snailClient, ctx context.Context, api, ns string, p map[string]any) (any, error) {
	for _, write := range []string{"jobs.create", "jobs.update", "jobs.remove", "jobs.import", "executors.remove", "batches.control", "batches.stop", "batches.remove"} {
		if write == api && c.readOnly {
			return nil, errors.New("连接为只读")
		}
	}
	switch api {
	case "jobs.cron":
		return jobRequest(c, ctx, ns, "GET", "/job/cron", url.Values{"cron": {jobFieldString(p, "cron")}}, nil)
	case "jobs.biz":
		if !c.capabilities()["businessId"].(bool) {
			return nil, errors.New("当前版本不支持业务编号")
		}
		q := url.Values{"bizId": {jobFieldString(p, "bizId")}}
		if id := jobFieldString(p, "jobId"); id != "" {
			if _, e := c.scopedJob(ctx, ns, id); e != nil {
				return nil, e
			}
			q.Set("id", id)
		}
		return jobRequest(c, ctx, ns, "GET", "/job/check-biz-id", q, nil)
	case "jobs.create", "jobs.update", "jobs.remove":
		var old map[string]any
		var id string
		var err error
		if api != "jobs.create" {
			id, err = snailID(p, "jobId")
			if err != nil {
				return nil, err
			}
			old, err = c.scopedJob(ctx, ns, id)
			if err != nil {
				return nil, err
			}
		}
		if api == "jobs.remove" {
			return jobMutation(c, ctx, ns, "DELETE", "/job/ids", []json.Number{json.Number(id)}, false)
		}
		data, ok := p["definition"].(map[string]any)
		if !ok {
			return nil, errors.New("任务定义无效")
		}
		if api == "jobs.update" && data["triggerInterval"] == nil {
			if _, err = c.restoreJobSchedule(ctx, ns, old); err != nil {
				return nil, err
			}
		}
		out, e := jobDefinition(data, old, c.capabilities()["businessId"].(bool))
		if e != nil {
			return nil, e
		}
		if e = c.checkGroup(ctx, ns, jobFieldString(out, "groupName")); e != nil {
			return nil, e
		}
		if api == "jobs.create" {
			return jobMutation(c, ctx, ns, "POST", "/job", out, true)
		}
		out["id"] = json.Number(id)
		return jobMutation(c, ctx, ns, "PUT", "/job", out, false)
	case "executors.list", "executors.get", "executors.remove":
		return executorOperation(c, ctx, api, ns, p)
	case "jobs.export", "jobs.import", "jobs.importPreview":
		return jobFile(c, ctx, api, ns, p)
	case "batches.get", "tasks.tree", "batches.control", "batches.stop", "batches.remove":
		jobID, e := snailID(p, "jobId")
		if e != nil {
			return nil, e
		}
		batchID, e := snailID(p, "taskBatchId")
		if e != nil {
			return nil, e
		}
		if e = jobBatchScope(c, ctx, ns, p, jobID, batchID); e != nil {
			return nil, e
		}
		if api == "batches.get" {
			return jobRequest(c, ctx, ns, "GET", "/job/batch/"+batchID, nil, nil)
		}
		if api == "tasks.tree" {
			parent := jobFieldString(p, "parentTaskId")
			if parent == "" {
				parent = "0"
			}
			return jobRequest(c, ctx, ns, "GET", "/job/task/tree/list", url.Values{"jobId": {jobID}, "taskBatchId": {batchID}, "parentId": {parent}}, nil)
		}
		if api == "batches.remove" {
			return jobMutation(c, ctx, ns, "DELETE", "/job/batch/ids", []json.Number{json.Number(batchID)}, false)
		}
		action := jobFieldString(p, "batchAction")
		if api == "batches.stop" {
			action = "stop"
		}
		if action != "stop" && action != "retry" {
			return nil, errors.New("请选择停止或重试")
		}
		return jobMutation(c, ctx, ns, "POST", "/job/batch/"+action+"/"+batchID, nil, false)
	}
	return nil, errors.New("未知任务操作")
}
func jobBatchScope(c *snailClient, ctx context.Context, ns string, p map[string]any, job, batch string) error {
	if p["workflowId"] != nil || p["workflowBatchId"] != nil || p["nodeId"] != nil {
		for _, key := range []string{"workflowId", "workflowBatchId", "nodeId"} {
			if _, e := snailID(p, key); e != nil {
				return e
			}
		}
		return c.checkWorkflowJobBatch(ctx, ns, jobFieldString(p, "workflowId"), jobFieldString(p, "workflowBatchId"), jobFieldString(p, "nodeId"), job, batch)
	}
	return c.checkBatch(ctx, ns, job, batch)
}
func jobMutation(c *snailClient, ctx context.Context, ns, method, path string, body any, creates bool) (any, error) {
	env, err := c.request(ctx, method, path, ns, nil, body)
	if err != nil {
		return nil, fmt.Errorf("%w；请刷新核对后决定是否重试", err)
	}
	if creates {
		var n json.Number
		if json.Unmarshal(env.Data, &n) == nil {
			if id, e := jobNumericID(n); e == nil {
				return id.String(), nil
			}
		}
	} else if strings.TrimSpace(string(env.Data)) == "true" {
		return true, nil
	}
	return nil, errors.New("服务端未确认操作，请刷新核对")
}
