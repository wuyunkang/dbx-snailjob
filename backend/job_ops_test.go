package main

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestJobDefinitionAndVersion(t *testing.T) {
	params := map[string]any{"groupName": "ops", "jobName": "样本", "executorInfo": "periodic", "triggerInterval": "90", "jobStatus": 1}
	out, err := jobDefinition(params, nil, false)
	if err != nil || out["triggerInterval"] != "90" || out["groupName"] != "ops" {
		t.Fatalf("%v %v", out, err)
	}
	if _, err := jobDefinition(map[string]any{"jobName executorInfo": "x"}, params, false); err == nil {
		t.Fatal("组合字段不应进入 SnailJob 配置")
	}
	if _, err = jobDefinition(map[string]any{"jobName": "x", "groupName": "ops", "executorInfo": "x", "triggerInterval": "0"}, nil, false); err == nil {
		t.Fatal("非法固定间隔")
	}
	_, err = jobDefinition(map[string]any{"jobName": "x", "groupName": "a", "executorInfo": "x", "triggerInterval": "1", "bizId": "special"}, nil, false)
	if err == nil {
		t.Fatal("旧版业务编号不受支持")
	}
	for v, want := range map[string]bool{"2.0.2": true, "v2.1.0": true, "2.0.1": false, "": false, "1.7.4": false} {
		if hasJobBusinessID(v) != want {
			t.Errorf("version %s", v)
		}
	}
}
func TestCronContractAndBatchScope(t *testing.T) {
	writes := 0
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/auth/login":
			loginFixture(w, r)
		case "/snail-job/system/version":
			fmt.Fprint(w, `{"status":1,"data":"2.0.2"}`)
		case "/snail-job/job/cron":
			if r.URL.Query().Get("cron") != "0 * * * * ?" {
				t.Error(r.URL.Query())
			}
			fmt.Fprint(w, `{"status":1,"data":["2026-12-02 08:00:00"]}`)
		case "/snail-job/job/batch/list":
			fmt.Fprint(w, `{"status":1,"data":[],"total":0}`)
		default:
			writes++
			http.NotFound(w, r)
		}
	}, false)
	ctx := context.Background()
	if e := c.Probe(ctx); e != nil {
		t.Fatal(e)
	}
	v, e := jobOperation(c, ctx, "jobs.cron", "second", map[string]any{"cron": "0 * * * * ?"})
	if e != nil || !strings.Contains(fmt.Sprint(v), "2026-12-02") {
		t.Fatal(v, e)
	}
	if _, e = jobOperation(c, ctx, "batches.stop", "second", map[string]any{"jobId": "19", "taskBatchId": "7"}); e == nil || writes != 0 {
		t.Fatalf("跨范围写入 %v %d", e, writes)
	}
}

func TestExportRestoresScheduledTimesInServerTimezoneAndKeepsLongIDs(t *testing.T) {
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/snail-job/job/page/list" || r.URL.Query().Get("groupName") != "scoped" {
			t.Error("导出应使用当前分组的任务分页查询")
		}
		fmt.Fprint(w, `{"status":1,"data":[{"id":9007199254740993,"triggerInterval":"[\"2031-02-03 08:21:09\"]"}],"total":1}`)
	}, true)
	raw := `[{"id":9007199254740993,"groupName":"scoped","triggerType":5,"triggerInterval":"[{\"time\":1920000000000}]","notifyIds":[9007199254740995]}]`
	actual, err := c.exportJobSchedules(context.Background(), "second", raw)
	if err != nil || !strings.Contains(actual, "2031-02-03 08:21:09") || !strings.Contains(actual, "9007199254740993") || !strings.Contains(actual, "9007199254740995") {
		t.Fatal(actual, err)
	}
}

func TestOfficialTimeImportNeedsExplicitSourceZoneAndRespectsDST(t *testing.T) {
	schedule := `[{"time":1892448062000},{"time":1876550462000}]`
	job := map[string]any{"triggerType": 5, "triggerInterval": schedule}
	for _, zone := range []string{"", "Local", "Invalid/Location"} {
		if _, err := convertImportedJobTimes(job, zone); err == nil {
			t.Errorf("应拒绝源时区 %q", zone)
		}
	}
	changed, err := convertImportedJobTimes(job, "America/New_York")
	if err != nil || !changed || job["triggerInterval"] != `["2029-12-20 03:01:02","2029-06-19 04:01:02"]` {
		t.Fatal(job, err)
	}
	if changed, err = convertImportedJobTimes(job, ""); err != nil || changed {
		t.Fatal(job, err)
	}
}
