package main

import "strings"

// Expose the same public fields accepted by each adapter to DBX's tool picker.
// Recursive graph children retain the upstream object representation.
func toolProperty(op operation, key string, rule fieldRule) map[string]any {
	schema := rule.schema()
	if rule.kind != "object" {
		return schema
	}
	names := ""
	switch op.api {
	case "jobs.create", "jobs.update":
		names = jobTextKeys + " ownerId notifyIds"
		for field := range jobNumberBounds {
			names += " " + field
		}
	case "workflow.save":
		names = "groupName workflowName workflowStatus bizId triggerType triggerInterval blockStrategy executorTimeout description wfContext ownerId notifyIds nodeConfig"
	case "workflow.expression":
		names = "expressionType nodeExpression checkContent"
	case "ops.sceneAdd", "ops.sceneEdit":
		names = sceneFields
	case "ops.ruleAdd", "ops.ruleEdit":
		names = ruleFields
	case "ops.retryAdd":
		names = retryFields
	}
	if names == "" {
		return schema
	}
	fields := map[string]any{}
	for _, name := range strings.Fields(names) {
		fields[name] = toolConfigField(name)
	}
	schema["properties"] = fields
	if op.api == "jobs.create" {
		schema["required"] = []string{"groupName", "jobName", "executorInfo", "triggerInterval"}
	}
	return schema
}

func toolConfigField(name string) map[string]any {
	switch name {
	case "ownerId", "jobId", "id":
		return fieldRules["id"].schema()
	case "recipientIds", "notifyIds":
		return map[string]any{"type": "array", "items": fieldRules["id"].schema()}
	case "nodeConfig":
		branch := map[string]any{"type": "object", "description": "保留已有节点 ID、优先级及扩展字段。", "properties": map[string]any{
			"id": fieldRules["id"].schema(), "nodeName": map[string]any{"type": "string"}, "priorityLevel": map[string]any{"type": "integer"},
			"workflowNodeStatus": map[string]any{"type": "integer"}, "failStrategy": map[string]any{"type": "integer"},
			"jobTask":   map[string]any{"type": "object", "description": "任务引用，jobId 为当前分组任务的字符串 ID。"},
			"decision":  map[string]any{"type": "object", "description": "包含 expressionType、nodeExpression、defaultDecision。"},
			"childNode": map[string]any{"type": "object", "description": "分支的下一阶段，与 nodeConfig 同形。"}}}
		return map[string]any{"type": "object", "description": "递归工作流图，编辑时从 get_workflow 读取完整定义。", "properties": map[string]any{
			"nodeType":       map[string]any{"type": "integer", "description": "1 任务，2 判断。"},
			"conditionNodes": map[string]any{"type": "array", "items": branch},
			"childNode":      map[string]any{"type": "object", "description": "全部分支汇合后的下一阶段。"}}}
	case "groupName", "jobName", "executorInfo", "triggerInterval", "argsStr", "description", "labels", "bizId", "sceneName", "cbTriggerInterval", "notifyName", "idempotentId", "serializerName", "bizNo", "extAttrs", "executorName", "workflowName", "wfContext", "nodeExpression", "checkContent":
		return map[string]any{"type": "string"}
	default:
		return map[string]any{"type": "integer"}
	}
}
