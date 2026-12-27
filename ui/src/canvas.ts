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

import { EdgeStyle, Story, StoryNode, Timeline } from './types';
import { kindIcon } from './icons';
import { findNearestTimelineInBounds } from './inspector_helpers';
import { stripMarkdownForPreview } from './markdown';
import { computeVisualLayout, routeCanvasEdges } from './routing';

export const SPINE_X0 = 120;
export const SPINE_WIDTH = 960;
export const SPINE_MIN_WIDTH = 600;
export const SPINE_MAX_WIDTH = 6000;
export const SPINE_Y = 300;
export const NODE_W = 168;
export const NODE_H = 62;

export function spineWidth(story: Story): number {
  const main = story.timelines.find((t) => t.id === 'main');
  const len = main?.length;
  if (typeof len === 'number' && Number.isFinite(len) && len >= SPINE_MIN_WIDTH) {
    return Math.min(SPINE_MAX_WIDTH, len);
  }
  return SPINE_WIDTH;
}

export function resizeStorySpine(story: Story, nextWidth: number): void {
  const main = story.timelines.find((t) => t.id === 'main');
  if (!main) return;
  const oldW = spineWidth(story);
  const clamped = Math.round(Math.max(SPINE_MIN_WIDTH, Math.min(SPINE_MAX_WIDTH, nextWidth)));
  if (clamped === oldW) return;
  const ratio = oldW / clamped;
  main.length = clamped;

  for (const n of story.nodes) {
    if (n.timelineId) {
      n.timelineT = Math.max(0, Math.min(100, ((n.x - SPINE_X0) / clamped) * 100));
    }
  }
  for (const cl of story.clusters) {
    if (cl.timelineId && cl.timelineT != null) {
      cl.timelineT = Math.max(0, Math.min(100, cl.timelineT * ratio));
    }
  }
  for (const tl of story.timelines) {
    if (tl.id === 'main') continue;
    tl.forkT = Math.max(2, Math.min(96, tl.forkT * ratio));
    if (tl.mergeT != null) {
      tl.mergeT = Math.max(tl.forkT + 4, Math.min(99, tl.mergeT * ratio));
    }
  }
}

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export interface BranchPreview {
  parentId: string;
  forkT: number;
  offsetY: number;
}

export interface CanvasCallbacks {
  onSelectNode: (id: string | null) => void;
  onOpenNode: (id: string) => void;
  onSelectEdge: (id: string | null) => void;
  onOpenEdge: (id: string) => void;
  onSelectTimeline: (id: string | null) => void;
  onOpenTimeline: (id: string) => void;
  onSelectCluster: (id: string | null) => void;
  onOpenCluster: (id: string) => void;
  onCanvasDoubleClick: (wx: number, wy: number) => void;
  onToggleVoiceRecord: (nodeId: string) => void;
  onConnectSourcePicked: (sourceId: string) => void;
  onConnectNodes: (sourceId: string, targetId: string, bidirectional: boolean) => void;
  onBranchForkAt: (parentId: string, forkT: number, offsetY: number) => void;
  onBeforeMutate: () => void;
  onStoryMutated: (saveNow: boolean) => void;
}

export interface CanvasState {
  story: Story;
  camera: Camera;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  selectedTimelineId: string | null;
  selectedClusterId: string | null;
  connectMode: boolean;
  connectStyle: EdgeStyle;
  connectFromId: string | null;
  branchMode: boolean;
  readOnly: boolean;
  snapToTimeline: boolean;
  pointerWorld: { x: number; y: number } | null;
  hoverNodeId: string | null;
  branchPreview: BranchPreview | null;
  recordingNodeId?: string | null;
  recordingSec?: number;
}

export function timelineX(t: number, story?: Story): number {
  const w = story ? spineWidth(story) : SPINE_WIDTH;
  return SPINE_X0 + (Math.max(0, Math.min(100, t)) / 100) * w;
}

export function timelineY(story: Story, timelineId: string): number {
  const tl = story.timelines.find((t) => t.id === timelineId);
  return SPINE_Y + (tl ? tl.offsetY : 0);
}

/**
 * Finds the nearest timeline spine within `maxDist` vertically whose horizontal
 * span actually covers `x`. Non-main branches are only eligible when `t` lies
 * within `[forkT - 1, (mergeT ?? 100) + 1]`, preventing cards dragged above/below
 * `main` from being hijacked onto a branch that hasn't forked yet.
 */
