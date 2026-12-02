package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

func init() {
	registerDomain([]operation{
		{"read_job_log", "snail/jobLog", "logs.job", "read", "按执行项查询作业日志片段。", "offset limit workflowId workflowBatchId nodeId", "jobId taskBatchId taskId"},
		{"read_retry_log", "snail/retryLog", "logs.retry", "read", "查询重试执行项日志片段。", "offset limit", "retryId retryTaskId groupName"},
		{"", "snail/openJobLog", "logs.openJob", "read", "订阅任务执行日志。", "workflowId workflowBatchId nodeId", "jobId taskBatchId taskId"},
		{"", "snail/openRetryLog", "logs.openRetry", "read", "订阅重试执行日志。", "", "retryId retryTaskId groupName"},
		{"", "snail/pollLog", "logs.poll", "read", "读取日志流最近的片段。", "offset limit", "logHandle"},
		{"", "snail/closeLog", "logs.close", "read", "关闭日志流。", "", "logHandle"},
	}, map[string]fieldRule{"taskId": {"id", "执行项 ID。", 1, 19}, "retryTaskId": {"id", "重试执行项 ID。", 1, 19}, "offset": {"integer", "自日志起点起的偏移，首条为 0。", 0, 2147483647}, "limit": {"integer", "本次最多返回行数。", 1, 200}, "logHandle": {"string", "工作台创建的日志订阅 ID。", 32, 32}}, logOperation)
}

type logLine struct {
	Time      string `json:"time"`
	Level     string `json:"level"`
	Message   string `json:"message"`
	Throwable string `json:"throwable,omitempty"`
}

func (l logLine) bytes() int {
	return len(l.Time) + len(l.Level) + len(l.Message) + len(l.Throwable) + 64
}

// A control byte can occupy six bytes in JSON. Leave space for JSON escaping inside DBX's 1 MiB reply.
const logPageBytes = 128 << 10

func logID() string {
	var b [16]byte
	_, err := rand.Read(b[:])
	if err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func openLogSocket(ctx context.Context, c *snailClient, scene string, request map[string]any) (*websocket.Conn, error) {
	u := c.base
	u.Path += "/websocket"
	u.Scheme = map[string]string{"http": "ws", "https": "wss"}[u.Scheme]
	u.RawQuery = url.Values{"Snail-Job-Auth": {c.token}, "sid": {logID()}, "scene": {scene}}.Encode()
	sock, _, err := websocket.Dial(ctx, u.String(), &websocket.DialOptions{HTTPClient: c.http})
	if err != nil {
		return nil, errors.New("无法连接 SnailJob 日志 WebSocket，请检查反向代理的 Upgrade 配置及登录状态")
	}
	sock.SetReadLimit(256 << 10)
	b, err := json.Marshal(request)
	if err == nil {
		err = sock.Write(ctx, websocket.MessageText, b)
	}
	if err != nil {
		sock.CloseNow()
		return nil, errors.New("发送日志订阅失败")
	}
	return sock, nil
}
func readLogLine(ctx context.Context, s *websocket.Conn, redact func(string) string) (logLine, bool, error) {
	_, b, e := s.Read(ctx)
	if e != nil {
		return logLine{}, false, errors.New("日志流已断开，请重新打开")
	}
	if string(b) == "END" {
		return logLine{}, true, nil
	}
	var v map[string]any
	decoder := json.NewDecoder(bytes.NewReader(b))
	decoder.UseNumber()
	if decoder.Decode(&v) != nil || v == nil {
		return logLine{}, false, errors.New("SnailJob 日志帧格式无效")
	}
	field := func(k string) string {
		if v[k] == nil {
			return ""
		}
		s := redact(fmt.Sprint(v[k]))
		if len(s) > 16384 {
			n := 16384
			for !utf8.RuneStart(s[n]) {
				n--
			}
			s = s[:n] + "…"
		}
		return s
	}
	return logLine{field("time_stamp"), field("level"), field("message"), field("throwable")}, false, nil
}
func logTarget(ctx context.Context, c *snailClient, ns string, p map[string]any, retry bool) (string, map[string]any, error) {
	if retry {
		group := jobFieldString(p, "groupName")
		if err := c.checkGroup(ctx, ns, group); err != nil {
			return "", nil, err
		}
		retryID, e := snailID(p, "retryId")
		if e != nil {
			return "", nil, e
		}
		task, e := snailID(p, "retryTaskId")
		if e != nil {
			return "", nil, e
		}
		for page := 1; ; page++ {
			list, e := opsPage(ctx, c, ns, "retryExecutions", map[string]any{"groupName": group, "retryId": retryID, "page": page, "size": 100}, false)
			if e != nil {
				return "", nil, e
			}
			rows := list.Items.([]map[string]any)
			for _, r := range rows {
				if r["id"] == task && r["groupName"] == group && r["retryId"] == retryID {
					return "RETRY_LOG_SCENE", map[string]any{"groupName": group, "retryTaskId": json.Number(task), "size": 50}, nil
				}
			}
			if len(rows) == 0 || int64(page)*100 >= list.Total {
				return "", nil, errors.New("此重试记录中找不到执行项")
			}
		}
	}
	job, e := snailID(p, "jobId")
	if e != nil {
		return "", nil, e
	}
	batch, e := snailID(p, "taskBatchId")
	if e != nil {
		return "", nil, e
	}
	task, e := snailID(p, "taskId")
	if e != nil {
		return "", nil, e
	}
	if e = jobBatchScope(c, ctx, ns, p, job, batch); e != nil {
		return "", nil, e
	}
	return "JOB_LOG_SCENE", map[string]any{"jobId": json.Number(job), "taskBatchId": json.Number(batch), "taskId": json.Number(task), "size": 50}, nil
}

type liveLogStore struct {
	mu       sync.Mutex
	sessions map[string]*liveLog
}
type liveLog struct {
	mu    sync.Mutex
	ns    string
	sock  *websocket.Conn
	lines []logLine
	bytes int
	first int
	end   bool
	err   string
	idle  *time.Timer
}

func (l *liveLog) appendLine(line logLine) {
	l.lines = append(l.lines, line)
	l.bytes += line.bytes()
	for len(l.lines) > 512 || l.bytes > 512<<10 {
		l.bytes -= l.lines[0].bytes()
		l.lines[0] = logLine{}
		l.lines = l.lines[1:]
		l.first++
	}
}

func (s *liveLogStore) closeAll() {
	s.mu.Lock()
	sessions := s.sessions
	s.sessions = nil
	s.mu.Unlock()
	for _, l := range sessions {
		l.idle.Stop()
		go l.sock.Close(websocket.StatusNormalClosure, "")
	}
}
func (s *liveLogStore) remove(id string) {
	s.mu.Lock()
	l := s.sessions[id]
	delete(s.sessions, id)
	s.mu.Unlock()
	if l != nil {
		l.idle.Stop()
		go l.sock.Close(websocket.StatusNormalClosure, "")
	}
}
func (s *liveLogStore) add(ns string, sock *websocket.Conn, secrets []string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.sessions) >= 8 {
		sock.CloseNow()
		return "", errors.New("当前连接打开的日志过多，请先关闭其他日志")
	}
	if s.sessions == nil {
		s.sessions = map[string]*liveLog{}
	}
	id := logID()
	l := &liveLog{ns: ns, sock: sock}
	s.sessions[id] = l
	l.idle = time.AfterFunc(90*time.Second, func() { s.remove(id) })
	redact := func(v string) string {
		for _, secret := range secrets {
			if secret != "" {
				v = strings.ReplaceAll(v, secret, "***")
			}
		}
		return v
	}
	go func() {
		defer sock.Close(websocket.StatusNormalClosure, "")
		for {
			line, done, e := readLogLine(context.Background(), sock, redact)
			l.mu.Lock()
			if done || e != nil {
				l.end = true
				if e != nil {
					l.err = e.Error()
				}
				l.mu.Unlock()
				return
			}
			l.appendLine(line)
			l.mu.Unlock()
		}
	}()
	return id, nil
}

