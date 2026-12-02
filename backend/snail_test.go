package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

const snailTestJobID = "9061234567890123456"

func testSnailClient(t *testing.T, handler http.HandlerFunc, readOnly bool) (*snailClient, string) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	target, _ := url.Parse(server.URL)
	host, port, _ := net.SplitHostPort(target.Host)
	num, _ := strconv.Atoi(port)
	client, err := newSnailClient(connection{Host: "console.example", Port: 8080, Username: "qa", Password: "test-password", ReadOnly: readOnly, Config: map[string]any{"namespace_id": "second"}}, runtimeEndpoint{Host: host, Port: num})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client, server.URL
}

func loginFixture(w http.ResponseWriter, r *http.Request) {
	fmt.Fprint(w, `{"status":1,"data":{"token":"mock-session","namespaceIds":[{"id":5,"uniqueId":"first","name":"A"},{"id":9,"uniqueId":"second","name":"B"}]}}`)
}

func TestSnailWebContract(t *testing.T) {
	var writes []string
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "console.example:8080" {
			t.Errorf("unexpected target %s", r.Host)
		}
		if r.URL.Path == "/snail-job/auth/login" {
			if r.Method != "POST" {
				t.Error(r.Method)
			}
			var args map[string]string
			if err := json.NewDecoder(r.Body).Decode(&args); err != nil || args["username"] != "qa" || args["password"] != "dfb450efddbb5387197c84460623675b" {
				t.Error("incorrect login payload")
			}
			loginFixture(w, r)
			return
		}
		if r.Header.Get("SNAIL-JOB-AUTH") != "mock-session" || r.Header.Get("SNAIL-JOB-NAMESPACE-ID") != "second" {
			t.Errorf("missing scope: %s", r.URL.Path)
		}
		q := r.URL.Query()
		switch r.URL.Path {
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["workers"]}`)
		case "/snail-job/job/job-name/list":
			if q.Get("jobId") != snailTestJobID {
				t.Errorf("bad jobId %s", q.Get("jobId"))
			}
			fmt.Fprintf(w, `{"status":1,"data":[{"id":%s}]}`, snailTestJobID)
		case "/snail-job/job/page/list":
			if q.Get("jobName") != "月报&备份" || q.Get("groupName") != "workers" || q.Get("page") != "2" || q.Get("size") != "10" || q.Get("jobStatus") != "0" {
				t.Error(q)
			}
			fmt.Fprintf(w, `{"status":1,"total":12,"data":[{"id":%s,"jobStatus":0,"notifyIds":[%s]}]}`, snailTestJobID, snailTestJobID)
		case "/snail-job/job/" + snailTestJobID:
			fmt.Fprintf(w, `{"status":1,"data":{"id":%s,"groupName":"workers","jobName":"月报"}}`, snailTestJobID)
		case "/snail-job/job/status", "/snail-job/job/trigger":
			var args map[string]json.RawMessage
			if err := json.NewDecoder(r.Body).Decode(&args); err != nil {
				t.Error(err)
			}
			if r.URL.Path == "/snail-job/job/status" {
				if r.Method != "PUT" || string(args["id"]) != snailTestJobID || string(args["status"]) != "1" {
					t.Error("invalid status payload", args)
				}
			} else if r.Method != "POST" || string(args["jobId"]) != snailTestJobID || string(args["tmpArgsStr"]) != `"{\"a\":1}"` {
				t.Error("invalid trigger payload", args)
			}
			writes = append(writes, r.URL.Path)
			fmt.Fprint(w, `{"status":1,"data":true}`)
		case "/snail-job/job/batch/list":
			if q.Get("jobId") != snailTestJobID {
				t.Error(q)
			}
			if q.Get("taskBatchStatus") == "3" {
				fmt.Fprint(w, `{"status":1,"data":[],"total":0}`)
			} else {
				fmt.Fprintf(w, `{"status":1,"data":[{"id":23,"jobId":%s}],"total":1}`, snailTestJobID)
			}
		case "/snail-job/job/task/list":
			if q.Get("jobId") != snailTestJobID || q.Get("taskBatchId") != "23" {
				t.Error(q)
			}
			fmt.Fprint(w, `{"status":1,"data":[{"id":24,"taskStatus":3,"resultMessage":"ok"}],"total":1}`)
		default:
			http.NotFound(w, r)
		}
	}, false)
	ctx := context.Background()
	if err := client.Probe(ctx); err != nil {
		t.Fatal(err)
	}
	call := func(method string, p map[string]any) string {
		t.Helper()
		if p == nil {
			p = map[string]any{}
		}
		p["namespaceId"] = "second"
		v, err := client.Call(ctx, method, p)
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		b, _ := json.Marshal(v)
		return string(b)
	}
	if ns := call("namespaces.list", nil); !strings.Contains(ns, `"items":[{"id":"second","name":"B"}`) || strings.Contains(ns, "mock-session") {
		t.Error(ns)
	}
	jobs := call("jobs.list", map[string]any{"page": 2, "size": 10, "groupName": "workers", "jobName": "月报&备份", "jobStatus": 0})
	for _, want := range []string{`"total":12`, `"id":"` + snailTestJobID + `"`, `"notifyIds":["` + snailTestJobID + `"]`, `"jobStatus":0`} {
		if !strings.Contains(jobs, want) {
			t.Errorf("want %s in %s", want, jobs)
		}
	}
	call("jobs.get", map[string]any{"jobId": snailTestJobID})
	call("jobs.setStatus", map[string]any{"jobId": snailTestJobID, "status": 1})
	call("jobs.trigger", map[string]any{"jobId": snailTestJobID, "tmpArgsStr": `{"a":1}`})
	if len(writes) != 2 {
		t.Fatal(writes)
	}
	call("batches.list", map[string]any{"jobId": snailTestJobID, "taskBatchStatus": 3})
	call("tasks.list", map[string]any{"jobId": snailTestJobID, "taskBatchId": "23"})
}

func TestSnailScopeAndReadOnly(t *testing.T) {
	for _, ro := range []bool{true, false} {
		writes := 0
		client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/snail-job/auth/login":
				loginFixture(w, r)
			case "/snail-job/job/job-name/list":
				fmt.Fprint(w, `{"status":1,"data":[]}`)
			case "/snail-job/job/status", "/snail-job/job/trigger":
				writes++
			default:
				t.Error("unexpected request", r.URL.Path)
			}
		}, ro)
		ctx := context.Background()
		if err := client.Probe(ctx); err != nil {
			t.Fatal(err)
		}
		for _, p := range []map[string]any{{"namespaceId": "missing", "jobId": "1"}, {"namespaceId": "second", "jobId": "1"}, {"namespaceId": "second", "jobId": "12/3"}} {
			if _, err := client.Call(ctx, "jobs.trigger", p); err == nil {
				t.Error("unexpected success")
			}
		}
		if writes != 0 {
			t.Fatal("unexpected writes")
		}
	}
}

func TestSnailRedirectAndLoginFailures(t *testing.T) {
	count := 0
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { count++ }))
	defer other.Close()
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, other.URL, 307) }, false)
	if err := client.Probe(context.Background()); err == nil || count != 0 {
		t.Fatalf("redirect forwarded login: %d, %v", count, err)
	}
	client, _ = testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"status":0,"message":"bad password: test-password"}`)
	}, false)
	if err := client.Probe(context.Background()); err == nil || strings.Contains(err.Error(), "test-password") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestSnailLoginMatchesWebForm(t *testing.T) {
	// Captured from the SnailJob login form with synthetic input and a local HTTP interceptor.
	for _, tc := range []struct{ name, input, wire string }{
		{"ASCII", "Sample-Pass!234", "f5968f61e6030830290e2a3ae2b8e4ce"},
		{"surrounding spaces", "  Sample-Pass!234  ", "fed8abe5b86a6b7592b3394804373a8b"},
		{"UTF-16 including surrogate pair", "　测 试&+/=🔒　", "3c23271b55d92e2d76e3ec54ca6fcd63"},
		{"32 hex characters are still a password", "0123456789abcdef0123456789abcdef", "8516ac99dc60603295de7bdb6a153530"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const username = " QA 用户 "
			count := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				count++
				var body map[string]string
				if r.Method != "POST" || r.URL.Path != "/snail-job/auth/login" ||
					json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 2 ||
					body["username"] != username || body["password"] != tc.wire {
					t.Error("登录请求与浏览器提交内容不符")
				}
				// A rejecting server can echo submitted data. Neither form of the credential may reach DBX.
				_ = json.NewEncoder(w).Encode(map[string]any{"status": 0, "message": "credentials: " + tc.wire + " / " + tc.input})
			}))
			t.Cleanup(server.Close)
			target, _ := url.Parse(server.URL)
			port, _ := strconv.Atoi(target.Port())
			client, err := newSnailClient(connection{Host: target.Hostname(), Port: port, Username: username, Password: tc.input}, runtimeEndpoint{})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(client.Close)
			err = client.Probe(context.Background())
			if err == nil || strings.Contains(err.Error(), tc.input) || strings.Contains(err.Error(), tc.wire) {
				t.Fatal("登录错误应屏蔽原密码和已提交的摘要")
			}
			if count != 1 {
				t.Fatalf("登录请求数为 %d，应为 1", count)
			}
		})
	}
}

