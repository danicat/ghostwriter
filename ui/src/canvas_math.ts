/**
 * Copyright 2026 Daniela Petruzalek
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { Story, StoryNode } from './types';

export const SPINE_X0 = 120;
export const SPINE_WIDTH = 960;
export const SPINE_MIN_WIDTH = 600;
export const SPINE_MAX_WIDTH = 6000;
export const SPINE_Y = 300;
export const NODE_W = 168;
export const NODE_H = 62;
export const CLUSTER_PAD = {
  left: 22,
  top: 34,
  right: 22,
  bottom: 22,
} as const;

export type AlignMode = 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom';
export type DistributeMode = 'horizontal' | 'vertical';

export interface ClusterBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
}

export interface AnchorBox {
  x: number;
  y: number;
  halfW: number;
  halfH: number;
  isCluster: boolean;
}

export interface DirectEdgeGeometry {
  sx: number;
  sy: number;
  mx: number;
  my: number;
  tx: number;
  ty: number;
  lx: number;
  ly: number;
  bowsBelow: boolean;
  pathD: string;
}

export interface CanvasBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function spineWidth(story: Story): number {
  const main = story.timelines.find((t) => t.id === 'main');
  const len = main?.length;
  if (typeof len === 'number' && Number.isFinite(len) && len >= SPINE_MIN_WIDTH) {
    return Math.min(SPINE_MAX_WIDTH, len);
  }
  return SPINE_WIDTH;
}

export function timelineX(t: number | undefined, story?: Story): number {
  const safeT = typeof t === 'number' && Number.isFinite(t) ? t : 0;
  const w = story ? spineWidth(story) : SPINE_WIDTH;
  return SPINE_X0 + (clamp(safeT, 0, 100) / 100) * w;
}

export function timelineY(story: Story, timelineId: string): number {
  const tl = story.timelines.find((t) => t.id === timelineId);
  return SPINE_Y + (tl ? tl.offsetY : 0);
}

export function timelineTFromX(x: number, story: Story): number {
  const sw = spineWidth(story);
  return clamp(((x - SPINE_X0) / sw) * 100, 0, 100);
}

export function resizeStorySpine(story: Story, nextWidth: number): void {
  const main = story.timelines.find((t) => t.id === 'main');
  if (!main) return;
  const oldW = spineWidth(story);
  const clamped = Math.round(clamp(nextWidth, SPINE_MIN_WIDTH, SPINE_MAX_WIDTH));
  if (clamped === oldW) return;
  const ratio = oldW / clamped;
  main.length = clamped;

  for (const n of story.nodes) {
    if (n.timelineId) {
      n.timelineT = clamp(((n.x - SPINE_X0) / clamped) * 100, 0, 100);
    }
  }
  for (const cl of story.clusters) {
    if (cl.timelineId && cl.timelineT != null) {
      cl.timelineT = clamp(cl.timelineT * ratio, 0, 100);
    }
  }
  for (const tl of story.timelines) {
    if (tl.id === 'main') continue;
    tl.forkT = clamp(tl.forkT * ratio, 2, 96);
    if (tl.mergeT != null) {
      tl.mergeT = clamp(tl.mergeT * ratio, tl.forkT + 4, 99);
    }
  }
}

export function computeClusterBounds(story: Story): Map<string, ClusterBounds> {
  const bounds = new Map<string, ClusterBounds>();
  for (const cl of story.clusters) {
    const members = story.nodes.filter((n) => n.clusterId === cl.id);
    if (members.length === 0) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of members) {
      minX = Math.min(minX, n.x - NODE_W / 2 - CLUSTER_PAD.left);
      minY = Math.min(minY, n.y - NODE_H / 2 - CLUSTER_PAD.top);
      maxX = Math.max(maxX, n.x + NODE_W / 2 + CLUSTER_PAD.right);
      maxY = Math.max(maxY, n.y + NODE_H / 2 + CLUSTER_PAD.bottom);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    bounds.set(cl.id, {
      minX,
      minY,
      maxX,
      maxY,
      cx,
      cy,
      halfW: (maxX - minX) / 2,
      halfH: (maxY - minY) / 2,
    });
  }
  return bounds;
}

export function clipToBox(
  box: { x: number; y: number; halfW: number; halfH: number },
  towardX: number,
  towardY: number,
  pad = 4,
): { x: number; y: number } {
  const dx = towardX - box.x;
  const dy = towardY - box.y;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: box.x, y: box.y };
  const tx = Math.abs(dx) > 0.001 ? (box.halfW + pad) / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 0.001 ? (box.halfH + pad) / Math.abs(dy) : Infinity;
  const t = Math.min(1, Math.min(tx, ty));
  return { x: box.x + dx * t, y: box.y + dy * t };
}

/**
 * Computes a clean direct quadratic Bezier edge between clipped borders of two
 * node or cluster endpoints.
 * - Solid links use a subtle bend proportional to endpoint distance.
 * - Dashed narrative arcs bow cleanly above the endpoints, or below when both
 *   endpoints sit below the main Sacred Timeline spine (`SPINE_Y`).
 */
