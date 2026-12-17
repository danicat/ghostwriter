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
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// WorkspaceInfo describes the resolved project or git worktree context.
type WorkspaceInfo struct {
	RootDir    string `json:"rootDir,omitempty"`
	IsWorktree bool   `json:"isWorktree,omitempty"`
	MainRepo   string `json:"mainRepo,omitempty"`
	Branch     string `json:"branch,omitempty"`
	ScopeKey   string `json:"scopeKey"`
	Label      string `json:"label"`
}

// CanonicalPath resolves a filesystem path to a clean, absolute, symlink-resolved path.
func CanonicalPath(p string) string {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "file://") {
		if u, err := url.Parse(trimmed); err == nil && u.Path != "" {
			trimmed = u.Path
		}
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return filepath.Clean(trimmed)
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return filepath.Clean(resolved)
	}
	return filepath.Clean(abs)
}

// IsWithinDir reports whether target is equal to or nested inside baseDir.
func IsWithinDir(target, baseDir string) bool {
	cTarget := CanonicalPath(target)
	cBase := CanonicalPath(baseDir)
	if cTarget == "" || cBase == "" {
		return false
	}
	rel, err := filepath.Rel(cBase, cTarget)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

// ResolveWorkspace inspects dir to detect normal projects, git worktrees, or unassigned state.
func ResolveWorkspace(dir string) WorkspaceInfo {
	canon := CanonicalPath(dir)
	if canon == "" {
		return WorkspaceInfo{
			ScopeKey: "",
			Label:    "No project folder selected",
		}
	}
	info, err := os.Stat(canon)
	if err != nil || !info.IsDir() {
		return WorkspaceInfo{
			ScopeKey: "",
			Label:    "No project folder selected",
		}
	}

	ws := WorkspaceInfo{
		RootDir:  canon,
		ScopeKey: canon,
		Label:    filepath.Base(canon),
	}

	// Walk upward to detect git repository or git worktree metadata.
	cur := canon
	for {
		dotGit := filepath.Join(cur, ".git")
		fi, err := os.Stat(dotGit)
		if err == nil {
			if fi.IsDir() {
				ws.Branch = readGitBranch(filepath.Join(dotGit, "HEAD"))
				if ws.Branch != "" {
					ws.Label = fmt.Sprintf("%s (%s)", filepath.Base(canon), ws.Branch)
				}
			} else {
				// Git worktree: .git is a text file pointing to gitdir: <path>
				if gitDir := parseGitDirFile(dotGit, cur); gitDir != "" {
					ws.IsWorktree = true
					ws.Branch = readGitBranch(filepath.Join(gitDir, "HEAD"))
					if mainRepo := resolveWorktreeMainRepo(gitDir); mainRepo != "" && mainRepo != canon {
						ws.MainRepo = mainRepo
					}
					if ws.Branch != "" {
						ws.Label = fmt.Sprintf("%s (worktree: %s)", filepath.Base(canon), ws.Branch)
					} else {
						ws.Label = fmt.Sprintf("%s (worktree)", filepath.Base(canon))
					}
				}
			}
			break
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}

	return ws
}

func parseGitDirFile(dotGitFile, baseDir string) string {
	raw, err := os.ReadFile(dotGitFile)
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "gitdir:") {
			target := strings.TrimSpace(strings.TrimPrefix(line, "gitdir:"))
			if target == "" {
				return ""
			}
			if !filepath.IsAbs(target) {
				target = filepath.Join(baseDir, target)
			}
			return CanonicalPath(target)
		}
	}
	return ""
}

func resolveWorktreeMainRepo(gitDir string) string {
	commonRaw, err := os.ReadFile(filepath.Join(gitDir, "commondir"))
	if err == nil {
		commonRel := strings.TrimSpace(string(commonRaw))
		if commonRel != "" {
			commonDir := commonRel
			if !filepath.IsAbs(commonDir) {
				commonDir = filepath.Join(gitDir, commonDir)
			}
			commonDir = CanonicalPath(commonDir)
			if filepath.Base(commonDir) == ".git" {
				return filepath.Dir(commonDir)
			}
		}
	}
	// Fallback structural check: <main>/.git/worktrees/<name>
	parent := filepath.Dir(gitDir)
	if filepath.Base(parent) == "worktrees" {
		gitCommon := filepath.Dir(parent)
		if filepath.Base(gitCommon) == ".git" {
			return filepath.Dir(gitCommon)
		}
	}
	return ""
}

func readGitBranch(headPath string) string {
	raw, err := os.ReadFile(headPath)
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(string(raw))
	if strings.HasPrefix(line, "ref: refs/heads/") {
		b := strings.TrimPrefix(line, "ref: refs/heads/")
		if strings.HasPrefix(b, ".") {
			return ""
		}
		return b
	}
	if len(line) >= 7 {
		return line[:7]
	}
	return ""
}
