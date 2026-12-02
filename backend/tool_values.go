package main

import (
	"bytes"
	"encoding/json"
	"strings"
)

// The workbench retains editable documents. Tool results have a separate
// projection because agent transcripts may persist beyond the DBX session.
func encodeToolValue(value any) ([]byte, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var document any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err = decoder.Decode(&document); err != nil {
		return nil, err
	}
	result, changed := redactToolFields(document, 0)
	if !changed {
		return raw, nil
	}
	return json.Marshal(result)
}

var toolKeyNormalizer = strings.NewReplacer("_", "", "-", "")

func redactToolFields(value any, embedded int) (any, bool) {
	changed := false
	switch data := value.(type) {
	case map[string]any:
		for k, v := range data {
			switch strings.ToLower(toolKeyNormalizer.Replace(k)) {
			case "token", "accesstoken", "refreshtoken", "apikey", "secret", "secretkey", "signkey", "password", "authorization", "webhook", "webhookurl", "notifyattribute":
				data[k] = "***"
				changed = true
			default:
				next, edit := redactToolFields(v, embedded)
				if edit {
					data[k] = next
					changed = true
				}
			}
		}
	case []any:
		for i, v := range data {
			next, edit := redactToolFields(v, embedded)
			if edit {
				data[i] = next
				changed = true
			}
		}
	case string:
		trimmed := strings.TrimSpace(data)
		if embedded >= 2 || len(trimmed) < 2 || (trimmed[0] != '{' && trimmed[0] != '[') || !json.Valid([]byte(trimmed)) {
			return value, false
		}
		var item any
		decoder := json.NewDecoder(strings.NewReader(trimmed))
		decoder.UseNumber()
		if decoder.Decode(&item) != nil {
			return value, false
		}
		next, edit := redactToolFields(item, embedded+1)
		if edit {
			encoded, err := json.Marshal(next)
			if err == nil {
				return string(encoded), true
			}
		}
	}
	return value, changed
}
