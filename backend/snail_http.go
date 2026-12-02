package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

type snailNamespace struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type snailClient struct {
	base                                 url.URL
	http                                 *http.Client
	username, password, token, preferred string
	loginDigest                          string
	readOnly                             bool
	namespaces                           []snailNamespace
	versionOnce                          sync.Once
	serverVersion                        string
	logs                                 liveLogStore
}

func newSnailClient(c connection, runtime runtimeEndpoint) (*snailClient, error) {
	scheme, _ := c.Config["scheme"].(string)
	if scheme == "" {
		scheme = "http"
	}
	if scheme != "https" && scheme != "http" {
		return nil, errors.New("协议必须为 HTTP 或 HTTPS")
	}
	host := strings.Trim(strings.TrimSpace(c.Host), "[]")
	if host == "" || strings.ContainsAny(host, "/?#@\\ \r\n\t") || (strings.Contains(host, ":") && net.ParseIP(host) == nil) {
		return nil, errors.New("请输入有效的控制台主机名或 IP 地址")
	}
	port := c.Port
	if port == 0 {
		port = 8080
	}
	if port < 1 || port > 65535 {
		return nil, errors.New("控制台端口无效")
	}
	if strings.TrimSpace(c.Username) == "" || c.Password == "" {
		return nil, errors.New("请输入 SnailJob 用户名和密码")
	}
	path, ok := c.Config["base_path"].(string)
	if !ok {
		path = "/snail-job"
	}
	path = strings.Trim(strings.TrimSpace(path), "/")
	if strings.ContainsAny(path, "?#\\") {
		return nil, errors.New("控制台路径无效")
	}
	for _, part := range strings.Split(path, "/") {
		if part == "." || part == ".." {
			return nil, errors.New("控制台路径无效")
		}
	}
	if path != "" {
		path = "/" + path
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	if runtime.Host != "" || runtime.Port != 0 {
		targetHost := strings.Trim(runtime.Host, "[]")
		if targetHost == "" {
			targetHost = host
		}
		targetPort := runtime.Port
		if targetPort == 0 {
			targetPort = port
		}
		if targetPort < 1 || targetPort > 65535 {
			return nil, errors.New("DBX 连接端口无效")
		}
		target := net.JoinHostPort(targetHost, strconv.Itoa(targetPort))
		dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
		// Tunnel only the socket; keep the configured Host header and TLS server name.
		transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, target)
		}
	}
	preferred, _ := c.Config["namespace_id"].(string)
	return &snailClient{
		base:     url.URL{Scheme: scheme, Host: net.JoinHostPort(host, strconv.Itoa(port)), Path: path},
		http:     &http.Client{Transport: transport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		username: c.Username, password: c.Password, preferred: preferred, readOnly: c.isReadOnly(),
		loginDigest: webLoginDigest(c.Password),
	}, nil
}

// Match the console's ts-md5 appendAsciiStr: Uint8Array keeps the low byte
// of each JavaScript UTF-16 code unit, including both halves of a surrogate pair.
func webLoginDigest(password string) string {
	units := utf16.Encode([]rune(password))
	input := make([]byte, len(units))
	for i, unit := range units {
		input[i] = byte(unit)
	}
	digest := md5.Sum(input)
	return hex.EncodeToString(digest[:])
}

func (c *snailClient) Close() {
	c.logs.closeAll()
	c.http.CloseIdleConnections()
	c.password, c.loginDigest, c.token = "", "", ""
	c.namespaces = nil
}

func (c *snailClient) Probe(ctx context.Context) error {
	env, err := c.request(ctx, "POST", "/auth/login", "", nil, map[string]string{"username": c.username, "password": c.loginDigest})
	if err != nil {
		return err
	}
	var user struct {
		Token      string `json:"token"`
		Namespaces []struct {
			UniqueID string `json:"uniqueId"`
			Name     string `json:"name"`
		} `json:"namespaceIds"`
	}
	if err = json.Unmarshal(env.Data, &user); err != nil || user.Token == "" {
		return errors.New("SnailJob 登录响应缺少会话令牌，请检查控制台路径与版本")
	}
	scopes := make([]snailNamespace, 0, len(user.Namespaces))
	for _, ns := range user.Namespaces {
		if ns.UniqueID != "" {
			scopes = append(scopes, snailNamespace{ns.UniqueID, ns.Name})
		}
	}
	for i, ns := range scopes {
		if ns.ID == c.preferred {
			scopes[0], scopes[i] = scopes[i], scopes[0]
			break
		}
	}
	c.token, c.namespaces = user.Token, scopes
	return nil
}

