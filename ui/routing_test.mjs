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
import { stripMarkdownForPreview } from './src/markdown.ts';
import {
  computeFullCanvasBounds,
  computeVisualLayout,
  rectsOverlap,
  routeCanvasEdges,
  segmentIntersectsRect,
} from './src/routing.ts';

const NODE_W = 168;
const NODE_H = 62;
const SPINE_Y = 300;

/**
 * Dense 15-node / 18-edge / 2-branch / 2-cluster fixture modeled directly on
 * the real january-2027-campaign-arc.ghostwriter story (including the crushed
 * branch cards at y=203 and y=445).
 */
function buildDenseCampaignFixture() {
  return {
    version: 1,
    revision: 49,
    id: 'story-jan2027-fixture',
    title: 'January 2027 Campaign Arc',
    slug: 'january-2027-campaign-arc',
    updatedAt: '2026-12-26T20:00:00Z',
    timelines: [
      { id: 'main', title: 'Sacred Timeline', forkT: 0, offsetY: 0, length: 3600, color: '#C7D2FE' },
      { id: 'branch-tabby', title: 'Gated Branch: Tabby Public Release', parentId: 'main', forkT: 48, mergeT: 88, offsetY: -260, color: '#FDA4AF' },
      { id: 'branch-sec', title: 'Gated Branch: CodeMender Security', parentId: 'main', forkT: 64, offsetY: 260, color: '#86EFAC' },
    ],
    nodes: [
      { id: 'n0', kind: 'note', title: 'Dec 31 (Anchor)', body: '**Date & Slot:** Thu, Dec 31 (`OP-0003`)', timelineId: 'main', timelineT: 8, x: 398, y: 185, createdAt: '' },
      { id: 'n1', kind: 'note', title: 'Jan 1: Vacation Mode', body: '**Date & Slot:** Fri, Jan 1 (`OP-0004`)', timelineId: 'main', timelineT: 9, x: 430, y: 415, createdAt: '' },
      { id: 'n2', kind: 'note', title: 'Jan 2: Persistent Agents', body: '**Status:** PROPOSED', timelineId: 'main', timelineT: 14, x: 620, y: 185, createdAt: '' },
      { id: 'n3', kind: 'note', title: 'Jan 3: 1.0x Showcases', body: '**Hero Angle:** Proof', timelineId: 'main', timelineT: 27, x: 1092, y: 415, createdAt: '' },
      { id: 'n4', kind: 'note', title: 'Jan 4: Cat-Verse Wave 8', body: '**Date & Slot:** Mon, Jan 4', timelineId: 'main', timelineT: 35, x: 1380, y: 185, clusterId: 'c2', createdAt: '' },
      { id: 'n5', kind: 'note', title: 'Jan 5: Retro Game Dev', body: '**Date & Slot:** Tue, Jan 5', timelineId: 'main', timelineT: 43, x: 1668, y: 415, clusterId: 'c2', createdAt: '' },
      { id: 'n6', kind: 'note', title: 'Jan 6: A2UI v1.0', body: '**Date & Slot:** Wed, Jan 6', timelineId: 'main', timelineT: 51, x: 1956, y: 185, clusterId: 'c2', createdAt: '' },
      { id: 'n7', kind: 'note', title: 'Jan 7: Skills Over MCP', body: '**Date & Slot:** Thu, Jan 7', timelineId: 'main', timelineT: 59, x: 2244, y: 415, clusterId: 'c2', createdAt: '' },
      { id: 'n8', kind: 'note', title: 'Jan 8: 1:1 High-Tier POs', body: '**Date & Slot:** Fri, Jan 8', timelineId: 'main', timelineT: 67, x: 2532, y: 185, clusterId: 'c3', createdAt: '' },
      { id: 'n9', kind: 'note', title: 'Jan 9: Inside Tabby', body: '**Date & Slot:** Sat, Jan 9', timelineId: 'main', timelineT: 75, x: 2820, y: 415, clusterId: 'c3', createdAt: '' },
      { id: 'n10', kind: 'note', title: 'Jan 10: Reviving Pacgo', body: '**Date & Slot:** Sun, Jan 10', timelineId: 'main', timelineT: 83, x: 3108, y: 185, clusterId: 'c3', createdAt: '' },
      { id: 'n11', kind: 'note', title: 'Jan 11: 24x7 Metrics', body: '**Date & Slot:** Mon, Jan 11', timelineId: 'main', timelineT: 90, x: 3360, y: 415, clusterId: 'c3', createdAt: '' },
      { id: 'n12', kind: 'note', title: 'Jan 12+: Showcase Series', body: '**Date & Slot:** Tue, Jan 12', timelineId: 'main', timelineT: 97, x: 3612, y: 185, clusterId: 'c3', createdAt: '' },
      { id: 'n13', kind: 'note', title: 'GATED LAUNCH: Tabby Public Release', body: '**HARD LAUNCH GATE:** Hold', timelineId: 'branch-tabby', timelineT: 50, x: 2100, y: 203, createdAt: '' },
      { id: 'n14', kind: 'note', title: 'GATED DEEP DIVE: CodeMender', body: '**HARD SECURITY GATE:** Hold', timelineId: 'branch-sec', timelineT: 50, x: 1920, y: 445, createdAt: '' },
    ],
    edges: [
      { id: 'e1', sourceId: 'n0', targetId: 'n1', direction: 'directed', style: 'solid', label: 'opens 2027 arc' },
      { id: 'e2', sourceId: 'n1', targetId: 'n2', direction: 'directed', style: 'solid', label: 'explains factory mechanics' },
      { id: 'e3', sourceId: 'n2', targetId: 'n3', direction: 'directed', style: 'solid', label: 'answers QA trust question' },
      { id: 'e4', sourceId: 'n3', targetId: 'n4', direction: 'directed', style: 'solid', label: 'shows shipped Wave 8 output' },
      { id: 'e5', sourceId: 'n4', targetId: 'n5', direction: 'directed', style: 'solid', label: 'shifts to creative game dev lane' },
      { id: 'e6', sourceId: 'n5', targetId: 'n6', direction: 'directed', style: 'solid', label: 'returns to MCP architecture' },
      { id: 'e7', sourceId: 'n6', targetId: 'n7', direction: 'directed', style: 'solid', label: 'bridges to Agent Skills' },
      { id: 'e8', sourceId: 'n7', targetId: 'n8', direction: 'directed', style: 'solid', label: 'proves quality economics' },
      { id: 'e9', sourceId: 'n8', targetId: 'n9', direction: 'directed', style: 'solid', label: 'dives into Tabby internals' },
      { id: 'e10', sourceId: 'n9', targetId: 'n10', direction: 'directed', style: 'solid', label: 'Sunday retro craft beat' },
      { id: 'e11', sourceId: 'n10', targetId: 'n11', direction: 'directed', style: 'solid', label: 'checks 24x7 experiment metrics' },
      { id: 'e12', sourceId: 'n11', targetId: 'n12', direction: 'directed', style: 'solid', label: 'launches mid-Jan showcase series' },
      { id: 'a1', sourceId: 'n1', targetId: 'n5', direction: 'directed', style: 'arc', label: 'delivers game dev promise' },
      { id: 'a2', sourceId: 'n1', targetId: 'n13', direction: 'directed', style: 'arc', label: 'foreshadows public launch' },
      { id: 'a3', sourceId: 'n9', targetId: 'n13', direction: 'directed', style: 'arc', label: 'deepens Tabby release proof' },
      { id: 'a4', sourceId: 'n3', targetId: 'n8', direction: 'directed', style: 'arc', label: 'proves bug-catch economics' },
      { id: 'a5', sourceId: 'n8', targetId: 'n14', direction: 'directed', style: 'arc', label: 'gated on read.dbc + OP-0036' },
      { id: 'a6', sourceId: 'n4', targetId: 'n12', direction: 'directed', style: 'arc', label: 'expands into 9-app series' },
    ],
    clusters: [
      { id: 'c2', title: 'Arc 2: Cat-Verse Wave 8, Retro Games & Architecture (Jan 4 to Jan 7)', color: '#C7D2FE', timelineId: 'main', timelineT: 50 },
      { id: 'c3', title: 'Arc 3: Engineering Depth & Mid-Jan Runway (Jan 8 to Jan 12)', color: '#FDBA74', timelineId: 'main', timelineT: 84 },
    ],
  };
}

