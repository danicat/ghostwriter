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
import {
  alignNodes,
  CLUSTER_PAD,
  computeCanvasBounds,
  computeClusterBounds,
  computeDirectEdgeGeometry,
  distributeNodes,
  NODE_H,
  NODE_W,
  resizeStorySpine,
  SPINE_MAX_WIDTH,
  SPINE_MIN_WIDTH,
  SPINE_WIDTH,
  SPINE_X0,
  SPINE_Y,
  spineWidth,
  syncAnchoredClusterTimelineT,
  timelineX,
  timelineY,
} from './src/canvas_math.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeStory(overrides = {}) {
  return {
    version: 1,
    revision: 1,
    id: 'story-test',
    title: 'Freeform Story',
    slug: 'freeform-story',
    folderPath: '/tmp/freeform-story.ghostwriter',
    updatedAt: '2026-12-27T00:00:00Z',
    timelines: [
      { id: 'main', title: 'Sacred Timeline', forkT: 0, offsetY: 0, length: 960, color: '#FDBA74' },
    ],
    nodes: [],
    edges: [],
    clusters: [],
    ...overrides,
  };
}

test('spineWidth honors full 600..6000 px range without silent capping and resizeStorySpine rescales anchors cleanly', () => {
  const st = makeStory({
    timelines: [
      { id: 'main', title: 'Sacred Timeline', forkT: 0, offsetY: 0, length: 3600, color: '#FDBA74' },
      { id: 'br-1', title: 'Subplot', parentId: 'main', forkT: 40, mergeT: 80, offsetY: -180, color: '#C7D2FE' },
    ],
    clusters: [
      { id: 'cl-1', title: 'Act I', timelineId: 'main', timelineT: 50, color: '#C7D2FE' },
    ],
    nodes: [
      { id: 'n1', kind: 'note', title: 'Beat 1', timelineId: 'main', timelineT: 50, x: 1920, y: 180, createdAt: '' },
      { id: 'n2', kind: 'note', title: 'Floating', timelineId: '', timelineT: 0, x: -40, y: 80, createdAt: '' },
    ],
  });

  assert.equal(spineWidth(st), 3600);
  assert.equal(timelineX(100, st), SPINE_X0 + 3600);
  assert.equal(timelineX(undefined, st), SPINE_X0);
  assert.equal(timelineY(st, 'br-1'), SPINE_Y - 180);

  // Stretch smoothly to max 6000 px
  resizeStorySpine(st, 6000);
  assert.equal(spineWidth(st), SPINE_MAX_WIDTH);
  assert.equal(st.timelines[0].length, 6000);
  // Node n1 stayed at x=1920 -> timelineT = (1920-120)/6000*100 = 30%
  assert.equal(st.nodes[0].x, 1920);
  assert.ok(Math.abs(st.nodes[0].timelineT - 30) < 1e-9);
  // Floating node untouched
  assert.equal(st.nodes[1].x, -40);
  assert.equal(st.nodes[1].timelineT, 0);
  // Cluster and branch rescaled by ratio 3600/6000 = 0.6
  assert.ok(Math.abs(st.clusters[0].timelineT - 30) < 1e-9);
  assert.ok(Math.abs(st.timelines[1].forkT - 24) < 1e-9);
  assert.ok(Math.abs(st.timelines[1].mergeT - 48) < 1e-9);

  // Below minimum clamps to 600, default fallback is 960
  const stDefault = makeStory({ timelines: [{ id: 'main', title: 'Sacred', forkT: 0, offsetY: 0 }] });
  assert.equal(spineWidth(stDefault), SPINE_WIDTH);
  resizeStorySpine(stDefault, 200);
  assert.equal(spineWidth(stDefault), SPINE_MIN_WIDTH);
});

test('computeClusterBounds wraps real member node coordinates tightly with canonical CLUSTER_PAD', () => {
  const st = makeStory({
    clusters: [
      { id: 'cl-1', title: 'Arc I', color: '#C7D2FE' },
      { id: 'cl-empty', title: 'Empty', color: '#86EFAC' },
    ],
    nodes: [
      { id: 'n1', kind: 'note', title: 'A', clusterId: 'cl-1', timelineT: 0, x: 300, y: 180, createdAt: '' },
      { id: 'n2', kind: 'note', title: 'B', clusterId: 'cl-1', timelineT: 0, x: 520, y: 260, createdAt: '' },
    ],
  });

  const bounds = computeClusterBounds(st);
  assert.equal(bounds.has('cl-empty'), false);
  const cb = bounds.get('cl-1');
  assert.ok(cb);
  assert.equal(cb.minX, 300 - NODE_W / 2 - CLUSTER_PAD.left);
  assert.equal(cb.minY, 180 - NODE_H / 2 - CLUSTER_PAD.top);
  assert.equal(cb.maxX, 520 + NODE_W / 2 + CLUSTER_PAD.right);
  assert.equal(cb.maxY, 260 + NODE_H / 2 + CLUSTER_PAD.bottom);
  assert.equal(cb.cx, (cb.minX + cb.maxX) / 2);
  assert.equal(cb.cy, (cb.minY + cb.maxY) / 2);
});

