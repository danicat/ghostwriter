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
import test from 'node:test';
import { renderSafeMarkdown, stripMarkdownForPreview } from './src/markdown.ts';
import {
  contentLabelForNodeKind,
  findNearestTimelineInBounds,
  resolveInspectorDropdowns,
} from './src/inspector_helpers.ts';

test('contentLabelForNodeKind returns single context-accurate labels with zero double labels', () => {
  assert.equal(contentLabelForNodeKind('note'), 'Content');
  assert.equal(contentLabelForNodeKind('image'), 'Caption');
  assert.equal(contentLabelForNodeKind('video'), 'Caption');
  assert.equal(contentLabelForNodeKind('voice'), 'Caption');
  assert.equal(contentLabelForNodeKind('file'), 'Caption');
  assert.equal(contentLabelForNodeKind('version'), 'Extraction & Reuse Notes');
  assert.equal(contentLabelForNodeKind('research'), 'Research Prompt');
  assert.equal(contentLabelForNodeKind('task'), 'Task Instructions');
  for (const kind of ['note', 'image', 'video', 'voice', 'file', 'url', 'version', 'research', 'task']) {
    assert.ok(!contentLabelForNodeKind(kind).includes('/'), `Double label with '/' found for ${kind}`);
  }
});

test('resolveInspectorDropdowns preserves exact main/branch/cluster bindings and clears unknown IDs', () => {
  const timelines = [
    { id: 'main' },
    { id: 'branch-f093a80d21' },
  ];
  const clusters = [
    { id: 'cluster-arc1' },
    { id: 'cluster-arc2' },
  ];
  assert.deepEqual(
    resolveInspectorDropdowns({ timelineId: 'main', clusterId: 'cluster-arc1' }, timelines, clusters),
    { timelineId: 'main', clusterId: 'cluster-arc1' },
  );
  assert.deepEqual(
    resolveInspectorDropdowns({ timelineId: 'missing-branch', clusterId: 'missing-cluster' }, timelines, clusters),
    { timelineId: '', clusterId: '' },
  );
});

test('findNearestTimelineInBounds never hijacks early cards onto a branch that forks later', () => {
  const timelines = [
    { id: 'main', title: 'Main', forkT: 0, offsetY: 0, color: '#C7D2FE' },
    { id: 'branch-f093a80d21', title: 'Gated Branch', forkT: 48, mergeT: 88, offsetY: -260, color: '#FDA4AF' },
  ];
  // Reproduces Dec 31 (Anchor) dragged to y=45 at t=7.7% (x=398 on spineX0=120, spineW=3600)
  const hitEarly = findNearestTimelineInBounds(timelines, 120, 300, 3600, 398, 45, 165);
  assert.equal(hitEarly, null, 'Card at t=7.7%, y=45 must not hijack onto a branch that forks at t=48%');

  // Card near main at t=7.7%, y=190 snaps cleanly to main
  const hitMain = findNearestTimelineInBounds(timelines, 120, 300, 3600, 398, 190, 165);
  assert.equal(hitMain?.timeline.id, 'main');

  // Card inside the branch horizontal span (t=60%, x=2280) at y=50 snaps cleanly to branch-f093a80d21
  const hitBranch = findNearestTimelineInBounds(timelines, 120, 300, 3600, 2280, 50, 165);
  assert.equal(hitBranch?.timeline.id, 'branch-f093a80d21');
});

test('renderSafeMarkdown renders headings, emphasis, lists, code, and safe links', () => {
  const md = [
    '# Campaign Arc',
    '**Date:** Thu, Dec 31 (`OP-0003`)',
    'Read [details](https://danicat.dev/posts/arc) for *context*.',
    '- First beat',
    '- Second beat',
    '1. Step one',
    '2. Step two',
  ].join('\n');
  const html = renderSafeMarkdown(md);
  assert.ok(html.includes('<h3>Campaign Arc</h3>'), html);
  assert.ok(html.includes('<strong>Date:</strong>'), html);
  assert.ok(html.includes('<code>OP-0003</code>'), html);
  assert.ok(html.includes('<em>context</em>'), html);
  assert.ok(html.includes('<a href="https://danicat.dev/posts/arc" target="_blank" rel="noopener noreferrer">details</a>'), html);
  assert.ok(html.includes('<ul><li>First beat</li><li>Second beat</li></ul>'), html);
  assert.ok(html.includes('<ol><li>Step one</li><li>Step two</li></ol>'), html);
});

test('renderSafeMarkdown neutralizes XSS payloads and javascript: URLs', () => {
  const malicious = '<script>alert(1)</script> <img src=x onerror=alert(2)> [click](javascript:alert(3)) `<b>raw</b>`';
  const html = renderSafeMarkdown(malicious);
  assert.ok(!html.includes('<script>'), html);
  assert.ok(!html.includes('<img'), html);
  assert.ok(!html.includes('javascript:alert(3)"'), html);
  assert.ok(!html.includes('<a href="javascript:'), html);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), html);
  assert.ok(html.includes('<code>&lt;b&gt;raw&lt;/b&gt;</code>'), html);
});

test('stripMarkdownForPreview removes raw Markdown syntax cleanly', () => {
  assert.equal(
    stripMarkdownForPreview('## **Date:** [Thu, Dec 31](https://danicat.dev) `OP-0003` — *Anchor*'),
    'Date: Thu, Dec 31 OP-0003 — Anchor',
  );
  assert.equal(stripMarkdownForPreview('- First *beat*\n> Second __beat__'), 'First beat Second beat');
});
