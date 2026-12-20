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

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSmokeChecks } from '@danicat/mcp-app-kit-ui/smoke';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.resolve(__dirname, '../internal/mcpserver/app.html');

test('Ghostwriter UI bundle passes mcp-app-kit smoke checks', async () => {
  const report = await runSmokeChecks(htmlPath, {
    requireBrowser: false,
    requireKitTokens: true,
    requireContainerQueries: true,
    requireThemeRules: true,
    viewportWidths: [380, 720],
    themes: ['light', 'dark'],
  });

  assert.equal(
    report.audit.ok,
    true,
    `HTML bundle audit failed:\n${JSON.stringify(report.audit.issues, null, 2)}`,
  );
  assert.equal(
    report.ok,
    true,
    `Smoke checks failed:\n${JSON.stringify(report, null, 2)}`,
  );
});
