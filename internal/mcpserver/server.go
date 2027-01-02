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
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/danicat/ghostwriter/internal/recorder"
	"github.com/danicat/ghostwriter/internal/story"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/danicat/mcp-app-kit/scratch"
	"github.com/danicat/mcp-app-kit/settings"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	AppResourceURI = "ui://ghostwriter/app.html"
	AppMIMEType    = mcpui.AppResourceMIME
)

// Server wires the Ghostwriter story store, two-tier settings, scratch resources,
// and local mic recorder to MCP tools and resources.
// Active workspace/story state is strictly scoped to this live MCP server session so
// closing and reopening the side pane preserves the active folder without leaking
// across separate conversations.
type Server struct {
	mcpServer       *mcp.Server
	store           *story.Store
	rec             *recorder.Manager
	scratch         *scratch.Store
	settings        *settings.Store
	storyMu         sync.Mutex // serializes read-modify-write on story.json & session state
	activeWorkspace story.WorkspaceInfo
	activeStoryDir  string
	scratchSession  string
	scratchStoryDir string
}

// New creates a configured Ghostwriter MCP server.
func New(st *story.Store, rec *recorder.Manager) *Server {
	scratchStore, err := scratch.NewStore(scratch.Options{
		DataDir:   st.DataDir,
		AppScheme: "ghostwriter",
	})
	if err != nil {
		panic(fmt.Sprintf("ghostwriter: init scratch store: %v", err))
	}
	settingsStore, err := settings.NewStore(settings.Options{
		AppName:    "ghostwriter",
		DataDir:    st.DataDir,
		PluginRoot: strings.TrimSpace(os.Getenv("PLUGIN_ROOT")),
		Defaults: map[string]any{
			"defaultFormat":  "short_story",
			"microphoneId":   "",
			"snapToTimeline": true,
			"showGrid":       true,
			"toolbarLayout":  "scroll",
			"theme":          "system",
		},
	})
	if err != nil {
		panic(fmt.Sprintf("ghostwriter: init settings store: %v", err))
	}

	s := &Server{
		store:    st,
		rec:      rec,
		scratch:  scratchStore,
		settings: settingsStore,
	}

	s.mcpServer = mcp.NewServer(&mcp.Implementation{
		Name:    "ghostwriter",
		Version: "0.5.2",
	}, nil)

	s.registerResource()
	if err := s.scratch.RegisterResourceTemplate(
		s.mcpServer,
		"ghostwriter-scratch",
		"Ghostwriter ephemeral unbound scratch story bundles and manifests",
	); err != nil {
		panic(fmt.Sprintf("ghostwriter: register scratch resource template: %v", err))
	}
	s.registerModelTools()
	s.registerAppTools()
	return s
}

// MCP returns the underlying MCP server for stdio transport execution.
func (s *Server) MCP() *mcp.Server {
	return s.mcpServer
}

func (s *Server) registerResource() {
	if err := mcpui.AddUIResourceFunc(
		s.mcpServer,
		AppResourceURI,
		"Ghostwriter Story Canvas",
		func(_ context.Context) ([]byte, error) {
			html, err := LoadAppHTML()
			if err != nil {
				return nil, fmt.Errorf("load Ghostwriter UI HTML: %w", err)
			}
			return []byte(html), nil
		},
		mcpui.ResourceMetaOptions{
			PrefersBorder: mcpui.Bool(false),
		},
	); err != nil {
		panic(fmt.Sprintf("ghostwriter: register UI resource: %v", err))
	}
}

func (s *Server) resolveWorkspaceForCall(explicitWorkspace, explicitStoryDir string) story.WorkspaceInfo {
	scratchBase := ""
	if s.scratch != nil {
		scratchBase = s.scratch.BaseDir()
	}
	if strings.TrimSpace(explicitWorkspace) != "" {
		canonWS := story.CanonicalPath(explicitWorkspace)
		if scratchBase != "" && mcpui.ValidateWorkspacePath(canonWS, scratchBase) != nil {
			return story.WorkspaceInfo{Label: "Unbound scratchpad"}
		}
		return story.ResolveWorkspace(explicitWorkspace)
	}
	if strings.TrimSpace(explicitStoryDir) != "" {
		canonStory := story.CanonicalPath(explicitStoryDir)
		// Mechanically refuse to treat an internal ${PLUGIN_DATA}/scratch/<session-id> directory as a bound workspace.
		if scratchBase != "" && mcpui.ValidateWorkspacePath(canonStory, scratchBase) != nil {
			return story.WorkspaceInfo{Label: "Unbound scratchpad"}
		}
		return story.ResolveWorkspace(filepath.Dir(canonStory))
	}
	return story.ResolveWorkspace("")
}

func (s *Server) resolveOrCreateActiveStory(storyDir, workspace string) (*story.Story, story.WorkspaceInfo, error) {
	ws := s.resolveWorkspaceForCall(workspace, storyDir)

	if strings.TrimSpace(storyDir) != "" {
		st, err := s.store.LoadStory(storyDir)
		if err != nil {
			return nil, ws, err
		}
		s.rememberActive(st.FolderPath, ws)
		return st, ws, nil
	}

	if ws.RootDir == "" {
		return nil, ws, errors.New("workspace path is required; call open_ghostwriter with this conversation's active workspace path")
	}

	targetScope := "workspace"
	if ws.IsWorktree {
		targetScope = "worktree"
	}

	// 1. Check the per-workspace remembered story, strictly confined to this workspace.
	prefs := s.store.LoadPreferences()
	if remembered := strings.TrimSpace(prefs.WorkspaceStories[ws.ScopeKey]); remembered != "" {
		if story.IsWithinDir(remembered, ws.RootDir) {
			if st, err := s.store.LoadStory(remembered); err == nil {
				return st, ws, nil
			}
		}
	}

	// 2. Check existing stories strictly inside this project/worktree.
	scopedStories := s.store.ListStoriesInDir(ws.RootDir, targetScope)
	if len(scopedStories) > 0 {
		if st, err := s.store.LoadStory(scopedStories[0].FolderPath); err == nil {
			s.rememberActive(st.FolderPath, ws)
			return st, ws, nil
		}
	}

	// 3. Brand new project or worktree: create a clean fresh story inside the workspace.
	st, err := s.store.CreateStory(ws.RootDir, "Untitled Story", "Attach voice notes, images, files, URLs, and notes along the Sacred Timeline.")
	if err != nil {
		return nil, ws, err
	}
	s.rememberActive(st.FolderPath, ws)
	return st, ws, nil
}

func (s *Server) rememberActive(storyDir string, ws story.WorkspaceInfo) {
	canonStory := story.CanonicalPath(storyDir)
	if canonStory == "" {
		return
	}

	prefs := s.store.LoadPreferences()
	if prefs.WorkspaceStories == nil {
		prefs.WorkspaceStories = map[string]string{}
	}
	if ws.RootDir != "" && story.IsWithinDir(canonStory, ws.RootDir) {
		prefs.WorkspaceStories[ws.ScopeKey] = canonStory
	}
	_ = s.store.SavePreferences(prefs)
}

func (s *Server) ensureScratchStoryLocked() (*story.Story, string, *mcp.ResourceLink, error) {
	if s.scratchSession != "" && s.scratchStoryDir != "" {
		if st, err := s.store.LoadStory(s.scratchStoryDir); err == nil {
			uri, link := s.syncScratchResourceLocked(st)
			return st, uri, link, nil
		}
	}
	sess, err := s.scratch.NewSession()
	if err != nil {
		return nil, "", nil, fmt.Errorf("create scratch session: %w", err)
	}
	st, err := s.store.CreateStory(sess.Dir, "Untitled Story", "Attach voice notes, images, files, URLs, and notes along the Sacred Timeline.")
	if err != nil {
		return nil, "", nil, fmt.Errorf("create scratch story: %w", err)
	}
	s.scratchSession = sess.ID
	s.scratchStoryDir = st.FolderPath
	s.activeStoryDir = st.FolderPath
	uri, link := s.syncScratchResourceLocked(st)
	return st, uri, link, nil
}

func (s *Server) syncScratchResourceLocked(st *story.Story) (string, *mcp.ResourceLink) {
	if st == nil || s.scratch == nil || s.scratchSession == "" {
		return "", nil
	}
	if !story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
		return "", nil
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return "", nil
	}
	meta, err := s.scratch.WriteFile(s.scratchSession, story.StoryFileName, raw, "application/json")
	if err != nil {
		return "", nil
	}
	return meta.URI, s.scratch.ResourceLink(meta, st.Title+" (story.json)")
}

func (s *Server) effectivePreferences(wsRoot string) (story.Preferences, *settings.Snapshot) {
	prefs := story.Preferences{
		DefaultFormat:  "short_story",
		SnapToTimeline: true,
		ShowGrid:       true,
		Theme:          "system",
	}
	if s.settings == nil {
		return s.store.LoadPreferences(), nil
	}
	snap, err := s.settings.Load(wsRoot)
	if err != nil {
		// Fall back cleanly to global tier if workspace path is temporarily unavailable.
		snap, err = s.settings.Load("")
		if err != nil {
			return s.store.LoadPreferences(), nil
		}
	}
	if v, ok := snap.Effective["defaultFormat"].(string); ok && strings.TrimSpace(v) != "" {
		prefs.DefaultFormat = v
	}
	if v, ok := snap.Effective["microphoneId"].(string); ok {
		prefs.MicrophoneID = strings.TrimSpace(v)
	}
	if v, ok := snap.Effective["snapToTimeline"].(bool); ok {
		prefs.SnapToTimeline = v
	}
	if v, ok := snap.Effective["showGrid"].(bool); ok {
		prefs.ShowGrid = v
	}
	if v, ok := snap.Effective["toolbarLayout"].(string); ok && (v == "wrap" || v == "scroll") {
		prefs.ToolbarLayout = v
	} else {
		prefs.ToolbarLayout = "scroll"
	}
	if v, ok := snap.Effective["theme"].(string); ok && (v == "system" || v == "light" || v == "dark") {
		prefs.Theme = v
	} else {
		prefs.Theme = "system"
	}
	return prefs, snap
}

func (s *Server) buildBootstrapPayload(st *story.Story, ws story.WorkspaceInfo) map[string]any {
	var stories []story.StorySummary
	if ws.RootDir != "" {
		stories, _ = s.store.ListStories(ws.RootDir)
	} else if st != nil {
		stories = []story.StorySummary{{
			ID:         st.ID,
			Title:      st.Title,
			Slug:       st.Slug,
			FolderPath: st.FolderPath,
			NodeCount:  len(st.Nodes),
			UpdatedAt:  st.UpdatedAt,
			Scope:      "scratch",
		}}
	}
	isScratch := ws.RootDir == "" && st != nil && s.scratch != nil && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir())
	scratchURI := ""
	if isScratch && s.scratchSession != "" {
		if u, err := s.scratch.URI(s.scratchSession, story.StoryFileName); err == nil {
			scratchURI = u
		}
	}
	prefs, settingsSnap := s.effectivePreferences(ws.RootDir)
	homeDir, _ := os.UserHomeDir()
	return map[string]any{
		"story":              st,
		"needsWorkspace":     false,
		"workspaceBound":     ws.RootDir != "",
		"isScratch":          isScratch,
		"scratchSessionId":   s.scratchSession,
		"scratchResourceUri": scratchURI,
		"stories":            stories,
		"availableSkills":    s.store.DiscoverSkills(ws.RootDir),
		"workspaceDir":       ws.RootDir,
		"homeDir":            homeDir,
		"workspaceInfo":      ws,
		"preferences":        prefs,
		"settings":           settingsSnap,
		"settingsDigest":     settingsDigest(prefs, settingsSnap),
		"recorder":           s.rec.BasicStatus(),
	}
}

