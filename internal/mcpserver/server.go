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
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/danicat/ghostwriter/internal/recorder"
	"github.com/danicat/ghostwriter/internal/story"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	AppResourceURI = "ui://ghostwriter/app.html"
	AppMIMEType    = "text/html;profile=mcp-app"
)

type pendingBind struct {
	storyDir  string
	workspace string
	expiresAt time.Time
}

type syncStatCache struct {
	modTime   time.Time
	size      int64
	revision  int
	updatedAt string
}

// Server wires the Ghostwriter story store and local mic recorder to MCP tools and resources.
// It keeps zero process-global active-workspace state so multiple workspaces or linked worktrees
// open side-by-side never cross-contaminate.
type Server struct {
	mcpServer    *mcp.Server
	store        *story.Store
	rec          *recorder.Manager
	storyMu      sync.Mutex // serializes read-modify-write on story.json
	syncCache    map[string]syncStatCache
	bindMu       sync.Mutex
	pendingBinds map[string]pendingBind // ephemeral one-time tokens for Connect Workspace handshake
}

// New creates a configured Ghostwriter MCP server.
func New(st *story.Store, rec *recorder.Manager) *Server {
	s := &Server{
		store:        st,
		rec:          rec,
		syncCache:    map[string]syncStatCache{},
		pendingBinds: map[string]pendingBind{},
	}
	// Never preload a previous project's story/workspace globally at startup;
	// each session resolves its own workspace cleanly.

	s.mcpServer = mcp.NewServer(&mcp.Implementation{
		Name:    "ghostwriter",
		Version: "0.1.3",
	}, nil)

	s.registerResource()
	s.registerModelTools()
	s.registerAppTools()
	return s
}

// MCP returns the underlying MCP server for stdio transport execution.
func (s *Server) MCP() *mcp.Server {
	return s.mcpServer
}

func (s *Server) registerResource() {
	s.mcpServer.AddResource(&mcp.Resource{
		URI:         AppResourceURI,
		Name:        "Ghostwriter Story Canvas",
		Title:       "Ghostwriter",
		Description: "Sacred Timeline and multimodal mind-map canvas for building narratives.",
		MIMEType:    AppMIMEType,
		Meta: mcp.Meta{
			"ui": map[string]any{
				"prefersBorder": false,
			},
		},
	}, func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		html, err := LoadAppHTML()
		if err != nil {
			return nil, fmt.Errorf("load Ghostwriter UI HTML: %w", err)
		}
		return &mcp.ReadResourceResult{
			Contents: []*mcp.ResourceContents{
				{
					URI:      AppResourceURI,
					MIMEType: AppMIMEType,
					Text:     html,
					Meta: mcp.Meta{
						"ui": map[string]any{
							"prefersBorder": false,
						},
					},
				},
			},
		}, nil
	})
}

// requireUIClient gates sensitive visibility:["app"] tools on the client advertising
// io.modelcontextprotocol/ui during initialize (since CLI clients like agy ignore visibility).
func requireUIClient(req *mcp.CallToolRequest) error {
	if req == nil || req.Session == nil {
		return errors.New("app-only tool requires an active MCP UI client session")
	}
	params := req.Session.InitializeParams()
	if params == nil || params.Capabilities == nil {
		return errors.New("app-only tool requires client capability io.modelcontextprotocol/ui")
	}
	if _, ok := params.Capabilities.Extensions["io.modelcontextprotocol/ui"]; ok {
		return nil
	}
	if _, ok := params.Capabilities.Experimental["io.modelcontextprotocol/ui"]; ok {
		return nil
	}
	return errors.New("app-only tool blocked: client did not advertise io.modelcontextprotocol/ui")
}

func (s *Server) resolveWorkspaceForCall(explicitWorkspace, explicitStoryDir string) story.WorkspaceInfo {
	if strings.TrimSpace(explicitWorkspace) != "" {
		return story.ResolveWorkspace(explicitWorkspace)
	}
	if strings.TrimSpace(explicitStoryDir) != "" {
		canonStory := story.CanonicalPath(explicitStoryDir)
		return story.ResolveWorkspace(filepath.Dir(canonStory))
	}
	return story.ResolveWorkspace("")
}

