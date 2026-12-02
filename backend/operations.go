package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"

	"strings"
)

type opsRecord struct{ name, tool, access, label, optional, required string }

var opsCatalog = []opsRecord{
	{"scenes", "list_retry_scenes", "read", "分页查询重试场景。", "page size groupName sceneName sceneStatus ownerId", ""},
	{"scene", "get_retry_scene", "read", "查询选中分组的场景配置。", "", "id groupName"},
	{"sceneAdd", "create_retry_scene", "write", "新建重试场景及回调策略。", "", "groupName payload"},
	{"sceneEdit", "update_retry_scene", "write", "更新重试场景及回调策略。", "", "id groupName payload"},
	{"sceneStatus", "set_retry_scene_status", "write", "启用或停用重试场景。", "", "id groupName status"},
	{"sceneDelete", "", "full", "删除选中的场景。", "", "groupName ids"},
	{"sceneImport", "", "full", "导入重试场景。", "", "content"},
	{"sceneExport", "", "read", "导出选中的场景。", "", "groupName ids"},
	{"retries", "list_retries", "read", "筛选业务重试与回调任务。", "page size groupName sceneName bizNo idempotentId retryStatus retryId", ""},
	{"retry", "get_retry", "read", "查询重试任务及参数。", "", "id groupName"},
	{"retryAdd", "create_retry", "write", "创建业务重试任务。", "", "groupName payload"},
	{"retryKey", "", "read", "按执行器和参数生成幂等标识。", "", "groupName payload"},
	{"retryStatus", "set_retry_status", "write", "改变单个重试任务状态。", "", "id groupName retryStatus"},
	{"retryBulkStatus", "", "full", "按场景和原状态批量更新重试任务。", "bizNo idempotentId", "groupName sceneName retryStatus targetStatus expectedCount"},
	{"retryTrigger", "trigger_retries", "full", "立即触发选定重试任务。", "", "groupName ids"},
	{"retryExecutor", "", "write", "批量修改选中任务的执行器。", "", "groupName ids executorName retryStatus"},
	{"retryDelete", "", "full", "删除选定重试任务。", "", "groupName ids"},
	{"retryParse", "", "full", "解析异常日志并创建重试任务。", "", "groupName content retryStatus"},
	{"retryExecutions", "list_retry_executions", "read", "分页查询重试执行记录。", "page size groupName sceneName retryId taskStatus beginDate endDate", ""},
	{"retryExecution", "", "read", "查询重试执行记录及关联任务。", "", "id groupName"},
	{"executionStop", "stop_retry_execution", "full", "停止选中重试执行项。", "", "id groupName"},
	{"executionDelete", "", "full", "删除选中的重试执行项与日志。", "", "ids groupName"},
	{"deadLetters", "list_dead_letters", "read", "分页查询重试死信。", "page size groupName sceneName bizNo idempotentId", ""},
	{"deadLetter", "", "read", "查看重试死信参数。", "", "groupName id"},
	{"deadRollback", "rollback_dead_letters", "full", "把选定死信回滚为重试任务。", "", "ids groupName"},
	{"deadDelete", "", "full", "删除选定的死信。", "", "ids groupName"},
	{"rules", "list_alert_rules", "read", "分页查询通知告警配置。", "page size groupName systemTaskType notifyStatus notifyName", ""},
	{"rule", "", "read", "查看告警规则。", "", "id groupName"},
	{"ruleAdd", "create_alert_rule", "write", "创建告警规则，绑定现有接收人。", "", "payload groupName"},
	{"ruleEdit", "update_alert_rule", "write", "修改告警规则及限流配置。", "", "id groupName payload"},
	{"ruleStatus", "set_alert_rule_status", "write", "启停告警规则。", "", "id groupName status"},
	{"ruleDelete", "", "full", "删除告警规则。", "", "groupName ids"},
	{"recipients", "list_alert_recipients", "read", "列出脱敏的接收人元数据。", "page size recipientName notifyType", ""},
	{"recipientAdd", "", "full", "创建告警接收人。", "", "payload"},
	{"recipientEdit", "", "full", "更新告警接收人。", "", "payload id"},
	{"recipientDelete", "", "full", "删除选定接收人。", "", "ids"},
	{"recipientImport", "", "full", "导入接收人配置。", "", "content"},
	{"recipientExport", "", "read", "导出选中的接收人元数据。", "", "ids"},
	{"summary", "get_monitor_summary", "read", "查询当前命名空间的服务端监控统计。", "", ""},
	{"trends", "get_monitor_trends", "read", "查询任务、工作流、重试的趋势和排行榜。", "page size groupName", "series period"},
	{"nodes", "list_runtime_nodes", "read", "分页查询在线客户端与服务端。", "page size groupName", ""},
	{"nodeStatus", "set_client_node_status", "full", "设置客户端节点的执行状态。", "", "id serverNodeStatus groupName"},
	{"nodeLabels", "", "write", "修改客户端标签。", "", "id groupName payload"},
	{"buckets", "", "read", "查看当前服务端消费分桶。", "", ""},
	{"inspectOps", "inspect_operations", "read", "读取运维详情或导出已选配置。action 可选 buckets、sceneExport、recipientExport、retryExecution、deadLetter、rule、retryKey；接收人仅返回脱敏元数据。", "groupName id ids payload", "action"},
	{"editOps", "edit_operations", "write", "修改非敏感配置。action 可选 nodeLabels（id、groupName、payload）、retryExecutor（ids、groupName、executorName、retryStatus）。", "groupName id ids payload executorName retryStatus", "action"},
	{"applyOps", "apply_operations", "full", "执行已确认的管理操作。action 可选 sceneDelete、ruleDelete、recipientDelete、executionDelete、retryDelete、deadDelete、sceneImport、retryParse、retryBulkStatus。批量状态须带已确认的匹配数。", "groupName ids sceneName retryStatus targetStatus expectedCount bizNo idempotentId content", "action"},
}

