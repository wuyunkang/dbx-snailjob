package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestOperationsRecipientSecretsAndMutationScope(t *testing.T) {
	mutations := 0
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/snail-job/notify-recipient/page/list" {
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":9007199254740993,"recipientName":"值班","notifyType":1,"notifyAttribute":"{\"webhookUrl\":\"TEST-ONLY-SECRET\"}","otherSecret":"HIDDEN"}]}`)
			return
		}
		if r.Method == "PUT" && r.URL.Path == "/snail-job/notify-recipient" {
			mutations++
			var p map[string]json.RawMessage
			json.NewDecoder(r.Body).Decode(&p)
			if string(p["id"]) != "9007199254740993" || !strings.Contains(string(p["notifyAttribute"]), "TEST-ONLY-SECRET") {
				t.Fatalf("编辑没有保留已有私密渠道配置")
			}
			fmt.Fprint(w, `{"status":1,"data":true}`)
			return
		}
		t.Errorf("unexpected %s %s", r.Method, r.URL)
		w.WriteHeader(404)
	}, false)
	c.token = "synthetic"
	got, err := operationsCall(c, context.Background(), "ops.recipients", "second", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(got)
	if strings.Contains(string(raw), "SECRET") || strings.Contains(string(raw), "HIDDEN") || !strings.Contains(string(raw), `"id":"9007199254740993"`) {
		t.Fatal("接收人列表脱敏或 ID 精度失败")
	}
	args := map[string]any{"id": "9007199254740993", "payload": map[string]any{"recipientName": "新名称", "notifyType": 1}}
	if _, err = operationsCall(c, context.Background(), "ops.recipientEdit", "second", args); err != nil || mutations != 1 {
		t.Fatalf("edit: %v", err)
	}
	args["id"] = "999"
	if _, err = operationsCall(c, context.Background(), "ops.recipientEdit", "second", args); err == nil || mutations != 1 {
		t.Fatal("跨作用域编辑未被拒绝")
	}
}
func TestOperationsReadOnlyAndScopedRollback(t *testing.T) {
	var writes int
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["qa"]}`)
		case "/snail-job/retry-dead-letter/list":
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":18,"groupName":"qa"}]}`)
		case "/snail-job/retry-dead-letter/batch/rollback":
			writes++
			var p map[string]json.RawMessage
			json.NewDecoder(r.Body).Decode(&p)
			if string(p["ids"]) != "[18]" {
				t.Error("错误的回滚格式")
			}
			fmt.Fprint(w, `{"status":1,"data":1}`)
		default:
			t.Errorf("unexpected %s", r.URL)
		}
	}, true)
	c.token = "synthetic"
	args := map[string]any{"groupName": "qa", "ids": []any{"18"}}
	if _, e := operationsCall(c, context.Background(), "ops.deadRollback", "second", args); e == nil || writes > 0 {
		t.Fatal("只读连接执行了回滚")
	}
	c.readOnly = false
	args["ids"] = []any{"18", "19"}
	if _, e := operationsCall(c, context.Background(), "ops.deadRollback", "second", args); e == nil || writes > 0 {
		t.Fatal("回滚了范围外的对象")
	}
	args["ids"] = []any{"18"}
	if _, e := operationsCall(c, context.Background(), "ops.deadRollback", "second", args); e != nil || writes != 1 {
		t.Fatal(e)
	}
}

func TestOperationsGroupedRetryTrendFallsBackToScopedCounts(t *testing.T) {
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["qa"]}`)
		case "/snail-job/dashboard/retry/line":
			if r.URL.Query().Get("groupName") != "qa" {
				t.Error("统计范围被扩大")
			}
			fmt.Fprint(w, `{"status":0,"message":"System exception"}`)
		case "/snail-job/retry-task/list":
			q := r.URL.Query()
			if q.Get("groupName") != "qa" || len(q["datetimeRange"]) != 2 {
				t.Error("缺少分组或双端 ISO 日期")
			}
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":42,"groupName":"qa","taskStatus":4}]}`)
		default:
			t.Error("unexpected request")
			w.WriteHeader(400)
		}
	}, false)
	v, e := operationsCall(c, context.Background(), "ops.trends", "second", map[string]any{"groupName": "qa", "period": "WEEK", "series": "retry"})
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(v)
	if !strings.Contains(string(raw), `"metric":"retryExecutions"`) || !strings.Contains(string(raw), `"failed":1`) {
		t.Fatal("缺少真实执行项失败统计", string(raw))
	}
}

func TestOperationsSceneCannotBindForeignRule(t *testing.T) {
	writes := 0
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["qa"]}`)
		case "/snail-job/notify-config/list":
			fmt.Fprint(w, `{"status":1,"total":0,"data":[]}`)
		default:
			writes++
			fmt.Fprint(w, `{"status":1,"data":true}`)
		}
	}, false)
	args := map[string]any{"groupName": "qa", "payload": map[string]any{"sceneName": "qa", "notifyIds": []any{"999"}}}
	if _, e := operationsCall(c, context.Background(), "ops.sceneAdd", "second", args); e == nil || writes != 0 {
		t.Fatal("接受了其他作用域中的规则")
	}
}
