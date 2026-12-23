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

func TestOpenGhostwriterUnboundScratchAndSessionRestore(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())

	// 1. Empty {} launch opens directly into an interactive unbound scratch canvas (no Connect Workspace wall).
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
	if sc["needsWorkspace"] != false || sc["workspaceBound"] != false || sc["isScratch"] != true {
		t.Fatalf("unbound scratch flags = (needs=%#v, bound=%#v, scratch=%#v), want (false, false, true)",
			sc["needsWorkspace"], sc["workspaceBound"], sc["isScratch"])
	}
	if sc["story"] == nil {
		t.Fatalf("expected initial blank scratch story, got nil")
	}
	scratchURI, _ := sc["scratchResourceUri"].(string)
	if !strings.HasPrefix(scratchURI, "ghostwriter://scratch/") {
		t.Fatalf("scratchResourceUri = %q, want ghostwriter://scratch/...", scratchURI)
	}
	// Verify native MCP resource read on the scratch story.json URI.
	readRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: scratchURI})
	if err != nil {
		t.Fatalf("ReadResource(%q) error = %v", scratchURI, err)
	}
	if len(readRes.Contents) == 0 || !strings.Contains(readRes.Contents[0].Text, "Untitled Story") {
		t.Fatalf("ReadResource(%q) unexpected contents: %#v", scratchURI, readRes.Contents)
	}

	// 2. Bind to an explicit workspace, then simulate closing & reopening the side pane
	// (empty open_ghostwriter {} and app_bootstrap) and verify the bound workspace is preserved.
	ws := t.TempDir()
	canonWS := story.CanonicalPath(ws)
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
	if boundSC["workspaceBound"] != true || boundSC["workspaceDir"] != canonWS {
		t.Fatalf("bound payload = (bound=%#v, dir=%#v), want (true, %q)", boundSC["workspaceBound"], boundSC["workspaceDir"], canonWS)
	}

	// Reopen via empty open_ghostwriter {}
	res2, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("second CallTool(open_ghostwriter {}) error = %v", err)
	}
	sc2 := res2.StructuredContent.(map[string]any)
	if sc2["workspaceBound"] != true || sc2["workspaceDir"] != canonWS {
		t.Fatalf("reopened empty open_ghostwriter lost bound workspace: %#v", sc2)
	}

	// Reopen via app_bootstrap (iframe reload after closing/reopening side pane)
	bootRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_bootstrap",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("CallTool(app_bootstrap) error = %v", err)
	}
	bootSC := bootRes.StructuredContent.(map[string]any)
	if bootSC["workspaceBound"] != true || bootSC["workspaceDir"] != canonWS {
		t.Fatalf("app_bootstrap lost bound workspace: %#v", bootSC)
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
	if replaySC["status"] != "pending" || replaySC["bound"] != false {
		t.Fatalf("replay status/bound = (%#v, %#v), want (pending, false)", replaySC["status"], replaySC["bound"])
	}
}

func TestBindRejectionViaBindError(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())
	token := "gw_bind_token_reject_01234567890"
	wantReason := "No active workspace is attached to this conversation."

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

	time.Sleep(25 * time.Millisecond)

	rejRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_ghostwriter",
		Arguments: map[string]any{
			"bind_token": token,
			"bind_error": wantReason,
		},
	})
	if err != nil {
		t.Fatalf("open_ghostwriter(bind_error) error = %v", err)
	}
	if rejRes.IsError {
		t.Fatalf("open_ghostwriter(bind_error) IsError = true: %#v", rejRes.Content)
	}

	outcome := <-done
	if outcome.err != nil {
		t.Fatalf("app_claim_workspace_bind error = %v", outcome.err)
	}
	if outcome.res.IsError {
		t.Fatalf("app_claim_workspace_bind IsError = true: %#v", outcome.res.Content)
	}
	sc := outcome.res.StructuredContent.(map[string]any)
	if sc["status"] != "rejected" || sc["bound"] != false || sc["reason"] != wantReason {
		t.Fatalf("rejected claim = %#v, want status=rejected bound=false reason=%q", sc, wantReason)
	}
}

