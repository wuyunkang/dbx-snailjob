package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Discovery, workbench and agent dispatch use the same operation contracts.
type operation struct {
	tool, rpc, api, access, description string
	optional, required                  string
}

var operations = []operation{
	{"list_namespaces", "snail/namespaces", "namespaces.list", "read", "列出当前账号有权访问的命名空间及其 ID。", "", ""},
	{"list_groups", "snail/groups", "groups.list", "read", "列出所选命名空间中的任务组。", "", ""},
	{"list_jobs", "snail/jobs", "jobs.list", "read", "按任务名称、组和启停状态分页查询任务。", "page size jobName groupName jobStatus", ""},
	{"get_job", "snail/job", "jobs.get", "read", "使用任务 ID 查询调度配置与执行器详情。", "", "id"},
	{"list_runs", "snail/runs", "batches.list", "read", "分页查询执行批次，可按任务、组和执行状态筛选。", "page size jobId groupName taskBatchStatus", ""},
	{"list_tasks", "snail/tasks", "tasks.list", "read", "查看指定任务、批次下各执行项的状态及返回消息。", "page size", "jobId taskBatchId"},
	{"set_job_status", "snail/status", "jobs.setStatus", "write", "启用或停用指定任务的后续调度。须先向用户确认目标任务和状态。", "", "id status confirmed"},
	{"trigger_job", "snail/trigger", "jobs.trigger", "full", "立即触发一次指定任务。须先取得用户确认，结果不明确时查询执行记录。", "tmpArgsStr", "id confirmed"},
}

func operationFor(name string, byTool bool) (operation, bool) {
	for _, op := range operations {
		if (byTool && name != "" && name == op.tool) || (!byTool && name == op.rpc) {
			return op, true
		}
	}
	return operation{}, false
}

type fieldRule struct {
	kind, desc string
	min, max   int
}

var fieldRules = map[string]fieldRule{
	"connectionId":    {"string", "由 DBX 绑定的连接 ID。", 1, 256},
	"namespaceId":     {"string", "命名空间 ID。省略时使用连接中配置的命名空间。", 0, 256},
	"id":              {"id", "任务 ID，使用十进制字符串。", 1, 19},
	"jobId":           {"id", "任务 ID，使用十进制字符串。", 1, 19},
	"taskBatchId":     {"id", "执行批次 ID，使用十进制字符串。", 1, 19},
	"page":            {"integer", "页码，从 1 开始。", 1, 1000000},
	"size":            {"integer", "每页记录数。", 1, 100},
	"groupName":       {"string", "任务组名称。", 1, 256},
	"jobName":         {"string", "任务名称关键词。", 1, 256},
	"jobStatus":       {"integer", "任务状态，0 停用，1 启用。", 0, 1},
	"status":          {"integer", "目标状态，0 停用，1 启用。", 0, 1},
	"taskBatchStatus": {"integer", "执行状态，1 等待，2 运行中，3 成功，4 失败，5 停止，6 取消。", 1, 6},
	"tmpArgsStr":      {"string", "此次执行使用的临时参数。", 0, 65536},
	"confirmed":       {"boolean", "用户已明确确认本次操作。", 0, 0},
}

func (r fieldRule) schema() map[string]any {
	s := map[string]any{"type": r.kind, "description": r.desc}
	switch r.kind {
	case "ids":
		s["type"] = "array"
		s["items"] = fieldRules["id"].schema()
		s["minItems"], s["maxItems"] = r.min, r.max
	case "id":
		s["type"] = "string"
		s["pattern"] = "^[1-9][0-9]{0,18}$"
		fallthrough
	case "string":
		s["minLength"] = r.min
		s["maxLength"] = r.max
	case "integer":
		s["minimum"] = r.min
		s["maximum"] = r.max
	}
	return s
}

func (r fieldRule) accepts(value any) bool {
	switch r.kind {
	case "object":
		obj, ok := value.(map[string]any)
		return ok && (r.max == 0 || len(obj) <= r.max) && len(obj) >= r.min
	case "ids":
		values, ok := value.([]any)
		if !ok || len(values) < r.min || len(values) > r.max {
			return false
		}
		for _, item := range values {
			if !fieldRules["id"].accepts(item) {
				return false
			}
		}
		return true
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "integer":
		if v, ok := value.(json.Number); ok {
			n, err := v.Int64()
			return err == nil && n >= int64(r.min) && n <= int64(r.max)
		}
		n, ok := value.(float64)
		return ok && n == math.Trunc(n) && n >= float64(r.min) && n <= float64(r.max)
	case "id":
		s, ok := value.(string)
		if !ok || s == "" || s[0] < '1' || s[0] > '9' {
			return false
		}
		_, err := strconv.ParseInt(s, 10, 64)
		return err == nil
	case "string":
		s, ok := value.(string)
		n := utf8.RuneCountInString(s)
		return ok && n >= r.min && n <= r.max
	}
	return false
}