func init() {
	rules := map[string]fieldRule{}
	for _, key := range strings.Fields("sceneName bizNo idempotentId notifyName recipientName executorName series period beginDate endDate") {
		rules[key] = fieldRule{"string", map[string]string{"series": "趋势类型 retry、job 或 workflow", "period": "日期粒度 DAY、WEEK、MONTH、YEAR"}[key], 1, 512}
	}
	for _, key := range strings.Fields("ownerId retryId") {
		rules[key] = fieldRule{"id", "十进制标识", 1, 19}
	}
	for key, max := range map[string]int{"sceneStatus": 1, "retryStatus": 3, "notifyStatus": 1, "taskStatus": 6, "systemTaskType": 4, "notifyType": 5} {
		rules[key] = fieldRule{"integer", "状态或类型枚举", 0, max}
	}
	rules["payload"] = fieldRule{"object", "当前操作的配置字段", 0, 0}
	rules["content"] = fieldRule{"string", "导入内容或异常日志", 1, 1048576}
	rules["ids"] = fieldRule{"ids", "选定范围内的十进制 ID 字符串数组", 1, 100}
	rules["serverNodeStatus"] = fieldRule{"integer", "客户端状态，1 上线，2 下线", 1, 2}
	rules["expectedCount"] = fieldRule{"integer", "已确认的筛选记录数", 1, 2147483647}
	rules["targetStatus"] = fieldRule{"integer", "新的重试状态", 0, 3}
	rules["action"] = fieldRule{"string", "工具说明列出的操作名", 1, 32}
	ops := make([]operation, 0, len(opsCatalog))
	for _, r := range opsCatalog {
		required := r.required
		if r.access != "read" {
			required = strings.TrimSpace(required + " confirmed")
		}
		ops = append(ops, operation{r.tool, "snail/" + r.name, "ops." + r.name, r.access, r.label, r.optional, required})
	}
	registerDomain(ops, rules, operationsCall)
}

type opsList struct{ path, filters string }