func (s *Server) resolveOrCreateActiveStory(ctx context.Context, req *mcp.CallToolRequest, storyDir, workspace string) (*story.Story, story.WorkspaceInfo, error) {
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

func (s *Server) buildBootstrapPayload(st *story.Story, ws story.WorkspaceInfo) map[string]any {
	stories, _ := s.store.ListStories(ws.RootDir)
	return map[string]any{
		"story":           st,
		"needsWorkspace":  st == nil,
		"stories":         stories,
		"availableSkills": s.store.DiscoverSkills(ws.RootDir),
		"workspaceDir":    ws.RootDir,
		"workspaceInfo":   ws,
		"preferences":     s.store.LoadPreferences(),
		"recorder":        s.rec.Status(),
	}
}

func textResult(summary string) *mcp.CallToolResult {
	return &mcp.CallToolResult{
		Content: []mcp.Content{&mcp.TextContent{Text: summary}},
	}
}

func (s *Server) registerModelTools() {
	// 1. open_ghostwriter (aux_pane entrypoint)
	type openInput struct {
		StoryDir  string `json:"story_dir,omitempty" jsonschema:"Optional absolute path to a *.ghostwriter story folder to open."`
		Workspace string `json:"workspace,omitempty" jsonschema:"Optional workspace directory for creating and discovering stories."`
		BindToken string `json:"bind_token,omitempty" jsonschema:"Optional single-use handshake token from a [Ghostwriter · Connect Workspace] message so an already-open unbound pane transitions in place."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "open_ghostwriter",
		Title:       "Ghostwriter",
		Description: "Open or refresh the Ghostwriter Sacred Timeline and mind-map canvas in the side pane. Call with empty {} to resume the active story or create a new one.",
		Meta: mcp.Meta{
			"ui": map[string]any{"resourceUri": AppResourceURI},
			"com.google.antigravity/ui": map[string]any{
				"entrypoints": []map[string]any{
					{"type": "aux_pane", "title": "Ghostwriter", "hideFloatingComposer": true},
				},
			},
		},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in openInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		ws := s.resolveWorkspaceForCall(in.Workspace, in.StoryDir)
		if strings.TrimSpace(in.StoryDir) == "" && ws.RootDir == "" {
			return textResult("Ghostwriter opened unbound. Click Connect Workspace in the pane or call open_ghostwriter with this conversation's active workspace path."), s.buildBootstrapPayload(nil, ws), nil
		}
		st, ws, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, in.Workspace)
		if err != nil {
			return nil, nil, err
		}
		if tok := strings.TrimSpace(in.BindToken); tok != "" {
			now := time.Now()
			s.bindMu.Lock()
			for k, v := range s.pendingBinds {
				if now.After(v.expiresAt) {
					delete(s.pendingBinds, k)
				}
			}
			// Cap ephemeral map at 64 entries.
			for len(s.pendingBinds) >= 64 {
				for k := range s.pendingBinds {
					delete(s.pendingBinds, k)
					break
				}
			}
			s.pendingBinds[tok] = pendingBind{
				storyDir:  st.FolderPath,
				workspace: ws.RootDir,
				expiresAt: now.Add(60 * time.Second),
			}
			s.bindMu.Unlock()
		}
		summary := fmt.Sprintf("Opened Ghostwriter story %q (%s, workspace: %s, rev %d) with %d timelines, %d nodes, %d edges, and %d clusters.",
			st.Title, st.FolderPath, ws.Label, st.Revision, len(st.Timelines), len(st.Nodes), len(st.Edges), len(st.Clusters))
		return textResult(summary), s.buildBootstrapPayload(st, ws), nil
	})

	// 2. get_story_graph
	type graphInput struct {
		StoryDir string `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "get_story_graph",
		Title:       "Get Story Graph",
		Description: "Read the active Ghostwriter story's metadata, skills, timelines, branches, multimodal asset nodes (with coordinates and absolute file paths), clusters, and directed/bidirectional edges.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in graphInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		raw, _ := json.MarshalIndent(st, "", "  ")
		return textResult(string(raw)), st, nil
	})

	// 3. update_story_meta
	type updateMetaInput struct {
		StoryDir    string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Title       *string  `json:"title,omitempty" jsonschema:"New display title for the story."`
		Description *string  `json:"description,omitempty" jsonschema:"New story description."`
		Skills      []string `json:"skills,omitempty" jsonschema:"Replace the story's active skill list (e.g. ['plain-english', 'my-voice'])."`
		AddSkills   []string `json:"add_skills,omitempty" jsonschema:"Append skill names to the story's active skills."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_meta",
		Title:       "Update Story Metadata",
		Description: "Rename the active story, update its description, or update the skills activated on Research and Materialise.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateMetaInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, ws, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
			st.Title = strings.TrimSpace(*in.Title)
		}
		if in.Description != nil {
			st.Description = strings.TrimSpace(*in.Description)
		}
		if in.Skills != nil {
			st.Skills = dedupeStrings(in.Skills)
		}
		if len(in.AddSkills) > 0 {
			st.Skills = dedupeStrings(append(st.Skills, in.AddSkills...))
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		s.rememberActive(st.FolderPath, ws)
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent updated metadata (%s)", st.Title), false)
		msg := fmt.Sprintf("Updated story %q (%s, rev %d, skills: %v).", st.Title, st.FolderPath, st.Revision, st.Skills)
		return textResult(msg), map[string]any{"story": st}, nil
	})

	// 4. add_story_node
	type addNodeInput struct {
		StoryDir   string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		Kind       string   `json:"kind" jsonschema:"Node kind: note, url, file, image, voice, video, research, illustration, or task."`
		Title      string   `json:"title" jsonschema:"Short display title for the node."`
		Body       string   `json:"body,omitempty" jsonschema:"Written note content, research query, or caption/context for the asset."`
		URL        string   `json:"url,omitempty" jsonschema:"Web URL when kind is url, image, or video."`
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
		if err != nil {
			return nil, nil, err
		}
		kind := story.NodeKind(strings.ToLower(strings.TrimSpace(in.Kind)))
		if kind == "" {
			kind = story.KindNote
		}
		node := story.Node{
			ID:         story.NewID("node"),
			Kind:       kind,
			Title:      strings.TrimSpace(in.Title),
			Body:       in.Body,
			URL:        strings.TrimSpace(in.URL),
			TimelineID: strings.TrimSpace(in.TimelineID),
			ClusterID:    strings.TrimSpace(in.ClusterID),
			Tags:         in.Tags,
			Citation:     in.Citation != nil && *in.Citation,
			CopyeditOnly: in.CopyeditOnly != nil && *in.CopyeditOnly,
			CreatedAt:    story.NowRFC3339(),
		}
		if node.Title == "" {
			node.Title = "Untitled " + string(kind)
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

		t := 50.0
		if in.TimelineT != nil {
			t = clamp(*in.TimelineT, 0, 100)
		} else if node.TimelineID != "" {
			t = clamp(float64(len(st.Nodes)+1)*14.0, 8, 92)
		}
		node.TimelineT = t
		node.X = 120 + (t/100.0)*mainTimelineLength(st)
		node.Y = 300 - 110
		if node.TimelineID != "" {
			for _, tl := range st.Timelines {
				if tl.ID == node.TimelineID {
					dir := -1.0
					if len(st.Nodes)%2 == 1 {
						dir = 1.0
					}
					node.Y = 300 + tl.OffsetY + dir*115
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

		st.Nodes = append(st.Nodes, node)
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent added %s: %s", node.Kind, node.Title), false)
		msg := fmt.Sprintf("Added %s node %q (%s) to story %q (rev %d).", node.Kind, node.Title, node.ID, st.Title, st.Revision)
		return textResult(msg), map[string]any{"node": node, "story": st}, nil
	})

	// 5. update_story_node
	type updateNodeInput struct {
		StoryDir   string   `json:"story_dir" jsonschema:"Absolute path to the *.ghostwriter story folder."`
		NodeID     string   `json:"node_id" jsonschema:"ID of the node to update."`
		Kind       *string  `json:"kind,omitempty" jsonschema:"Updated node kind."`
		Title      *string  `json:"title,omitempty" jsonschema:"Updated title."`
		Body       *string  `json:"body,omitempty" jsonschema:"Updated note body or caption."`
		URL        *string  `json:"url,omitempty" jsonschema:"Updated URL."`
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		if in.TimelineID != nil {
			n.TimelineID = strings.TrimSpace(*in.TimelineID)
		}
		if in.TimelineT != nil {
			n.TimelineT = clamp(*in.TimelineT, 0, 100)
		}
		if in.X != nil {
			n.X = *in.X
		}
		if in.Y != nil {
			n.Y = *in.Y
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent updated %s", n.Title), false)
		msg := fmt.Sprintf("Updated node %q (%s, rev %d).", n.Title, n.ID, st.Revision)
		return textResult(msg), map[string]any{"node": *n, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent deleted node %s", in.NodeID), false)
		msg := fmt.Sprintf("Deleted node %s (rev %d).", in.NodeID, st.Revision)
		return textResult(msg), map[string]any{"deletedNodeId": in.NodeID, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent forked branch: %s", br.Title), false)
		msg := fmt.Sprintf("Forked branch %q (%s) from %s at %.0f%% (rev %d).", br.Title, br.ID, br.ParentID, br.ForkT, st.Revision)
		return textResult(msg), map[string]any{"branch": br, "story": st}, nil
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
		ForkT        *float64 `json:"fork_t,omitempty" jsonschema:"Updated fork point (0-100) for branches."`
		MergeT       *float64 `json:"merge_t,omitempty" jsonschema:"Updated merge-back point (0-100) for branches."`
		ClearMerge   bool     `json:"clear_merge,omitempty" jsonschema:"Set true to leave a branch open instead of merging back."`
		OffsetY      *float64 `json:"offset_y,omitempty" jsonschema:"Updated vertical offset in pixels."`
		Length       *float64 `json:"length,omitempty" jsonschema:"Updated Sacred Timeline spine length in canvas pixels (600-6000, default 960)."`
		Color        *string  `json:"color,omitempty" jsonschema:"Updated accent hex color."`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "update_story_timeline",
		Title:       "Update Timeline or Branch",
		Description: "Rename, set the broad-strokes narrative arc, or attach a hero image on the Sacred Timeline or a branch, or adjust a branch's fork/merge points, vertical offset, or color.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, in updateTimelineInput) (*mcp.CallToolResult, any, error) {
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		if in.HeroFilePath != nil && strings.TrimSpace(*in.HeroFilePath) != "" {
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
			tl.Length = clamp(*in.Length, 600, 6000)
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent updated timeline: %s", tl.Title), false)
		msg := fmt.Sprintf("Updated timeline %q (%s, rev %d).", tl.Title, tl.ID, st.Revision)
		return textResult(msg), map[string]any{"timeline": *tl, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent deleted branch %s", in.TimelineID), false)
		msg := fmt.Sprintf("Deleted branch %s (rev %d).", in.TimelineID, st.Revision)
		return textResult(msg), map[string]any{"deletedTimelineId": in.TimelineID, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", "Agent connected nodes", false)
		msg := fmt.Sprintf("Connected %s and %s (%s, rev %d).", edge.SourceID, edge.TargetID, edge.Direction, st.Revision)
		return textResult(msg), map[string]any{"edge": edge, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", "Agent updated edge", false)
		msg := fmt.Sprintf("Updated edge %s (rev %d).", e.ID, st.Revision)
		return textResult(msg), map[string]any{"edge": *e, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", "Agent deleted edge", false)
		msg := fmt.Sprintf("Deleted edge %s (rev %d).", in.EdgeID, st.Revision)
		return textResult(msg), map[string]any{"deletedEdgeId": in.EdgeID, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent created cluster: %s", cl.Title), false)
		msg := fmt.Sprintf("Created cluster %q (%s, rev %d).", cl.Title, cl.ID, st.Revision)
		return textResult(msg), map[string]any{"cluster": cl, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		}
		if in.TimelineT != nil {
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
			if st.Nodes[i].ClusterID == cl.ID {
				if in.DX != nil {
					st.Nodes[i].X += *in.DX
					if st.Nodes[i].TimelineID != "" {
						st.Nodes[i].TimelineT = clamp(((st.Nodes[i].X-120)/mainTimelineLength(st))*100.0, 0, 100)
					}
				}
				if in.DY != nil {
					st.Nodes[i].Y += *in.DY
				}
			}
		}
		if err := s.store.SaveStory(st); err != nil {
			return nil, nil, err
		}
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", fmt.Sprintf("Agent updated cluster: %s", cl.Title), false)
		msg := fmt.Sprintf("Updated cluster %q (%s, rev %d).", cl.Title, cl.ID, st.Revision)
		return textResult(msg), map[string]any{"cluster": *cl, "story": st}, nil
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
		st, _, err := s.resolveOrCreateActiveStory(ctx, req, in.StoryDir, "")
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
		_, _ = s.store.RecordCheckpoint(st, "auto", "agent", "Agent deleted cluster", false)
		msg := fmt.Sprintf("Deleted cluster %s (rev %d).", in.ClusterID, st.Revision)
		return textResult(msg), map[string]any{"deletedClusterId": in.ClusterID, "story": st}, nil
	})
}

func (s *Server) registerAppTools() {
	appOnly := mcp.Meta{"ui": map[string]any{"visibility": []string{"app"}}}

	// app_claim_workspace_bind (single-use bind_token rendezvous for Connect Workspace)
	type claimBindInput struct {
		BindToken string `json:"bind_token"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_claim_workspace_bind",
		Description: "Claim a single-use Connect Workspace bind_token created by open_ghostwriter.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in claimBindInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		tok := strings.TrimSpace(in.BindToken)
		if tok == "" {
			return textResult("No token."), map[string]any{"bound": false}, nil
		}
		s.bindMu.Lock()
		b, ok := s.pendingBinds[tok]
		if ok {
			delete(s.pendingBinds, tok)
		}
		s.bindMu.Unlock()
		if !ok || time.Now().After(b.expiresAt) {
			return textResult("Pending."), map[string]any{"bound": false}, nil
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, err := s.store.LoadStory(b.storyDir)
		if err != nil {
			return nil, nil, err
		}
		ws := story.ResolveWorkspace(b.workspace)
		payload := s.buildBootstrapPayload(st, ws)
		payload["bound"] = true
		return textResult("Bound workspace."), payload, nil
	})

	// app_save_story (merge-safe against concurrent agent edits; supports authoritative replace for undo/redo)
	type saveInput struct {
		Story              story.Story `json:"story"`
		BaseRevision       int         `json:"baseRevision,omitempty"`
		Replace            bool        `json:"replace,omitempty"`
		HistoryLabel       string      `json:"historyLabel,omitempty"`
		DeletedNodeIDs     []string    `json:"deletedNodeIds,omitempty"`
		DeletedEdgeIDs     []string    `json:"deletedEdgeIds,omitempty"`
		DeletedTimelineIDs []string    `json:"deletedTimelineIds,omitempty"`
		DeletedClusterIDs  []string    `json:"deletedClusterIds,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_save_story",
		Description: "Persist the updated story graph to story.json, merging any concurrent agent additions.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in saveInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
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
		_, _ = s.store.RecordCheckpoint(&st, "auto", "user", in.HistoryLabel, false)
		ws := s.resolveWorkspaceForCall("", st.FolderPath)
		s.rememberActive(st.FolderPath, ws)
		return textResult("Saved story."), map[string]any{"story": st, "merged": merged}, nil
	})

	// app_list_history
	type histListInput struct {
		StoryDir string `json:"storyDir"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_list_history",
		Description: "List saved history checkpoints for a story.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in histListInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		list, err := s.store.ListCheckpoints(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		// Seed an initial checkpoint for stories created before history was enabled.
		if len(list) == 0 && strings.TrimSpace(in.StoryDir) != "" {
			if st, err := s.store.LoadStory(in.StoryDir); err == nil {
				if cp, err := s.store.RecordCheckpoint(st, "auto", "user", "Current state snapshot", true); err == nil && cp != nil {
					list = []story.CheckpointMeta{*cp}
				}
			}
		}
		return textResult("Listed history."), map[string]any{"checkpoints": list}, nil
	})

	// app_create_checkpoint
	type cpCreateInput struct {
		StoryDir string `json:"storyDir"`
		Label    string `json:"label"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_create_checkpoint",
		Description: "Save a named manual checkpoint of the current story.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in cpCreateInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, err := s.store.LoadStory(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		label := strings.TrimSpace(in.Label)
		if label == "" {
			label = fmt.Sprintf("Checkpoint (rev %d)", st.Revision)
		}
		cp, err := s.store.RecordCheckpoint(st, "manual", "user", label, true)
		if err != nil {
			return nil, nil, err
		}
		list, _ := s.store.ListCheckpoints(in.StoryDir)
		return textResult("Saved checkpoint."), map[string]any{"checkpoint": cp, "checkpoints": list}, nil
	})

	// app_get_checkpoint
	type cpGetInput struct {
		StoryDir     string `json:"storyDir"`
		CheckpointID string `json:"checkpointId"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_get_checkpoint",
		Description: "Load a historical checkpoint snapshot for live canvas preview or replay.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in cpGetInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		snap, err := s.store.LoadCheckpoint(in.StoryDir, in.CheckpointID)
		if err != nil {
			return nil, nil, err
		}
		return textResult("Loaded checkpoint."), map[string]any{"story": snap}, nil
	})

	// app_restore_checkpoint
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_restore_checkpoint",
		Description: "Rewind the story to a previous checkpoint (automatically saving a backup first).",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in cpGetInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		restored, meta, err := s.store.RestoreCheckpoint(in.StoryDir, in.CheckpointID)
		if err != nil {
			return nil, nil, err
		}
		list, _ := s.store.ListCheckpoints(in.StoryDir)
		return textResult("Restored checkpoint."), map[string]any{
			"story":       restored,
			"checkpoint":  meta,
			"checkpoints": list,
		}, nil
	})

	// app_sync_story (lightweight live refresh check for external/agent canvas mutations)
	type syncInput struct {
		StoryDir  string `json:"storyDir"`
		Revision  int    `json:"revision"`
		UpdatedAt string `json:"updatedAt,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_sync_story",
		Description: "Return the latest story from disk only if its revision or timestamp is newer than the UI state.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in syncInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		if strings.TrimSpace(in.StoryDir) == "" {
			return textResult("No story."), map[string]any{"changed": false}, nil
		}
		canonDir, err := story.ValidateLocalPath(in.StoryDir, nil)
		if err != nil {
			return nil, nil, err
		}
		storyFile := filepath.Join(canonDir, "story.json")
		if info, statErr := os.Stat(storyFile); statErr == nil {
			if cached, ok := s.syncCache[canonDir]; ok && cached.modTime.Equal(info.ModTime()) && cached.size == info.Size() {
				if !(cached.revision > in.Revision || (cached.revision == in.Revision && in.UpdatedAt != "" && cached.updatedAt > in.UpdatedAt)) {
					return textResult("Up to date."), map[string]any{"changed": false}, nil
				}
			}
			disk, err := s.store.LoadStory(canonDir)
			if err != nil {
				return nil, nil, err
			}
			s.syncCache[canonDir] = syncStatCache{
				modTime:   info.ModTime(),
				size:      info.Size(),
				revision:  disk.Revision,
				updatedAt: disk.UpdatedAt,
			}
			if disk.Revision > in.Revision || (disk.Revision == in.Revision && in.UpdatedAt != "" && disk.UpdatedAt > in.UpdatedAt) {
				return textResult("Story updated."), map[string]any{"changed": true, "story": disk}, nil
			}
			return textResult("Up to date."), map[string]any{"changed": false}, nil
		}
		disk, err := s.store.LoadStory(canonDir)
		if err != nil {
			return nil, nil, err
		}
		if disk.Revision > in.Revision || (disk.Revision == in.Revision && in.UpdatedAt != "" && disk.UpdatedAt > in.UpdatedAt) {
			return textResult("Story updated."), map[string]any{"changed": true, "story": disk}, nil
		}
		return textResult("Up to date."), map[string]any{"changed": false}, nil
	})

	// app_list_stories
	type listInput struct {
		Workspace string `json:"workspace,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_list_stories",
		Description: "List Ghostwriter stories in the workspace.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		ws := s.resolveWorkspaceForCall(in.Workspace, "")
		stories, err := s.store.ListStories(ws.RootDir)
		if err != nil {
			return nil, nil, err
		}
		return textResult("Listed stories."), map[string]any{
			"stories":       stories,
			"workspaceDir":  ws.RootDir,
			"workspaceInfo": ws,
		}, nil
	})

	// app_create_story
	type createInput struct {
		BaseDir     string `json:"baseDir,omitempty"`
		Title       string `json:"title"`
		Description string `json:"description,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_create_story",
		Description: "Create a new portable *.ghostwriter story bundle.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in createInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		ws := s.resolveWorkspaceForCall(in.BaseDir, "")
		if ws.RootDir == "" {
			return nil, nil, errors.New("choose a project workspace folder before creating a story")
		}
		st, err := s.store.CreateStory(ws.RootDir, in.Title, in.Description)
		if err != nil {
			return nil, nil, err
		}
		s.rememberActive(st.FolderPath, ws)
		return textResult("Created story."), s.buildBootstrapPayload(st, ws), nil
	})

	// app_load_story
	type loadInput struct {
		StoryDir string `json:"storyDir"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_load_story",
		Description: "Load a *.ghostwriter story bundle.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in loadInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st, err := s.store.LoadStory(in.StoryDir)
		if err != nil {
			return nil, nil, err
		}
		ws := s.resolveWorkspaceForCall("", st.FolderPath)
		s.rememberActive(st.FolderPath, ws)
		return textResult("Loaded story."), s.buildBootstrapPayload(st, ws), nil
	})

	// app_browse_dir
	type browseInput struct {
		Dir string `json:"dir,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_browse_dir",
		Description: "Browse local directories and files for the picker drawer.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in browseInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		absDir, entries, err := s.store.BrowseDirectory(in.Dir)
		if err != nil {
			return nil, nil, err
		}
		parent := filepath.Dir(absDir)
		if parent == absDir {
			parent = ""
		}
		return textResult("Listed directory."), map[string]any{
			"dir":     absDir,
			"parent":  parent,
			"entries": entries,
		}, nil
	})

	// app_import_file
	type importFileInput struct {
		StoryDir string `json:"storyDir"`
		SrcPath  string `json:"srcPath"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_import_file",
		Description: "Copy a local file into the story assets directory.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in importFileInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		rel, abs, mimeType, size, kind, err := s.store.ImportFileAsset(in.StoryDir, in.SrcPath)
		if err != nil {
			return nil, nil, err
		}
		return textResult("Imported file."), map[string]any{
			"relPath":   rel,
			"absPath":   abs,
			"mimeType":  mimeType,
			"sizeBytes": size,
			"kind":      kind,
			"title":     filepath.Base(in.SrcPath),
		}, nil
	})

	// app_import_base64
	type importB64Input struct {
		StoryDir string `json:"storyDir"`
		Filename string `json:"filename"`
		MimeType string `json:"mimeType,omitempty"`
		Data     string `json:"data"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_import_base64",
		Description: "Save a dropped base64 file into the story assets directory.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in importB64Input) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		rel, abs, mimeType, size, kind, err := s.store.ImportBase64Asset(in.StoryDir, in.Filename, in.MimeType, in.Data)
		if err != nil {
			return nil, nil, err
		}
		return textResult("Imported dropped file."), map[string]any{
			"relPath":   rel,
			"absPath":   abs,
			"mimeType":  mimeType,
			"sizeBytes": size,
			"kind":      kind,
			"title":     filepath.Base(in.Filename),
		}, nil
	})

	// app_export_image (save high-res rendered timeline PNG into the story folder)
	type exportImageInput struct {
		StoryDir string `json:"storyDir"`
		Filename string `json:"filename,omitempty"`
		Data     string `json:"data"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_export_image",
		Description: "Save a high-resolution PNG export of the Sacred Timeline canvas into the story folder.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in exportImageInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		canonDir, err := story.ValidateLocalPath(in.StoryDir, nil)
		if err != nil {
			return nil, nil, err
		}
		raw := strings.TrimSpace(in.Data)
		if idx := strings.Index(raw, ","); idx >= 0 && strings.HasPrefix(raw, "data:") {
			raw = raw[idx+1:]
		}
		decoded, err := base64.StdEncoding.DecodeString(raw)
		if err != nil {
			return nil, nil, fmt.Errorf("decode PNG data: %w", err)
		}
		if len(decoded) == 0 {
			return nil, nil, errors.New("exported PNG data is empty")
		}
		name := filepath.Base(strings.TrimSpace(in.Filename))
		if name == "" || name == "." || name == "/" {
			name = "timeline.png"
		}
		if !strings.HasSuffix(strings.ToLower(name), ".png") {
			name += ".png"
		}
		targetPath, err := story.ValidateRelativeChild(canonDir, name)
		if err != nil {
			return nil, nil, err
		}
		if err := os.WriteFile(targetPath, decoded, 0o644); err != nil {
			return nil, nil, fmt.Errorf("write exported PNG: %w", err)
		}
		return textResult("Exported timeline PNG."), map[string]any{
			"absPath":   targetPath,
			"filename":  name,
			"sizeBytes": len(decoded),
		}, nil
	})

	// app_read_asset_preview (up to 12 MiB so images, audio, and short videos preview inline)
	type previewInput struct {
		StoryDir string `json:"storyDir"`
		RelPath  string `json:"relPath"`
		MimeType string `json:"mimeType,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_read_asset_preview",
		Description: "Read a local asset as a data URI for inline image, audio, or short video preview.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in previewInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		uri, err := s.store.ReadAssetDataURI(in.StoryDir, in.RelPath, in.MimeType, 12*1024*1024)
		if err != nil {
			return nil, nil, err
		}
		return textResult("Loaded preview."), map[string]any{"dataUri": uri}, nil
	})

	// app_record_start
	type recStartInput struct {
		StoryDir string `json:"storyDir"`
		DeviceID string `json:"deviceId,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_record_start",
		Description: "Start server-side local microphone recording into the story assets folder.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in recStartInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		deviceID := strings.TrimSpace(in.DeviceID)
		if deviceID == "" {
			deviceID = strings.TrimSpace(s.store.LoadPreferences().MicrophoneID)
		}
		if err := s.rec.Start(in.StoryDir, deviceID); err != nil {
			return nil, nil, err
		}
		return textResult("Recording started."), map[string]any{"recorder": s.rec.Status()}, nil
	})

	// app_record_stop
	type emptyInput struct{}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_record_stop",
		Description: "Stop server-side local microphone recording and return the saved audio asset.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, _ emptyInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		res, err := s.rec.Stop()
		if err != nil {
			return nil, nil, err
		}
		return textResult("Recording saved."), map[string]any{
			"result":   res,
			"recorder": s.rec.Status(),
		}, nil
	})

	// app_record_status
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_record_status",
		Description: "Check local microphone recorder availability and active session status.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, _ emptyInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		return textResult("Recorder status."), map[string]any{"recorder": s.rec.Status()}, nil
	})

	// app_materialise
	type matInput struct {
		Story        story.Story `json:"story"`
		BaseRevision int         `json:"baseRevision,omitempty"`
		TargetFormat string      `json:"targetFormat"`
		CustomFormat string      `json:"customFormat,omitempty"`
		Instructions string      `json:"instructions,omitempty"`
		OutputPath   string      `json:"outputPath,omitempty"`
		Skills       []string    `json:"skills,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_materialise",
		Description: "Save the story graph and write materialise.json for handoff to the main Antigravity agent.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in matInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		s.storyMu.Lock()
		defer s.storyMu.Unlock()
		st := in.Story
		if st.FolderPath != "" {
			if disk, err := s.store.LoadStory(st.FolderPath); err == nil && disk.Revision > in.BaseRevision {
				story.MergeRemoteAdditions(&st, disk, nil, nil, nil, nil)
			}
		}
		if len(in.Skills) > 0 {
			st.Skills = in.Skills
		}
		if err := s.store.SaveStory(&st); err != nil {
			return nil, nil, err
		}
		ws := filepath.Dir(story.CanonicalPath(st.FolderPath))
		manifest, manifestPath, err := s.store.WriteMaterialiseManifest(&st, story.MaterialiseRequest{
			TargetFormat: in.TargetFormat,
			CustomFormat: in.CustomFormat,
			Instructions: in.Instructions,
			OutputPath:   in.OutputPath,
			Skills:       st.Skills,
			WorkspaceDir: ws,
		})
		if err != nil {
			return nil, nil, err
		}
		return textResult("Materialise manifest written."), map[string]any{
			"story":        st,
			"manifestPath": manifestPath,
			"manifest":     manifest,
		}, nil
	})

	// app_list_skills
	type listSkillsInput struct {
		Workspace string `json:"workspace,omitempty"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_list_skills",
		Description: "Discover installed user, plugin, and workspace Agent Skills.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listSkillsInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		return textResult("Listed skills."), map[string]any{
			"skills": s.store.DiscoverSkills(in.Workspace),
		}, nil
	})

	// app_save_preferences
	type prefsInput struct {
		Preferences story.Preferences `json:"preferences"`
	}
	mcp.AddTool(s.mcpServer, &mcp.Tool{
		Name:        "app_save_preferences",
		Description: "Persist local Ghostwriter UI preferences.",
		Meta:        appOnly,
	}, func(ctx context.Context, req *mcp.CallToolRequest, in prefsInput) (*mcp.CallToolResult, any, error) {
		if err := requireUIClient(req); err != nil {
			return nil, nil, err
		}
		existing := s.store.LoadPreferences()
		existing.DefaultFormat = in.Preferences.DefaultFormat
		existing.MicrophoneID = strings.TrimSpace(in.Preferences.MicrophoneID)
		existing.SnapToTimeline = in.Preferences.SnapToTimeline
		existing.ShowGrid = in.Preferences.ShowGrid
		if err := s.store.SavePreferences(existing); err != nil {
			return nil, nil, err
		}
		return textResult("Preferences saved."), map[string]any{"preferences": existing}, nil
	})
}

func mainTimelineLength(st *story.Story) float64 {
	for _, tl := range st.Timelines {
		if tl.ID == "main" && tl.Length > 0 {
			return tl.Length
		}
	}
	return 960.0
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

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
