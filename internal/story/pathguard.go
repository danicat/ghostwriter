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
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

var blockedSystemPrefixes = []string{
	"/etc",
	"/private/etc",
	"/var/db",
	"/private/var/db",
	"/System",
	"/usr",
	"/bin",
	"/sbin",
	"/dev",
	"/proc",
	"/sys",
	"/Library/Keychains",
}

var blockedCredentialSegments = map[string]bool{
	".ssh":             true,
	".gnupg":           true,
	".aws":             true,
	".kube":            true,
	".docker":          true,
	".azure":           true,
	".gcp":             true,
	".git-credentials": true,
	".netrc":           true,
	".npmrc":           true,
	"keychains":        true,
}

// ResolveDeepestAncestor resolves symlinks on target or, if target does not yet exist,
// on the deepest existing ancestor directory and appends the remaining clean segments.
func ResolveDeepestAncestor(p string) (string, error) {
	if strings.ContainsRune(p, '\x00') {
		return "", errors.New("path contains null byte")
	}
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return "", errors.New("path is empty")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("resolve absolute path: %w", err)
	}
	abs = filepath.Clean(abs)

	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return filepath.Clean(resolved), nil
	}

	// Walk up until we find an existing ancestor, resolve symlinks on it, then re-join tail.
	var tail []string
	cur := abs
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return abs, nil
		}
		tail = append([]string{filepath.Base(cur)}, tail...)
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := append([]string{filepath.Clean(resolved)}, tail...)
			return filepath.Clean(filepath.Join(parts...)), nil
		}
	}
}

// DefaultAllowedRoots returns explicit safe root directories for local path operations,
// always including the user's home directory, ~/.gemini/antigravity/worktrees, and temp dirs.
func DefaultAllowedRoots(extraRoots ...string) []string {
	var roots []string
	add := func(dir string) {
		if strings.TrimSpace(dir) == "" {
			return
		}
		if resolved, err := ResolveDeepestAncestor(dir); err == nil && resolved != "" {
			roots = append(roots, resolved)
		}
	}
	for _, r := range extraRoots {
		add(r)
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		add(home)
		add(filepath.Join(home, ".gemini", "antigravity", "worktrees"))
	}
	if tmp := os.TempDir(); tmp != "" {
		add(tmp)
	}
	return roots
}

// ValidateLocalPath verifies that target has no null bytes, resolves deepest-ancestor symlinks,
// is not inside blocked OS system or credential directories, and is contained within allowedRoots.
// Never pass empty allowedRoots; callers should pass explicit roots or DefaultAllowedRoots().
func ValidateLocalPath(target string, allowedRoots []string) (string, error) {
	if len(allowedRoots) == 0 {
		return "", errors.New("explicit allowed root directory is required")
	}
	if strings.ContainsRune(target, '\x00') {
		return "", errors.New("invalid path: contains null byte")
	}
	resolved, err := ResolveDeepestAncestor(target)
	if err != nil {
		return "", err
	}

	if err := checkBlockedLocations(resolved); err != nil {
		return "", err
	}

	for _, root := range allowedRoots {
		cRoot, err := ResolveDeepestAncestor(root)
		if err != nil || cRoot == "" {
			continue
		}
		if isStrictlyWithin(resolved, cRoot) {
			return resolved, nil
		}
	}
	return "", fmt.Errorf("path %q is outside allowed workspace roots", resolved)
}

// ValidateRelativeChild ensures relPath is a clean relative path with no null bytes,
// leading slash, or '..' traversal, and resolves inside rootDir without symlink escape.
func ValidateRelativeChild(rootDir, relPath string) (string, error) {
	if strings.ContainsRune(relPath, '\x00') {
		return "", errors.New("invalid relative path: contains null byte")
	}
	if strings.TrimSpace(relPath) == "" {
		return "", errors.New("relative path is required")
	}
	if filepath.IsAbs(relPath) {
		return "", fmt.Errorf("target path %q must be relative", relPath)
	}
	cleaned := filepath.Clean(relPath)
	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path traversal is not allowed: %q", relPath)
	}
	joined := filepath.Join(rootDir, cleaned)
	return ValidateLocalPath(joined, []string{rootDir})
}

func checkBlockedLocations(resolved string) error {
	clean := filepath.Clean(resolved)
	for _, sysDir := range blockedSystemPrefixes {
		if isStrictlyWithin(clean, sysDir) {
			return fmt.Errorf("access to system directory %q is blocked", sysDir)
		}
	}

	parts := strings.Split(clean, string(filepath.Separator))
	for i, seg := range parts {
		lower := strings.ToLower(seg)
		if blockedCredentialSegments[lower] {
			return fmt.Errorf("access to credential path segment %q is blocked", seg)
		}
		if lower == ".config" && i+1 < len(parts) && strings.ToLower(parts[i+1]) == "gcloud" {
			return errors.New("access to credential directory .config/gcloud is blocked")
		}
	}
	return nil
}

func isStrictlyWithin(target, base string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}
