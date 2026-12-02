package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"time"

	sdk "github.com/t8y2/dbx/plugins/sdk/go/dbx-plugin-sdk"
)

const pluginID = "local.snailjob"
const pluginVersion = "0.2.2"

func (h *pluginHost) Handle(_ sdk.RequestContext, method string, raw json.RawMessage, _ *sdk.Emitter) (any, *sdk.PluginError) {
	// The workbench waits 30 seconds. Bound the whole sequence, including queueing
	// and permission checks, so a delayed mutation cannot start after that window.
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	result, err := h.handle(ctx, method, raw)
	if errors.Is(err, errUnknownMethod) {
		return nil, sdk.MethodNotFound(method)
	}
	if err != nil {
		return nil, sdk.NewError(-32000, err.Error())
	}
	return result, nil
}

func main() {
	host := newPluginHost(func(c connection, r runtimeEndpoint) (snailService, error) { return newSnailClient(c, r) })
	server := sdk.NewServer(sdk.Metadata{ID: pluginID, Version: pluginVersion, Capabilities: []string{"connections"}}, host)
	if err := server.Serve(); err != nil {
		log.Fatal(err)
	}
}