test('computeDirectEdgeGeometry draws clipped direct Bezier curves and bows below-spine arcs downward', () => {
  const aAbove = { x: 240, y: 180, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };
  const bAbove = { x: 640, y: 180, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };
  const aBelow = { x: 240, y: 440, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };
  const bBelow = { x: 640, y: 460, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };

  // Solid link has proportional subtle bend and quadratic Bezier midpoint
  const solid = computeDirectEdgeGeometry(aAbove, bAbove, false);
  assert.ok(solid.pathD.startsWith('M ') && solid.pathD.includes(' Q '), solid.pathD);
  assert.equal(solid.sx, aAbove.x + NODE_W / 2 + 4);
  assert.equal(solid.tx, bAbove.x - NODE_W / 2 - 6);
  assert.ok(Math.abs(solid.lx - (0.25 * solid.sx + 0.5 * solid.mx + 0.25 * solid.tx)) < 1e-9);
  assert.ok(Math.abs(solid.ly - (0.25 * solid.sy + 0.5 * solid.my + 0.25 * solid.ty)) < 1e-9);

  // Short solid link bends proportionally less than a long link
  const nearB = { x: 430, y: 180, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };
  const shortSolid = computeDirectEdgeGeometry(aAbove, nearB, false);
  assert.ok(Math.abs(shortSolid.my - shortSolid.sy) < Math.abs(solid.my - solid.sy));

  // Arc above spine bows cleanly upward
  const arcAbove = computeDirectEdgeGeometry(aAbove, bAbove, true);
  assert.equal(arcAbove.bowsBelow, false);
  assert.ok(arcAbove.my < Math.min(arcAbove.sy, arcAbove.ty));
  assert.ok(arcAbove.ly < Math.min(arcAbove.sy, arcAbove.ty));

  // Arc with both endpoints below SPINE_Y bows cleanly downward
  const arcBelow = computeDirectEdgeGeometry(aBelow, bBelow, true);
  assert.equal(arcBelow.bowsBelow, true);
  assert.ok(arcBelow.my > Math.max(arcBelow.sy, arcBelow.ty));
  assert.ok(arcBelow.ly > Math.max(arcBelow.sy, arcBelow.ty));

  // Arc straddling SPINE_Y bows upward
  const arcStraddle = computeDirectEdgeGeometry(aAbove, bBelow, true);
  assert.equal(arcStraddle.bowsBelow, false);
  assert.ok(arcStraddle.my < Math.min(arcStraddle.sy, arcStraddle.ty));
});

test('computeCanvasBounds frames floating nodes outside spine, clusters, branches, and sweeping arcs', () => {
  const st = makeStory({
    timelines: [
      { id: 'main', title: 'Main', forkT: 0, offsetY: 0, length: 1200, color: '#FDBA74' },
      { id: 'br', title: 'Branch', parentId: 'main', forkT: 30, offsetY: -220, color: '#C7D2FE' },
    ],
    clusters: [{ id: 'cl-1', title: 'Group', color: '#86EFAC' }],
    nodes: [
      { id: 'n-left', kind: 'note', title: 'Far Left', timelineId: '', timelineT: 0, x: -120, y: 180, createdAt: '' },
      { id: 'n-c1', kind: 'note', title: 'C1', clusterId: 'cl-1', timelineId: 'main', timelineT: 20, x: 360, y: 460, createdAt: '' },
      { id: 'n-c2', kind: 'note', title: 'C2', clusterId: 'cl-1', timelineId: 'main', timelineT: 80, x: 1080, y: 460, createdAt: '' },
    ],
    edges: [
      { id: 'e-arc', sourceId: 'n-c1', targetId: 'n-c2', direction: 'directed', style: 'arc', label: 'callback' },
    ],
  });

  const bounds = computeCanvasBounds(st);
  // Includes far-left floating node outside 0..100% of spine
  assert.ok(bounds.minX <= -120 - NODE_W / 2);
  // Includes full 1200 px main spine
  assert.ok(bounds.maxX >= SPINE_X0 + 1200);
  // Includes downward-bowing arc label below y=460
  const geom = computeDirectEdgeGeometry(
    { x: 360, y: 460, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false },
    { x: 1080, y: 460, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false },
    true,
  );
  assert.ok(bounds.maxY >= geom.ly + 12);
});

