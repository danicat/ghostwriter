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
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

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

func TestDirectFolderSwitcherSelectFolder(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())

	homeDir, err := os.UserHomeDir()
	if err != nil {
		t.Fatalf("UserHomeDir error = %v", err)
	}
	folder, err := os.MkdirTemp(homeDir, "ghostwriter-folder-switcher-*")
	if err != nil {
		t.Fatalf("MkdirTemp under home error = %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(folder) })
	canonFolder := story.CanonicalPath(folder)

	// 1. Direct Folder Switcher switches immediately without any chat bind handshake.
	res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_select_folder",
		Arguments: map[string]any{"path": folder},
	})
	if err != nil {
		t.Fatalf("CallTool(app_select_folder) error = %v", err)
	}
	if res.IsError {
		t.Fatalf("app_select_folder returned error: %#v", res.Content)
	}
	sc := res.StructuredContent.(map[string]any)
	if sc["workspaceBound"] != true || sc["workspaceDir"] != canonFolder {
		t.Fatalf("select folder workspace = (%#v, %#v), want (true, %q)", sc["workspaceBound"], sc["workspaceDir"], canonFolder)
	}
	if sc["homeDir"] != homeDir {
		t.Fatalf("homeDir = %#v, want %q", sc["homeDir"], homeDir)
	}
	if sc["story"] == nil {
		t.Fatalf("expected bootstrap payload with story, got %#v", sc)
	}

	// 2. Selecting a non-existent or file path returns an actionable error.
	filePath := filepath.Join(folder, "note.txt")
	if err := os.WriteFile(filePath, []byte("hi"), 0o600); err != nil {
		t.Fatalf("WriteFile error = %v", err)
	}
	badRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_select_folder",
		Arguments: map[string]any{"path": filePath},
	})
	if err != nil {
		t.Fatalf("CallTool(app_select_folder file) protocol error = %v", err)
	}
	if !badRes.IsError {
		t.Fatalf("app_select_folder(file) succeeded, want error")
	}

	// 3. app_browse_dir with scope="home" can browse $HOME even while a workspace is open.
	browseRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_browse_dir",
		Arguments: map[string]any{"dir": homeDir, "scope": "home"},
	})
	if err != nil || browseRes.IsError {
		t.Fatalf("app_browse_dir(scope=home) failed: err=%v res=%#v", err, browseRes)
	}
}

