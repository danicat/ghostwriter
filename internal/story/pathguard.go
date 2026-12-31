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
	"sync"

	"github.com/danicat/mcp-app-kit/pathguard"
)

var (
	guardCacheMu sync.Mutex
	guardCache   = map[string]*pathguard.Guard{}
)

func cachedGuard(absRoots []string) (*pathguard.Guard, error) {
	pluginRoot := strings.TrimSpace(os.Getenv("PLUGIN_ROOT"))
	key := pluginRoot + "\x00" + strings.Join(absRoots, "\x00")

	guardCacheMu.Lock()
	if g, ok := guardCache[key]; ok {
		guardCacheMu.Unlock()
		return g, nil
	}
	guardCacheMu.Unlock()

	g, err := pathguard.New(pathguard.Config{
		ExtraAllowedRoots: absRoots,
		PluginRoot:        pluginRoot,
	})
	if err != nil {
		return nil, err
	}

	guardCacheMu.Lock()
	if len(guardCache) >= 32 {
		clear(guardCache)
	}
	guardCache[key] = g
	guardCacheMu.Unlock()
	return g, nil
}

// DefaultAllowedRoots returns explicit safe root directories for local path operations,
// always including the user's home directory, ~/.gemini/antigravity/worktrees, and temp dirs.
func DefaultAllowedRoots(extraRoots ...string) []string {
	var roots []string
	add := func(dir string) {
		trimmed := strings.TrimSpace(dir)
		if trimmed == "" {
			return
		}
		abs, err := filepath.Abs(trimmed)
		if err != nil {
			return
		}
		roots = append(roots, filepath.Clean(abs))
	}
	for _, r := range extraRoots {
		add(r)
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		add(home)
		add(filepath.Join(home, ".gemini", "antigravity", "worktrees"))
	}
	if dataDir := strings.TrimSpace(os.Getenv("PLUGIN_DATA")); dataDir != "" {
		add(dataDir)
	}
	if tmp := os.TempDir(); tmp != "" {
		add(tmp)
	}
	return roots
}

func validateLocalPath(rawPath string, allowedRoots []string, forWrite bool) (string, error) {
	if len(allowedRoots) == 0 {
		return "", errors.New("explicit allowed root directory is required")
	}
	if strings.ContainsRune(rawPath, '\x00') {
		return "", errors.New("invalid path: contains null byte")
	}
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return "", errors.New("path is empty")
	}
	absTarget, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("resolve absolute path: %w", err)
	}

	type rootPair struct {
		raw      string
		resolved string
	}
	var pairs []rootPair
	var absRoots []string
	for _, r := range allowedRoots {
		r = strings.TrimSpace(r)
		if r == "" {
			continue
		}
		if ar, err := filepath.Abs(r); err == nil {
			rawClean := filepath.Clean(ar)
			resolvedClean := rawClean
			if resolved, err := filepath.EvalSymlinks(rawClean); err == nil {
				resolvedClean = filepath.Clean(resolved)
			}
			pairs = append(pairs, rootPair{raw: rawClean, resolved: resolvedClean})
			absRoots = append(absRoots, resolvedClean)
		}
	}
	if len(absRoots) == 0 {
		return "", errors.New("explicit allowed root directory is required")
	}

	if err := pathguard.EnsureConfined(absRoots, absTarget); err != nil {
		return "", err
	}

	guard, err := cachedGuard(absRoots)
	if err != nil {
		return "", err
	}

	evalTarget := absTarget
	if resolved, err := filepath.EvalSymlinks(absTarget); err == nil {
		evalTarget = filepath.Clean(resolved)
	}

	var lastErr error
	for _, pair := range pairs {
		rel, err := filepath.Rel(pair.resolved, evalTarget)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			rel, err = filepath.Rel(pair.raw, absTarget)
			if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				continue
			}
		}
		if rel == "." {
			res, err := guard.ResolveRoot(pair.resolved)
			if err == nil {
				if forWrite {
					if werr := guard.AssertNotPluginRoot(res); werr != nil {
						return "", werr
					}
				}
				return res, nil
			}
			lastErr = err
			continue
		}
		var res string
		if forWrite {
			res, err = guard.ResolveWrite(pair.resolved, rel)
		} else {
			res, err = guard.ResolveRead(pair.resolved, rel)
		}
		if err == nil {
			return res, nil
		}
		lastErr = err
	}
	if lastErr != nil {
		return "", lastErr
	}
	return "", fmt.Errorf("path %q is outside allowed workspace roots", absTarget)
}

