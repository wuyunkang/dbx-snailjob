package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestWorkflowImportScopesJobReferencesAndKeepsLongIDs(t *testing.T) {
	const id = "9123456789012345678"
	doc := map[string]any{"workflowName": "流水线", "workflowStatus": json.Number("0"), "groupName": "ops", "triggerInterval": "60",
		"nodeConfig": map[string]any{"nodeType": json.Number("1"), "conditionNodes": []any{map[string]any{
			"nodeName": "工序", "workflowNodeStatus": json.Number("1"), "priorityLevel": json.Number("1"), "jobTask": map[string]any{"jobId": json.Number(id), "jobBizId": "old-local-ref"},
		}}}}
	refs := wfReferences{map[string]bool{id: true}, map[string]string{}}
	if err := wfValidateDefinition(doc, "ops", refs); err != nil {
		t.Fatal(err)
	}
	task := wfMap(wfMap(wfList(wfMap(doc["nodeConfig"])["conditionNodes"])[0])["jobTask"])
	if task["jobId"] != id || task["jobBizId"] != nil {
		t.Fatal(task)
	}
	task["jobId"] = "333"
	if wfValidateDefinition(doc, "ops", refs) == nil {
		t.Fatal("forbidden task reference accepted")
	}
	task["jobId"] = float64(9007199254740992)
	if wfValidateDefinition(doc, "ops", refs) == nil {
		t.Fatal("rounded ID accepted")
	}
}

func TestWorkflowBusinessIDRequiresSupportedConsole(t *testing.T) {
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/snail-job/system/version" {
			fmt.Fprint(w, `{"status":1,"data":"1.9.0"}`)
			return
		}
		t.Error("unexpected request", r.URL.Path)
		http.NotFound(w, r)
	}, false)
	_, err := workflowCall(client, context.Background(), "workflow.save", "second", map[string]any{"wfDefinition": map[string]any{"groupName": "ops", "bizId": "businessKey"}})
	if err == nil || !strings.Contains(err.Error(), "业务 ID") {
		t.Fatal(err)
	}
}

func TestWorkflowExportRejectsDifferentGroup(t *testing.T) {
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["target","other"]}`)
		case "/snail-job/workflow/page/list":
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":"14","groupName":"other"}]}`)
		default:
			t.Error("unexpected export", r.URL.Path)
			http.NotFound(w, r)
		}
	}, false)
	_, err := workflowCall(client, context.Background(), "workflow.export", "second", map[string]any{"groupName": "target", "wfExportIds": []any{"14"}})
	if err == nil || !strings.Contains(err.Error(), "分组") {
		t.Fatal(err)
	}
}

func TestWorkflowRunChecksBatchBeforeControllingNode(t *testing.T) {
	writes := 0
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/auth/login":
			loginFixture(w, r)
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["allowed"]}`)
		case "/snail-job/workflow/batch/page/list":
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":43,"workflowId":22,"groupName":"allowed"}]}`)
		case "/snail-job/workflow/batch/43":
			fmt.Fprint(w, `{"status":1,"data":{"id":22,"groupName":"allowed","nodeConfig":{"conditionNodes":[{"id":11,"jobBatchList":[{"id":30,"jobId":7}]}]}}}`)
		case "/snail-job/workflow/node/retry/11/43":
			writes++
			fmt.Fprint(w, `{"status":1,"data":true}`)
		default:
			t.Error("unexpected route", r.URL.Path)
		}
	}, false)
	ctx := context.Background()
	if err := client.Probe(ctx); err != nil {
		t.Fatal(err)
	}
	p := map[string]any{"workflowId": "22", "workflowBatchId": "43", "nodeId": "10", "wfCommand": "retry"}
	if _, err := workflowCall(client, ctx, "workflow.nodeAction", "second", p); err == nil {
		t.Fatal("foreign node accepted")
	}
	p["nodeId"] = "11"
	if _, err := workflowCall(client, ctx, "workflow.nodeAction", "second", p); err != nil || writes != 1 {
		t.Fatal(err, writes)
	}
	if err := client.checkWorkflowJobBatch(ctx, "second", "22", "43", "11", "7", "30"); err != nil {
		t.Fatal(err)
	}
	if err := client.checkWorkflowJobBatch(ctx, "second", "22", "43", "11", "9", "30"); err == nil {
		t.Fatal("unexpected job")
	}
}

func TestWorkflowGraphPreservesBranchesAndEnforcesNodeBatch(t *testing.T) {
	data := map[string]any{"nodeType": 2, "conditionNodes": []any{
		map[string]any{"id": "10", "childNode": map[string]any{"nodeType": 1, "conditionNodes": []any{map[string]any{"id": "12", "jobBatchList": []any{map[string]any{"id": "21", "jobId": "42"}}}}}},
	}, "childNode": map[string]any{"nodeType": 1, "conditionNodes": []any{map[string]any{"id": "16"}}}}
	if wfNode(data, "16") == nil || wfNode(data, "12") == nil || wfNode(data, "55") != nil {
		t.Fatal("incorrect graph walk")
	}
	if !wfNodeBatch(wfNode(data, "12"), "42", "21") || wfNodeBatch(wfNode(data, "10"), "42", "21") {
		t.Fatal("invalid node/batch association")
	}
}

func TestWorkflowWriteChecksMembership(t *testing.T) {
	writes := 0
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/auth/login":
			loginFixture(w, r)
		case "/snail-job/workflow/page/list":
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":"45","groupName":"ops","workflowStatus":0}]}`)
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["ops"]}`)
		case "/snail-job/workflow/trigger":
			writes++
			fmt.Fprint(w, `{"status":1,"data":true}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}, false)
	ctx := context.Background()
	if err := client.Probe(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := workflowCall(client, ctx, "workflow.trigger", "second", map[string]any{"id": "48"}); err == nil {
		t.Fatal("cross-scope id accepted")
	}
	if _, err := workflowCall(client, ctx, "workflow.trigger", "second", map[string]any{"id": "45"}); err != nil {
		t.Fatal(err)
	}
	if writes != 1 {
		t.Fatal(writes)
	}
}
