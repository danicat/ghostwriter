// Copyright 2026 Daniela Petruzalek
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package mcpserver

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/danicat/ghostwriter/internal/recorder"
	"github.com/danicat/ghostwriter/internal/story"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func connectTestServer(t *testing.T, caps *mcp.ClientCapabilities) *mcp.ClientSession {
	t.Helper()

	dataDir := filepath.Join(t.TempDir(), "plugin-data")
	st, err := story.NewStore(dataDir)
	if err != nil {
		t.Fatalf("story.NewStore() error = %v", err)
	}
	srv := New(st, recorder.NewManager())

	ctx := context.Background()
	t1, t2 := mcp.NewInMemoryTransports()
	serverSession, err := srv.MCP().Connect(ctx, t1, nil)
	if err != nil {
		t.Fatalf("server.Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = serverSession.Close() })

	client := mcp.NewClient(&mcp.Implementation{
		Name:    "ghostwriter-test-client",
		Version: "0.2.0",
	}, &mcp.ClientOptions{
		Capabilities: caps,
	})
	clientSession, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatalf("client.Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = clientSession.Close() })

	return clientSession
}

func uiExtensionsCaps() *mcp.ClientCapabilities {
	return &mcp.ClientCapabilities{
		Extensions: map[string]any{
			mcpui.UIExtensionID: map[string]any{},
		},
	}
}

func TestOpenGhostwriterUnboundAndStateless(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())

	// 1. Empty {} launch returns unbound payload.
	res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("CallTool(open_ghostwriter {}) error = %v", err)
	}
	if res.IsError {
		t.Fatalf("CallTool(open_ghostwriter {}) IsError = true, content = %#v", res.Content)
	}
	sc, ok := res.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("StructuredContent = %T, want map[string]any", res.StructuredContent)
	}
	if sc["needsWorkspace"] != true {
		t.Fatalf("needsWorkspace = %#v, want true", sc["needsWorkspace"])
	}
	if sc["workspaceDir"] != "" {
		t.Fatalf("workspaceDir = %#v, want empty string", sc["workspaceDir"])
	}

	// 2. Bind to an explicit workspace, then ensure a subsequent {} call remains unbound.
	ws := t.TempDir()
	boundRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil {
		t.Fatalf("CallTool(open_ghostwriter bound) error = %v", err)
	}
	if boundRes.IsError {
		t.Fatalf("CallTool(open_ghostwriter bound) IsError = true, content = %#v", boundRes.Content)
	}
	boundSC := boundRes.StructuredContent.(map[string]any)
	if boundSC["needsWorkspace"] != false {
		t.Fatalf("needsWorkspace = %#v, want false", boundSC["needsWorkspace"])
	}

	res2, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("second CallTool(open_ghostwriter {}) error = %v", err)
	}
	sc2 := res2.StructuredContent.(map[string]any)
	if sc2["needsWorkspace"] != true || sc2["workspaceDir"] != "" {
		t.Fatalf("second empty open_ghostwriter leaked workspace state: %#v", sc2)
	}
}

func TestAppToolsRequireUICapability(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	ws := t.TempDir()

	t.Run("non_ui_client_rejected", func(t *testing.T) {
		t.Parallel()
		cs := connectTestServer(t, &mcp.ClientCapabilities{})

		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name:      "app_list_stories",
			Arguments: map[string]any{"workspace": ws},
		})
		if err != nil {
			t.Fatalf("CallTool(app_list_stories) protocol error = %v", err)
		}
		if !res.IsError {
			t.Fatalf("app_list_stories IsError = false for non-UI client, want true")
		}
		tc, ok := res.Content[0].(*mcp.TextContent)
		if !ok || !strings.Contains(tc.Text, mcpui.UIExtensionID) {
			t.Fatalf("error content = %#v, want message mentioning %s", res.Content[0], mcpui.UIExtensionID)
		}
	})

	t.Run("ui_client_succeeds", func(t *testing.T) {
		t.Parallel()
		cs := connectTestServer(t, uiExtensionsCaps())

		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name:      "app_list_stories",
			Arguments: map[string]any{"workspace": ws},
		})
		if err != nil {
			t.Fatalf("CallTool(app_list_stories) error = %v", err)
		}
		if res.IsError {
			t.Fatalf("app_list_stories IsError = true, content = %#v", res.Content)
		}
		sc := res.StructuredContent.(map[string]any)
		if sc["workspaceDir"] != story.CanonicalPath(ws) {
			t.Fatalf("workspaceDir = %#v, want %q", sc["workspaceDir"], story.CanonicalPath(ws))
		}
	})
}

