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

  // 1:1 human/AI pixel alignment parity controls present; forced routing removed
  assert.ok(html.includes('ins-x') && html.includes('ins-y') && html.includes('ins-timeline-t'), 'Expected exact X/Y/Timeline% inspector inputs in bundle');
  assert.ok(html.includes('data-sel-align') && html.includes('data-sel-dist'), 'Expected multi-select Align and Distribute controls in bundle');
  assert.ok(html.includes('data-cl-align') && html.includes('data-cl-dist'), 'Expected cluster member Align and Distribute controls in bundle');
  assert.ok(!html.includes('computeVisualLayout') && !html.includes('routeCanvasEdges'), 'Forced auto-layout/routing must not exist in bundle');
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

test('Zone 1 header CSS does not clip Folder Switcher popover and anchors menu cleanly inside narrow panes', () => {
  const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
  const html = fs.readFileSync(htmlPath, 'utf8');

  const extractRule = (source, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const re = new RegExp(`(^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'm');
    const m = source.match(re);
    assert.ok(m, `Expected CSS rule for "${selector}"`);
    return m[2];
  };

  // .zone1 must float popovers above Zone 2 and Zone 3
  const zone1Rule = extractRule(css, '.zone1');
  assert.match(zone1Rule, /position\s*:\s*relative\b/, '.zone1 must set position: relative');
  assert.match(zone1Rule, /z-index\s*:\s*40\b/, '.zone1 must set z-index: 40');
  assert.match(zone1Rule, /overflow\s*:\s*visible\b/, '.zone1 must set overflow: visible');

  // .shell, .zone1-left, and #zone1-folder-slot must not clip .kit-folder-menu
  const shellRule = extractRule(css, '.shell');
  assert.doesNotMatch(shellRule, /overflow\s*:\s*(hidden|clip|auto|scroll)\b/, '.shell must not clip popovers');

  const zone1LeftRule = extractRule(css, '.zone1-left');
  assert.doesNotMatch(zone1LeftRule, /overflow\s*:\s*(hidden|clip|auto|scroll)\b/, '.zone1-left must not set overflow: hidden');

  const folderSlotRule = extractRule(css, '.zone1-left #zone1-folder-slot');
  assert.doesNotMatch(folderSlotRule, /overflow\s*:\s*(hidden|clip|auto|scroll)\b/, '.zone1-left #zone1-folder-slot must not clip popovers');

  // .story-pill retains clean single-line ellipsis truncation
  const storyPillRule = extractRule(css, '.story-pill');
  assert.match(storyPillRule, /white-space\s*:\s*nowrap\b/, '.story-pill must remain single-line');
  assert.match(storyPillRule, /overflow\s*:\s*hidden\b/, '.story-pill must retain overflow: hidden for ellipsis');
  assert.match(storyPillRule, /text-overflow\s*:\s*ellipsis\b/, '.story-pill must retain text-overflow: ellipsis');

  // .zone1-left .kit-folder-menu anchors left inside narrow 380-540px side-pane viewports
  const menuRule = extractRule(css, '.zone1-left .kit-folder-menu');
  assert.match(menuRule, /left\s*:\s*0\b/, '.zone1-left .kit-folder-menu must set left: 0');
  assert.match(menuRule, /right\s*:\s*auto\b/, '.zone1-left .kit-folder-menu must set right: auto');
  assert.match(menuRule, /max-width\s*:\s*calc\(\s*100vw\s*-\s*24px\s*\)/, '.zone1-left .kit-folder-menu must stay bounded within narrow viewports');

  // Built single-file bundle must reflect the unclipped Zone 1 CSS
  const builtZone1Left = html.match(/\.zone1-left\{([^}]*)\}/);
  assert.ok(builtZone1Left, 'Expected .zone1-left rule in built app.html');
  assert.doesNotMatch(builtZone1Left[1], /overflow\s*:\s*hidden\b/, 'Built app.html .zone1-left must not clip popovers');
  assert.match(
    html,
    /\.zone1-left\s+\.kit-folder-menu\{[^}]*left\s*:\s*0[^}]*right\s*:\s*auto/,
    'Built app.html must include anchored .zone1-left .kit-folder-menu override',
  );
});

test('createFilterCombobox keyboard navigation preserves all options across ArrowDown/ArrowUp and selects on Enter', async () => {
  const { createFilterCombobox } = await import('./src/combobox.ts');
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      id: '',
      type: '',
      value: '',
      hidden: false,
      disabled: false,
      autocomplete: '',
      placeholder: '',
      textContent: '',
      children: [],
      classList: {
        add: (c) => classes.add(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
        return true;
      },
      select() {},
      scrollIntoView() {},
      set innerHTML(_v) {
        this.children = [];
      },
    };
    return el;
  };

  const prevDocument = globalThis.document;
  const prevEvent = globalThis.Event;
  globalThis.document = { createElement: makeEl };
  globalThis.Event = class {
    constructor(type) {
      this.type = type;
    }
  };
  try {
    let selected = '';
    const cb = createFilterCombobox({
      id: 'test-cb',
      value: 'a',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ],
      onChange: (v) => { selected = v; },
    });
    const menu = cb.element.children[2];
    const keyEvent = (key) => ({ type: 'keydown', key, preventDefault() {}, stopPropagation() {} });

    // Focus opens menu with all 3 options even though textInput.value === 'Alpha'
    cb.textInput.dispatchEvent({ type: 'focus' });
    assert.equal(menu.children.length, 3);

    // ArrowDown twice moves highlight to Beta without collapsing to Alpha
    cb.textInput.dispatchEvent(keyEvent('ArrowDown'));
    assert.equal(menu.children.length, 3);
    assert.ok(menu.children[0].classList.contains('highlighted'));

    cb.textInput.dispatchEvent(keyEvent('ArrowDown'));
    assert.equal(menu.children.length, 3);
    assert.ok(menu.children[1].classList.contains('highlighted'));

    // ArrowUp moves back to Alpha without collapsing
    cb.textInput.dispatchEvent(keyEvent('ArrowUp'));
    assert.equal(menu.children.length, 3);
    assert.ok(menu.children[0].classList.contains('highlighted'));

    // ArrowDown x2 -> Gamma, Enter selects Gamma
    cb.textInput.dispatchEvent(keyEvent('ArrowDown'));
    cb.textInput.dispatchEvent(keyEvent('ArrowDown'));
    cb.textInput.dispatchEvent(keyEvent('Enter'));
    assert.equal(cb.valueInput.value, 'c');
    assert.equal(cb.textInput.value, 'Gamma');
    assert.equal(selected, 'c');
    assert.equal(menu.hidden, true);
  } finally {
    globalThis.document = prevDocument;
    globalThis.Event = prevEvent;
  }
});