func (s *Server) registerModelTools() {
	// 1. open_ghostwriter (aux_pane entrypoint)
	type openInput struct {
		StoryDir  string `json:"story_dir,omitempty" jsonschema:"Optional absolute path to a *.ghostwriter story folder to open."`
		Workspace string `json:"workspace,omitempty" jsonschema:"Optional workspace or project directory for creating and discovering stories."`
	}
	openMeta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
		ResourceURI: AppResourceURI,
		Entrypoints: []mcpui.Entrypoint{
			{
				Type:                 "aux_pane",
				Title:                "Ghostwriter",
				HideFloatingComposer: true,
			},
		},
	})
	if err != nil {
		panic(fmt.Sprintf("ghostwriter: build open_ghostwriter metadata: %v", err))
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "open_ghostwriter",
		Title:       "Ghostwriter",
		Description: "Open or refresh the Ghostwriter Sacred Timeline and mind-map canvas in the side pane. Pass workspace (or story_dir) to open a project folder directly, or call with empty {} to open directly into an interactive scratch canvas (or restore the active session folder).",
		Meta:        openMeta,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in openInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		// Mechanical scratch-path guard: never treat ${PLUGIN_DATA}/scratch/<session-id> as a project workspace.
		if s.scratch != nil && strings.TrimSpace(in.Workspace) != "" {
			if err := mcpui.ValidateWorkspacePath(story.CanonicalPath(in.Workspace), s.scratch.BaseDir()); err != nil {
				return nil, nil, err
			}
		}
		ws := s.resolveWorkspaceForCall(in.Workspace, in.StoryDir)
		if strings.TrimSpace(in.StoryDir) == "" && ws.RootDir == "" {
			// Preserve an already-open folder when the side pane is closed and reopened
			// within the same live MCP server session.
			if s.activeWorkspace.RootDir != "" {
				restoredWS := story.ResolveWorkspace(s.activeWorkspace.RootDir)
				var st *story.Story
				var err error
				if s.activeStoryDir != "" && story.IsWithinDir(s.activeStoryDir, restoredWS.RootDir) {
					st, err = s.store.LoadStory(s.activeStoryDir)
				}
				if st == nil || err != nil {
					st, restoredWS, err = s.resolveOrCreateActiveStory("", restoredWS.RootDir)
				}
				if err == nil && st != nil {
					s.activeWorkspace = restoredWS
					s.activeStoryDir = st.FolderPath
					summary := fmt.Sprintf("Restored Ghostwriter story %q (%s, workspace: %s, rev %d).",
						st.Title, st.FolderPath, restoredWS.Label, st.Revision)
					return mcpui.StructuredResult[any](summary, s.buildBootstrapPayload(st, restoredWS))
				}
			}
			st, scratchURI, link, err := s.ensureScratchStoryLocked()
			if err != nil {
				return nil, nil, err
			}
			unboundWS := story.WorkspaceInfo{Label: "Unbound scratchpad"}
			summary := fmt.Sprintf("Opened Ghostwriter scratch canvas %q (%s).", st.Title, scratchURI)
			res, out, rerr := mcpui.StructuredResult[any](summary, s.buildBootstrapPayload(st, unboundWS))
			if rerr == nil && link != nil {
				res.Content = append(res.Content, link)
			}
			return res, out, rerr
		}
		st, ws, err := s.resolveOrCreateActiveStory(in.StoryDir, in.Workspace)
		if err != nil {
			return nil, nil, err
		}
		// If story_dir lives inside ${PLUGIN_DATA}/scratch/<session-id>, keep scratch mode
		// and never leak the random scratch session ID as a workspace name.
		if s.scratch != nil && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
			ws = story.WorkspaceInfo{Label: "Unbound scratchpad"}
			if rel, rerr := filepath.Rel(s.scratch.BaseDir(), st.FolderPath); rerr == nil {
				parts := strings.Split(filepath.ToSlash(rel), "/")
				if len(parts) > 0 && parts[0] != "" && parts[0] != "." && parts[0] != ".." {
					s.scratchSession = parts[0]
				}
			}
			s.scratchStoryDir = st.FolderPath
			s.activeStoryDir = st.FolderPath
			s.syncScratchResourceLocked(st)
		} else {
			if ws.RootDir != "" {
				s.activeWorkspace = ws
			}
			s.activeStoryDir = st.FolderPath
		}
		summary := fmt.Sprintf("Opened Ghostwriter story %q (%s, workspace: %s, rev %d) with %d timelines, %d nodes, %d edges, and %d clusters.",
			st.Title, st.FolderPath, ws.Label, st.Revision, len(st.Timelines), len(st.Nodes), len(st.Edges), len(st.Clusters))
		return mcpui.StructuredResult[any](summary, s.buildBootstrapPayload(st, ws))
	})

	// 2. get_story_graph
	type graphInput struct {
		StoryDir string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
	}
	type storyGraphResponse struct {
		*story.Story
		CanvasGeometry story.CanvasGeometry `json:"canvasGeometry"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "get_story_graph",
		Title:       "Get Story Graph",
		Description: "Read the active Ghostwriter story's metadata, skills, timelines, branches, multimodal asset nodes (with coordinates and absolute file paths), clusters, edges, and canonical canvasGeometry (bounding boxes and pairwise node overlaps).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in graphInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		resp := storyGraphResponse{
			Story:          st,
			CanvasGeometry: story.ComputeCanvasGeometry(st),
		}
		raw, _ := json.MarshalIndent(resp, "", "  ")
		return mcpui.StructuredResult[any](string(raw), resp)
	})

	// 3. update_story_meta
	type updateMetaInput struct {
		StoryDir      string               `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Title         *string              `json:"title,omitempty" jsonschema:"New display title for the story."`
		Description   *string              `json:"description,omitempty" jsonschema:"New story description."`
		SkillBindings *story.SkillBindings `json:"skill_bindings,omitempty" jsonschema:"Scoped skill bindings (preActivate, byCardType, review) activated during Materialise."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_meta",
		Title:       "Update Story Metadata",
		Description: "Rename the active story, update its description, or update its scoped skill bindings (preActivate, byCardType, review).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateMetaInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, ws, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
			st.Title = strings.TrimSpace(*in.Title)
		}
		if in.Description != nil {
			st.Description = strings.TrimSpace(*in.Description)
		}
		if in.SkillBindings != nil {
			st.SkillBindings = *in.SkillBindings
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		s.rememberActive(st.FolderPath, ws)
		msg := fmt.Sprintf("Updated story %q (%s, rev %d, skills: %v).", st.Title, st.FolderPath, st.Revision, st.SkillBindings.AllNames())
		return mcpui.StructuredResult[any](msg, map[string]any{"story": st})
	})

	// 4. add_story_node
	type addNodeInput struct {
		StoryDir   string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Kind       string   `json:"kind" jsonschema:"Node kind: note, url, file, image, voice, video, research, task, or version."`
		Title      string   `json:"title" jsonschema:"Short display title for the node."`
		Body       string   `json:"body,omitempty" jsonschema:"Written note content, research query, extraction/reuse instructions (for version nodes), or caption/context for the asset."`
		URL        string   `json:"url,omitempty" jsonschema:"Web URL when kind is url, image, or video."`
		VersionID  string   `json:"version_id,omitempty" jsonschema:"Saved version ID (e.g. v001) when kind is version."`
		FilePath   string   `json:"file_path,omitempty" jsonschema:"Absolute local file path to copy into the story assets folder."`
		TimelineID string   `json:"timeline_id,omitempty" jsonschema:"Timeline ID to attach this node to (e.g. main). Leave empty for a floating node."`
		TimelineT  *float64 `json:"timeline_t,omitempty" jsonschema:"Position along the timeline from 0 to 100."`
		X          *float64 `json:"x,omitempty" jsonschema:"Optional canvas X coordinate."`
		Y          *float64 `json:"y,omitempty" jsonschema:"Optional canvas Y coordinate."`
		ClusterID    string   `json:"cluster_id,omitempty" jsonschema:"Optional cluster ID."`
		Tags         []string `json:"tags,omitempty" jsonschema:"Optional short tags (e.g. ['research-finding', 'unreviewed'])."`
		Citation     *bool    `json:"citation,omitempty" jsonschema:"For note cards: preserve the full quote verbatim during Materialise."`
		CopyeditOnly *bool    `json:"copyedit_only,omitempty" jsonschema:"For note cards: take at face value, allowing only grammar/typo fixes without changing tone or voice."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "add_story_node",
		Title:       "Add Story Node",
		Description: "Add a written note, URL, research topic, or local multimodal file asset to the Ghostwriter canvas, optionally anchored to a timeline point or cluster.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in addNodeInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		kind := story.NodeKind(strings.ToLower(strings.TrimSpace(in.Kind)))
		if kind == "" {
			if strings.TrimSpace(in.VersionID) != "" {
				kind = story.KindVersion
			} else {
				kind = story.KindNote
			}
		}
		cleanVersionID := strings.TrimSpace(in.VersionID)
		if kind == story.KindVersion || cleanVersionID != "" {
			validID, verr := story.ValidateVersionID(cleanVersionID)
			if verr != nil {
				return nil, nil, fmt.Errorf("version node requires a valid version_id: %w", verr)
			}
			if _, verr := s.store.GetVersion(st.FolderPath, validID); verr != nil {
				return nil, nil, fmt.Errorf("cannot add version node: version %q not found or was deleted", validID)
			}
			cleanVersionID = validID
			kind = story.KindVersion
		}
		node := story.Node{
			ID:           story.NewID("node"),
			Kind:         kind,
			Title:        strings.TrimSpace(in.Title),
			Body:         in.Body,
			URL:          story.NormalizeURL(in.URL),
			VersionID:    cleanVersionID,
			TimelineID:   strings.TrimSpace(in.TimelineID),
			ClusterID:    strings.TrimSpace(in.ClusterID),
			Tags:         in.Tags,
			Citation:     in.Citation != nil && *in.Citation,
			CopyeditOnly: in.CopyeditOnly != nil && *in.CopyeditOnly,
			CreatedAt:    story.NowRFC3339(),
		}
		if node.Title == "" {
			if kind == story.KindVersion {
				node.Title = "Version " + cleanVersionID
			} else {
				node.Title = "Untitled " + string(kind)
			}
		}
		if in.FilePath != "" {
			rel, abs, mimeType, size, inferred, err := s.store.ImportFileAsset(st.FolderPath, in.FilePath)
			if err != nil {
				return nil, nil, err
			}
			node.AssetRelPath = rel
			node.AssetAbsPath = abs
			node.MimeType = mimeType
			node.SizeBytes = size
			if in.Kind == "" || kind == story.KindFile {
				node.Kind = inferred
			}
		}

		if in.X != nil && !isFinite(*in.X) {
			return nil, nil, errors.New("x must be a finite number")
		}
		if in.Y != nil && !isFinite(*in.Y) {
			return nil, nil, errors.New("y must be a finite number")
		}
		if in.TimelineT != nil && !isFinite(*in.TimelineT) {
			return nil, nil, errors.New("timeline_t must be a finite number")
		}

		sw := story.SpineWidth(st)
		t := 0.0
		if node.TimelineID != "" {
			if in.TimelineT != nil {
				t = clamp(*in.TimelineT, 0, 100)
			} else {
				t = clamp(float64(len(st.Nodes)+1)*14.0, 8, 92)
			}
			node.TimelineT = t
			node.X = story.SpineX0 + (t/100.0)*sw
		} else {
			node.TimelineT = 0
			node.X = story.SpineX0 + 0.5*sw
		}
		node.Y = story.SpineY - 110
		if node.TimelineID != "" {
			for _, tl := range st.Timelines {
				if tl.ID == node.TimelineID {
					dir := -1.0
					if len(st.Nodes)%2 == 1 {
						dir = 1.0
					}
					node.Y = story.SpineY + tl.OffsetY + dir*115
					break
				}
			}
		}
		if in.X != nil {
			node.X = *in.X
		}
		if in.Y != nil {
			node.Y = *in.Y
		}
		if in.X == nil && in.Y == nil {
			node.X, node.Y = avoidNodeCollision(st, node.X, node.Y)
			if node.TimelineID != "" && in.TimelineT == nil {
				node.TimelineT = story.TimelineTFromX(node.X, st)
			}
		} else if in.X != nil && node.TimelineID != "" && in.TimelineT == nil {
			node.TimelineT = story.TimelineTFromX(node.X, st)
		}

		st.Nodes = append(st.Nodes, node)
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		if s.scratch != nil && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
			s.syncScratchResourceLocked(st)
		}
		msg := fmt.Sprintf("Added %s node %q (%s) to story %q (rev %d).", node.Kind, node.Title, node.ID, st.Title, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"node": node, "story": st})
	})

	// 5. update_story_node
	type updateNodeInput struct {
		StoryDir   string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		NodeID     string   `json:"node_id" jsonschema:"ID of the node to update."`
		Kind       *string  `json:"kind,omitempty" jsonschema:"Updated node kind."`
		Title      *string  `json:"title,omitempty" jsonschema:"Updated title."`
		Body       *string  `json:"body,omitempty" jsonschema:"Updated note body or caption."`
		URL        *string  `json:"url,omitempty" jsonschema:"Updated URL."`
		VersionID  *string  `json:"version_id,omitempty" jsonschema:"Updated saved version ID (e.g. v001) for version nodes."`
		FilePath   *string  `json:"file_path,omitempty" jsonschema:"Optional absolute local file path to copy into assets/ and attach to this node (e.g. a generated Nano Banana 3 illustration PNG)."`
		TimelineID *string  `json:"timeline_id,omitempty" jsonschema:"Timeline ID to attach to (set empty string '' to detach)."`
		TimelineT  *float64 `json:"timeline_t,omitempty" jsonschema:"Updated timeline position (0-100)."`
		X          *float64 `json:"x,omitempty" jsonschema:"Updated canvas X coordinate."`
		Y          *float64 `json:"y,omitempty" jsonschema:"Updated canvas Y coordinate."`
		ClusterID    *string  `json:"cluster_id,omitempty" jsonschema:"Cluster ID (set empty string '' to remove from cluster)."`
		Tags         []string `json:"tags,omitempty" jsonschema:"Replace tags on this node."`
		Citation     *bool    `json:"citation,omitempty" jsonschema:"For note cards: preserve the full quote verbatim during Materialise."`
		CopyeditOnly *bool    `json:"copyedit_only,omitempty" jsonschema:"For note cards: take at face value, allowing only grammar/typo fixes without changing tone or voice."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_node",
		Title:       "Update Story Node",
		Description: "Edit a node's text, URL, kind, canvas position, timeline anchor, cluster membership, or tags.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateNodeInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		idx := -1
		for i := range st.Nodes {
			if st.Nodes[i].ID == in.NodeID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return nil, nil, fmt.Errorf("node %q not found", in.NodeID)
		}
		n := &st.Nodes[idx]
		if in.Kind != nil && strings.TrimSpace(*in.Kind) != "" {
			n.Kind = story.NodeKind(strings.ToLower(strings.TrimSpace(*in.Kind)))
		}
		if in.Title != nil {
			n.Title = strings.TrimSpace(*in.Title)
		}
		if in.Body != nil {
			n.Body = *in.Body
		}
		if in.URL != nil {
			n.URL = strings.TrimSpace(*in.URL)
		}
		if in.VersionID != nil {
			validID, verr := story.ValidateVersionID(*in.VersionID)
			if verr != nil {
				return nil, nil, fmt.Errorf("invalid version_id: %w", verr)
			}
			if _, verr := s.store.GetVersion(st.FolderPath, validID); verr != nil {
				return nil, nil, fmt.Errorf("cannot link version node: version %q not found or was deleted", validID)
			}
			n.VersionID = validID
		}
		if in.FilePath != nil && strings.TrimSpace(*in.FilePath) != "" {
			rel, abs, mimeType, size, _, err := s.store.ImportFileAsset(st.FolderPath, strings.TrimSpace(*in.FilePath))
			if err != nil {
				return nil, nil, err
			}
			n.AssetRelPath = rel
			n.AssetAbsPath = abs
			n.MimeType = mimeType
			n.SizeBytes = size
		}
		if in.X != nil && !isFinite(*in.X) {
			return nil, nil, errors.New("x must be a finite number")
		}
		if in.Y != nil && !isFinite(*in.Y) {
			return nil, nil, errors.New("y must be a finite number")
		}
		if in.TimelineT != nil && !isFinite(*in.TimelineT) {
			return nil, nil, errors.New("timeline_t must be a finite number")
		}
		prevTimelineID := n.TimelineID
		if in.TimelineID != nil {
			n.TimelineID = strings.TrimSpace(*in.TimelineID)
		}
		if in.X != nil {
			n.X = *in.X
		}
		if in.Y != nil {
			n.Y = *in.Y
		}
		if in.TimelineT != nil {
			n.TimelineT = clamp(*in.TimelineT, 0, 100)
		} else if n.TimelineID == "" {
			n.TimelineT = 0
		} else if in.X != nil || (in.TimelineID != nil && prevTimelineID == "") {
			n.TimelineT = story.TimelineTFromX(n.X, st)
		}
		if in.ClusterID != nil {
			n.ClusterID = strings.TrimSpace(*in.ClusterID)
		}
		if in.Citation != nil {
			n.Citation = *in.Citation
		}
		if in.CopyeditOnly != nil {
			n.CopyeditOnly = *in.CopyeditOnly
		}
		if in.Tags != nil {
			n.Tags = in.Tags
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Updated node %q (%s, rev %d).", n.Title, n.ID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"node": *n, "story": st})
	})

	// 6. delete_story_node
	type deleteNodeInput struct {
		StoryDir string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		NodeID   string `json:"node_id" jsonschema:"ID of the node to delete."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "delete_story_node",
		Title:       "Delete Story Node",
		Description: "Remove a node from the canvas along with any edges connected to it.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in deleteNodeInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		var keptNodes []story.Node
		found := false
		for _, n := range st.Nodes {
			if n.ID == in.NodeID {
				found = true
				continue
			}
			keptNodes = append(keptNodes, n)
		}
		if !found {
			return nil, nil, fmt.Errorf("node %q not found", in.NodeID)
		}
		st.Nodes = keptNodes
		var keptEdges []story.Edge
		for _, e := range st.Edges {
			if e.SourceID == in.NodeID || e.TargetID == in.NodeID {
				continue
			}
			keptEdges = append(keptEdges, e)
		}
		st.Edges = keptEdges
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Deleted node %s (rev %d).", in.NodeID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"deletedNodeId": in.NodeID, "story": st})
	})

	// 7. add_story_branch
	type addBranchInput struct {
		StoryDir  string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Title     string   `json:"title" jsonschema:"Branch title (e.g. Subplot: The Detective)."`
		Narrative string   `json:"narrative,omitempty" jsonschema:"Broad-strokes narrative arc or thesis for this branch."`
		ParentID  string   `json:"parent_id,omitempty" jsonschema:"Parent timeline ID (defaults to main)."`
		ForkT     float64  `json:"fork_t" jsonschema:"Point along parent timeline (0-100) where this branch forks."`
		MergeT    *float64 `json:"merge_t,omitempty" jsonschema:"Optional point along parent timeline (0-100) where this branch merges back."`
		OffsetY   *float64 `json:"offset_y,omitempty" jsonschema:"Vertical offset in pixels from the main spine (negative = above, positive = below)."`
		Color     string   `json:"color,omitempty" jsonschema:"Optional pastel accent hex color."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "add_story_branch",
		Title:       "Add Timeline Branch",
		Description: "Fork a Loki-style branch off the Sacred Timeline (or another branch), optionally merging back at a later point.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in addBranchInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		parent := strings.TrimSpace(in.ParentID)
		if parent == "" {
			parent = "main"
		}
		offsetY := 145.0
		if in.OffsetY != nil {
			offsetY = *in.OffsetY
		} else if len(st.Timelines)%2 == 1 {
			offsetY = -145.0 * float64((len(st.Timelines)+1)/2)
		} else {
			offsetY = 145.0 * float64(len(st.Timelines)/2)
		}
		palette := []string{"#C7D2FE", "#86EFAC", "#FDA4AF", "#FEF08A"}
		color := strings.TrimSpace(in.Color)
		if color == "" {
			color = palette[(len(st.Timelines)-1)%len(palette)]
		}
		br := story.Timeline{
			ID:        story.NewID("branch"),
			Title:     strings.TrimSpace(in.Title),
			Narrative: strings.TrimSpace(in.Narrative),
			ParentID:  parent,
			ForkT:     clamp(in.ForkT, 5, 90),
			MergeT:    in.MergeT,
			OffsetY:   offsetY,
			Color:     color,
		}
		if br.Title == "" {
			br.Title = fmt.Sprintf("Branch %d", len(st.Timelines))
		}
		st.Timelines = append(st.Timelines, br)
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Forked branch %q (%s) from %s at %.0f%% (rev %d).", br.Title, br.ID, br.ParentID, br.ForkT, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"branch": br, "story": st})
	})

	// 8. update_story_timeline
	type updateTimelineInput struct {
		StoryDir     string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		TimelineID   string   `json:"timeline_id" jsonschema:"Timeline ID to update (e.g. main or branch-...)."`
		Title        *string  `json:"title,omitempty" jsonschema:"Updated timeline title."`
		Narrative    *string  `json:"narrative,omitempty" jsonschema:"Broad-strokes narrative arc or overarching thesis tying this timeline together."`
		HeroFilePath *string  `json:"hero_file_path,omitempty" jsonschema:"Optional absolute local image path to copy into assets/ and set as this timeline's cover / key visual (hero image, book cover, poster, etc.)."`
		HeroPrompt   *string  `json:"hero_prompt,omitempty" jsonschema:"Optional visual prompt/brief for generating the timeline's cover / key visual."`
		HeroAspect   *string  `json:"hero_aspect,omitempty" jsonschema:"Optional aspect ratio for the cover / key visual (e.g. 16:9, 2:3, 3:4, 1:1, 4:3)."`
		HeroRole     *string  `json:"hero_role,omitempty" jsonschema:"Optional visual role label (e.g. Hero Image, Book Cover, Poster, Chapter Opener)."`
		ClearHero    bool     `json:"clear_hero,omitempty" jsonschema:"Set true to remove the attached cover / hero image from this timeline."`
		ForkT        *float64 `json:"fork_t,omitempty" jsonschema:"Updated fork point (0-100) for branches."`
		MergeT       *float64 `json:"merge_t,omitempty" jsonschema:"Updated merge-back point (0-100) for branches."`
		ClearMerge   bool     `json:"clear_merge,omitempty" jsonschema:"Set true to leave a branch open instead of merging back."`
		OffsetY        *float64 `json:"offset_y,omitempty" jsonschema:"Updated vertical offset in pixels."`
		Length         *float64 `json:"length,omitempty" jsonschema:"Updated Sacred Timeline spine length in canvas pixels (600-6000, default 960)."`
		RescaleAnchors bool     `json:"rescale_anchors,omitempty" jsonschema:"When changing main spine length, rescale node/cluster/branch timelineT, forkT, and mergeT anchors to match human endcap spine resizing."`
		Color          *string  `json:"color,omitempty" jsonschema:"Updated accent hex color."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_timeline",
		Title:       "Update Timeline or Branch",
		Description: "Rename, set the broad-strokes narrative arc, or attach a hero image on the Sacred Timeline or a branch, or adjust a branch's fork/merge points, vertical offset, or color.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateTimelineInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		idx := -1
		for i := range st.Timelines {
			if st.Timelines[i].ID == in.TimelineID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return nil, nil, fmt.Errorf("timeline %q not found", in.TimelineID)
		}
		tl := &st.Timelines[idx]
		if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
			tl.Title = strings.TrimSpace(*in.Title)
		}
		if in.Narrative != nil {
			tl.Narrative = strings.TrimSpace(*in.Narrative)
		}
		if in.HeroPrompt != nil {
			tl.HeroPrompt = strings.TrimSpace(*in.HeroPrompt)
		}
		if in.HeroAspect != nil {
			tl.HeroAspect = strings.TrimSpace(*in.HeroAspect)
		}
		if in.HeroRole != nil {
			tl.HeroRole = strings.TrimSpace(*in.HeroRole)
		}
		if in.ClearHero {
			tl.HeroRelPath = ""
			tl.HeroAbsPath = ""
			tl.HeroMimeType = ""
		} else if in.HeroFilePath != nil && strings.TrimSpace(*in.HeroFilePath) != "" {
			rel, abs, mimeType, _, _, err := s.store.ImportFileAsset(st.FolderPath, strings.TrimSpace(*in.HeroFilePath))
			if err != nil {
				return nil, nil, err
			}
			tl.HeroRelPath = rel
			tl.HeroAbsPath = abs
			tl.HeroMimeType = mimeType
		}
		if in.Color != nil && strings.TrimSpace(*in.Color) != "" {
			tl.Color = strings.TrimSpace(*in.Color)
		}
		if in.Length != nil && tl.ID == "main" {
			if !isFinite(*in.Length) {
				return nil, nil, errors.New("length must be a finite number")
			}
			story.ResizeMainSpine(st, *in.Length, in.RescaleAnchors)
		}
		if tl.ID != "main" {
			if in.ForkT != nil {
				tl.ForkT = clamp(*in.ForkT, 5, 90)
			}
			if in.ClearMerge {
				tl.MergeT = nil
			} else if in.MergeT != nil {
				v := clamp(*in.MergeT, 0, 98)
				tl.MergeT = &v
			}
			if in.OffsetY != nil {
				tl.OffsetY = *in.OffsetY
			}
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Updated timeline %q (%s, rev %d).", tl.Title, tl.ID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"timeline": *tl, "story": st})
	})

	// 9. delete_story_branch
	type deleteBranchInput struct {
		StoryDir   string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		TimelineID string `json:"timeline_id" jsonschema:"Branch timeline ID to delete (cannot delete main)."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "delete_story_branch",
		Title:       "Delete Timeline Branch",
		Description: "Delete a non-main branch and detach any nodes anchored to it.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in deleteBranchInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		if in.TimelineID == "main" {
			return nil, nil, errors.New("cannot delete the main Sacred Timeline")
		}
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		var kept []story.Timeline
		found := false
		for _, tl := range st.Timelines {
			if tl.ID == in.TimelineID {
				found = true
				continue
			}
			kept = append(kept, tl)
		}
		if !found {
			return nil, nil, fmt.Errorf("branch %q not found", in.TimelineID)
		}
		st.Timelines = kept
		for i := range st.Nodes {
			if st.Nodes[i].TimelineID == in.TimelineID {
				st.Nodes[i].TimelineID = ""
			}
		}
		for i := range st.Clusters {
			if st.Clusters[i].TimelineID == in.TimelineID {
				st.Clusters[i].TimelineID = ""
			}
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Deleted branch %s (rev %d).", in.TimelineID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"deletedTimelineId": in.TimelineID, "story": st})
	})

	// 10. connect_story_nodes
	type connectInput struct {
		StoryDir  string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		SourceID  string `json:"source_id" jsonschema:"Source node or cluster ID."`
		TargetID  string `json:"target_id" jsonschema:"Target node or cluster ID."`
		Direction string `json:"direction,omitempty" jsonschema:"directed or bidirectional (defaults to directed)."`
		Style     string `json:"style,omitempty" jsonschema:"solid (default) or arc (dashed narrative callback / weaving arc)."`
		Label     string `json:"label,omitempty" jsonschema:"Optional short relationship label (e.g. inspires, recalls, foreshadows, finding)."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "connect_story_nodes",
		Title:       "Connect Story Nodes or Clusters",
		Description: "Create a directed or bidirectional edge (solid link or dashed narrative callback arc) between any two nodes and/or clusters (node->node, cluster->node, node->cluster, or cluster->cluster) on the Ghostwriter canvas.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in connectInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		if in.SourceID == "" || in.TargetID == "" || in.SourceID == in.TargetID {
			return nil, nil, errors.New("distinct source_id and target_id are required")
		}
		if !hasStoryEndpoint(st, in.SourceID) {
			return nil, nil, fmt.Errorf("source endpoint %q not found as a node or cluster", in.SourceID)
		}
		if !hasStoryEndpoint(st, in.TargetID) {
			return nil, nil, fmt.Errorf("target endpoint %q not found as a node or cluster", in.TargetID)
		}
		dir := story.EdgeDirected
		if strings.EqualFold(strings.TrimSpace(in.Direction), "bidirectional") {
			dir = story.EdgeBidirectional
		}
		style := story.EdgeStyleSolid
		if strings.EqualFold(strings.TrimSpace(in.Style), "arc") {
			style = story.EdgeStyleArc
		}
		edge := story.Edge{
			ID:        story.NewID("edge"),
			SourceID:  in.SourceID,
			TargetID:  in.TargetID,
			Direction: dir,
			Style:     style,
			Label:     strings.TrimSpace(in.Label),
		}
		st.Edges = append(st.Edges, edge)
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Connected %s and %s (%s, rev %d).", edge.SourceID, edge.TargetID, edge.Direction, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"edge": edge, "story": st})
	})

	// 11. update_story_edge
	type updateEdgeInput struct {
		StoryDir  string  `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		EdgeID    string  `json:"edge_id" jsonschema:"Edge ID to update."`
		Direction *string `json:"direction,omitempty" jsonschema:"directed or bidirectional."`
		Style     *string `json:"style,omitempty" jsonschema:"solid or arc (dashed callback arc)."`
		Label     *string `json:"label,omitempty" jsonschema:"Updated edge label."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_edge",
		Title:       "Update Story Edge",
		Description: "Change an edge's direction (directed or bidirectional), style (solid or dashed arc), or relationship label.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateEdgeInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		idx := -1
		for i := range st.Edges {
			if st.Edges[i].ID == in.EdgeID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return nil, nil, fmt.Errorf("edge %q not found", in.EdgeID)
		}
		e := &st.Edges[idx]
		if in.Direction != nil {
			if strings.EqualFold(strings.TrimSpace(*in.Direction), "bidirectional") {
				e.Direction = story.EdgeBidirectional
			} else {
				e.Direction = story.EdgeDirected
			}
		}
		if in.Style != nil {
			if strings.EqualFold(strings.TrimSpace(*in.Style), "arc") {
				e.Style = story.EdgeStyleArc
			} else {
				e.Style = story.EdgeStyleSolid
			}
		}
		if in.Label != nil {
			e.Label = strings.TrimSpace(*in.Label)
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Updated edge %s (rev %d).", e.ID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"edge": *e, "story": st})
	})

	// 12. delete_story_edge
	type deleteEdgeInput struct {
		StoryDir string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		EdgeID   string `json:"edge_id" jsonschema:"Edge ID to delete."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "delete_story_edge",
		Title:       "Delete Story Edge",
		Description: "Remove an edge between two nodes on the canvas.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in deleteEdgeInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		var kept []story.Edge
		found := false
		for _, e := range st.Edges {
			if e.ID == in.EdgeID {
				found = true
				continue
			}
			kept = append(kept, e)
		}
		if !found {
			return nil, nil, fmt.Errorf("edge %q not found", in.EdgeID)
		}
		st.Edges = kept
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Deleted edge %s (rev %d).", in.EdgeID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"deletedEdgeId": in.EdgeID, "story": st})
	})

	// 13. add_story_cluster
	type clusterInput struct {
		StoryDir    string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Title       string   `json:"title" jsonschema:"Cluster title (e.g. Characters, Worldbuilding, Act II)."`
		Description string   `json:"description,omitempty" jsonschema:"Optional cluster description."`
		Color       string   `json:"color,omitempty" jsonschema:"Optional pastel hex color."`
		TimelineID  string   `json:"timeline_id,omitempty" jsonschema:"Optional timeline ID (e.g. main) to anchor this cluster directly to."`
		TimelineT   *float64 `json:"timeline_t,omitempty" jsonschema:"Optional timeline position (0-100) when anchored to a timeline."`
		NodeIDs     []string `json:"node_ids,omitempty" jsonschema:"Optional node IDs to assign to this cluster."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "add_story_cluster",
		Title:       "Add Story Cluster",
		Description: "Create a named cluster group, optionally anchoring it to a timeline point and assigning nodes to it.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in clusterInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		palette := []string{"#C7D2FE", "#86EFAC", "#FDA4AF", "#FEF08A", "#FDBA74"}
		color := strings.TrimSpace(in.Color)
		if color == "" {
			color = palette[len(st.Clusters)%len(palette)]
		}
		clT := 50.0
		if in.TimelineT != nil {
			clT = clamp(*in.TimelineT, 0, 100)
		}
		cl := story.Cluster{
			ID:          story.NewID("cluster"),
			Title:       strings.TrimSpace(in.Title),
			Color:       color,
			Description: strings.TrimSpace(in.Description),
			TimelineID:  strings.TrimSpace(in.TimelineID),
			TimelineT:   clT,
		}
		if cl.Title == "" {
			cl.Title = "Cluster"
		}
		st.Clusters = append(st.Clusters, cl)
		if len(in.NodeIDs) > 0 {
			set := map[string]bool{}
			for _, id := range in.NodeIDs {
				set[id] = true
			}
			for i := range st.Nodes {
				if set[st.Nodes[i].ID] {
					st.Nodes[i].ClusterID = cl.ID
				}
			}
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Created cluster %q (%s, rev %d).", cl.Title, cl.ID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"cluster": cl, "story": st})
	})

	// 14. update_story_cluster
	type updateClusterInput struct {
		StoryDir      string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		ClusterID     string   `json:"cluster_id" jsonschema:"Cluster ID to update."`
		Title         *string  `json:"title,omitempty" jsonschema:"Updated cluster title."`
		Color         *string  `json:"color,omitempty" jsonschema:"Updated pastel accent hex color."`
		Description   *string  `json:"description,omitempty" jsonschema:"Updated cluster description."`
		TimelineID    *string  `json:"timeline_id,omitempty" jsonschema:"Timeline ID to anchor this cluster to (empty string '' to detach)."`
		TimelineT     *float64 `json:"timeline_t,omitempty" jsonschema:"Timeline position (0-100) for an anchored cluster."`
		AddNodeIDs    []string `json:"add_node_ids,omitempty" jsonschema:"Node IDs to add to this cluster."`
		RemoveNodeIDs []string `json:"remove_node_ids,omitempty" jsonschema:"Node IDs to remove from this cluster."`
		DX            *float64 `json:"dx,omitempty" jsonschema:"Move all nodes in this cluster horizontally by dx pixels."`
		DY            *float64 `json:"dy,omitempty" jsonschema:"Move all nodes in this cluster vertically by dy pixels."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_cluster",
		Title:       "Update Story Cluster",
		Description: "Rename or recolor a cluster, anchor/detach it on a timeline, add/remove member nodes, or translate all member nodes together by (dx, dy).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateClusterInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		idx := -1
		for i := range st.Clusters {
			if st.Clusters[i].ID == in.ClusterID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return nil, nil, fmt.Errorf("cluster %q not found", in.ClusterID)
		}
		cl := &st.Clusters[idx]
		if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
			cl.Title = strings.TrimSpace(*in.Title)
		}
		if in.Color != nil && strings.TrimSpace(*in.Color) != "" {
			cl.Color = strings.TrimSpace(*in.Color)
		}
		if in.Description != nil {
			cl.Description = strings.TrimSpace(*in.Description)
		}
		if in.TimelineID != nil {
			cl.TimelineID = strings.TrimSpace(*in.TimelineID)
			if cl.TimelineID == "" {
				cl.TimelineT = 0
			}
		}
		if in.TimelineT != nil {
			if !isFinite(*in.TimelineT) {
				return nil, nil, errors.New("timeline_t must be a finite number")
			}
			cl.TimelineT = clamp(*in.TimelineT, 0, 100)
		}
		addSet := map[string]bool{}
		for _, id := range in.AddNodeIDs {
			addSet[id] = true
		}
		remSet := map[string]bool{}
		for _, id := range in.RemoveNodeIDs {
			remSet[id] = true
		}
		for i := range st.Nodes {
			if addSet[st.Nodes[i].ID] {
				st.Nodes[i].ClusterID = cl.ID
			}
			if remSet[st.Nodes[i].ID] && st.Nodes[i].ClusterID == cl.ID {
				st.Nodes[i].ClusterID = ""
			}
		}
		if in.DX != nil || in.DY != nil {
			if err := story.TranslateCluster(st, cl.ID, in.DX, in.DY, in.TimelineT != nil); err != nil {
				return nil, nil, err
			}
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		if s.scratch != nil && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
			s.syncScratchResourceLocked(st)
		}
		msg := fmt.Sprintf("Updated cluster %q (%s, rev %d).", cl.Title, cl.ID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"cluster": *cl, "story": st})
	})

	// 15. delete_story_cluster
	type deleteClusterInput struct {
		StoryDir  string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		ClusterID string `json:"cluster_id" jsonschema:"Cluster ID to delete (nodes are preserved and ungrouped)."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "delete_story_cluster",
		Title:       "Delete Story Cluster",
		Description: "Ungroup member nodes and delete a cluster.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in deleteClusterInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		var kept []story.Cluster
		found := false
		for _, cl := range st.Clusters {
			if cl.ID == in.ClusterID {
				found = true
				continue
			}
			kept = append(kept, cl)
		}
		if !found {
			return nil, nil, fmt.Errorf("cluster %q not found", in.ClusterID)
		}
		st.Clusters = kept
		for i := range st.Nodes {
			if st.Nodes[i].ClusterID == in.ClusterID {
				st.Nodes[i].ClusterID = ""
			}
		}
		var keptEdges []story.Edge
		for _, e := range st.Edges {
			if e.SourceID == in.ClusterID || e.TargetID == in.ClusterID {
				continue
			}
			keptEdges = append(keptEdges, e)
		}
		st.Edges = keptEdges
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Deleted cluster %s (rev %d).", in.ClusterID, st.Revision)
		return mcpui.StructuredResult[any](msg, map[string]any{"deletedClusterId": in.ClusterID, "story": st})
	})

	// 15b. position_story_elements (atomic batch positioning & deterministic pixel alignment)
	type positionNodePatch struct {
		NodeID     string   `json:"node_id" jsonschema:"ID of the node to position."`
		X          *float64 `json:"x,omitempty" jsonschema:"Exact canvas center X coordinate in pixels."`
		Y          *float64 `json:"y,omitempty" jsonschema:"Exact canvas center Y coordinate in pixels."`
		TimelineID *string  `json:"timeline_id,omitempty" jsonschema:"Timeline ID to attach to (empty string '' to detach)."`
		TimelineT  *float64 `json:"timeline_t,omitempty" jsonschema:"Timeline anchor position (0-100). If omitted while x changes on an anchored node, computed from x so the tether stays straight."`
	}
	type positionTimelinePatch struct {
		TimelineID     string   `json:"timeline_id" jsonschema:"Timeline ID to position (main or branch-...)."`
		OffsetY        *float64 `json:"offset_y,omitempty" jsonschema:"Vertical offset in pixels from SPINE_Y (300) for non-main branches."`
		ForkT          *float64 `json:"fork_t,omitempty" jsonschema:"Fork point (0-100) for non-main branches."`
		MergeT         *float64 `json:"merge_t,omitempty" jsonschema:"Merge-back point (0-100) for non-main branches."`
		ClearMerge     bool     `json:"clear_merge,omitempty" jsonschema:"Set true to leave a branch open instead of merging back."`
		Length         *float64 `json:"length,omitempty" jsonschema:"Sacred Timeline spine length in pixels (600-6000) for main timeline."`
		RescaleAnchors bool     `json:"rescale_anchors,omitempty" jsonschema:"When changing main spine length, rescale node/cluster/branch timeline anchors like human endcap resizing."`
	}
	type positionClusterPatch struct {
		ClusterID  string   `json:"cluster_id" jsonschema:"Cluster ID to position."`
		TimelineID *string  `json:"timeline_id,omitempty" jsonschema:"Timeline ID to anchor this cluster to (empty string '' to detach)."`
		TimelineT  *float64 `json:"timeline_t,omitempty" jsonschema:"Timeline anchor position (0-100)."`
		DX         *float64 `json:"dx,omitempty" jsonschema:"Translate all member nodes horizontally by dx pixels (also updates anchored cluster and member timelineT)."`
		DY         *float64 `json:"dy,omitempty" jsonschema:"Translate all member nodes vertically by dy pixels."`
	}
	type positionElementsInput struct {
		StoryDir   string                  `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Nodes      []positionNodePatch     `json:"nodes,omitempty" jsonschema:"Exact coordinates and optional timeline anchor updates for multiple nodes."`
		Timelines  []positionTimelinePatch `json:"timelines,omitempty" jsonschema:"Exact position/span updates for timelines and branches."`
		Clusters   []positionClusterPatch  `json:"clusters,omitempty" jsonschema:"Anchor or relative (dx, dy) translation updates for clusters."`
		NodeIDs    []string                `json:"node_ids,omitempty" jsonschema:"Explicit list of node IDs to align and/or distribute deterministically."`
		Align      string                  `json:"align,omitempty" jsonschema:"Deterministic alignment on node_ids: left, center_x, right, top, center_y, or bottom."`
		Distribute string                  `json:"distribute,omitempty" jsonschema:"Deterministic spacing on node_ids: horizontal or vertical."`
		Gap        *float64                `json:"gap,omitempty" jsonschema:"Optional exact pixel gap between adjacent card borders for distribute (when omitted, distributes evenly between first and last card)."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "position_story_elements",
		Title:       "Position & Align Story Elements",
		Description: "Atomically set exact pixel coordinates for multiple nodes, timelines, and clusters in one revision update, and/or apply deterministic pixel alignment (left, center_x, right, top, center_y, bottom) and spacing distribution (horizontal, vertical, optional gap px) on explicit node_ids.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in positionElementsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, err := s.loadStoryForModeLocked(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		alignMode := strings.ToLower(strings.TrimSpace(in.Align))
		distMode := strings.ToLower(strings.TrimSpace(in.Distribute))
		if len(in.Nodes) == 0 && len(in.Timelines) == 0 && len(in.Clusters) == 0 && alignMode == "" && distMode == "" {
			if len(in.NodeIDs) > 0 {
				return nil, nil, errors.New("node_ids requires align and/or distribute")
			}
			return nil, nil, errors.New("provide at least one positioning update (nodes, timelines, clusters) or align/distribute with node_ids")
		}

		// Fail-closed pre-validation of all IDs and numeric values before mutating st.
		nodeIdx := make(map[string]int, len(st.Nodes))
		for i, n := range st.Nodes {
			nodeIdx[n.ID] = i
		}
		tlIdx := make(map[string]int, len(st.Timelines))
		for i, tl := range st.Timelines {
			tlIdx[tl.ID] = i
		}
		clIdx := make(map[string]int, len(st.Clusters))
		for i, cl := range st.Clusters {
			clIdx[cl.ID] = i
		}

		for _, p := range in.Timelines {
			if _, ok := tlIdx[p.TimelineID]; !ok {
				return nil, nil, fmt.Errorf("timeline %q not found", p.TimelineID)
			}
			if (p.OffsetY != nil && !isFinite(*p.OffsetY)) ||
				(p.ForkT != nil && !isFinite(*p.ForkT)) ||
				(p.MergeT != nil && !isFinite(*p.MergeT)) ||
				(p.Length != nil && !isFinite(*p.Length)) {
				return nil, nil, fmt.Errorf("timeline %q has non-finite numeric parameter", p.TimelineID)
			}
		}
		for _, p := range in.Nodes {
			if _, ok := nodeIdx[p.NodeID]; !ok {
				return nil, nil, fmt.Errorf("node %q not found", p.NodeID)
			}
			if (p.X != nil && !isFinite(*p.X)) ||
				(p.Y != nil && !isFinite(*p.Y)) ||
				(p.TimelineT != nil && !isFinite(*p.TimelineT)) {
				return nil, nil, fmt.Errorf("node %q has non-finite numeric parameter", p.NodeID)
			}
		}
		for _, p := range in.Clusters {
			if _, ok := clIdx[p.ClusterID]; !ok {
				return nil, nil, fmt.Errorf("cluster %q not found", p.ClusterID)
			}
			if (p.TimelineT != nil && !isFinite(*p.TimelineT)) ||
				(p.DX != nil && !isFinite(*p.DX)) ||
				(p.DY != nil && !isFinite(*p.DY)) {
				return nil, nil, fmt.Errorf("cluster %q has non-finite numeric parameter", p.ClusterID)
			}
		}
		if alignMode != "" {
			switch alignMode {
			case story.AlignLeft, story.AlignCenterX, story.AlignRight, story.AlignTop, story.AlignCenterY, story.AlignBottom:
			default:
				return nil, nil, fmt.Errorf("invalid align mode %q: must be left, center_x, right, top, center_y, or bottom", in.Align)
			}
		}
		if distMode != "" {
			switch distMode {
			case story.DistributeHorizontal, story.DistributeVertical:
			default:
				return nil, nil, fmt.Errorf("invalid distribute mode %q: must be horizontal or vertical", in.Distribute)
			}
			if in.Gap != nil && !isFinite(*in.Gap) {
				return nil, nil, errors.New("gap must be a finite number")
			}
		}
		if alignMode != "" || distMode != "" {
			seen := map[string]bool{}
			for _, id := range in.NodeIDs {
				clean := strings.TrimSpace(id)
				if _, ok := nodeIdx[clean]; !ok {
					return nil, nil, fmt.Errorf("node %q in node_ids not found", id)
				}
				seen[clean] = true
			}
			if len(seen) < 2 {
				return nil, nil, errors.New("align and distribute require at least 2 distinct node_ids")
			}
		}

		// 1. Timelines (apply first so spine length updates apply to subsequent timelineT calculations)
		for _, p := range in.Timelines {
			tl := &st.Timelines[tlIdx[p.TimelineID]]
			if p.Length != nil && tl.ID == "main" {
				story.ResizeMainSpine(st, *p.Length, p.RescaleAnchors)
			}
			if tl.ID != "main" {
				if p.ForkT != nil {
					tl.ForkT = clamp(*p.ForkT, 5, 90)
				}
				if p.ClearMerge {
					tl.MergeT = nil
				} else if p.MergeT != nil {
					v := clamp(*p.MergeT, 0, 98)
					tl.MergeT = &v
				}
				if p.OffsetY != nil {
					tl.OffsetY = *p.OffsetY
				}
			}
		}

		// 2. Nodes (verbatim pixel coordinates, straight tether sync when timeline_t omitted)
		for _, p := range in.Nodes {
			n := &st.Nodes[nodeIdx[p.NodeID]]
			prevTimelineID := n.TimelineID
			if p.TimelineID != nil {
				n.TimelineID = strings.TrimSpace(*p.TimelineID)
			}
			if p.X != nil {
				n.X = *p.X
			}
			if p.Y != nil {
				n.Y = *p.Y
			}
			if p.TimelineT != nil {
				n.TimelineT = clamp(*p.TimelineT, 0, 100)
			} else if n.TimelineID == "" {
				n.TimelineT = 0
			} else if p.X != nil || (p.TimelineID != nil && prevTimelineID == "") {
				n.TimelineT = story.TimelineTFromX(n.X, st)
			}
		}

		// 3. Clusters (anchor updates and relative (dx, dy) member translations)
		for _, p := range in.Clusters {
			cl := &st.Clusters[clIdx[p.ClusterID]]
			if p.TimelineID != nil {
				cl.TimelineID = strings.TrimSpace(*p.TimelineID)
				if cl.TimelineID == "" {
					cl.TimelineT = 0
				}
			}
			if p.TimelineT != nil {
				cl.TimelineT = clamp(*p.TimelineT, 0, 100)
			}
			if p.DX != nil || p.DY != nil {
				if err := story.TranslateCluster(st, cl.ID, p.DX, p.DY, p.TimelineT != nil); err != nil {
					return nil, nil, err
				}
			}
		}

		// 4. Deterministic alignment on explicit node_ids
		alignedCount := 0
		if alignMode != "" {
			alignedCount, err = story.AlignNodes(st, in.NodeIDs, alignMode)
			if err != nil {
				return nil, nil, err
			}
		}

		// 5. Deterministic distribution on explicit node_ids
		distributedCount := 0
		if distMode != "" {
			distributedCount, err = story.DistributeNodes(st, in.NodeIDs, distMode, in.Gap)
			if err != nil {
				return nil, nil, err
			}
		}

		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		if s.scratch != nil && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
			s.syncScratchResourceLocked(st)
		}
		geom := story.ComputeCanvasGeometry(st)
		msg := fmt.Sprintf("Positioned story elements atomically (rev %d: %d node patch(es), %d timeline patch(es), %d cluster patch(es), %d aligned, %d distributed, %d overlap(s)).",
			st.Revision, len(in.Nodes), len(in.Timelines), len(in.Clusters), alignedCount, distributedCount, len(geom.Overlaps))
		return mcpui.StructuredResult[any](msg, map[string]any{
			"story":          st,
			"canvasGeometry": geom,
		})
	})

	// 16. list_stories
	type listStoriesInput struct {
		Workspace string `json:"workspace,omitempty" jsonschema:"Optional workspace directory path (confined to the active bound workspace, or under $HOME when unbound). Omit to use the active workspace or unbound story."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "list_stories",
		Title:       "List Stories",
		Description: "List portable *.ghostwriter story bundles in the active workspace (or return the active unbound story summary).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listStoriesInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		stories, ws, err := s.listStoriesLocked(in.Workspace)
		if err != nil {
			return nil, nil, err
		}
		if stories == nil {
			stories = []story.StorySummary{}
		}
		msg := fmt.Sprintf("Found %d Ghostwriter story bundle(s) in %s.", len(stories), ws.Label)
		return mcpui.StructuredResult[any](msg, map[string]any{
			"stories":       stories,
			"workspaceDir":  ws.RootDir,
			"workspaceInfo": ws,
		})
	})

	// 17. create_story
	type createStoryInput struct {
		Workspace   string `json:"workspace,omitempty" jsonschema:"Optional workspace or target parent directory (confined to the bound workspace, or under $HOME when unbound). Omit in unbound mode to create inside the scratch session."`
		Title       string `json:"title" jsonschema:"Display title for the new story bundle."`
		Description string `json:"description,omitempty" jsonschema:"Optional short description for the story."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "create_story",
		Title:       "Create Story",
		Description: "Create a new portable *.ghostwriter story bundle inside the bound workspace (or under $HOME / scratch when unbound).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in createStoryInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, ws, err := s.createStoryLocked(in.Workspace, in.Title, in.Description)
		if err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Created story %q at %s.", st.Title, st.FolderPath)
		return mcpui.StructuredResult[any](msg, map[string]any{
			"story_dir":     st.FolderPath,
			"story":         st,
			"workspaceDir":  ws.RootDir,
			"workspaceInfo": ws,
		})
	})

	// 18. save_story_copy
	type saveStoryCopyInput struct {
		StoryDir  string `json:"story_dir" jsonschema:"Absolute path to the source *.ghostwriter story folder."`
		TargetDir string `json:"target_dir" jsonschema:"Destination parent directory (confined to the bound workspace, or under $HOME when unbound)."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "save_story_copy",
		Title:       "Save Story Copy",
		Description: "Copy or export a portable *.ghostwriter story bundle (with assets) into an allowed destination folder.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in saveStoryCopyInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		if strings.TrimSpace(in.TargetDir) == "" {
			return nil, nil, errors.New("target_dir is required")
		}
		st, err := s.loadStoryForModeLocked(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		copied, err := s.store.SaveStoryAs(st, in.TargetDir, s.activeWorkspace.RootDir)
		if err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Saved copy of %q to %s.", copied.Title, copied.FolderPath)
		return mcpui.StructuredResult[any](msg, map[string]any{
			"story_dir":  copied.FolderPath,
			"saved_path": copied.FolderPath,
			"story":      copied,
		})
	})

	// 19. list_skills
	type listSkillsInput struct {
		Workspace string `json:"workspace,omitempty" jsonschema:"Optional workspace directory path to include workspace-local skills."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "list_skills",
		Title:       "List Skills",
		Description: "Discover installed user, plugin, and workspace Agent Skills that can be bound to a story via update_story_meta.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listSkillsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		wsRoot := strings.TrimSpace(in.Workspace)
		if wsRoot != "" {
			resolved, err := story.ResolveModeStoryRead(s.activeWorkspace.RootDir, wsRoot)
			if err != nil {
				s.storyMu.Unlock()
				return nil, nil, err
			}
			wsRoot = resolved
		} else {
			wsRoot = s.activeWorkspace.RootDir
		}
		s.storyMu.Unlock()
		skills := s.store.DiscoverSkills(wsRoot)
		if skills == nil {
			skills = []story.SkillInfo{}
		}
		msg := fmt.Sprintf("Found %d installed skill(s).", len(skills))
		return mcpui.StructuredResult[any](msg, map[string]any{
			"skills": skills,
		})
	})

	// 20. prepare_materialise
	type prepareMaterialiseInput struct {
		StoryDir      string               `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		TargetFormat  string               `json:"target_format,omitempty" jsonschema:"Target output format (e.g. blog_post, social_campaign, short_story, poem, chapter, book, screenplay, play, outline, or custom). Defaults to the saved defaultFormat setting when omitted."`
		CustomFormat  string               `json:"custom_format,omitempty" jsonschema:"Custom format description when target_format is custom."`
		Instructions  string               `json:"instructions,omitempty" jsonschema:"Optional style, tone, or pacing instructions."`
		OutputPath    string               `json:"output_path,omitempty" jsonschema:"Optional suggested output file path or output folder."`
		SkillBindings *story.SkillBindings `json:"skill_bindings,omitempty" jsonschema:"Optional updated scoped skill bindings to persist before writing materialise.json."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "prepare_materialise",
		Title:       "Prepare Materialise Manifest",
		Description: "Save the story graph and write materialise.json with resolved skill paths, local assets, and pending task cards for Ghostwriter's 3-phase Materialise workflow.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in prepareMaterialiseInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, err := s.loadStoryForModeLocked(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		if in.SkillBindings != nil {
			st.SkillBindings = *in.SkillBindings
		}
		targetFormat := strings.TrimSpace(in.TargetFormat)
		if targetFormat == "" {
			prefs, _ := s.effectivePreferences(s.activeWorkspace.RootDir)
			targetFormat = prefs.DefaultFormat
			if targetFormat == "" {
				targetFormat = "short_story"
			}
		}
		manifest, manifestPath, manifestURI, err := s.writeMaterialiseLocked(st, targetFormat, in.CustomFormat, in.Instructions, in.OutputPath)
		if err != nil {
			return nil, nil, err
		}
		msg := fmt.Sprintf("Prepared materialise.json (%s) for %q (%s) at %s with %d asset(s), %d resolved skill(s), and %d pending task(s).",
			manifest.VersionID, st.Title, targetFormat, manifestPath, len(manifest.Assets), len(manifest.ResolvedSkills), len(manifest.PendingTasks))
		return mcpui.StructuredResult[any](msg, map[string]any{
			"story":                 st,
			"version_id":            manifest.VersionID,
			"manifest_path":         manifestPath,
			"manifest_resource_uri": manifestURI,
			"manifest":              manifest,
		})
	})

	// 21. story_versions (shared model+app tool, zero legacy app_* wrappers)
	type storyVersionsInput struct {
		Action      string  `json:"action" jsonschema:"Action to perform: list, get, save_output, review, restore, or delete."`
		StoryDir    string  `json:"story_dir,omitempty" jsonschema:"Absolute path to the *.ghostwriter story folder (defaults to the active story)."`
		VersionID   string  `json:"version_id,omitempty" jsonschema:"Version ID (e.g. v001) required for get, save_output, review, restore, and delete."`
		StoryIR     *string `json:"story_ir,omitempty" jsonschema:"For save_output: Phase 1 Story IR Markdown to persist in versions/<version_id>/story_ir.md."`
		Draft       *string `json:"draft,omitempty" jsonschema:"For save_output: Phase 2 materialised draft Markdown to persist in versions/<version_id>/draft.md."`
		OutputPath  *string `json:"output_path,omitempty" jsonschema:"For save_output: optional rendered draft file path or output folder on disk."`
		Verdict     string  `json:"verdict,omitempty" jsonschema:"For review: unreviewed, accepted, partial, or rejected."`
		ReviewNotes *string `json:"review_notes,omitempty" jsonschema:"For review: justification notes explaining why a version was kept, partially used, or discarded."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "story_versions",
		Title:       "Story Versions",
		Description: "Browse, inspect, annotate, restore, or delete immutable versioned Sacred Timeline snapshots, Story IR, and materialised drafts under <story_dir>/versions/vNNN/.",
		Meta: mcp.Meta{
			"ui": map[string]any{
				"visibility": []string{"model", "app"},
			},
		},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in storyVersionsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, err := s.loadStoryForModeLocked(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		action := strings.ToLower(strings.TrimSpace(in.Action))
		switch action {
		case "list":
			versions, err := s.store.ListVersions(st.FolderPath)
			if err != nil {
				return nil, nil, err
			}
			msg := fmt.Sprintf("Found %d saved version(s) for %q.", len(versions), st.Title)
			return mcpui.StructuredResult[any](msg, map[string]any{
				"story_dir": st.FolderPath,
				"versions":  versions,
				"count":     len(versions),
			})
		case "get":
			detail, err := s.store.GetVersion(st.FolderPath, in.VersionID)
			if err != nil {
				return nil, nil, err
			}
			msg := fmt.Sprintf("Loaded version %s (%s, verdict=%s) of %q.", detail.Meta.ID, detail.Meta.Kind, detail.Meta.Verdict, st.Title)
			return mcpui.StructuredResult[any](msg, map[string]any{
				"story_dir":    st.FolderPath,
				"meta":         detail.Meta,
				"story":        detail.Story,
				"story_ir":     detail.StoryIR,
				"draft":        detail.Draft,
				"has_manifest": detail.HasManifest,
			})
		case "save_output":
			meta, err := s.store.SaveVersionOutput(st.FolderPath, in.VersionID, in.StoryIR, in.Draft, in.OutputPath)
			if err != nil {
				return nil, nil, err
			}
			msg := fmt.Sprintf("Saved output to version %s (hasStoryIR=%v, hasDraft=%v).", meta.ID, meta.HasStoryIR, meta.HasDraft)
			return mcpui.StructuredResult[any](msg, map[string]any{
				"story_dir": st.FolderPath,
				"meta":      meta,
			})
		case "review":
			meta, err := s.store.ReviewVersion(st.FolderPath, in.VersionID, in.Verdict, in.ReviewNotes)
			if err != nil {
				return nil, nil, err
			}
			msg := fmt.Sprintf("Updated version %s verdict to %q.", meta.ID, meta.Verdict)
			return mcpui.StructuredResult[any](msg, map[string]any{
				"story_dir": st.FolderPath,
				"meta":      meta,
			})
		case "restore":
			restored, safety, err := s.store.RestoreVersion(st.FolderPath, in.VersionID)
			if err != nil {
				return nil, nil, err
			}
			s.activeStoryDir = restored.FolderPath
			if s.scratch != nil && story.IsWithinDir(restored.FolderPath, s.scratch.BaseDir()) {
				s.scratchStoryDir = restored.FolderPath
				s.syncScratchResourceLocked(restored)
			}
			msg := fmt.Sprintf("Restored timeline snapshot %s onto live story (saved safety snapshot %s, rev %d).", in.VersionID, safety.ID, restored.Revision)
			return mcpui.StructuredResult[any](msg, map[string]any{
				"story_dir":      restored.FolderPath,
				"story":          restored,
				"safety_version": safety,
				"restored_from":  in.VersionID,
			})
		case "delete":
			if err := s.store.DeleteVersion(st.FolderPath, in.VersionID); err != nil {
				return nil, nil, err
			}
			msg := fmt.Sprintf("Deleted version %s from %q.", in.VersionID, st.Title)
			return mcpui.StructuredResult[any](msg, map[string]any{
				"story_dir":          st.FolderPath,
				"deleted_version_id": in.VersionID,
			})
		default:
			return nil, nil, fmt.Errorf("unsupported story_versions action %q: must be list, get, save_output, review, restore, or delete", in.Action)
		}
	})

	// 21. get_settings
	type modelGetSettingsInput struct {
		Workspace string `json:"workspace,omitempty" jsonschema:"Optional workspace directory path to inspect workspace-tier overrides."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "get_settings",
		Title:       "Get Settings",
		Description: "Read non-secret two-tier Ghostwriter settings (General defaults plus optional This Workspace overrides) and effective preferences.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in modelGetSettingsInput) (*mcp.CallToolResult, any, error) {
		wsRoot, err := s.resolveSettingsWorkspace(in.Workspace)
		if err != nil {
			return nil, nil, err
		}
		prefs, snap := s.effectivePreferences(wsRoot)
		msg := fmt.Sprintf("Loaded Ghostwriter settings (theme=%s, defaultFormat=%s, toolbarLayout=%s).",
			prefs.Theme, prefs.DefaultFormat, prefs.ToolbarLayout)
		return mcpui.StructuredResult[any](msg, map[string]any{
			"settings":    snap,
			"preferences": prefs,
		})
	})

	// 22. update_settings
	type modelUpdateSettingsInput struct {
		Scope     string         `json:"scope,omitempty" jsonschema:"Settings tier: global (default) or workspace."`
		Workspace string         `json:"workspace,omitempty" jsonschema:"Optional workspace directory path when updating or resetting workspace overrides."`
		Patch     map[string]any `json:"patch,omitempty" jsonschema:"Non-secret preference patch (allowed keys: theme, defaultFormat, microphoneId, snapToTimeline, showGrid, toolbarLayout)."`
		ResetKey  string         `json:"reset_key,omitempty" jsonschema:"Optional workspace override key to reset back to General."`
		ResetAll  bool           `json:"reset_all,omitempty" jsonschema:"Set true to reset all workspace overrides back to General."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_settings",
		Title:       "Update Settings",
		Description: "Update or reset non-secret Ghostwriter preferences across General (${PLUGIN_DATA}/settings.json) or This Workspace (<workspace>/.ghostwriter/settings.json).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in modelUpdateSettingsInput) (*mcp.CallToolResult, any, error) {
		wsRoot, err := s.resolveSettingsWorkspace(in.Workspace)
		if err != nil {
			return nil, nil, err
		}
		if in.ResetAll || strings.TrimSpace(in.ResetKey) != "" {
			var snap *settings.Snapshot
			if strings.TrimSpace(in.ResetKey) != "" {
				snap, err = s.settings.ResetWorkspaceKey(wsRoot, strings.TrimSpace(in.ResetKey))
			} else {
				snap, err = s.settings.ResetWorkspace(wsRoot)
			}
			if err != nil {
				return nil, nil, err
			}
			prefs, _ := s.effectivePreferences(wsRoot)
			return mcpui.StructuredResult[any]("Reset Ghostwriter workspace settings.", map[string]any{
				"settings":    snap,
				"preferences": prefs,
			})
		}
		cleanPatch, err := validateSettingsPatch(in.Patch)
		if err != nil {
			return nil, nil, err
		}
		scope := settings.ScopeGlobal
		if strings.EqualFold(strings.TrimSpace(in.Scope), string(settings.ScopeWorkspace)) {
			scope = settings.ScopeWorkspace
		}
		snap, err := s.settings.Save(scope, wsRoot, cleanPatch)
		if err != nil {
			return nil, nil, err
		}
		prefs, _ := s.effectivePreferences(wsRoot)
		msg := fmt.Sprintf("Saved Ghostwriter %s settings (theme=%s, defaultFormat=%s).", scope, prefs.Theme, prefs.DefaultFormat)
		return mcpui.StructuredResult[any](msg, map[string]any{
			"settings":    snap,
			"preferences": prefs,
		})
	})
}

func (s *Server) resolveSettingsWorkspace(explicitWorkspace string) (string, error) {
	s.storyMu.Lock()
	activeRoot := s.activeWorkspace.RootDir
	s.storyMu.Unlock()
	wsInput := strings.TrimSpace(explicitWorkspace)
	if wsInput == "" {
		return activeRoot, nil
	}
	if s.scratch != nil {
		if err := mcpui.ValidateWorkspacePath(story.CanonicalPath(wsInput), s.scratch.BaseDir()); err != nil {
			return "", err
		}
	}
	if activeRoot != "" {
		return story.ResolveModeStoryRead(activeRoot, wsInput)
	}
	return story.ValidateLocalPath(wsInput, story.DefaultAllowedRoots())
}

func validateSettingsPatch(patch map[string]any) (map[string]any, error) {
	if len(patch) == 0 {
		return nil, errors.New("patch is required (or set reset_key / reset_all)")
	}
	allowed := map[string]bool{
		"theme":          true,
		"defaultFormat":  true,
		"microphoneId":   true,
		"snapToTimeline": true,
		"showGrid":       true,
		"toolbarLayout":  true,
	}
	clean := make(map[string]any, len(patch))
	for k, v := range patch {
		if !allowed[k] {
			return nil, fmt.Errorf("unsupported setting key %q (allowed: theme, defaultFormat, microphoneId, snapToTimeline, showGrid, toolbarLayout)", k)
		}
		if k == "theme" {
			sVal, ok := v.(string)
			sVal = strings.ToLower(strings.TrimSpace(sVal))
			if !ok || (sVal != "system" && sVal != "light" && sVal != "dark") {
				return nil, fmt.Errorf("invalid theme %v: must be \"system\", \"light\", or \"dark\"", v)
			}
			clean[k] = sVal
			continue
		}
		if k == "toolbarLayout" {
			sVal, ok := v.(string)
			sVal = strings.ToLower(strings.TrimSpace(sVal))
			if !ok || (sVal != "scroll" && sVal != "wrap") {
				return nil, fmt.Errorf("invalid toolbarLayout %v: must be \"scroll\" or \"wrap\"", v)
			}
			clean[k] = sVal
			continue
		}
		clean[k] = v
	}
	return clean, nil
}

func (s *Server) listStoriesLocked(explicitWorkspace string) ([]story.StorySummary, story.WorkspaceInfo, error) {
	wsInput := strings.TrimSpace(explicitWorkspace)
	if wsInput != "" {
		if s.scratch != nil {
			if err := mcpui.ValidateWorkspacePath(story.CanonicalPath(wsInput), s.scratch.BaseDir()); err != nil {
				return nil, story.WorkspaceInfo{}, err
			}
		}
		var resolved string
		var err error
		if s.activeWorkspace.RootDir != "" {
			resolved, err = story.ResolveModeStoryRead(s.activeWorkspace.RootDir, wsInput)
		} else {
			resolved, err = story.ValidateLocalPath(wsInput, story.DefaultAllowedRoots())
		}
		if err != nil {
			return nil, story.WorkspaceInfo{}, err
		}
		ws := story.ResolveWorkspace(resolved)
		stories, err := s.store.ListStories(ws.RootDir)
		if err != nil {
			return nil, ws, err
		}
		return stories, ws, nil
	}
	if s.activeWorkspace.RootDir != "" {
		ws := story.ResolveWorkspace(s.activeWorkspace.RootDir)
		stories, err := s.store.ListStories(ws.RootDir)
		if err != nil {
			return nil, ws, err
		}
		return stories, ws, nil
	}
	var stories []story.StorySummary
	ws := story.WorkspaceInfo{Label: "Unbound scratchpad"}
	if s.activeStoryDir != "" {
		if st, lerr := s.store.LoadStory(s.activeStoryDir); lerr == nil {
			scope := "scratch"
			if s.scratch == nil || !story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
				scope = "recent"
			}
			stories = []story.StorySummary{{
				ID:         st.ID,
				Title:      st.Title,
				Slug:       st.Slug,
				FolderPath: st.FolderPath,
				NodeCount:  len(st.Nodes),
				UpdatedAt:  st.UpdatedAt,
				Scope:      scope,
			}}
		}
	}
	return stories, ws, nil
}

func (s *Server) createStoryLocked(explicitBaseDir, title, description string) (*story.Story, story.WorkspaceInfo, error) {
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		cleanTitle = "Untitled Story"
	}
	if s.activeWorkspace.RootDir != "" {
		baseDir := s.activeWorkspace.RootDir
		if strings.TrimSpace(explicitBaseDir) != "" {
			resolved, err := story.ResolveModeStoryWrite(s.activeWorkspace.RootDir, explicitBaseDir)
			if err != nil {
				return nil, story.WorkspaceInfo{}, err
			}
			baseDir = resolved
		}
		st, err := s.store.CreateStory(baseDir, cleanTitle, description)
		if err != nil {
			return nil, story.WorkspaceInfo{}, err
		}
		s.activeStoryDir = st.FolderPath
		s.rememberActive(st.FolderPath, s.activeWorkspace)
		return st, s.activeWorkspace, nil
	}
	// Unbound mode: if an explicit baseDir under $HOME is provided, create there;
	// otherwise create inside an isolated scratch session.
	unboundWS := story.WorkspaceInfo{Label: "Unbound scratchpad"}
	if strings.TrimSpace(explicitBaseDir) != "" {
		if s.scratch != nil {
			if err := mcpui.ValidateWorkspacePath(story.CanonicalPath(explicitBaseDir), s.scratch.BaseDir()); err != nil {
				return nil, unboundWS, err
			}
		}
		baseDir, err := story.ResolveModeStoryWrite("", explicitBaseDir)
		if err != nil {
			return nil, unboundWS, err
		}
		st, err := s.store.CreateStory(baseDir, cleanTitle, description)
		if err != nil {
			return nil, unboundWS, err
		}
		s.activeStoryDir = st.FolderPath
		return st, unboundWS, nil
	}
	sess, err := s.scratch.NewSession()
	if err != nil {
		return nil, unboundWS, err
	}
	st, err := s.store.CreateStory(sess.Dir, cleanTitle, description)
	if err != nil {
		return nil, unboundWS, err
	}
	s.scratchSession = sess.ID
	s.scratchStoryDir = st.FolderPath
	s.activeStoryDir = st.FolderPath
	s.syncScratchResourceLocked(st)
	return st, unboundWS, nil
}

func (s *Server) loadStoryForModeLocked(storyDir string) (*story.Story, error) {
	targetDir := strings.TrimSpace(storyDir)
	if targetDir == "" {
		targetDir = strings.TrimSpace(s.activeStoryDir)
	}
	if targetDir == "" {
		return nil, errors.New("story_dir is required")
	}
	var resolved string
	var err error
	if s.activeWorkspace.RootDir == "" && s.scratch != nil && story.IsWithinDir(targetDir, s.scratch.BaseDir()) {
		resolved, err = story.ValidateLocalPath(targetDir, story.DefaultAllowedRoots(s.store.DataDir))
	} else {
		resolved, err = story.ResolveModeStoryRead(s.activeWorkspace.RootDir, targetDir)
	}
	if err != nil {
		return nil, err
	}
	return s.store.LoadStory(resolved)
}

func (s *Server) writeMaterialiseLocked(st *story.Story, targetFormat, customFormat, instructions, outputPath string) (*story.MaterialiseManifest, string, string, error) {
	if err := s.store.SaveStory(st); err != nil {
		return nil, "", "", err
	}
	wsDir := s.activeWorkspace.RootDir
	if wsDir == "" {
		wsDir = filepath.Dir(story.CanonicalPath(st.FolderPath))
	}
	manifest, manifestPath, err := s.store.WriteMaterialiseManifest(st, story.MaterialiseRequest{
		TargetFormat:  targetFormat,
		CustomFormat:  customFormat,
		Instructions:  instructions,
		OutputPath:    outputPath,
		SkillBindings: st.SkillBindings,
		WorkspaceDir:  wsDir,
	})
	if err != nil {
		return nil, "", "", err
	}
	manifestURI := ""
	if s.scratch != nil && s.scratchSession != "" && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
		s.syncScratchResourceLocked(st)
		if raw, rerr := os.ReadFile(manifestPath); rerr == nil {
			if meta, werr := s.scratch.WriteFile(s.scratchSession, story.ManifestFileName, raw, "application/json"); werr == nil {
				manifestURI = meta.URI
			}
		}
	}
	return manifest, manifestPath, manifestURI, nil
}

func (s *Server) registerAppTools() {
	// app_bootstrap (restores active bound workspace/story on side-pane close/reopen,
	// or opens directly into the ephemeral unbound scratch canvas)
	type bootstrapInput struct{}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_bootstrap",
		Description: "Restore the active session's bound workspace/story or initialize an unbound scratch canvas.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, _ bootstrapInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		if s.activeWorkspace.RootDir != "" {
			ws := story.ResolveWorkspace(s.activeWorkspace.RootDir)
			var st *story.Story
			var err error
			if s.activeStoryDir != "" && story.IsWithinDir(s.activeStoryDir, ws.RootDir) {
				st, err = s.store.LoadStory(s.activeStoryDir)
			}
			if st == nil || err != nil {
				st, ws, err = s.resolveOrCreateActiveStory("", ws.RootDir)
			}
			if err == nil && st != nil {
				s.activeWorkspace = ws
				s.activeStoryDir = st.FolderPath
				return mcpui.StructuredResult[any]("Restored bound workspace.", s.buildBootstrapPayload(st, ws))
			}
		}
		if s.activeStoryDir != "" {
			if st, err := s.store.LoadStory(s.activeStoryDir); err == nil {
				s.syncScratchResourceLocked(st)
				return mcpui.StructuredResult[any]("Restored active story.", s.buildBootstrapPayload(st, story.WorkspaceInfo{Label: "Unbound scratchpad"}))
			}
		}
		st, _, _, err := s.ensureScratchStoryLocked()
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Initialized unbound scratch canvas.", s.buildBootstrapPayload(st, story.WorkspaceInfo{Label: "Unbound scratchpad"}))
	})

	// app_select_folder (direct Folder Switcher under $HOME; no chat bind handshake)
	type selectFolderInput struct {
		Path string `json:"path,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_select_folder",
		Description: "Open or switch to a project folder under $HOME directly from the Zone 1 Folder Switcher.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in selectFolderInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		resolved, err := story.ResolveHomeDir(in.Path)
		if err != nil {
			return nil, nil, err
		}
		if s.scratch != nil {
			if err := mcpui.ValidateWorkspacePath(resolved, s.scratch.BaseDir()); err != nil {
				return nil, nil, err
			}
		}
		st, ws, err := s.resolveOrCreateActiveStory("", resolved)
		if err != nil {
			return nil, nil, err
		}
		s.activeWorkspace = ws
		s.activeStoryDir = st.FolderPath
		return mcpui.StructuredResult[any](
			fmt.Sprintf("Switched folder to %s.", ws.Label),
			s.buildBootstrapPayload(st, ws),
		)
	})

	// app_save_story (merge-safe against concurrent agent edits; supports authoritative replace for undo/redo)
	type saveInput struct {
		Story              story.Story `json:"story"`
		BaseRevision       int         `json:"baseRevision,omitempty"`
		Replace            bool        `json:"replace,omitempty"`
		DeletedNodeIDs     []string    `json:"deletedNodeIds,omitempty"`
		DeletedEdgeIDs     []string    `json:"deletedEdgeIds,omitempty"`
		DeletedTimelineIDs []string    `json:"deletedTimelineIds,omitempty"`
		DeletedClusterIDs  []string    `json:"deletedClusterIds,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_save_story",
		Description: "Persist the updated story graph to story.json, merging any concurrent agent additions.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in saveInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()

		st := in.Story
		merged := false
		if st.FolderPath != "" {
			if disk, err := s.store.LoadStory(st.FolderPath); err == nil {
				if in.Replace {
					if disk.Revision > st.Revision {
						st.Revision = disk.Revision
					}
				} else if disk.Revision > in.BaseRevision || (in.BaseRevision == 0 && disk.UpdatedAt > st.UpdatedAt) {
					story.MergeRemoteAdditions(&st, disk, in.DeletedNodeIDs, in.DeletedEdgeIDs, in.DeletedTimelineIDs, in.DeletedClusterIDs)
					merged = true
				}
			}
		}
		if err := s.store.SaveStory(&st); err != nil {
			return nil, nil, err
		}
		s.activeStoryDir = st.FolderPath
		if s.scratch != nil && story.IsWithinDir(st.FolderPath, s.scratch.BaseDir()) {
			s.scratchStoryDir = st.FolderPath
			s.syncScratchResourceLocked(&st)
		} else if s.activeWorkspace.RootDir != "" && story.IsWithinDir(st.FolderPath, s.activeWorkspace.RootDir) {
			s.rememberActive(st.FolderPath, s.activeWorkspace)
		} else {
			ws := s.resolveWorkspaceForCall("", st.FolderPath)
			s.rememberActive(st.FolderPath, ws)
		}
		return mcpui.StructuredResult[any]("Saved story.", map[string]any{"story": st, "merged": merged})
	})

	// app_sync_story (lightweight live refresh check for external/agent canvas AND settings mutations)
	type syncInput struct {
		StoryDir       string `json:"storyDir"`
		Revision       int    `json:"revision"`
		UpdatedAt      string `json:"updatedAt,omitempty"`
		SettingsDigest string `json:"settingsDigest,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_sync_story",
		Description: "Return the latest story and settings from disk only if their revision or digest is newer than the UI state.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in syncInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		out := map[string]any{
			"changed":         false,
			"settingsChanged": false,
		}
		prefs, snap := s.effectivePreferences(s.activeWorkspace.RootDir)
		digest := settingsDigest(prefs, snap)
		out["settingsDigest"] = digest
		if in.SettingsDigest != "" && digest != in.SettingsDigest {
			out["settingsChanged"] = true
			out["preferences"] = prefs
			out["settings"] = snap
		}
		if strings.TrimSpace(in.StoryDir) != "" {
			canonDir, err := story.ValidateLocalPath(in.StoryDir, story.DefaultAllowedRoots())
			if err != nil {
				return nil, nil, err
			}
			disk, err := s.store.LoadStory(canonDir)
			if err != nil {
				return nil, nil, err
			}
			if disk.Revision > in.Revision || (disk.Revision == in.Revision && in.UpdatedAt != "" && disk.UpdatedAt > in.UpdatedAt) {
				out["changed"] = true
				out["story"] = disk
			}
		}
		if out["changed"] == true || out["settingsChanged"] == true {
			return mcpui.StructuredResult[any]("Synced updates.", out)
		}
		return mcpui.StructuredResult[any]("Up to date.", out)
	})

	// app_list_stories
	type listInput struct {
		Workspace string `json:"workspace,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_list_stories",
		Description: "List Ghostwriter stories in the workspace (or current unbound story with live node counts).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		stories, ws, err := s.listStoriesLocked(in.Workspace)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Listed stories.", map[string]any{
			"stories":       stories,
			"workspaceDir":  ws.RootDir,
			"workspaceInfo": ws,
		})
	})

	// app_create_story
	type createInput struct {
		BaseDir     string `json:"baseDir,omitempty"`
		Title       string `json:"title"`
		Description string `json:"description,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_create_story",
		Description: "Create a new portable *.ghostwriter story bundle.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in createInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, ws, err := s.createStoryLocked(in.BaseDir, in.Title, in.Description)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Created story.", s.buildBootstrapPayload(st, ws))
	})

	// app_save_story_as (explicit Save Copy As under $HOME when unbound, or inside workspace when bound)
	type saveAsInput struct {
		Story     story.Story `json:"story"`
		TargetDir string      `json:"targetDir"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_save_story_as",
		Description: "Save a portable *.ghostwriter bundle into a chosen directory under $HOME (unbound) or inside the bound workspace.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in saveAsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st := in.Story
		copied, err := s.store.SaveStoryAs(&st, in.TargetDir, s.activeWorkspace.RootDir)
		if err != nil {
			return nil, nil, err
		}
		s.activeStoryDir = copied.FolderPath
		ws := s.activeWorkspace
		if ws.RootDir == "" {
			ws = story.WorkspaceInfo{Label: "Unbound scratchpad"}
		} else {
			s.rememberActive(copied.FolderPath, ws)
		}
		payload := s.buildBootstrapPayload(copied, ws)
		payload["savedPath"] = copied.FolderPath
		return mcpui.StructuredResult[any](fmt.Sprintf("Saved story to %s.", copied.FolderPath), payload)
	})

	// app_load_story
	type loadInput struct {
		StoryDir string `json:"storyDir"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_load_story",
		Description: "Load a *.ghostwriter story bundle.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in loadInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		targetDir := strings.TrimSpace(in.StoryDir)
		if targetDir == "" {
			return nil, nil, errors.New("storyDir is required")
		}
		var resolved string
		var err error
		if s.activeWorkspace.RootDir == "" && s.scratch != nil && story.IsWithinDir(targetDir, s.scratch.BaseDir()) {
			resolved, err = story.ValidateLocalPath(targetDir, story.DefaultAllowedRoots(s.store.DataDir))
		} else {
			resolved, err = story.ResolveModeStoryRead(s.activeWorkspace.RootDir, targetDir)
		}
		if err != nil {
			return nil, nil, err
		}
		st, err := s.store.LoadStory(resolved)
		if err != nil {
			return nil, nil, err
		}
		s.activeStoryDir = st.FolderPath
		ws := s.activeWorkspace
		if ws.RootDir == "" {
			ws = story.WorkspaceInfo{Label: "Unbound scratchpad"}
		} else {
			s.rememberActive(st.FolderPath, ws)
		}
		return mcpui.StructuredResult[any]("Loaded story.", s.buildBootstrapPayload(st, ws))
	})

	// app_browse_dir
	type browseInput struct {
		Dir   string `json:"dir,omitempty"`
		Scope string `json:"scope,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_browse_dir",
		Description: "Browse local directories and files for the picker drawer (confined to workspace when bound, or $HOME when unbound or scope='home').",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in browseInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		wsRoot := s.activeWorkspace.RootDir
		s.storyMu.Unlock()
		if strings.EqualFold(strings.TrimSpace(in.Scope), "home") {
			wsRoot = ""
		}
		absDir, entries, err := s.store.BrowseDirectoryInMode(in.Dir, wsRoot)
		if err != nil {
			return nil, nil, err
		}
		parent := filepath.Dir(absDir)
		if parent == absDir {
			parent = ""
		}
		// Never navigate above the confinement root (workspace when bound, $HOME when unbound/home scope).
		if wsRoot != "" {
			if !story.IsWithinDir(parent, wsRoot) {
				parent = ""
			}
		} else if home, herr := os.UserHomeDir(); herr == nil && home != "" {
			if !story.IsWithinDir(parent, home) {
				parent = ""
			}
		}
		return mcpui.StructuredResult[any]("Listed directory.", map[string]any{
			"dir":     absDir,
			"parent":  parent,
			"entries": entries,
		})
	})

	// app_import_file
	type importFileInput struct {
		StoryDir string `json:"storyDir"`
		SrcPath  string `json:"srcPath"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_import_file",
		Description: "Copy a local file into the story assets directory.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in importFileInput) (*mcp.CallToolResult, any, error) {
		rel, abs, mimeType, size, kind, err := s.store.ImportFileAsset(in.StoryDir, in.SrcPath)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Imported file.", map[string]any{
			"relPath":   rel,
			"absPath":   abs,
			"mimeType":  mimeType,
			"sizeBytes": size,
			"kind":      kind,
			"title":     filepath.Base(in.SrcPath),
		})
	})

	// app_import_base64
	type importB64Input struct {
		StoryDir string `json:"storyDir"`
		Filename string `json:"filename"`
		MimeType string `json:"mimeType,omitempty"`
		Data     string `json:"data"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_import_base64",
		Description: "Save a dropped base64 file into the story assets directory.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in importB64Input) (*mcp.CallToolResult, any, error) {
		rel, abs, mimeType, size, kind, err := s.store.ImportBase64Asset(in.StoryDir, in.Filename, in.MimeType, in.Data)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Imported dropped file.", map[string]any{
			"relPath":   rel,
			"absPath":   abs,
			"mimeType":  mimeType,
			"sizeBytes": size,
			"kind":      kind,
			"title":     filepath.Base(in.Filename),
		})
	})

	// app_export_image (save high-res rendered timeline PNG into targetDir or story folder)
	type exportImageInput struct {
		StoryDir  string `json:"storyDir"`
		TargetDir string `json:"targetDir,omitempty"`
		Filename  string `json:"filename,omitempty"`
		Data      string `json:"data"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_export_image",
		Description: "Save a high-resolution PNG export of the Sacred Timeline canvas into targetDir (under $HOME when unbound) or the bound story folder.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in exportImageInput) (*mcp.CallToolResult, any, error) {
		if strings.TrimSpace(in.Data) == "" {
			return nil, nil, errors.New("exported PNG data is empty")
		}
		name := filepath.Base(strings.TrimSpace(in.Filename))
		if name == "" || name == "." || name == "/" {
			name = "timeline.png"
		}
		if !strings.HasSuffix(strings.ToLower(name), ".png") {
			name += ".png"
		}
		destDir := strings.TrimSpace(in.StoryDir)
		if td := strings.TrimSpace(in.TargetDir); td != "" {
			s.storyMu.Lock()
			wsRoot := s.activeWorkspace.RootDir
			s.storyMu.Unlock()
			resolved, err := story.ResolveModeStoryWrite(wsRoot, td)
			if err != nil {
				return nil, nil, err
			}
			destDir = resolved
		}
		targetPath, size, err := story.WriteBase64File(destDir, name, in.Data)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Exported timeline PNG.", map[string]any{
			"absPath":   targetPath,
			"filename":  name,
			"sizeBytes": size,
		})
	})

	// app_read_asset_preview (up to 12 MiB so images, audio, and short videos preview inline)
	type previewInput struct {
		StoryDir string `json:"storyDir"`
		RelPath  string `json:"relPath"`
		MimeType string `json:"mimeType,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_read_asset_preview",
		Description: "Read a local asset as a data URI for inline image, audio, or short video preview.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in previewInput) (*mcp.CallToolResult, any, error) {
		uri, err := s.store.ReadAssetDataURI(in.StoryDir, in.RelPath, in.MimeType, 12*1024*1024)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.TextResult("Loaded preview."), map[string]any{"dataUri": uri}, nil
	})

	// app_record_start
	type recStartInput struct {
		StoryDir string `json:"storyDir"`
		DeviceID string `json:"deviceId,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_record_start",
		Description: "Start server-side local microphone recording into the story assets folder.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in recStartInput) (*mcp.CallToolResult, any, error) {
		canonDir, err := story.ValidateLocalWritePath(in.StoryDir, story.DefaultAllowedRoots())
		if err != nil {
			return nil, nil, err
		}
		deviceID := strings.TrimSpace(in.DeviceID)
		if deviceID == "" {
			s.storyMu.Lock()
			wsRoot := s.activeWorkspace.RootDir
			s.storyMu.Unlock()
			prefs, _ := s.effectivePreferences(wsRoot)
			deviceID = strings.TrimSpace(prefs.MicrophoneID)
		}
		if err := s.rec.Start(canonDir, deviceID); err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Recording started.", map[string]any{"recorder": s.rec.Status()})
	})

	// app_record_stop
	type emptyInput struct{}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_record_stop",
		Description: "Stop server-side local microphone recording and return the saved audio asset.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, _ emptyInput) (*mcp.CallToolResult, any, error) {
		res, err := s.rec.Stop()
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Recording saved.", map[string]any{
			"result":   res,
			"recorder": s.rec.Status(),
		})
	})

	// app_record_status
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_record_status",
		Description: "Check local microphone recorder availability and active session status.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, _ emptyInput) (*mcp.CallToolResult, any, error) {
		return mcpui.StructuredResult[any]("Recorder status.", map[string]any{"recorder": s.rec.Status()})
	})

	// app_materialise
	type matInput struct {
		Story         story.Story          `json:"story"`
		BaseRevision  int                  `json:"baseRevision,omitempty"`
		TargetFormat  string               `json:"targetFormat"`
		CustomFormat  string               `json:"customFormat,omitempty"`
		Instructions  string               `json:"instructions,omitempty"`
		OutputPath    string               `json:"outputPath,omitempty"`
		SkillBindings *story.SkillBindings `json:"skillBindings,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_materialise",
		Description: "Save the story graph and write materialise.json for handoff to the Host AI agent.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in matInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st := in.Story
		if st.FolderPath != "" {
			if disk, err := s.store.LoadStory(st.FolderPath); err == nil && disk.Revision > in.BaseRevision {
				story.MergeRemoteAdditions(&st, disk, nil, nil, nil, nil)
			}
		}
		if in.SkillBindings != nil {
			st.SkillBindings = *in.SkillBindings
		}
		manifest, manifestPath, manifestURI, err := s.writeMaterialiseLocked(&st, in.TargetFormat, in.CustomFormat, in.Instructions, in.OutputPath)
		if err != nil {
			return nil, nil, err
		}
		return mcpui.StructuredResult[any]("Materialise manifest written.", map[string]any{
			"story":               st,
			"versionId":           manifest.VersionID,
			"manifestPath":        manifestPath,
			"manifestResourceUri": manifestURI,
			"manifest":            manifest,
		})
	})

	// app_list_skills
	type listSkillsInput struct {
		Workspace string `json:"workspace,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_list_skills",
		Description: "Discover installed user, plugin, and workspace Agent Skills.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listSkillsInput) (*mcp.CallToolResult, any, error) {
		return mcpui.StructuredResult[any]("Listed skills.", map[string]any{
			"skills": s.store.DiscoverSkills(in.Workspace),
		})
	})

	// app_get_settings (two-tier General + This Workspace preferences)
	type getSettingsInput struct {
		Workspace string `json:"workspace,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_get_settings",
		Description: "Load two-tier Ghostwriter settings (General + optional This Workspace overrides).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in getSettingsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		wsRoot := strings.TrimSpace(in.Workspace)
		if wsRoot == "" {
			wsRoot = s.activeWorkspace.RootDir
		}
		s.storyMu.Unlock()
		prefs, snap := s.effectivePreferences(wsRoot)
		return mcpui.StructuredResult[any]("Loaded settings.", map[string]any{
			"settings":       snap,
			"preferences":    prefs,
			"settingsDigest": settingsDigest(prefs, snap),
		})
	})

	// app_save_settings (two-tier General + This Workspace preference persistence)
	type saveSettingsInput struct {
		Scope     string         `json:"scope"`
		Workspace string         `json:"workspace,omitempty"`
		Patch     map[string]any `json:"patch"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_save_settings",
		Description: "Save Ghostwriter preferences to General (${PLUGIN_DATA}/settings.json) or This Workspace (<workspace>/.ghostwriter/settings.json).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in saveSettingsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		wsRoot := strings.TrimSpace(in.Workspace)
		if wsRoot == "" {
			wsRoot = s.activeWorkspace.RootDir
		}
		s.storyMu.Unlock()
		scope := settings.ScopeGlobal
		if strings.EqualFold(strings.TrimSpace(in.Scope), string(settings.ScopeWorkspace)) {
			scope = settings.ScopeWorkspace
		}
		snap, err := s.settings.Save(scope, wsRoot, in.Patch)
		if err != nil {
			return nil, nil, err
		}
		prefs, effectiveSnap := s.effectivePreferences(wsRoot)
		return mcpui.StructuredResult[any]("Settings saved.", map[string]any{
			"settings":       snap,
			"preferences":    prefs,
			"settingsDigest": settingsDigest(prefs, effectiveSnap),
		})
	})

	// app_reset_settings (reset a single workspace override key or all workspace overrides)
	type resetSettingsInput struct {
		Workspace string `json:"workspace,omitempty"`
		Key       string `json:"key,omitempty"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_reset_settings",
		Description: "Reset a single workspace preference override or all overrides for the bound workspace.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in resetSettingsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		wsRoot := strings.TrimSpace(in.Workspace)
		if wsRoot == "" {
			wsRoot = s.activeWorkspace.RootDir
		}
		s.storyMu.Unlock()
		var snap *settings.Snapshot
		var err error
		if key := strings.TrimSpace(in.Key); key != "" {
			snap, err = s.settings.ResetWorkspaceKey(wsRoot, key)
		} else {
			snap, err = s.settings.ResetWorkspace(wsRoot)
		}
		if err != nil {
			return nil, nil, err
		}
		prefs, effectiveSnap := s.effectivePreferences(wsRoot)
		return mcpui.StructuredResult[any]("Workspace settings reset.", map[string]any{
			"settings":       snap,
			"preferences":    prefs,
			"settingsDigest": settingsDigest(prefs, effectiveSnap),
		})
	})

	// app_save_preferences (backwards-compatible wrapper writing to General settings tier)
	type prefsInput struct {
		Preferences story.Preferences `json:"preferences"`
	}
	mcpui.AddAppTool(s.mcpServer, &mcp.Tool{
		Name:        "app_save_preferences",
		Description: "Persist local Ghostwriter UI preferences.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in prefsInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		wsRoot := s.activeWorkspace.RootDir
		s.storyMu.Unlock()
		snap, err := s.settings.Save(settings.ScopeGlobal, wsRoot, map[string]any{
			"defaultFormat":  in.Preferences.DefaultFormat,
			"microphoneId":   strings.TrimSpace(in.Preferences.MicrophoneID),
			"snapToTimeline": in.Preferences.SnapToTimeline,
			"showGrid":       in.Preferences.ShowGrid,
		})
		if err != nil {
			return nil, nil, err
		}
		prefs, effectiveSnap := s.effectivePreferences(wsRoot)
		return mcpui.StructuredResult[any]("Preferences saved.", map[string]any{
			"preferences":    prefs,
			"settings":       snap,
			"settingsDigest": settingsDigest(prefs, effectiveSnap),
		})
	})
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func hasStoryEndpoint(st *story.Story, id string) bool {
	for _, n := range st.Nodes {
		if n.ID == id {
			return true
		}
	}
	for _, c := range st.Clusters {
		if c.ID == id {
			return true
		}
	}
	return false
}

func dedupeStrings(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		clean := strings.TrimSpace(s)
		if clean == "" || seen[clean] {
			continue
		}
		seen[clean] = true
		out = append(out, clean)
	}
	return out
}

func avoidNodeCollision(st *story.Story, x, y float64) (float64, float64) {
	const minDX = 90.0
	const minDY = 64.0
	for attempt := 0; attempt < 24; attempt++ {
		collides := false
		for _, existing := range st.Nodes {
			dx := existing.X - x
			if dx < 0 {
				dx = -dx
			}
			dy := existing.Y - y
			if dy < 0 {
				dy = -dy
			}
			if dx < minDX && dy < minDY {
				collides = true
				break
			}
		}
		if !collides {
			return x, y
		}
		x += 60
		if attempt%2 == 1 {
			y -= 48
		} else {
			y += 48
		}
	}
	return x, y
}

func settingsDigest(prefs story.Preferences, snap *settings.Snapshot) string {
	payload := map[string]any{
		"preferences": prefs,
	}
	if snap != nil {
		payload["overrides"] = snap.Overrides
		payload["workspace_bound"] = snap.WorkspaceBound
	}
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
