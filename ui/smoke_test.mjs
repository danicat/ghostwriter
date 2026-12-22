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
  const screenshotsDir = process.env.SCREENSHOTS_DIR || undefined;
  const videoDir = process.env.VIDEO_DIR || undefined;
  const requireBrowser = process.env.REQUIRE_BROWSER === '1';

  const report = await runSmokeChecks(htmlPath, {
    requireBrowser,
    requireKitTokens: true,
    requireContainerQueries: true,
    requireThemeRules: true,
    viewportWidths: [380, 720],
    themes: ['light', 'dark'],
    screenshotsDir,
    videoDir,
    screenshotPrefix: 'ghostwriter',
    interactions: [
      {
        name: 'Capture note node immediately on blank unbound canvas',
        click: '#btn-note',
        expectVisible: '.inline-drawer',
        expectHidden: '#workspace-prompt',
      },
      {
        name: 'Open unified Add Image FormModal (Import File/URL + Generate with Host AI)',
        click: '#btn-image',
        expectVisible: 'dialog[open]',
        expectText: 'Add Image',
      },
    ],
    captureStates: screenshotsDir
      ? [
          {
            name: 'image-modal',
            click: '#btn-image',
            themes: ['light', 'dark'],
            viewport: { width: 420, height: 780 },
          },
          {
            name: 'skills-modal',
            click: '#btn-skills',
            themes: ['light', 'dark'],
            viewport: { width: 420, height: 780 },
          },
          {
            name: 'research-modal',
            click: '#btn-research',
            themes: ['light', 'dark'],
            viewport: { width: 420, height: 780 },
          },
          {
            name: 'settings-two-tier',
            click: '#btn-settings',
            themes: ['light', 'dark'],
            viewport: { width: 420, height: 780 },
          },
        ]
      : undefined,
  });

  assert.equal(
    report.audit.ok,
    true,
    `HTML bundle audit failed:\n${JSON.stringify(report.audit.issues, null, 2)}`,
  );
  if (requireBrowser) {
    assert.equal(
      report.browser.status,
      'passed',
      `Fail-closed Chromium smoke check did not pass:\n${JSON.stringify(report.browser, null, 2)}`,
    );
  }
  assert.equal(
    report.ok,
    true,
    `Smoke checks failed:\n${JSON.stringify(report, null, 2)}`,
  );
});
