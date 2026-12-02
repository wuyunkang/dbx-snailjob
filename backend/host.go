package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
)

type connection struct {
	ID              string           `json:"id"`
	Name            string           `json:"name"`
	Host            string           `json:"host"`
	Port            int              `json:"port"`
	Username        string           `json:"username"`
	Password        string           `json:"password"`
	Config          map[string]any   `json:"external_config"`
	ReadOnly        bool             `json:"read_only"`
	TransportLayers []transportLayer `json:"transport_layers"`
}

type transportLayer struct {
	Type    string `json:"type"`
	Enabled *bool  `json:"enabled"`
}

type runtimeEndpoint struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}
type lifecycle struct {
	Connection connection      `json:"connection"`
	Runtime    runtimeEndpoint `json:"runtime"`
}

func (c connection) isReadOnly() bool {
	return c.ReadOnly || c.Config["readOnly"] == true || c.Config["read_only"] == true
}

type snailService interface {
	Probe(context.Context) error
	Call(context.Context, string, map[string]any) (any, error)
	Close()
}
type serviceFactory func(connection, runtimeEndpoint) (snailService, error)

type sessionInfo struct {
	name, namespaceID string
	readOnly          bool
}

func describe(c connection) sessionInfo {
	ns, _ := c.Config["namespace_id"].(string)
	return sessionInfo{c.Name, ns, c.isReadOnly()}
}

type hostSession struct {
	mu     sync.Mutex
	client snailService
	info   sessionInfo
}

type pluginHost struct {
	// DBX may reconnect the same identity while requests are still in flight.
	// Only lifecycle changes serialize globally; calls on separate connections run independently.
	lifecycleMu sync.Mutex
	mu          sync.RWMutex
	sessions    map[string]*hostSession
	open        serviceFactory
}

func newPluginHost(open serviceFactory) *pluginHost {
	return &pluginHost{sessions: make(map[string]*hostSession), open: open}
}

func (h *pluginHost) connect(ctx context.Context, life lifecycle) (snailService, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	client, err := h.open(life.Connection, life.Runtime)
	if err != nil {
		return nil, err
	}
	if err = client.Probe(ctx); err != nil {
		client.Close()
		return nil, err
	}
	return client, nil
}

func (h *pluginHost) disconnect(id string) {
	h.mu.Lock()
	old := h.sessions[id]
	delete(h.sessions, id)
	h.mu.Unlock()
	if old != nil {
		old.mu.Lock()
		old.client.Close()
		old.client = nil
		old.mu.Unlock()
	}
}

func (h *pluginHost) provider(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	var life lifecycle
	if err := json.Unmarshal(raw, &life); err != nil {
		return nil, errors.New("连接配置格式无效")
	}
	id := life.Connection.ID
	if method != "connection/test" && strings.TrimSpace(id) == "" {
		return nil, errors.New("缺少 DBX 连接 ID")
	}
	if method != "connection/test" {
		h.lifecycleMu.Lock()
		defer h.lifecycleMu.Unlock()
		h.disconnect(id)
	}
	if method != "connection/disconnect" {
		client, err := h.connect(ctx, life)
		if err != nil {
			return nil, err
		}
		if method == "connection/test" {
			client.Close()
			return map[string]any{"success": true, "message": "SnailJob 连接成功"}, nil
		}
		h.mu.Lock()
		h.sessions[id] = &hostSession{client: client, info: describe(life.Connection)}
		h.mu.Unlock()
	}
	return map[string]any{"success": true}, nil
}

var errDisconnected = errors.New("连接已断开，请从 DBX 重新连接")
var errUnknownMethod = errors.New("不支持的 RPC 方法")

func (h *pluginHost) handle(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	switch method {
	case "connection/test", "connection/connect", "connection/disconnect":
		return h.provider(ctx, method, raw)
	case "mcp/tools":
		return discoverTools(), nil
	case "mcp/call":
		return h.mcpCall(ctx, raw), nil
	}
	op, ok := operationFor(method, false)
	if !ok && method != "snail/info" && method != "snail/scopes" {
		return nil, fmt.Errorf("%w %s", errUnknownMethod, method)
	}
	var args map[string]any
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if err := decoder.Decode(&args); err != nil || args == nil {
		return nil, errors.New("工作台参数必须是对象")
	}
	id, _ := args["connectionId"].(string)
	if id == "" {
		return nil, errors.New("请从 DBX 连接打开工作台")
	}
	h.mu.RLock()
	session := h.sessions[id]
	h.mu.RUnlock()
	if session == nil {
		return nil, errDisconnected
	}
	session.mu.Lock()
	defer session.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, errors.New("等待任务操作超时，本次操作未发送")
	}
	if session.client == nil {
		return nil, errDisconnected
	}
	if method == "snail/info" {
		info := session.info
		reply := map[string]any{"name": info.name, "namespaceId": info.namespaceID, "readOnly": info.readOnly}
		if client, ok := session.client.(interface{ capabilities() map[string]any }); ok {
			for k, v := range client.capabilities() {
				reply[k] = v
			}
		}
		return reply, nil
	}
	if method == "snail/scopes" {
		v, err := session.client.Call(ctx, "namespaces.list", nil)
		if err != nil {
			return nil, err
		}
		page, ok := v.(snailPage)
		if !ok {
			return nil, errors.New("命名空间列表无效")
		}
		rows, _ := page.Items.([]snailNamespace)
		ids := make([]string, 0, len(rows))
		for _, row := range rows {
			ids = append(ids, row.ID)
		}
		return map[string]any{"values": ids}, nil
	}
	params, err := op.prepare(args, session.info)
	if err != nil {
		return nil, err
	}
	return session.client.Call(ctx, op.api, params)
}