export function findNearestTimelineForPoint(
  story: Story,
  x: number,
  y: number,
  maxDist = 165,
): { timeline: Timeline; t: number; dist: number } | null {
  return findNearestTimelineInBounds(story.timelines, SPINE_X0, SPINE_Y, spineWidth(story), x, y, maxDist);
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeColor(raw: string | undefined, fallback: string): string {
  return typeof raw === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : fallback;
}

function kindAccent(kind: string): { bg: string; badge: string } {
  switch (kind) {
    case 'voice': return { bg: '#FDA4AF', badge: 'Voice' };
    case 'image': return { bg: '#C7D2FE', badge: 'Image' };
    case 'video': return { bg: '#FDBA74', badge: 'Video' };
    case 'url': return { bg: '#86EFAC', badge: 'URL' };
    case 'file': return { bg: '#FEF08A', badge: 'File' };
    case 'research': return { bg: '#FEF08A', badge: 'Research' };
    case 'task': return { bg: '#DDD6FE', badge: 'Task' };
    case 'version': return { bg: '#A7F3D0', badge: 'Version' };
    default: return { bg: '#FFFBF5', badge: 'Note' };
  }
}

export function renderCanvasSVG(svg: SVGSVGElement, state: CanvasState): void {
  const {
    story,
    camera,
    selectedNodeId,
    selectedEdgeId,
    selectedTimelineId,
    selectedClusterId,
    connectMode,
    connectStyle,
    connectFromId,
    branchMode,
    pointerWorld,
    hoverNodeId,
    branchPreview,
    recordingNodeId,
    recordingSec,
  } = state;

  const defs = `
    <defs>
      <filter id="spine-glow" x="-20%" y="-60%" width="140%" height="220%">
        <feGaussianBlur stdDeviation="4" result="blur"/>
        <feMerge>
          <feMergeNode in="blur"/>
          <feMergeNode in="SourceGraphic"/>
        </feMerge>
      </filter>
      <marker id="arrow-end" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--ui-accent)"/>
      </marker>
      <marker id="arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 9 1.5 L 1.5 5 L 9 8.5 z" fill="var(--ui-accent)"/>
      </marker>
      <marker id="arrow-preview" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#F59E0B"/>
      </marker>
      <marker id="arrow-arc-end" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#F59E0B"/>
      </marker>
      <marker id="arrow-arc-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
        <path d="M 9 1.5 L 1.5 5 L 9 8.5 z" fill="#F59E0B"/>
      </marker>
    </defs>
  `;

  // Compute organic golden-ratio mind-map visual layout around the horizontal Sacred Timeline
  const layout = computeVisualLayout(story, NODE_W, NODE_H, SPINE_Y, SPINE_X0);
  const effAxis = (tlId: string): number => layout.timelineAxis.get(tlId) ?? timelineY(story, tlId);
  const alongCoord = (t: number): number => layout.spineOrigin + (Math.max(0, Math.min(100, t)) / 100) * layout.spineLength;
  const anchorPoint = (tlId: string, t: number): { x: number; y: number } => {
    let ax = alongCoord(t);
    const br = layout.branches.get(tlId);
    const tl = story.timelines.find((x) => x.id === tlId);
    if (br && tl) {
      if (t < tl.forkT - 2) {
        return { x: ax, y: effAxis('main') };
      }
      ax = Math.max(br.runStartX + 12, Math.min(br.runEndX - 12, ax));
    }
    return { x: ax, y: effAxis(tlId) };
  };
  const effNodePos = (n: StoryNode): { x: number; y: number } => layout.nodePos.get(n.id) ?? { x: n.x, y: n.y };

  // 1. Soft organic mind-map cluster neighborhoods with draggable title handle & optional timeline tether
  const clusterMarkup = story.clusters.map((cl) => {
    const cb = layout.clusters.get(cl.id);
    if (!cb) return '';
    const { minX, minY, maxX, maxY, cx, cy, titleLabel, pillW } = cb;
    const color = safeColor(cl.color, '#C7D2FE');
    const isSel = cl.id === selectedClusterId;
    const isConnSrc = connectMode && cl.id === connectFromId;
    const isConnHoverTarget = connectMode && Boolean(connectFromId) && cl.id === hoverNodeId && cl.id !== connectFromId;
    const isConnHoverSource = connectMode && !connectFromId && cl.id === hoverNodeId;

    let hullStroke = isSel ? '#4A355E' : color;
    let hullStrokeW = isSel ? '2.5' : '1.75';
    if (isConnHoverSource) { hullStroke = '#FDBA74'; hullStrokeW = '3'; }
    if (isConnSrc) { hullStroke = '#F59E0B'; hullStrokeW = '3'; }
    if (isConnHoverTarget) { hullStroke = '#86EFAC'; hullStrokeW = '3'; }

    const connectBadge = isConnSrc
      ? `<rect x="${minX + 14 + pillW + 6}" y="${minY + 10}" width="52" height="18" rx="9" fill="#FDBA74" stroke="#4A355E" stroke-width="1.25"/>
         <text x="${minX + 14 + pillW + 32}" y="${minY + 22}" text-anchor="middle" font-size="9" font-weight="800" fill="#4A355E">1 · From</text>`
      : isConnHoverTarget
        ? `<rect x="${minX + 14 + pillW + 6}" y="${minY + 10}" width="50" height="18" rx="9" fill="#86EFAC" stroke="#4A355E" stroke-width="1.25"/>
           <text x="${minX + 14 + pillW + 31}" y="${minY + 22}" text-anchor="middle" font-size="9" font-weight="800" fill="#4A355E">2 · To</text>`
        : '';

    let clusterTether = '';
    if (cl.timelineId) {
      const tl = story.timelines.find((t) => t.id === cl.timelineId);
      if (tl) {
        const anchor = anchorPoint(tl.id, cl.timelineT ?? 50);
        const ax = anchor.x;
        const ay = anchor.y;
        const tx = cx;
        const ty = ay >= cy ? maxY : minY;
        const midY = (ty + ay) / 2;
        clusterTether = `
          <g class="cluster-tether" style="pointer-events:none">
            <path d="M ${tx} ${ty} C ${tx} ${midY}, ${ax} ${midY}, ${ax} ${ay}" fill="none" stroke="${color}" stroke-width="2.25" stroke-dasharray="6 4"/>
            <polygon points="${ax},${ay - 7} ${ax + 7},${ay} ${ax},${ay + 7} ${ax - 7},${ay}" fill="${color}" stroke="#4A355E" stroke-width="1.75"/>
          </g>
        `;
      }
    }

    return `
      <g class="cluster-hull" data-cluster-id="${escapeXml(cl.id)}">
        ${clusterTether}
        <rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" rx="32"
              fill="${color}" fill-opacity="${isSel || isConnSrc || isConnHoverTarget ? '0.24' : '0.13'}"
              stroke="${hullStroke}" stroke-width="${hullStrokeW}" stroke-dasharray="7 5"/>
        <g class="cluster-handle" data-cluster-id="${escapeXml(cl.id)}" style="cursor:${connectMode ? 'inherit' : 'grab'}">
          <rect x="${minX + 14}" y="${minY + 8}" width="${pillW}" height="22" rx="11"
                fill="${color}" stroke="#4A355E" stroke-width="${isSel || isConnSrc ? '2' : '1.35'}"/>
          <circle cx="${minX + 24}" cy="${minY + 16}" r="1.25" fill="#4A355E"/>
          <circle cx="${minX + 24}" cy="${minY + 21}" r="1.25" fill="#4A355E"/>
          <circle cx="${minX + 28}" cy="${minY + 16}" r="1.25" fill="#4A355E"/>
          <circle cx="${minX + 28}" cy="${minY + 21}" r="1.25" fill="#4A355E"/>
          <text x="${minX + 35}" y="${minY + 23}" font-size="11" font-weight="700" fill="#4A355E">${escapeXml(titleLabel)}</text>
        </g>
        ${connectBadge}
      </g>
    `;
  }).join('');

  // 2. Horizontal Sacred Timeline & Organic Sweeping Loki Branches
  const sw = layout.spineLength;
  const timelineMarkup = story.timelines.map((tl) => {
    const isMain = tl.id === 'main';
    const isSel = tl.id === selectedTimelineId;
    const axis = effAxis(tl.id);
    const color = safeColor(tl.color, isMain ? '#FDBA74' : '#C7D2FE');
    const y = axis;

    if (isMain) {
      const tickCount = Math.max(4, Math.round(sw / 220));
      const ticks = Array.from({ length: tickCount + 1 }, (_, i) => {
        const pct = (i / tickCount) * 100;
        const tx = alongCoord(pct);
        return `<line x1="${tx}" y1="${y - 5}" x2="${tx}" y2="${y + 5}" stroke="${color}" stroke-width="1.5" opacity="0.65"/>`;
      }).join('');
      const narrativeSnippet = tl.narrative?.trim()
        ? (tl.narrative.trim().length > 68 ? tl.narrative.trim().slice(0, 67) + '…' : tl.narrative.trim())
        : '';
      const shortTitle = tl.title.length > 48 ? tl.title.slice(0, 47) + '…' : tl.title;
      const titleW = Math.max(96, shortTitle.length * 6.8 + 18);
      const badgeLabel = tl.heroRole?.toLowerCase().includes('book')
        ? 'Cover'
        : tl.heroRole?.toLowerCase().includes('poster')
          ? 'Poster'
          : tl.heroRole?.toLowerCase().includes('hero')
            ? 'Hero'
            : 'Cover';
      const heroBadge = tl.heroRelPath
        ? `<rect x="${SPINE_X0 + titleW + 2}" y="${y + 12}" width="48" height="20" rx="10" fill="#86EFAC" stroke="#4A355E" stroke-width="1.25"/>
           <text x="${SPINE_X0 + titleW + 26}" y="${y + 26}" text-anchor="middle" font-size="10" font-weight="700" fill="#4A355E">${badgeLabel}</text>`
        : '';
      const endX = SPINE_X0 + sw;
      const extendControls = !state.readOnly ? `
        <g class="timeline-extend-handle" style="cursor:ew-resize">
          <circle cx="${endX}" cy="${y}" r="14" fill="transparent"/>
          <circle cx="${endX}" cy="${y}" r="7" fill="#FEF08A" stroke="#4A355E" stroke-width="2"/>
          <path d="M ${endX - 3} ${y} L ${endX + 3} ${y} M ${endX + 1} ${y - 2.5} L ${endX + 3.5} ${y} L ${endX + 1} ${y + 2.5}" fill="none" stroke="#4A355E" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
      ` : `<circle cx="${endX}" cy="${y}" r="5" fill="#FEF08A" stroke="#4A355E" stroke-width="2"/>`;
      return `
        <g class="timeline-group" data-timeline-id="${escapeXml(tl.id)}">
          <path d="M ${SPINE_X0} ${y} L ${endX} ${y}" stroke="transparent" stroke-width="26"/>
          <path d="M ${SPINE_X0} ${y} L ${endX} ${y}" stroke="${color}" stroke-width="10" stroke-linecap="round" opacity="0.25" filter="url(#spine-glow)"/>
          <path d="M ${SPINE_X0} ${y} L ${endX} ${y}" stroke="${color}" stroke-width="${isSel ? 6 : 4.5}" stroke-linecap="round"/>
          ${ticks}
          <circle cx="${SPINE_X0}" cy="${y}" r="5" fill="#FEF08A" stroke="#4A355E" stroke-width="2"/>
          ${extendControls}
          <rect x="${SPINE_X0 - 4}" y="${y + 12}" width="${titleW}" height="20" rx="10"
                fill="var(--ui-surface-highest)" stroke="${isSel ? '#4A355E' : color}" stroke-width="1.5"/>
          <text x="${SPINE_X0 + 5}" y="${y + 26}" font-size="11" font-weight="700" fill="var(--ui-text)">${escapeXml(shortTitle)}</text>
          ${heroBadge}
          ${narrativeSnippet ? `<text x="${SPINE_X0 + 4}" y="${y + 46}" font-size="10.5" font-style="italic" fill="var(--ui-text-muted)">${escapeXml(narrativeSnippet)}</text>` : ''}
        </g>
      `;
    }

    const br = layout.branches.get(tl.id);
    if (!br) return '';
    return `
      <g class="timeline-group" data-timeline-id="${escapeXml(tl.id)}">
        <path d="${br.pathD}" fill="none" stroke="transparent" stroke-width="22"/>
        <path d="${br.pathD}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round" opacity="0.22"/>
        <path d="${br.pathD}" fill="none" stroke="${color}" stroke-width="${isSel ? 5 : 3.5}" stroke-linecap="round"/>
        <circle cx="${br.forkPt.x}" cy="${br.forkPt.y}" r="4.5" fill="${color}" stroke="#4A355E" stroke-width="1.8"/>
        ${br.mergePt ? `<circle cx="${br.mergePt.x}" cy="${br.mergePt.y}" r="4.5" fill="${color}" stroke="#4A355E" stroke-width="1.8"/>` : ''}
        <rect x="${br.pillRect.x1}" y="${br.pillRect.y1}" width="${br.pillW}" height="${br.pillH}" rx="10"
              fill="${color}" stroke="#4A355E" stroke-width="${isSel ? 2 : 1.25}"/>
        <text x="${br.pillRect.x1 + 9}" y="${br.pillRect.y1 + 14}" font-size="11" font-weight="700" fill="#4A355E">${escapeXml(br.title)}</text>
        ${br.narrative ? `<text x="${br.narrativeX ?? (br.pillRect.x1 + 4)}" y="${br.narrativeY ?? (br.pillRect.y2 + 14)}" font-size="10" font-style="italic" fill="var(--ui-text-muted)">${escapeXml(br.narrative)}</text>` : ''}
      </g>
    `;
  }).join('');

  // Live Branch Fork Preview when in Branch Mode
  let branchPreviewMarkup = '';
  if (branchMode && branchPreview) {
    const parentY = effAxis(branchPreview.parentId);
    const forkX = alongCoord(branchPreview.forkT);
    const targetY = SPINE_Y + branchPreview.offsetY;
    const runStartX = Math.min(layout.spineOrigin + sw - 40, forkX + 115);
    const d = `M ${forkX} ${parentY} C ${forkX + 60} ${parentY}, ${runStartX - 60} ${targetY}, ${runStartX} ${targetY} L ${layout.spineOrigin + sw} ${targetY}`;
    branchPreviewMarkup = `
      <g class="branch-preview" style="pointer-events:none">
        <path d="${d}" fill="none" stroke="#C7D2FE" stroke-width="4" stroke-dasharray="7 5" opacity="0.9"/>
        <circle cx="${forkX}" cy="${parentY}" r="6.5" fill="#FEF08A" stroke="#4A355E" stroke-width="2"/>
        <rect x="${forkX - 34}" y="${parentY - 26}" width="68" height="18" rx="9" fill="#4A355E"/>
        <text x="${forkX}" y="${parentY - 14}" text-anchor="middle" font-size="10" font-weight="700" fill="#FFFBF5">Fork ${Math.round(branchPreview.forkT)}%</text>
      </g>
    `;
  }

  // 3. Organic curved Bezier mind-map tendrils from spine anchor dots to cards
  const tetherMarkup = story.nodes.map((n) => {
    if (!n.timelineId) return '';
    const tl = story.timelines.find((t) => t.id === n.timelineId);
    if (!tl) return '';
    const pos = effNodePos(n);
    const anchor = anchorPoint(tl.id, n.timelineT);
    const color = safeColor(tl.color, '#FDBA74');
    const dy = pos.y - anchor.y;
    const dx = pos.x - anchor.x;
    const sway = Math.abs(dx) > 6 ? dx * 0.25 : (dy < 0 ? -18 : 18);
    const tendrilD = `M ${anchor.x} ${anchor.y} C ${anchor.x + sway} ${anchor.y + dy * 0.45}, ${pos.x - sway * 0.6} ${pos.y - dy * 0.28}, ${pos.x} ${pos.y}`;
    return `
      <g class="node-tether">
        <path d="${tendrilD}" fill="none" stroke="${color}" stroke-width="1.85" stroke-dasharray="4 3" opacity="0.82"/>
        <circle cx="${anchor.x}" cy="${anchor.y}" r="4.2" fill="${color}" stroke="#4A355E" stroke-width="1.5"/>
      </g>
    `;
  }).join('');

  // 4. Obstacle-avoiding routed edges (paths rendered below cards; collision-free labels above cards)
  const endpointAnchor = (id: string): { x: number; y: number; halfW: number; halfH: number; isCluster: boolean } | null => {
    const p = layout.nodePos.get(id);
    if (p) return { x: p.x, y: p.y, halfW: NODE_W / 2, halfH: NODE_H / 2, isCluster: false };
    const cb = layout.clusters.get(id);
    if (cb) return { x: cb.cx, y: cb.cy, halfW: cb.halfW, halfH: cb.halfH, isCluster: true };
    return null;
  };
  const clipToBox = (box: { x: number; y: number; halfW: number; halfH: number }, towardX: number, towardY: number, pad = 4) => {
    const dx = towardX - box.x;
    const dy = towardY - box.y;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: box.x, y: box.y };
    const tx = Math.abs(dx) > 0.001 ? (box.halfW + pad) / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 0.001 ? (box.halfH + pad) / Math.abs(dy) : Infinity;
    const t = Math.min(1, Math.min(tx, ty));
    return { x: box.x + dx * t, y: box.y + dy * t };
  };

  const routedEdges = routeCanvasEdges(story, layout, NODE_W, NODE_H, SPINE_Y);
  const focusNodeId = !connectMode && !branchMode ? (selectedNodeId || hoverNodeId) : null;
  const hasEdgeFocus = Boolean(focusNodeId || selectedEdgeId);

  const edgePathsMarkup = routedEdges.map((r) => {
    const e = r.edge;
    const isSel = e.id === selectedEdgeId;
    const isConnectedToFocus = Boolean(focusNodeId && (e.sourceId === focusNodeId || e.targetId === focusNodeId));
    const isHighlighted = isSel || isConnectedToFocus;
    const opacity = hasEdgeFocus
      ? (isHighlighted ? '1' : '0.18')
      : (r.isArc ? '0.48' : '0.9');
    const endMarker = r.isArc ? 'url(#arrow-arc-end)' : 'url(#arrow-end)';
    const startMarker = e.direction === 'bidirectional'
      ? `marker-start="${r.isArc ? 'url(#arrow-arc-start)' : 'url(#arrow-start)'}"`
      : '';
    const strokeCol = r.isArc ? '#F59E0B' : (isSel ? '#F59E0B' : 'var(--ui-accent)');
    const dashAttr = r.isArc ? 'stroke-dasharray="7 5"' : '';
    const strokeW = isHighlighted ? (r.isArc ? 3 : 2.8) : (r.isArc ? 2.2 : 1.9);
    return `
      <g class="edge-group" data-edge-id="${escapeXml(e.id)}" style="cursor:pointer" opacity="${opacity}">
        <path d="${r.pathD}" fill="none" stroke="transparent" stroke-width="16"/>
        <path d="${r.pathD}" fill="none"
              stroke="${strokeCol}"
              stroke-width="${strokeW}"
              stroke-linecap="round"
              stroke-linejoin="round"
              ${dashAttr}
              marker-end="${endMarker}" ${startMarker}/>
      </g>
    `;
  }).join('');

  const edgeLabelsMarkup = routedEdges.map((r) => {
    if (!r.label || !r.labelRect) return '';
    const e = r.edge;
    const isSel = e.id === selectedEdgeId;
    const isConnectedToFocus = Boolean(focusNodeId && (e.sourceId === focusNodeId || e.targetId === focusNodeId));
    const isHighlighted = isSel || isConnectedToFocus;
    const opacity = hasEdgeFocus
      ? (isHighlighted ? '1' : '0.22')
      : (r.isArc ? '0.84' : '1');
    return `
      <g class="edge-group edge-label-pill" data-edge-id="${escapeXml(e.id)}" style="cursor:pointer" opacity="${opacity}">
        <rect x="${r.labelX - r.labelW / 2}" y="${r.labelY - r.labelH / 2}" width="${r.labelW}" height="${r.labelH}" rx="9.5"
              fill="${r.isArc ? '#FEF08A' : 'var(--ui-surface-highest)'}"
              stroke="${r.isArc || isHighlighted ? '#4A355E' : 'var(--ui-border)'}"
              stroke-width="${isHighlighted ? '1.6' : '1.1'}"/>
        <text x="${r.labelX}" y="${r.labelY + 3.5}" text-anchor="middle" font-size="10" font-weight="700"
              fill="${r.isArc ? '#4A355E' : 'var(--ui-text)'}">${escapeXml(r.label)}</text>
      </g>
    `;
  }).join('');

  // Live rubber-band wire during Connect / Arc Step 2 (supports nodes and clusters)
  let connectPreviewMarkup = '';
  if (connectMode && connectFromId && pointerWorld) {
    const src = endpointAnchor(connectFromId);
    if (src) {
      const targetAnchor = hoverNodeId && hoverNodeId !== connectFromId ? endpointAnchor(hoverNodeId) : null;
      const ex = targetAnchor ? targetAnchor.x : pointerWorld.x;
      const ey = targetAnchor ? targetAnchor.y : pointerWorld.y;
      const startPt = clipToBox(src, ex, ey, src.isCluster ? 2 : 4);
      const endPt = targetAnchor ? clipToBox(targetAnchor, src.x, src.y, targetAnchor.isCluster ? 4 : 6) : { x: ex, y: ey };
      const sx = startPt.x;
      const sy = startPt.y;
      const tx = endPt.x;
      const ty = endPt.y;
      const dx = tx - sx;
      const dy = ty - sy;
      const dist = Math.hypot(dx, dy) || 1;
      const isArc = connectStyle === 'arc';
      const mx = isArc ? (sx + tx) / 2 : (sx + tx) / 2 - (dy / dist) * 20;
      const my = isArc ? Math.min(sy, ty) - Math.min(160, Math.max(64, dist * 0.3)) : (sy + ty) / 2 + (dx / dist) * 20;
      connectPreviewMarkup = `
        <path d="M ${sx} ${sy} Q ${mx} ${my} ${tx} ${ty}" fill="none"
              stroke="#F59E0B" stroke-width="2.5" stroke-dasharray="${isArc ? '7 5' : '6 4'}"
              marker-end="url(#arrow-preview)" style="pointer-events:none"/>
      `;
    }
  }

  // 5. Multimodal asset nodes
  const nodeMarkup = story.nodes.map((n) => {
    const isSel = n.id === selectedNodeId;
    const isConnSrc = connectMode && n.id === connectFromId;
    const isConnHoverTarget = connectMode && Boolean(connectFromId) && n.id === hoverNodeId && n.id !== connectFromId;
    const isConnHoverSource = connectMode && !connectFromId && n.id === hoverNodeId;
    const isUnreviewed = Boolean(n.tags?.includes('unreviewed'));
    const isTaskPending = n.kind === 'task' && !n.tags?.includes('task-done');
    const isTaskDone = n.kind === 'task' && Boolean(n.tags?.includes('task-done'));
    const isVoiceRecording = n.kind === 'voice' && Boolean(recordingNodeId && recordingNodeId === n.id);
    const { bg, badge } = kindAccent(n.kind);
    const pos = effNodePos(n);
    const x = pos.x - NODE_W / 2;
    const y = pos.y - NODE_H / 2;
    const title = n.title.length > 20 ? n.title.slice(0, 19) + '…' : n.title;
    const cleanBody = n.body ? stripMarkdownForPreview(n.body) : '';
    const subRaw = isVoiceRecording
      ? `Recording… ${recordingSec || 0}s`
      : (cleanBody || n.url || n.assetRelPath || (n.kind === 'voice' ? 'Click Record when ready' : (n.timelineId ? `${Math.round(n.timelineT)}% on timeline` : 'Floating')));
    const sub = subRaw.length > 24 ? subRaw.slice(0, 23) + '…' : subRaw;

    let strokeColor = isVoiceRecording ? '#EF4444' : (isUnreviewed ? '#F59E0B' : (isTaskPending ? '#7C3AED' : 'var(--ui-border)'));
    let strokeW = (isVoiceRecording || isUnreviewed || isTaskPending) ? 2 : 1.25;
    if (isSel) { strokeColor = isVoiceRecording ? '#EF4444' : '#4A355E'; strokeW = 2.5; }
    if (isConnHoverSource) { strokeColor = '#FDBA74'; strokeW = 3; }
    if (isConnSrc) { strokeColor = '#F59E0B'; strokeW = 3; }
    if (isConnHoverTarget) { strokeColor = '#86EFAC'; strokeW = 3; }

    const connectBadge = isConnSrc
      ? `<rect x="${NODE_W - 56}" y="-10" width="52" height="17" rx="8.5" fill="#FDBA74" stroke="#4A355E" stroke-width="1.25"/>
         <text x="${NODE_W - 30}" y="2" text-anchor="middle" font-size="9" font-weight="800" fill="#4A355E">1 · From</text>`
      : isConnHoverTarget
        ? `<rect x="${NODE_W - 54}" y="-10" width="50" height="17" rx="8.5" fill="#86EFAC" stroke="#4A355E" stroke-width="1.25"/>
           <text x="${NODE_W - 29}" y="2" text-anchor="middle" font-size="9" font-weight="800" fill="#4A355E">2 · To</text>`
        : '';

    const voicePill = n.kind === 'voice'
      ? (isVoiceRecording
        ? `<g class="voice-record-btn" data-voice-record-id="${escapeXml(n.id)}" style="cursor:pointer">
             <rect x="${NODE_W - 68}" y="40" width="62" height="17" rx="8.5" fill="#EF4444" stroke="#4A355E" stroke-width="1.2"/>
             <rect x="${NODE_W - 60}" y="45.5" width="6" height="6" rx="1" fill="#FFFBF5"/>
             <text x="${NODE_W - 31}" y="51.5" text-anchor="middle" font-size="8.5" font-weight="800" fill="#FFFBF5">Stop ${recordingSec || 0}s</text>
           </g>`
        : (!n.assetRelPath
          ? `<g class="voice-record-btn" data-voice-record-id="${escapeXml(n.id)}" style="cursor:pointer">
               <rect x="${NODE_W - 64}" y="40" width="58" height="17" rx="8.5" fill="#FDA4AF" stroke="#4A355E" stroke-width="1.2"/>
               <circle cx="${NODE_W - 53}" cy="48.5" r="3" fill="#4A355E"/>
               <text x="${NODE_W - 30}" y="51.5" text-anchor="middle" font-size="8.5" font-weight="800" fill="#4A355E">Record</text>
             </g>`
          : `<rect x="${NODE_W - 52}" y="42" width="46" height="14" rx="7" fill="#86EFAC" stroke="#4A355E" stroke-width="1"/>
             <text x="${NODE_W - 29}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">${n.durationSec ? `${Math.max(1, Math.round(n.durationSec))}s` : 'Ready'}</text>`))
      : '';

    const reviewDot = voicePill || (isUnreviewed
      ? `<rect x="${NODE_W - 58}" y="42" width="52" height="14" rx="7" fill="#FEF08A" stroke="#4A355E" stroke-width="1"/>
         <text x="${NODE_W - 32}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">Review</text>`
      : isTaskPending
        ? `<rect x="${NODE_W - 58}" y="42" width="52" height="14" rx="7" fill="#DDD6FE" stroke="#4A355E" stroke-width="1"/>
           <text x="${NODE_W - 32}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">Queued</text>`
        : isTaskDone
          ? `<rect x="${NODE_W - 50}" y="42" width="44" height="14" rx="7" fill="#86EFAC" stroke="#4A355E" stroke-width="1"/>
             <text x="${NODE_W - 28}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">Done</text>`
          : (n.kind === 'image' && n.assetRelPath && n.tags?.includes('nano-banana-3'))
            ? `<rect x="${NODE_W - 52}" y="42" width="46" height="14" rx="7" fill="#86EFAC" stroke="#4A355E" stroke-width="1"/>
               <text x="${NODE_W - 29}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">Ready</text>`
            : (n.kind === 'note' && n.citation && n.copyeditOnly)
              ? `<rect x="${NODE_W - 88}" y="42" width="82" height="14" rx="7" fill="#FEF08A" stroke="#4A355E" stroke-width="1"/>
                 <text x="${NODE_W - 47}" y="52" text-anchor="middle" font-size="8" font-weight="700" fill="#4A355E">Quote · Edit</text>`
              : (n.kind === 'note' && n.citation)
                ? `<rect x="${NODE_W - 52}" y="42" width="46" height="14" rx="7" fill="#FEF08A" stroke="#4A355E" stroke-width="1"/>
                   <text x="${NODE_W - 29}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">Quote</text>`
                : (n.kind === 'note' && n.copyeditOnly)
                  ? `<rect x="${NODE_W - 64}" y="42" width="58" height="14" rx="7" fill="#C7D2FE" stroke="#4A355E" stroke-width="1"/>
                     <text x="${NODE_W - 35}" y="52" text-anchor="middle" font-size="8.5" font-weight="700" fill="#4A355E">Copyedit</text>`
                  : '');

    return `
      <g class="node-card" data-node-id="${escapeXml(n.id)}" transform="translate(${x}, ${y})">
        ${isConnSrc ? `<rect x="-4" y="-4" width="${NODE_W + 8}" height="${NODE_H + 8}" rx="14" fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="5 3" opacity="0.85"/>` : ''}
        <rect x="0" y="0" width="${NODE_W}" height="${NODE_H}" rx="11"
              fill="var(--ui-surface-highest)" stroke="${strokeColor}" stroke-width="${strokeW}"
              ${(isUnreviewed || isTaskPending) && !isSel && !isConnSrc ? 'stroke-dasharray="4 2"' : ''}/>
        <rect x="0" y="0" width="8" height="${NODE_H}" rx="4" fill="${bg}"/>
        <rect x="14" y="8" width="22" height="22" rx="6" fill="${bg}" stroke="#4A355E" stroke-width="1.2"/>
        <g transform="translate(18, 12)" style="color:#4A355E">${kindIcon(n.kind, 14)}</g>
        <text x="42" y="21" font-size="12" font-weight="700" fill="var(--ui-text)">${escapeXml(title)}</text>
        <text x="42" y="36" font-size="10" fill="var(--ui-text-muted)">${escapeXml(sub)}</text>
        <text x="14" y="53" font-size="9.5" font-weight="600" fill="var(--ui-text-muted)">${escapeXml(badge)}${n.timelineId ? ` · ${Math.round(n.timelineT)}%` : ''}</text>
        ${reviewDot}
        ${connectBadge}
      </g>
    `;
  }).join('');

  svg.innerHTML = `
    ${defs}
    <g id="world" transform="translate(${camera.x}, ${camera.y}) scale(${camera.scale})">
      ${clusterMarkup}
      ${timelineMarkup}
      ${branchPreviewMarkup}
      ${tetherMarkup}
      ${edgePathsMarkup}
      ${connectPreviewMarkup}
      ${nodeMarkup}
      ${edgeLabelsMarkup}
    </g>
  `;
}