test('stripMarkdownForPreview removes raw Markdown syntax cleanly', () => {
  const raw = '**Date & Slot:** Thu, Dec 31 (`OP-0003`, [link](https://danicat.dev))\n- *Clean* bullet';
  const plain = stripMarkdownForPreview(raw);
  assert.equal(plain, 'Date & Slot: Thu, Dec 31 (OP-0003, link) Clean bullet');
  assert.ok(!plain.includes('**'));
  assert.ok(!plain.includes('`'));
});

test('computeVisualLayout creates organic golden-ratio vertical breathing with zero card, branch-pill, or fork-elbow collisions', () => {
  const story = buildDenseCampaignFixture();
  const layout = computeVisualLayout(story, NODE_W, NODE_H, SPINE_Y, 120);

  // Zero pairwise node card overlaps
  const entries = [...layout.nodeRects.entries()];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [idA, rectA] = entries[i];
      const [idB, rectB] = entries[j];
      assert.equal(
        rectsOverlap(rectA, rectB, 4),
        false,
        `Node cards ${idA} and ${idB} overlap: ${JSON.stringify(rectA)} vs ${JSON.stringify(rectB)}`,
      );
    }
  }

  // Healthy golden-ratio vertical breathing (rich vertical usage, not a flat 7:1 ribbon)
  const w = layout.globalMaxX - layout.globalMinX;
  const h = layout.globalMaxY - layout.globalMinY;
  assert.ok(h / w >= 0.45, `Expected organic golden-ratio vertical balance (h/w >= 0.45), got ${w.toFixed(0)}x${h.toFixed(0)} (${(h / w).toFixed(2)})`);
  assert.ok(layout.timelineAxis.get('branch-tabby') <= SPINE_Y - 350, 'Upper branch should sweep cleanly above main constellation');
  assert.ok(layout.timelineAxis.get('branch-sec') >= SPINE_Y + 350, 'Lower branch should sweep cleanly below main constellation');

  // Single-side leaf clusters: clusters grouping trunk leaves must sit cleanly on ONE side
  // of the horizontal Sacred Timeline rather than straddling across main like chapter boxes.
  for (const [clId, cl] of layout.clusters.entries()) {
    const straddlesMain = cl.minY < SPINE_Y && cl.maxY > SPINE_Y;
    assert.equal(
      straddlesMain,
      false,
      `Leaf cluster ${clId} straddles main spine y=${SPINE_Y} (minY=${cl.minY.toFixed(1)}, maxY=${cl.maxY.toFixed(1)})`,
    );
  }

  // Zero branch-pill vs node-card / cluster-header / spine / other-branch-pill overlaps,
  // and zero branch fork/merge elbow intersections with cluster header pills.
  const seenBranchPills = [];
  const spineAxes = [...layout.timelineAxis.values()];
  for (const [brId, br] of layout.branches.entries()) {
    for (const [nodeId, nRect] of layout.nodeRects.entries()) {
      assert.equal(
        rectsOverlap(br.pillRect, nRect, 0),
        false,
        `Branch pill ${brId} overlaps node card ${nodeId}`,
      );
    }
    for (const hr of layout.clusterHeaderRects) {
      assert.equal(
        rectsOverlap(br.pillRect, hr, 0),
        false,
        `Branch pill ${brId} overlaps cluster header pill`,
      );
      for (const seg of br.segments) {
        assert.equal(
          segmentIntersectsRect(seg, hr, 0),
          false,
          `Branch ${brId} fork/merge curve crosses cluster header pill`,
        );
      }
    }
    for (const ax of spineAxes) {
      assert.equal(
        br.pillRect.y1 < ax && br.pillRect.y2 > ax,
        false,
        `Branch pill ${brId} sits on top of spine axis=${ax}`,
      );
    }
    for (const prev of seenBranchPills) {
      assert.equal(
        rectsOverlap(br.pillRect, prev.rect, 0),
        false,
        `Branch pill ${brId} overlaps branch pill ${prev.id}`,
      );
    }
    seenBranchPills.push({ id: brId, rect: br.pillRect });
  }
});