var opsLists = map[string]opsList{
	"scenes":          {"/scene-config/page/list", "groupName sceneName sceneStatus ownerId"},
	"retries":         {"/retry/list", "groupName sceneName bizNo idempotentId retryStatus retryId"},
	"retryExecutions": {"/retry-task/list", "groupName sceneName retryId taskStatus beginDate endDate"},
	"deadLetters":     {"/retry-dead-letter/list", "groupName sceneName bizNo idempotentId"},
	"rules":           {"/notify-config/list", "groupName systemTaskType notifyStatus notifyName"},
	"recipients":      {"/notify-recipient/page/list", "recipientName notifyType"},
	"nodes":           {"/dashboard/pods", "groupName"},
}

func opsQuery(p map[string]any, fields string) url.Values {
	out := url.Values{}
	for _, key := range strings.Fields(fields) {
		if v, ok := p[key]; ok && v != nil && fmt.Sprint(v) != "" {
			out.Set(key, fmt.Sprint(v))
		}
	}
	return out
}
func opsProject(row map[string]any, fields string) map[string]any {
	out := map[string]any{}
	for _, key := range strings.Fields(fields) {
		if v, ok := row[key]; ok {
			out[key] = v
		}
	}
	return out
}

const recipientMeta = "id recipientName notifyType description createDt"

func opsPage(ctx context.Context, c *snailClient, ns, key string, p map[string]any, private bool) (snailPage, error) {
	def := opsLists[key]
	q := opsQuery(p, "page size "+def.filters)
	if key == "retryExecutions" && (q.Has("beginDate") || q.Has("endDate")) {
		from, until := strings.ReplaceAll(q.Get("beginDate"), " ", "T"), strings.ReplaceAll(q.Get("endDate"), " ", "T")
		if len(from) == 16 {
			from += ":00"
		}
		if len(until) == 16 {
			until += ":59"
		}
		if from == "" || until == "" || from > until {
			return snailPage{}, errors.New("请填写有效的起止时间")
		}
		q.Del("beginDate")
		q.Del("endDate")
		q["datetimeRange"] = []string{from, until}
	}
	if !q.Has("page") {
		q.Set("page", "1")
	}
	if !q.Has("size") {
		q.Set("size", "20")
	}
	env, e := c.request(ctx, "GET", def.path, ns, q, nil)
	if e != nil {
		return snailPage{}, e
	}
	if env.Total == nil {
		return snailPage{}, errors.New("列表响应缺少总数")
	}
	var rows []map[string]any
	decoder := json.NewDecoder(strings.NewReader(string(env.Data)))
	decoder.UseNumber()
	if e = decoder.Decode(&rows); e != nil || rows == nil {
		return snailPage{}, errors.New("列表响应格式无效")
	}
	for i, row := range rows {
		if key == "recipients" && !private {
			row = opsProject(row, recipientMeta)
		}
		if key == "recipients" && private { // Preserve the channel string byte-for-byte for name-only edits.
			secret := row["notifyAttribute"]
			row = c.normalize(row, "").(map[string]any)
			row["notifyAttribute"] = secret
		} else {
			row = c.normalize(row, "").(map[string]any)
		}
		rows[i] = row
	}
	return snailPage{rows, *env.Total}, nil
}
func opsIDs(p map[string]any) ([]string, error) {
	var raw []any
	if id, ok := p["id"]; ok {
		raw = []any{id}
	} else {
		switch x := p["ids"].(type) {
		case []any:
			raw = x
		case []string:
			for _, s := range x {
				raw = append(raw, s)
			}
		default:
			return nil, errors.New("请选择记录")
		}
	}
	if len(raw) == 0 || len(raw) > 100 {
		return nil, errors.New("请选择 1 至 100 条记录")
	}
	out := []string{}
	seen := map[string]bool{}
	for _, item := range raw {
		id := fmt.Sprint(item)
		if _, e := snailID(map[string]any{"id": id}, "id"); e != nil {
			return nil, e
		}
		if !seen[id] {
			out = append(out, id)
			seen[id] = true
		}
	}
	return out, nil
}