func TestSyncStoryDetectsSettingsChanges(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())
	ws := t.TempDir()

	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter failed: err=%v res=%#v", err, openRes)
	}
	sc := openRes.StructuredContent.(map[string]any)
	stMap := sc["story"].(map[string]any)
	storyDir := stMap["folderPath"].(string)
	initialDigest, _ := sc["settingsDigest"].(string)
	if initialDigest == "" {
		t.Fatalf("expected non-empty settingsDigest in bootstrap payload")
	}

	// Update settings via model-visible tool.
	updRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_settings",
		Arguments: map[string]any{
			"scope": "global",
			"patch": map[string]any{"theme": "dark"},
		},
	})
	if err != nil || updRes.IsError {
		t.Fatalf("update_settings failed: err=%v res=%#v", err, updRes)
	}

	// app_sync_story should detect the settings digest change live.
	syncRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_sync_story",
		Arguments: map[string]any{
			"storyDir":       storyDir,
			"revision":       999,
			"settingsDigest": initialDigest,
		},
	})
	if err != nil || syncRes.IsError {
		t.Fatalf("app_sync_story failed: err=%v res=%#v", err, syncRes)
	}
	syncSC := syncRes.StructuredContent.(map[string]any)
	if syncSC["settingsChanged"] != true {
		t.Fatalf("settingsChanged = %#v, want true", syncSC["settingsChanged"])
	}
	prefs := syncSC["preferences"].(map[string]any)
	if prefs["theme"] != "dark" {
		t.Fatalf("synced theme = %#v, want dark", prefs["theme"])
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
	saveDigest, _ := sc["settingsDigest"].(string)
	if saveDigest == "" {
		t.Fatalf("app_save_settings missing settingsDigest")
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
	resetDigest, _ := resetSC["settingsDigest"].(string)
	if resetDigest == "" || resetDigest == saveDigest {
		t.Fatalf("app_reset_settings settingsDigest = %q, want non-empty and different from %q", resetDigest, saveDigest)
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

	// 2b. Attempting to open workspace=<scratchSessionDir> directly MUST be mechanically rejected.
	scratchParent := filepath.Dir(scratchStoryDir)
	badBindRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_ghostwriter",
		Arguments: map[string]any{
			"workspace": scratchParent,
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

func TestLifecycleDiscoveryMaterialiseAndClearHeroBoundMode(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	ws := filepath.Join(fakeHome, "project")
	outside := filepath.Join(fakeHome, "other-project")
	exportsDir := filepath.Join(ws, "exports")
	skillDir := filepath.Join(ws, "skills", "custom-voice")
	for _, d := range []string{ws, outside, exportsDir, skillDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("---\nname: custom-voice\ndescription: Custom test voice\n---\n# Custom Voice\n"), 0o644); err != nil {
		t.Fatalf("write SKILL.md: %v", err)
	}
	heroImg := filepath.Join(ws, "cover.png")
	if err := os.WriteFile(heroImg, []byte("\x89PNG\r\n\x1a\nfake-png"), 0o644); err != nil {
		t.Fatalf("write cover.png: %v", err)
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	ctx := context.Background()
	// Connect WITHOUT io.modelcontextprotocol/ui capability to prove all 5 new tools
	// and update_story_timeline(clear_hero) are model-visible (not app-only).
	cs := connectTestServer(t, &mcp.ClientCapabilities{})

	// Bind to workspace via open_ghostwriter.
	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter(bound) failed: err=%v res=%#v", err, openRes)
	}

	// 1. create_story inside bound workspace + confinement rejection outside bound workspace.
	createRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "create_story",
		Arguments: map[string]any{
			"title":       "Wave 7 Story",
			"description": "Testing model-visible lifecycle tools",
		},
	})
	if err != nil || createRes.IsError {
		t.Fatalf("create_story failed: err=%v res=%#v", err, createRes)
	}
	createdSC := createRes.StructuredContent.(map[string]any)
	storyDir, _ := createdSC["story_dir"].(string)
	if storyDir == "" || !story.IsWithinDir(storyDir, ws) {
		t.Fatalf("created story_dir = %q, want inside %q", storyDir, ws)
	}

	if badCreate, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "create_story",
		Arguments: map[string]any{"workspace": outside, "title": "Escape Attempt"},
	}); err == nil && (badCreate == nil || !badCreate.IsError) {
		t.Fatalf("expected create_story outside bound workspace to fail, got %#v", badCreate)
	}

	// 2. list_stories inside bound workspace + confinement rejection outside bound workspace.
	listRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_stories",
		Arguments: map[string]any{},
	})
	if err != nil || listRes.IsError {
		t.Fatalf("list_stories failed: err=%v res=%#v", err, listRes)
	}
	storiesList := listRes.StructuredContent.(map[string]any)["stories"].([]any)
	if len(storiesList) < 2 {
		t.Fatalf("list_stories returned %d stories, want >= 2 (initial + Wave 7 Story)", len(storiesList))
	}
	if badList, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_stories",
		Arguments: map[string]any{"workspace": outside},
	}); err == nil && (badList == nil || !badList.IsError) {
		t.Fatalf("expected list_stories outside bound workspace to fail, got %#v", badList)
	}

	// 3. list_skills discovers workspace-local skill + rejects outside workspace.
	skillsRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_skills",
		Arguments: map[string]any{},
	})
	if err != nil || skillsRes.IsError {
		t.Fatalf("list_skills failed: err=%v res=%#v", err, skillsRes)
	}
	foundCustomSkill := false
	for _, raw := range skillsRes.StructuredContent.(map[string]any)["skills"].([]any) {
		if m, ok := raw.(map[string]any); ok && m["name"] == "custom-voice" {
			foundCustomSkill = true
			break
		}
	}
	if !foundCustomSkill {
		t.Fatalf("list_skills did not discover workspace skill custom-voice: %#v", skillsRes.StructuredContent)
	}
	if badSkills, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_skills",
		Arguments: map[string]any{"workspace": outside},
	}); err == nil && (badSkills == nil || !badSkills.IsError) {
		t.Fatalf("expected list_skills outside bound workspace to fail, got %#v", badSkills)
	}

	// 4. update_story_timeline attach hero image then clear_hero: true.
	attachRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_story_timeline",
		Arguments: map[string]any{
			"story_dir":      storyDir,
			"timeline_id":    "main",
			"hero_file_path": heroImg,
			"hero_role":      "Book Cover",
			"hero_aspect":    "2:3",
		},
	})
	if err != nil || attachRes.IsError {
		t.Fatalf("update_story_timeline(attach hero) failed: err=%v res=%#v", err, attachRes)
	}
	tlAfterAttach := attachRes.StructuredContent.(map[string]any)["timeline"].(map[string]any)
	if tlAfterAttach["heroRelPath"] == "" || tlAfterAttach["heroAbsPath"] == "" {
		t.Fatalf("expected heroRelPath and heroAbsPath to be set, got %#v", tlAfterAttach)
	}

	clearRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_story_timeline",
		Arguments: map[string]any{
			"story_dir":   storyDir,
			"timeline_id": "main",
			"clear_hero":  true,
		},
	})
	if err != nil || clearRes.IsError {
		t.Fatalf("update_story_timeline(clear_hero) failed: err=%v res=%#v", err, clearRes)
	}
	tlAfterClear := clearRes.StructuredContent.(map[string]any)["timeline"].(map[string]any)
	if rel, _ := tlAfterClear["heroRelPath"].(string); rel != "" {
		t.Fatalf("expected heroRelPath cleared, got %q", rel)
	}
	if abs, _ := tlAfterClear["heroAbsPath"].(string); abs != "" {
		t.Fatalf("expected heroAbsPath cleared, got %q", abs)
	}
	if mime, _ := tlAfterClear["heroMimeType"].(string); mime != "" {
		t.Fatalf("expected heroMimeType cleared, got %q", mime)
	}

	// 5. prepare_materialise writes materialise.json with resolved skill and pending task.
	if taskRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_node",
		Arguments: map[string]any{
			"story_dir": storyDir,
			"kind":      "task",
			"title":     "Tighten Act 1",
			"body":      "Merge duplicate setup notes",
		},
	}); err != nil || taskRes.IsError {
		t.Fatalf("add_story_node(task) failed: err=%v res=%#v", err, taskRes)
	}
	matRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "prepare_materialise",
		Arguments: map[string]any{
			"story_dir":     storyDir,
			"target_format": "blog_post",
			"instructions":  "Keep prose crisp",
			"output_path":   "draft.md",
			"skill_bindings": map[string]any{
				"preActivate": []string{"custom-voice"},
			},
		},
	})
	if err != nil || matRes.IsError {
		t.Fatalf("prepare_materialise failed: err=%v res=%#v", err, matRes)
	}
	matSC := matRes.StructuredContent.(map[string]any)
	manifestPath, _ := matSC["manifest_path"].(string)
	if manifestPath == "" {
		t.Fatalf("prepare_materialise returned empty manifest_path: %#v", matSC)
	}
	if _, err := os.Stat(manifestPath); err != nil {
		t.Fatalf("expected materialise.json on disk at %q: %v", manifestPath, err)
	}
	manifest := matSC["manifest"].(map[string]any)
	if tasks, ok := manifest["pendingTasks"].([]any); !ok || len(tasks) != 1 {
		t.Fatalf("expected 1 pendingTask in manifest, got %#v", manifest["pendingTasks"])
	}
	if badMat, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "prepare_materialise",
		Arguments: map[string]any{"story_dir": outside, "target_format": "blog_post"},
	}); err == nil && (badMat == nil || !badMat.IsError) {
		t.Fatalf("expected prepare_materialise outside bound workspace to fail, got %#v", badMat)
	}

	// 6. save_story_copy inside bound workspace + rejections for empty target_dir and outside path.
	copyRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "save_story_copy",
		Arguments: map[string]any{
			"story_dir":  storyDir,
			"target_dir": exportsDir,
		},
	})
	if err != nil || copyRes.IsError {
		t.Fatalf("save_story_copy failed: err=%v res=%#v", err, copyRes)
	}
	copiedDir, _ := copyRes.StructuredContent.(map[string]any)["saved_path"].(string)
	if copiedDir == "" || !story.IsWithinDir(copiedDir, exportsDir) {
		t.Fatalf("save_story_copy saved_path = %q, want inside %q", copiedDir, exportsDir)
	}
	if _, err := os.Stat(filepath.Join(copiedDir, story.StoryFileName)); err != nil {
		t.Fatalf("expected copied story.json at %q: %v", copiedDir, err)
	}
	if badEmpty, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "save_story_copy",
		Arguments: map[string]any{"story_dir": storyDir, "target_dir": ""},
	}); err == nil && (badEmpty == nil || !badEmpty.IsError) {
		t.Fatalf("expected save_story_copy with empty target_dir to fail, got %#v", badEmpty)
	}
	if badCopy, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "save_story_copy",
		Arguments: map[string]any{"story_dir": storyDir, "target_dir": outside},
	}); err == nil && (badCopy == nil || !badCopy.IsError) {
		t.Fatalf("expected save_story_copy outside bound workspace to fail, got %#v", badCopy)
	}
}

