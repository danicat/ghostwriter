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

import type { Story, StoryEdge, Timeline } from './types';

export interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ClusterLayout {
  id: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
  headerRect: Rect;
  titleLabel: string;
  pillW: number;
}

export interface BranchLayout {
  id: string;
  title: string;
  pathD: string;
  segments: Segment[];
  forkPt: Point;
  mergePt: Point | null;
  runStartX: number;
  runEndX: number;
  pillRect: Rect;
  pillW: number;
  pillH: number;
  narrative?: string;
  narrativeX?: number;
  narrativeY?: number;
}

export interface VisualCanvasLayout {
  spineOrigin: number;
  spineLength: number;
  spineCenter: number;
  nodePos: Map<string, Point>;
  /** Spine Y per timeline. */
  timelineAxis: Map<string, number>;
  /** Alias for horizontal spine Y per timeline. */
  timelineY: Map<string, number>;
  clusters: Map<string, ClusterLayout>;
  branches: Map<string, BranchLayout>;
  branchPillRects: Rect[];
  nodeRects: Map<string, Rect>;
  clusterHeaderRects: Rect[];
  globalMinX: number;
  globalMaxX: number;
  globalMinY: number;
  globalMaxY: number;
}

export interface RoutedEdge {
  edge: StoryEdge;
  isArc: boolean;
  pathD: string;
  segments: Segment[];
  label: string;
  labelX: number;
  labelY: number;
  labelW: number;
  labelH: number;
  labelRect: Rect | null;
}

const PHI = 1.61803398875;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // ~2.39996 rad (137.5°)

export function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return !(
    a.x2 + pad <= b.x1 ||
    a.x1 - pad >= b.x2 ||
    a.y2 + pad <= b.y1 ||
    a.y1 - pad >= b.y2
  );
}

/**
 * Liang-Barsky exact segment-vs-AABB intersection test (with optional padding).
 */
export function segmentIntersectsRect(seg: Segment, r: Rect, pad = 0): boolean {
  const minX = r.x1 - pad;
  const maxX = r.x2 + pad;
  const minY = r.y1 - pad;
  const maxY = r.y2 + pad;
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;

  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, seg.x1 - minX],
    [dx, maxX - seg.x1],
    [-dy, seg.y1 - minY],
    [dy, maxY - seg.y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

function evalCubic(p0: Point, p1: Point, p2: Point, p3: Point, u: number): Point {
  const inv = 1 - u;
  return {
    x: inv * inv * inv * p0.x + 3 * inv * inv * u * p1.x + 3 * inv * u * u * p2.x + u * u * u * p3.x,
    y: inv * inv * inv * p0.y + 3 * inv * inv * u * p1.y + 3 * inv * u * u * p2.y + u * u * u * p3.y,
  };
}

function sampleCubicSegments(p0: Point, p1: Point, p2: Point, p3: Point, steps = 24): Segment[] {
  const segs: Segment[] = [];
  let prev = p0;
  for (let i = 1; i <= steps; i++) {
    const pt = evalCubic(p0, p1, p2, p3, i / steps);
    segs.push({ x1: prev.x, y1: prev.y, x2: pt.x, y2: pt.y });
    prev = pt;
  }
  return segs;
}

function sampleQuadraticSegments(s: Point, m: Point, t: Point, steps = 18): Segment[] {
  const segs: Segment[] = [];
  let prev = s;
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const inv = 1 - u;
    const pt: Point = {
      x: inv * inv * s.x + 2 * inv * u * m.x + u * u * t.x,
      y: inv * inv * s.y + 2 * inv * u * m.y + u * u * t.y,
    };
    segs.push({ x1: prev.x, y1: prev.y, x2: pt.x, y2: pt.y });
    prev = pt;
  }
  return segs;
}

/**
 * Computes a comfortable organic horizontal spine length using golden-ratio
 * pacing so dense stories breathe naturally across both horizontal and vertical
 * space instead of stretching into a flat 7:1 ribbon.
 */
export function storySpineLength(story: Story): number {
  const main = story.timelines.find((t) => t.id === 'main');
  const raw = typeof main?.length === 'number' && Number.isFinite(main.length) ? main.length : 960;
  const clamped = Math.max(600, Math.min(6000, raw));
  const mainNodes = story.nodes.filter((n) => !n.timelineId || n.timelineId === 'main').length;
  if (mainNodes <= 5) {
    return Math.min(clamped, 1180);
  }
  // Golden-ratio horizontal pitch (~148px per beat) paired with Fibonacci vertical tiers
  const organicTarget = Math.round(Math.max(980, Math.min(2200, mainNodes * 148)));
  return Math.min(clamped, organicTarget);
}

/**
 * Computes a clean, organic golden-ratio mind-map visual layout around the
 * horizontal Sacred Timeline without mutating canonical `story.json` coordinates.
 */
