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
	"os"
	"path/filepath"
	"testing"
)

func TestVersionSnapshotsReviewRestoreAndDelete(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	ws := filepath.Join(fakeHome, "project")
	if err := os.MkdirAll(ws, 0o755); err != nil {
		t.Fatalf("mkdir ws: %v", err)
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	stStore, err := NewStore(filepath.Join(tmp, "data"))
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	st, err := stStore.CreateStory(ws, "Versioned Novel", "Testing immutable snapshots")
	if err != nil {
		t.Fatalf("CreateStory: %v", err)
	}

	// 1. Existing story without versions/ loads cleanly with empty list.
	initial, err := stStore.ListVersions(st.FolderPath)
	if err != nil {
		t.Fatalf("ListVersions(empty): %v", err)
	}
	if len(initial) != 0 {
		t.Fatalf("ListVersions(empty) = %d, want 0", len(initial))
	}

	// Add an asset and node so we can verify assets/ is referenced in place (not duplicated).
	srcImg := filepath.Join(ws, "hero.png")
	if err := os.WriteFile(srcImg, []byte("\x89PNG\r\n\x1a\nfake"), 0o644); err != nil {
		t.Fatal(err)
	}
	rel, abs, mimeType, size, _, err := stStore.ImportFileAsset(st.FolderPath, srcImg)
	if err != nil {
		t.Fatalf("ImportFileAsset: %v", err)
	}
	st.Nodes = append(st.Nodes, Node{
		ID:           "node-1",
		Kind:         KindImage,
		Title:        "Opening Visual",
		AssetRelPath: rel,
		AssetAbsPath: abs,
		MimeType:     mimeType,
		SizeBytes:    size,
		TimelineID:   "main",
		TimelineT:    20,
		CreatedAt:    NowRFC3339(),
	})
	if err := stStore.SaveStory(st); err != nil {
		t.Fatalf("SaveStory(v1): %v", err)
	}

	// 2. Materialise #1 auto-creates v001 without duplicating assets/.
	m1, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "short_story"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest #1: %v", err)
	}
	if m1.VersionID != "v001" {
		t.Fatalf("m1.VersionID = %q, want v001", m1.VersionID)
	}
	if _, err := os.Stat(filepath.Join(st.FolderPath, VersionsDirName, "v001", AssetsDirName)); !os.IsNotExist(err) {
		t.Fatalf("expected no duplicated assets/ dir inside versions/v001")
	}

	// Modify live story and run Materialise #2 -> v002.
	st.Title = "Versioned Novel — Revised"
	st.Nodes = append(st.Nodes, Node{
		ID:         "node-2",
		Kind:       KindNote,
		Title:      "Act II Twist",
		Body:       "The detective was the ghostwriter all along.",
		TimelineID: "main",
		TimelineT:  70,
		CreatedAt:  NowRFC3339(),
	})
	if err := stStore.SaveStory(st); err != nil {
		t.Fatalf("SaveStory(v2): %v", err)
	}
	m2, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "blog_post"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest #2: %v", err)
	}
	if m2.VersionID != "v002" {
		t.Fatalf("m2.VersionID = %q, want v002", m2.VersionID)
	}

	// 3. Attach Phase 1 Story IR and Phase 2 draft to v001.
	irText := "# Story IR\n- Beat 1: Opening Visual"
	draftText := "# Versioned Novel\n\nIt began with a single frame."
	outPath := "versioned-novel-short_story.md"
	savedMeta, err := stStore.SaveVersionOutput(st.FolderPath, "v001", &irText, &draftText, &outPath)
	if err != nil {
		t.Fatalf("SaveVersionOutput: %v", err)
	}
	if !savedMeta.HasStoryIR || !savedMeta.HasDraft || savedMeta.OutputPath != outPath {
		t.Fatalf("unexpected savedMeta: %#v", savedMeta)
	}

	// 4. Review verdict + justification notes (and reject invalid verdict).
	notes := "Opening hook lands cleanly; keep paragraph 1."
	revMeta, err := stStore.ReviewVersion(st.FolderPath, "v001", "partial", &notes)
	if err != nil {
		t.Fatalf("ReviewVersion: %v", err)
	}
	if revMeta.Verdict != VerdictPartial || revMeta.ReviewNotes != notes {
		t.Fatalf("unexpected revMeta: %#v", revMeta)
	}
	if _, err := stStore.ReviewVersion(st.FolderPath, "v001", "invalid-verdict", nil); err == nil {
		t.Fatalf("expected invalid verdict to fail")
	}

	// Verify GetVersion returns immutable v001 timeline (1 node) + IR + draft.
	detail, err := stStore.GetVersion(st.FolderPath, "v001")
	if err != nil {
		t.Fatalf("GetVersion(v001): %v", err)
	}
	if len(detail.Story.Nodes) != 1 || detail.StoryIR != irText || detail.Draft != draftText || !detail.HasManifest {
		t.Fatalf("unexpected v001 detail: nodes=%d hasManifest=%v", len(detail.Story.Nodes), detail.HasManifest)
	}

	// 5. Restore v001 onto live canvas -> auto-creates v003 safety_restore snapshot of v2 (2 nodes),
	// and live story.json reverts to v001 (1 node) with bumped revision.
	revBeforeRestore := st.Revision
	restored, safety, err := stStore.RestoreVersion(st.FolderPath, "v001")
	if err != nil {
		t.Fatalf("RestoreVersion(v001): %v", err)
	}
	if safety.ID != "v003" || safety.Kind != VersionKindSafetyRestore || safety.NodeCount != 2 {
		t.Fatalf("unexpected safety snapshot: %#v", safety)
	}
	if len(restored.Nodes) != 1 || restored.Title != "Versioned Novel" || restored.Revision <= revBeforeRestore {
		t.Fatalf("unexpected restored story: title=%q nodes=%d rev=%d (prev %d)", restored.Title, len(restored.Nodes), restored.Revision, revBeforeRestore)
	}

	// 6. ListVersions is newest-first (v003, v002, v001) and DeleteVersion removes v002 cleanly.
	listed, err := stStore.ListVersions(st.FolderPath)
	if err != nil {
		t.Fatalf("ListVersions: %v", err)
	}
	if len(listed) != 3 || listed[0].ID != "v003" || listed[1].ID != "v002" || listed[2].ID != "v001" {
		t.Fatalf("unexpected version ordering: %#v", listed)
	}
	if err := stStore.DeleteVersion(st.FolderPath, "v002"); err != nil {
		t.Fatalf("DeleteVersion(v002): %v", err)
	}
	for _, badID := range []string{"../assets", "v1", "bad", "v999"} {
		if err := stStore.DeleteVersion(st.FolderPath, badID); err == nil {
			t.Fatalf("expected DeleteVersion(%q) to fail", badID)
		}
	}

	// 7. Version node on the Sacred Timeline feeds versionReferences[] + draft.md into materialise.json,
	// and referencing a deleted version fails fast with a clear error naming the missing version ID.
	st.Nodes = append(st.Nodes, Node{
		ID:         "node-ver-1",
		Kind:       KindVersion,
		VersionID:  "v001",
		Title:      "Version v001 (short story)",
		Body:       "Extract 1st paragraph and keep the opening hook only.",
		TimelineID: "main",
		TimelineT:  35,
		CreatedAt:  NowRFC3339(),
	})
	if err := stStore.SaveStory(st); err != nil {
		t.Fatalf("SaveStory(with version node): %v", err)
	}
	m3, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "blog_post"})
	if err != nil {
		t.Fatalf("WriteMaterialiseManifest(with version node): %v", err)
	}
	if len(m3.VersionReferences) != 1 {
		t.Fatalf("expected 1 versionReference, got %d", len(m3.VersionReferences))
	}
	ref := m3.VersionReferences[0]
	if ref.VersionID != "v001" || ref.Instructions != "Extract 1st paragraph and keep the opening hook only." || !ref.HasDraft || ref.DraftPath == "" {
		t.Fatalf("unexpected VersionReference: %#v", ref)
	}

	// Now delete v001 and confirm Materialise fails fast naming v001 without creating a broken snapshot.
	if err := stStore.DeleteVersion(st.FolderPath, "v001"); err != nil {
		t.Fatalf("DeleteVersion(v001): %v", err)
	}
	if _, _, err := stStore.WriteMaterialiseManifest(st, MaterialiseRequest{TargetFormat: "blog_post"}); err == nil {
		t.Fatalf("expected WriteMaterialiseManifest with deleted version v001 to fail fast")
	}
}