func TestSnailAmbiguousTriggerAndResultSecrets(t *testing.T) {
	triggers := 0
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/auth/login":
			loginFixture(w, r)
		case "/snail-job/job/job-name/list":
			fmt.Fprint(w, `{"status":1,"data":[{"id":19}]}`)
		case "/snail-job/job/19":
			fmt.Fprint(w, `{"status":1,"data":{"id":19,"groupName":"workers","argsStr":"password=test-password"}}`)
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["workers"]}`)
		case "/snail-job/job/task/list":
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":101,"resultMessage":"test-password / mock-session / report OK","createDt":"2026-12-01 08:03:04"}]}`)
		case "/snail-job/job/batch/list":
			fmt.Fprint(w, `{"status":1,"total":1,"data":[{"id":20,"jobId":19}]}`)
		case "/snail-job/job/trigger":
			triggers++
			// Simulate an upstream that accepted the request and lost the response.
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			conn.Close()
		default:
			t.Error(r.URL.Path)
		}
	}, false)
	ctx := context.Background()
	if err := client.Probe(ctx); err != nil {
		t.Fatal(err)
	}
	p := map[string]any{"namespaceId": "second", "jobId": "19", "taskBatchId": "20"}
	_, err := client.Call(ctx, "jobs.trigger", p)
	if err == nil || !strings.Contains(err.Error(), "执行记录") || triggers != 1 {
		t.Errorf("lost confirmation: count=%d err=%v", triggers, err)
	}
	for _, method := range []string{"jobs.get", "tasks.list"} {
		result, err := client.Call(ctx, method, p)
		if err != nil {
			t.Fatal(err)
		}
		wire, _ := json.Marshal(result)
		if strings.Contains(string(wire), "test-password") || strings.Contains(string(wire), "mock-session") {
			t.Errorf("connection credential exposed in %s", method)
		}
		if method == "tasks.list" && (!strings.Contains(string(wire), "report OK") || !strings.Contains(string(wire), "2026-12-01 08:03:04")) {
			t.Error("lost result content or wall-clock time")
		}
	}
}

