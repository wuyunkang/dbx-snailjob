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

var workflowOperations = []operation{
	{"list_workflows", "snail/workflows", "workflow.list", "read", "按名称、状态和分组分页查询工作流。", "page size groupName workflowName workflowStatus", ""},
	{"get_workflow", "snail/workflow", "workflow.get", "read", "读取工作流调度配置、分支和汇合关系。", "", "id"},
	{"save_workflow", "snail/workflow-save", "workflow.save", "write", "保存工作流定义；更新须传入 id，wfDefinition 沿用 get_workflow 返回的递归 nodeConfig 格式。", "id", "wfDefinition confirmed"},
	{"delete_workflow", "snail/workflow-delete", "workflow.delete", "full", "删除所选工作流定义。", "", "id confirmed"},
	{"set_workflow_status", "snail/workflow-status", "workflow.status", "write", "启用或停用工作流。", "", "id status confirmed"},
	{"trigger_workflow", "snail/workflow-trigger", "workflow.trigger", "full", "触发一次工作流，可传入本次运行的 JSON 上下文。", "tmpWfContext", "id confirmed"},
	{"list_workflow_runs", "snail/workflow-runs", "workflow.runs", "read", "按工作流、组和状态分页查询运行批次。", "page size groupName workflowId taskBatchStatus", ""},
	{"get_workflow_run", "snail/workflow-run", "workflow.run", "read", "获取运行图及每个节点的状态和任务批次。", "", "workflowId workflowBatchId"},
	{"manage_workflow_run", "snail/workflow-run-action", "workflow.runAction", "full", "停止或删除一个工作流运行批次。", "", "workflowId workflowBatchId wfCommand confirmed"},
	{"manage_workflow_node", "snail/workflow-node-action", "workflow.nodeAction", "full", "对运行图中一个节点执行 stop 或 retry。", "", "workflowId workflowBatchId nodeId wfCommand confirmed"},
	{"list_workflow_node_tasks", "snail/workflow-tasks", "workflow.tasks", "read", "列出运行图中一个节点任务批次的执行项。", "page size", "workflowId workflowBatchId nodeId jobId taskBatchId"},
	{"validate_workflow_expression", "snail/workflow-expression", "workflow.expression", "full", "在目标 SnailJob 上用指定引擎和测试上下文校验条件表达式。", "", "wfExpression confirmed"},
	{"import_workflows", "snail/workflow-import", "workflow.import", "full", "向指定的一个分组导入官方 JSON 工作流定义，匹配的定义可能被更新。", "", "groupName wfContent confirmed"},
	{"export_workflows", "snail/workflow-export", "workflow.export", "read", "按指定分组导出官方 JSON，可选最多 100 个工作流。", "wfExportIds", "groupName"},
}

func init() {
	registerDomain(workflowOperations, map[string]fieldRule{
		"workflowId": {"id", "工作流 ID。", 1, 19}, "workflowBatchId": {"id", "工作流运行批次 ID。", 1, 19}, "nodeId": {"id", "工作流节点 ID。", 1, 19},
		"workflowName": {"string", "工作流名称关键词。", 1, 128}, "workflowStatus": {"integer", "0 停用、1 开启。", 0, 1},
		"wfDefinition": {"object", "工作流定义，包含 groupName、workflowName、调度配置、nodeConfig 及可选 wfContext。", 0, 0},
		"wfExpression": {"object", "expressionType、nodeExpression、checkContent。", 0, 0},
		"wfCommand":    {"string", "批次 stop/delete，节点 stop/retry。", 1, 8},
		"tmpWfContext": {"string", "单次执行的上下文 JSON 对象。", 0, 65536},
		"wfContent":    {"string", "官方导出的 JSON 数组，最多 100 个定义。", 2, 1024 * 1024},
		"wfExportIds":  {"ids", "待导出的工作流 ID 数组。", 1, 100},
	}, workflowCall)
}

func wfText(value any) string        { s, _ := value.(string); return s }
func wfMap(value any) map[string]any { m, _ := value.(map[string]any); return m }
func wfList(value any) []any         { a, _ := value.([]any); return a }

func wfNode(graph any, id string) map[string]any {
	stage := wfMap(graph)
	if stage == nil {
		return nil
	}
	for _, item := range wfList(stage["conditionNodes"]) {
		node := wfMap(item)
		if wfText(node["id"]) == id {
			return node
		}
		if found := wfNode(node["childNode"], id); found != nil {
			return found
		}
	}
	return wfNode(stage["childNode"], id)
}