func TestLifecycleAndMaterialiseUnboundHomeAndScratchConfinement(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	docsDir := filepath.Join(fakeHome, "Documents")
	outsideHome := filepath.Join(tmp, "outside-home")
	for _, d := range []string{docsDir, outsideHome} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	ctx := context.Background()
	cs := connectTestServer(t, &mcp.ClientCapabilities{})

	// 1. Unbound create_story with no workspace creates an isolated scratch story.
	scratchCreate, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "create_story",
		Arguments: map[string]any{"title": "Scratch Idea"},
	})
	if err != nil || scratchCreate.IsError {
		t.Fatalf("unbound create_story (scratch) failed: err=%v res=%#v", err, scratchCreate)
	}
	scratchDir, _ := scratchCreate.StructuredContent.(map[string]any)["story_dir"].(string)
	if scratchDir == "" {
		t.Fatalf("expected non-empty scratch story_dir")
	}

	// 2. Unbound list_stories returns the active scratch story.
	listRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_stories",
		Arguments: map[string]any{},
	})
	if err != nil || listRes.IsError {
		t.Fatalf("unbound list_stories failed: err=%v res=%#v", err, listRes)
	}
	stories := listRes.StructuredContent.(map[string]any)["stories"].([]any)
	if len(stories) != 1 || stories[0].(map[string]any)["scope"] != "scratch" {
		t.Fatalf("expected 1 scratch story summary, got %#v", stories)
	}

	// 3. Unbound prepare_materialise syncs a scratch manifest_resource_uri.
	matRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "prepare_materialise",
		Arguments: map[string]any{
			"story_dir":     scratchDir,
			"target_format": "short_story",
		},
	})
	if err != nil || matRes.IsError {
		t.Fatalf("unbound prepare_materialise failed: err=%v res=%#v", err, matRes)
	}
	matURI, _ := matRes.StructuredContent.(map[string]any)["manifest_resource_uri"].(string)
	if !strings.HasPrefix(matURI, "ghostwriter://scratch/") {
		t.Fatalf("expected ghostwriter://scratch/... manifest_resource_uri, got %q", matURI)
	}

	// 4. Unbound save_story_copy works under $HOME and rejects paths outside $HOME.
	copyRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "save_story_copy",
		Arguments: map[string]any{
			"story_dir":  scratchDir,
			"target_dir": docsDir,
		},
	})
	if err != nil || copyRes.IsError {
		t.Fatalf("unbound save_story_copy under $HOME failed: err=%v res=%#v", err, copyRes)
	}
	savedPath, _ := copyRes.StructuredContent.(map[string]any)["saved_path"].(string)
	if !story.IsWithinDir(savedPath, docsDir) {
		t.Fatalf("saved_path = %q, want inside %q", savedPath, docsDir)
	}
	if badCopy, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "save_story_copy",
		Arguments: map[string]any{"story_dir": scratchDir, "target_dir": outsideHome},
	}); err == nil && (badCopy == nil || !badCopy.IsError) {
		t.Fatalf("expected unbound save_story_copy outside $HOME to fail, got %#v", badCopy)
	}

	// 5. Unbound create_story outside $HOME fails fast.
	if badCreate, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "create_story",
		Arguments: map[string]any{"workspace": outsideHome, "title": "Outside Home"},
	}); err == nil && (badCreate == nil || !badCreate.IsError) {
		t.Fatalf("expected unbound create_story outside $HOME to fail, got %#v", badCreate)
	}
}