export function computeDirectEdgeGeometry(
  src: AnchorBox,
  dst: AnchorBox,
  isArc: boolean,
): DirectEdgeGeometry {
  const startPt = clipToBox(src, dst.x, dst.y, src.isCluster ? 2 : 4);
  const endPt = clipToBox(dst, src.x, src.y, dst.isCluster ? 4 : 6);
  const sx = startPt.x;
  const sy = startPt.y;
  const tx = endPt.x;
  const ty = endPt.y;
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy) || 1;

  let mx: number;
  let my: number;
  let bowsBelow = false;
  if (isArc) {
    const bow = Math.min(160, Math.max(64, dist * 0.3));
    mx = (sx + tx) / 2;
    bowsBelow = src.y > SPINE_Y && dst.y > SPINE_Y;
    my = bowsBelow ? Math.max(sy, ty) + bow : Math.min(sy, ty) - bow;
  } else {
    const bend = Math.min(24, dist * 0.12);
    mx = (sx + tx) / 2 - (dy / dist) * bend;
    my = (sy + ty) / 2 + (dx / dist) * bend;
  }

  // Midpoint on quadratic Bezier at t = 0.5
  const lx = 0.25 * sx + 0.5 * mx + 0.25 * tx;
  const ly = 0.25 * sy + 0.5 * my + 0.25 * ty;

  return {
    sx,
    sy,
    mx,
    my,
    tx,
    ty,
    lx,
    ly,
    bowsBelow,
    pathD: `M ${sx} ${sy} Q ${mx} ${my} ${tx} ${ty}`,
  };
}

function quadBezierAt(p0: number, p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return u * u * p0 + 2 * u * t * p1 + t * t * p2;
}

/**
 * Computes exact framing bounds for fitCanvas() across all real timelines,
 * node cards, cluster hulls, and direct edges / narrative arcs (including labels).
 */
export function computeCanvasBounds(story: Story): CanvasBounds {
  const sw = spineWidth(story);
  let minX = SPINE_X0 - 40;
  let maxX = SPINE_X0 + sw + 80;
  let minY = SPINE_Y - 120;
  let maxY = SPINE_Y + 120;

  for (const tl of story.timelines) {
    const y = SPINE_Y + tl.offsetY;
    minY = Math.min(minY, y - 54);
    maxY = Math.max(maxY, y + 60);
  }

  for (const n of story.nodes) {
    minX = Math.min(minX, n.x - NODE_W / 2);
    maxX = Math.max(maxX, n.x + NODE_W / 2);
    minY = Math.min(minY, n.y - NODE_H / 2);
    maxY = Math.max(maxY, n.y + NODE_H / 2);
  }

  const clusterBounds = computeClusterBounds(story);
  for (const cb of clusterBounds.values()) {
    minX = Math.min(minX, cb.minX);
    maxX = Math.max(maxX, cb.maxX);
    minY = Math.min(minY, cb.minY);
    maxY = Math.max(maxY, cb.maxY);
  }

  const nodeMap = new Map<string, StoryNode>(story.nodes.map((n) => [n.id, n]));
  const endpointAnchor = (id: string): AnchorBox | null => {
    const n = nodeMap.get(id);
    if (n) return { x: n.x, y: n.y, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };
    const cb = clusterBounds.get(id);
    if (cb) return { x: cb.cx, y: cb.cy, halfW: cb.halfW, halfH: cb.halfH, isCluster: true };
    return null;
  };

  for (const e of story.edges) {
    const src = endpointAnchor(e.sourceId);
    const dst = endpointAnchor(e.targetId);
    if (!src || !dst) continue;
    const isArc = e.style === 'arc';
    const g = computeDirectEdgeGeometry(src, dst, isArc);

    const sampleT = [0, 0.5, 1];
    const denomX = g.sx - 2 * g.mx + g.tx;
    if (Math.abs(denomX) > 1e-6) {
      const tx = (g.sx - g.mx) / denomX;
      if (tx > 0 && tx < 1) sampleT.push(tx);
    }
    const denomY = g.sy - 2 * g.my + g.ty;
    if (Math.abs(denomY) > 1e-6) {
      const ty = (g.sy - g.my) / denomY;
      if (ty > 0 && ty < 1) sampleT.push(ty);
    }
    for (const t of sampleT) {
      const px = quadBezierAt(g.sx, g.mx, g.tx, t);
      const py = quadBezierAt(g.sy, g.my, g.ty, t);
      minX = Math.min(minX, px - 8);
      maxX = Math.max(maxX, px + 8);
      minY = Math.min(minY, py - 8);
      maxY = Math.max(maxY, py + 8);
    }

    const displayLabel = e.label || (isArc ? 'arc' : '');
    if (displayLabel) {
      const halfLabelW = displayLabel.length * 3.5 + 10;
      minX = Math.min(minX, g.lx - halfLabelW);
      maxX = Math.max(maxX, g.lx + halfLabelW);
      minY = Math.min(minY, g.ly - 12);
      maxY = Math.max(maxY, g.ly + 12);
    }
  }

  return { minX, minY, maxX, maxY };
}

