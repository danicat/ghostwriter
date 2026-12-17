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

func TestResolveWorkspaceAndWorktree(t *testing.T) {
	// 1. Non-project window -> no silent __library__ fallback
	emptyWS := ResolveWorkspace("")
	if emptyWS.ScopeKey != "" || emptyWS.RootDir != "" {
		t.Fatalf("expected unassigned workspace for empty dir, got %+v", emptyWS)
	}

	tmp := t.TempDir()
	mainRepo := filepath.Join(tmp, "my-app")
	wtDir := filepath.Join(tmp, "my-app-wt")
	gitCommon := filepath.Join(mainRepo, ".git")
	wtGitDir := filepath.Join(gitCommon, "worktrees", "feat-demo")

	if err := os.MkdirAll(wtGitDir, 0o755); err != nil {
		t.Fatalf("mkdir worktrees: %v", err)
	}
	if err := os.MkdirAll(wtDir, 0o755); err != nil {
		t.Fatalf("mkdir wtDir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(gitCommon, "HEAD"), []byte("ref: refs/heads/main\n"), 0o644); err != nil {
		t.Fatalf("write main HEAD: %v", err)
	}
	if err := os.WriteFile(filepath.Join(wtGitDir, "HEAD"), []byte("ref: refs/heads/feat/demo\n"), 0o644); err != nil {
		t.Fatalf("write wt HEAD: %v", err)
	}
	if err := os.WriteFile(filepath.Join(wtGitDir, "commondir"), []byte("../..\n"), 0o644); err != nil {
		t.Fatalf("write commondir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(wtDir, ".git"), []byte("gitdir: "+wtGitDir+"\n"), 0o644); err != nil {
		t.Fatalf("write wt .git file: %v", err)
	}

	// 2. Normal main repo checkout
	mainWS := ResolveWorkspace(mainRepo)
	if mainWS.IsWorktree {
		t.Fatalf("expected main repo IsWorktree=false, got %+v", mainWS)
	}
	if mainWS.Branch != "main" {
		t.Fatalf("expected branch main, got %q", mainWS.Branch)
	}

	// 3. Worktree checkout
	wtWS := ResolveWorkspace(wtDir)
	if !wtWS.IsWorktree {
		t.Fatalf("expected worktree IsWorktree=true, got %+v", wtWS)
	}
	if wtWS.Branch != "feat/demo" {
		t.Fatalf("expected branch feat/demo, got %q", wtWS.Branch)
	}
	if wtWS.MainRepo != mainWS.RootDir {
		t.Fatalf("expected MainRepo=%q, got %q", mainWS.RootDir, wtWS.MainRepo)
	}
	if wtWS.ScopeKey == mainWS.ScopeKey {
		t.Fatalf("worktree and main repo must have distinct ScopeKey")
	}

	// 4. ListStories scopes stories across worktree, main-repo, and recent project index
	stStore, err := NewStore(filepath.Join(tmp, "plugin-data"))
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	if _, err := stStore.CreateStory("", "Should Fail", ""); err == nil {
		t.Fatalf("expected CreateStory with empty baseDir to fail fast")
	}
	otherProject := filepath.Join(tmp, "other-blog")
	if err := os.MkdirAll(otherProject, 0o755); err != nil {
		t.Fatalf("mkdir otherProject: %v", err)
	}
	if _, err := stStore.CreateStory(mainRepo, "Main Story", ""); err != nil {
		t.Fatalf("create main story: %v", err)
	}
	if _, err := stStore.CreateStory(wtDir, "Worktree Story", ""); err != nil {
		t.Fatalf("create wt story: %v", err)
	}
	otherSt, err := stStore.CreateStory(otherProject, "Other Project Story", "")
	if err != nil {
		t.Fatalf("create other story: %v", err)
	}
	_ = otherSt

	listed, err := stStore.ListStories(wtDir)
	if err != nil {
		t.Fatalf("ListStories: %v", err)
	}
	if len(listed) != 1 || listed[0].Title != "Worktree Story" || listed[0].Scope != "worktree" {
		t.Fatalf("expected single-worktree pinning (only Worktree Story), got %+v", listed)
	}

	unselected, err := stStore.ListStories("")
	if err != nil {
		t.Fatalf("ListStories empty: %v", err)
	}
	if len(unselected) != 0 {
		t.Fatalf("expected 0 stories when no workspace is selected (no cross-workspace leak), got %+v", unselected)
	}
}