func TestModelSettingsTwoTierThemeAndValidation(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	ws := filepath.Join(fakeHome, "project")
	outside := filepath.Join(fakeHome, "other-project")
	for _, d := range []string{ws, outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	ctx := context.Background()
	cs := connectTestServer(t, &mcp.ClientCapabilities{})

	// Bind to workspace.
	if res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	}); err != nil || res.IsError {
		t.Fatalf("open_ghostwriter(bound) failed: err=%v res=%#v", err, res)
	}

	// 1. Default theme is "system".
	getRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_settings",
		Arguments: map[string]any{},
	})
	if err != nil || getRes.IsError {
		t.Fatalf("get_settings failed: err=%v res=%#v", err, getRes)
	}
	prefs := getRes.StructuredContent.(map[string]any)["preferences"].(map[string]any)
	if prefs["theme"] != "system" {
		t.Fatalf("default theme = %#v, want \"system\"", prefs["theme"])
	}

	// 2. Save General theme = "light", then override This Workspace theme = "dark".
	if res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_settings",
		Arguments: map[string]any{
			"scope": "global",
			"patch": map[string]any{"theme": "light", "defaultFormat": "blog_post"},
		},
	}); err != nil || res.IsError {
		t.Fatalf("update_settings(global) failed: err=%v res=%#v", err, res)
	}
	wsRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_settings",
		Arguments: map[string]any{
			"scope": "workspace",
			"patch": map[string]any{"theme": "dark"},
		},
	})
	if err != nil || wsRes.IsError {
		t.Fatalf("update_settings(workspace) failed: err=%v res=%#v", err, wsRes)
	}
	wsPrefs := wsRes.StructuredContent.(map[string]any)["preferences"].(map[string]any)
	if wsPrefs["theme"] != "dark" || wsPrefs["defaultFormat"] != "blog_post" {
		t.Fatalf("effective prefs after workspace override = %#v, want theme=dark defaultFormat=blog_post", wsPrefs)
	}

	// 3. Reset workspace theme override falls back to General ("light").
	resetRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "update_settings",
		Arguments: map[string]any{"reset_key": "theme"},
	})
	if err != nil || resetRes.IsError {
		t.Fatalf("update_settings(reset_key) failed: err=%v res=%#v", err, resetRes)
	}
	afterReset := resetRes.StructuredContent.(map[string]any)["preferences"].(map[string]any)
	if afterReset["theme"] != "light" {
		t.Fatalf("theme after reset_key = %#v, want \"light\"", afterReset["theme"])
	}

	// 4. Reject invalid theme values, unknown/secret keys, and out-of-workspace paths.
	for _, bad := range []map[string]any{
		{"scope": "global", "patch": map[string]any{"theme": "neon"}},
		{"scope": "global", "patch": map[string]any{"apiKey": "secret"}},
		{"scope": "workspace", "workspace": outside, "patch": map[string]any{"theme": "dark"}},
	} {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name:      "update_settings",
			Arguments: bad,
		})
		if err == nil && (res == nil || !res.IsError) {
			t.Fatalf("expected update_settings(%#v) to fail, got %#v", bad, res)
		}
	}
}