// ValidateLocalPath verifies that rawPath is safe to read and contained within allowedRoots.
func ValidateLocalPath(rawPath string, allowedRoots []string) (string, error) {
	return validateLocalPath(rawPath, allowedRoots, false)
}

// ValidateLocalWritePath verifies that rawPath is safe to write, contained within allowedRoots,
// and never targets read-only PLUGIN_ROOT.
func ValidateLocalWritePath(rawPath string, allowedRoots []string) (string, error) {
	return validateLocalPath(rawPath, allowedRoots, true)
}

func validateRelativeChild(baseDir, relPath string, forWrite bool) (string, error) {
	if strings.ContainsRune(relPath, '\x00') {
		return "", errors.New("invalid relative path: contains null byte")
	}
	if strings.TrimSpace(relPath) == "" {
		return "", errors.New("relative path is required")
	}
	absBase, err := filepath.Abs(strings.TrimSpace(baseDir))
	if err != nil {
		return "", fmt.Errorf("resolve base directory: %w", err)
	}
	guard, err := cachedGuard([]string{absBase})
	if err != nil {
		return "", err
	}
	if forWrite {
		return guard.ResolveWrite(absBase, relPath)
	}
	return guard.ResolveRead(absBase, relPath)
}

// ValidateRelativeChild ensures relPath is a clean relative read path inside baseDir without symlink escape.
func ValidateRelativeChild(baseDir, relPath string) (string, error) {
	return validateRelativeChild(baseDir, relPath, false)
}

// ValidateRelativeWriteChild ensures relPath is a clean relative write path inside baseDir
// without symlink escape or PLUGIN_ROOT mutation.
func ValidateRelativeWriteChild(baseDir, relPath string) (string, error) {
	return validateRelativeChild(baseDir, relPath, true)
}

func resolveModeStoryPath(workspace, target string, forWrite bool) (string, error) {
	if strings.ContainsRune(target, '\x00') {
		return "", errors.New("invalid path: contains null byte")
	}
	trimmed := strings.TrimSpace(target)
	if trimmed == "" {
		return "", errors.New("path is empty")
	}
	ws := strings.TrimSpace(workspace)
	if ws != "" {
		candidate := trimmed
		if !filepath.IsAbs(candidate) {
			candidate = filepath.Join(ws, candidate)
		}
		return validateLocalPath(candidate, []string{ws}, forWrite)
	}
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve user home directory: %w", err)
	}
	var roots []string
	if homeDir != "" {
		roots = append(roots, homeDir)
	}
	guard, err := cachedGuard(roots)
	if err != nil {
		return "", err
	}
	if forWrite {
		return guard.ResolveModeWrite("", homeDir, trimmed)
	}
	return guard.ResolveModeRead("", homeDir, trimmed)
}

// ResolveModeStoryRead validates a story or directory read path using mcp-app-kit's
// mode-aware pathguard: confined strictly inside workspace when bound, or under $HOME
// (via ResolveStandaloneRead) when unbound.
func ResolveModeStoryRead(workspace, target string) (string, error) {
	return resolveModeStoryPath(workspace, target, false)
}

// ResolveModeStoryWrite validates a story or directory write path using mcp-app-kit's
// mode-aware pathguard: confined strictly inside workspace when bound, or under $HOME
// (via ResolveStandaloneWrite) when unbound.
func ResolveModeStoryWrite(workspace, target string) (string, error) {
	return resolveModeStoryPath(workspace, target, true)
}

// ResolveHomeDir validates target as an existing directory strictly confined
// inside $HOME using mcp-app-kit's pathguard.Guard.ResolveHomeDir.
func ResolveHomeDir(target string) (string, error) {
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve user home directory: %w", err)
	}
	guard, err := cachedGuard([]string{homeDir})
	if err != nil {
		return "", err
	}
	return guard.ResolveHomeDir(homeDir, target)
}