func TestTwoTierSettingsGlobalAndWorkspace(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())
	ws := t.TempDir()

	// Bind workspace first
	if _, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	}); err != nil {
		t.Fatalf("open_ghostwriter error = %v", err)
	}

	// Save global setting
	res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_settings",
		Arguments: map[string]any{
			"scope": "global",
			"patch": map[string]any{"showGrid": false, "defaultFormat": "blog_post"},
		},
	})
	if err != nil || res.IsError {
		t.Fatalf("app_save_settings(global) failed: err=%v res=%#v", err, res)
	}

	// Override showGrid in workspace tier
	res, err = cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_settings",
		Arguments: map[string]any{
			"scope": "workspace",
			"patch": map[string]any{"showGrid": true},
		},
	})
	if err != nil || res.IsError {
		t.Fatalf("app_save_settings(workspace) failed: err=%v res=%#v", err, res)
	}
	sc := res.StructuredContent.(map[string]any)
	prefs := sc["preferences"].(map[string]any)
	if prefs["showGrid"] != true || prefs["defaultFormat"] != "blog_post" {
		t.Fatalf("merged effective preferences = %#v, want showGrid=true defaultFormat=blog_post", prefs)
	}

	// Reset workspace key override -> falls back to global showGrid=false
	resetRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_reset_settings",
		Arguments: map[string]any{"key": "showGrid"},
	})
	if err != nil || resetRes.IsError {
		t.Fatalf("app_reset_settings failed: err=%v res=%#v", err, resetRes)
	}
	resetSC := resetRes.StructuredContent.(map[string]any)
	resetPrefs := resetSC["preferences"].(map[string]any)
	if resetPrefs["showGrid"] != false {
		t.Fatalf("after reset showGrid = %#v, want false (from global)", resetPrefs["showGrid"])
	}
}

func TestUnboundHomeOpenSaveAndConfinement(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())

	// 1. Open unbound scratch canvas
	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter({}) failed: err=%v res=%#v", err, openRes)
	}
	sc := openRes.StructuredContent.(map[string]any)
	stMap := sc["story"].(map[string]any)
	stMap["title"] = "My Home Story"

	// 2. Save Copy As into a directory under $HOME
	saveParent := filepath.Join(fakeHome, "Documents")
	saveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_story_as",
		Arguments: map[string]any{
			"story":     stMap,
			"targetDir": saveParent,
		},
	})
	if err != nil || saveRes.IsError {
		t.Fatalf("app_save_story_as($HOME/Documents) failed: err=%v res=%#v", err, saveRes)
	}
	saveSC := saveRes.StructuredContent.(map[string]any)
	savedPath, _ := saveSC["savedPath"].(string)
	if !strings.HasSuffix(savedPath, "my-home-story.ghostwriter") {
		t.Fatalf("savedPath = %q, want suffix my-home-story.ghostwriter", savedPath)
	}

	// 3. Load that $HOME story back via app_load_story
	loadRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_load_story",
		Arguments: map[string]any{"storyDir": savedPath},
	})
	if err != nil || loadRes.IsError {
		t.Fatalf("app_load_story(%q) failed: err=%v res=%#v", savedPath, err, loadRes)
	}

	// 4. Reject saving outside $HOME when unbound
	outside := t.TempDir()
	badSave, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_story_as",
		Arguments: map[string]any{
			"story":     stMap,
			"targetDir": outside,
		},
	})
	if err != nil {
		t.Fatalf("app_save_story_as(outside) protocol error = %v", err)
	}
	if !badSave.IsError {
		t.Fatalf("app_save_story_as(%q) outside $HOME succeeded, want error", outside)
	}
}