func TestStoryVersionsToolLifecycleAndConfinement(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	ws := filepath.Join(fakeHome, "project")
	outside := filepath.Join(fakeHome, "other-project")
	for _, d := range []string{ws, outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	ctx := context.Background()
	// Connect WITHOUT UI capability to verify story_versions is model-visible.
	cs := connectTestServer(t, &mcp.ClientCapabilities{})

	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter failed: err=%v res=%#v", err, openRes)
	}
	storyDir := openRes.StructuredContent.(map[string]any)["story"].(map[string]any)["folderPath"].(string)

	// 1. Existing story without versions/ returns empty list cleanly.
	list0, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "story_versions",
		Arguments: map[string]any{"action": "list", "story_dir": storyDir},
	})
	if err != nil || list0.IsError {
		t.Fatalf("story_versions(list empty) failed: err=%v res=%#v", err, list0)
	}
	if versions := list0.StructuredContent.(map[string]any)["versions"].([]any); len(versions) != 0 {
		t.Fatalf("initial version count = %d, want 0", len(versions))
	}

	// 2. Add a beat and call prepare_materialise -> auto-creates v001.
	if res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "add_story_node",
		Arguments: map[string]any{"story_dir": storyDir, "kind": "note", "title": "Opening Hook", "body": "First beat"},
	}); err != nil || res.IsError {
		t.Fatalf("add_story_node failed: err=%v res=%#v", err, res)
	}
	matRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "prepare_materialise",
		Arguments: map[string]any{"story_dir": storyDir, "target_format": "blog_post"},
	})
	if err != nil || matRes.IsError {
		t.Fatalf("prepare_materialise failed: err=%v res=%#v", err, matRes)
	}
	vID, _ := matRes.StructuredContent.(map[string]any)["version_id"].(string)
	if vID != "v001" {
		t.Fatalf("version_id = %q, want v001", vID)
	}

	// 3. save_output persists Phase 1 IR and Phase 2 draft.
	saveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "story_versions",
		Arguments: map[string]any{
			"action":     "save_output",
			"story_dir":  storyDir,
			"version_id": "v001",
			"story_ir":   "# IR\n- Beat 1: Opening Hook",
			"draft":      "# Blog Post\n\nOpening Hook draft.",
		},
	})
	if err != nil || saveRes.IsError {
		t.Fatalf("story_versions(save_output) failed: err=%v res=%#v", err, saveRes)
	}

	// 4. review sets verdict + justification notes.
	revRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "story_versions",
		Arguments: map[string]any{
			"action":       "review",
			"story_dir":    storyDir,
			"version_id":   "v001",
			"verdict":      "accepted",
			"review_notes": "Clean hook and strong cadence.",
		},
	})
	if err != nil || revRes.IsError {
		t.Fatalf("story_versions(review) failed: err=%v res=%#v", err, revRes)
	}

	// 5. get returns meta, immutable story, story_ir, and draft.
	getRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "story_versions",
		Arguments: map[string]any{"action": "get", "story_dir": storyDir, "version_id": "v001"},
	})
	if err != nil || getRes.IsError {
		t.Fatalf("story_versions(get) failed: err=%v res=%#v", err, getRes)
	}
	getSC := getRes.StructuredContent.(map[string]any)
	if !strings.Contains(getSC["draft"].(string), "Opening Hook draft.") || !strings.Contains(getSC["story_ir"].(string), "Beat 1") {
		t.Fatalf("unexpected get payload: %#v", getSC)
	}

	// 6. Mutate live story, then restore v001 -> creates automatic safety snapshot v002.
	if res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "add_story_node",
		Arguments: map[string]any{"story_dir": storyDir, "kind": "note", "title": "Experimental Beat"},
	}); err != nil || res.IsError {
		t.Fatalf("second add_story_node failed: err=%v res=%#v", err, res)
	}
	restoreRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "story_versions",
		Arguments: map[string]any{"action": "restore", "story_dir": storyDir, "version_id": "v001"},
	})
	if err != nil || restoreRes.IsError {
		t.Fatalf("story_versions(restore) failed: err=%v res=%#v", err, restoreRes)
	}
	restoreSC := restoreRes.StructuredContent.(map[string]any)
	safety := restoreSC["safety_version"].(map[string]any)
	if safety["id"] != "v002" || safety["kind"] != "safety_restore" {
		t.Fatalf("unexpected safety_version: %#v", safety)
	}
	restoredNodes := restoreSC["story"].(map[string]any)["nodes"].([]any)
	if len(restoredNodes) != 1 {
		t.Fatalf("restored story nodes = %d, want 1", len(restoredNodes))
	}

	// 7. delete removes v002 cleanly; reject bad actions, invalid verdicts, and out-of-workspace paths.
	if delRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "story_versions",
		Arguments: map[string]any{"action": "delete", "story_dir": storyDir, "version_id": "v002"},
	}); err != nil || delRes.IsError {
		t.Fatalf("story_versions(delete) failed: err=%v res=%#v", err, delRes)
	}
	for _, bad := range []map[string]any{
		{"action": "bogus", "story_dir": storyDir},
		{"action": "review", "story_dir": storyDir, "version_id": "v001", "verdict": "maybe"},
		{"action": "list", "story_dir": outside},
	} {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "story_versions", Arguments: bad})
		if err == nil && (res == nil || !res.IsError) {
			t.Fatalf("expected story_versions(%#v) to fail, got %#v", bad, res)
		}
	}

	// 8. Add saved version v001 onto the Sacred Timeline via add_story_node (kind="version", version_id="v001"),
	// run prepare_materialise to verify versionReferences[], and verify deleted-version fail-fast.
	vNodeRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_node",
		Arguments: map[string]any{
			"story_dir":   storyDir,
			"kind":        "version",
			"version_id":  "v001",
			"title":       "Version v001 Hook",
			"body":        "Use the 1st paragraph and keep the cadence.",
			"timeline_id": "main",
			"timeline_t":  40,
		},
	})
	if err != nil || vNodeRes.IsError {
		t.Fatalf("add_story_node(version) failed: err=%v res=%#v", err, vNodeRes)
	}
	matWithVer, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "prepare_materialise",
		Arguments: map[string]any{"story_dir": storyDir, "target_format": "short_story"},
	})
	if err != nil || matWithVer.IsError {
		t.Fatalf("prepare_materialise(with version node) failed: err=%v res=%#v", err, matWithVer)
	}
	manifestMap := matWithVer.StructuredContent.(map[string]any)["manifest"].(map[string]any)
	vRefs, ok := manifestMap["versionReferences"].([]any)
	if !ok || len(vRefs) != 1 {
		t.Fatalf("expected 1 versionReferences entry in manifest, got %#v", manifestMap["versionReferences"])
	}
	if vRefs[0].(map[string]any)["versionId"] != "v001" {
		t.Fatalf("expected versionId v001, got %#v", vRefs[0])
	}

	// Adding a node referencing a deleted/non-existent version fails fast.
	if badVerNode, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_node",
		Arguments: map[string]any{
			"story_dir":  storyDir,
			"kind":       "version",
			"version_id": "v999",
		},
	}); err == nil && (badVerNode == nil || !badVerNode.IsError) {
		t.Fatalf("expected add_story_node(version v999) to fail fast, got %#v", badVerNode)
	}

	// Deleting v001 while referenced on the timeline causes prepare_materialise to fail fast.
	if delRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "story_versions",
		Arguments: map[string]any{"action": "delete", "story_dir": storyDir, "version_id": "v001"},
	}); err != nil || delRes.IsError {
		t.Fatalf("delete v001 failed: err=%v res=%#v", err, delRes)
	}
	if badMat, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "prepare_materialise",
		Arguments: map[string]any{"story_dir": storyDir, "target_format": "short_story"},
	}); err == nil && (badMat == nil || !badMat.IsError) {
		t.Fatalf("expected prepare_materialise with deleted v001 to fail fast, got %#v", badMat)
	}
}

