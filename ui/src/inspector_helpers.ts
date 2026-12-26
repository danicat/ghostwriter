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

import type { StoryCluster, StoryNode, Timeline } from './types';

/**
 * Returns one context-accurate label for a node's main content area.
 * Follows Cat-Verse Principle 2 ("one concept per control"): never joins two
 * concepts with `/`.
 */
export function contentLabelForNodeKind(kind: string): string {
  switch (kind) {
    case 'note': return 'Content';
    case 'image':
    case 'video':
    case 'voice':
    case 'file':
    case 'url':
      return 'Caption';
    case 'version': return 'Extraction & Reuse Notes';
    case 'research': return 'Research Prompt';
    case 'task': return 'Task Instructions';
    default: return 'Content';
  }
}

/**
 * Resolves exact `<select>` values for Timeline Anchor and Cluster without
 * falling back to the first branch or cluster when an ID is empty or stale.
 */
export function resolveInspectorDropdowns(
  node: Pick<StoryNode, 'timelineId' | 'clusterId'>,
  timelines: readonly Pick<Timeline, 'id'>[],
  clusters: readonly Pick<StoryCluster, 'id'>[],
): { timelineId: string; clusterId: string } {
  const timelineId = node.timelineId && timelines.some((tl) => tl.id === node.timelineId)
    ? node.timelineId
    : '';
  const clusterId = node.clusterId && clusters.some((cl) => cl.id === node.clusterId)
    ? node.clusterId
    : '';
  return { timelineId, clusterId };
}

/**
 * Finds the nearest timeline spine within `maxDist` vertically whose horizontal
 * span actually covers `x`. Non-main branches are only eligible when `t` lies
 * within `[forkT - 1, (mergeT ?? 100) + 1]`, preventing cards dragged above/below
 * `main` from being hijacked onto a branch that hasn't forked yet.
 */
export function findNearestTimelineInBounds(
  timelines: readonly Timeline[],
  spineX0: number,
  spineY: number,
  spineW: number,
  x: number,
  y: number,
  maxDist = 165,
): { timeline: Timeline; t: number; dist: number } | null {
  if (x < spineX0 - 40 || x > spineX0 + spineW + 40) return null;
  const t = Math.max(0, Math.min(100, ((x - spineX0) / spineW) * 100));
  let bestTl: Timeline | null = null;
  let bestDist = maxDist;
  for (const tl of timelines) {
    if (tl.id !== 'main') {
      const startT = Math.max(0, (tl.forkT ?? 0) - 1);
      const endT = Math.min(100, (tl.mergeT ?? 100) + 1);
      if (t < startT || t > endT) continue;
    }
    const ty = spineY + tl.offsetY;
    const d = Math.abs(y - ty);
    if (d < bestDist) {
      bestDist = d;
      bestTl = tl;
    }
  }
  if (!bestTl) return null;
  return { timeline: bestTl, t, dist: bestDist };
}
