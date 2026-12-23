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
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=Test User",
		"GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=Test User",
		"GIT_COMMITTER_EMAIL=test@example.com",
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v in %s failed: %v\n%s", args, dir, err, string(out))
	}
}

func TestResolveWorkspaceAndWorktree(t *testing.T) {
	// 1. Non-project window -> no silent __library__ fallback
	emptyWS := ResolveWorkspace("")
	if emptyWS.ScopeKey != "" || emptyWS.RootDir != "" {
		t.Fatalf("expected unassigned workspace for empty dir, got %+v", emptyWS)
	}

	tmp := t.TempDir()
	mainRepo := filepath.Join(tmp, "my-app")
	wtDir := filepath.Join(tmp, "my-app-wt")

	if err := os.MkdirAll(mainRepo, 0o755); err != nil {
		t.Fatalf("mkdir mainRepo: %v", err)
	}
	runGit(t, mainRepo, "init", "-b", "main")
	if err := os.WriteFile(filepath.Join(mainRepo, "README.md"), []byte("# demo\n"), 0o644); err != nil {
		t.Fatalf("write README: %v", err)
	}
	runGit(t, mainRepo, "add", "README.md")
	runGit(t, mainRepo, "commit", "-m", "initial")
	runGit(t, mainRepo, "worktree", "add", "-b", "feat/demo", wtDir)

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

	// 5. Primary & worktree labels include branch info; non-existent or file paths return unassigned.
	if mainWS.Label != "my-app (main)" {
		t.Fatalf("mainWS.Label = %q, want %q", mainWS.Label, "my-app (main)")
	}
	if wtWS.Label != "my-app-wt (worktree: feat/demo)" {
		t.Fatalf("wtWS.Label = %q, want %q", wtWS.Label, "my-app-wt (worktree: feat/demo)")
	}
	if missingWS := ResolveWorkspace(filepath.Join(tmp, "does-not-exist")); missingWS.ScopeKey != "" {
		t.Fatalf("expected unassigned workspace for missing dir, got %+v", missingWS)
	}
	if fileWS := ResolveWorkspace(filepath.Join(mainRepo, "README.md")); fileWS.ScopeKey != "" {
		t.Fatalf("expected unassigned workspace for regular file, got %+v", fileWS)
	}
}

func TestCanonicalPathAndIsWithinDir(t *testing.T) {
	tmp := t.TempDir()
	base := filepath.Join(tmp, "app")
	nested := filepath.Join(base, "sub", "story.ghostwriter")
	sibling := filepath.Join(tmp, "app2")
	for _, d := range []string{nested, sibling} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}

	if got := CanonicalPath("   "); got != "" {
		t.Fatalf("CanonicalPath(whitespace) = %q, want empty", got)
	}
	// file:// URI unwrapping (RFC 8089: file:///C:/... on Windows, file:///... on Unix)
	slashed := filepath.ToSlash(base)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	fileURI := "file://" + slashed
	if got := CanonicalPath(fileURI); got != CanonicalPath(base) {
		t.Fatalf("CanonicalPath(%q) = %q, want %q", fileURI, got, CanonicalPath(base))
	}

	// IsWithinDir containment checks (including sibling prefix attack /tmp/app2 vs /tmp/app)
	if IsWithinDir("", base) || IsWithinDir(base, "") {
		t.Fatalf("IsWithinDir with empty path must be false")
	}
	if !IsWithinDir(base, base) {
		t.Fatalf("IsWithinDir(base, base) = false, want true")
	}
	if !IsWithinDir(nested, base) {
		t.Fatalf("IsWithinDir(nested, base) = false, want true")
	}
	if IsWithinDir(sibling, base) {
		t.Fatalf("IsWithinDir(sibling prefix %q, %q) = true, want false", sibling, base)
	}
	if IsWithinDir(tmp, base) {
		t.Fatalf("IsWithinDir(parent, child) = true, want false")
	}
}