func TestSocialCampaignPrepareMaterialise(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs := connectTestServer(t, uiExtensionsCaps())
	ws := t.TempDir()

	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter failed: err=%v res=%#v", err, openRes)
	}
	storyDir := openRes.StructuredContent.(map[string]any)["story"].(map[string]any)["folderPath"].(string)

	for _, beat := range []struct {
		title string
		tPos  float64
	}{
		{"Day 1: Launch Announcement", 20},
		{"Day 2: Inside the Tree Layout", 65},
	} {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "add_story_node",
			Arguments: map[string]any{
				"story_dir":   storyDir,
				"kind":        "note",
				"title":       beat.title,
				"body":        "Post outline for " + beat.title,
				"timeline_id": "main",
				"timeline_t":  beat.tPos,
			},
		})
		if err != nil || res.IsError {
			t.Fatalf("add_story_node(%q) failed: err=%v res=%#v", beat.title, err, res)
		}
	}

	matRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "prepare_materialise",
		Arguments: map[string]any{
			"story_dir":     storyDir,
			"target_format": "social_campaign",
			"output_path":   "posts/",
		},
	})
	if err != nil || matRes.IsError {
		t.Fatalf("prepare_materialise(social_campaign) failed: err=%v res=%#v", err, matRes)
	}
	matMap := matRes.StructuredContent.(map[string]any)
	manifestMap := matMap["manifest"].(map[string]any)
	if manifestMap["targetFormat"] != "social_campaign" || manifestMap["outputPath"] != "posts/" {
		t.Fatalf("unexpected social_campaign manifest: targetFormat=%#v outputPath=%#v", manifestMap["targetFormat"], manifestMap["outputPath"])
	}
	if matMap["version_id"].(string) != "v001" {
		t.Fatalf("expected uniform snapshot v001, got %#v", matMap["version_id"])
	}

	// Verify uniform story_versions save_output + get works cleanly for social_campaign
	saveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "story_versions",
		Arguments: map[string]any{
			"action":      "save_output",
			"story_dir":   storyDir,
			"version_id":  "v001",
			"story_ir":    "# Story IR\n- Day 1\n- Day 2",
			"draft":       "# Campaign Index\n- 01-day-1.md\n- 02-day-2.md",
			"output_path": "posts/",
		},
	})
	if err != nil || saveRes.IsError {
		t.Fatalf("story_versions(save_output) failed: err=%v res=%#v", err, saveRes)
	}
	getRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "story_versions",
		Arguments: map[string]any{
			"action":     "get",
			"story_dir":  storyDir,
			"version_id": "v001",
		},
	})
	if err != nil || getRes.IsError {
		t.Fatalf("story_versions(get) failed: err=%v res=%#v", err, getRes)
	}
	getMap := getRes.StructuredContent.(map[string]any)
	if getMap["draft"].(string) == "" || getMap["story_ir"].(string) == "" {
		t.Fatalf("expected uniform story_ir and draft in story_versions(get), got %#v", getMap)
	}

	// Verify update_settings(defaultFormat: "social_campaign") applies when target_format is omitted
	updRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_settings",
		Arguments: map[string]any{
			"scope":     "workspace",
			"workspace": ws,
			"patch":     map[string]any{"defaultFormat": "social_campaign"},
		},
	})
	if err != nil || updRes.IsError {
		t.Fatalf("update_settings(social_campaign) failed: err=%v res=%#v", err, updRes)
	}
	matDefaultRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "prepare_materialise",
		Arguments: map[string]any{
			"story_dir": storyDir,
		},
	})
	if err != nil || matDefaultRes.IsError {
		t.Fatalf("prepare_materialise(default format) failed: err=%v res=%#v", err, matDefaultRes)
	}
	defaultManifest := matDefaultRes.StructuredContent.(map[string]any)["manifest"].(map[string]any)
	if defaultManifest["targetFormat"] != "social_campaign" {
		t.Fatalf("expected defaultFormat fallback social_campaign, got %#v", defaultManifest["targetFormat"])
	}
}