func (op operation) fields() map[string]fieldRule {
	rules := map[string]fieldRule{"connectionId": fieldRules["connectionId"], "namespaceId": fieldRules["namespaceId"]}
	for _, key := range strings.Fields(op.optional + " " + op.required) {
		if rule, ok := domainRoutes[op.api].fields[key]; ok {
			rules[key] = rule
		} else {
			rules[key] = fieldRules[key]
		}
	}
	return rules
}

func (op operation) prepare(args map[string]any, info sessionInfo) (map[string]any, error) {
	params := map[string]any{}
	rules := op.fields()
	for key, value := range args {
		rule, ok := rules[key]
		if !ok {
			return nil, fmt.Errorf("不支持参数 %s", key)
		}
		if !rule.accepts(value) {
			return nil, fmt.Errorf("参数 %s 格式或取值无效", key)
		}
		switch key {
		case "connectionId", "confirmed": // DBX-only fields.
		case "id":
			switch op.api {
			case "jobs.get", "jobs.setStatus", "jobs.trigger":
				params["jobId"] = value
			default:
				params["id"] = value
			}
		default:
			params[key] = value
		}
	}
	for _, key := range strings.Fields(op.required) {
		if _, ok := args[key]; !ok {
			return nil, fmt.Errorf("缺少参数 %s", key)
		}
	}
	if op.access != "read" {
		if info.readOnly {
			return nil, errors.New("当前连接为只读，不能修改或执行任务")
		}
		if args["confirmed"] != true {
			return nil, errors.New("请先确认本次操作")
		}
	}
	if op.api == "namespaces.list" {
		if ns, _ := params["namespaceId"].(string); ns == "" {
			delete(params, "namespaceId")
		}
	} else {
		ns, _ := params["namespaceId"].(string)
		if strings.TrimSpace(ns) == "" {
			ns = info.namespaceID
		}
		if strings.TrimSpace(ns) == "" {
			return nil, errors.New("请选择命名空间，可通过 list_namespaces 获取 ID")
		}
		params["namespaceId"] = ns
	}
	return params, nil
}

func discoverTools() map[string]any {
	tools := make([]map[string]any, 0, len(operations))
	for _, op := range operations {
		if op.tool == "" {
			continue
		}
		props := map[string]any{}
		for key, r := range op.fields() {
			props[key] = toolProperty(op, key, r)
		}
		required := strings.Fields(op.required)
		if required == nil {
			required = []string{}
		}
		schema := map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
		hints := map[string]any{"readOnlyHint": op.access == "read", "destructiveHint": op.access == "full", "idempotentHint": op.access == "read", "openWorldHint": true}
		tools = append(tools, map[string]any{"name": op.tool, "description": op.description, "inputSchema": schema, "annotations": hints})
	}
	return map[string]any{"tools": tools}
}

type toolCall struct {
	Tool      string         `json:"tool"`
	Arguments map[string]any `json:"arguments"`
	Lifecycle lifecycle      `json:"lifecycle"`
}
type mcpText struct {
	Type string `json:"type"`
	Text string `json:"text"`
}
type toolResult struct {
	Content []mcpText `json:"content"`
	IsError bool      `json:"isError"`
}

func mcpReply(message string, failed bool) toolResult {
	return toolResult{[]mcpText{{"text", message}}, failed}
}

func (h *pluginHost) mcpCall(ctx context.Context, raw json.RawMessage) toolResult {
	var call toolCall
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if len(raw) > 1024*1024 || decoder.Decode(&call) != nil || call.Arguments == nil {
		return mcpReply("MCP 调用参数无效", true)
	}
	op, ok := operationFor(call.Tool, true)
	if !ok {
		return mcpReply("未知 MCP 工具", true)
	}
	life := call.Lifecycle
	if strings.TrimSpace(life.Connection.ID) == "" {
		return mcpReply("缺少宿主绑定的 DBX 连接", true)
	}
	if id, exists := call.Arguments["connectionId"]; exists && id != life.Connection.ID {
		return mcpReply("请求连接与宿主绑定的连接不一致", true)
	}
	params, err := op.prepare(call.Arguments, describe(life.Connection))
	if err != nil {
		return mcpReply(err.Error(), true)
	}
	// Standalone MCP also works without an open workbench. A temporary client
	// uses the current lifecycle credentials, endpoint and read-only settings.
	client, err := h.connect(ctx, life)
	if err != nil {
		return mcpReply(maskPassword(err.Error(), life.Connection.Password), true)
	}
	defer client.Close()
	value, err := client.Call(ctx, op.api, params)
	if err != nil {
		return mcpReply(maskPassword(err.Error(), life.Connection.Password), true)
	}
	enc, err := encodeToolValue(value)
	if err != nil {
		return mcpReply("无法编码执行结果", true)
	}
	if len(enc) > 1024*1024 {
		return mcpReply("结果过大，请缩小单页记录数或收窄筛选条件", true)
	}
	return mcpReply(string(enc), false)
}

func maskPassword(message, password string) string {
	if password != "" {
		return strings.ReplaceAll(message, password, "***")
	}
	return message
}