export function computeVisualLayout(
  story: Story,
  nodeW: number,
  nodeH: number,
  spineY = 300,
  spineX0 = 120,
): VisualCanvasLayout {
  const spineLength = storySpineLength(story);
  const rawMain = story.timelines.find((t) => t.id === 'main');
  const rawLength = typeof rawMain?.length === 'number' && Number.isFinite(rawMain.length)
    ? Math.max(600, Math.min(6000, rawMain.length))
    : 960;

  const alongX = (t: number): number => spineX0 + (Math.max(0, Math.min(100, t)) / 100) * spineLength;

  const nodePos = new Map<string, Point>();
  const mainNodesSorted = story.nodes
    .filter((n) => !n.timelineId || n.timelineId === 'main')
    .sort((a, b) => (a.timelineT ?? 0) - (b.timelineT ?? 0) || a.x - b.x);

  // Determine single-side leaf-cluster hemisphere per cluster (Clusters are leaf
  // concept groups on ONE side of the horizontal tree trunk, NOT chapter boxes
  // straddling both sides — only spanning both sides in the rare case where a
  // cluster explicitly groups nodes pinned to opposite-side non-main branches).
  const clusterSide = new Map<string, -1 | 1>();
  const clustersChrono = [...story.clusters]
    .map((cl) => {
      const members = story.nodes.filter((n) => n.clusterId === cl.id);
      const minT = members.length > 0
        ? Math.min(...members.map((m) => m.timelineT ?? 50))
        : (cl.timelineT ?? 50);
      return { cl, members, minT };
    })
    .filter((x) => x.members.length > 0)
    .sort((a, b) => a.minT - b.minT);

  clustersChrono.forEach(({ cl }, idx) => {
    clusterSide.set(cl.id, idx % 2 === 0 ? -1 : 1);
  });

  // Track each member's local chronological index inside its leaf cluster
  const clusterMemberOrder = new Map<string, number>();
  for (const { members } of clustersChrono) {
    const sorted = [...members].sort((a, b) => (a.timelineT ?? 0) - (b.timelineT ?? 0) || a.x - b.x);
    sorted.forEach((m, i) => clusterMemberOrder.set(m.id, i));
  }

  const unclusteredMain = mainNodesSorted.filter((n) => !n.clusterId || !clusterSide.has(n.clusterId));
  const unclusteredIndexMap = new Map<string, number>(unclusteredMain.map((n, idx) => [n.id, idx]));

  let mainMinY = spineY - 125;
  let mainMaxY = spineY + 125;

  // Give unclustered trunk leaves comfortable horizontal breathing when raw T values are nearly identical (e.g. 8% & 9%)
  const unclusteredVisualX = new Map<string, number>();
  let prevUnclusteredX = -Infinity;
  for (const n of unclusteredMain) {
    const t = n.timelineId
      ? Math.max(0, Math.min(100, n.timelineT ?? 0))
      : Math.max(0, Math.min(100, ((n.x - spineX0) / rawLength) * 100));
    let vx = alongX(t);
    if (vx - prevUnclusteredX < 105) {
      vx = prevUnclusteredX + 105;
    }
    unclusteredVisualX.set(n.id, vx);
    prevUnclusteredX = vx;
  }

  for (const n of story.nodes) {
    const t = n.timelineId
      ? Math.max(0, Math.min(100, n.timelineT ?? 0))
      : Math.max(0, Math.min(100, ((n.x - spineX0) / rawLength) * 100));
    const baseVx = n.timelineId ? alongX(t) : spineX0 + ((n.x - spineX0) / rawLength) * spineLength;

    if (!n.timelineId || n.timelineId === 'main') {
      const clSide = n.clusterId ? clusterSide.get(n.clusterId) : undefined;
      if (clSide !== undefined) {
        // Single-side leaf cluster: compact 2-tier organic leaf canopy on ONE side of the trunk
        const localIdx = clusterMemberOrder.get(n.id) ?? 0;
        const row = localIdx % 2; // 0 = inner bough leaves, 1 = outer canopy leaves
        const baseTier = row === 0 ? 124 : Math.round(124 * PHI + 40); // 124px and 241px
        const wave = Math.round(Math.sin((localIdx + 1) * GOLDEN_ANGLE) * 10);
        const vy = spineY + clSide * (baseTier + wave);
        nodePos.set(n.id, { x: baseVx, y: vy });
        mainMinY = Math.min(mainMinY, vy - nodeH / 2 - 48);
        mainMaxY = Math.max(mainMaxY, vy + nodeH / 2 + 38);
      } else {
        // Unclustered trunk leaves: gentle organic fan above/below the trunk
        const idx = unclusteredIndexMap.get(n.id) ?? 0;
        const rawDy = n.y - spineY;
        const side = Math.abs(rawDy) > 12 ? (rawDy < 0 ? -1 : 1) : (idx % 2 === 0 ? -1 : 1);
        const tier = idx % 2 === 0 ? 126 : Math.round(126 * PHI); // 126px / 204px
        const vy = spineY + side * tier;
        const vx = unclusteredVisualX.get(n.id) ?? baseVx;
        nodePos.set(n.id, { x: vx, y: vy });
        mainMinY = Math.min(mainMinY, vy - nodeH / 2 - 44);
        mainMaxY = Math.max(mainMaxY, vy + nodeH / 2 + 34);
      }
    } else {
      nodePos.set(n.id, { x: baseVx, y: n.y });
    }
  }

  // Spread non-main branches cleanly above (offsetY <= 0) and below (offsetY > 0)
  // the main constellation with generous golden-ratio breathing room.
  const timelineAxis = new Map<string, number>();
  timelineAxis.set('main', spineY);

  const upperBranches: Timeline[] = [];
  const lowerBranches: Timeline[] = [];
  for (const tl of story.timelines) {
    if (tl.id === 'main') continue;
    if (tl.offsetY <= 0) upperBranches.push(tl);
    else lowerBranches.push(tl);
  }
  upperBranches.sort((a, b) => b.offsetY - a.offsetY);
  lowerBranches.sort((a, b) => a.offsetY - b.offsetY);

  const BRANCH_GAP = 180;
  let upperCursor = Math.min(mainMinY - 110, spineY - 380);
  for (const tl of upperBranches) {
    const rawY = spineY + tl.offsetY;
    const effY = Math.min(rawY, upperCursor);
    timelineAxis.set(tl.id, effY);
    upperCursor = effY - BRANCH_GAP;
  }

  let lowerCursor = Math.max(mainMaxY + 110, spineY + 380);
  for (const tl of lowerBranches) {
    const rawY = spineY + tl.offsetY;
    const effY = Math.max(rawY, lowerCursor);
    timelineAxis.set(tl.id, effY);
    lowerCursor = effY + BRANCH_GAP;
  }

  // Place branch-anchored nodes gracefully on their branch's outer side,
  // keeping nodes within [forkT, mergeT] on the flat branch rail past the fork sweep.
  for (const n of story.nodes) {
    if (!n.timelineId || n.timelineId === 'main') continue;
    const brY = timelineAxis.get(n.timelineId);
    if (brY === undefined) continue;
    const tl = story.timelines.find((t) => t.id === n.timelineId);
    const p = nodePos.get(n.id)!;
    const inBranchSpan = !tl || (n.timelineT ?? 0) >= tl.forkT - 2;
    if (tl && inBranchSpan) {
      const minRailX = Math.min(spineX0 + spineLength - 50, alongX(tl.forkT) + 125);
      if (p.x < minRailX) p.x = minRailX;
      if (tl.mergeT != null && tl.mergeT > tl.forkT + 8) {
        const maxRailX = Math.max(minRailX + 20, alongX(tl.mergeT) - 125);
        if (p.x > maxRailX) p.x = maxRailX;
      }
      const isUpper = brY < spineY;
      p.y = isUpper ? brY - 76 : brY + 76;
    } else {
      // Legacy pre-fork node: keep its chronological X on the left and fan organically above/below main
      const isUpper = brY < spineY;
      const preIdx = story.nodes.indexOf(n);
      p.y = isUpper ? spineY - (preIdx % 2 === 0 ? 128 : 228) : spineY + (preIdx % 2 === 0 ? 128 : 228);
    }
  }

  // De-overlap any cards that land close together while strictly preserving
  // single-side leaf-cluster hemispheres (never pushing a cluster leaf across spineY).
  const orderedNodes = [...story.nodes].sort(
    (a, b) => nodePos.get(a.id)!.x - nodePos.get(b.id)!.x || nodePos.get(a.id)!.y - nodePos.get(b.id)!.y,
  );
  const PAD_X = 24;
  const PAD_Y = 30;
  for (let pass = 0; pass < 8; pass++) {
    let anyMoved = false;
    for (let i = 0; i < orderedNodes.length; i++) {
      for (let j = i + 1; j < orderedNodes.length; j++) {
        const na = orderedNodes[i];
        const nb = orderedNodes[j];
        const pa = nodePos.get(na.id)!;
        const pb = nodePos.get(nb.id)!;
        if (Math.abs(pa.x - pb.x) < nodeW + PAD_X && Math.abs(pa.y - pb.y) < nodeH + PAD_Y) {
          const shift = (nodeH + PAD_Y - Math.abs(pa.y - pb.y)) / 2 + 4;
          if (pa.y <= pb.y) {
            pa.y -= shift;
            pb.y += shift;
          } else {
            pa.y += shift;
            pb.y -= shift;
          }
          // Keep single-side cluster leaves strictly on their assigned side of spineY
          for (const [node, pt] of [[na, pa], [nb, pb]] as const) {
            const side = node.clusterId ? clusterSide.get(node.clusterId) : undefined;
            if (side === -1 && pt.y > spineY - nodeH / 2 - 42) {
              pt.y = spineY - nodeH / 2 - 42;
            } else if (side === 1 && pt.y < spineY + nodeH / 2 + 42) {
              pt.y = spineY + nodeH / 2 + 42;
            }
          }
          anyMoved = true;
        }
      }
    }
    if (!anyMoved) break;
  }

  // Finalize node rects, soft mind-map clusters, and organic sweeping branches
  const nodeRects = new Map<string, Rect>();
  let globalMinX = spineX0;
  let globalMaxX = spineX0 + spineLength;
  let globalMinY = spineY - 40;
  let globalMaxY = spineY + 40;

  for (const n of story.nodes) {
    const p = nodePos.get(n.id)!;
    const r: Rect = {
      x1: p.x - nodeW / 2,
      y1: p.y - nodeH / 2,
      x2: p.x + nodeW / 2,
      y2: p.y + nodeH / 2,
    };
    nodeRects.set(n.id, r);
    globalMinX = Math.min(globalMinX, r.x1);
    globalMaxX = Math.max(globalMaxX, r.x2);
    globalMinY = Math.min(globalMinY, r.y1);
    globalMaxY = Math.max(globalMaxY, r.y2);
  }

  for (const axisVal of timelineAxis.values()) {
    globalMinY = Math.min(globalMinY, axisVal - 30);
    globalMaxY = Math.max(globalMaxY, axisVal + 30);
  }

  // Soft mind-map cluster neighborhoods with generous airy padding
  const clusters = new Map<string, ClusterLayout>();
  const clusterHeaderRects: Rect[] = [];
  for (const cl of story.clusters) {
    const members = story.nodes.filter((n) => n.clusterId === cl.id);
    if (members.length === 0) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of members) {
      const p = nodePos.get(m.id)!;
      minX = Math.min(minX, p.x - nodeW / 2 - 32);
      minY = Math.min(minY, p.y - nodeH / 2 - 46);
      maxX = Math.max(maxX, p.x + nodeW / 2 + 32);
      maxY = Math.max(maxY, p.y + nodeH / 2 + 28);
    }
    const rawTitle = cl.timelineId ? `${cl.title} · ${Math.round(cl.timelineT ?? 50)}%` : cl.title;
    const titleLabel = rawTitle.length > 52 ? rawTitle.slice(0, 51) + '…' : rawTitle;
    const pillW = Math.max(82, titleLabel.length * 6.8 + 32);
    const headerRect: Rect = {
      x1: minX + 14,
      y1: minY + 8,
      x2: minX + 14 + pillW,
      y2: minY + 30,
    };
    clusterHeaderRects.push(headerRect);
    globalMinX = Math.min(globalMinX, minX, headerRect.x1);
    globalMaxX = Math.max(globalMaxX, maxX, headerRect.x2);
    globalMinY = Math.min(globalMinY, minY);
    globalMaxY = Math.max(globalMaxY, maxY);
    clusters.set(cl.id, {
      id: cl.id,
      minX,
      minY,
      maxX,
      maxY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      halfW: (maxX - minX) / 2,
      halfH: (maxY - minY) / 2,
      headerRect,
      titleLabel,
      pillW,
    });
  }

  // Organic sweeping Loki branches with cluster-header clearance & collision-free pills
  const branches = new Map<string, BranchLayout>();
  const branchPillRects: Rect[] = [];
  const allNodeRectList = [...nodeRects.values()];
  const allSpineAxes = [...timelineAxis.values()];

  const branchPillOverlaps = (r: Rect): boolean => {
    for (const nr of allNodeRectList) {
      if (rectsOverlap(r, nr, 6)) return true;
    }
    for (const hr of clusterHeaderRects) {
      if (rectsOverlap(r, hr, 6)) return true;
    }
    for (const ax of allSpineAxes) {
      if (r.y1 - 5 < ax && r.y2 + 5 > ax) return true;
    }
    for (const bp of branchPillRects) {
      if (rectsOverlap(r, bp, 6)) return true;
    }
    return false;
  };

  for (const tl of story.timelines) {
    if (tl.id === 'main') continue;
    const parentAxis = timelineAxis.get(tl.parentId || 'main') ?? spineY;
    const axis = timelineAxis.get(tl.id) ?? spineY;
    const endX = spineX0 + spineLength;
    const rawForkX = alongX(tl.forkT);
    const sweep = 115;

    const forkCandidates: number[] = [rawForkX];
    for (const hr of clusterHeaderRects) {
      if (rawForkX >= hr.x1 - sweep && rawForkX <= hr.x2 + 30) {
        forkCandidates.push(hr.x2 + 18, hr.x1 - 24);
      }
    }
    forkCandidates.push(rawForkX + 40, rawForkX - 40, rawForkX + 80, rawForkX - 80);

    let forkX = rawForkX;
    let runStartX = Math.min(endX - 50, forkX + sweep);
    let forkSegs: Segment[] = [];
    for (const cand of forkCandidates) {
      const clampedX = Math.max(spineX0 + 16, Math.min(endX - sweep - 20, cand));
      const rStart = Math.min(endX - 50, clampedX + sweep);
      const segs = sampleCubicSegments(
        { x: clampedX, y: parentAxis },
        { x: clampedX + sweep * 0.55, y: parentAxis },
        { x: rStart - sweep * 0.55, y: axis },
        { x: rStart, y: axis },
        20,
      );
      const hitsHeader = segs.some((s) => clusterHeaderRects.some((hr) => segmentIntersectsRect(s, hr, 4)));
      if (!hitsHeader) {
        forkX = clampedX;
        runStartX = rStart;
        forkSegs = segs;
        break;
      }
      if (forkSegs.length === 0) {
        forkX = clampedX;
        runStartX = rStart;
        forkSegs = segs;
      }
    }

    let pathD = `M ${forkX} ${parentAxis} C ${forkX + sweep * 0.55} ${parentAxis}, ${runStartX - sweep * 0.55} ${axis}, ${runStartX} ${axis}`;
    const segments: Segment[] = [...forkSegs];
    let mergePt: Point | null = null;

    if (tl.mergeT != null && tl.mergeT > tl.forkT + 8) {
      const rawMergeX = alongX(tl.mergeT);
      const mergeCandidates: number[] = [rawMergeX];
      for (const hr of clusterHeaderRects) {
        if (rawMergeX >= hr.x1 - 30 && rawMergeX <= hr.x2 + sweep) {
          mergeCandidates.push(hr.x1 - 18, hr.x2 + 24);
        }
      }
      mergeCandidates.push(rawMergeX - 40, rawMergeX + 40);

      let mergeX = rawMergeX;
      let runEndX = Math.max(runStartX + 36, mergeX - sweep);
      let mergeSegs: Segment[] = [];
      for (const cand of mergeCandidates) {
        const clampedM = Math.max(runStartX + 60, Math.min(endX - 12, cand));
        const rEnd = Math.max(runStartX + 36, clampedM - sweep);
        const segs = sampleCubicSegments(
          { x: rEnd, y: axis },
          { x: rEnd + sweep * 0.55, y: axis },
          { x: clampedM - sweep * 0.55, y: parentAxis },
          { x: clampedM, y: parentAxis },
          20,
        );
        const hitsHeader = segs.some((s) => clusterHeaderRects.some((hr) => segmentIntersectsRect(s, hr, 4)));
        if (!hitsHeader) {
          mergeX = clampedM;
          runEndX = rEnd;
          mergeSegs = segs;
          break;
        }
        if (mergeSegs.length === 0) {
          mergeX = clampedM;
          runEndX = rEnd;
          mergeSegs = segs;
        }
      }
      pathD += ` L ${runEndX} ${axis} C ${runEndX + sweep * 0.55} ${axis}, ${mergeX - sweep * 0.55} ${parentAxis}, ${mergeX} ${parentAxis}`;
      segments.push({ x1: runStartX, y1: axis, x2: runEndX, y2: axis }, ...mergeSegs);
      mergePt = { x: mergeX, y: parentAxis };
    } else {
      pathD += ` L ${endX} ${axis}`;
      segments.push({ x1: runStartX, y1: axis, x2: endX, y2: axis });
    }

    const brTitle = tl.title.length > 40 ? tl.title.slice(0, 39) + '…' : tl.title;
    const pillW = Math.max(88, brTitle.length * 6.8 + 18);
    const pillH = 20;
    const isUpper = axis < parentAxis;
    const primaryY = isUpper ? axis + 10 : axis - 30;
    const altY = isUpper ? axis - 30 : axis + 10;
    const labelXs = [runStartX + 10, runStartX + 110, runStartX + 210, runStartX - 50, runStartX + 310];

    let pillRect: Rect | null = null;
    for (const py of [primaryY, altY]) {
      for (const px of labelXs) {
        const cand: Rect = { x1: px, y1: py, x2: px + pillW, y2: py + pillH };
        if (!branchPillOverlaps(cand)) {
          pillRect = cand;
          break;
        }
      }
      if (pillRect) break;
    }
    if (!pillRect) {
      pillRect = { x1: runStartX + 10, y1: primaryY, x2: runStartX + 10 + pillW, y2: primaryY + pillH };
    }

    branchPillRects.push(pillRect);
    globalMinX = Math.min(globalMinX, pillRect.x1);
    globalMaxX = Math.max(globalMaxX, pillRect.x2);
    globalMinY = Math.min(globalMinY, pillRect.y1, axis - 18);
    globalMaxY = Math.max(globalMaxY, pillRect.y2, axis + 18);

    const brNarrative = tl.narrative?.trim()
      ? (tl.narrative.trim().length > 52 ? tl.narrative.trim().slice(0, 51) + '…' : tl.narrative.trim())
      : '';

    branches.set(tl.id, {
      id: tl.id,
      title: brTitle,
      pathD,
      segments,
      forkPt: { x: forkX, y: parentAxis },
      mergePt,
      runStartX,
      runEndX: mergePt ? Math.max(runStartX + 36, mergePt.x - sweep) : endX,
      pillRect,
      pillW,
      pillH,
      narrative: brNarrative || undefined,
      narrativeX: pillRect.x1 + 4,
      narrativeY: pillRect.y2 + 14,
    });
  }

  return {
    spineOrigin: spineX0,
    spineLength,
    spineCenter: spineY,
    nodePos,
    timelineAxis,
    timelineY: timelineAxis,
    clusters,
    branches,
    branchPillRects,
    nodeRects,
    clusterHeaderRects,
    globalMinX,
    globalMaxX,
    globalMinY,
    globalMaxY,
  };
}

