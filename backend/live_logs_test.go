package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestLargeLogFramesEvictOldestLinesAndPreserveOffset(t *testing.T) {
	var stream liveLog
	for i := 0; i < 80; i++ {
		stream.appendLine(logLine{Message: strings.Repeat("x", 16000)})
	}
	if stream.first == 0 || stream.first+len(stream.lines) != 80 || len(stream.lines)*16000 > 512<<10 {
		t.Fatal(stream.first, len(stream.lines))
	}
}

func TestTrueWebsocketThroughRuntimeAndEndFrame(t *testing.T) {
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/snail-job/websocket" || r.URL.Query().Get("scene") != "JOB_LOG_SCENE" || r.URL.Query().Get("Snail-Job-Auth") != "fixture-token" || r.URL.Query().Get("sid") == "" {
			t.Error("错误的 WS 握手")
			http.NotFound(w, r)
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.CloseNow()
		_, b, e := ws.Read(r.Context())
		if e != nil {
			t.Error(e)
			return
		}
		var arg map[string]json.RawMessage
		json.Unmarshal(b, &arg)
		if string(arg["taskId"]) != "9012345678901234567" {
			t.Error("任务 ID 不准确")
		}
		_ = ws.Write(r.Context(), websocket.MessageText, []byte(`{"time_stamp":"1712345678000","message":"token=fixture-token","level":"INFO"}`))
		_ = ws.Write(r.Context(), websocket.MessageText, []byte("END"))
	}, true)
	c.token = "fixture-token"
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	sock, e := openLogSocket(ctx, c, "JOB_LOG_SCENE", map[string]any{"taskBatchId": json.Number("3"), "taskId": json.Number("9012345678901234567")})
	if e != nil {
		t.Fatal(e)
	}
	defer sock.CloseNow()
	line, end, e := readLogLine(ctx, sock, c.redact)
	if e != nil || end || line.Message != "token=***" {
		t.Fatal(line, end, e)
	}
	_, end, e = readLogLine(ctx, sock, c.redact)
	if e != nil || !end {
		t.Fatal(end, e)
	}
}

func TestClosingSubscriptionCompletesWebSocketHandshake(t *testing.T) {
	status := make(chan websocket.StatusCode, 1)
	c, _ := testSnailClient(t, func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		_, _, _ = ws.Read(r.Context())
		_, _, err = ws.Read(r.Context())
		status <- websocket.CloseStatus(err)
	}, true)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	sock, err := openLogSocket(ctx, c, "JOB_LOG_SCENE", map[string]any{"taskId": 1})
	if err != nil {
		t.Fatal(err)
	}
	handle, err := c.logs.add("ns", sock, nil)
	if err != nil {
		t.Fatal(err)
	}
	c.logs.remove(handle)
	select {
	case code := <-status:
		if code != websocket.StatusNormalClosure {
			t.Fatalf("意外断开，状态 %d", code)
		}
	case <-ctx.Done():
		t.Fatal("关闭握手超时")
	}
}
