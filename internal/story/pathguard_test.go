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
	"runtime"
	"testing"
)

func TestValidateLocalPathSecurity(t *testing.T) {
	tmp := t.TempDir()
	wsDir := filepath.Join(tmp, "project")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatalf("mkdir wsDir: %v", err)
	}

	// 1. Require non-empty allowed roots (never wide-open nil)
	if _, err := ValidateLocalPath(wsDir, nil); err == nil {
		t.Fatalf("expected error with nil allowedRoots")
	}

	// 2. Reject null bytes
	if _, err := ValidateLocalPath(wsDir+"\x00evil", []string{wsDir}); err == nil {
		t.Fatalf("expected null byte path to be rejected")
	}

	// 3. Reject system directories
	sysPath, sysRoot := "/etc/passwd", "/"
	if runtime.GOOS == "windows" {
		sysPath, sysRoot = `C:\Windows\System32\drivers\etc\hosts`, `C:\`
	}
	if _, err := ValidateLocalPath(sysPath, []string{sysRoot}); err == nil {
		t.Fatalf("expected %s to be blocked", sysPath)
	}

	// 4. Reject credential directories even inside allowed root
	for _, cred := range []string{".ssh/id_rsa", ".aws/credentials", ".gnupg/secring", ".config/gcloud/creds.json", ".netrc", ".npmrc"} {
		p := filepath.Join(wsDir, cred)
		if _, err := ValidateLocalPath(p, []string{wsDir}); err == nil {
			t.Fatalf("expected credential path %q to be blocked", cred)
		}
	}

	// 5. Reject symlink escape (including non-existent child via deepest-ancestor check)
	outside := filepath.Join(tmp, "outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatalf("mkdir outside: %v", err)
	}
	link := filepath.Join(wsDir, "escape-link")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if _, err := ValidateLocalPath(filepath.Join(link, "new-file.md"), []string{wsDir}); err == nil {
		t.Fatalf("expected deepest-ancestor symlink escape to be blocked")
	}

	// 6. Reject relative traversal
	if _, err := ValidateRelativeChild(wsDir, "../outside/secret.txt"); err == nil {
		t.Fatalf("expected relative .. traversal to be blocked")
	}
	absTarget := "/etc/hosts"
	if runtime.GOOS == "windows" {
		absTarget = `C:\Windows\System32\drivers\etc\hosts`
	}
	if _, err := ValidateRelativeChild(wsDir, absTarget); err == nil {
		t.Fatalf("expected absolute target %q in ValidateRelativeChild to be blocked", absTarget)
	}

	// 7. Allow valid non-existent child inside workspace
	validNew := filepath.Join(wsDir, "nested", "new.ghostwriter")
	if _, err := ValidateLocalPath(validNew, []string{wsDir}); err != nil {
		t.Fatalf("expected valid child inside workspace to pass, got %v", err)
	}

	// 8. Reject empty/whitespace rawPath and whitespace-only allowedRoots
	if _, err := ValidateLocalPath("   ", []string{wsDir}); err == nil {
		t.Fatalf("expected whitespace rawPath to be rejected")
	}
	if _, err := ValidateLocalPath(validNew, []string{"   "}); err == nil {
		t.Fatalf("expected whitespace-only allowedRoots to be rejected")
	}

	// 9. Exact allowed root (rel == ".") succeeds for read and non-PLUGIN_ROOT write
	if got, err := ValidateLocalPath(wsDir, []string{wsDir}); err != nil || CanonicalPath(got) != CanonicalPath(wsDir) {
		t.Fatalf("ValidateLocalPath(exact root) = (%q, %v), want %q", got, err, wsDir)
	}
	if _, err := ValidateLocalWritePath(wsDir, []string{wsDir}); err != nil {
		t.Fatalf("ValidateLocalWritePath(exact workspace root) unexpected error: %v", err)
	}
}

func TestValidateWriteAndModePathSecurity(t *testing.T) {
	tmp := t.TempDir()
	fakeHome := filepath.Join(tmp, "home")
	wsDir := filepath.Join(fakeHome, "workspace")
	pluginRoot := filepath.Join(fakeHome, "readonly-plugin")
	outside := filepath.Join(tmp, "outside")
	for _, d := range []string{fakeHome, wsDir, pluginRoot, outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", d, err)
		}
	}
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)
	t.Setenv("PLUGIN_ROOT", pluginRoot)

	// 1. ValidateLocalWritePath blocks writes to PLUGIN_ROOT (root and child), while read succeeds.
	if _, err := ValidateLocalPath(pluginRoot, []string{pluginRoot}); err != nil {
		t.Fatalf("expected read of PLUGIN_ROOT to succeed, got %v", err)
	}
	if _, err := ValidateLocalWritePath(pluginRoot, []string{pluginRoot}); err == nil {
		t.Fatalf("expected write to exact PLUGIN_ROOT to be rejected")
	}
	if _, err := ValidateLocalWritePath(filepath.Join(pluginRoot, "bin", "evil"), []string{pluginRoot}); err == nil {
		t.Fatalf("expected write to child of PLUGIN_ROOT to be rejected")
	}

	// 2. ValidateRelativeWriteChild rejects null bytes, empty path, traversal, and PLUGIN_ROOT writes.
	if _, err := ValidateRelativeWriteChild(wsDir, "bad\x00name"); err == nil {
		t.Fatalf("expected null byte relative write child to be rejected")
	}
	if _, err := ValidateRelativeWriteChild(wsDir, "   "); err == nil {
		t.Fatalf("expected empty relative write child to be rejected")
	}
	if _, err := ValidateRelativeWriteChild(wsDir, "../escape.txt"); err == nil {
		t.Fatalf("expected traversal relative write child to be rejected")
	}
	if _, err := ValidateRelativeWriteChild(pluginRoot, "evil.txt"); err == nil {
		t.Fatalf("expected relative write inside PLUGIN_ROOT to be rejected")
	}
	if _, err := ValidateRelativeWriteChild(wsDir, "assets/diagram.png"); err != nil {
		t.Fatalf("expected valid relative write child inside wsDir, got %v", err)
	}

	// 3. Mode-aware path confinement: bound workspace vs unbound $HOME.
	if _, err := ResolveModeStoryRead(wsDir, ""); err == nil {
		t.Fatalf("expected empty target in ResolveModeStoryRead to fail")
	}
	if _, err := ResolveModeStoryRead(wsDir, "bad\x00path"); err == nil {
		t.Fatalf("expected null byte target in ResolveModeStoryRead to fail")
	}
	wsChild := filepath.Join(wsDir, "story.ghostwriter")
	homeSibling := filepath.Join(fakeHome, "other.ghostwriter")
	if _, err := ResolveModeStoryRead(wsDir, wsChild); err != nil {
		t.Fatalf("bound read inside workspace failed: %v", err)
	}
	if _, err := ResolveModeStoryRead(wsDir, homeSibling); err == nil {
		t.Fatalf("expected bound read outside workspace (in $HOME) to be rejected")
	}
	if _, err := ResolveModeStoryWrite(wsDir, wsChild); err != nil {
		t.Fatalf("bound write inside workspace failed: %v", err)
	}
	if _, err := ResolveModeStoryWrite(wsDir, homeSibling); err == nil {
		t.Fatalf("expected bound write outside workspace to be rejected")
	}

	// Unbound mode: confined strictly to $HOME, blocks outside and PLUGIN_ROOT writes.
	if _, err := ResolveModeStoryRead("", homeSibling); err != nil {
		t.Fatalf("unbound read under $HOME failed: %v", err)
	}
	if _, err := ResolveModeStoryRead("", filepath.Join(outside, "leak.ghostwriter")); err == nil {
		t.Fatalf("expected unbound read outside $HOME to be rejected")
	}
	if _, err := ResolveModeStoryWrite("", homeSibling); err != nil {
		t.Fatalf("unbound write under $HOME failed: %v", err)
	}
	if _, err := ResolveModeStoryWrite("", filepath.Join(outside, "leak.ghostwriter")); err == nil {
		t.Fatalf("expected unbound write outside $HOME to be rejected")
	}
	if _, err := ResolveModeStoryWrite("", filepath.Join(pluginRoot, "tamper.json")); err == nil {
		t.Fatalf("expected unbound write inside PLUGIN_ROOT to be rejected")
	}

	// 4. ResolveHomeDir: existing directories strictly under $HOME.
	canonHome := CanonicalPath(fakeHome)
	canonWS := CanonicalPath(wsDir)
	if got, err := ResolveHomeDir(""); err != nil || got != canonHome {
		t.Fatalf("ResolveHomeDir(\"\") = (%q, %v), want (%q, nil)", got, err, canonHome)
	}
	if got, err := ResolveHomeDir("~"); err != nil || got != canonHome {
		t.Fatalf("ResolveHomeDir(\"~\") = (%q, %v), want (%q, nil)", got, err, canonHome)
	}
	if got, err := ResolveHomeDir(wsDir); err != nil || got != canonWS {
		t.Fatalf("ResolveHomeDir(wsDir) = (%q, %v), want (%q, nil)", got, err, canonWS)
	}
	fileInHome := filepath.Join(fakeHome, "not-a-dir.txt")
	if err := os.WriteFile(fileInHome, []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveHomeDir(fileInHome); err == nil {
		t.Fatalf("expected ResolveHomeDir to reject regular file")
	}
	if _, err := ResolveHomeDir(outside); err == nil {
		t.Fatalf("expected ResolveHomeDir to reject directory outside $HOME")
	}
}
