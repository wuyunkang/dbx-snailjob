package main

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
)

type stubService struct {
	probes, closes int
	calls          []string
	args           map[string]any
	probeErr       error
}

func (s *stubService) Probe(context.Context) error { s.probes++; return s.probeErr }
func (s *stubService) Close()                      { s.closes++ }
func (s *stubService) Call(_ context.Context, method string, args map[string]any) (any, error) {
	s.calls = append(s.calls, method)
	s.args = args
	return map[string]any{"method": method}, nil
}

type hostFixture struct {
	host     *pluginHost
	created  []*stubService
	probeErr error
}

func newHostFixture() *hostFixture {
	f := &hostFixture{}
	f.host = newPluginHost(func(c connection, r runtimeEndpoint) (snailService, error) {
		s := &stubService{probeErr: f.probeErr}
		f.created = append(f.created, s)
		return s, nil
	})
	return f
}
func (f *hostFixture) rpc(method, raw string) (any, error) {
	return f.host.handle(context.Background(), method, json.RawMessage(raw))
}

const life = `{"connection":{"id":"a","name":"生产","host":"example.com","password":"secret","external_config":{"namespace_id":"ns-a"}},"runtime":{"host":"127.0.0.1","port":1234}}`

func TestProviderLifecycleAndWorkbench(t *testing.T) {
	f := newHostFixture()
	if _, err := f.rpc("connection/test", life); err != nil {
		t.Fatal(err)
	}
	if f.created[0].probes != 1 || f.created[0].closes != 1 {
		t.Fatal("测试连接应探测并关闭临时会话")
	}
	if _, err := f.rpc("snail/info", `{"connectionId":"a"}`); err == nil {
		t.Fatal("测试连接不应创建工作台会话")
	}
	if _, err := f.rpc("connection/connect", life); err != nil {
		t.Fatal(err)
	}
	val, err := f.rpc("snail/info", `{"connectionId":"a"}`)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"name": "生产", "namespaceId": "ns-a", "readOnly": false}
	if !reflect.DeepEqual(val, want) {
		t.Fatalf("info = %#v", val)
	}
	if _, err = f.rpc("snail/job", `{"connectionId":"a","id":"9007199254740993"}`); err != nil {
		t.Fatal(err)
	}
	s := f.created[1]
	if !reflect.DeepEqual(s.args, map[string]any{"jobId": "9007199254740993", "namespaceId": "ns-a"}) || s.calls[0] != "jobs.get" {
		t.Fatalf("args = %#v, methods = %v", s.args, s.calls)
	}
	if _, err = f.rpc("snail/status", `{"connectionId":"a","namespaceId":"ns-b","id":"3","status":0,"confirmed":true}`); err != nil {
		t.Fatal(err)
	}
	if s.args["namespaceId"] != "ns-b" || s.calls[1] != "jobs.setStatus" {
		t.Fatalf("args = %#v", s.args)
	}
	if _, err = f.rpc("connection/disconnect", `{"connection":{"id":"a"}}`); err != nil {
		t.Fatal(err)
	}
	if s.closes != 1 {
		t.Fatal("连接未关闭")
	}
	if _, err = f.rpc("snail/jobs", `{"connectionId":"a"}`); err == nil {
		t.Fatal("已断开的工作台仍可使用")
	}
}

func TestReconnectFailureRevokesOldSession(t *testing.T) {
	f := newHostFixture()
	if _, err := f.rpc("connection/connect", life); err != nil {
		t.Fatal(err)
	}
	f.probeErr = errors.New("新配置无效")
	if _, err := f.rpc("connection/connect", life); err == nil {
		t.Fatal("重连应失败")
	}
	if _, err := f.rpc("snail/info", `{"connectionId":"a"}`); err == nil {
		t.Fatal("重连失败后保留了旧授权")
	}
	if f.created[0].closes != 1 || f.created[1].closes != 1 {
		t.Fatal("未关闭会话")
	}
}

func TestCancelledWriteDoesNotReachService(t *testing.T) {
	f := newHostFixture()
	if _, err := f.rpc("connection/connect", life); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := f.host.handle(ctx, "snail/trigger", json.RawMessage(`{"connectionId":"a","id":"7","confirmed":true}`))
	if err == nil || len(f.created[0].calls) != 0 {
		t.Fatal("等待执行的操作超时后仍抵达服务")
	}
}

func TestWorkBenchValidatesBeforeDispatch(t *testing.T) {
	f := newHostFixture()
	if _, err := f.rpc("connection/connect", life); err != nil {
		t.Fatal(err)
	}
	cases := [][2]string{
		{"snail/trigger", `{"connectionId":"a","id":"5"}`},
		{"snail/status", `{"connectionId":"a","id":"5","status":2,"confirmed":true}`},
		{"snail/trigger", `{"connectionId":"a","id":5,"confirmed":true}`},
		{"snail/jobs", `{"connectionId":"a","page":0}`},
		{"snail/jobs", `{"connectionId":"a","size":9999}`},
		{"snail/jobs", `{"connectionId":"a","endpoint":"https://elsewhere"}`},
		{"snail/tasks", `{"connectionId":"a","jobId":"5"}`},
	}
	for _, tc := range cases {
		if _, err := f.rpc(tc[0], tc[1]); err == nil {
			t.Errorf("非法请求被接受 %s %s", tc[0], tc[1])
		}
	}
	if len(f.created[0].calls) != 0 {
		t.Fatal("无效参数触发请求")
	}
}