type logSlice struct {
	Items   []logLine `json:"items"`
	Next    int       `json:"next"`
	Done    bool      `json:"done"`
	Dropped int       `json:"dropped"`
	Error   string    `json:"error,omitempty"`
}

func logOperation(c *snailClient, ctx context.Context, api, ns string, p map[string]any) (any, error) {
	offset, limit := 0, 100
	if p["offset"] != nil {
		offset, _ = snailInteger(p["offset"], 0, 2147483647)
	}
	if p["limit"] != nil {
		var e error
		limit, e = snailInteger(p["limit"], 1, 200)
		if e != nil {
			return nil, e
		}
	}
	if api == "logs.poll" || api == "logs.close" {
		h := jobFieldString(p, "logHandle")
		store := &c.logs
		store.mu.Lock()
		v := store.sessions[h]
		if v == nil || v.ns != ns {
			store.mu.Unlock()
			return nil, errors.New("日志订阅已失效")
		}
		v.idle.Reset(90 * time.Second)
		store.mu.Unlock()
		if api == "logs.close" {
			store.remove(h)
			return true, nil
		}
		v.mu.Lock()
		defer v.mu.Unlock()
		skipped := 0
		if offset < v.first {
			skipped = v.first - offset
			offset = v.first
		}
		start := min(max(offset-v.first, 0), len(v.lines))
		stop, used := start, 0
		for stop < len(v.lines) && stop-start < limit && used+v.lines[stop].bytes() <= logPageBytes {
			used += v.lines[stop].bytes()
			stop++
		}
		return logSlice{append([]logLine{}, v.lines[start:stop]...), v.first + stop, v.end && stop == len(v.lines), skipped, v.err}, nil
	}
	retry := api == "logs.retry" || api == "logs.openRetry"
	scene, request, e := logTarget(ctx, c, ns, p, retry)
	if e != nil {
		return nil, e
	}
	sock, e := openLogSocket(ctx, c, scene, request)
	if e != nil {
		return nil, e
	}
	if api == "logs.openJob" || api == "logs.openRetry" {
		id, e := c.logs.add(ns, sock, []string{c.token, c.loginDigest, c.password})
		if e != nil {
			return nil, e
		}
		return map[string]string{"logHandle": id}, nil
	}
	defer sock.Close(websocket.StatusNormalClosure, "")
	readCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	res := logSlice{Items: []logLine{}, Next: offset}
	used := 0
	for n := 0; len(res.Items) < limit; n++ {
		line, end, e := readLogLine(readCtx, sock, c.redact)
		if e != nil {
			if readCtx.Err() != nil {
				return res, nil
			}
			return nil, e
		}
		if end {
			res.Done = true
			break
		}
		if n >= offset {
			if used+line.bytes() > logPageBytes {
				break
			}
			used += line.bytes()
			res.Items = append(res.Items, line)
			res.Next++
		}
	}
	return res, nil
}