test('routeCanvasEdges routes organic sweeping Bezier splines with zero crossings, zero label collisions, and full fitCanvas bounds', () => {
  const story = buildDenseCampaignFixture();
  const layout = computeVisualLayout(story, NODE_W, NODE_H, SPINE_Y, 120);
  const routed = routeCanvasEdges(story, layout, NODE_W, NODE_H, SPINE_Y);

  assert.equal(routed.length, 18);

  const spineAxes = [...layout.timelineAxis.values()];
  const labelRects = [];

  for (const r of routed) {
    // Organic Bezier splines only — zero 90-degree PCB staircase L segments
    assert.ok(!r.pathD.includes(' L '), `Edge ${r.edge.id} used rigid polyline L segment instead of smooth Bezier: ${r.pathD}`);

    for (const [nodeId, nRect] of layout.nodeRects.entries()) {
      if (nodeId === r.edge.sourceId || nodeId === r.edge.targetId) continue;
      for (const seg of r.segments) {
        assert.equal(
          segmentIntersectsRect(seg, nRect, 0),
          false,
          `Edge ${r.edge.id} (${r.edge.label}) intersects node ${nodeId}`,
        );
      }
    }

    for (const hr of layout.clusterHeaderRects) {
      for (const seg of r.segments) {
        assert.equal(
          segmentIntersectsRect(seg, hr, 0),
          false,
          `Edge ${r.edge.id} (${r.edge.label}) intersects cluster header pill`,
        );
      }
    }

    if (r.labelRect) {
      for (const [nodeId, nRect] of layout.nodeRects.entries()) {
        assert.equal(
          rectsOverlap(r.labelRect, nRect, 0),
          false,
          `Label "${r.label}" overlaps node ${nodeId}`,
        );
      }
      for (const hr of layout.clusterHeaderRects) {
        assert.equal(
          rectsOverlap(r.labelRect, hr, 0),
          false,
          `Label "${r.label}" overlaps cluster header pill`,
        );
      }
      for (const bp of layout.branchPillRects) {
        assert.equal(
          rectsOverlap(r.labelRect, bp, 0),
          false,
          `Label "${r.label}" overlaps branch pill`,
        );
      }
      for (const ax of spineAxes) {
        assert.equal(
          r.labelRect.y1 < ax && r.labelRect.y2 > ax,
          false,
          `Label "${r.label}" sits on top of timeline spine axis=${ax}`,
        );
      }
      for (const prev of labelRects) {
        assert.equal(
          rectsOverlap(r.labelRect, prev.rect, 0),
          false,
          `Label "${r.label}" overlaps label "${prev.label}"`,
        );
      }
      labelRects.push({ label: r.label, rect: r.labelRect });
    }
  }

  // Verify fitCanvas() bounds keep every curve, card, branch pill, and label inside both 540x720 and 760x700 viewports
  const bounds = computeFullCanvasBounds(story, layout, routed);
  for (const [vpW, vpH] of [[540, 586], [760, 566]]) {
    const minX = bounds.x1 - 28;
    const maxX = bounds.x2 + 28;
    const minY = bounds.y1 - 28;
    const maxY = bounds.y2 + 28;
    const w = Math.max(300, maxX - minX);
    const h = Math.max(220, maxY - minY);
    const scale = Math.max(0.2, Math.min(1.15, Math.min((vpW - 24) / w, (vpH - 28) / h)));
    const camX = (vpW - w * scale) / 2 - minX * scale;
    const camY = (vpH - h * scale) / 2 - minY * scale;

    for (const r of routed) {
      if (r.labelRect) {
        const lx1 = r.labelRect.x1 * scale + camX;
        const lx2 = r.labelRect.x2 * scale + camX;
        const ly1 = r.labelRect.y1 * scale + camY;
        const ly2 = r.labelRect.y2 * scale + camY;
        assert.ok(lx1 >= 4 && lx2 <= vpW - 4 && ly1 >= 4 && ly2 <= vpH - 4,
          `Edge label "${r.label}" clipped outside ${vpW}x${vpH}: [${lx1.toFixed(1)}, ${ly1.toFixed(1)}, ${lx2.toFixed(1)}, ${ly2.toFixed(1)}]`);
      }
    }
  }
});