function resolveTargetNodes(story: Story, nodeIds: readonly string[]): StoryNode[] {
  const byId = new Map<string, StoryNode>(story.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const targets: StoryNode[] = [];
  for (const id of nodeIds) {
    if (seen.has(id)) continue;
    const node = byId.get(id);
    if (!node) continue;
    seen.add(id);
    targets.push(node);
  }
  return targets;
}

/**
 * Deterministic pixel alignment on explicit node IDs (matches Go
 * `position_story_elements` pixel-for-pixel). Updates `timelineT` for anchored
 * nodes whenever `x` changes so tethers stay straight.
 */
export function alignNodes(story: Story, nodeIds: readonly string[], mode: AlignMode): number {
  const targets = resolveTargetNodes(story, nodeIds);
  if (targets.length < 2) return 0;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of targets) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const updatesX = mode === 'left' || mode === 'center_x' || mode === 'right';

  for (const n of targets) {
    switch (mode) {
      case 'left': n.x = minX; break;
      case 'center_x': n.x = centerX; break;
      case 'right': n.x = maxX; break;
      case 'top': n.y = minY; break;
      case 'center_y': n.y = centerY; break;
      case 'bottom': n.y = maxY; break;
    }
    if (updatesX && n.timelineId) {
      n.timelineT = timelineTFromX(n.x, story);
    }
  }
  return targets.length;
}

/**
 * Deterministic horizontal or vertical distribution on explicit node IDs
 * (matches Go `position_story_elements` pixel-for-pixel).
 * - When `gapPx` is finite: anchors the first (leftmost/topmost) card and places
 *   subsequent cards with exact `gapPx` border-to-border spacing (`NODE_W + gapPx`
 *   or `NODE_H + gapPx` between centers).
 * - When `gapPx` is omitted: keeps the first and last cards fixed and spaces
 *   intermediate cards evenly between them.
 */
export function distributeNodes(
  story: Story,
  nodeIds: readonly string[],
  mode: DistributeMode,
  gapPx?: number,
): number {
  const targets = resolveTargetNodes(story, nodeIds);
  if (targets.length < 2) return 0;

  const hasGap = typeof gapPx === 'number' && Number.isFinite(gapPx);
  if (!hasGap && targets.length < 3) return 0;

  const orderIdx = new Map<string, number>(targets.map((n, i) => [n.id, i]));
  const sorted = [...targets].sort((a, b) => {
    if (mode === 'horizontal') {
      if (a.x !== b.x) return a.x - b.x;
      if (a.y !== b.y) return a.y - b.y;
    } else {
      if (a.y !== b.y) return a.y - b.y;
      if (a.x !== b.x) return a.x - b.x;
    }
    return (orderIdx.get(a.id) ?? 0) - (orderIdx.get(b.id) ?? 0);
  });

  if (mode === 'horizontal') {
    if (hasGap) {
      const startX = sorted[0].x;
      const step = NODE_W + gapPx!;
      for (let i = 0; i < sorted.length; i++) {
        sorted[i].x = startX + i * step;
        if (sorted[i].timelineId) {
          sorted[i].timelineT = timelineTFromX(sorted[i].x, story);
        }
      }
    } else {
      const startX = sorted[0].x;
      const endX = sorted[sorted.length - 1].x;
      const step = (endX - startX) / (sorted.length - 1);
      for (let i = 1; i < sorted.length - 1; i++) {
        sorted[i].x = startX + i * step;
        if (sorted[i].timelineId) {
          sorted[i].timelineT = timelineTFromX(sorted[i].x, story);
        }
      }
    }
  } else {
    if (hasGap) {
      const startY = sorted[0].y;
      const step = NODE_H + gapPx!;
      for (let i = 0; i < sorted.length; i++) {
        sorted[i].y = startY + i * step;
      }
    } else {
      const startY = sorted[0].y;
      const endY = sorted[sorted.length - 1].y;
      const step = (endY - startY) / (sorted.length - 1);
      for (let i = 1; i < sorted.length - 1; i++) {
        sorted[i].y = startY + i * step;
      }
    }
  }

  return sorted.length;
}

/**
 * Recomputes an anchored cluster's `timelineT` from its member nodes' average X
 * coordinate so the cluster tether stays centered after member moves or alignment.
 */
export function syncAnchoredClusterTimelineT(story: Story, clusterId: string): void {
  const cl = story.clusters.find((c) => c.id === clusterId);
  if (!cl || !cl.timelineId) return;
  const members = story.nodes.filter((n) => n.clusterId === clusterId);
  if (members.length === 0) return;
  const avgX = members.reduce((sum, n) => sum + n.x, 0) / members.length;
  cl.timelineT = timelineTFromX(avgX, story);
}
