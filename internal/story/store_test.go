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
	st.Skills = []string{"plain-english", "my-voice"}
	manifest, manifestPath, err := stStore.WriteMaterialiseManifest(reloaded, MaterialiseRequest{
		TargetFormat: "blog_post",
		Instructions: "Keep it witty.",
		Skills:       st.Skills,
		WorkspaceDir: wsDir,
	})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest: %v", err)
	}
	if len(manifest.Skills) != 2 || manifest.Skills[0] != "plain-english" {
		t.Fatalf("expected skills in manifest, got %+v", manifest.Skills)
	}
	if len(manifest.ResolvedSkills) != 2 || CanonicalPath(manifest.ResolvedSkills[0].Path) != CanonicalPath(wsSkillFile) {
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

	// Verify checkpoint recording and restore (rewind).
	cp1, err := stStore.RecordCheckpoint(reloaded, "manual", "user", "First milestone", true)
	if err != nil {
		t.Fatalf("RecordCheckpoint: %v", err)
	}
	reloaded.Nodes = append(reloaded.Nodes, Node{ID: "temp-node", Kind: KindNote, Title: "Temporary"})
	if err := stStore.SaveStory(reloaded); err != nil {
		t.Fatalf("SaveStory after extra node: %v", err)
	}
	restored, _, err := stStore.RestoreCheckpoint(st.FolderPath, cp1.ID)
	if err != nil {
		t.Fatalf("RestoreCheckpoint: %v", err)
	}
	if len(restored.Nodes) != 3 {
		t.Fatalf("expected 3 nodes after restore, got %d", len(restored.Nodes))
	}
	cps, err := stStore.ListCheckpoints(st.FolderPath)
	if err != nil || len(cps) < 3 {
		t.Fatalf("expected >= 3 checkpoints (initial, manual, before rewind, restore), got %d err=%v", len(cps), err)
	}

	// Verify pending task nodes are batched into materialise.json while done tasks are excluded.
	restored.Nodes = append(restored.Nodes,
		Node{ID: "t1", Kind: KindTask, Title: "Summarise group", Body: "Replace cluster cards with one summary", TimelineID: "main", TimelineT: 40},
		Node{ID: "t2", Kind: KindTask, Title: "Already done", Body: "Split intro", Tags: []string{"task-done"}, TimelineID: "main", TimelineT: 10},
	)
	manifest2, _, err := stStore.WriteMaterialiseManifest(restored, MaterialiseRequest{TargetFormat: "blog_post"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest with tasks: %v", err)
	}
	if len(manifest2.PendingTasks) != 1 || manifest2.PendingTasks[0].ID != "t1" {
		t.Fatalf("expected 1 pending task (t1), got %+v", manifest2.PendingTasks)
	}

	// Verify renaming a story title updates both its slug and *.ghostwriter folder on disk.
	oldDir := restored.FolderPath
	restored.Title = "Deep Dive into MCP Apps"
	if err := stStore.SaveStory(restored); err != nil {
		t.Fatalf("SaveStory rename: %v", err)
	}
	if restored.Slug != "deep-dive-into-mcp-apps" {
		t.Fatalf("expected slug deep-dive-into-mcp-apps, got %q", restored.Slug)
	}
	if filepath.Base(restored.FolderPath) != "deep-dive-into-mcp-apps.ghostwriter" {
		t.Fatalf("expected renamed folder deep-dive-into-mcp-apps.ghostwriter, got %q", restored.FolderPath)
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("expected old folder %q to be renamed away", oldDir)
	}
	if _, err := os.Stat(filepath.Join(restored.FolderPath, StoryFileName)); err != nil {
		t.Fatalf("expected story.json in renamed folder: %v", err)
	}

	// Verify story.json on disk is Git-safe (no machine-specific absolute paths persisted).
	rawStory, err := os.ReadFile(filepath.Join(restored.FolderPath, StoryFileName))
	if err != nil {
		t.Fatalf("read story.json: %v", err)
	}
	rawStr := string(rawStory)
	for _, forbidden := range []string{`"folderPath"`, `"heroAbsPath"`, `"assetAbsPath"`, restored.FolderPath} {
		if strings.Contains(rawStr, forbidden) {
			t.Fatalf("story.json on disk must not contain %q; got:\n%s", forbidden, rawStr)
		}
	}
}