test('alignNodes and distributeNodes deliver deterministic pixel alignment and timelineT sync', () => {
  const st = makeStory({
    clusters: [{ id: 'cl-1', title: 'Row', timelineId: 'main', timelineT: 10, color: '#C7D2FE' }],
    nodes: [
      { id: 'a', kind: 'note', title: 'A', clusterId: 'cl-1', timelineId: 'main', timelineT: 10, x: 216, y: 120, createdAt: '' },
      { id: 'b', kind: 'note', title: 'B', clusterId: 'cl-1', timelineId: 'main', timelineT: 50, x: 600, y: 200, createdAt: '' },
      { id: 'c', kind: 'note', title: 'C', clusterId: 'cl-1', timelineId: '', timelineT: 0, x: 800, y: 160, createdAt: '' },
    ],
  });

  // Align top -> all y = 120
  assert.equal(alignNodes(st, ['a', 'b', 'c'], 'top'), 3);
  assert.deepEqual(st.nodes.map((n) => n.y), [120, 120, 120]);

  // Distribute horizontally with exact 32px border gap: step = 168 + 32 = 200
  assert.equal(distributeNodes(st, ['a', 'b', 'c'], 'horizontal', 32), 3);
  assert.deepEqual(st.nodes.map((n) => n.x), [216, 416, 616]);
  // Anchored node b updated its timelineT cleanly from x=416
  assert.ok(Math.abs(st.nodes[1].timelineT - ((416 - SPINE_X0) / 960) * 100) < 1e-9);
  // Floating node c stayed floating (timelineT = 0)
  assert.equal(st.nodes[2].timelineT, 0);

  // Sync anchored cluster timelineT to average member X (416)
  syncAnchoredClusterTimelineT(st, 'cl-1');
  assert.ok(Math.abs(st.clusters[0].timelineT - ((416 - SPINE_X0) / 960) * 100) < 1e-9);

  // Distribute evenly (no gap) between x=216 and x=816 -> middle lands at 516
  st.nodes[2].x = 816;
  assert.equal(distributeNodes(st, ['a', 'b', 'c'], 'horizontal'), 3);
  assert.deepEqual(st.nodes.map((n) => n.x), [216, 516, 816]);

  // Align center_x -> all x = (216 + 816)/2 = 516
  assert.equal(alignNodes(st, ['a', 'b', 'c'], 'center_x'), 3);
  assert.deepEqual(st.nodes.map((n) => n.x), [516, 516, 516]);

  // Align bottom, center_y, left, right & vertical distribution with gap=20 (step = 62+20 = 82)
  st.nodes[0].y = 100;
  st.nodes[1].y = 220;
  st.nodes[2].y = 340;
  assert.equal(distributeNodes(st, ['a', 'b', 'c'], 'vertical', 20), 3);
  assert.deepEqual(st.nodes.map((n) => n.y), [100, 182, 264]);

  assert.equal(alignNodes(st, ['a', 'b', 'c'], 'center_y'), 3);
  assert.deepEqual(st.nodes.map((n) => n.y), [182, 182, 182]);

  st.nodes[0].x = 200;
  st.nodes[1].x = 500;
  st.nodes[2].x = 900;
  assert.equal(alignNodes(st, ['a', 'b', 'c'], 'left'), 3);
  assert.deepEqual(st.nodes.map((n) => n.x), [200, 200, 200]);

  st.nodes[2].x = 900;
  assert.equal(alignNodes(st, ['a', 'b', 'c'], 'right'), 3);
  assert.deepEqual(st.nodes.map((n) => n.x), [900, 900, 900]);

  st.nodes[0].y = 80;
  st.nodes[2].y = 240;
  assert.equal(alignNodes(st, ['a', 'b', 'c'], 'bottom'), 3);
  assert.deepEqual(st.nodes.map((n) => n.y), [240, 240, 240]);
});

test('routing.ts is deleted and canvas source has zero auto-layout overrides or idle hover dimming', () => {
  assert.equal(fs.existsSync(path.join(__dirname, 'src/routing.ts')), false, 'ui/src/routing.ts must be deleted');
  assert.equal(fs.existsSync(path.join(__dirname, 'routing_test.mjs')), false, 'ui/routing_test.mjs must be deleted');

  const canvasSrc = fs.readFileSync(path.join(__dirname, 'src/canvas.ts'), 'utf8');
  assert.ok(!canvasSrc.includes('computeVisualLayout'), 'canvas.ts must not call computeVisualLayout');
  assert.ok(!canvasSrc.includes('routeCanvasEdges'), 'canvas.ts must not call routeCanvasEdges');
  assert.ok(!canvasSrc.includes('hasEdgeFocus'), 'canvas.ts must not dim edges on hover/focus');
  assert.ok(!canvasSrc.includes("'0.18'") && !canvasSrc.includes("'0.22'"), 'canvas.ts must not contain hover edge dimming opacity');

  const stylesSrc = fs.readFileSync(path.join(__dirname, 'src/styles.css'), 'utf8');
  assert.ok(stylesSrc.includes('@container (max-width: 660px)'), 'styles.css must preserve 660px compact toolbar breakpoint');
});
