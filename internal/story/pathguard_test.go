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
}