func TestSnailPaginationAndForbiddenGroup(t *testing.T) {
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/auth/login":
			loginFixture(w, r)
		case "/snail-job/group/all/group-name/list":
			fmt.Fprint(w, `{"status":1,"data":["allowed"]}`)
		case "/snail-job/job/job-name/list":
			fmt.Fprint(w, `{"status":1,"data":[{"id":81}]}`)
		case "/snail-job/job/81":
			fmt.Fprint(w, `{"status":1,"data":{"id":81,"groupName":"other"}}`)
		default:
			t.Error("unexpected downstream request", r.URL.Path)
		}
	}, false)
	ctx := context.Background()
	if err := client.Probe(ctx); err != nil {
		t.Fatal(err)
	}
	for _, p := range []map[string]any{{"size": 0}, {"size": 101}, {"page": 0}, {"page": 1.5}, {"groupName": "other"}} {
		p["namespaceId"] = "second"
		if _, err := client.Call(ctx, "jobs.list", p); err == nil {
			t.Error(p)
		}
	}
	if _, err := client.Call(ctx, "jobs.trigger", map[string]any{"namespaceId": "second", "jobId": "81"}); err == nil {
		t.Error("cross-group write accepted")
	}
}

func TestSnailHistoricalBatchVisibility(t *testing.T) {
	taskReads, pages := 0, 0
	client, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/snail-job/auth/login":
			loginFixture(w, r)
		case "/snail-job/job/job-name/list":
			fmt.Fprint(w, `{"status":1,"data":[]}`) // The task definition was removed.
		case "/snail-job/job/batch/list":
			pages++
			q := r.URL.Query()
			if q.Get("jobId") != "42" || r.Header.Get("SNAIL-JOB-NAMESPACE-ID") != "second" {
				t.Error("missing scope", q)
			}
			p, _ := strconv.Atoi(q.Get("page"))
			size, _ := strconv.Atoi(q.Get("size"))
			rows := []map[string]int{}
			for i := (p - 1) * size; i < p*size && i < 800; i++ {
				rows = append(rows, map[string]int{"id": 2500 - 2*i, "jobId": 42})
			}
			json.NewEncoder(w).Encode(map[string]any{"status": 1, "total": 800, "data": rows})
		case "/snail-job/job/task/list":
			taskReads++
			fmt.Fprint(w, `{"status":1,"total":0,"data":[]}`)
		default:
			t.Error(r.URL.Path)
		}
	}, false)
	ctx := context.Background()
	if err := client.Probe(ctx); err != nil {
		t.Fatal(err)
	}
	p := map[string]any{"namespaceId": "second", "jobId": "42", "taskBatchId": "906"}
	if _, err := client.Call(ctx, "tasks.list", p); err != nil {
		t.Fatal(err)
	}
	if taskReads != 1 || pages > 5 {
		t.Fatalf("taskReads=%d pages=%d", taskReads, pages)
	}
	p["taskBatchId"] = "905"
	if _, err := client.Call(ctx, "tasks.list", p); err == nil || taskReads != 1 {
		t.Error("unlisted batch was accessible")
	}
}