// The 2.0.2 direct-ID endpoints are not consistently scoped. Check membership
// through the authenticated, namespace-filtered list before returning or changing a row.
func opsSelected(ctx context.Context, c *snailClient, ns, key, group string, ids []string, private bool) (map[string]map[string]any, error) {
	pending := map[string]bool{}
	for _, id := range ids {
		pending[id] = true
	}
	found := map[string]map[string]any{}
	for page := 1; ; page++ {
		query := map[string]any{"page": page, "size": 100}
		if group != "" {
			query["groupName"] = group
		}
		result, e := opsPage(ctx, c, ns, key, query, private)
		if e != nil {
			return nil, e
		}
		rows := result.Items.([]map[string]any)
		var visit func(map[string]any)
		visit = func(row map[string]any) {
			id, _ := row["id"].(string)
			if pending[id] && (group == "" || row["groupName"] == group) {
				found[id] = row
				delete(pending, id)
			}
			if children, ok := row["children"].([]any); ok {
				for _, item := range children {
					if child, ok := item.(map[string]any); ok {
						visit(child)
					}
				}
			}
		}
		for _, row := range rows {
			visit(row)
		}
		if len(pending) == 0 {
			return found, nil
		}
		if len(rows) == 0 || int64(page)*100 >= result.Total {
			break
		}
	}
	return nil, errors.New("部分所选记录已不存在，或不属于当前命名空间和分组，请刷新")
}
func opsBody(input map[string]any, allowed string) (map[string]any, error) {
	def := map[string]bool{}
	for _, key := range strings.Fields(allowed) {
		def[key] = true
	}
	result := map[string]any{}
	for key, v := range input {
		if !def[key] {
			return nil, fmt.Errorf("未知的配置字段 %s", key)
		}
		switch key {
		case "notifyIds", "recipientIds":
			a, ok := v.([]any)
			if !ok {
				return nil, fmt.Errorf("%s 需要 ID 数组", key)
			}
			ids := []json.Number{}
			for _, item := range a {
				id, e := snailID(map[string]any{"id": fmt.Sprint(item)}, "id")
				if e != nil {
					return nil, e
				}
				ids = append(ids, json.Number(id))
			}
			result[key] = ids
		case "ownerId":
			if v == nil || v == "" {
				continue
			}
			id := fmt.Sprint(v)
			if id != "0" {
				if _, e := snailID(map[string]any{"id": id}, "id"); e != nil {
					return nil, e
				}
			}
			result[key] = json.Number(id)
		default:
			result[key] = v
		}
	}
	return result, nil
}

const sceneFields = "groupName sceneName sceneStatus maxRetryCount backOff routeKey blockStrategy description triggerInterval deadlineRequest executorTimeout notifyIds cbStatus cbTriggerType cbMaxCount cbTriggerInterval ownerId labels"
const ruleFields = "groupName systemTaskType notifyStatus notifyName recipientIds notifyThreshold notifyScene rateLimiterStatus rateLimiterThreshold description"
const recipientFields = "recipientName notifyType notifyAttribute description"
const retryFields = "groupName sceneName idempotentId serializerName bizNo argsStr extAttrs executorName retryStatus"

func opsNumbers(ids []string) []json.Number {
	r := make([]json.Number, len(ids))
	for i, id := range ids {
		r[i] = json.Number(id)
	}
	return r
}

