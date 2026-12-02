package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
)

type domainHandler func(*snailClient, context.Context, string, string, map[string]any) (any, error)
type domainRoute struct {
	handle domainHandler
	fields map[string]fieldRule
	access string
}

var domainRoutes = map[string]domainRoute{}

func registerDomain(ops []operation, rules map[string]fieldRule, handle domainHandler) {
	for _, op := range ops {
		if _, exists := domainRoutes[op.api]; exists {
			panic("重复操作 " + op.api)
		}
		domainRoutes[op.api] = domainRoute{handle, rules, op.access}
		operations = append(operations, op)
	}
	for key, rule := range rules {
		if _, exists := fieldRules[key]; !exists {
			fieldRules[key] = rule
		}
	}
}

const configFileLimit = 4 << 20

// Both supported console versions export JSON arrays and import a multipart field named file.
func (c *snailClient) importFile(ctx context.Context, ns, path, content string) (any, error) {
	if c.readOnly {
		return nil, errors.New("当前连接为只读")
	}
	if len(content) > configFileLimit || !json.Valid([]byte(content)) || !strings.HasPrefix(strings.TrimSpace(content), "[") {
		return nil, errors.New("请选择 4 MiB 以内的 JSON 配置数组")
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "snailjob.json")
	if err != nil {
		return nil, err
	}
	if _, err = io.WriteString(part, content); err != nil {
		return nil, err
	}
	if err = writer.Close(); err != nil {
		return nil, err
	}
	data, err := c.transfer(ctx, ns, path, writer.FormDataContentType(), &body)
	if err != nil {
		return nil, err
	}
	var env snailEnvelope
	if json.Unmarshal(data, &env) != nil || env.Status == "" {
		return nil, errors.New("未收到导入回执，请刷新列表核对结果")
	}
	if env.Status != "1" {
		return nil, fmt.Errorf("SnailJob 拒绝导入：%s", c.redact(env.Message))
	}
	if string(env.Data) == "false" {
		return nil, errors.New("SnailJob 未接受导入")
	}
	return true, nil
}

func (c *snailClient) exportFile(ctx context.Context, ns, path string, payload any) (string, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	data, err := c.transfer(ctx, ns, path, "application/json", bytes.NewReader(b))
	if err != nil {
		return "", err
	}
	if !json.Valid(data) || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("[")) {
		var env snailEnvelope
		if json.Unmarshal(data, &env) == nil && env.Message != "" {
			return "", fmt.Errorf("SnailJob 导出失败：%s", c.redact(env.Message))
		}
		return "", errors.New("服务端没有返回 JSON 配置数组")
	}
	return string(data), nil
}
func (c *snailClient) transfer(ctx context.Context, ns, path, contentType string, body io.Reader) ([]byte, error) {
	u := c.base
	u.Path += path
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("SNAIL-JOB-AUTH", c.token)
	req.Header.Set("SNAIL-JOB-NAMESPACE-ID", ns)
	response, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("未收到文件请求回执，请核对结果：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("SnailJob 文件请求返回 HTTP %d", response.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(response.Body, configFileLimit+1))
	if len(b) > configFileLimit {
		return nil, errors.New("导出超过 4 MiB，请缩小导出范围")
	}
	return b, err
}