type snailEnvelope struct {
	Status  json.Number     `json:"status"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
	Total   *int64          `json:"total"`
}

func (c *snailClient) request(ctx context.Context, method, path, namespace string, query url.Values, payload any) (snailEnvelope, error) {
	var envelope snailEnvelope
	u := c.base
	u.Path += path
	u.RawQuery = query.Encode()
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return envelope, err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), body)
	if err != nil {
		return envelope, err
	}
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if namespace != "" {
		req.Header.Set("SNAIL-JOB-AUTH", c.token)
		req.Header.Set("SNAIL-JOB-NAMESPACE-ID", namespace)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return envelope, unconfirmedSnailRequest(path, fmt.Errorf("请求 SnailJob 失败：%w", err))
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return envelope, errors.New("SnailJob 拒绝访问，请核对权限或重新连接")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		err := fmt.Errorf("SnailJob 返回 HTTP %d，请检查控制台地址和路径", resp.StatusCode)
		if resp.StatusCode >= 500 {
			err = unconfirmedSnailRequest(path, err)
		}
		return envelope, err
	}
	const limit = 8 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return envelope, unconfirmedSnailRequest(path, fmt.Errorf("读取 SnailJob 响应失败：%w", err))
	}
	if len(data) > limit {
		return envelope, unconfirmedSnailRequest(path, errors.New("SnailJob 响应超过 8 MiB，请缩小分页范围"))
	}
	if err = json.Unmarshal(data, &envelope); err != nil || envelope.Status == "" {
		return envelope, unconfirmedSnailRequest(path, errors.New("响应并非有效的 SnailJob 管理接口数据，请检查控制台地址和路径"))
	}
	if envelope.Status != "1" {
		message := c.redact(strings.TrimSpace(envelope.Message))
		if message == "" {
			message = "请求被拒绝"
		}
		return envelope, fmt.Errorf("SnailJob（%s）：%s", envelope.Status, message)
	}
	return envelope, nil
}

func unconfirmedSnailRequest(path string, err error) error {
	switch path {
	case "/job/trigger":
		return fmt.Errorf("未收到执行确认，请先查看执行记录再决定是否重试。%w", err)
	case "/job/status":
		return fmt.Errorf("未收到状态变更确认，请刷新任务后核对状态。%w", err)
	default:
		return err
	}
}

func (c *snailClient) redact(value string) string {
	for _, secret := range []string{c.loginDigest, c.token, c.password} {
		if secret != "" {
			value = strings.ReplaceAll(value, secret, "***")
		}
	}
	return value
}

// Decode Java Long identifiers without passing them through an IEEE-754 number.
func (c *snailClient) snailData(raw json.RawMessage) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, errors.New("SnailJob 响应缺少有效数据")
	}
	return c.normalize(value, ""), nil
}

func (c *snailClient) normalize(value any, key string) any {
	switch v := value.(type) {
	case map[string]any:
		for k, item := range v {
			v[k] = c.normalize(item, k)
		}
	case []any:
		for i, item := range v {
			v[i] = c.normalize(item, key)
		}
	case json.Number:
		if key == "id" || strings.HasSuffix(key, "Id") || strings.HasSuffix(key, "Ids") {
			return v.String()
		}
	case string:
		switch key {
		case "argsStr", "resultMessage", "extAttrs", "description", "executorInfo":
			// These fields can contain echoed request data. Keep identifiers and
			// user-entered business output intact except for this session's secrets.
			return c.redact(v)
		}
	}
	return value
}
