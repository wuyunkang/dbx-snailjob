package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestImportExportUseNativeProtocol(t *testing.T) {
	fixture := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("SNAIL-JOB-AUTH") != "token" || r.Header.Get("SNAIL-JOB-NAMESPACE-ID") != "space" {
			t.Error("file request missing scope")
		}
		switch r.URL.Path {
		case "/job/import":
			f, header, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
				return
			}
			defer f.Close()
			b, _ := io.ReadAll(f)
			if !strings.HasSuffix(header.Filename, ".json") || string(b) != "[]" {
				t.Error("unexpected multipart file")
			}
			io.WriteString(w, `{"status":1,"data":null}`)
		case "/job/export":
			io.WriteString(w, `[{"id":9223372036854775807}]`)
		default:
			io.WriteString(w, `{"status":0,"message":"token 拒绝操作"}`)
		}
	}))
	defer fixture.Close()
	target, _ := url.Parse(fixture.URL)
	c := &snailClient{base: *target, http: fixture.Client(), token: "token"}
	if _, err := c.importFile(context.Background(), "space", "/job/import", "[]"); err != nil {
		t.Fatal(err)
	}
	data, err := c.exportFile(context.Background(), "space", "/job/export", map[string]any{})
	if err != nil || data != `[{"id":9223372036854775807}]` {
		t.Fatal(data, err)
	}
	if _, err = c.exportFile(context.Background(), "space", "/bad", nil); err == nil || strings.Contains(err.Error(), "token") {
		t.Fatal("exported error envelope or credentials", err)
	}
}

func TestCompositeInputsRejectImpreciseIDs(t *testing.T) {
	r := fieldRule{"ids", "ID", 1, 100}
	if !r.accepts([]any{"9223372036854775807"}) || r.accepts([]any{42.0}) || r.accepts([]any{}) || r.accepts([]any{"03"}) {
		t.Fatal("ID list accepted invalid identifiers")
	}
	rule := fieldRule{"object", "配置", 0, 0}
	if !rule.accepts(map[string]any{"a": 1}) || rule.accepts([]any{}) {
		t.Fatal("object rule")
	}
}

func TestScopedNamespaceDiscovery(t *testing.T) {
	op, _ := operationFor("list_namespaces", true)
	params, err := op.prepare(map[string]any{"namespaceId": "only-this"}, sessionInfo{})
	if err != nil || params["namespaceId"] != "only-this" {
		t.Fatal("授权范围不应在发现时被丢弃", params, err)
	}
	c := &snailClient{token: "token", namespaces: []snailNamespace{{"only-this", "一"}, {"private", "二"}}}
	value, err := c.Call(context.Background(), "namespaces.list", params)
	data, _ := json.Marshal(value)
	if err != nil || strings.Contains(string(data), "private") {
		t.Fatal(string(data), err)
	}
}

func TestMCPResultMasksNestedSecretsAndPreservesLongIDs(t *testing.T) {
	raw, err := encodeToolValue(snailPage{[]any{map[string]any{"id": "9223372036854775807", "api_key": "test-api", "notifyAttribute": "opaque", "wfContext": `{"retryCount":12,"webhookUrl":"https://invalid/private"}`}}, 1})
	if err != nil || strings.Contains(string(raw), "test-api") || strings.Contains(string(raw), "opaque") || strings.Contains(string(raw), "invalid/private") || !strings.Contains(string(raw), "9223372036854775807") {
		t.Fatalf("未安全编码 MCP 结果")
	}
}
