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
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/danicat/mcp-app-kit/pathguard"
	"github.com/danicat/mcp-app-kit/worktree"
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
			p := u.Path
			if len(p) >= 3 && p[0] == '/' && p[2] == ':' {
				p = p[1:]
			}
			trimmed = filepath.FromSlash(p)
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
	return pathguard.EnsureConfined([]string{cBase}, cTarget) == nil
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

	if wtInfo, err := worktree.Detect(context.Background(), canon); err == nil {
		ws.Branch = wtInfo.Branch
		switch wtInfo.Kind {
		case worktree.KindPrimary:
			if ws.Branch != "" {
				ws.Label = fmt.Sprintf("%s (%s)", filepath.Base(canon), ws.Branch)
			}
		case worktree.KindLinked:
			ws.IsWorktree = true
			if repoKey := worktree.RepoKey(wtInfo); repoKey != "" && filepath.Base(repoKey) == ".git" {
				if mainRepo := filepath.Dir(repoKey); mainRepo != "" && mainRepo != canon {
					ws.MainRepo = mainRepo
				}
			}
			if ws.Branch != "" {
				ws.Label = fmt.Sprintf("%s (worktree: %s)", filepath.Base(canon), ws.Branch)
			} else {
				ws.Label = fmt.Sprintf("%s (worktree)", filepath.Base(canon))
			}
		}
	}

	return ws
}