func opsCheckReferences(ctx context.Context, c *snailClient, ns, group, resource string, ids any) error {
	numbers, _ := ids.([]json.Number)
	if len(numbers) == 0 {
		return nil
	}
	keys := make([]string, len(numbers))
	for i, n := range numbers {
		keys[i] = n.String()
	}
	_, err := opsSelected(ctx, c, ns, resource, group, keys, false)
	return err
}
func operationsCall(c *snailClient, ctx context.Context, api, ns string, p map[string]any) (any, error) {
	name := strings.TrimPrefix(api, "ops.")
	var action *opsRecord
	for i := range opsCatalog {
		if opsCatalog[i].name == name {
			action = &opsCatalog[i]
			break
		}
	}
	if action == nil {
		return nil, errors.New("不支持的运维操作")
	}
	if action.access != "read" && c.readOnly {
		return nil, errors.New("只读连接不能更改运维配置")
	}
	if allowed, ok := map[string]string{
		"inspectOps": "buckets sceneExport recipientExport retryExecution deadLetter rule retryKey",
		"editOps":    "nodeLabels retryExecutor",
		"applyOps":   "sceneDelete ruleDelete recipientDelete executionDelete retryDelete deadDelete sceneImport retryParse retryBulkStatus",
	}[name]; ok {
		target, _ := p["action"].(string)
		if target == "" || !strings.Contains(" "+allowed+" ", " "+target+" ") || strings.ContainsAny(target, " \t\r\n") {
			return nil, errors.New("该工具不支持此操作")
		}
		op, found := operationFor("snail/"+target, false)
		if !found || op.access != action.access {
			return nil, errors.New("操作授权不匹配")
		}
		args := map[string]any{"namespaceId": ns}
		for k, v := range p {
			if k != "action" {
				args[k] = v
			}
		}
		if action.access != "read" {
			args["confirmed"] = true
		} // Outer dispatch already checked the bound connection and explicit confirmation.
		valid, e := op.prepare(args, sessionInfo{namespaceID: ns, readOnly: c.readOnly})
		if e != nil {
			return nil, e
		}
		return operationsCall(c, ctx, op.api, ns, valid)
	}
	group, _ := p["groupName"].(string)
	if group != "" {
		if e := c.checkGroup(ctx, ns, group); e != nil {
			return nil, e
		}
	}
	if _, ok := opsLists[name]; ok {
		return opsPage(ctx, c, ns, name, p, false)
	}
	request := func(method, path string, q url.Values, body any) (any, error) {
		env, e := c.request(ctx, method, path, ns, q, body)
		if e != nil {
			if strings.HasPrefix(name, "recipient") && action.access != "read" {
				return nil, errors.New("接收人配置未获确认，请检查输入、权限并刷新核对")
			}
			return nil, e
		}
		value, e := c.snailData(env.Data)
		if e != nil {
			return nil, e
		}
		if action.access != "read" {
			if value == false || value == nil {
				return nil, errors.New("服务端未确认操作，请刷新核对")
			}
		}
		return value, nil
	}
	switch name {
	case "summary":
		return request("GET", "/dashboard/task-retry-job", nil, nil)
	case "buckets":
		return request("GET", "/dashboard/consumer/bucket", nil, nil)
	case "trends":
		typ, _ := p["period"].(string)
		series, _ := p["series"].(string)
		if typ != "DAY" && typ != "WEEK" && typ != "MONTH" && typ != "YEAR" {
			return nil, errors.New("无效的统计周期")
		}
		if series != "retry" && series != "job" && series != "workflow" {
			return nil, errors.New("无效的趋势类型")
		}
		q := opsQuery(p, "groupName page size")
		q.Set("type", typ)
		path := "/dashboard/retry/line"
		if series != "retry" {
			path = "/dashboard/job/line"
			q.Set("mode", strings.ToUpper(series))
		}
		value, err := request("GET", path, q, nil)
		if err != nil && series == "retry" && group != "" && strings.Contains(strings.ToLower(err.Error()), "system exception") {
			return opsExecutionTrend(ctx, c, ns, group, typ)
		}
		return value, err
	case "sceneImport", "recipientImport":
		return opsImport(ctx, c, ns, name, p)
	}
	resources := map[string]string{"scene": "scenes", "retry": "retries", "execution": "retryExecutions", "dead": "deadLetters", "rule": "rules", "recipient": "recipients", "node": "nodes"}
	var key string
	for _, prefix := range []string{"retryExecution", "execution", "recipient", "scene", "retry", "dead", "rule", "node"} {
		if strings.HasPrefix(name, prefix) {
			key = resources[prefix]
			if prefix == "retryExecution" {
				key = "retryExecutions"
			}
			break
		}
	}
	input, _ := p["payload"].(map[string]any)
	var chosen map[string]map[string]any
	var ids []string
	if p["id"] != nil || p["ids"] != nil {
		var e error
		ids, e = opsIDs(p)
		if e != nil {
			return nil, e
		}
		chosen, e = opsSelected(ctx, c, ns, key, group, ids, name == "recipientEdit")
		if e != nil {
			return nil, e
		}
	}
	id := ""
	var row map[string]any
	if len(ids) > 0 {
		id = ids[0]
		row = chosen[id]
	}
	switch name {
	case "scene", "retry", "retryExecution", "deadLetter", "rule":
		path := map[string]string{"scene": "/scene-config/", "retry": "/retry/", "retryExecution": "/retry-task/", "deadLetter": "/retry-dead-letter/", "rule": "/notify-config/"}[name]
		return request("GET", path+id, opsQuery(p, "groupName"), nil)
	case "sceneStatus", "ruleStatus":
		path := "/scene-config/"
		if name == "ruleStatus" {
			path = "/notify-config/"
		}
		return request("PUT", path+id+"/status/"+fmt.Sprint(p["status"]), nil, nil)
	case "sceneDelete", "ruleDelete", "recipientDelete", "executionDelete":
		path := map[string]string{"sceneDelete": "/scene-config/ids", "ruleDelete": "/notify-config/ids", "recipientDelete": "/notify-recipient/ids", "executionDelete": "/retry-task/ids"}[name]
		return request("DELETE", path, nil, opsNumbers(ids))
	case "retryDelete", "deadDelete", "deadRollback", "retryTrigger", "retryExecutor":
		method := "DELETE"
		path := "/retry/batch"
		body := map[string]any{"ids": opsNumbers(ids), "groupName": group}
		switch name {
		case "deadDelete":
			path = "/retry-dead-letter/batch"
			delete(body, "groupName")
		case "deadRollback":
			method = "POST"
			path = "/retry-dead-letter/batch/rollback"
			delete(body, "groupName")
		case "retryTrigger":
			method = "POST"
			path = "/retry/manual/trigger/retry/task"
			body = map[string]any{"groupName": group, "retryIds": opsNumbers(ids)}
		case "retryExecutor":
			method = "PUT"
			body["executorName"] = p["executorName"]
			body["retryStatus"] = p["retryStatus"]
		}
		return request(method, path, nil, body)
	case "retryStatus":
		return request("PUT", "/retry/status", nil, map[string]any{"id": json.Number(id), "status": p["retryStatus"]})
	case "retryBulkStatus":
		check := opsProject(p, "groupName sceneName retryStatus bizNo idempotentId")
		check["size"] = 1
		current, e := opsPage(ctx, c, ns, "retries", check, false)
		if e != nil {
			return nil, e
		}
		if current.Total < 1 || fmt.Sprint(current.Total) != fmt.Sprint(p["expectedCount"]) {
			return nil, errors.New("匹配任务数已变化，请刷新后重新确认")
		}
		delete(check, "size")
		check["status"] = p["targetStatus"]
		return request("PUT", "/retry/batchUpdateRetryStatus", nil, check)
	case "retryParse":
		return request("POST", "/retry/batch", nil, map[string]any{"groupName": group, "retryStatus": p["retryStatus"], "logStr": p["content"]})
	case "executionStop":
		return request("POST", "/retry-task/stop/"+id, nil, nil)
	case "nodeLabels", "nodeStatus":
		if fmt.Sprint(row["nodeType"]) != "1" {
			return nil, errors.New("只有客户端节点支持此操作")
		}
		body := map[string]any{"id": json.Number(id)}
		if name == "nodeStatus" {
			body["serverNodeStatus"] = p["serverNodeStatus"]
			return request("PUT", "/dashboard/pods/status", nil, body)
		}
		for _, v := range input {
			if _, ok := v.(string); !ok {
				return nil, errors.New("标签值必须是字符串")
			}
		}
		labels, e := json.Marshal(input)
		if e != nil {
			return nil, e
		}
		body["labels"] = string(labels)
		return request("PUT", "/dashboard/pods/labels", nil, body)
	case "sceneExport":
		return c.exportFile(ctx, ns, "/scene-config/export", map[string]any{"groupName": group, "sceneIds": opsNumbers(ids)})
	case "recipientExport":
		meta := make([]map[string]any, 0, len(ids))
		for _, rid := range ids {
			meta = append(meta, opsProject(chosen[rid], recipientMeta))
		}
		raw, e := json.MarshalIndent(meta, "", "  ")
		return string(raw), e
	case "sceneAdd", "sceneEdit", "ruleAdd", "ruleEdit", "retryAdd", "retryKey", "recipientAdd", "recipientEdit":
		allowed := map[string]string{"scenes": sceneFields, "retries": retryFields, "rules": ruleFields, "recipients": recipientFields}[key]
		if name == "retryKey" {
			allowed = "groupName sceneName argsStr executorName serializerName"
		}
		if input == nil {
			return nil, errors.New("缺少配置字段")
		}
		body, e := opsBody(input, allowed)
		if e != nil {
			return nil, e
		}
		if group != "" {
			if v, ok := body["groupName"]; ok && v != group {
				return nil, errors.New("配置分组与当前分组不一致")
			}
			body["groupName"] = group
		}
		path := map[string]string{"scenes": "/scene-config", "retries": "/retry", "rules": "/notify-config", "recipients": "/notify-recipient"}[key]
		if name == "retryKey" {
			path = "/retry/generate/idempotent-id"
		}
		if name == "sceneEdit" && body["sceneName"] != row["sceneName"] {
			return nil, errors.New("更新场景时不能修改原场景名称")
		}
		if key == "rules" {
			if e = opsCheckReferences(ctx, c, ns, "", "recipients", body["recipientIds"]); e != nil {
				return nil, e
			}
		} else if key == "scenes" {
			if e = opsCheckReferences(ctx, c, ns, group, "rules", body["notifyIds"]); e != nil {
				return nil, e
			}
		}
		if name == "recipientEdit" && body["notifyAttribute"] == nil {
			if fmt.Sprint(body["notifyType"]) != fmt.Sprint(row["notifyType"]) {
				return nil, errors.New("更换通知渠道需要填写新配置")
			}
			body["notifyAttribute"] = row["notifyAttribute"]
		}
		method := "POST"
		if strings.HasSuffix(name, "Edit") {
			method = "PUT"
			if name != "sceneEdit" {
				body["id"] = json.Number(id)
			}
		}
		return request(method, path, nil, body)
	}
	return nil, errors.New("未实现的运维操作")
}