func wfNodeBatch(node map[string]any, job, batch string) bool {
	for _, item := range wfList(node["jobBatchList"]) {
		record := wfMap(item)
		if record["id"] == batch && record["jobId"] == job {
			return true
		}
	}
	return false
}

func (c *snailClient) wfPage(ctx context.Context, ns, path string, q url.Values) (snailPage, error) {
	r, err := c.request(ctx, "GET", path, ns, q, nil)
	if err != nil {
		return snailPage{}, err
	}
	data, err := c.snailData(r.Data)
	if err != nil {
		return snailPage{}, err
	}
	items, ok := data.([]any)
	if !ok || r.Total == nil || *r.Total < 0 {
		return snailPage{}, errors.New("工作流分页响应无效")
	}
	return snailPage{items, *r.Total}, nil
}

func wfQuery(p map[string]any, keys ...string) url.Values {
	q := url.Values{"page": {"1"}, "size": {"20"}}
	for _, k := range append([]string{"page", "size"}, keys...) {
		if v := p[k]; v != nil && fmt.Sprint(v) != "" {
			q.Set(k, fmt.Sprint(v))
		}
	}
	return q
}

// Both official paginated endpoints filter the authenticated namespace/group
// and order by descending ID. Their single-record counterparts use global IDs.
func (c *snailClient) wfVisible(ctx context.Context, ns, path, id string, q url.Values) (map[string]any, error) {
	target, err := strconv.ParseInt(id, 10, 64)
	if err != nil || target <= 0 {
		return nil, errors.New("无效的工作流或批次 ID")
	}
	if q == nil {
		q = url.Values{}
	}
	const size int64 = 100
	q.Set("size", "100")
	for lo, hi, page := int64(1), int64(1), int64(1); lo <= hi; page = lo + (hi-lo)/2 {
		q.Set("page", strconv.FormatInt(page, 10))
		part, err := c.wfPage(ctx, ns, path, q)
		if err != nil {
			return nil, err
		}
		rows := wfList(part.Items)
		if len(rows) == 0 {
			break
		}
		for _, item := range rows {
			row := wfMap(item)
			if row["id"] == id {
				group := wfText(row["groupName"])
				if err = c.checkGroup(ctx, ns, group); err != nil {
					return nil, err
				}
				return row, nil
			}
		}
		if page == 1 {
			hi = (part.Total-1)/size + 1
		}
		first, e1 := strconv.ParseInt(wfText(wfMap(rows[0])["id"]), 10, 64)
		last, e2 := strconv.ParseInt(wfText(wfMap(rows[len(rows)-1])["id"]), 10, 64)
		if e1 != nil || e2 != nil || first < last {
			return nil, errors.New("工作流列表排序无效")
		}
		if target > first {
			hi = page - 1
		} else if target < last {
			lo = page + 1
		} else {
			break
		}
	}
	return nil, errors.New("在当前命名空间与分组找不到此工作流或批次")
}

func (c *snailClient) wfResult(ctx context.Context, ns, method, path string, payload any) (any, error) {
	resp, err := c.request(ctx, method, path, ns, nil, payload)
	if err != nil {
		return nil, err
	}
	result, err := c.snailData(resp.Data)
	if err != nil {
		return nil, err
	}
	if success, ok := result.(bool); ok && !success {
		return nil, errors.New("SnailJob 未接受工作流操作")
	}
	return result, nil
}

func (c *snailClient) wfRun(ctx context.Context, ns, flow, batch string, detail bool) (map[string]any, error) {
	row, err := c.wfVisible(ctx, ns, "/workflow/batch/page/list", batch, url.Values{"workflowId": {flow}})
	if err != nil {
		return nil, err
	}
	if row["workflowId"] != flow {
		return nil, errors.New("运行批次不属于此工作流")
	}
	if !detail {
		return row, nil
	}
	v, err := c.wfResult(ctx, ns, "GET", "/workflow/batch/"+batch, nil)
	if err != nil {
		return nil, err
	}
	data := wfMap(v)
	if data == nil || data["groupName"] != row["groupName"] {
		return nil, errors.New("工作流运行图与所选分组不符")
	}
	return data, nil
}

func (c *snailClient) checkWorkflowJobBatch(ctx context.Context, ns, workflowID, workflowBatchID, nodeID, jobID, batchID string) error {
	detail, err := c.wfRun(ctx, ns, workflowID, workflowBatchID, true)
	if err != nil {
		return err
	}
	if !wfNodeBatch(wfNode(detail["nodeConfig"], nodeID), jobID, batchID) {
		return errors.New("此任务批次不属于所选运行节点")
	}
	return nil
}

