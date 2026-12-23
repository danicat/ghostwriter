#!/usr/bin/env bash
# Copyright 2026 Daniela Petruzalek
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_DIR="${HOME}/.gemini/config/plugins/ghostwriter"

echo "==> [1/3] Building Ghostwriter single-file UI..."
(cd "${ROOT_DIR}/ui" && npm run build)

echo "==> [2/3] Building Ghostwriter Go MCP server..."
mkdir -p "${ROOT_DIR}/bin"
(cd "${ROOT_DIR}" && go build -o bin/ghostwriter ./cmd/ghostwriter)

echo "==> [3/3] Installing plugin to ${PLUGIN_DIR}..."
mkdir -p "${PLUGIN_DIR}/bin" "${PLUGIN_DIR}/assets" "${PLUGIN_DIR}/rules" "${PLUGIN_DIR}/skills/ghostwriter"
if [[ "${ROOT_DIR}" != "${PLUGIN_DIR}" && "$(cd "${PLUGIN_DIR}" && pwd -P)" != "$(cd "${ROOT_DIR}" && pwd -P)" ]]; then
  cp "${ROOT_DIR}/plugin.json" "${PLUGIN_DIR}/plugin.json"
  cp "${ROOT_DIR}/mcp_config.json" "${PLUGIN_DIR}/mcp_config.json"
  cp "${ROOT_DIR}/assets/logo.svg" "${PLUGIN_DIR}/assets/logo.svg"
  cp "${ROOT_DIR}/rules/AGENTS.md" "${PLUGIN_DIR}/rules/AGENTS.md"
  cp "${ROOT_DIR}/skills/ghostwriter/SKILL.md" "${PLUGIN_DIR}/skills/ghostwriter/SKILL.md"
  cp "${ROOT_DIR}/bin/launch.mjs" "${PLUGIN_DIR}/bin/launch.mjs"
  cp "${ROOT_DIR}/bin/launch.config.json" "${PLUGIN_DIR}/bin/launch.config.json"
  # Replace binary via fresh inode so macOS Apple Silicon code signatures never invalidate in place.
  cp "${ROOT_DIR}/bin/ghostwriter" "${PLUGIN_DIR}/bin/ghostwriter.tmp"
  chmod +x "${PLUGIN_DIR}/bin/ghostwriter.tmp"
  mv -f "${PLUGIN_DIR}/bin/ghostwriter.tmp" "${PLUGIN_DIR}/bin/ghostwriter"
fi

echo "==> Ghostwriter installed to ${PLUGIN_DIR}."