/**
 * Routes all edges (solid sequential mind-map tendrils + dashed sweeping orbital
 * narrative arcs) using smooth organic Bezier splines — zero rigid 90-degree
 * PCB rails, zero card/header/branch-pill intersections, and collision-free labels.
 */
export function routeCanvasEdges(
  story: Story,
  layout: VisualCanvasLayout,
  nodeW: number,
  nodeH: number,
  spineY = 300,
): RoutedEdge[] {
  const endpointBox = (id: string): { x: number; y: number; halfW: number; halfH: number; isCluster: boolean } | null => {
    const p = layout.nodePos.get(id);
    if (p) return { x: p.x, y: p.y, halfW: nodeW / 2, halfH: nodeH / 2, isCluster: false };
    const cb = layout.clusters.get(id);
    if (cb) return { x: cb.cx, y: cb.cy, halfW: cb.halfW, halfH: cb.halfH, isCluster: true };
    return null;
  };

  const clipToBox = (
    box: { x: number; y: number; halfW: number; halfH: number },
    towardX: number,
    towardY: number,
    pad = 4,
  ): Point => {
    const dx = towardX - box.x;
    const dy = towardY - box.y;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: box.x, y: box.y };
    const tx = Math.abs(dx) > 0.001 ? (box.halfW + pad) / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 0.001 ? (box.halfH + pad) / Math.abs(dy) : Infinity;
    const t = Math.min(1, Math.min(tx, ty));
    return { x: box.x + dx * t, y: box.y + dy * t };
  };

  const obstaclesForEdge = (srcId: string, dstId: string): Rect[] => {
    const obs: Rect[] = [];
    for (const [id, r] of layout.nodeRects.entries()) {
      if (id === srcId || id === dstId) continue;
      obs.push(r);
    }
    for (const hr of layout.clusterHeaderRects) {
      obs.push(hr);
    }
    for (const bp of layout.branchPillRects) {
      obs.push(bp);
    }
    return obs;
  };

  const allNodeRects: Rect[] = [...layout.nodeRects.values()];
  const allSpineAxes: number[] = [...layout.timelineAxis.values()];
  const placedLabelRects: Rect[] = [];

  const labelOverlapsAnything = (r: Rect): boolean => {
    for (const nr of allNodeRects) {
      if (rectsOverlap(r, nr, 5)) return true;
    }
    for (const hr of layout.clusterHeaderRects) {
      if (rectsOverlap(r, hr, 5)) return true;
    }
    for (const bp of layout.branchPillRects) {
      if (rectsOverlap(r, bp, 5)) return true;
    }
    for (const axisVal of allSpineAxes) {
      if (r.y1 - 6 < axisVal && r.y2 + 6 > axisVal) return true;
    }
    for (const lr of placedLabelRects) {
      if (rectsOverlap(r, lr, 5)) return true;
    }
    return false;
  };

  // Pre-assign smooth orbital heights for dashed callback arcs (shorter arcs hug closer,
  // longer callbacks sweep gracefully over them like golden-ratio orbital rings).
  interface ArcPlan {
    edge: StoryEdge;
    side: -1 | 1; // -1 upper canopy, +1 lower canopy
    laneIndex: number;
    apexY: number;
  }

  const upperSpans: Array<Array<[number, number]>> = [];
  const lowerSpans: Array<Array<[number, number]>> = [];
  const arcPlans = new Map<string, ArcPlan>();

  const arcEdges = story.edges
    .filter((e) => e.style === 'arc')
    .map((e) => {
      const s = endpointBox(e.sourceId);
      const d = endpointBox(e.targetId);
      if (!s || !d) return null;
      return { edge: e, s, d, minX: Math.min(s.x, d.x), maxX: Math.max(s.x, d.x) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => (a.maxX - a.minX) - (b.maxX - b.minX) || a.minX - b.minX);

  const ORBIT_STEP = 58;
  const upperBase = layout.globalMinY - 68;
  const lowerBase = layout.globalMaxY + 68;

  let upperCount = 0;
  let lowerCount = 0;
  for (const item of arcEdges) {
    const avgY = (item.s.y + item.d.y) / 2;
    let side: -1 | 1;
    if (avgY < spineY - 35) side = -1;
    else if (avgY > spineY + 35) side = 1;
    else side = upperCount <= lowerCount ? -1 : 1;

    const lanes = side < 0 ? upperSpans : lowerSpans;
    const span: [number, number] = [item.minX - 40, item.maxX + 40];
    let laneIdx = lanes.findIndex((existing) =>
      existing.every(([a, b]) => span[1] < a || span[0] > b),
    );
    if (laneIdx === -1) {
      laneIdx = lanes.length;
      lanes.push([]);
    }
    lanes[laneIdx].push(span);
    if (side < 0) upperCount++;
    else lowerCount++;

    const apexY = side < 0
      ? upperBase - laneIdx * ORBIT_STEP
      : lowerBase + laneIdx * ORBIT_STEP;

    arcPlans.set(item.edge.id, {
      edge: item.edge,
      side,
      laneIndex: laneIdx,
      apexY,
    });
  }

  /**
   * Builds a single smooth sweeping cubic Bezier curve between `src` and `dst`
   * through an orbital canopy (`side = -1` above or `+1` below), automatically
   * adjusting port offsets and canopy lift until ZERO segments intersect any obstacle.
   */
  const buildOrganicSweepingArc = (
    src: { x: number; y: number; halfW: number; halfH: number },
    dst: { x: number; y: number; halfW: number; halfH: number },
    side: -1 | 1,
    initialApexY: number,
    obstacles: Rect[],
  ): { p0: Point; cp1: Point; cp2: Point; p3: Point; pathD: string; segments: Segment[] } => {
    const portOffsets = [0, -0.45, 0.45, -0.78, 0.78];
    const lifts = [0, 48, 96, 152, 216, 290, 380, 480];
    const dx = dst.x - src.x;
    const dir = dx >= 0 ? 1 : -1;

    const tryCubic = (
      p0: Point,
      cp1: Point,
      cp2: Point,
      p3: Point,
    ): { p0: Point; cp1: Point; cp2: Point; p3: Point; pathD: string; segments: Segment[] } | null => {
      const segs = sampleCubicSegments(p0, cp1, cp2, p3, 28);
      if (segs.every((seg) => obstacles.every((o) => !segmentIntersectsRect(seg, o, 3)))) {
        return {
          p0,
          cp1,
          cp2,
          p3,
          pathD: `M ${p0.x} ${p0.y} C ${cp1.x} ${cp1.y}, ${cp2.x} ${cp2.y}, ${p3.x} ${p3.y}`,
          segments: segs,
        };
      }
      return null;
    };

    // 1. Standard top/bottom canopy launch with progressive lift and port spread
    for (const lift of lifts) {
      const apex = initialApexY + side * lift;
      for (const sOff of portOffsets) {
        const p0: Point = {
          x: src.x + src.halfW * sOff,
          y: side < 0 ? src.y - src.halfH - 5 : src.y + src.halfH + 5,
        };
        for (const dOff of portOffsets) {
          const p3: Point = {
            x: dst.x + dst.halfW * dOff,
            y: side < 0 ? dst.y - dst.halfH - 7 : dst.y + dst.halfH + 7,
          };
          const spanX = p3.x - p0.x;
          const cp1: Point = { x: p0.x + spanX * 0.14, y: apex };
          const cp2: Point = { x: p3.x - spanX * 0.14, y: apex };
          const hit = tryCubic(p0, cp1, cp2, p3);
          if (hit) return hit;
        }
      }
    }

    // 2. Multi-port organic canopy sweep (handles cross-trunk arcs cleanly around inner leaves)
    const spreads = [130, 260, 420, 620];
    const srcPorts: Array<{ pt: Point; dx: number; dy: number }> = [
      { pt: { x: src.x, y: src.y - src.halfH - 5 }, dx: 0, dy: -1 },
      { pt: { x: src.x, y: src.y + src.halfH + 5 }, dx: 0, dy: 1 },
      { pt: { x: src.x - src.halfW - 5, y: src.y }, dx: -1, dy: 0 },
      { pt: { x: src.x + src.halfW + 5, y: src.y }, dx: 1, dy: 0 },
    ];
    const dstPorts: Array<{ pt: Point; dx: number; dy: number }> = [
      { pt: { x: dst.x, y: dst.y - dst.halfH - 7 }, dx: 0, dy: -1 },
      { pt: { x: dst.x, y: dst.y + dst.halfH + 7 }, dx: 0, dy: 1 },
      { pt: { x: dst.x - dst.halfW - 7, y: dst.y }, dx: -1, dy: 0 },
      { pt: { x: dst.x + dst.halfW + 7, y: dst.y }, dx: 1, dy: 0 },
    ];
    for (const sgn of [side, -side as -1 | 1]) {
      const baseApex = sgn === side
        ? initialApexY
        : (sgn < 0 ? layout.globalMinY - 96 : layout.globalMaxY + 96);
      for (const lift of [0, 80, 180, 300, 440]) {
        const apex = baseApex + sgn * lift;
        for (const sp of srcPorts) {
          for (const dp of dstPorts) {
            for (const spread of spreads) {
              const cp1: Point = {
                x: sp.pt.x + (sp.dx !== 0 ? sp.dx * spread : dir * spread * 0.2),
                y: sp.dy !== 0 && Math.sign(sp.dy) !== sgn ? sp.pt.y + sp.dy * 90 : apex,
              };
              const cp2: Point = {
                x: dp.pt.x + (dp.dx !== 0 ? dp.dx * spread : -dir * spread * 0.2),
                y: dp.dy !== 0 && Math.sign(dp.dy) !== sgn ? dp.pt.y + dp.dy * 90 : apex,
              };
              const hit = tryCubic(sp.pt, cp1, cp2, dp.pt);
              if (hit) return hit;
            }
          }
        }
      }
    }

    // 3. Outer-flank orbital sweep (glides cleanly around the left/right tree crown for deep cross-trunk arcs)
    for (const flankX of [layout.globalMaxX + 110, layout.globalMinX - 110, layout.globalMaxX + 240, layout.globalMinX - 240]) {
      const toRight = flankX > (src.x + dst.x) / 2;
      const p0Side: Point = { x: src.x + (toRight ? src.halfW + 5 : -src.halfW - 5), y: src.y };
      const p3Side: Point = { x: dst.x + (toRight ? dst.halfW + 7 : -dst.halfW - 7), y: dst.y };
      const hitSide = tryCubic(p0Side, { x: flankX, y: src.y }, { x: flankX, y: dst.y }, p3Side);
      if (hitSide) return hitSide;
      // Exit vertically out of outer leaf into open space, then sweep around the flank
      const exitY = src.y >= spineY ? layout.globalMaxY + 90 : layout.globalMinY - 90;
      const p0Vert: Point = { x: src.x, y: src.y >= spineY ? src.y + src.halfH + 5 : src.y - src.halfH - 5 };
      const hitVert = tryCubic(p0Vert, { x: flankX, y: exitY }, { x: flankX, y: dst.y }, p3Side);
      if (hitVert) return hitVert;
    }

    // Fallback wide canopy (still smooth cubic Bezier, never a 90-degree elbow)
    const p0: Point = { x: src.x, y: side < 0 ? src.y - src.halfH - 5 : src.y + src.halfH + 5 };
    const p3: Point = { x: dst.x, y: side < 0 ? dst.y - dst.halfH - 7 : dst.y + dst.halfH + 7 };
    const apex = initialApexY + side * 320;
    const cp1: Point = { x: p0.x + dx * 0.15, y: apex };
    const cp2: Point = { x: p3.x - dx * 0.15, y: apex };
    return {
      p0,
      cp1,
      cp2,
      p3,
      pathD: `M ${p0.x} ${p0.y} C ${cp1.x} ${cp1.y}, ${cp2.x} ${cp2.y}, ${p3.x} ${p3.y}`,
      segments: sampleCubicSegments(p0, cp1, cp2, p3, 28),
    };
  };

  const results: RoutedEdge[] = [];

  for (const e of story.edges) {
    const src = endpointBox(e.sourceId);
    const dst = endpointBox(e.targetId);
    if (!src || !dst) continue;

    const isArc = e.style === 'arc';
    const obstacles = obstaclesForEdge(e.sourceId, e.targetId);
    const displayLabel = e.label || (isArc ? 'arc' : '');
    const labelW = displayLabel ? Math.max(48, displayLabel.length * 6.4 + 16) : 0;
    const labelH = displayLabel ? 19 : 0;

    if (isArc) {
      const plan = arcPlans.get(e.id)!;
      const curve = buildOrganicSweepingArc(src, dst, plan.side, plan.apexY, obstacles);

      let labelX = 0;
      let labelY = 0;
      let labelRect: Rect | null = null;

      if (displayLabel) {
        const sampleUs = [0.5, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68, 0.25, 0.75];
        const yNudges = [0, plan.side * 22, -plan.side * 22, plan.side * 44];
        for (const dy of yNudges) {
          for (const u of sampleUs) {
            const pt = evalCubic(curve.p0, curve.cp1, curve.cp2, curve.p3, u);
            const cx = pt.x;
            const cy = pt.y + dy;
            const candRect: Rect = {
              x1: cx - labelW / 2,
              y1: cy - labelH / 2,
              x2: cx + labelW / 2,
              y2: cy + labelH / 2,
            };
            if (!labelOverlapsAnything(candRect)) {
              labelX = cx;
              labelY = cy;
              labelRect = candRect;
              break;
            }
          }
          if (labelRect) break;
        }
        if (!labelRect) {
          const mid = evalCubic(curve.p0, curve.cp1, curve.cp2, curve.p3, 0.5);
          labelX = mid.x;
          labelY = mid.y + plan.side * 24;
          labelRect = {
            x1: labelX - labelW / 2,
            y1: labelY - labelH / 2,
            x2: labelX + labelW / 2,
            y2: labelY + labelH / 2,
          };
        }
        placedLabelRects.push(labelRect);
      }

      results.push({
        edge: e,
        isArc: true,
        pathD: curve.pathD,
        segments: curve.segments,
        label: displayLabel,
        labelX,
        labelY,
        labelW,
        labelH,
        labelRect,
      });
      continue;
    }

    // Solid sequential mind-map edge: smooth curved Bezier tendril
    const startPt = clipToBox(src, dst.x, dst.y, src.isCluster ? 2 : 4);
    const endPt = clipToBox(dst, src.x, src.y, dst.isCluster ? 4 : 6);
    const dx = endPt.x - startPt.x;
    const dy = endPt.y - startPt.y;
    const dist = Math.hypot(dx, dy) || 1;
    const bend = Math.min(34, Math.max(16, dist * 0.12));
    const mx = (startPt.x + endPt.x) / 2 - (dy / dist) * bend;
    const my = (startPt.y + endPt.y) / 2 + (dx / dist) * bend;

    let pathD = `M ${startPt.x} ${startPt.y} Q ${mx} ${my} ${endPt.x} ${endPt.y}`;
    let segments = sampleQuadraticSegments(startPt, { x: mx, y: my }, endPt, 18);
    let curvePts: { p0: Point; cp1: Point; cp2: Point; p3: Point } | null = null;

    const directBlocked = segments.some((seg) => obstacles.some((o) => segmentIntersectsRect(seg, o, 3)));
    if (directBlocked) {
      // Try opposite quadratic bend first before lifting into a clean organic cubic arch
      const mxAlt = (startPt.x + endPt.x) / 2 + (dy / dist) * (bend * 1.45);
      const myAlt = (startPt.y + endPt.y) / 2 - (dx / dist) * (bend * 1.45);
      const altSegs = sampleQuadraticSegments(startPt, { x: mxAlt, y: myAlt }, endPt, 18);
      if (altSegs.every((seg) => obstacles.every((o) => !segmentIntersectsRect(seg, o, 3)))) {
        pathD = `M ${startPt.x} ${startPt.y} Q ${mxAlt} ${myAlt} ${endPt.x} ${endPt.y}`;
        segments = altSegs;
      } else {
        const avgY = (src.y + dst.y) / 2;
        const side: -1 | 1 = avgY <= spineY ? -1 : 1;
        const archApex = side < 0 ? layout.globalMinY - 46 : layout.globalMaxY + 46;
        const swept = buildOrganicSweepingArc(src, dst, side, archApex, obstacles);
        pathD = swept.pathD;
        segments = swept.segments;
        curvePts = { p0: swept.p0, cp1: swept.cp1, cp2: swept.cp2, p3: swept.p3 };
      }
    }

    let labelX = 0.25 * startPt.x + 0.5 * mx + 0.25 * endPt.x;
    let labelY = 0.25 * startPt.y + 0.5 * my + 0.25 * endPt.y;
    let labelRect: Rect | null = null;

    if (displayLabel) {
      const candidates: Point[] = [];
      if (curvePts) {
        for (const u of [0.5, 0.42, 0.58, 0.34, 0.66]) {
          const pt = evalCubic(curvePts.p0, curvePts.cp1, curvePts.cp2, curvePts.p3, u);
          candidates.push(pt, { x: pt.x, y: pt.y - 22 }, { x: pt.x, y: pt.y + 22 });
        }
      } else {
        for (const u of [0.5, 0.36, 0.64, 0.26, 0.74, 0.2, 0.8]) {
          const inv = 1 - u;
          const bx = inv * inv * startPt.x + 2 * inv * u * mx + u * u * endPt.x;
          const by = inv * inv * startPt.y + 2 * inv * u * my + u * u * endPt.y;
          candidates.push(
            { x: bx, y: by },
            { x: bx, y: by - 24 },
            { x: bx, y: by + 24 },
            { x: bx, y: by - 44 },
            { x: bx, y: by + 44 },
          );
        }
      }

      for (const c of candidates) {
        const candRect: Rect = {
          x1: c.x - labelW / 2,
          y1: c.y - labelH / 2,
          x2: c.x + labelW / 2,
          y2: c.y + labelH / 2,
        };
        if (!labelOverlapsAnything(candRect)) {
          labelX = c.x;
          labelY = c.y;
          labelRect = candRect;
          break;
        }
      }
      if (!labelRect) {
        // Spiral outward around the curve midpoint until a strictly collision-free slot is found
        const baseX = labelX;
        const baseY = Math.abs(labelY - spineY) < 28
          ? (src.y < spineY ? spineY - 38 : spineY + 38)
          : labelY;
        const dxSteps = [0, 56, -56, 112, -112, 168, -168];
        const dySteps = [0, -26, 26, -52, 52, -78, 78, -104, 104, -130, 130];
        for (const dy of dySteps) {
          for (const dx of dxSteps) {
            const cx = baseX + dx;
            const cy = baseY + dy;
            const candRect: Rect = {
              x1: cx - labelW / 2,
              y1: cy - labelH / 2,
              x2: cx + labelW / 2,
              y2: cy + labelH / 2,
            };
            if (!labelOverlapsAnything(candRect)) {
              labelX = cx;
              labelY = cy;
              labelRect = candRect;
              break;
            }
          }
          if (labelRect) break;
        }
      }
      if (!labelRect) {
        labelY = Math.abs(labelY - spineY) < 28
          ? (src.y < spineY ? spineY - 38 : spineY + 38)
          : labelY;
        labelRect = {
          x1: labelX - labelW / 2,
          y1: labelY - labelH / 2,
          x2: labelX + labelW / 2,
          y2: labelY + labelH / 2,
        };
      }
      placedLabelRects.push(labelRect);
    }

    results.push({
      edge: e,
      isArc: false,
      pathD,
      segments,
      label: displayLabel,
      labelX,
      labelY,
      labelW,
      labelH,
      labelRect,
    });
  }

  return results;
}

/**
 * Computes the complete world-space bounding box covering all nodes, clusters,
 * timeline spines, branch pills, sweeping Bezier arcs, and edge label pills so
 * `fitCanvas()` never clips outer curves or labels at the viewport border.
 */
export function computeFullCanvasBounds(
  story: Story,
  layout: VisualCanvasLayout,
  routed: RoutedEdge[],
): Rect {
  let x1 = Math.min(layout.globalMinX, layout.spineOrigin - 24);
  let y1 = layout.globalMinY;
  let x2 = Math.max(layout.globalMaxX, layout.spineOrigin + layout.spineLength + 44);
  let y2 = layout.globalMaxY;

  for (const br of layout.branches.values()) {
    x1 = Math.min(x1, br.pillRect.x1);
    y1 = Math.min(y1, br.pillRect.y1);
    x2 = Math.max(x2, br.pillRect.x2);
    y2 = Math.max(y2, br.pillRect.y2);
    for (const seg of br.segments) {
      x1 = Math.min(x1, seg.x1, seg.x2);
      y1 = Math.min(y1, seg.y1, seg.y2);
      x2 = Math.max(x2, seg.x1, seg.x2);
      y2 = Math.max(y2, seg.y1, seg.y2);
    }
  }

  for (const r of routed) {
    for (const seg of r.segments) {
      x1 = Math.min(x1, seg.x1, seg.x2);
      y1 = Math.min(y1, seg.y1, seg.y2);
      x2 = Math.max(x2, seg.x1, seg.x2);
      y2 = Math.max(y2, seg.y1, seg.y2);
    }
    if (r.labelRect) {
      x1 = Math.min(x1, r.labelRect.x1);
      y1 = Math.min(y1, r.labelRect.y1);
      x2 = Math.max(x2, r.labelRect.x2);
      y2 = Math.max(y2, r.labelRect.y2);
    }
  }

  if (story.nodes.length === 0) {
    y1 = Math.min(y1, layout.spineCenter - 160);
    y2 = Math.max(y2, layout.spineCenter + 160);
  }

  return { x1, y1, x2, y2 };
}