func workflowCall(c *snailClient, ctx context.Context, api, ns string, p map[string]any) (any, error) {
	if c.readOnly {
		for _, op := range workflowOperations {
			if op.api == api && op.access != "read" {
				return nil, errors.New("当前连接为只读")
			}
		}
	}
	group := wfText(p["groupName"])
	if group != "" {
		if err := c.checkGroup(ctx, ns, group); err != nil {
			return nil, err
		}
	}
	id, flow, batch := wfText(p["id"]), wfText(p["workflowId"]), wfText(p["workflowBatchId"])
	switch api {
	case "workflow.list":
		return c.wfPage(ctx, ns, "/workflow/page/list", wfQuery(p, "groupName", "workflowName", "workflowStatus"))
	case "workflow.runs":
		return c.wfPage(ctx, ns, "/workflow/batch/page/list", wfQuery(p, "groupName", "workflowId", "taskBatchStatus"))
	case "workflow.run":
		return c.wfRun(ctx, ns, flow, batch, true)
	case "workflow.save", "workflow.import", "workflow.export":
		return c.wfTransfer(ctx, ns, api, p)
	case "workflow.expression":
		check := wfMap(p["wfExpression"])
		if _, err := snailInteger(check["expressionType"], 1, 3); err != nil || strings.TrimSpace(wfText(check["nodeExpression"])) == "" {
			return nil, errors.New("请选择表达式引擎并填写条件")
		}
		return c.wfResult(ctx, ns, "POST", "/workflow/check-node-expression", check)
	case "workflow.tasks":
		job, jobBatch := wfText(p["jobId"]), wfText(p["taskBatchId"])
		if err := c.checkWorkflowJobBatch(ctx, ns, flow, batch, wfText(p["nodeId"]), job, jobBatch); err != nil {
			return nil, err
		}
		return c.wfPage(ctx, ns, "/job/task/list", wfQuery(p, "jobId", "taskBatchId"))
	case "workflow.runAction", "workflow.nodeAction":
		command, node := wfText(p["wfCommand"]), wfText(p["nodeId"])
		detail, err := c.wfRun(ctx, ns, flow, batch, api == "workflow.nodeAction")
		if err != nil {
			return nil, err
		}
		if api == "workflow.nodeAction" {
			if wfNode(detail["nodeConfig"], node) == nil {
				return nil, errors.New("运行图找不到此节点")
			}
			if command == "retry" || command == "stop" {
				return c.wfResult(ctx, ns, "POST", "/workflow/node/"+command+"/"+node+"/"+batch, nil)
			}
		} else {
			if command == "stop" {
				return c.wfResult(ctx, ns, "POST", "/workflow/batch/stop/"+batch, nil)
			}
			if command == "delete" {
				return c.wfResult(ctx, ns, "DELETE", "/workflow/batch/ids", []string{batch})
			}
		}
		return nil, errors.New("不支持此工作流运行操作")
	case "workflow.get", "workflow.status", "workflow.delete", "workflow.trigger":
		row, err := c.wfVisible(ctx, ns, "/workflow/page/list", id, nil)
		if err != nil {
			return nil, err
		}
		switch api {
		case "workflow.get":
			result, err := c.wfResult(ctx, ns, "GET", "/workflow/"+id, nil)
			if err != nil {
				return nil, err
			}
			if wfMap(result)["groupName"] != row["groupName"] || wfMap(result)["id"] != id {
				return nil, errors.New("工作流详情与所选定义不符")
			}
			return result, nil
		case "workflow.delete":
			return c.wfResult(ctx, ns, "DELETE", "/workflow/ids", []string{id})
		case "workflow.status":
			return c.wfResult(ctx, ns, "PUT", "/workflow/update/status", map[string]any{"id": id, "status": p["status"]})
		case "workflow.trigger":
			body := map[string]any{"workflowId": id}
			if raw := wfText(p["tmpWfContext"]); raw != "" {
				var object map[string]any
				if json.Unmarshal([]byte(raw), &object) != nil || object == nil {
					return nil, errors.New("临时上下文须为 JSON 对象")
				}
				body["tmpWfContext"] = raw
			}
			result, err := c.wfResult(ctx, ns, "POST", "/workflow/trigger", body)
			if err != nil {
				return nil, fmt.Errorf("请核对工作流运行记录后再决定是否重试。%w", err)
			}
			return result, nil
		}
	}
	return nil, errors.New("未知工作流操作")
}
