package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// Imports can contain unquoted Java longs. Preserve those exact digits and
// reject nested numbers an MCP/JS caller has already rounded.
func wfIDs(v any, key string) (any, error) {
	switch x := v.(type) {
	case []any:
		for i, value := range x {
			out, err := wfIDs(value, key)
			if err != nil {
				return nil, err
			}
			x[i] = out
		}
	case map[string]any:
		for k, value := range x {
			out, err := wfIDs(value, k)
			if err != nil {
				return nil, err
			}
			x[k] = out
		}
	default:
		if key != "id" && !strings.HasSuffix(key, "Id") && !strings.HasSuffix(key, "Ids") {
			return v, nil
		}
		if key == "bizId" || key == "jobBizId" || v == nil || v == "" {
			return v, nil
		}
		var digits string
		switch n := x.(type) {
		case float64:
			if n < 0 || n > 9007199254740991 || float64(int64(n)) != n {
				return nil, fmt.Errorf("%s 请传十进制 ID 字符串", key)
			}
			digits = strconv.FormatInt(int64(n), 10)
		case json.Number:
			digits = n.String()
		case string:
			digits = n
		default:
			return nil, fmt.Errorf("%s 的类型无效", key)
		}
		num, err := strconv.ParseUint(digits, 10, 63)
		if err != nil || strconv.FormatUint(num, 10) != digits {
			return nil, fmt.Errorf("%s 的 ID 无效", key)
		}
		return digits, nil
	}
	return v, nil
}

type wfReferences struct {
	ids map[string]bool
	biz map[string]string
}

func (c *snailClient) wfJobs(ctx context.Context, ns, group string) (wfReferences, error) {
	refs := wfReferences{map[string]bool{}, map[string]string{}}
	q := url.Values{"size": {"100"}, "groupName": {group}}
	for page := 1; ; page++ {
		q.Set("page", strconv.Itoa(page))
		rows, err := c.wfPage(ctx, ns, "/job/page/list", q)
		if err != nil {
			return refs, err
		}
		items := wfList(rows.Items)
		for _, v := range items {
			row := wfMap(v)
			if row["groupName"] != group {
				continue
			}
			id := wfText(row["id"])
			refs.ids[id] = true
			if biz := wfText(row["bizId"]); biz != "" {
				refs.biz[biz] = id
			}
		}
		if len(items) == 0 || int64(page)*100 >= rows.Total {
			return refs, nil
		}
	}
}

func wfValidateStage(stage map[string]any, refs wfReferences, depth int, count *int) error {
	if depth > 64 {
		return errors.New("工作流节点嵌套超过 64 层")
	}
	nodes := wfList(stage["conditionNodes"])
	kind, err := snailInteger(stage["nodeType"], 1, 3)
	if err != nil || len(nodes) == 0 {
		return errors.New("每个工作流阶段须选择节点类型并包含节点")
	}
	for _, v := range nodes {
		(*count)++
		if *count > 1000 {
			return errors.New("单个工作流最多支持 1000 个节点")
		}
		n := wfMap(v)
		if strings.TrimSpace(wfText(n["nodeName"])) == "" {
			return errors.New("请填写节点名称")
		}
		if _, err := snailInteger(n["priorityLevel"], 0, 2147483647); err != nil {
			return errors.New("节点优先级无效")
		}
		if _, err := snailInteger(n["workflowNodeStatus"], 0, 1); err != nil {
			return errors.New("节点状态无效")
		}
		child := wfMap(n["childNode"])
		if kind == 1 {
			task := wfMap(n["jobTask"])
			id := wfText(task["jobId"])
			if biz := wfText(task["jobBizId"]); biz != "" && refs.biz[biz] != "" {
				id = refs.biz[biz]
				task["jobId"] = id
			}
			if !refs.ids[id] {
				return fmt.Errorf("节点「%s」引用的任务不属于目标分组", wfText(n["nodeName"]))
			}
			// Persist exactly the authorized local reference. An external business
			// ID must never redirect a node to a job in a different group.
			if key := wfText(task["jobBizId"]); key != "" && refs.biz[key] == "" {
				delete(task, "jobBizId")
			}
		}
		if kind == 2 {
			d := wfMap(n["decision"])
			if _, err := snailInteger(d["expressionType"], 1, 3); err != nil || strings.TrimSpace(wfText(d["nodeExpression"])) == "" {
				return errors.New("判断节点须填写表达式并选择引擎")
			}
			if _, err := snailInteger(d["defaultDecision"], 0, 1); err != nil {
				return errors.New("判断节点须指定是否为默认分支")
			}
			if len(wfList(child["conditionNodes"])) == 0 {
				return errors.New("每条判断分支须配置后续节点")
			}
		}
		if len(wfList(child["conditionNodes"])) > 0 {
			if err := wfValidateStage(child, refs, depth+1, count); err != nil {
				return err
			}
		}
	}
	if child := wfMap(stage["childNode"]); len(wfList(child["conditionNodes"])) > 0 {
		return wfValidateStage(child, refs, depth+1, count)
	}
	return nil
}