func TestScratchStoryDirNeverLeaksWorkspaceAndNormalizesNodes(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())

	// 1. Open unbound scratch story
	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter({}) failed: err=%v res=%#v", err, openRes)
	}
	sc := openRes.StructuredContent.(map[string]any)
	stMap := sc["story"].(map[string]any)
	scratchStoryDir := stMap["folderPath"].(string)

	// 2. Refresh via open_ghostwriter(story_dir=<scratchStoryDir>) -> MUST stay unbound!
	refreshRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"story_dir": scratchStoryDir},
	})
	if err != nil || refreshRes.IsError {
		t.Fatalf("open_ghostwriter(scratch story_dir) failed: err=%v res=%#v", err, refreshRes)
	}
	rsc := refreshRes.StructuredContent.(map[string]any)
	if rsc["workspaceBound"] != false || rsc["isScratch"] != true || rsc["workspaceDir"] != "" {
		t.Fatalf("scratch story_dir leaked workspace: bound=%#v scratch=%#v dir=%#v info=%#v",
			rsc["workspaceBound"], rsc["isScratch"], rsc["workspaceDir"], rsc["workspaceInfo"])
	}

	// 2b. Attempting to bind workspace=<scratchSessionDir> directly MUST be mechanically rejected.
	scratchParent := filepath.Dir(scratchStoryDir)
	badBindRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_ghostwriter",
		Arguments: map[string]any{
			"workspace":  scratchParent,
			"bind_token": "gw_bind_token_scratch_reject_012345",
		},
	})
	if err != nil {
		t.Fatalf("open_ghostwriter(scratch workspace) protocol error = %v", err)
	}
	if !badBindRes.IsError {
		t.Fatalf("open_ghostwriter(workspace=%q) succeeded, want mechanical scratch rejection error", scratchParent)
	}

	// 3. Add a floating URL node with bare hostname -> normalized to https:// and omits timelineT
	urlRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_node",
		Arguments: map[string]any{
			"story_dir": scratchStoryDir,
			"kind":      "url",
			"title":     "Author Site",
			"url":       "danicat.dev",
		},
	})
	if err != nil || urlRes.IsError {
		t.Fatalf("add_story_node(url) failed: err=%v res=%#v", err, urlRes)
	}
	urlNode := urlRes.StructuredContent.(map[string]any)["node"].(map[string]any)
	if urlNode["url"] != "https://danicat.dev" {
		t.Fatalf("normalized url = %#v, want https://danicat.dev", urlNode["url"])
	}
	if _, hasT := urlNode["timelineT"]; hasT {
		t.Fatalf("floating node emitted timelineT: %#v", urlNode)
	}

	// 4. Add a second floating node without explicit X/Y -> collision avoidance prevents stacking
	n2Res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_node",
		Arguments: map[string]any{
			"story_dir": scratchStoryDir,
			"kind":      "image",
			"title":     "Diagram",
		},
	})
	if err != nil || n2Res.IsError {
		t.Fatalf("add_story_node(image) failed: err=%v res=%#v", err, n2Res)
	}
	n2 := n2Res.StructuredContent.(map[string]any)["node"].(map[string]any)
	if n2["x"] == urlNode["x"] && n2["y"] == urlNode["y"] {
		t.Fatalf("second node stacked on exact same coordinates (%v, %v)", n2["x"], n2["y"])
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

func TestStoryGraphCRUDToolsEndToEnd(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())
	ws := t.TempDir()

	// Bind workspace & get initial story_dir
	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter failed: err=%v res=%#v", err, openRes)
	}
	storyDir := openRes.StructuredContent.(map[string]any)["story"].(map[string]any)["folderPath"].(string)

	// 1. Add cluster, branch, and two nodes
	clRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "add_story_cluster",
		Arguments: map[string]any{"story_dir": storyDir, "title": "Act I", "color": "#C7D2FE", "timeline_id": "main", "timeline_t": 20},
	})
	if err != nil || clRes.IsError {
		t.Fatalf("add_story_cluster failed: err=%v res=%#v", err, clRes)
	}
	clusterID := clRes.StructuredContent.(map[string]any)["cluster"].(map[string]any)["id"].(string)

	brRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "add_story_branch",
		Arguments: map[string]any{"story_dir": storyDir, "title": "Subplot", "fork_t": 40, "offset_y": -140},
	})
	if err != nil || brRes.IsError {
		t.Fatalf("add_story_branch failed: err=%v res=%#v", err, brRes)
	}
	branchID := brRes.StructuredContent.(map[string]any)["branch"].(map[string]any)["id"].(string)

	n1Res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_node",
		Arguments: map[string]any{
			"story_dir":   storyDir,
			"kind":        "note",
			"title":       "Opening",
			"body":        "It began quietly.",
			"timeline_id": "main",
			"timeline_t":  10,
			"cluster_id":  clusterID,
		},
	})
	if err != nil || n1Res.IsError {
		t.Fatalf("add_story_node(n1) failed: err=%v res=%#v", err, n1Res)
	}
	n1ID := n1Res.StructuredContent.(map[string]any)["node"].(map[string]any)["id"].(string)

	n2Res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "add_story_node",
		Arguments: map[string]any{"story_dir": storyDir, "kind": "research", "title": "Sources", "timeline_id": branchID, "timeline_t": 55},
	})
	if err != nil || n2Res.IsError {
		t.Fatalf("add_story_node(n2) failed: err=%v res=%#v", err, n2Res)
	}
	n2ID := n2Res.StructuredContent.(map[string]any)["node"].(map[string]any)["id"].(string)

	// 2. Connect nodes with dashed arc, update node/cluster/timeline/meta
	edgeRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "connect_story_nodes",
		Arguments: map[string]any{
			"story_dir": storyDir,
			"source_id": n1ID,
			"target_id": n2ID,
			"style":     "arc",
			"label":     "recalls",
		},
	})
	if err != nil || edgeRes.IsError {
		t.Fatalf("connect_story_nodes failed: err=%v res=%#v", err, edgeRes)
	}
	edgeID := edgeRes.StructuredContent.(map[string]any)["edge"].(map[string]any)["id"].(string)

	if updRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "update_story_node",
		Arguments: map[string]any{"story_dir": storyDir, "node_id": n1ID, "title": "Opening Revised", "tags": []string{"reviewed"}},
	}); err != nil || updRes.IsError {
		t.Fatalf("update_story_node failed: err=%v res=%#v", err, updRes)
	}
	if updCl, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "update_story_cluster",
		Arguments: map[string]any{"story_dir": storyDir, "cluster_id": clusterID, "title": "Act I — Setup"},
	}); err != nil || updCl.IsError {
		t.Fatalf("update_story_cluster failed: err=%v res=%#v", err, updCl)
	}
	if updTl, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "update_story_timeline",
		Arguments: map[string]any{"story_dir": storyDir, "timeline_id": "main", "narrative": "Main arc overview"},
	}); err != nil || updTl.IsError {
		t.Fatalf("update_story_timeline failed: err=%v res=%#v", err, updTl)
	}
	if metaRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_story_meta",
		Arguments: map[string]any{
			"story_dir": storyDir,
			"skill_bindings": map[string]any{
				"preActivate": []string{"plain-english"},
				"review":      []string{"readability"},
			},
		},
	}); err != nil || metaRes.IsError {
		t.Fatalf("update_story_meta failed: err=%v res=%#v", err, metaRes)
	}

	// 3. Read full graph and verify mutations
	graphRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_story_graph",
		Arguments: map[string]any{"story_dir": storyDir},
	})
	if err != nil || graphRes.IsError {
		t.Fatalf("get_story_graph failed: err=%v res=%#v", err, graphRes)
	}
	gStory := graphRes.StructuredContent.(map[string]any)
	if len(gStory["nodes"].([]any)) != 2 || len(gStory["edges"].([]any)) != 1 || len(gStory["clusters"].([]any)) != 1 || len(gStory["timelines"].([]any)) != 2 {
		t.Fatalf("unexpected graph counts: %#v", gStory)
	}

	// 4. Delete edge, node, cluster, and branch cleanly
	for _, del := range []struct {
		tool string
		args map[string]any
	}{
		{"delete_story_edge", map[string]any{"story_dir": storyDir, "edge_id": edgeID}},
		{"delete_story_node", map[string]any{"story_dir": storyDir, "node_id": n2ID}},
		{"delete_story_cluster", map[string]any{"story_dir": storyDir, "cluster_id": clusterID}},
		{"delete_story_branch", map[string]any{"story_dir": storyDir, "timeline_id": branchID}},
	} {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: del.tool, Arguments: del.args})
		if err != nil || res.IsError {
			t.Fatalf("%s failed: err=%v res=%#v", del.tool, err, res)
		}
	}
}
