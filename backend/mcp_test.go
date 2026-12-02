package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestMCPDiscoveryAndLifecycleBoundCalls(t *testing.T) {
	f := newHostFixture()
	v, err := f.rpc("mcp/tools", `{}`)
	if err != nil {
		t.Fatal(err)
	}
	var catalog struct {
		Tools []struct {
			Name        string
			InputSchema struct{ Properties map[string]any }
			Annotations map[string]bool
		}
	}
	b, _ := json.Marshal(v)
	if err = json.Unmarshal(b, &catalog); err != nil {
		t.Fatal(err)
	}
	reads := map[string]bool{"list_jobs": true, "get_job": true, "list_runs": true, "list_tasks": true, "list_namespaces": true, "list_groups": true, "trigger_job": false, "set_job_status": false}
	var manifest struct {
		Contributions []struct {
			Type  string
			Tools map[string]struct{ Access string }
		}
	}
	raw, _ := os.ReadFile("../manifest.json")
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatal(err)
	}
	declared := map[string]struct{ Access string }{}
	for _, c := range manifest.Contributions {
		if c.Type == "mcp" {
			declared = c.Tools
		}
	}
	if len(catalog.Tools) != len(declared) || len(catalog.Tools) > 64 || len(f.created) != 0 {
		t.Fatalf("MCP 清单 %d 与实际发现 %d 必须一致且不超出 DBX 上限", len(declared), len(catalog.Tools))
	}
	for _, tool := range catalog.Tools {
		meta, ok := declared[tool.Name]
		if !ok || (meta.Access == "read") != tool.Annotations["readOnlyHint"] || (meta.Access == "full") != tool.Annotations["destructiveHint"] {
			t.Errorf("工具声明错误 %s", tool.Name)
		}
		if legacy, exists := reads[tool.Name]; exists {
			if legacy != tool.Annotations["readOnlyHint"] {
				t.Fatal("旧工具访问级别改变", tool.Name)
			}
			delete(reads, tool.Name)
		}
		for field, v := range tool.InputSchema.Properties {
			prop := v.(map[string]any)
			if prop["type"] == "" {
				t.Errorf("未声明参数 %s.%s", tool.Name, field)
			}
		}
		if tool.Name == "create_job" || tool.Name == "create_alert_rule" || tool.Name == "save_workflow" {
			key := map[string]string{"create_job": "definition", "create_alert_rule": "payload", "save_workflow": "wfDefinition"}[tool.Name]
			obj := tool.InputSchema.Properties[key].(map[string]any)
			if obj["properties"] == nil {
				t.Fatalf("%s 缺少可供 Agent 使用的配置字段", tool.Name)
			}
		}
		if tool.InputSchema.Properties["endpoint"] != nil {
			t.Fatal("暴露了 endpoint")
		}
	}
	if len(reads) > 0 {
		t.Fatal("旧工具缺失", reads)
	}
	call := func(tool, args, lifecycle string) (bool, string) {
		raw := `{"tool":"` + tool + `","arguments":` + args + `,"lifecycle":` + lifecycle + `}`
		result, err := f.rpc("mcp/call", raw)
		if err != nil {
			t.Fatal(err)
		}
		var reply struct {
			IsError bool
			Content []struct{ Text string }
		}
		b, _ := json.Marshal(result)
		if err = json.Unmarshal(b, &reply); err != nil || len(reply.Content) != 1 {
			t.Fatalf("%v %s", err, b)
		}
		return reply.IsError, reply.Content[0].Text
	}
	for _, args := range []string{`{"connectionId":"other","id":"4"}`, `{"id":4}`, `{"id":"4","host":"other"}`} {
		if bad, _ := call("get_job", args, life); !bad {
			t.Fatalf("被接受 %s", args)
		}
	}
	if bad, _ := call("trigger_job", `{"id":"7","confirmed":true}`, strings.Replace(life, `"name":`, `"read_only":true,"name":`, 1)); !bad {
		t.Fatal("只读连接执行了任务")
	}
	if bad, _ := call("trigger_job", `{"id":"7"}`, life); !bad {
		t.Fatal("未确认即执行")
	}
	if bad, _ := call("list_jobs", `{}`, `{}`); !bad {
		t.Fatal("无生命周期信息")
	}
	if len(f.created) != 0 {
		t.Fatal("验证前建立了网络连接")
	}
	if bad, msg := call("get_job", `{"id":"4"}`, life); bad {
		t.Fatal(msg)
	}
	if len(f.created) != 1 || f.created[0].probes != 1 || f.created[0].closes != 1 {
		t.Fatal("独立 MCP 调用未正确清理")
	}
	if _, err = f.rpc("snail/info", `{"connectionId":"a"}`); err == nil {
		t.Fatal("MCP 会话泄漏到工作台")
	}
}