func TestBindTokenConcurrentRendezvousAndSingleUse(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())
	ws := t.TempDir()
	canonWS := story.CanonicalPath(ws)

	token := "gw_bind_token_concurrent_0123456789"

	type claimOutcome struct {
		res *mcp.CallToolResult
		err error
	}
	done := make(chan claimOutcome, 1)
	go func() {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_claim_workspace_bind",
			Arguments: map[string]any{
				"bind_token": token,
				"timeout_ms": 2000,
			},
		})
		done <- claimOutcome{res: res, err: err}
	}()

	// Let the concurrent waiter register before open_ghostwriter fulfills the token.
	time.Sleep(25 * time.Millisecond)

	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_ghostwriter",
		Arguments: map[string]any{
			"workspace":  ws,
			"bind_token": token,
		},
	})
	if err != nil {
		t.Fatalf("CallTool(open_ghostwriter) error = %v", err)
	}
	if openRes.IsError {
		t.Fatalf("open_ghostwriter returned error: %#v", openRes.Content)
	}

	outcome := <-done
	if outcome.err != nil {
		t.Fatalf("CallTool(app_claim_workspace_bind) error = %v", outcome.err)
	}
	if outcome.res.IsError {
		t.Fatalf("app_claim_workspace_bind returned error: %#v", outcome.res.Content)
	}
	sc := outcome.res.StructuredContent.(map[string]any)
	if sc["status"] != "bound" || sc["bound"] != true {
		t.Fatalf("claim status/bound = (%#v, %#v), want (bound, true)", sc["status"], sc["bound"])
	}
	if sc["workspace"] != canonWS || sc["workspaceDir"] != canonWS {
		t.Fatalf("workspace/workspaceDir = (%#v, %#v), want %q", sc["workspace"], sc["workspaceDir"], canonWS)
	}
	if sc["story"] == nil {
		t.Fatalf("expected full bootstrap payload with story, got %#v", sc)
	}

	// Single-use deletion: replaying the same token must time out, not re-deliver.
	replayRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_claim_workspace_bind",
		Arguments: map[string]any{
			"bind_token": token,
			"timeout_ms": 40,
		},
	})
	if err != nil {
		t.Fatalf("CallTool(app_claim_workspace_bind replay) error = %v", err)
	}
	if replayRes.IsError {
		t.Fatalf("app_claim_workspace_bind replay returned error: %#v", replayRes.Content)
	}
	replaySC := replayRes.StructuredContent.(map[string]any)
	if replaySC["status"] != "timeout" || replaySC["bound"] != false {
		t.Fatalf("replay status/bound = (%#v, %#v), want (timeout, false)", replaySC["status"], replaySC["bound"])
	}
}

func TestPathConfinementBlocksSensitivePaths(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())

	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatalf("os.UserHomeDir() error = %v", err)
	}

	blockedDirs := []struct {
		name string
		dir  string
	}{
		{name: "etc_evil", dir: "/etc/evil.ghostwriter"},
		{name: "ssh_evil", dir: filepath.Join(home, ".ssh", "evil.ghostwriter")},
	}

	// Minimal 1x1 transparent PNG in base64 for app_export_image.
	tinyPNG := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

	for _, tc := range blockedDirs {
		t.Run("app_sync_story/"+tc.name, func(t *testing.T) {
			res, err := cs.CallTool(ctx, &mcp.CallToolParams{
				Name: "app_sync_story",
				Arguments: map[string]any{
					"storyDir": tc.dir,
					"revision": 0,
				},
			})
			if err != nil {
				t.Fatalf("CallTool(app_sync_story) protocol error = %v", err)
			}
			if !res.IsError {
				t.Fatalf("app_sync_story(%q) IsError = false, want true", tc.dir)
			}
		})

		t.Run("app_export_image/"+tc.name, func(t *testing.T) {
			res, err := cs.CallTool(ctx, &mcp.CallToolParams{
				Name: "app_export_image",
				Arguments: map[string]any{
					"storyDir": tc.dir,
					"filename": "timeline.png",
					"data":     tinyPNG,
				},
			})
			if err != nil {
				t.Fatalf("CallTool(app_export_image) protocol error = %v", err)
			}
			if !res.IsError {
				t.Fatalf("app_export_image(%q) IsError = false, want true", tc.dir)
			}
		})
	}
}