func TestCanvasGeometryPixelExactPlacementAndPositionStoryElements(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	ws := filepath.Join(fakeHome, "project")
	outside := filepath.Join(fakeHome, "other-project")
	for _, d := range []string{ws, outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	ctx := context.Background()
	// Model-only client (no io.modelcontextprotocol/ui) proves full model visibility.
	cs := connectTestServer(t, &mcp.ClientCapabilities{})

	openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_ghostwriter",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil || openRes.IsError {
		t.Fatalf("open_ghostwriter failed: err=%v res=%#v", err, openRes)
	}
	storyDir := openRes.StructuredContent.(map[string]any)["story"].(map[string]any)["folderPath"].(string)

	// 1. add_story_node honors explicit (x, y) verbatim without collision nudging and derives timeline_t from x.
	addNode := func(args map[string]any) map[string]any {
		t.Helper()
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "add_story_node", Arguments: args})
		if err != nil || res.IsError {
			t.Fatalf("add_story_node(%#v) failed: err=%v res=%#v", args, err, res)
		}
		return res.StructuredContent.(map[string]any)["node"].(map[string]any)
	}

	asFloat := func(v any) float64 {
		t.Helper()
		switch n := v.(type) {
		case float64:
			return n
		case json.Number:
			f, err := n.Float64()
			if err != nil {
				t.Fatalf("json.Number.Float64(%v): %v", n, err)
			}
			return f
		default:
			t.Fatalf("expected number, got %T (%#v)", v, v)
			return 0
		}
	}

	n1 := addNode(map[string]any{
		"story_dir":   storyDir,
		"kind":        "note",
		"title":       "Exact A",
		"timeline_id": "main",
		"x":           360.0, // (360-120)/960*100 = 25%
		"y":           180.0,
	})
	if asFloat(n1["x"]) != 360 || asFloat(n1["y"]) != 180 || asFloat(n1["timelineT"]) != 25 {
		t.Fatalf("n1 exact placement failed: %#v", n1)
	}

	// Place n2 at exact overlapping coordinates (360, 180) — must NOT be nudged by avoidNodeCollision!
	n2 := addNode(map[string]any{
		"story_dir":   storyDir,
		"kind":        "note",
		"title":       "Exact B",
		"timeline_id": "main",
		"x":           360.0,
		"y":           180.0,
	})
	if asFloat(n2["x"]) != 360 || asFloat(n2["y"]) != 180 {
		t.Fatalf("n2 was nudged despite explicit (x, y): %#v", n2)
	}

	// Supply only explicit x (no y) — x must be preserved verbatim and timelineT derived from x.
	n3 := addNode(map[string]any{
		"story_dir":   storyDir,
		"kind":        "note",
		"title":       "Only X",
		"timeline_id": "main",
		"x":           600.0, // (600-120)/960*100 = 50%
	})
	if asFloat(n3["x"]) != 600 || asFloat(n3["timelineT"]) != 50 {
		t.Fatalf("n3 single explicit x was altered: %#v", n3)
	}

	// Supply only explicit y (no x) — y must be preserved verbatim.
	n4 := addNode(map[string]any{
		"story_dir": storyDir,
		"kind":      "note",
		"title":     "Only Y",
		"y":         444.0,
	})
	if asFloat(n4["y"]) != 444 {
		t.Fatalf("n4 single explicit y was altered: %#v", n4)
	}

	// 2. get_story_graph exposes canonical canvasGeometry (including overlaps for n1 & n2) without polluting story.json.
	graphRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "get_story_graph",
		Arguments: map[string]any{"story_dir": storyDir},
	})
	if err != nil || graphRes.IsError {
		t.Fatalf("get_story_graph failed: err=%v res=%#v", err, graphRes)
	}
	gMap := graphRes.StructuredContent.(map[string]any)
	geom := gMap["canvasGeometry"].(map[string]any)
	if asFloat(geom["spineX0"]) != 120 || asFloat(geom["spineY"]) != 300 || asFloat(geom["spineWidth"]) != 960 || asFloat(geom["nodeWidth"]) != 168 || asFloat(geom["nodeHeight"]) != 62 {
		t.Fatalf("unexpected canvasGeometry constants: %#v", geom)
	}
	pad := geom["clusterPadding"].(map[string]any)
	if asFloat(pad["left"]) != 22 || asFloat(pad["top"]) != 34 || asFloat(pad["right"]) != 22 || asFloat(pad["bottom"]) != 22 {
		t.Fatalf("unexpected clusterPadding: %#v", pad)
	}
	overlaps := geom["overlaps"].([]any)
	if len(overlaps) == 0 {
		t.Fatalf("expected overlap between n1 and n2 at (360, 180), got none")
	}

	// Confirm story.json on disk is NOT polluted with canvasGeometry.
	rawDisk, err := os.ReadFile(filepath.Join(storyDir, story.StoryFileName))
	if err != nil {
		t.Fatalf("read story.json: %v", err)
	}
	if strings.Contains(string(rawDisk), "canvasGeometry") {
		t.Fatalf("story.json on disk must not contain canvasGeometry:\n%s", string(rawDisk))
	}

	// 3. update_story_cluster translates members and updates anchored cluster timelineT.
	n1ID, n2ID, n3ID, n4ID := n1["id"].(string), n2["id"].(string), n3["id"].(string), n4["id"].(string)
	clRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "add_story_cluster",
		Arguments: map[string]any{
			"story_dir":   storyDir,
			"title":       "Anchored Group",
			"timeline_id": "main",
			"timeline_t":  25.0,
			"node_ids":    []string{n1ID, n2ID},
		},
	})
	if err != nil || clRes.IsError {
		t.Fatalf("add_story_cluster failed: err=%v res=%#v", err, clRes)
	}
	clID := clRes.StructuredContent.(map[string]any)["cluster"].(map[string]any)["id"].(string)

	updCl, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_story_cluster",
		Arguments: map[string]any{
			"story_dir":  storyDir,
			"cluster_id": clID,
			"dx":         96.0, // +10% on 960px spine -> 35%
			"dy":         -20.0,
		},
	})
	if err != nil || updCl.IsError {
		t.Fatalf("update_story_cluster failed: err=%v res=%#v", err, updCl)
	}
	clAfter := updCl.StructuredContent.(map[string]any)["cluster"].(map[string]any)
	if asFloat(clAfter["timelineT"]) != 35 {
		t.Fatalf("anchored cluster timelineT after dx=96 = %#v, want 35", clAfter["timelineT"])
	}

	// 4. Add a branch and test update_story_timeline(rescale_anchors: true) to 1920 px.
	brRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "add_story_branch",
		Arguments: map[string]any{"story_dir": storyDir, "title": "Variant", "fork_t": 40.0, "merge_t": 80.0, "offset_y": -160.0},
	})
	if err != nil || brRes.IsError {
		t.Fatalf("add_story_branch failed: err=%v res=%#v", err, brRes)
	}
	brID := brRes.StructuredContent.(map[string]any)["branch"].(map[string]any)["id"].(string)

	updTl, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "update_story_timeline",
		Arguments: map[string]any{
			"story_dir":       storyDir,
			"timeline_id":     "main",
			"length":          1920.0,
			"rescale_anchors": true,
		},
	})
	if err != nil || updTl.IsError {
		t.Fatalf("update_story_timeline(rescale_anchors) failed: err=%v res=%#v", err, updTl)
	}
	tlStory := updTl.StructuredContent.(map[string]any)["story"].(map[string]any)
	revBeforeBatch := int(asFloat(tlStory["revision"]))
	// Branch forkT rescaled from 40% -> 20% (960/1920 = 0.5)
	for _, rawTl := range tlStory["timelines"].([]any) {
		m := rawTl.(map[string]any)
		if m["id"] == brID && asFloat(m["forkT"]) != 20 {
			t.Fatalf("rescaled branch forkT = %#v, want 20", m["forkT"])
		}
	}

	// 5. position_story_elements performs atomic batch positioning + deterministic align/distribute in ONE revision bump.
	posRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "position_story_elements",
		Arguments: map[string]any{
			"story_dir": storyDir,
			"timelines": []map[string]any{
				{"timeline_id": "main", "length": 2400.0},
				{"timeline_id": brID, "offset_y": -200.0, "fork_t": 30.0},
			},
			"nodes": []map[string]any{
				{"node_id": n1ID, "x": 260.0, "y": 150.0},
				{"node_id": n2ID, "x": 400.0, "y": 190.0},
				{"node_id": n3ID, "x": 520.0, "y": 170.0},
				{"node_id": n4ID, "x": 700.0, "y": 210.0},
			},
			"node_ids":   []string{n1ID, n2ID, n3ID, n4ID},
			"align":      "top",
			"distribute": "horizontal",
			"gap":        32.0,
		},
	})
	if err != nil || posRes.IsError {
		t.Fatalf("position_story_elements failed: err=%v res=%#v", err, posRes)
	}
	posSC := posRes.StructuredContent.(map[string]any)
	posStory := posSC["story"].(map[string]any)
	if gotRev := int(asFloat(posStory["revision"])); gotRev != revBeforeBatch+1 {
		t.Fatalf("atomic position_story_elements bumped revision from %d to %d, want exactly +1", revBeforeBatch, gotRev)
	}
	posGeom := posSC["canvasGeometry"].(map[string]any)
	if asFloat(posGeom["spineWidth"]) != 2400 {
		t.Fatalf("expected updated spineWidth=2400, got %#v", posGeom["spineWidth"])
	}
	if len(posGeom["overlaps"].([]any)) != 0 {
		t.Fatalf("expected 0 overlaps after top align + 32px horizontal distribute, got %#v", posGeom["overlaps"])
	}
	// Verify exact coordinates: all Y=150; X = 260, 460, 660, 860 (step = 168 + 32 = 200)
	expectedX := map[string]float64{n1ID: 260, n2ID: 460, n3ID: 660, n4ID: 860}
	for _, rawN := range posStory["nodes"].([]any) {
		m := rawN.(map[string]any)
		id := m["id"].(string)
		if asFloat(m["y"]) != 150 || asFloat(m["x"]) != expectedX[id] {
			t.Fatalf("node %s positioned at (%v, %v), want (%v, 150)", id, m["x"], m["y"], expectedX[id])
		}
	}

	// 6. Fail-closed validation: bad node ID, invalid align mode, and out-of-workspace path must fail without bumping revision.
	revAfterBatch := int(asFloat(posStory["revision"]))
	for _, badArgs := range []map[string]any{
		{"story_dir": storyDir, "nodes": []map[string]any{{"node_id": "nonexistent", "x": 100.0}}},
		{"story_dir": storyDir, "node_ids": []string{n1ID, n2ID}, "align": "bogus"},
		{"story_dir": outside, "nodes": []map[string]any{{"node_id": n1ID, "x": 100.0}}},
	} {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "position_story_elements", Arguments: badArgs})
		if err == nil && (res == nil || !res.IsError) {
			t.Fatalf("expected position_story_elements(%#v) to fail, got %#v", badArgs, res)
		}
	}
	gCheck, _ := cs.CallTool(ctx, &mcp.CallToolParams{Name: "get_story_graph", Arguments: map[string]any{"story_dir": storyDir}})
	if gotRev := int(asFloat(gCheck.StructuredContent.(map[string]any)["revision"])); gotRev != revAfterBatch {
		t.Fatalf("failed position_story_elements mutated revision: got %d, want %d", gotRev, revAfterBatch)
	}
}
