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
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.resolve(__dirname, '../internal/mcpserver/app.html');
const srcDir = path.resolve(__dirname, 'src');

test('Ghostwriter built single-file UI bundle satisfies mcp-app-design v0.6.0 and cat-verse-design v0.5.1 static contracts', () => {
  assert.ok(fs.existsSync(htmlPath), `Expected built HTML bundle at ${htmlPath}`);
  const html = fs.readFileSync(htmlPath, 'utf8');

  // Single-file bundle invariants
  assert.ok(html.includes('<!doctype html>') || html.includes('<!DOCTYPE html>'), 'Expected valid HTML5 doctype');
  assert.ok(html.includes('--ui-bg') && html.includes('--ui-surface'), 'Expected kit design tokens');
  assert.ok(html.includes('@container'), 'Expected CSS @container queries');
  assert.ok(html.includes('[data-theme="dark"]') && html.includes('[data-theme="light"]'), 'Expected explicit Light/Dark theme rules');

  // Direct Folder Switcher present; legacy Bind to Workspace handshake retired
  assert.ok(html.includes('kit-folder-switcher'), 'Expected shared Folder Switcher in bundle');
  assert.ok(html.includes('app_select_folder'), 'Expected app_select_folder tool call in bundle');
  assert.ok(!html.includes('app_claim_workspace_bind'), 'Legacy app_claim_workspace_bind must be removed');
  assert.ok(!html.includes('Bind to Workspace'), 'Legacy Bind to Workspace copy must be removed');
  assert.ok(!html.includes('bind_token'), 'Legacy bind_token handshake must be removed');
  assert.ok(!html.includes('bind_error'), 'Legacy bind_error handshake must be removed');
});

test('Ghostwriter UI source has zero native title= tooltips, zero legacy bind imports, and bounded selectors', () => {
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
  for (const file of files) {
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
    assert.ok(!/\btitle="/.test(content), `Found native title="..." attribute in ui/src/${file}; use data-kit-tooltip instead`);
    assert.ok(!content.includes('createWorkspaceBindControl'), `Found legacy createWorkspaceBindControl in ui/src/${file}`);
    assert.ok(!content.includes('Bind to Workspace'), `Found legacy Bind to Workspace text in ui/src/${file}`);
  }

  // Verify canonical single-pointer handoff rule in handoff.ts (never mix Resource: and File: for the same item)
  const handoffSrc = fs.readFileSync(path.join(srcDir, 'handoff.ts'), 'utf8');
  assert.ok(
    handoffSrc.includes('if (effectiveResourceUri)') && handoffSrc.includes('} else if (manifestPath || state.story.folderPath)'),
    'buildCanonicalEnvelope must emit either Resource: (scratch) or File: (disk), never both',
  );
  assert.ok(
    handoffSrc.includes('resource_link') && handoffSrc.includes('ghostwriter-scratch'),
    'handleDockAttach must support grouped resource_link for scratch sessions',
  );
});