export function attachCanvasInteractions(
  viewport: HTMLElement,
  svg: SVGSVGElement,
  getState: () => CanvasState,
  rerender: () => void,
  callbacks: CanvasCallbacks,
): void {
  let mode: 'idle' | 'pan' | 'drag-node' | 'drag-cluster' | 'resize-spine' = 'idle';
  let dragNodeId: string | null = null;
  let dragClusterId: string | null = null;
  let clusterOrigins: Array<{ id: string; x: number; y: number }> = [];
  let startSpineWidth = SPINE_WIDTH;
  let startClientX = 0;
  let startClientY = 0;
  let startWorldX = 0;
  let startWorldY = 0;
  let moved = false;
  let pushedUndoForDrag = false;

  let lastClickKind: 'node' | 'edge' | 'timeline' | 'cluster' | 'canvas' | null = null;
  let lastClickId: string | null = null;
  let lastClickAt = 0;
  let lastCanvasClientX = 0;
  let lastCanvasClientY = 0;
  const DBLCLICK_MS = 380;

  const recordTap = (kind: 'node' | 'edge' | 'timeline' | 'cluster' | 'canvas', id: string): boolean => {
    const now = performance.now();
    if (lastClickKind === kind && lastClickId === id && now - lastClickAt <= DBLCLICK_MS) {
      lastClickKind = null;
      lastClickId = null;
      lastClickAt = 0;
      return true;
    }
    lastClickKind = kind;
    lastClickId = id;
    lastClickAt = now;
    return false;
  };

  const clientToWorld = (cx: number, cy: number) => {
    const rect = svg.getBoundingClientRect();
    const { camera } = getState();
    return {
      x: (cx - rect.left - camera.x) / camera.scale,
      y: (cy - rect.top - camera.y) / camera.scale,
    };
  };

  const computeBranchPreview = (state: CanvasState, wx: number, wy: number): BranchPreview => {
    const layout = computeVisualLayout(state.story, NODE_W, NODE_H, SPINE_Y, SPINE_X0);
    let bestTl = state.story.timelines[0];
    let bestDist = Infinity;
    for (const tl of state.story.timelines) {
      const axis = layout.timelineAxis.get(tl.id) ?? (SPINE_Y + tl.offsetY);
      const d = Math.abs(wy - axis);
      if (d < bestDist) {
        bestDist = d;
        bestTl = tl;
      }
    }
    const forkT = Math.max(6, Math.min(88, ((wx - layout.spineOrigin) / layout.spineLength) * 100));
    const parentAxis = bestTl ? (layout.timelineAxis.get(bestTl.id) ?? (SPINE_Y + bestTl.offsetY)) : SPINE_Y;
    const dir = wy < parentAxis ? -1 : 1;
    const baseOffset = (bestTl ? bestTl.offsetY : 0) + dir * 340;
    return {
      parentId: bestTl ? bestTl.id : 'main',
      forkT,
      offsetY: baseOffset,
    };
  };

  svg.addEventListener('pointerdown', (e) => {
    const state = getState();
    const target = e.target as Element | null;
    const extendHandleEl = target?.closest('.timeline-extend-handle') as Element | null;
    const voiceRecBtnEl = target?.closest('.voice-record-btn') as Element | null;
    const nodeEl = target?.closest('.node-card') as Element | null;
    const clusterHandleEl = target?.closest('.cluster-handle') as Element | null;
    const clusterHullEl = target?.closest('.cluster-hull') as Element | null;
    const edgeEl = target?.closest('.edge-group') as Element | null;
    const tlEl = target?.closest('.timeline-group') as Element | null;

    startClientX = e.clientX;
    startClientY = e.clientY;
    moved = false;
    pushedUndoForDrag = false;

    // Drag-to-extend handle on the Sacred Timeline endcap
    if (extendHandleEl && !state.readOnly) {
      mode = 'resize-spine';
      startSpineWidth = spineWidth(state.story);
      svg.setPointerCapture(e.pointerId);
      return;
    }

    // In Branch Mode, clicking anywhere forks a branch at the hovered timeline point
    if (state.branchMode && !state.readOnly) {
      const w = clientToWorld(e.clientX, e.clientY);
      const bp = computeBranchPreview(state, w.x, w.y);
      callbacks.onBranchForkAt(bp.parentId, bp.forkT, bp.offsetY);
      return;
    }

    if (voiceRecBtnEl && !state.readOnly && !state.connectMode && !state.branchMode) {
      e.stopPropagation();
      const recNodeId = voiceRecBtnEl.getAttribute('data-voice-record-id');
      if (recNodeId) callbacks.onToggleVoiceRecord(recNodeId);
      return;
    }

    if (nodeEl) {
      const id = nodeEl.getAttribute('data-node-id')!;
      if (state.connectMode && !state.readOnly) {
        if (!state.connectFromId) {
          callbacks.onConnectSourcePicked(id);
        } else if (state.connectFromId !== id) {
          callbacks.onConnectNodes(state.connectFromId, id, e.shiftKey);
        }
        return;
      }
      if (state.readOnly) {
        callbacks.onSelectNode(id);
        return;
      }
      const node = state.story.nodes.find((n) => n.id === id);
      if (!node) return;
      const layout = computeVisualLayout(state.story, NODE_W, NODE_H, SPINE_Y, SPINE_X0);
      const vis = layout.nodePos.get(node.id) ?? { x: node.x, y: node.y };
      mode = 'drag-node';
      dragNodeId = id;
      startWorldX = vis.x;
      startWorldY = vis.y;
      svg.setPointerCapture(e.pointerId);
      callbacks.onSelectNode(id);
      return;
    }

    if (state.connectMode) {
      const clusterEl = clusterHandleEl || clusterHullEl;
      if (clusterEl && !state.readOnly) {
        const cid = clusterEl.getAttribute('data-cluster-id')!;
        if (!state.connectFromId) {
          callbacks.onConnectSourcePicked(cid);
        } else if (state.connectFromId !== cid) {
          callbacks.onConnectNodes(state.connectFromId, cid, e.shiftKey);
        }
        return;
      }
      // Clicking empty canvas in connect mode pans smoothly without losing connect mode
      mode = 'pan';
      startWorldX = state.camera.x;
      startWorldY = state.camera.y;
      viewport.classList.add('dragging');
      svg.setPointerCapture(e.pointerId);
      return;
    }

    if (clusterHandleEl && !state.readOnly) {
      const cid = clusterHandleEl.getAttribute('data-cluster-id')!;
      const members = state.story.nodes.filter((n) => n.clusterId === cid);
      mode = 'drag-cluster';
      dragClusterId = cid;
      clusterOrigins = members.map((n) => ({ id: n.id, x: n.x, y: n.y }));
      viewport.classList.add('dragging');
      svg.setPointerCapture(e.pointerId);
      return;
    }

    if (edgeEl) {
      const id = edgeEl.getAttribute('data-edge-id')!;
      callbacks.onSelectEdge(id);
      if (!state.readOnly && recordTap('edge', id)) {
        callbacks.onOpenEdge(id);
      }
      return;
    }

    if (tlEl) {
      const id = tlEl.getAttribute('data-timeline-id')!;
      callbacks.onSelectTimeline(id);
      if (!state.readOnly && recordTap('timeline', id)) {
        callbacks.onOpenTimeline(id);
      }
      return;
    }

    mode = 'pan';
    startWorldX = state.camera.x;
    startWorldY = state.camera.y;
    viewport.classList.add('dragging');
    svg.setPointerCapture(e.pointerId);
  });

  svg.addEventListener('pointermove', (e) => {
    const state = getState();

    // Live interactive previews while idle in Connect Mode or Branch Mode
    if (mode === 'idle') {
      if (state.connectMode && !state.readOnly) {
        const w = clientToWorld(e.clientX, e.clientY);
        const el = e.target as Element | null;
        const nodeEl = el?.closest('.node-card') as Element | null;
        const clusterEl = !nodeEl ? ((el?.closest('.cluster-handle') || el?.closest('.cluster-hull')) as Element | null) : null;
        const nextHover = nodeEl
          ? nodeEl.getAttribute('data-node-id')
          : (clusterEl ? clusterEl.getAttribute('data-cluster-id') : null);
        state.pointerWorld = w;
        if (state.connectFromId || nextHover !== state.hoverNodeId) {
          state.hoverNodeId = nextHover;
          rerender();
        }
        return;
      }
      if (state.branchMode && !state.readOnly) {
        const w = clientToWorld(e.clientX, e.clientY);
        state.pointerWorld = w;
        state.branchPreview = computeBranchPreview(state, w.x, w.y);
        rerender();
        return;
      }
      // Idle hover edge tracing: highlight incoming/outgoing edges for the hovered node card
      const el = e.target as Element | null;
      const nodeEl = el?.closest('.node-card') as Element | null;
      const nextHover = nodeEl ? nodeEl.getAttribute('data-node-id') : null;
      if (nextHover !== state.hoverNodeId) {
        state.hoverNodeId = nextHover;
        rerender();
      }
      return;
    }

    const dx = e.clientX - startClientX;
    const dy = e.clientY - startClientY;
    if (Math.hypot(dx, dy) > 3) moved = true;

    if (mode === 'resize-spine') {
      if (moved && !pushedUndoForDrag) {
        pushedUndoForDrag = true;
        callbacks.onBeforeMutate();
      }
      const nextW = startSpineWidth + dx / state.camera.scale;
      resizeStorySpine(state.story, nextW);
      rerender();
      return;
    }

    if (mode === 'pan') {
      state.camera.x = startWorldX + dx;
      state.camera.y = startWorldY + dy;
      rerender();
      return;
    }

    if (mode === 'drag-cluster' && dragClusterId) {
      if (moved && !pushedUndoForDrag) {
        pushedUndoForDrag = true;
        callbacks.onBeforeMutate();
      }
      const wdx = dx / state.camera.scale;
      const wdy = dy / state.camera.scale;
      const byId = new Map<string, StoryNode>(state.story.nodes.map((n) => [n.id, n]));
      let sumX = 0;
      let minY = Infinity;
      let maxY = -Infinity;
      let count = 0;
      const sw = spineWidth(state.story);
      for (const orig of clusterOrigins) {
        const node = byId.get(orig.id);
        if (!node) continue;
        node.x = orig.x + wdx;
        node.y = orig.y + wdy;
        sumX += node.x;
        minY = Math.min(minY, node.y - NODE_H / 2);
        maxY = Math.max(maxY, node.y + NODE_H / 2);
        count++;
        if (node.timelineId) {
          node.timelineT = Math.max(0, Math.min(100, ((node.x - SPINE_X0) / sw) * 100));
        }
      }
      const cl = state.story.clusters.find((c) => c.id === dragClusterId);
      if (cl && count > 0) {
        const centerX = sumX / count;
        if (cl.timelineId) {
          cl.timelineT = Math.max(0, Math.min(100, ((centerX - SPINE_X0) / sw) * 100));
        } else if (state.snapToTimeline && centerX >= SPINE_X0 - 40 && centerX <= SPINE_X0 + sw + 40) {
          const centerT = Math.max(0, Math.min(100, ((centerX - SPINE_X0) / sw) * 100));
          for (const tl of state.story.timelines) {
            if (tl.id !== 'main') {
              const startT = Math.max(0, (tl.forkT ?? 0) - 1);
              const endT = Math.min(100, (tl.mergeT ?? 100) + 1);
              if (centerT < startT || centerT > endT) continue;
            }
            const ty = SPINE_Y + tl.offsetY;
            const distToEdge = Math.min(Math.abs(ty - minY), Math.abs(ty - maxY));
            if (distToEdge < 75) {
              cl.timelineId = tl.id;
              cl.timelineT = centerT;
              break;
            }
          }
        }
      }
      rerender();
      return;
    }

    if (mode === 'drag-node' && dragNodeId) {
      if (moved && !pushedUndoForDrag) {
        pushedUndoForDrag = true;
        callbacks.onBeforeMutate();
      }
      const node = state.story.nodes.find((n) => n.id === dragNodeId);
      if (!node) return;
      const visX = startWorldX + dx / state.camera.scale;
      const visY = startWorldY + dy / state.camera.scale;
      const layout = computeVisualLayout(state.story, NODE_W, NODE_H, SPINE_Y, SPINE_X0);
      const t = Math.max(0, Math.min(100, ((visX - layout.spineOrigin) / layout.spineLength) * 100));
      node.x = SPINE_X0 + (t / 100) * spineWidth(state.story);
      node.y = visY;
      if (state.snapToTimeline) {
        const hit = findNearestTimelineForPoint(state.story, node.x, node.y, 165);
        if (hit) {
          node.timelineId = hit.timeline.id;
          node.timelineT = hit.t;
        } else {
          node.timelineId = '';
        }
      }
      rerender();
    }
  });

  const finishPointer = (e: PointerEvent) => {
    const state = getState();
    if (mode === 'resize-spine') {
      if (moved) {
        callbacks.onStoryMutated(true);
      }
    } else if (mode === 'pan') {
      viewport.classList.remove('dragging');
      if (!moved && !state.connectMode) {
        const distFromLast = Math.hypot(e.clientX - lastCanvasClientX, e.clientY - lastCanvasClientY);
        if (!state.readOnly && lastClickKind === 'canvas' && distFromLast <= 18 && recordTap('canvas', 'empty')) {
          const w = clientToWorld(e.clientX, e.clientY);
          callbacks.onCanvasDoubleClick(w.x, w.y);
        } else {
          lastCanvasClientX = e.clientX;
          lastCanvasClientY = e.clientY;
          recordTap('canvas', 'empty');
          callbacks.onSelectNode(null);
        }
      }
    } else if (mode === 'drag-cluster') {
      viewport.classList.remove('dragging');
      if (moved) {
        callbacks.onStoryMutated(true);
      } else if (dragClusterId) {
        callbacks.onSelectCluster(dragClusterId);
        if (recordTap('cluster', dragClusterId)) {
          callbacks.onOpenCluster(dragClusterId);
        }
      }
    } else if (mode === 'drag-node') {
      if (moved) {
        callbacks.onStoryMutated(true);
      } else if (dragNodeId) {
        if (recordTap('node', dragNodeId)) {
          callbacks.onOpenNode(dragNodeId);
        }
      }
    }
    mode = 'idle';
    dragNodeId = null;
    dragClusterId = null;
    clusterOrigins = [];
  };

  svg.addEventListener('pointerup', finishPointer);
  svg.addEventListener('pointercancel', finishPointer);
  svg.addEventListener('dblclick', (e: MouseEvent) => {
    const state = getState();
    if (state.connectMode || state.branchMode) return;
    const nodeEl = (e.target as Element | null)?.closest('.node-card');
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-node-id');
      if (id) {
        callbacks.onSelectNode(id);
        callbacks.onOpenNode(id);
      }
    }
  });

  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (Math.abs(e.deltaY) < 0.01) return;
    const state = getState();
    const before = clientToWorld(e.clientX, e.clientY);
    const rawDelta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
    const clamped = Math.max(-60, Math.min(60, rawDelta));
    const sensitivity = e.ctrlKey ? 0.0045 : 0.0016;
    const factor = Math.exp(-clamped * sensitivity);
    const nextScale = Math.max(0.2, Math.min(2.4, state.camera.scale * factor));
    const rect = svg.getBoundingClientRect();
    state.camera.scale = nextScale;
    state.camera.x = e.clientX - rect.left - before.x * nextScale;
    state.camera.y = e.clientY - rect.top - before.y * nextScale;
    rerender();
  }, { passive: false });
}