func wfValidateDefinition(doc map[string]any, group string, refs wfReferences) error {
	if _, err := wfIDs(doc, ""); err != nil {
		return err
	}
	if doc["groupName"] != group || group == "" || strings.TrimSpace(wfText(doc["workflowName"])) == "" {
		return errors.New("工作流须填写名称并属于选中的分组")
	}
	if _, err := snailInteger(doc["workflowStatus"], 0, 1); err != nil {
		return errors.New("请选择工作流状态")
	}
	if strings.TrimSpace(wfText(doc["triggerInterval"])) == "" {
		return errors.New("请设置调度规则")
	}
	if context := wfText(doc["wfContext"]); context != "" {
		var m map[string]any
		if json.Unmarshal([]byte(context), &m) != nil || m == nil {
			return errors.New("工作流上下文必须是 JSON 对象")
		}
	}
	count := 0
	return wfValidateStage(wfMap(doc["nodeConfig"]), refs, 0, &count)
}

func (c *snailClient) wfTransfer(ctx context.Context, ns, api string, p map[string]any) (any, error) {
	group := wfText(p["groupName"])
	if api == "workflow.export" {
		if group == "" {
			return nil, errors.New("请选择导出分组")
		}
		payload := map[string]any{"groupName": group}
		if ids := p["wfExportIds"]; ids != nil {
			for _, value := range wfList(ids) {
				id := wfText(value)
				row, err := c.wfVisible(ctx, ns, "/workflow/page/list", id, url.Values{"groupName": {group}})
				if err != nil {
					return nil, err
				}
				if wfText(row["groupName"]) != group {
					return nil, errors.New("待导出的工作流不属于所选分组")
				}
			}
			payload["workflowIds"] = ids
		}
		return c.exportFile(ctx, ns, "/workflow/export", payload)
	}
	if api == "workflow.save" {
		doc := wfMap(p["wfDefinition"])
		if wfText(doc["bizId"]) != "" && c.capabilities()["businessId"] != true {
			return nil, errors.New("当前服务端不支持工作流业务 ID")
		}
		group = wfText(doc["groupName"])
		if err := c.checkGroup(ctx, ns, group); err != nil {
			return nil, err
		}
		refs, err := c.wfJobs(ctx, ns, group)
		if err != nil {
			return nil, err
		}
		if err = wfValidateDefinition(doc, group, refs); err != nil {
			return nil, err
		}
		id := wfText(p["id"])
		if id != "" {
			current, err := c.wfVisible(ctx, ns, "/workflow/page/list", id, nil)
			if err != nil {
				return nil, err
			}
			if current["groupName"] != group {
				return nil, errors.New("已有工作流不能更换分组")
			}
			doc["id"] = id
			return c.wfResult(ctx, ns, "PUT", "/workflow", doc)
		}
		if doc["id"] != nil && doc["id"] != "" {
			return nil, errors.New("修改现有工作流请传入目标 id")
		}
		delete(doc, "id")
		return c.wfResult(ctx, ns, "POST", "/workflow", doc)
	}
	content := wfText(p["wfContent"])
	var docs []map[string]any
	decoder := json.NewDecoder(bytes.NewBufferString(content))
	decoder.UseNumber()
	if !json.Valid([]byte(content)) || decoder.Decode(&docs) != nil || len(docs) == 0 || len(docs) > 100 {
		return nil, errors.New("导入文件须为 1 至 100 个工作流的 JSON 数组")
	}
	refs, err := c.wfJobs(ctx, ns, group)
	if err != nil {
		return nil, err
	}
	for i, doc := range docs {
		if err = wfValidateDefinition(doc, group, refs); err != nil {
			return nil, fmt.Errorf("第 %d 个工作流：%w", i+1, err)
		}
	}
	if err = c.wfCheckImport(ctx, ns, group, docs); err != nil {
		return nil, err
	}
	buf, err := json.Marshal(docs)
	if err != nil {
		return nil, err
	}
	return c.importFile(ctx, ns, "/workflow/import", string(buf))
}

// 1.9 imports append records. 2.0.2 upserts by business ID (or the source
// ID when absent); do not let an import overwrite another group's definition.
func (c *snailClient) wfCheckImport(ctx context.Context, ns, group string, docs []map[string]any) error {
	if c.capabilities()["businessId"] != true {
		if !strings.Contains(wfText(c.capabilities()["serverVersion"]), "1.9.") {
			return errors.New("请先确认服务端版本再导入工作流")
		}
		return nil
	}
	for _, doc := range docs {
		key := wfText(doc["bizId"])
		if key == "" {
			key = wfText(doc["id"])
		}
		if key == "" {
			continue
		}
		q := url.Values{"bizId": {key}}
		r, err := c.request(ctx, "GET", "/workflow/check-biz-id", ns, q, nil)
		if err != nil {
			return err
		}
		var exists bool
		if err = json.Unmarshal(r.Data, &exists); err != nil {
			return errors.New("无法确认同名工作流业务 ID 是否存在")
		}
		if !exists {
			continue
		}
		q.Set("groupName", group)
		q.Set("size", "100")
		found := false
		for page := 1; ; page++ {
			q.Set("page", strconv.Itoa(page))
			result, err := c.wfPage(ctx, ns, "/workflow/page/list", q)
			if err != nil {
				return err
			}
			items := wfList(result.Items)
			for _, v := range items {
				r := wfMap(v)
				if r["bizId"] == key && r["groupName"] == group {
					found = true
					break
				}
			}
			if found || len(items) == 0 || int64(page)*100 >= result.Total {
				break
			}
		}
		if !found {
			return errors.New("导入文件中的业务 ID 已被其他分组使用")
		}
	}
	return nil
}
