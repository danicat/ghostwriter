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

package story

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStoreLifecycleAndMaterialise(t *testing.T) {
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, "plugin-data")
	wsDir := filepath.Join(tmp, "workspace")

	stStore, err := NewStore(dataDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	st, err := stStore.CreateStory(wsDir, "Loki's Cats", "A branching tale across timelines.")
	if err != nil {
		t.Fatalf("CreateStory: %v", err)
	}
	if len(st.Timelines) != 1 || st.Timelines[0].ID != "main" {
		t.Fatalf("expected default main timeline, got %+v", st.Timelines)
	}

	// Import a base64 image asset
	pngStub := base64.StdEncoding.EncodeToString([]byte("fakepngbytes"))
	rel, abs, mimeType, size, kind, err := stStore.ImportBase64Asset(st.FolderPath, "cat.png", "image/png", pngStub)
	if err != nil {
		t.Fatalf("ImportBase64Asset: %v", err)
	}
	if kind != KindImage || mimeType != "image/png" || size == 0 {
		t.Fatalf("unexpected asset metadata: kind=%s mime=%s size=%d", kind, mimeType, size)
	}
	if _, err := os.Stat(abs); err != nil {
		t.Fatalf("imported asset missing on disk: %v", err)
	}

	mergeT := 82.0
	st.Timelines = append(st.Timelines, Timeline{
		ID:       "branch-1",
		Title:    "Variant Arc",
		ParentID: "main",
		ForkT:    30,
		MergeT:   &mergeT,
		OffsetY:  -140,
		Color:    "#C7D2FE",
	})
	st.Nodes = append(st.Nodes,
		Node{ID: "n2", Kind: KindImage, Title: "Cover Sketch", AssetRelPath: rel, MimeType: mimeType, TimelineID: "main", TimelineT: 60},
		Node{ID: "n1", Kind: KindNote, Title: "Opening Beat", Body: "Rain on the window.", TimelineID: "main", TimelineT: 10},
		Node{ID: "n3", Kind: KindURL, Title: "Reference", URL: "https://example.com", TimelineID: "", TimelineT: 0},
	)
	st.Edges = append(st.Edges, Edge{
		ID:        "e1",
		SourceID:  "n1",
		TargetID:  "n2",
		Direction: EdgeBidirectional,
		Label:     "mirrors",
	})

	if err := stStore.SaveStory(st); err != nil {
		t.Fatalf("SaveStory: %v", err)
	}

	reloaded, err := stStore.LoadStory(st.FolderPath)
	if err != nil {
		t.Fatalf("LoadStory: %v", err)
	}
	if len(reloaded.Nodes) != 3 || reloaded.Nodes[0].AssetAbsPath == "" {
		t.Fatalf("expected resolved AssetAbsPath after reload, got %+v", reloaded.Nodes)
	}

	// Create a local workspace skill so WriteMaterialiseManifest resolves its SKILL.md path.
	wsSkillDir := filepath.Join(wsDir, "skills", "plain-english")
	if err := os.MkdirAll(wsSkillDir, 0o755); err != nil {
		t.Fatalf("mkdir ws skill: %v", err)
	}
	wsSkillFile := filepath.Join(wsSkillDir, "SKILL.md")
	if err := os.WriteFile(wsSkillFile, []byte("---\nname: plain-english\ndescription: Clear prose.\n---\n"), 0o644); err != nil {
		t.Fatalf("write ws skill: %v", err)
	}

	st.Timelines[0].Narrative = "A cohesive narrative arc tying all beats together."
	st.Timelines[0].HeroRelPath = rel
	st.Timelines[0].HeroMimeType = mimeType
	st.SkillBindings = SkillBindings{
		PreActivate: []string{"plain-english"},
		ByCardType:  map[NodeKind][]string{KindNote: {"my-voice"}},
		Review:      []string{"readability"},
	}
	manifest, manifestPath, err := stStore.WriteMaterialiseManifest(reloaded, MaterialiseRequest{
		TargetFormat:  "blog_post",
		Instructions:  "Keep it witty.",
		SkillBindings: st.SkillBindings,
		WorkspaceDir:  wsDir,
	})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest: %v", err)
	}
	if len(manifest.SkillBindings.PreActivate) != 1 || manifest.SkillBindings.PreActivate[0] != "plain-english" || len(manifest.SkillBindings.Review) != 1 {
		t.Fatalf("expected skillBindings in manifest, got %+v", manifest.SkillBindings)
	}
	if len(manifest.ResolvedSkills) != 3 || CanonicalPath(manifest.ResolvedSkills[0].Path) != CanonicalPath(wsSkillFile) {
		t.Fatalf("expected resolved skill path %q, got %+v", wsSkillFile, manifest.ResolvedSkills)
	}
	// Verify hero image is included in manifest assets when saved on main timeline.
	if err := stStore.SaveStory(st); err != nil {
		t.Fatalf("SaveStory with hero: %v", err)
	}
	withHero, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "blog_post"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest with hero: %v", err)
	}
	if len(withHero.Assets) != 2 {
		t.Fatalf("expected 2 assets (node image + timeline hero), got %d", len(withHero.Assets))
	}
	if _, err := os.Stat(manifestPath); err != nil {
		t.Fatalf("manifest file missing: %v", err)
	}
	if len(manifest.Timelines) != 2 || len(manifest.Timelines[0].Nodes) != 2 {
		t.Fatalf("unexpected timeline slices: %+v", manifest.Timelines)
	}
	if manifest.Timelines[0].Nodes[0].ID != "n1" || manifest.Timelines[0].Nodes[1].ID != "n2" {
		t.Fatalf("expected nodes sorted by TimelineT, got %+v", manifest.Timelines[0].Nodes)
	}
	if len(manifest.FloatingNodes) != 1 || len(manifest.Assets) != 1 {
		t.Fatalf("expected 1 floating node and 1 asset ref, got %d and %d", len(manifest.FloatingNodes), len(manifest.Assets))
	}

	list, err := stStore.ListStories(wsDir)
	if err != nil || len(list) != 1 {
		t.Fatalf("ListStories: len=%d err=%v", len(list), err)
	}

	// Verify MergeRemoteAdditions keeps agent-added nodes, clusters, and cluster/node edges when UI saves from an older revision.
	diskCopy := *reloaded
	diskCopy.Revision = 5
	diskCopy.Clusters = append(append([]Cluster{}, reloaded.Clusters...), Cluster{ID: "cl-1", Title: "Theme A"}, Cluster{ID: "cl-2", Title: "Theme B"})
	diskCopy.Nodes = append(append([]Node{}, reloaded.Nodes...), Node{ID: "agent-node", Kind: KindNote, Title: "Research Finding", ClusterID: "cl-1"})
	diskCopy.Edges = append(append([]Edge{}, reloaded.Edges...),
		Edge{ID: "agent-edge", SourceID: "n1", TargetID: "agent-node", Direction: EdgeDirected},
		Edge{ID: "cl-to-node", SourceID: "cl-1", TargetID: "n1", Direction: EdgeDirected},
		Edge{ID: "node-to-cl", SourceID: "n1", TargetID: "cl-2", Direction: EdgeDirected},
		Edge{ID: "cl-to-cl", SourceID: "cl-1", TargetID: "cl-2", Direction: EdgeBidirectional, Style: EdgeStyleArc},
	)

	staleUI := *reloaded
	staleUI.Revision = 2
	merged := MergeRemoteAdditions(&staleUI, &diskCopy, nil, nil, nil, nil)
	if len(merged.Nodes) != len(diskCopy.Nodes) || len(merged.Edges) != len(diskCopy.Edges) {
		t.Fatalf("expected agent additions preserved, got nodes=%d edges=%d", len(merged.Nodes), len(merged.Edges))
	}
	if merged.Revision != 5 {
		t.Fatalf("expected revision bumped to disk rev 5, got %d", merged.Revision)
	}

	// Verify pending task nodes are batched into materialise.json while done tasks are excluded.
	reloaded.Nodes = append(reloaded.Nodes,
		Node{ID: "t1", Kind: KindTask, Title: "Summarise group", Body: "Replace cluster cards with one summary", TimelineID: "main", TimelineT: 40},
		Node{ID: "t2", Kind: KindTask, Title: "Already done", Body: "Split intro", Tags: []string{"task-done"}, TimelineID: "main", TimelineT: 10},
	)
	manifest2, _, err := stStore.WriteMaterialiseManifest(reloaded, MaterialiseRequest{TargetFormat: "blog_post"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest with tasks: %v", err)
	}
	if len(manifest2.PendingTasks) != 1 || manifest2.PendingTasks[0].ID != "t1" {
		t.Fatalf("expected 1 pending task (t1), got %+v", manifest2.PendingTasks)
	}

	// Verify renaming a story title updates both its slug and *.ghostwriter folder on disk.
	oldDir := reloaded.FolderPath
	reloaded.Title = "Deep Dive into MCP Apps"
	if err := stStore.SaveStory(reloaded); err != nil {
		t.Fatalf("SaveStory rename: %v", err)
	}
	if reloaded.Slug != "deep-dive-into-mcp-apps" {
		t.Fatalf("expected slug deep-dive-into-mcp-apps, got %q", reloaded.Slug)
	}
	if filepath.Base(reloaded.FolderPath) != "deep-dive-into-mcp-apps.ghostwriter" {
		t.Fatalf("expected renamed folder deep-dive-into-mcp-apps.ghostwriter, got %q", reloaded.FolderPath)
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("expected old folder %q to be renamed away", oldDir)
	}
	if _, err := os.Stat(filepath.Join(reloaded.FolderPath, StoryFileName)); err != nil {
		t.Fatalf("expected story.json in renamed folder: %v", err)
	}

	// Verify story.json on disk is Git-safe (no machine-specific absolute paths persisted).
	rawStory, err := os.ReadFile(filepath.Join(reloaded.FolderPath, StoryFileName))
	if err != nil {
		t.Fatalf("read story.json: %v", err)
	}
	rawStr := string(rawStory)
	for _, forbidden := range []string{`"folderPath"`, `"heroAbsPath"`, `"assetAbsPath"`, reloaded.FolderPath} {
		if strings.Contains(rawStr, forbidden) {
			t.Fatalf("story.json on disk must not contain %q; got:\n%s", forbidden, rawStr)
		}
	}
}

