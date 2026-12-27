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
import { runContrastAudit, runSmokeChecks } from '@danicat/mcp-app-kit-ui/smoke';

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

test('Ghostwriter UI passes fail-closed WCAG 2.2 AA contrast audit across Light, Dark, and opposite-theme hosts', async () => {
  const screenshotsDir = process.env.SCREENSHOTS_DIR || undefined;
  const mockStory = {
    version: 1,
    revision: 6,
    id: 'st-contrast',
    title: 'The Clockwork Lighthouse',
    slug: 'the-clockwork-lighthouse',
    folderPath: '/tmp/the-clockwork-lighthouse.ghostwriter',
    updatedAt: '2026-12-26T05:10:00Z',
    timelines: [
      {
        id: 'main',
        title: 'Sacred Timeline',
        forkT: 0,
        offsetY: 0,
        color: '#FDBA74',
        narrative: 'A keeper rebuilds the coastal beacon before the winter storm.',
      },
    ],
    nodes: [
      {
        id: 'n1',
        kind: 'note',
        title: 'Dec 31 (Anchor): Happy New Year 2027',
        body: '**Date:** Thu, Dec 31, 2026 (`OP-0003`)\n**Hero Angle:** Warm global New Year greeting.\n- Scheduled in Buffer\n- Approved 16:9 visual asset',
        timelineId: 'main',
        timelineT: 20,
        clusterId: 'cluster-arc1',
        x: 260,
        y: 190,
        createdAt: '2026-12-26T05:00:00Z',
      },
      {
        id: 'n2',
        kind: 'version',
        versionId: 'v001',
        title: 'Version v001 (blog post)',
        body: 'Extract 1st paragraph and keep the storm opening hook only.',
        timelineId: 'main',
        timelineT: 60,
        x: 560,
        y: 190,
        createdAt: '2026-12-26T05:05:00Z',
      },
    ],
    edges: [],
    clusters: [
      {
        id: 'cluster-arc1',
        title: 'Arc 1: New Year & Vacation Mode',
        color: '#C7D2FE',
        timelineId: 'main',
        timelineT: 20,
      },
    ],
  };

  const mockVersions = [
    {
      meta: {
        id: 'v002',
        kind: 'materialise',
        createdAt: '2026-12-26T05:12:00Z',
        updatedAt: '2026-12-26T05:13:00Z',
        storyRevision: 6,
        storyTitle: 'The Clockwork Lighthouse',
        targetFormat: 'blog_post',
        verdict: 'accepted',
        reviewNotes: 'Strong pacing in the gear-jam scene.',
        nodeCount: 2,
        timelineCount: 1,
        edgeCount: 0,
        clusterCount: 0,
        hasStoryIR: true,
        hasDraft: true,
      },
      story: mockStory,
      story_ir: '# Story IR (v002)\n- Beat 1: Opening Storm',
      draft: '# The Clockwork Lighthouse\n\nBy November the harbor fog arrived early.',
      has_manifest: true,
    },
    {
      meta: {
        id: 'v001',
        kind: 'materialise',
        createdAt: '2026-12-26T05:08:00Z',
        updatedAt: '2026-12-26T05:09:00Z',
        storyRevision: 4,
        storyTitle: 'The Clockwork Lighthouse',
        targetFormat: 'blog_post',
        verdict: 'partial',
        reviewNotes: 'Opening paragraph is sharp; reuse the storm hook.',
        nodeCount: 2,
        timelineCount: 1,
        edgeCount: 0,
        clusterCount: 0,
        hasStoryIR: true,
        hasDraft: true,
      },
      story: mockStory,
      story_ir: '# Story IR (v001)\n- Beat 1: Opening Storm',
      draft: '# Rebuilding the Lighthouse\n\nEvery winter storm tests old machinery.',
      has_manifest: true,
    },
  ];

  const defaultPrefs = {
    defaultFormat: 'blog_post',
    snapToTimeline: true,
    showGrid: true,
    toolbarLayout: 'scroll',
    theme: 'system',
  };
  let currentPrefs = { ...defaultPrefs };
  let scenarioSaveCalls = 0;
  let lastSavedPatch = null;
  const savedPatches = [];

  const applyAppThemeScript = `
    if (appTheme !== 'system') {
      const btn = document.getElementById('btn-settings');
      if (btn) btn.click();
      await new Promise((r) => setTimeout(r, 90));
      const findEl = (root, id) => {
        const direct = root.getElementById ? root.getElementById(id) : root.querySelector('#' + id);
        if (direct) return direct;
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) {
            const nested = findEl(el.shadowRoot, id);
            if (nested) return nested;
          }
        }
        return null;
      };
      const sel = findEl(document, 'pref-theme');
      if (sel) {
        sel.value = appTheme;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 70));
      const findQuery = (root, selStr) => {
        const direct = root.querySelector(selStr);
        if (direct) return direct;
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) {
            const nested = findQuery(el.shadowRoot, selStr);
            if (nested) return nested;
          }
        }
        return null;
      };
      const saveBtn = findQuery(document, 'dialog[open] [data-kit-settings-action="save"]');
      if (saveBtn) saveBtn.click();
      else {
        const closeBtn = findQuery(document, 'dialog[open] .kit-dialog-close, dialog[open] button[aria-label="Close"]');
        if (closeBtn) closeBtn.click();
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  `;

  const report = await runContrastAudit({
    htmlPath,
    requireBrowser: true,
    viewport: { width: 500, height: 720 },
    screenshotsDir,
    screenshotPrefix: 'ghostwriter-contrast',
    applyAppThemeScript,
    mockHost: {
      toolHandlers: {
        app_bootstrap: () => {
          currentPrefs = { ...defaultPrefs };
          scenarioSaveCalls = 0;
          lastSavedPatch = null;
          return {
            story: mockStory,
            stories: [
              {
                id: mockStory.id,
                title: mockStory.title,
                slug: mockStory.slug,
                folderPath: mockStory.folderPath,
                nodeCount: mockStory.nodes.length,
                updatedAt: mockStory.updatedAt,
                scope: 'workspace',
              },
            ],
            workspaceDir: '/tmp/project',
            workspaceBound: true,
            isScratch: false,
            workspaceInfo: { scopeKey: 'contrast', label: 'ghostwriter' },
            preferences: currentPrefs,
            recorder: { available: true, backend: 'ffmpeg', detail: 'ffmpeg ready', recording: false },
          };
        },
        app_sync_story: () => ({ changed: false }),
        app_record_status: () => ({
          recorder: { available: true, backend: 'ffmpeg', detail: 'ffmpeg ready', recording: false },
        }),
        app_get_settings: () => ({
          preferences: currentPrefs,
          settings: {
            workspace_bound: true,
            defaults: currentPrefs,
            global: currentPrefs,
            workspace: {},
            overrides: [],
          },
        }),
        app_save_settings: (args) => {
          scenarioSaveCalls++;
          lastSavedPatch = { ...(args.patch || {}) };
          savedPatches.push(lastSavedPatch);
          currentPrefs = { ...currentPrefs, ...(args.patch || {}) };
          return {
            preferences: currentPrefs,
            settings: {
              workspace_bound: true,
              defaults: currentPrefs,
              global: currentPrefs,
              workspace: {},
              overrides: [],
            },
          };
        },
        story_versions: (args) => {
          if (args.action === 'list') {
            return { versions: mockVersions.map((v) => v.meta), count: mockVersions.length };
          }
          const found = mockVersions.find((v) => v.meta.id === args.version_id) || mockVersions[0];
          return found;
        },
      },
    },
    scenarios: [
      { name: 'canvas-light', hostTheme: 'light', appTheme: 'system' },
      { name: 'canvas-dark', hostTheme: 'dark', appTheme: 'system' },
      { name: 'canvas-dark-in-light-host', hostTheme: 'light', appTheme: 'dark' },
      { name: 'canvas-light-in-dark-host', hostTheme: 'dark', appTheme: 'light' },
      { name: 'versions-light', hostTheme: 'light', appTheme: 'system', clicks: ['#btn-versions'] },
      { name: 'versions-dark', hostTheme: 'dark', appTheme: 'system', clicks: ['#btn-versions'] },
      { name: 'versions-dark-in-light-host', hostTheme: 'light', appTheme: 'dark', clicks: ['#btn-versions'] },
      {
        name: 'inspector-note-light',
        hostTheme: 'light',
        appTheme: 'system',
        setupScript: `
          const card = document.querySelector('.node-card[data-node-id="n1"]');
          if (!card) throw new Error('Expected n1 node card on canvas');
          card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 120));
          if (!document.getElementById('ins-body-preview')) throw new Error('Expected rendered Markdown preview #ins-body-preview');
          if (document.getElementById('ins-connect')) throw new Error('Connect From Here must be removed');
          if (document.getElementById('ins-cancel-existing')) throw new Error('Cancel button must be removed');
          if (document.getElementById('ins-t')) throw new Error('Timeline Position slider must be removed');
          if (document.getElementById('ins-timeline')?.value !== 'main') throw new Error('Expected Timeline Anchor to bind to main');
          if (document.getElementById('ins-cluster')?.value !== 'cluster-arc1') throw new Error('Expected Cluster to bind to cluster-arc1');
        `,
      },
      {
        name: 'inspector-note-dark-in-light-host',
        hostTheme: 'light',
        appTheme: 'dark',
        setupScript: `
          const card = document.querySelector('.node-card[data-node-id="n1"]');
          if (!card) throw new Error('Expected n1 node card on canvas');
          card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 120));
          if (!document.getElementById('ins-body-preview')) throw new Error('Expected rendered Markdown preview #ins-body-preview in dark mode');
        `,
      },
      { name: 'settings-light', hostTheme: 'light', appTheme: 'system', clicks: ['#btn-settings'], expectOpenDialog: true },
      { name: 'settings-dark', hostTheme: 'dark', appTheme: 'system', clicks: ['#btn-settings'], expectOpenDialog: true },
      { name: 'settings-dark-in-light-host', hostTheme: 'light', appTheme: 'dark', clicks: ['#btn-settings'], expectOpenDialog: true },
      {
        name: 'settings-transactional-flow',
        hostTheme: 'light',
        appTheme: 'system',
        setupScript: `
          const settingsBtn = document.getElementById('btn-settings');
          if (!settingsBtn) throw new Error('Missing #btn-settings');
          settingsBtn.click();
          await new Promise((r) => setTimeout(r, 120));

          const host = document.querySelector('.kit-settings-host');
          const sr = host?.shadowRoot;
          if (!sr) throw new Error('Missing ShadowRoot on .kit-settings-host');

          // Host-AI only: Ghostwriter Settings must not mount an AI auth card or model picker
          if (sr.querySelector('[data-kit-ai-auth-card]') || document.querySelector('[data-kit-ai-auth-card]')) {
            throw new Error('Ghostwriter Settings must not render an App AI auth card');
          }

          const footer = sr.querySelector('[data-kit-settings-footer="true"]');
          const cancelBtn = sr.querySelector('[data-kit-settings-action="cancel"]');
          const saveBtn = sr.querySelector('[data-kit-settings-action="save"]');
          if (!footer || !cancelBtn || !saveBtn) throw new Error('Missing Pattern A Cancel/Save footer');
          if (!saveBtn.disabled) throw new Error('Expected Save button to be disabled while clean');

          const themeSel = document.getElementById('pref-theme');
          if (!themeSel) throw new Error('Missing #pref-theme');
          themeSel.value = 'dark';
          themeSel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));

          if (document.documentElement.dataset.theme !== 'dark') {
            throw new Error('Expected live dark theme preview, got ' + document.documentElement.dataset.theme);
          }
          if (saveBtn.disabled) throw new Error('Expected Save button to enable when dirty');

          // Switching scope while dirty must show unsaved-changes prompt
          const wsScopeBtn = sr.querySelector('[data-kit-settings-scope="workspace"]');
          if (!wsScopeBtn) throw new Error('Missing This Workspace scope tab');
          wsScopeBtn.click();
          await new Promise((r) => setTimeout(r, 60));
          const prompt = sr.querySelector('[data-kit-settings-discard-prompt="true"]');
          if (!prompt || prompt.hidden) throw new Error('Expected unsaved-changes confirmation prompt on dirty scope switch');
          sr.querySelector('[data-kit-settings-discard-action="keep"]').click();
          await new Promise((r) => setTimeout(r, 60));

          // Cancel with unsaved edits must show discard prompt
          cancelBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          if (!prompt || prompt.hidden) throw new Error('Expected unsaved-changes confirmation prompt on Cancel');

          // Keep editing keeps dialog open and preview active
          sr.querySelector('[data-kit-settings-discard-action="keep"]').click();
          await new Promise((r) => setTimeout(r, 60));
          if (!sr.querySelector('dialog')?.open) throw new Error('Expected dialog to stay open after Keep editing');

          // Discard closes dialog and reverts live theme preview back to light
          cancelBtn.click();
          await new Promise((r) => setTimeout(r, 60));
          sr.querySelector('[data-kit-settings-discard-action="discard"]').click();
          await new Promise((r) => setTimeout(r, 100));
          if (sr.querySelector('dialog')?.open) throw new Error('Expected dialog to close after Discard');
          if (document.documentElement.dataset.theme !== 'light') {
            throw new Error('Expected theme to revert to light on Discard, got ' + document.documentElement.dataset.theme);
          }

          // Reopen must show committed system theme, then Save commits theme + changed defaultFormat ('poem')
          settingsBtn.click();
          await new Promise((r) => setTimeout(r, 120));
          const themeSel2 = document.getElementById('pref-theme');
          const fmtSel2 = document.getElementById('pref-format');
          if (themeSel2.value !== 'system') {
            throw new Error('Expected theme dropdown to reset to committed "system" after Discard, got ' + themeSel2.value);
          }
          themeSel2.value = 'dark';
          themeSel2.dispatchEvent(new Event('change', { bubbles: true }));
          fmtSel2.value = 'poem';
          fmtSel2.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));
          sr.querySelector('[data-kit-settings-action="save"]').click();
          await new Promise((r) => setTimeout(r, 150));
          if (sr.querySelector('dialog')?.open) throw new Error('Expected dialog to close after Save');
          if (document.documentElement.dataset.theme !== 'dark') {
            throw new Error('Expected dark theme to stay committed after Save, got ' + document.documentElement.dataset.theme);
          }
        `,
      },
    ],
  });

  assert.equal(
    report.ok,
    true,
    `Fail-closed contrast audit found ${report.violations.length} violation(s):\n${JSON.stringify(report.violations, null, 2)}`,
  );
  assert.ok(report.checkedElements > 0, 'Expected contrast audit to inspect real rendered elements');
  assert.equal(scenarioSaveCalls, 1, `Expected exactly 1 app_save_settings call in settings-transactional-flow, got ${scenarioSaveCalls}`);
  assert.deepEqual(lastSavedPatch, { theme: 'dark', defaultFormat: 'poem' }, 'Expected Save to persist both theme and changed defaultFormat');
});