func opsImport(ctx context.Context, c *snailClient, ns, name string, p map[string]any) (any, error) {
	content, _ := p["content"].(string)
	var records []map[string]any
	dec := json.NewDecoder(strings.NewReader(content))
	dec.UseNumber()
	if dec.Decode(&records) != nil || len(records) == 0 {
		return nil, errors.New("请选择包含记录数组的 JSON 文件")
	}
	allow := sceneFields
	path := "/scene-config/import"
	if name == "recipientImport" {
		allow = recipientFields
		path = "/notify-recipient/import"
	}
	validated := make([]map[string]any, 0, len(records))
	groups := map[string]bool{}
	for _, record := range records {
		delete(record, "id")
		delete(record, "createDt")
		delete(record, "isDeleted")
		body, e := opsBody(record, allow)
		if e != nil {
			return nil, e
		}
		if name == "sceneImport" {
			group, _ := body["groupName"].(string)
			if group == "" {
				return nil, errors.New("场景缺少分组")
			}
			if !groups[group] {
				if e = c.checkGroup(ctx, ns, group); e != nil {
					return nil, e
				}
				groups[group] = true
			}
			if e = opsCheckReferences(ctx, c, ns, group, "rules", body["notifyIds"]); e != nil {
				return nil, e
			}
		} else if a, ok := body["notifyAttribute"].(string); !ok || strings.TrimSpace(a) == "" {
			return nil, errors.New("导入接收人需要填写通知渠道配置")
		}
		validated = append(validated, body)
	}
	raw, e := json.Marshal(validated)
	if e != nil {
		return nil, e
	}
	result, e := c.importFile(ctx, ns, path, string(raw))
	if e != nil && name == "recipientImport" {
		return nil, errors.New("接收人导入未获确认，请检查文件及权限")
	}
	return result, e
}