func TestDiscoverSkillsFollowsSymlinks(t *testing.T) {
	tmp := t.TempDir()
	wsDir := filepath.Join(tmp, "ws")
	skillsRoot := filepath.Join(wsDir, "skills")
	targetSkillDir := filepath.Join(tmp, "external-skill")
	if err := os.MkdirAll(skillsRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(targetSkillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	skillMD := "---\nname: symlinked-skill\ndescription: A skill linked via symlink\n---\n# Symlinked Skill\n"
	if err := os.WriteFile(filepath.Join(targetSkillDir, "SKILL.md"), []byte(skillMD), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(targetSkillDir, filepath.Join(skillsRoot, "symlinked-skill")); err != nil {
		t.Fatalf("os.Symlink: %v", err)
	}

	stStore, err := NewStore(filepath.Join(tmp, "data"))
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	found := stStore.DiscoverSkills(wsDir)
	matched := false
	for _, sk := range found {
		if sk.Name == "symlinked-skill" && sk.Source == "workspace" && sk.Path != "" {
			matched = true
			break
		}
	}
	if !matched {
		t.Fatalf("expected symlinked-skill to be discovered via symlink, got: %+v", found)
	}
}

func TestMaterialiseInheritsAnchoredClusterTimelineAndDeduplicatesTasks(t *testing.T) {
	tmp := t.TempDir()
	wsDir := filepath.Join(tmp, "ws")
	stStore, err := NewStore(filepath.Join(tmp, "data"))
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	st, err := stStore.CreateStory(wsDir, "Cluster Story", "Testing anchored clusters")
	if err != nil {
		t.Fatalf("CreateStory: %v", err)
	}
	st.Clusters = []Cluster{
		{ID: "cl-1", Title: "Act I", TimelineID: "main", TimelineT: 25},
	}
	st.Nodes = []Node{
		{ID: "n-member", Kind: KindNote, Title: "Cluster Beat", ClusterID: "cl-1", TimelineID: "", TimelineT: 50},
		{ID: "n-float", Kind: KindNote, Title: "Truly Floating", TimelineID: "", TimelineT: 50},
		{ID: "t-pending", Kind: KindTask, Title: "Pending Task", TimelineID: "main", TimelineT: 30},
		{ID: "t-done", Kind: KindTask, Title: "Done Task", Tags: []string{"task-done"}, TimelineID: "main", TimelineT: 10},
	}
	if err := stStore.SaveStory(st); err != nil {
		t.Fatalf("SaveStory: %v", err)
	}

	manifest, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "blog_post"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest: %v", err)
	}
	if manifest.StorySlug != "cluster-story" {
		t.Fatalf("expected StorySlug=cluster-story, got %q", manifest.StorySlug)
	}
	if len(manifest.PendingTasks) != 1 || manifest.PendingTasks[0].ID != "t-pending" {
		t.Fatalf("expected 1 pending task (t-pending), got %+v", manifest.PendingTasks)
	}
	if len(manifest.FloatingNodes) != 1 || manifest.FloatingNodes[0].ID != "n-float" {
		t.Fatalf("expected only n-float in FloatingNodes, got %+v", manifest.FloatingNodes)
	}
	if len(manifest.Timelines) != 1 || len(manifest.Timelines[0].Nodes) != 1 {
		t.Fatalf("expected 1 node on main timeline (n-member only, no duplicated tasks), got %+v", manifest.Timelines)
	}
	if got := manifest.Timelines[0].Nodes[0]; got.ID != "n-member" || got.TimelineT != 25 {
		t.Fatalf("expected n-member to inherit cluster timelineT=25, got %+v", got)
	}
}

func TestStorePathContainmentBlocksUnsafePaths(t *testing.T) {
	tmp := t.TempDir()
	stStore, err := NewStore(filepath.Join(tmp, "data"))
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatalf("UserHomeDir: %v", err)
	}
	unsafePaths := []string{
		"/etc/evil.ghostwriter",
		filepath.Join(home, ".ssh", "evil.ghostwriter"),
	}

	for _, bad := range unsafePaths {
		st := &Story{
			Version:    1,
			ID:         "story-bad",
			Title:      "Bad Story",
			Slug:       "bad-story",
			FolderPath: bad,
		}
		if err := stStore.SaveStory(st); err == nil {
			t.Fatalf("SaveStory(%q): expected error for blocked path, got nil", bad)
		}
		if _, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "blog_post"}); err == nil {
			t.Fatalf("WriteMaterialiseManifest(%q): expected error for blocked path, got nil", bad)
		}
	}
}
