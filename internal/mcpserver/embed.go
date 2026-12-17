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

package mcpserver

import (
	_ "embed"
	"os"
	"strings"
)

//go:embed app.html
var embeddedAppHTML string

// LoadAppHTML returns the single-file MCP App HTML, honoring GHOSTWRITER_APP_HTML
// for fast local UI iteration without rebuilding the Go binary.
func LoadAppHTML() (string, error) {
	if override := strings.TrimSpace(os.Getenv("GHOSTWRITER_APP_HTML")); override != "" {
		raw, err := os.ReadFile(override)
		if err != nil {
			return "", err
		}
		return string(raw), nil
	}
	return embeddedAppHTML, nil
}
