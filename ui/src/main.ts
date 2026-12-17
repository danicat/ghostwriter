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

import './styles.css';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  BootstrapPayload,
  CheckpointMeta,
  DirEntry,
  EdgeStyle,
  Preferences,
  RecorderStatus,
  SkillInfo,
  Story,
  StoryCluster,
  StoryEdge,
  StoryNode,
  StorySummary,
  Timeline,
  WorkspaceInfo,
} from './types';
import {
  attachCanvasInteractions,
  BranchPreview,
  Camera,
  CanvasState,
  renderCanvasSVG,
  resizeStorySpine,
  SPINE_X0,
  SPINE_Y,
  spineWidth,
} from './canvas';
import { brandLogoSVG, icons } from './icons';

const app = new App({ name: 'Ghostwriter', version: '0.1.0' }, {});

let story: Story = {
  version: 1,
  revision: 0,
  id: 'init',
  title: 'Loading…',
  slug: 'loading',
  skills: [],
  folderPath: '',
  updatedAt: '',
  timelines: [{ id: 'main', title: 'Sacred Timeline', forkT: 0, offsetY: 0, color: '#FDBA74' }],
  nodes: [],
  edges: [],
  clusters: [],
};
let stories: StorySummary[] = [];
let availableSkills: SkillInfo[] = [];
let workspaceDir = '';
let workspaceInfo: WorkspaceInfo = { scopeKey: '', label: 'No project folder selected' };
let needsWorkspace = false;
let preferences: Preferences = { defaultFormat: 'short_story', snapToTimeline: true, showGrid: true };
let recorder: RecorderStatus = { available: false, backend: 'none', detail: 'Checking…', recording: false };

const camera: Camera = { x: -40, y: 10, scale: 0.78 };
let selectedNodeId: string | null = null;
let selectedEdgeId: string | null = null;
let selectedTimelineId: string | null = null;
let selectedClusterId: string | null = null;
let draftNewNodeId: string | null = null;
let draftNewNodeDirty = false;
let draftNewNodeInit: { timelineId: string; x: number; y: number } | null = null;

// Interactive modes & live cursor previews
let connectMode = false;
let connectStyle: EdgeStyle = 'solid';
let connectFromId: string | null = null;
let branchMode = false;
let pointerWorld: { x: number; y: number } | null = null;
let hoverNodeId: string | null = null;
let branchPreview: BranchPreview | null = null;

// Undo / Redo history stack
const MAX_UNDO = 60;
let undoStack: Story[] = [];
let redoStack: Story[] = [];

// Google-Docs-style History / Checkpoints & Replay state
let checkpoints: CheckpointMeta[] = [];
const checkpointCache = new Map<string, Story>();
let historyPreviewId: string | null = null;
let historyPreviewStory: Story | null = null;
let replayPlaying = false;
let replayTimer: number | null = null;

type DrawerKind = 'none' | 'stories' | 'picker' | 'inspector' | 'materialise' | 'url' | 'cluster' | 'research' | 'illustrate' | 'task' | 'skills' | 'history';
type PickerFilter = 'all' | 'image' | 'video';

let activeDrawer: DrawerKind = 'none';
let pickerMode: 'file' | 'hero' | 'node-image' = 'file';
let pickerTargetId = '';
let pickerFilter: PickerFilter = 'all';
let pickerDir = '';
let pickerParent = '';
let pickerEntries: DirEntry[] = [];
let skillSearch = '';
let illustrateStyle = 'diagram';
let illustrateAspect = '16:9';

let statusMsg = '';
let statusTimer: number | null = null;
let attachedSummary = '';
let recTimerHandle: number | null = null;
let recSeconds = 0;
let recordingNodeId: string | null = null;

const previewCache = new Map<string, string>();
let materialiseFormat = 'short_story';
let materialiseCustom = '';
let materialiseInstructions = '';
let materialiseOutput = '';

let hostCanMessage = false;
let hostCanContext = false;
let hostCanOpenLinks = false;
let connected = false;
let saveInFlight = false;
let syncInFlight = false;
let hasLoadedStory = false;

const deletedNodeIds = new Set<string>();
const deletedEdgeIds = new Set<string>();
const deletedTimelineIds = new Set<string>();
const deletedClusterIds = new Set<string>();

const root = document.getElementById('app')!;

function genId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

function cloneStory(s: Story): Story {
  return JSON.parse(JSON.stringify(s));
}

function pushUndo(): void {
  undoStack.push(cloneStory(story));
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack = [];
}

function showStatus(msg: string, duration = 2600): void {
  statusMsg = msg;
  updateStatusBanner();
  if (statusTimer) window.clearTimeout(statusTimer);
  if (duration > 0) {
    statusTimer = window.setTimeout(() => {
      statusMsg = '';
      updateStatusBanner();
    }, duration);
  }
}

function updateStatusBanner(): void {
  const el = document.getElementById('status-banner');
  if (!el) return;
  const hasModePill = connectMode || branchMode || Boolean(historyPreviewStory);
  if (statusMsg && !hasModePill) {
    el.textContent = statusMsg;
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}

async function callTool<T = any>(name: string, args: Record<string, any> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const errText = res.content?.map((c: any) => c.text || '').join(' ') || `${name} failed`;
    throw new Error(errText);
  }
  return (res.structuredContent ?? {}) as T;
}

let saveDebounce: number | null = null;
function persistStory(immediate = false, opts?: { replace?: boolean; historyLabel?: string }): void {
  if (!story.folderPath) return;
  const run = async () => {
    saveDebounce = null;
    saveInFlight = true;
    const delNodes = Array.from(deletedNodeIds);
    const delEdges = Array.from(deletedEdgeIds);
    const delTimelines = Array.from(deletedTimelineIds);
    const delClusters = Array.from(deletedClusterIds);
    deletedNodeIds.clear();
    deletedEdgeIds.clear();
    deletedTimelineIds.clear();
    deletedClusterIds.clear();
    try {
      const res = await callTool<{ story?: Story; merged?: boolean }>('app_save_story', {
        story,
        baseRevision: story.revision || 0,
        replace: Boolean(opts?.replace),
        historyLabel: opts?.historyLabel || '',
        deletedNodeIds: delNodes,
        deletedEdgeIds: delEdges,
        deletedTimelineIds: delTimelines,
        deletedClusterIds: delClusters,
      });
      if (res?.story) {
        if (res.merged) {
          story = res.story;
          if (!story.skills) story.skills = [];
          renderAll();
          showStatus('Synced updates from Antigravity.');
        } else {
          if (res.story.folderPath && res.story.folderPath !== story.folderPath) {
            previewCache.clear();
            checkpointCache.clear();
            story.folderPath = res.story.folderPath;
            story.slug = res.story.slug;
          }
          story.revision = res.story.revision;
          story.updatedAt = res.story.updatedAt;
        }
      }
      if (activeDrawer === 'history') {
        void loadHistoryList(false);
      }
    } catch (err: any) {
      showStatus(`Save error: ${err.message}`, 4000);
    } finally {
      saveInFlight = false;
    }
  };
  if (saveDebounce) window.clearTimeout(saveDebounce);
  if (immediate) {
    void run();
  } else {
    saveDebounce = window.setTimeout(run, 220);
  }
}

function performUndo(): void {
  if (historyPreviewStory || undoStack.length === 0) return;
  const prev = undoStack.pop()!;
  redoStack.push(cloneStory(story));
  story = prev;
  if (!story.skills) story.skills = [];
  clearStaleSelection();
  persistStory(true, { replace: true, historyLabel: 'Undo' });
  renderAll();
  showStatus('Undid last change.');
}

function performRedo(): void {
  if (historyPreviewStory || redoStack.length === 0) return;
  const next = redoStack.pop()!;
  undoStack.push(cloneStory(story));
  story = next;
  if (!story.skills) story.skills = [];
  clearStaleSelection();
  persistStory(true, { replace: true, historyLabel: 'Redo' });
  renderAll();
  showStatus('Redid change.');
}

function clearStaleSelection(): void {
  if (selectedNodeId && !story.nodes.some((n) => n.id === selectedNodeId)) selectedNodeId = null;
  if (selectedEdgeId && !story.edges.some((e) => e.id === selectedEdgeId)) selectedEdgeId = null;
  if (selectedTimelineId && !story.timelines.some((t) => t.id === selectedTimelineId)) selectedTimelineId = null;
  if (selectedClusterId && !story.clusters.some((c) => c.id === selectedClusterId)) selectedClusterId = null;
}

function exitInteractiveModes(): void {
  connectMode = false;
  connectStyle = 'solid';
  connectFromId = null;
  branchMode = false;
  pointerWorld = null;
  hoverNodeId = null;
  branchPreview = null;
}

function stopReplay(): void {
  replayPlaying = false;
  if (replayTimer) {
    window.clearInterval(replayTimer);
    replayTimer = null;
  }
}

function exitHistoryPreview(): void {
  stopReplay();
  historyPreviewId = null;
  historyPreviewStory = null;
  renderAll();
}

function activeDisplayStory(): Story {
  if (historyPreviewStory) return historyPreviewStory;
  return story;
}

async function loadHistoryList(rerender = true): Promise<void> {
  if (!story.folderPath) return;
  try {
    const res = await callTool<{ checkpoints: CheckpointMeta[] }>('app_list_history', { storyDir: story.folderPath });
    checkpoints = res.checkpoints || [];
    if (rerender && activeDrawer === 'history') renderDrawer();
  } catch (err: any) {
    showStatus(`History load failed: ${err.message}`, 4000);
  }
}

async function previewCheckpoint(checkpointId: string): Promise<void> {
  if (!story.folderPath) return;
  exitInteractiveModes();
  let snap = checkpointCache.get(checkpointId);
  if (!snap) {
    try {
      const res = await callTool<{ story: Story }>('app_get_checkpoint', {
        storyDir: story.folderPath,
        checkpointId,
      });
      snap = res.story;
      checkpointCache.set(checkpointId, snap);
    } catch (err: any) {
      showStatus(`Failed to load checkpoint: ${err.message}`, 4000);
      return;
    }
  }
  historyPreviewId = checkpointId;
  historyPreviewStory = snap;
  renderAll();
}

async function restoreCheckpoint(checkpointId: string): Promise<void> {
  if (!story.folderPath) return;
  stopReplay();
  pushUndo();
  try {
    const res = await callTool<{ story: Story; checkpoints?: CheckpointMeta[] }>('app_restore_checkpoint', {
      storyDir: story.folderPath,
      checkpointId,
    });
    if (res.story) {
      story = res.story;
      if (!story.skills) story.skills = [];
    }
    if (res.checkpoints) checkpoints = res.checkpoints;
    historyPreviewId = null;
    historyPreviewStory = null;
    clearStaleSelection();
    renderAll();
    showStatus('Rewound story to checkpoint.');
  } catch (err: any) {
    showStatus(`Restore failed: ${err.message}`, 4500);
  }
}

async function syncFromDisk(manual = false): Promise<void> {
  if (!connected || !story.folderPath || saveInFlight || saveDebounce || syncInFlight || historyPreviewStory || draftNewNodeId) return;
  const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
  if (!manual && (activeTag === 'INPUT' || activeTag === 'TEXTAREA')) return;
  syncInFlight = true;
  try {
    const res = await callTool<{ changed?: boolean; story?: Story }>('app_sync_story', {
      storyDir: story.folderPath,
      revision: story.revision || 0,
      updatedAt: story.updatedAt || '',
    });
    if (draftNewNodeId || saveInFlight || saveDebounce || historyPreviewStory) return;
    if (res?.changed && res.story) {
      story = res.story;
      if (!story.skills) story.skills = [];
      clearStaleSelection();
      renderAll();
      if (activeDrawer === 'history') void loadHistoryList(true);
      showStatus('Canvas refreshed with latest updates.', 1800);
    } else if (manual) {
      showStatus('Canvas is up to date.', 1400);
    }
  } catch {
    // Ignore transient poll errors while host reloads.
  } finally {
    syncInFlight = false;
  }
}

function applyBootstrap(payload: Partial<BootstrapPayload>): void {
  const prevDir = story.folderPath;
  const sameStory = Boolean(hasLoadedStory && payload.story && payload.story.folderPath && payload.story.folderPath === prevDir);
  if (payload.story) {
    stopConnectBindPoll();
    needsWorkspace = false;
    story = payload.story;
    if (!story.skills) story.skills = [];
    if (!sameStory) {
      previewCache.clear();
      checkpointCache.clear();
      undoStack = [];
      redoStack = [];
      historyPreviewId = null;
      historyPreviewStory = null;
      stopReplay();
    }
  } else if (payload.needsWorkspace) {
    needsWorkspace = true;
    workspaceDir = '';
    story = {
      version: 1,
      revision: 0,
      id: 'no-workspace',
      title: 'Connect Workspace',
      slug: '',
      skills: [],
      folderPath: '',
      updatedAt: '',
      timelines: [{ id: 'main', title: 'Sacred Timeline', forkT: 0, offsetY: 0, color: '#FDBA74' }],
      nodes: [],
      edges: [],
      clusters: [],
    };
  }
  if (payload.stories) stories = payload.stories;
  if (payload.availableSkills) availableSkills = payload.availableSkills;
  if (payload.workspaceDir !== undefined) workspaceDir = payload.workspaceDir;
  if (payload.workspaceInfo) workspaceInfo = payload.workspaceInfo;
  if (payload.preferences) {
    preferences = payload.preferences;
    if (preferences.defaultFormat) materialiseFormat = preferences.defaultFormat;
  }
  if (payload.recorder) recorder = payload.recorder;
  if (!sameStory) {
    selectedNodeId = null;
    selectedEdgeId = null;
    selectedTimelineId = null;
    selectedClusterId = null;
  }
  renderAll();
  if (!sameStory) {
    hasLoadedStory = true;
    fitCanvas();
  }
}

function fitCanvas(): void {
  const viewport = document.getElementById('canvas-viewport');
  if (!viewport) return;
  const rect = viewport.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return;

  const activeStory = activeDisplayStory();
  let minX = SPINE_X0 - 40;
  let maxX = SPINE_X0 + spineWidth(activeStory) + 100;
  let minY = SPINE_Y - 170;
  let maxY = SPINE_Y + 170;

  for (const tl of activeStory.timelines) {
    minY = Math.min(minY, SPINE_Y + tl.offsetY - 80);
    maxY = Math.max(maxY, SPINE_Y + tl.offsetY + 80);
  }
  for (const n of activeStory.nodes) {
    minX = Math.min(minX, n.x - 110);
    maxX = Math.max(maxX, n.x + 110);
    minY = Math.min(minY, n.y - 60);
    maxY = Math.max(maxY, n.y + 60);
  }

  const w = Math.max(300, maxX - minX);
  const h = Math.max(220, maxY - minY);
  const scale = Math.max(0.4, Math.min(1.15, Math.min((rect.width - 40) / w, (rect.height - 60) / h)));
  camera.scale = scale;
  camera.x = (rect.width - w * scale) / 2 - minX * scale;
  camera.y = (rect.height - h * scale) / 2 - minY * scale;
  renderCanvasOnly();
}

function getCanvasState(): CanvasState {
  return {
    story: activeDisplayStory(),
    camera,
    selectedNodeId,
    selectedEdgeId,
    selectedTimelineId,
    selectedClusterId,
    connectMode,
    connectStyle,
    connectFromId,
    branchMode,
    readOnly: Boolean(historyPreviewStory),
    snapToTimeline: preferences.snapToTimeline,
    pointerWorld,
    hoverNodeId,
    branchPreview,
    recordingNodeId,
    recordingSec: recSeconds,
  };
}

function syncViewportModeClasses(): void {
  const vp = document.getElementById('canvas-viewport');
  if (!vp) return;
  vp.classList.toggle('show-grid', preferences.showGrid);
  vp.classList.toggle('mode-connect-source', connectMode && !connectFromId);
  vp.classList.toggle('mode-connect-target', connectMode && Boolean(connectFromId));
  vp.classList.toggle('mode-branch', branchMode);
  vp.classList.toggle('mode-preview', Boolean(historyPreviewStory));
}

function renderCanvasOnly(): void {
  const svg = document.getElementById('canvas-svg') as SVGSVGElement | null;
  syncViewportModeClasses();
  if (svg) {
    renderCanvasSVG(svg, getCanvasState());
  }
}

async function exportTimelineAsPNG(): Promise<void> {
  if (!story.folderPath) {
    showStatus('Connect a workspace before exporting.', 3000);
    return;
  }
  const svgEl = document.getElementById('canvas-svg') as SVGSVGElement | null;
  const worldEl = svgEl?.querySelector('#world') as SVGGElement | null;
  if (!svgEl || !worldEl) return;

  showStatus('Rendering high-resolution timeline PNG…', 0);
  try {
    const bbox = worldEl.getBBox();
    const padX = 56;
    const padTop = 76;
    const padBottom = 56;
    const minX = Math.floor(bbox.x - padX);
    const minY = Math.floor(bbox.y - padTop);
    const width = Math.max(480, Math.ceil(bbox.width + padX * 2));
    const height = Math.max(320, Math.ceil(bbox.height + padTop + padBottom));

    const cs = getComputedStyle(document.documentElement);
    const tok = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    const bg = tok('--ui-bg', '#FFFBF5');
    const surface = tok('--ui-surface', '#FFFFFF');
    const surfaceHighest = tok('--ui-surface-highest', '#FFFFFF');
    const text = tok('--ui-text', '#1E1B2E');
    const textMuted = tok('--ui-text-muted', '#64748B');
    const border = tok('--ui-border', '#E2E8F0');
    const accent = tok('--ui-accent', '#4A355E');
    const fontFamily = tok('--ui-font', 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif');

    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.querySelectorAll('.timeline-extend-handle').forEach((el) => el.remove());
    const cloneWorld = clone.querySelector('#world');
    if (cloneWorld) {
      cloneWorld.setAttribute('transform', 'translate(0, 0) scale(1)');
    }

    const ns = 'http://www.w3.org/2000/svg';
    const defsEl = clone.querySelector('defs') || clone.insertBefore(document.createElementNS(ns, 'defs'), clone.firstChild);
    if (preferences.showGrid) {
      const pattern = document.createElementNS(ns, 'pattern');
      pattern.setAttribute('id', 'export-dot-grid');
      pattern.setAttribute('width', '22');
      pattern.setAttribute('height', '22');
      pattern.setAttribute('patternUnits', 'userSpaceOnUse');
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', '1.5');
      dot.setAttribute('cy', '1.5');
      dot.setAttribute('r', '1.1');
      dot.setAttribute('fill', border);
      dot.setAttribute('opacity', '0.65');
      pattern.appendChild(dot);
      defsEl.appendChild(pattern);
    }

    const bgRect = document.createElementNS(ns, 'rect');
    bgRect.setAttribute('x', String(minX));
    bgRect.setAttribute('y', String(minY));
    bgRect.setAttribute('width', String(width));
    bgRect.setAttribute('height', String(height));
    bgRect.setAttribute('fill', bg);
    clone.insertBefore(bgRect, cloneWorld);

    if (preferences.showGrid) {
      const gridRect = document.createElementNS(ns, 'rect');
      gridRect.setAttribute('x', String(minX));
      gridRect.setAttribute('y', String(minY));
      gridRect.setAttribute('width', String(width));
      gridRect.setAttribute('height', String(height));
      gridRect.setAttribute('fill', 'url(#export-dot-grid)');
      clone.insertBefore(gridRect, cloneWorld);
    }

    const titleText = document.createElementNS(ns, 'text');
    titleText.setAttribute('x', String(minX + 28));
    titleText.setAttribute('y', String(minY + 38));
    titleText.setAttribute('font-size', '18');
    titleText.setAttribute('font-weight', '800');
    titleText.setAttribute('fill', text);
    titleText.textContent = story.title || 'Ghostwriter Timeline';
    clone.appendChild(titleText);

    clone.setAttribute('xmlns', ns);
    clone.setAttribute('viewBox', `${minX} ${minY} ${width} ${height}`);
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    clone.setAttribute('style', `font-family:${fontFamily};`);

    let serialized = new XMLSerializer().serializeToString(clone);
    const replacements: Array<[string, string]> = [
      ['var(--ui-surface-highest)', surfaceHighest],
      ['var(--ui-surface)', surface],
      ['var(--ui-bg)', bg],
      ['var(--ui-text-muted)', textMuted],
      ['var(--ui-text)', text],
      ['var(--ui-border)', border],
      ['var(--ui-accent)', accent],
    ];
    for (const [token, val] of replacements) {
      serialized = serialized.split(token).join(val);
    }

    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to rasterize SVG timeline'));
      img.src = svgDataUrl;
    });

    const maxDim = 4096;
    const scale = Math.min(2, maxDim / width, maxDim / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngDataUrl = canvas.toDataURL('image/png');
    const slug = (story.slug || 'story').replace(/[^a-z0-9-_]+/gi, '-');
    const filename = `${slug}-timeline.png`;
    const saved = await callTool<{ absPath: string; filename: string }>('app_export_image', {
      storyDir: story.folderPath,
      filename,
      data: pngDataUrl,
    });
    showStatus(`Exported ${saved.filename} (${canvas.width}×${canvas.height}) to story folder.`, 4500);
  } catch (err: any) {
    showStatus(`Export failed: ${err.message}`, 5000);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function storySkills(): string[] {
  if (!story.skills) story.skills = [];
  return story.skills;
}

function toggleStorySkill(name: string): void {
  const clean = name.trim();
  if (!clean) return;
  pushUndo();
  const list = storySkills();
  const idx = list.indexOf(clean);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(clean);
  }
  persistStory(true);
  renderAll();
}

function syncDraftFromInputs(): void {
  if (!draftNewNodeId) return;
  const node = story.nodes.find((n) => n.id === draftNewNodeId);
  if (!node) return;
  const titleEl = document.getElementById('ins-title') as HTMLInputElement | null;
  const bodyEl = document.getElementById('ins-body') as HTMLTextAreaElement | null;
  const tlEl = document.getElementById('ins-timeline') as HTMLSelectElement | null;
  const clEl = document.getElementById('ins-cluster') as HTMLSelectElement | null;
  const citEl = document.getElementById('ins-citation') as HTMLInputElement | null;
  const ceEl = document.getElementById('ins-copyedit-only') as HTMLInputElement | null;
  if (titleEl) node.title = titleEl.value;
  if (bodyEl) node.body = bodyEl.value;
  if (tlEl) node.timelineId = tlEl.value;
  if (clEl) node.clusterId = clEl.value;
  if (citEl) node.citation = citEl.checked;
  if (ceEl) node.copyeditOnly = ceEl.checked;
}

function isDraftNodeModified(node: StoryNode): boolean {
  if (draftNewNodeDirty) return true;
  const title = node.title.trim();
  const body = (node.body || '').trim();
  if (title !== '' && title !== 'Story Beat') return true;
  if (body !== '') return true;
  if (node.clusterId) return true;
  if (node.citation || node.copyeditOnly) return true;
  if (draftNewNodeInit) {
    if ((node.timelineId || '') !== draftNewNodeInit.timelineId) return true;
    if (Math.hypot(node.x - draftNewNodeInit.x, node.y - draftNewNodeInit.y) > 4) return true;
  }
  return false;
}

function cancelDraftNewNode(rerender = true): void {
  if (!draftNewNodeId) return;
  const id = draftNewNodeId;
  draftNewNodeId = null;
  draftNewNodeDirty = false;
  draftNewNodeInit = null;
  story.nodes = story.nodes.filter((n) => n.id !== id);
  story.edges = story.edges.filter((e) => e.sourceId !== id && e.targetId !== id);
  if (selectedNodeId === id) selectedNodeId = null;
  if (activeDrawer === 'inspector') activeDrawer = 'none';
  if (rerender) renderAll();
}

function commitDraftNewNode(silent = false): void {
  if (!draftNewNodeId) return;
  syncDraftFromInputs();
  const id = draftNewNodeId;
  const idx = story.nodes.findIndex((n) => n.id === id);
  draftNewNodeId = null;
  draftNewNodeDirty = false;
  draftNewNodeInit = null;
  if (idx < 0) return;
  const node = story.nodes[idx];
  if (!node.title.trim()) node.title = 'Story Beat';
  story.nodes.splice(idx, 1);
  pushUndo();
  story.nodes.splice(idx, 0, node);
  persistStory(true, { historyLabel: `Added note: ${node.title}` });
  if (!silent) showStatus(`Saved note "${node.title}".`, 1800);
}

function resolveDraftNewNode(rerender = false): void {
  if (!draftNewNodeId) return;
  syncDraftFromInputs();
  const node = story.nodes.find((n) => n.id === draftNewNodeId);
  if (!node || !isDraftNodeModified(node)) {
    cancelDraftNewNode(rerender);
  } else {
    commitDraftNewNode(false);
    if (rerender) renderAll();
  }
}

function startNewNoteDraft(opts?: { x?: number; y?: number }): void {
  if (historyPreviewStory) exitHistoryPreview();
  resolveDraftNewNode(false);

  let x: number;
  let y: number;
  let timelineId = '';
  let timelineT = 50;

  if (opts?.x != null && opts?.y != null) {
    const sw = spineWidth(story);
    x = opts.x;
    y = opts.y;
    if (preferences.snapToTimeline && x >= SPINE_X0 - 40 && x <= SPINE_X0 + sw + 40) {
      let bestTl: Timeline | null = null;
      let bestDist = 165;
      for (const tl of story.timelines) {
        const d = Math.abs(y - (SPINE_Y + tl.offsetY));
        if (d < bestDist) {
          bestDist = d;
          bestTl = tl;
        }
      }
      if (bestTl) {
        timelineId = bestTl.id;
        timelineT = Math.max(0, Math.min(100, ((x - SPINE_X0) / sw) * 100));
      }
    }
  } else {
    const sw = spineWidth(story);
    timelineId = 'main';
    timelineT = Math.min(92, Math.max(8, (story.nodes.length + 1) * 14));
    const dir = story.nodes.length % 2 === 0 ? -1 : 1;
    x = SPINE_X0 + (timelineT / 100) * sw;
    y = SPINE_Y + dir * 115;
  }

  const node: StoryNode = {
    id: genId('node'),
    kind: 'note',
    title: 'Story Beat',
    body: '',
    timelineId,
    timelineT,
    x,
    y,
    tags: [],
    createdAt: new Date().toISOString(),
  };

  story.nodes.push(node);
  draftNewNodeId = node.id;
  draftNewNodeDirty = false;
  draftNewNodeInit = { timelineId, x, y };
  selectedNodeId = node.id;
  selectedEdgeId = null;
  selectedTimelineId = null;
  selectedClusterId = null;
  activeDrawer = 'inspector';
  renderAll();
  const titleInp = document.getElementById('ins-title') as HTMLInputElement | null;
  if (titleInp) {
    titleInp.focus();
    titleInp.select();
  }
}

function addNodeToCanvas(partial: Partial<StoryNode>, openInspector = false): StoryNode {
  resolveDraftNewNode(false);
  if (historyPreviewStory) exitHistoryPreview();
  pushUndo();
  const t = Math.min(92, Math.max(8, (story.nodes.length + 1) * 14));
  const dir = story.nodes.length % 2 === 0 ? -1 : 1;
  const node: StoryNode = {
    id: genId('node'),
    kind: partial.kind || 'note',
    title: partial.title || 'New Note',
    body: partial.body || '',
    url: partial.url || '',
    assetRelPath: partial.assetRelPath,
    assetAbsPath: partial.assetAbsPath,
    mimeType: partial.mimeType,
    sizeBytes: partial.sizeBytes,
    durationSec: partial.durationSec,
    timelineId: partial.timelineId !== undefined ? partial.timelineId : 'main',
    timelineT: partial.timelineT ?? t,
    x: partial.x ?? SPINE_X0 + (t / 100) * spineWidth(story),
    y: partial.y ?? SPINE_Y + dir * 115,
    clusterId: partial.clusterId,
    tags: partial.tags || [],
    createdAt: new Date().toISOString(),
  };
  story.nodes.push(node);
  selectedNodeId = node.id;
  selectedEdgeId = null;
  selectedTimelineId = null;
  selectedClusterId = null;
  activeDrawer = openInspector ? 'inspector' : 'none';
  persistStory(true, { historyLabel: `Added ${node.kind}: ${node.title}` });
  renderAll();
  return node;
}

function createVoiceNoteCard(): void {
  if (!story.folderPath) return;
  if (recorder.recording) {
    void toggleRecordingForNode(recordingNodeId || undefined);
    return;
  }
  resolveDraftNewNode(false);
  exitInteractiveModes();
  const node = addNodeToCanvas({
    kind: 'voice',
    title: 'Voice Note',
  });
  selectedNodeId = node.id;
  activeDrawer = 'inspector';
  renderAll();
  showStatus('Voice card placed — drag it anywhere and click Record when ready.', 3200);
}

async function toggleRecordingForNode(targetNodeId?: string): Promise<void> {
  if (!story.folderPath) return;
  if (!recorder.recording) {
    let target = targetNodeId ? story.nodes.find((n) => n.id === targetNodeId && n.kind === 'voice') : undefined;
    if (!target) {
      target = addNodeToCanvas({ kind: 'voice', title: 'Voice Note' });
    }
    try {
      const res = await callTool<{ recorder: RecorderStatus }>('app_record_start', {
        storyDir: story.folderPath,
        deviceId: preferences.microphoneId || '',
      });
      recorder = res.recorder;
      recordingNodeId = target.id;
      recSeconds = 0;
      recTimerHandle = window.setInterval(() => {
        recSeconds += 1;
        const lbl = document.getElementById('rec-label');
        if (lbl) lbl.textContent = `Stop (${recSeconds}s)`;
        const insBtn = document.getElementById('ins-voice-record-label');
        if (insBtn) insBtn.textContent = `Stop Recording (${recSeconds}s)`;
        renderCanvasOnly();
      }, 1000);
      const chosenDev = (recorder.devices || []).find((d) => d.id === preferences.microphoneId);
      const micNote = chosenDev ? ` (${chosenDev.name})` : '';
      showStatus(`Recording voice note${micNote}… click Stop when done.`, 0);
      renderAll();
    } catch (err: any) {
      recordingNodeId = null;
      showStatus(`Mic error: ${err.message}`, 5000);
    }
  } else {
    if (recTimerHandle) {
      window.clearInterval(recTimerHandle);
      recTimerHandle = null;
    }
    const activeRecId = recordingNodeId;
    recordingNodeId = null;
    try {
      const res = await callTool<{ result: any; recorder: RecorderStatus }>('app_record_stop', {});
      recorder = res.recorder;
      const r = res.result;
      const dur = Math.max(1, Math.round(r.durationSec || recSeconds));
      const existing = activeRecId ? story.nodes.find((n) => n.id === activeRecId) : undefined;
      if (existing) {
        pushUndo();
        if (existing.assetRelPath) {
          previewCache.delete(`${story.folderPath}:${existing.assetRelPath}`);
        }
        if (!existing.title || existing.title === 'Voice Note' || /^Voice Note \(\d+s\)$/.test(existing.title)) {
          existing.title = `Voice Note (${dur}s)`;
        }
        existing.assetRelPath = r.relPath;
        existing.assetAbsPath = r.absPath;
        existing.mimeType = r.mimeType;
        existing.sizeBytes = r.sizeBytes;
        existing.durationSec = r.durationSec || recSeconds;
        selectedNodeId = existing.id;
        persistStory(true, { historyLabel: `Recorded voice note: ${existing.title}` });
        void loadPreviewForRelPath(r.relPath, r.mimeType);
      } else {
        addNodeToCanvas({
          kind: 'voice',
          title: `Voice Note (${dur}s)`,
          assetRelPath: r.relPath,
          assetAbsPath: r.absPath,
          mimeType: r.mimeType,
          sizeBytes: r.sizeBytes,
          durationSec: r.durationSec || recSeconds,
        });
      }
      showStatus(`Saved voice note (${dur}s).`, 3000);
      renderAll();
    } catch (err: any) {
      recorder.recording = false;
      showStatus(`Stop error: ${err.message}`, 5000);
      renderAll();
    }
  }
}

async function openDirectoryPicker(
  mode: 'file' | 'hero' | 'node-image',
  startDir?: string,
  filter: PickerFilter = 'all',
  targetId = '',
): Promise<void> {
  pickerMode = mode;
  pickerFilter = filter;
  pickerTargetId = targetId;
  activeDrawer = 'picker';
  try {
    const res = await callTool<{ dir: string; parent: string; entries: DirEntry[] }>('app_browse_dir', {
      dir: startDir || workspaceDir || '',
    });
    pickerDir = res.dir;
    pickerParent = res.parent;
    pickerEntries = res.entries || [];
    renderDrawer();
  } catch (err: any) {
    showStatus(`Browse failed: ${err.message}`, 4000);
  }
}

function matchesPickerFilter(ent: DirEntry): boolean {
  if (ent.isDir || pickerFilter === 'all') return true;
  const lower = ent.name.toLowerCase();
  if (pickerFilter === 'image') return /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/.test(lower);
  if (pickerFilter === 'video') return /\.(mp4|mov|webm|mkv|m4v|avi)$/.test(lower);
  return true;
}

async function importDroppedFiles(files: FileList): Promise<void> {
  if (!story.folderPath || files.length === 0) return;
  for (const file of Array.from(files)) {
    if (file.size > 15 * 1024 * 1024) {
      showStatus(`${file.name} is over 15 MB; use Image, Video, or File to copy directly on disk.`, 4500);
      continue;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    try {
      const res = await callTool<any>('app_import_base64', {
        storyDir: story.folderPath,
        filename: file.name,
        mimeType: file.type,
        data: dataUrl,
      });
      addNodeToCanvas({
        kind: res.kind,
        title: res.title,
        assetRelPath: res.relPath,
        assetAbsPath: res.absPath,
        mimeType: res.mimeType,
        sizeBytes: res.sizeBytes,
      });
      showStatus(`Attached ${file.name}.`);
    } catch (err: any) {
      showStatus(`Drop failed: ${err.message}`, 4500);
    }
  }
}

function buildCanonicalEnvelope(
  contextType: string,
  userNote: string,
  manifestPath?: string,
  extraContext?: string,
  explicitTarget?: string,
): string {
  const lines: string[] = [`[Ghostwriter · ${contextType}]`];
  if (userNote.trim()) lines.push(userNote.trim());
  lines.push(`File: ${manifestPath || `${story.folderPath}/story.json`}`);
  if (workspaceInfo.isWorktree) {
    lines.push(`Worktree: ${workspaceInfo.branch || 'detached'} (linked)`);
  }
  const activeSkills = storySkills();
  if (activeSkills.length > 0) lines.push(`Skills: ${activeSkills.join(', ')}`);
  if (explicitTarget) {
    lines.push(`Target: ${explicitTarget}`);
  } else if (selectedNodeId) {
    const n = story.nodes.find((x) => x.id === selectedNodeId);
    if (n) lines.push(`Target: node ${n.id} (${n.kind}: ${n.title})`);
  }
  const summary = extraContext ||
    `Story "${story.title}" with ${story.timelines.length} timeline(s), ${story.nodes.length} node(s), ${story.edges.length} edge(s), ${story.clusters.length} cluster(s).`;
  lines.push(`Context: ${summary}`);
  return lines.join('\n');
}

function refreshHostCapabilities(): void {
  if (!connected) return;
  const caps = app.getHostCapabilities() as Record<string, any> | undefined;
  hostCanMessage = Boolean(caps?.message);
  hostCanContext = Boolean(caps?.updateModelContext);
  hostCanOpenLinks = Boolean(caps?.openLinks);
}

async function dispatchAgentMessage(envelope: string, successStatus: string): Promise<boolean> {
  refreshHostCapabilities();
  if (!hostCanMessage) {
    showStatus('Cannot send: no conversation is attached to this Ghostwriter pane. Open Ghostwriter from a project chat, or start a conversation first.', 6000);
    renderZone4();
    return false;
  }
  try {
    const res = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: envelope }] });
    if (res?.isError) {
      showStatus('Message not delivered: no active conversation found for this window. Start or focus a chat in this window, then try again.', 6000);
      return false;
    }
    showStatus(successStatus);
    return true;
  } catch (err: any) {
    showStatus(`Send failed: ${err?.message || 'could not reach active conversation'}`, 6000);
    return false;
  }
}

let connectBindTimer: number | null = null;
function stopConnectBindPoll(): void {
  if (connectBindTimer) {
    window.clearInterval(connectBindTimer);
    connectBindTimer = null;
  }
}

async function triggerConnectWorkspace(): Promise<void> {
  stopConnectBindPoll();
  const bindToken = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : genId('bind');
  const envelope = [
    '[Ghostwriter · Connect Workspace]',
    `Open this conversation's active workspace in Ghostwriter by calling open_ghostwriter with the active workspace path and bind_token "${bindToken}".`,
  ].join('\n');
  const sent = await dispatchAgentMessage(envelope, 'Connecting active workspace…');
  if (!sent) return;

  let attempts = 0;
  connectBindTimer = window.setInterval(async () => {
    attempts += 1;
    if (!needsWorkspace || attempts > 45) {
      stopConnectBindPoll();
      return;
    }
    try {
      const res = await callTool<BootstrapPayload & { bound?: boolean }>('app_claim_workspace_bind', { bind_token: bindToken });
      if (res?.bound && res.story) {
        stopConnectBindPoll();
        applyBootstrap(res);
        showStatus(`Connected to ${workspaceInfo.label}.`);
      }
    } catch {
      // Retry until timeout or ontoolresult binds the pane.
    }
  }, 650);
}

async function triggerResearchForNode(node: StoryNode): Promise<void> {
  if (!story.folderPath) return;
  try {
    await callTool('app_save_story', { story, baseRevision: story.revision || 0 });
    const query = node.body?.trim() ? `${node.title} (${node.body.trim()})` : node.title;
    const note = `Research topic: "${query}". Use web search or a research agent to gather key facts, references, and primary sources. For each finding, call add_story_node (story_dir="${story.folderPath}", kind="url" or "note", tags=["research-finding","unreviewed"], cluster_id="${node.clusterId || ''}", placed near x=${Math.round(node.x)}, y=${Math.round(node.y)}) and link it to ${node.id} with connect_story_nodes, then call open_ghostwriter(story_dir="${story.folderPath}") so I can review the cards on the canvas.`;
    const envelope = buildCanonicalEnvelope(
      'Research',
      note,
      `${story.folderPath}/story.json`,
      `Research topic node ${node.id} in "${story.title}" (${story.folderPath}).`,
      `node ${node.id} (research: ${node.title})`,
    );
    await dispatchAgentMessage(envelope, 'Research dispatched to Antigravity. New cards will appear on the canvas.');
  } catch (err: any) {
    showStatus(`Research handoff failed: ${err.message}`, 4500);
  }
}

async function handleMaterialiseSubmit(): Promise<void> {
  if (!story.folderPath) return;
  try {
    showStatus('Writing materialise manifest…', 0);
    const activeSkills = storySkills();
    const res = await callTool<{ story?: Story; manifestPath: string; manifest: any }>('app_materialise', {
      story,
      baseRevision: story.revision || 0,
      targetFormat: materialiseFormat,
      customFormat: materialiseCustom,
      instructions: materialiseInstructions,
      outputPath: materialiseOutput,
      skills: activeSkills,
    });
    if (res?.story) {
      story = res.story;
      if (!story.skills) story.skills = [];
    }
    preferences.defaultFormat = materialiseFormat;
    void callTool('app_save_preferences', { preferences });

    const formatLabel = materialiseFormat === 'custom' && materialiseCustom.trim()
      ? materialiseCustom.trim()
      : materialiseFormat.replace('_', ' ');
    const assetCount = res.manifest?.assets?.length || 0;
    const pendingTaskCount = res.manifest?.pendingTasks?.length || 0;
    const resolved: Array<{ name: string; path?: string }> = res.manifest?.resolvedSkills || [];
    const skillInstructions = activeSkills.length > 0
      ? ` Mandatory pre-draft step: call read_file fresh on every skill listed in resolvedSkills[] (${resolved.map((s) => s.path ? `${s.name}: ${s.path}` : s.name).join('; ')}) before writing, even if loaded earlier in this session. Enforce every rule in those skills and run a strict self-audit against them (including translating raw code symbols or API identifiers from canvas/research cards into plain language unless code is explicitly requested) before saving the final output.`
      : '';
    const taskInstructions = pendingTaskCount > 0
      ? ` Also process the ${pendingTaskCount} pending task card(s) listed in pendingTasks[] in materialise.json (either updating the canvas first or applying their structural instructions during drafting, and marking executed task cards with tags=["task-done"]).`
      : '';
    const hasCitations = story.nodes.some((n) => n.kind === 'note' && n.citation);
    const hasCopyeditOnly = story.nodes.some((n) => n.kind === 'note' && n.copyeditOnly);
    const flagParts: string[] = [];
    if (hasCitations) flagParts.push('preserve any note with citation:true verbatim (exact full quote, no paraphrasing)');
    if (hasCopyeditOnly) flagParts.push('treat any note with copyeditOnly:true at face value (fix typos/grammar only without changing tone, voice, or phrasing)');
    const flagInstructions = flagParts.length > 0 ? ` Editorial note flags: ${flagParts.join('; ')}.` : '';
    const note = `Materialise "${story.title}" as a ${formatLabel}. Read materialise.json and every attached asset file listed in assets[], honouring timeline order, branches, clusters, and edge relationships (including node-to-node, cluster-to-node, node-to-cluster, and cluster-to-cluster links and dashed callback arcs).${flagInstructions}${taskInstructions}${skillInstructions}${materialiseInstructions.trim() ? ` Style notes: ${materialiseInstructions.trim()}` : ''}${materialiseOutput.trim() ? ` Save output to: ${materialiseOutput.trim()}` : ''}`;
    const envelope = buildCanonicalEnvelope(
      'Materialise',
      note,
      res.manifestPath,
      `${story.timelines.length} timeline(s), ${story.nodes.length} node(s), ${assetCount} local asset file(s), ${story.edges.length} edge(s).`,
    );

    const sent = await dispatchAgentMessage(envelope, 'Sent to Antigravity to materialise.');
    if (sent) {
      activeDrawer = 'none';
      renderDrawer();
    } else {
      showStatus(`Manifest saved to ${res.manifestPath}, but message could not be sent to a conversation. Open a chat in this window and retry.`, 6500);
    }
  } catch (err: any) {
    showStatus(`Materialise failed: ${err.message}`, 5000);
  }
}

async function handleDockAttach(): Promise<void> {
  refreshHostCapabilities();
  if (!hostCanContext) {
    showStatus('Attach is unavailable: no active conversation in this window.', 5000);
    return;
  }
  try {
    const input = document.getElementById('dock-input') as HTMLInputElement | null;
    const note = input?.value || '';
    const text = buildCanonicalEnvelope('Story Context', note);
    const selNode = selectedNodeId ? story.nodes.find((n) => n.id === selectedNodeId) : undefined;
    const chipLabel = selNode ? `Ghostwriter: ${selNode.title}` : `Ghostwriter: ${story.title}`;
    const res = await app.updateModelContext({
      content: [{
        type: 'text',
        text,
        _meta: { 'com.google.antigravity/ui': { label: chipLabel } },
      } as any],
    }) as { isError?: boolean } | undefined;
    if (res?.isError) {
      showStatus('Attach failed: no active conversation found for this window.', 5000);
      return;
    }
    attachedSummary = selectedNodeId
      ? `Attached node + "${story.title}"`
      : `Attached "${story.title}" (${story.nodes.length} nodes)`;
    renderZone4();
  } catch (err: any) {
    showStatus(`Attach failed: ${err?.message || 'unable to attach context'}`, 5000);
  }
}

async function handleDockClear(): Promise<void> {
  if (!hostCanContext) return;
  await app.updateModelContext({ content: [] });
  attachedSummary = '';
  renderZone4();
}

async function handleDockSend(): Promise<void> {
  const input = document.getElementById('dock-input') as HTMLInputElement | null;
  const note = input?.value.trim() || `Review the current "${story.title}" storyboard and suggest next beats or connections.`;
  const text = buildCanonicalEnvelope('Canvas Note', note);
  const sent = await dispatchAgentMessage(text, 'Sent to Antigravity.');
  if (sent && input) input.value = '';
}

function describeTaskScope(node: StoryNode): { clusterTitle: string; clusterPeers: StoryNode[]; connectedNodes: StoryNode[]; summaryText: string } {
  const cluster = node.clusterId ? story.clusters.find((c) => c.id === node.clusterId) : undefined;
  const clusterPeers = cluster
    ? story.nodes.filter((n) => n.clusterId === cluster.id && n.id !== node.id)
    : [];
  const connectedIds = new Set<string>();
  for (const e of story.edges) {
    if (e.sourceId === node.id) connectedIds.add(e.targetId);
    if (e.targetId === node.id) connectedIds.add(e.sourceId);
  }
  const connectedNodes = story.nodes.filter((n) => connectedIds.has(n.id));
  const connectedClusters = story.clusters.filter((c) => connectedIds.has(c.id));
  const parts: string[] = [];
  if (cluster) parts.push(`Cluster "${cluster.title}" (${clusterPeers.length} peer card${clusterPeers.length === 1 ? '' : 's'})`);
  if (connectedClusters.length > 0) parts.push(`Connected to cluster${connectedClusters.length === 1 ? '' : 's'} ${connectedClusters.map((c) => `"${c.title}"`).join(', ')}`);
  if (connectedNodes.length > 0) parts.push(`Connected to ${connectedNodes.length} card${connectedNodes.length === 1 ? '' : 's'} (${connectedNodes.map((n) => `"${n.title}"`).slice(0, 3).join(', ')}${connectedNodes.length > 3 ? '…' : ''})`);
  const summaryText = parts.length > 0
    ? parts.join(' · ')
    : 'Not linked to a cluster or card yet (operates on its timeline position or the whole story).';
  return { clusterTitle: cluster?.title || '', clusterPeers, connectedNodes, summaryText };
}

async function triggerTaskForNode(node: StoryNode): Promise<void> {
  if (!story.folderPath) return;
  try {
    await callTool('app_save_story', { story, baseRevision: story.revision || 0 });
    const scope = describeTaskScope(node);
    const instruction = node.body?.trim() ? `${node.title}: ${node.body.trim()}` : node.title;
    const scopeDetail = [
      scope.clusterTitle ? `Cluster "${scope.clusterTitle}" members: ${scope.clusterPeers.map((n) => `${n.id} ("${n.title}")`).join(', ') || 'none'}.` : '',
      scope.connectedNodes.length > 0 ? `Connected cards: ${scope.connectedNodes.map((n) => `${n.id} ("${n.title}")`).join(', ')}.` : '',
    ].filter(Boolean).join(' ');
    const note = `Execute canvas task "${instruction}". Read story.json and inspect the target scope (${scopeDetail || 'entire story / timeline position'}). Perform the requested canvas transformation directly using Ghostwriter's CRUD tools (add_story_node, update_story_node, delete_story_node, connect_story_nodes, update_story_cluster, etc.). When finished, mark this task card done with update_story_node(story_dir="${story.folderPath}", node_id="${node.id}", tags=["task-done"]) (or delete it if the task replaced it) and call open_ghostwriter(story_dir="${story.folderPath}") so I can see the updated canvas live.`;
    const envelope = buildCanonicalEnvelope(
      'Task',
      note,
      `${story.folderPath}/story.json`,
      `Task card ${node.id} in "${story.title}" (${story.folderPath}). ${scope.summaryText}`,
      `node ${node.id} (task: ${node.title})`,
    );
    await dispatchAgentMessage(envelope, 'Task dispatched to Antigravity. Canvas will update automatically.');
  } catch (err: any) {
    showStatus(`Task handoff failed: ${err.message}`, 4500);
  }
}

async function triggerIllustrateForNode(node: StoryNode): Promise<void> {
  if (!story.folderPath) return;
  try {
    await callTool('app_save_story', { story, baseRevision: story.revision || 0 });
    const brief = node.body?.trim() ? `${node.title}: ${node.body.trim()}` : node.title;
    const tagSummary = node.tags && node.tags.length > 0 ? ` Tags/specs: ${node.tags.join(', ')}.` : '';
    const note = `Generate an illustration/diagram using Nano Banana 3 for "${brief}".${tagSummary} Inspect story.json and any nodes connected to ${node.id} (or sharing its cluster) so the diagram accurately reflects the surrounding concepts. Keep the visual clean, legible on light and dark themes, and focused on one clear concept. Save the generated PNG, then attach it directly to this card with update_story_node(story_dir="${story.folderPath}", node_id="${node.id}", file_path="<generated_png_path>", tags=["illustration","unreviewed"]) and call open_ghostwriter(story_dir="${story.folderPath}") so I can preview and review it on the canvas.`;
    const envelope = buildCanonicalEnvelope(
      'Illustrate',
      note,
      `${story.folderPath}/story.json`,
      `Illustration/diagram card ${node.id} in "${story.title}" (${story.folderPath}).`,
      `node ${node.id} (illustration: ${node.title})`,
    );
    await dispatchAgentMessage(envelope, 'Illustration request sent to Nano Banana 3.');
  } catch (err: any) {
    showStatus(`Illustrate handoff failed: ${err.message}`, 4500);
  }
}

function defaultCoverMeta(format: string, isMain: boolean): { role: string; aspect: string } {
  if (!isMain) {
    return { role: 'Chapter / Arc Visual', aspect: '16:9' };
  }
  switch (format) {
    case 'blog_post': return { role: 'Hero Image', aspect: '16:9' };
    case 'book': return { role: 'Book Cover', aspect: '2:3' };
    case 'chapter': return { role: 'Chapter Opener', aspect: '16:9' };
    case 'screenplay':
    case 'play': return { role: 'Poster / Key Art', aspect: '2:3' };
    case 'short_story':
    case 'poem': return { role: 'Title Illustration', aspect: '3:4' };
    default: return { role: 'Key Visual', aspect: '16:9' };
  }
}

async function triggerHeroForTimeline(tl: Timeline): Promise<void> {
  if (!story.folderPath) return;
  try {
    const defaults = defaultCoverMeta(materialiseFormat, tl.id === 'main');
    const role = tl.heroRole?.trim() || defaults.role;
    const aspect = tl.heroAspect?.trim() || defaults.aspect;
    tl.heroRole = role;
    tl.heroAspect = aspect;
    await callTool('app_save_story', { story, baseRevision: story.revision || 0 });
    const promptPart = tl.heroPrompt?.trim()
      ? ` Visual direction: ${tl.heroPrompt.trim()}.`
      : '';
    const arcPart = tl.narrative?.trim()
      ? ` Narrative arc: ${tl.narrative.trim()}.`
      : '';
    const note = `Generate a ${aspect} ${role} using Nano Banana 3 for "${story.title}" (${tl.title}).${promptPart}${arcPart} Read story.json to capture the overarching theme in one clear, uncluttered visual concept (not a laundry list of icons) that fits a ${role} and reads cleanly on light and dark backgrounds. Save the generated PNG, then attach it directly to the timeline with update_story_timeline(story_dir="${story.folderPath}", timeline_id="${tl.id}", hero_file_path="<generated_png_path>", hero_role="${role}", hero_aspect="${aspect}") and call open_ghostwriter(story_dir="${story.folderPath}") so I can preview it in the Timeline Inspector.`;
    const envelope = buildCanonicalEnvelope(
      'Illustrate',
      note,
      `${story.folderPath}/story.json`,
      `${role} (${aspect}) for timeline ${tl.id} ("${tl.title}") in "${story.title}".`,
      `timeline ${tl.id} (${role})`,
    );
    await dispatchAgentMessage(envelope, `${role} (${aspect}) request sent to Nano Banana 3.`);
  } catch (err: any) {
    showStatus(`Cover visual handoff failed: ${err.message}`, 4500);
  }
}

async function loadPreviewForRelPath(relPath: string, mimeType?: string): Promise<void> {
  if (!relPath || !story.folderPath) return;
  const key = `${story.folderPath}:${relPath}`;
  if (previewCache.has(key)) return;
  try {
    const res = await callTool<{ dataUri: string }>('app_read_asset_preview', {
      storyDir: story.folderPath,
      relPath,
      mimeType: mimeType || '',
    });
    if (res.dataUri) {
      previewCache.set(key, res.dataUri);
      if (activeDrawer === 'inspector') renderDrawer();
    }
  } catch {
    // Asset exceeds 12 MiB inline preview limit.
  }
}

async function loadPreviewForNode(node: StoryNode): Promise<void> {
  if (!node.assetRelPath || !story.folderPath) return;
  if (node.kind !== 'image' && node.kind !== 'illustration' && node.kind !== 'voice' && node.kind !== 'video') return;
  await loadPreviewForRelPath(node.assetRelPath, node.mimeType);
}

function renderZone4(): void {
  const z4 = document.getElementById('zone4');
  if (!z4) return;
  if (!hostCanMessage && !hostCanContext) {
    z4.style.display = 'flex';
    z4.innerHTML = `<div style="font-size:11px;color:var(--ui-text-muted);padding:4px 8px">No active conversation bound to this window. Open Ghostwriter from a project chat to send tasks or materialise.</div>`;
    return;
  }
  z4.style.display = 'flex';
  z4.innerHTML = `
    ${attachedSummary ? `
      <div class="attached-banner">
        <span>${escapeHtml(attachedSummary)}</span>
        <button class="btn-secondary" id="btn-clear-attach" style="padding:2px 7px;font-size:11px">Clear</button>
      </div>
    ` : ''}
    <div class="dock-row">
      <input id="dock-input" class="dock-input" type="text" placeholder="Ask Antigravity about this timeline or selection…"/>
      ${hostCanContext ? `<button class="btn-secondary" id="btn-dock-attach" title="Attach context to your next chat message (⇧⌘↵)">${icons.attach(14)}<span>Attach</span></button>` : ''}
      ${hostCanMessage ? `<button class="btn-primary" id="btn-dock-send" title="Send now to chat (⌘↵)">${icons.send(14)}<span>Send</span></button>` : ''}
    </div>
  `;
  document.getElementById('btn-clear-attach')?.addEventListener('click', () => void handleDockClear());
  document.getElementById('btn-dock-attach')?.addEventListener('click', () => void handleDockAttach());
  document.getElementById('btn-dock-send')?.addEventListener('click', () => void handleDockSend());
  document.getElementById('dock-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.shiftKey) {
      e.preventDefault();
      void handleDockAttach();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleDockSend();
    }
  });
}

function renderSkillChipsSection(idPrefix: string): string {
  const selected = storySkills();
  const q = skillSearch.trim().toLowerCase();
  const filtered = availableSkills.filter((sk) =>
    !q || sk.name.toLowerCase().includes(q) || (sk.description || '').toLowerCase().includes(q),
  );
  return `
    <div class="field">
      <label>Active Skills for Gemini (${selected.length})</label>
      <div class="skill-chip-list">
        ${selected.map((name) => `
          <button class="skill-chip active" data-toggle-skill="${escapeHtml(name)}" title="Click to remove">${escapeHtml(name)} ×</button>
        `).join('') || '<span style="font-size:11px;color:var(--ui-text-muted)">None selected (e.g. plain-english, my-voice)</span>'}
      </div>
    </div>
    <div class="field">
      <label>Add or Toggle Skill</label>
      <div class="row">
        <input id="${idPrefix}-skill-input" type="text" placeholder="Filter or type skill name (e.g. plain-english)" value="${escapeHtml(skillSearch)}"/>
        <button class="btn-secondary" id="${idPrefix}-skill-add">${icons.plus(14)}</button>
      </div>
      <div class="skill-chip-list" style="max-height:110px;overflow-y:auto;padding-top:4px">
        ${filtered.slice(0, 24).map((sk) => {
          const isOn = selected.includes(sk.name);
          return `<button class="skill-chip ${isOn ? 'active' : ''}" data-toggle-skill="${escapeHtml(sk.name)}" title="${escapeHtml(sk.description || sk.source)}">${escapeHtml(sk.name)}</button>`;
        }).join('')}
      </div>
    </div>
  `;
}

function bindSkillChipsSection(host: HTMLElement, idPrefix: string): void {
  host.querySelectorAll('[data-toggle-skill]').forEach((el) => {
    el.addEventListener('click', () => {
      const name = (el as HTMLElement).dataset.toggleSkill || '';
      toggleStorySkill(name);
    });
  });
  const inp = document.getElementById(`${idPrefix}-skill-input`) as HTMLInputElement | null;
  inp?.addEventListener('input', () => {
    skillSearch = inp.value;
    renderDrawer();
    const fresh = document.getElementById(`${idPrefix}-skill-input`) as HTMLInputElement | null;
    if (fresh) {
      fresh.focus();
      fresh.setSelectionRange(fresh.value.length, fresh.value.length);
    }
  });
  inp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && inp.value.trim()) {
      e.preventDefault();
      const val = inp.value.trim();
      skillSearch = '';
      if (!storySkills().includes(val)) toggleStorySkill(val);
    }
  });
  document.getElementById(`${idPrefix}-skill-add`)?.addEventListener('click', () => {
    const val = inp?.value.trim() || '';
    if (!val) return;
    skillSearch = '';
    if (!storySkills().includes(val)) {
      toggleStorySkill(val);
    } else {
      renderDrawer();
    }
  });
}

function renderDrawer(): void {
  if (draftNewNodeId && (activeDrawer !== 'inspector' || selectedNodeId !== draftNewNodeId)) {
    resolveDraftNewNode(false);
    renderCanvasOnly();
  }
  const host = document.getElementById('drawer-host');
  if (!host) return;
  if (activeDrawer === 'none') {
    host.innerHTML = '';
    return;
  }

  if (activeDrawer === 'history') {
    const chrono = [...checkpoints].reverse(); // oldest -> newest for replay scrubber
    const curReplayIdx = historyPreviewId
      ? Math.max(0, chrono.findIndex((c) => c.id === historyPreviewId))
      : Math.max(0, chrono.length - 1);

    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>Version History &amp; Replay</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Save Named Checkpoint</label>
            <div class="row">
              <input id="cp-label-input" type="text" placeholder="e.g. Before restructuring Act II"/>
              <button class="btn-primary" id="btn-save-cp" title="Pin checkpoint">${icons.bookmark(14)}</button>
            </div>
          </div>
          ${chrono.length > 1 ? `
            <div class="field">
              <label>Time-Lapse Replay (${curReplayIdx + 1} / ${chrono.length})</label>
              <div class="history-controls">
                <button class="icon-btn ${replayPlaying ? 'active' : ''}" id="btn-replay-toggle" title="${replayPlaying ? 'Pause replay' : 'Play history replay'}">
                  ${replayPlaying ? icons.pause(14) : icons.play(14)}
                </button>
                <input id="replay-scrubber" type="range" min="0" max="${chrono.length - 1}" value="${curReplayIdx}"/>
              </div>
            </div>
          ` : ''}
          <div class="section-divider"></div>
          <div class="field">
            <label>Checkpoints (${checkpoints.length}) — click to preview</label>
            <div style="display:flex;flex-direction:column;gap:5px;max-height:260px;overflow-y:auto">
              ${checkpoints.map((cp) => {
                const isPreview = cp.id === historyPreviewId;
                const badgeClass = cp.kind === 'manual' ? 'manual' : cp.kind === 'restore' ? 'restore' : cp.actor === 'agent' ? 'agent' : '';
                const badgeLabel = cp.kind === 'manual' ? 'Pinned' : cp.kind === 'restore' ? 'Restored' : cp.actor === 'agent' ? 'Agent' : 'Auto';
                return `
                  <div class="list-item ${isPreview ? 'active' : ''}" data-cp-id="${escapeHtml(cp.id)}" style="flex-direction:column;align-items:stretch;gap:4px">
                    <div class="row-between">
                      <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(cp.label)}</strong>
                      <span class="cp-badge ${badgeClass}">${badgeLabel}</span>
                    </div>
                    <div class="row-between" style="font-size:10.5px;color:var(--ui-text-muted)">
                      <span>${formatTime(cp.timestamp)} · rev ${cp.revision}</span>
                      <span>${cp.nodeCount}n · ${cp.edgeCount}e · ${cp.timelineCount}t</span>
                    </div>
                    ${isPreview ? `
                      <div class="row" style="margin-top:2px">
                        <button class="btn-primary" data-restore-cp="${escapeHtml(cp.id)}" style="flex:1;padding:4px 8px;font-size:11px">Restore This Version</button>
                        <button class="btn-secondary" id="btn-exit-cp" style="padding:4px 8px;font-size:11px">Exit</button>
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('') || '<div style="font-size:12px;color:var(--ui-text-muted)">No checkpoints yet.</div>'}
            </div>
          </div>
        </div>
      </div>
    `;

    document.getElementById('drawer-close')?.addEventListener('click', () => {
      exitHistoryPreview();
      activeDrawer = 'none';
      renderAll();
    });
    const saveCp = async () => {
      const inp = document.getElementById('cp-label-input') as HTMLInputElement;
      const label = inp.value.trim();
      try {
        const res = await callTool<{ checkpoints: CheckpointMeta[] }>('app_create_checkpoint', {
          storyDir: story.folderPath,
          label,
        });
        checkpoints = res.checkpoints || checkpoints;
        inp.value = '';
        renderDrawer();
        showStatus('Saved named checkpoint.');
      } catch (err: any) {
        showStatus(`Checkpoint failed: ${err.message}`, 4000);
      }
    };
    document.getElementById('btn-save-cp')?.addEventListener('click', () => void saveCp());
    document.getElementById('cp-label-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void saveCp();
      }
    });
    document.getElementById('replay-scrubber')?.addEventListener('input', (e) => {
      stopReplay();
      const idx = Number((e.target as HTMLInputElement).value);
      const target = chrono[idx];
      if (target) void previewCheckpoint(target.id);
    });
    document.getElementById('btn-replay-toggle')?.addEventListener('click', () => {
      if (replayPlaying) {
        stopReplay();
        renderDrawer();
        return;
      }
      if (chrono.length < 2) return;
      replayPlaying = true;
      let idx = historyPreviewId ? chrono.findIndex((c) => c.id === historyPreviewId) : 0;
      if (idx < 0 || idx >= chrono.length - 1) idx = 0;
      void previewCheckpoint(chrono[idx].id);
      replayTimer = window.setInterval(() => {
        idx += 1;
        if (idx >= chrono.length) {
          stopReplay();
          renderDrawer();
          return;
        }
        void previewCheckpoint(chrono[idx].id);
      }, 850);
      renderDrawer();
    });
    host.querySelectorAll('[data-cp-id]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        stopReplay();
        const id = (el as HTMLElement).dataset.cpId!;
        void previewCheckpoint(id);
      });
    });
    host.querySelectorAll('[data-restore-cp]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.restoreCp!;
        void restoreCheckpoint(id);
      });
    });
    document.getElementById('btn-exit-cp')?.addEventListener('click', () => exitHistoryPreview());
    return;
  }

  if (activeDrawer === 'materialise') {
    const formats = [
      ['blog_post', 'Blog Post'],
      ['short_story', 'Short Story'],
      ['poem', 'Poem'],
      ['chapter', 'Chapter'],
      ['book', 'Book'],
      ['screenplay', 'Screenplay'],
      ['play', 'Stage Play'],
      ['outline', 'Outline'],
      ['custom', 'Custom'],
    ];
    host.innerHTML = `
      <div class="inline-drawer drawer-materialise">
        <div class="drawer-header">
          <span>Materialise Narrative</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Output Format</label>
            <div class="format-grid">
              ${formats.map(([id, label]) => `
                <button class="format-chip ${materialiseFormat === id ? 'active' : ''}" data-fmt="${id}">${label}</button>
              `).join('')}
            </div>
          </div>
          ${materialiseFormat === 'custom' ? `
            <div class="field">
              <label>Custom Format</label>
              <input id="mat-custom" type="text" placeholder="e.g. Technical blog post, podcast episode" value="${escapeHtml(materialiseCustom)}"/>
            </div>
          ` : ''}
          ${renderSkillChipsSection('mat')}
          <div class="field">
            <label>Style &amp; Direction (optional)</label>
            <textarea id="mat-instructions" placeholder="Voice, tone, POV, pacing, or anything Gemini should emphasise…">${escapeHtml(materialiseInstructions)}</textarea>
          </div>
          <div class="field">
            <label>Output File Name (optional)</label>
            <input id="mat-output" type="text" placeholder="e.g. draft.md" value="${escapeHtml(materialiseOutput)}"/>
          </div>
          <button class="btn-primary" id="btn-run-materialise">${icons.materialise(15)}<span>Send to Gemini to Materialise</span></button>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    host.querySelectorAll('.format-chip').forEach((el) => {
      el.addEventListener('click', () => {
        materialiseFormat = (el as HTMLElement).dataset.fmt || 'short_story';
        renderDrawer();
      });
    });
    bindSkillChipsSection(host, 'mat');
    document.getElementById('mat-custom')?.addEventListener('input', (e) => { materialiseCustom = (e.target as HTMLInputElement).value; });
    document.getElementById('mat-instructions')?.addEventListener('input', (e) => { materialiseInstructions = (e.target as HTMLTextAreaElement).value; });
    document.getElementById('mat-output')?.addEventListener('input', (e) => { materialiseOutput = (e.target as HTMLInputElement).value; });
    document.getElementById('btn-run-materialise')?.addEventListener('click', () => void handleMaterialiseSubmit());
    return;
  }

  if (activeDrawer === 'skills') {
    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>Model Skills</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div style="font-size:11px;color:var(--ui-text-muted)">
            Skills selected here are saved with this story and passed to Gemini on Research and Materialise.
          </div>
          ${renderSkillChipsSection('sk')}
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    bindSkillChipsSection(host, 'sk');
    return;
  }

  if (activeDrawer === 'illustrate') {
    const styles = [
      ['diagram', 'Diagram'],
      ['architecture', 'Architecture'],
      ['illustration', 'Illustration'],
      ['infographic', 'Infographic'],
      ['sketch', 'Sketch'],
    ];
    const aspects = ['16:9', '4:3', '1:1', '3:2', '9:16'];
    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>Illustrate / Diagram (Nano Banana 3)</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Title</label>
            <input id="ill-title" type="text" placeholder="e.g. MCP Apps Security Layers Diagram"/>
          </div>
          <div class="field">
            <label>Visual Type</label>
            <div class="skill-chip-list">
              ${styles.map(([id, label]) => `<button class="skill-chip ${illustrateStyle === id ? 'active' : ''}" data-ill-style="${id}">${label}</button>`).join('')}
            </div>
          </div>
          <div class="field">
            <label>Aspect Ratio</label>
            <div class="skill-chip-list">
              ${aspects.map((ar) => `<button class="skill-chip ${illustrateAspect === ar ? 'active' : ''}" data-ill-aspect="${ar}">${ar}</button>`).join('')}
            </div>
          </div>
          <div class="field">
            <label>Visual Brief / Diagram Details</label>
            <textarea id="ill-brief" placeholder="Describe the boxes, flow, metaphor, palette, or mood. You can also add the card first, link it to topic nodes, then click Generate…"></textarea>
          </div>
          <div class="field">
            <label>Attach to Timeline</label>
            <select id="ill-timeline">
              <option value="main">Sacred Timeline</option>
              ${story.timelines.filter((t) => t.id !== 'main').map((tl) => `<option value="${escapeHtml(tl.id)}">${escapeHtml(tl.title)}</option>`).join('')}
              <option value="">Floating (unattached)</option>
            </select>
          </div>
          ${story.clusters.length > 0 ? `
            <div class="field">
              <label>Cluster (optional)</label>
              <select id="ill-cluster">
                <option value="">None</option>
                ${story.clusters.map((cl) => `<option value="${escapeHtml(cl.id)}">${escapeHtml(cl.title)}</option>`).join('')}
              </select>
            </div>
          ` : ''}
          <div class="row">
            <button class="btn-primary" id="btn-ill-run" style="flex:1">${icons.illustrate(14)}<span>Add &amp; Generate</span></button>
            <button class="btn-secondary" id="btn-ill-only">Add Card</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    host.querySelectorAll('[data-ill-style]').forEach((el) => {
      el.addEventListener('click', () => {
        illustrateStyle = (el as HTMLElement).dataset.illStyle || 'diagram';
        renderDrawer();
      });
    });
    host.querySelectorAll('[data-ill-aspect]').forEach((el) => {
      el.addEventListener('click', () => {
        illustrateAspect = (el as HTMLElement).dataset.illAspect || '16:9';
        renderDrawer();
      });
    });
    const createIllNode = () => {
      const title = (document.getElementById('ill-title') as HTMLInputElement).value.trim();
      if (!title) {
        showStatus('Enter an illustration or diagram title first.');
        return null;
      }
      const body = (document.getElementById('ill-brief') as HTMLTextAreaElement).value.trim();
      const timelineId = (document.getElementById('ill-timeline') as HTMLSelectElement).value;
      const clusterEl = document.getElementById('ill-cluster') as HTMLSelectElement | null;
      const clusterId = clusterEl ? clusterEl.value : '';
      return addNodeToCanvas({
        kind: 'illustration',
        title,
        body,
        timelineId,
        clusterId,
        tags: ['nano-banana-3', illustrateStyle, `aspect:${illustrateAspect}`],
      });
    };
    document.getElementById('btn-ill-only')?.addEventListener('click', () => { createIllNode(); });
    document.getElementById('btn-ill-run')?.addEventListener('click', () => {
      const node = createIllNode();
      if (node) void triggerIllustrateForNode(node);
    });
    return;
  }

  if (activeDrawer === 'task') {
    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>Add Agent Task Card</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Task Title</label>
            <input id="task-title" type="text" placeholder="e.g. Summarise group into one card"/>
          </div>
          <div class="field">
            <label>Instructions for Antigravity</label>
            <textarea id="task-body" rows="4" placeholder="e.g. Summarise all cards in this cluster and replace them with one concise card, or split the connected card into 3 separate beats…"></textarea>
          </div>
          <div class="field">
            <label>Attach to Timeline</label>
            <select id="task-timeline">
              <option value="main">Sacred Timeline</option>
              ${story.timelines.filter((t) => t.id !== 'main').map((tl) => `<option value="${escapeHtml(tl.id)}">${escapeHtml(tl.title)}</option>`).join('')}
              <option value="">Floating (unattached)</option>
            </select>
          </div>
          ${story.clusters.length > 0 ? `
            <div class="field">
              <label>Target Cluster (optional)</label>
              <select id="task-cluster">
                <option value="">None</option>
                ${story.clusters.map((cl) => `<option value="${escapeHtml(cl.id)}">${escapeHtml(cl.title)}</option>`).join('')}
              </select>
            </div>
          ` : ''}
          <div style="font-size:11px;color:var(--ui-text-muted)">Run now to transform the canvas immediately, or queue it so Materialise runs it automatically in a batch.</div>
          <div class="row">
            <button class="btn-primary" id="btn-task-run" style="flex:1">${icons.task(14)}<span>Add &amp; Run Now</span></button>
            <button class="btn-secondary" id="btn-task-queue">Queue Card</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    const createTaskNode = () => {
      const title = (document.getElementById('task-title') as HTMLInputElement).value.trim();
      if (!title) {
        showStatus('Enter a task title first.');
        return null;
      }
      const body = (document.getElementById('task-body') as HTMLTextAreaElement).value.trim();
      const timelineId = (document.getElementById('task-timeline') as HTMLSelectElement).value;
      const clusterEl = document.getElementById('task-cluster') as HTMLSelectElement | null;
      const clusterId = clusterEl ? clusterEl.value : '';
      return addNodeToCanvas({ kind: 'task', title, body, timelineId, clusterId });
    };
    document.getElementById('btn-task-queue')?.addEventListener('click', () => {
      const node = createTaskNode();
      if (node) showStatus('Task card queued on canvas (connect it or run anytime).');
    });
    document.getElementById('btn-task-run')?.addEventListener('click', () => {
      const node = createTaskNode();
      if (node) void triggerTaskForNode(node);
    });
    return;
  }

  if (activeDrawer === 'research') {
    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>Add Research Topic</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Topic or Question</label>
            <input id="res-topic" type="text" placeholder="e.g. MCP Apps CSP sandbox limitations"/>
          </div>
          <div class="field">
            <label>Focus / Sources to Look For (optional)</label>
            <textarea id="res-notes" placeholder="Official specs, benchmarks, examples, or opposing views…"></textarea>
          </div>
          <div class="field">
            <label>Attach to Timeline</label>
            <select id="res-timeline">
              <option value="main">Sacred Timeline</option>
              ${story.timelines.filter((t) => t.id !== 'main').map((tl) => `<option value="${escapeHtml(tl.id)}">${escapeHtml(tl.title)}</option>`).join('')}
              <option value="">Floating (unattached)</option>
            </select>
          </div>
          ${story.clusters.length > 0 ? `
            <div class="field">
              <label>Cluster (optional)</label>
              <select id="res-cluster">
                <option value="">None</option>
                ${story.clusters.map((cl) => `<option value="${escapeHtml(cl.id)}">${escapeHtml(cl.title)}</option>`).join('')}
              </select>
            </div>
          ` : ''}
          <div class="row">
            <button class="btn-primary" id="btn-research-run" style="flex:1">${icons.search(14)}<span>Add &amp; Research</span></button>
            <button class="btn-secondary" id="btn-research-only">Add Card</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    const createResearchNode = () => {
      const title = (document.getElementById('res-topic') as HTMLInputElement).value.trim();
      if (!title) {
        showStatus('Enter a research topic first.');
        return null;
      }
      const body = (document.getElementById('res-notes') as HTMLTextAreaElement).value.trim();
      const timelineId = (document.getElementById('res-timeline') as HTMLSelectElement).value;
      const clusterEl = document.getElementById('res-cluster') as HTMLSelectElement | null;
      const clusterId = clusterEl ? clusterEl.value : '';
      return addNodeToCanvas({ kind: 'research', title, body, timelineId, clusterId });
    };
    document.getElementById('btn-research-only')?.addEventListener('click', () => { createResearchNode(); });
    document.getElementById('btn-research-run')?.addEventListener('click', () => {
      const node = createResearchNode();
      if (node) void triggerResearchForNode(node);
    });
    return;
  }

  if (activeDrawer === 'stories') {
    host.innerHTML = `
      <div class="inline-drawer drawer-left">
        <div class="drawer-header">
          <span>Stories</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="readonly-pill">
            <strong>Workspace:</strong> ${escapeHtml(workspaceInfo.label)}
          </div>
          <div class="field">
            <label>Rename Current Story</label>
            <div class="row">
              <input id="rename-story-title" type="text" value="${escapeHtml(story.title)}"/>
              <button class="btn-primary" id="btn-rename-story" title="Save story name">${icons.check(14)}</button>
            </div>
          </div>
          <div class="section-divider"></div>
          <div class="field">
            <label>New Story</label>
            <div class="row">
              <input id="new-story-title" type="text" placeholder="Story title…"/>
              <button class="btn-secondary" id="btn-create-story" title="Create new story">${icons.plus(14)}</button>
            </div>
          </div>
          <div class="field">
            <label>Available Stories (${stories.length})</label>
            ${stories.map((st) => `
              <div class="list-item ${st.folderPath === story.folderPath ? 'active' : ''}" data-story-dir="${escapeHtml(st.folderPath)}">
                <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  <strong>${escapeHtml(st.title)}</strong>
                  <div style="font-size:11px;color:var(--ui-text-muted)">${st.nodeCount} nodes · ${st.scope === 'recent' && st.projectName ? `${escapeHtml(st.projectName)} · recent` : escapeHtml(st.scope)}</div>
                </div>
              </div>
            `).join('') || '<div style="font-size:12px;color:var(--ui-text-muted)">No stories yet.</div>'}
          </div>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    const doRename = async () => {
      const inp = document.getElementById('rename-story-title') as HTMLInputElement;
      const next = inp.value.trim();
      if (!next) return;
      pushUndo();
      story.title = next;
      try {
        const res = await callTool<{ story?: Story }>('app_save_story', {
          story,
          baseRevision: story.revision || 0,
          historyLabel: `Renamed story to "${next}"`,
        });
        if (res?.story) {
          if (res.story.folderPath && res.story.folderPath !== story.folderPath) {
            previewCache.clear();
            checkpointCache.clear();
          }
          story = res.story;
          if (!story.skills) story.skills = [];
        }
        const listed = await callTool<any>('app_list_stories', { workspace: workspaceDir });
        stories = listed.stories || stories;
        renderAll();
        showStatus(`Renamed story to "${next}".`);
      } catch (err: any) {
        showStatus(`Rename failed: ${err.message}`, 4000);
      }
    };
    document.getElementById('btn-rename-story')?.addEventListener('click', () => void doRename());
    document.getElementById('rename-story-title')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void doRename();
      }
    });
    document.getElementById('btn-create-story')?.addEventListener('click', async () => {
      const inp = document.getElementById('new-story-title') as HTMLInputElement;
      const title = inp.value.trim() || 'Untitled Story';
      try {
        const res = await callTool<BootstrapPayload>('app_create_story', { title, baseDir: workspaceDir });
        activeDrawer = 'none';
        applyBootstrap(res);
        showStatus(`Created "${title}".`);
      } catch (err: any) {
        showStatus(`Create failed: ${err.message}`, 4000);
      }
    });
    host.querySelectorAll('[data-story-dir]').forEach((el) => {
      el.addEventListener('click', async () => {
        const dir = (el as HTMLElement).dataset.storyDir!;
        try {
          const res = await callTool<BootstrapPayload>('app_load_story', { storyDir: dir });
          activeDrawer = 'none';
          applyBootstrap(res);
        } catch (err: any) {
          showStatus(`Open failed: ${err.message}`, 4000);
        }
      });
    });
    return;
  }

  if (activeDrawer === 'picker') {
    const title = pickerMode === 'hero'
      ? 'Attach Timeline Hero Image'
      : pickerMode === 'node-image'
        ? 'Attach Image to Card'
        : pickerFilter === 'image'
          ? 'Attach Image'
          : pickerFilter === 'video'
            ? 'Attach Video'
            : 'Attach Local File';
    const visibleEntries = pickerEntries.filter(matchesPickerFilter);

    host.innerHTML = `
      <div class="inline-drawer drawer-left">
        <div class="drawer-header">
          <span>${title}</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          ${pickerMode === 'file' ? `
            <div class="row">
              <button class="skill-chip ${pickerFilter === 'all' ? 'active' : ''}" data-pfilter="all">All</button>
              <button class="skill-chip ${pickerFilter === 'image' ? 'active' : ''}" data-pfilter="image">Images</button>
              <button class="skill-chip ${pickerFilter === 'video' ? 'active' : ''}" data-pfilter="video">Videos</button>
            </div>
          ` : ''}
          <div class="row-between">
            <span style="font-size:11px;color:var(--ui-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(pickerDir)}">${escapeHtml(pickerDir)}</span>
            ${pickerParent ? `<button class="btn-secondary" id="picker-up" style="padding:3px 7px;font-size:11px">${icons.chevronUp(12)} Up</button>` : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;max-height:240px;overflow-y:auto">
            ${visibleEntries.map((ent) => `
              <div class="list-item" data-path="${escapeHtml(ent.path)}" data-isdir="${ent.isDir ? '1' : '0'}">
                <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  ${ent.isDir ? icons.folder(14) : (pickerFilter === 'image' ? icons.image(14) : pickerFilter === 'video' ? icons.video(14) : icons.file(14))}
                  <span>${escapeHtml(ent.name)}</span>
                </span>
              </div>
            `).join('') || '<div style="font-size:12px;color:var(--ui-text-muted)">No matching files in this folder.</div>'}
          </div>
          ${pickerMode === 'file' && (pickerFilter === 'image' || pickerFilter === 'video') ? `
            <div class="section-divider"></div>
            <div class="field">
              <label>Or paste ${pickerFilter} URL</label>
              <div class="row">
                <input id="picker-media-url" type="url" placeholder="https://…"/>
                <button class="btn-secondary" id="picker-add-url">Add</button>
              </div>
            </div>
          ` : ''}
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    host.querySelectorAll('[data-pfilter]').forEach((el) => {
      el.addEventListener('click', () => {
        pickerFilter = ((el as HTMLElement).dataset.pfilter as PickerFilter) || 'all';
        renderDrawer();
      });
    });
    document.getElementById('picker-up')?.addEventListener('click', () => void openDirectoryPicker(pickerMode, pickerParent, pickerFilter));
    document.getElementById('picker-add-url')?.addEventListener('click', () => {
      const url = (document.getElementById('picker-media-url') as HTMLInputElement).value.trim();
      if (!url) return;
      const kind = pickerFilter === 'image' ? 'image' : 'video';
      addNodeToCanvas({ kind, title: kind === 'image' ? 'Image Link' : 'Video Link', url });
      showStatus(`Added ${kind} URL node.`);
    });
    host.querySelectorAll('[data-path]').forEach((el) => {
      el.addEventListener('click', async () => {
        const p = (el as HTMLElement).dataset.path!;
        const isDir = (el as HTMLElement).dataset.isdir === '1';
        if (isDir) {
          void openDirectoryPicker(pickerMode, p, pickerFilter, pickerTargetId);
          return;
        }
        if (pickerMode === 'hero' && pickerTargetId) {
          try {
            const res = await callTool<any>('app_import_file', { storyDir: story.folderPath, srcPath: p });
            const tl = story.timelines.find((t) => t.id === pickerTargetId);
            if (tl) {
              pushUndo();
              tl.heroRelPath = res.relPath;
              tl.heroAbsPath = res.absPath;
              tl.heroMimeType = res.mimeType;
              selectedTimelineId = tl.id;
              activeDrawer = 'inspector';
              persistStory(true, { historyLabel: `Attached hero image to ${tl.title}` });
              renderAll();
              showStatus(`Attached hero image: ${res.title}`);
            }
          } catch (err: any) {
            showStatus(`Attach hero failed: ${err.message}`, 4500);
          }
          return;
        }
        if (pickerMode === 'node-image' && pickerTargetId) {
          try {
            const res = await callTool<any>('app_import_file', { storyDir: story.folderPath, srcPath: p });
            const node = story.nodes.find((n) => n.id === pickerTargetId);
            if (node) {
              pushUndo();
              node.assetRelPath = res.relPath;
              node.assetAbsPath = res.absPath;
              node.mimeType = res.mimeType;
              node.sizeBytes = res.sizeBytes;
              selectedNodeId = node.id;
              activeDrawer = 'inspector';
              persistStory(true, { historyLabel: `Attached image to ${node.title}` });
              renderAll();
              showStatus(`Attached ${res.title}.`);
            }
          } catch (err: any) {
            showStatus(`Attach failed: ${err.message}`, 4500);
          }
          return;
        }
        if (pickerMode === 'file') {
          try {
            const res = await callTool<any>('app_import_file', { storyDir: story.folderPath, srcPath: p });
            addNodeToCanvas({
              kind: res.kind,
              title: res.title,
              assetRelPath: res.relPath,
              assetAbsPath: res.absPath,
              mimeType: res.mimeType,
              sizeBytes: res.sizeBytes,
            });
            showStatus(`Attached ${res.title}.`);
          } catch (err: any) {
            showStatus(`Attach failed: ${err.message}`, 4500);
          }
        }
      });
    });
    return;
  }

  if (activeDrawer === 'url') {
    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>Attach URL Reference</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Title</label>
            <input id="url-title" type="text" placeholder="e.g. Research article, reference video"/>
          </div>
          <div class="field">
            <label>URL</label>
            <input id="url-href" type="url" placeholder="https://…"/>
          </div>
          <div class="field">
            <label>Notes (optional)</label>
            <textarea id="url-body" placeholder="Why this link matters to the story…"></textarea>
          </div>
          <button class="btn-primary" id="btn-add-url">Add to Canvas</button>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    document.getElementById('btn-add-url')?.addEventListener('click', () => {
      const url = (document.getElementById('url-href') as HTMLInputElement).value.trim();
      if (!url) return;
      const title = (document.getElementById('url-title') as HTMLInputElement).value.trim() || url;
      const body = (document.getElementById('url-body') as HTMLTextAreaElement).value.trim();
      addNodeToCanvas({ kind: 'url', title, url, body });
    });
    return;
  }

  if (activeDrawer === 'cluster') {
    host.innerHTML = `
      <div class="inline-drawer drawer-right">
        <div class="drawer-header">
          <span>New Cluster Group</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Cluster Name</label>
            <input id="cl-title" type="text" placeholder="e.g. Characters, Patterns, Act II"/>
          </div>
          <div class="field">
            <label>Accent Color</label>
            <select id="cl-color">
              <option value="#C7D2FE">Periwinkle</option>
              <option value="#86EFAC">Pistachio</option>
              <option value="#FDA4AF">Strawberry</option>
              <option value="#FEF08A">Lemon</option>
              <option value="#FDBA74">Apricot</option>
            </select>
          </div>
          <div class="field">
            <label>Timeline Anchor (optional)</label>
            <select id="cl-timeline">
              <option value="">Floating (unattached)</option>
              ${story.timelines.map((tl) => `<option value="${escapeHtml(tl.id)}">${escapeHtml(tl.title)}</option>`).join('')}
            </select>
          </div>
          <button class="btn-primary" id="btn-create-cluster">Create Cluster</button>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
    document.getElementById('btn-create-cluster')?.addEventListener('click', () => {
      pushUndo();
      const title = (document.getElementById('cl-title') as HTMLInputElement).value.trim() || 'Cluster';
      const color = (document.getElementById('cl-color') as HTMLSelectElement).value;
      const timelineId = (document.getElementById('cl-timeline') as HTMLSelectElement).value;
      const cl: StoryCluster = { id: genId('cluster'), title, color, timelineId, timelineT: timelineId ? 50 : undefined };
      story.clusters.push(cl);
      if (selectedNodeId) {
        const n = story.nodes.find((x) => x.id === selectedNodeId);
        if (n) n.clusterId = cl.id;
      }
      persistStory(true, { historyLabel: `Created cluster: ${title}` });
      activeDrawer = selectedNodeId ? 'inspector' : 'none';
      renderAll();
      showStatus(`Created cluster "${title}".`);
    });
    return;
  }

  // Inspector drawer (Node, Edge, Timeline, or Cluster)
  if (activeDrawer === 'inspector') {
    if (selectedNodeId) {
      const node = story.nodes.find((n) => n.id === selectedNodeId);
      if (!node) { activeDrawer = 'none'; host.innerHTML = ''; return; }
      void loadPreviewForNode(node);
      const previewUri = node.assetRelPath ? previewCache.get(`${story.folderPath}:${node.assetRelPath}`) : undefined;
      const isUnreviewed = Boolean(node.tags?.includes('unreviewed'));
      const isDraftNew = node.id === draftNewNodeId;

      host.innerHTML = `
        <div class="inline-drawer drawer-right">
          <div class="drawer-header">
            <span>${isDraftNew ? 'New Note' : `Inspect ${escapeHtml(node.kind.toUpperCase())}`}</span>
            <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
          </div>
          <div class="drawer-body">
            ${isUnreviewed ? `
              <div class="review-banner">
                <strong>Agent research finding — needs review</strong>
                <div class="row">
                  <button class="btn-primary" id="ins-approve" style="flex:1;padding:5px 8px">${icons.check(13)}<span>Keep</span></button>
                  <button class="btn-danger" id="ins-discard" style="flex:1;padding:5px 8px">${icons.trash(13)}<span>Discard</span></button>
                </div>
              </div>
            ` : ''}
            ${previewUri && (node.kind === 'image' || node.kind === 'illustration') ? `<img class="preview-img" src="${previewUri}" alt="${escapeHtml(node.title)}"/>` : ''}
            ${previewUri && node.kind === 'voice' ? `<audio class="preview-audio" controls src="${previewUri}"></audio>` : ''}
            ${node.kind === 'voice' ? (() => {
              const isRecThis = recorder.recording && recordingNodeId === node.id;
              const isRecOther = recorder.recording && recordingNodeId !== node.id;
              const devices = recorder.devices || [];
              const defaultDev = devices.find((d) => d.isDefault);
              const savedMicId = preferences.microphoneId || '';
              const savedMissing = Boolean(savedMicId && !devices.some((d) => d.id === savedMicId));
              const defaultLabel = defaultDev ? `System Default (${defaultDev.name})` : 'System Default';
              const micOpts = [
                `<option value="" ${savedMicId === '' ? 'selected' : ''}>${escapeHtml(defaultLabel)}</option>`,
                ...devices.map((d) => `<option value="${escapeHtml(d.id)}" ${d.id === savedMicId ? 'selected' : ''}>${escapeHtml(d.name + (d.isDefault ? ' (Default)' : ''))}</option>`),
                ...(savedMissing ? [`<option value="${escapeHtml(savedMicId)}" selected>Saved microphone (disconnected)</option>`] : []),
              ].join('');
              return `
                <div class="voice-recorder-box">
                  <div class="row" style="gap:6px">
                    <select id="ins-voice-mic" class="input" style="flex:1" ${!recorder.available || recorder.recording ? 'disabled' : ''}>${micOpts}</select>
                    <button class="icon-btn" id="ins-voice-refresh-mics" title="Refresh microphone list" ${recorder.recording ? 'disabled' : ''}>${icons.refresh(13)}</button>
                  </div>
                  <button class="${isRecThis ? 'btn-danger' : 'btn-voice-record'}" id="ins-voice-record" ${!recorder.available || isRecOther ? 'disabled' : ''}>
                    ${isRecThis ? icons.stop(14) : icons.mic(14)}
                    <span id="ins-voice-record-label">${isRecThis ? `Stop Recording (${recSeconds}s)` : (node.assetRelPath ? 'Re-record Voice Note' : 'Record Voice Note')}</span>
                  </button>
                </div>
              `;
            })() : ''}
            ${previewUri && node.kind === 'video' ? `<video class="preview-video" controls src="${previewUri}"></video>` : ''}
            <div class="field">
              <label>Title</label>
              <input id="ins-title" type="text" value="${escapeHtml(node.title)}"/>
            </div>
            ${(node.kind === 'url' || node.url) ? `
              <div class="field">
                <label>URL</label>
                <div class="row">
                  <input id="ins-url" type="url" value="${escapeHtml(node.url || '')}"/>
                  ${node.url && /^https?:\/\//i.test(node.url) && hostCanOpenLinks ? `<button class="btn-secondary" id="ins-open-url" title="Open URL in browser">${icons.externalLink(14)}</button>` : ''}
                </div>
              </div>
            ` : ''}
            <div class="field">
              <label>${node.kind === 'research' ? 'Research Focus / Prompt' : node.kind === 'illustration' ? 'Diagram / Illustration Prompt' : node.kind === 'task' ? 'Task Instructions for Agent' : 'Notes / Caption'}</label>
              <textarea id="ins-body" placeholder="${node.kind === 'task' ? 'e.g. Summarise this cluster and replace them with one card, or split this beat into 3 cards…' : 'Story beat, diagram prompt, research focus, or context for Gemini…'}">${escapeHtml(node.body || '')}</textarea>
            </div>
            ${node.kind === 'note' ? `
              <div class="note-flags">
                <label class="flag-toggle">
                  <input id="ins-citation" type="checkbox" ${node.citation ? 'checked' : ''}/>
                  <span><strong>Citation</strong><span class="flag-toggle-hint">Preserve the full quote verbatim when materialising.</span></span>
                </label>
                <label class="flag-toggle">
                  <input id="ins-copyedit-only" type="checkbox" ${node.copyeditOnly ? 'checked' : ''}/>
                  <span><strong>Copyedit only</strong><span class="flag-toggle-hint">Take at face value; fix typos and grammar without changing tone or voice.</span></span>
                </label>
              </div>
            ` : ''}
            ${node.kind === 'research' ? `
              <button class="btn-primary" id="ins-run-research">${icons.search(14)}<span>Run Research Agent</span></button>
            ` : ''}
            ${node.kind === 'task' ? (() => {
              const scope = describeTaskScope(node);
              const isDone = Boolean(node.tags?.includes('task-done'));
              return `
                <div class="task-scope-box">
                  <strong>Target Scope (${isDone ? 'Done' : 'Queued for Materialise'})</strong>
                  <span>${escapeHtml(scope.summaryText)}</span>
                </div>
                <div class="row">
                  <button class="btn-primary" id="ins-run-task" style="flex:1">${icons.task(14)}<span>Run Task Now</span></button>
                  <button class="btn-secondary" id="ins-toggle-task-done">${isDone ? 'Reopen' : 'Mark Done'}</button>
                </div>
              `;
            })() : ''}
            ${node.kind === 'illustration' ? `
              <div class="row">
                <button class="btn-primary" id="ins-run-illustrate" style="flex:1">${icons.illustrate(14)}<span>${node.assetRelPath ? 'Regenerate' : 'Generate'} (Nano Banana 3)</span></button>
                <button class="btn-secondary" id="ins-attach-ill-img" title="Attach an existing image file">${icons.image(14)}</button>
              </div>
            ` : ''}
            <div class="field">
              <label>Timeline Anchor</label>
              <select id="ins-timeline">
                <option value="">Floating (unattached)</option>
                ${story.timelines.map((tl) => `<option value="${escapeHtml(tl.id)}" ${node.timelineId === tl.id ? 'selected' : ''}>${escapeHtml(tl.title)}</option>`).join('')}
              </select>
            </div>
            ${node.timelineId ? `
              <div class="field">
                <label>Timeline Position (${Math.round(node.timelineT)}%)</label>
                <input id="ins-t" type="range" min="0" max="100" value="${Math.round(node.timelineT)}"/>
              </div>
            ` : ''}
            <div class="field">
              <label>Cluster</label>
              <select id="ins-cluster">
                <option value="">None</option>
                ${story.clusters.map((cl) => `<option value="${escapeHtml(cl.id)}" ${node.clusterId === cl.id ? 'selected' : ''}>${escapeHtml(cl.title)}</option>`).join('')}
              </select>
            </div>
            ${node.assetRelPath ? `<div style="font-size:11px;color:var(--ui-text-muted);word-break:break-all">Asset: ${escapeHtml(node.assetRelPath)}</div>` : ''}
            ${isDraftNew ? `
              <div class="row">
                <button class="btn-primary" id="ins-save-draft" style="flex:1">${icons.check(14)}<span>Save Note</span></button>
                <button class="btn-secondary" id="ins-cancel-draft">Cancel</button>
              </div>
            ` : `
              <div class="row-between">
                <button class="btn-secondary" id="ins-connect">${icons.connect(14)}<span>Connect From Here</span></button>
                <button class="btn-danger" id="ins-delete">${icons.trash(14)}<span>Delete</span></button>
              </div>
            `}
          </div>
        </div>
      `;
      document.getElementById('drawer-close')?.addEventListener('click', () => {
        if (isDraftNew) {
          resolveDraftNewNode(true);
          activeDrawer = 'none';
          renderDrawer();
          return;
        }
        activeDrawer = 'none';
        renderDrawer();
      });
      document.getElementById('ins-cancel-draft')?.addEventListener('click', () => {
        cancelDraftNewNode(true);
      });
      document.getElementById('ins-save-draft')?.addEventListener('click', () => {
        commitDraftNewNode();
        activeDrawer = 'none';
        renderAll();
      });
      document.getElementById('ins-approve')?.addEventListener('click', () => {
        pushUndo();
        node.tags = (node.tags || []).filter((t) => t !== 'unreviewed');
        persistStory(true, { historyLabel: `Approved finding: ${node.title}` });
        renderAll();
        showStatus('Marked finding as reviewed.');
      });
      const deleteNode = () => {
        pushUndo();
        deletedNodeIds.add(node.id);
        story.edges.forEach((e) => { if (e.sourceId === node.id || e.targetId === node.id) deletedEdgeIds.add(e.id); });
        story.nodes = story.nodes.filter((n) => n.id !== node.id);
        story.edges = story.edges.filter((e) => e.sourceId !== node.id && e.targetId !== node.id);
        selectedNodeId = null;
        activeDrawer = 'none';
        persistStory(true, { historyLabel: `Deleted node: ${node.title}` });
        renderAll();
      };
      document.getElementById('ins-discard')?.addEventListener('click', deleteNode);
      document.getElementById('ins-delete')?.addEventListener('click', deleteNode);
      document.getElementById('ins-run-research')?.addEventListener('click', () => void triggerResearchForNode(node));
      document.getElementById('ins-run-task')?.addEventListener('click', () => void triggerTaskForNode(node));
      document.getElementById('ins-toggle-task-done')?.addEventListener('click', () => {
        pushUndo();
        const isDone = Boolean(node.tags?.includes('task-done'));
        node.tags = isDone
          ? (node.tags || []).filter((t) => t !== 'task-done')
          : [...(node.tags || []), 'task-done'];
        persistStory(true, { historyLabel: isDone ? `Reopened task: ${node.title}` : `Completed task: ${node.title}` });
        renderAll();
      });
      document.getElementById('ins-run-illustrate')?.addEventListener('click', () => void triggerIllustrateForNode(node));
      document.getElementById('ins-attach-ill-img')?.addEventListener('click', () => void openDirectoryPicker('node-image', workspaceDir, 'image', node.id));
      document.getElementById('ins-voice-record')?.addEventListener('click', () => void toggleRecordingForNode(node.id));
      document.getElementById('ins-voice-mic')?.addEventListener('change', (e) => {
        preferences.microphoneId = (e.target as HTMLSelectElement).value;
        void callTool('app_save_preferences', { preferences });
        const chosen = (recorder.devices || []).find((d) => d.id === preferences.microphoneId);
        showStatus(`Microphone set to ${chosen ? chosen.name : 'System Default'}.`, 2000);
      });
      document.getElementById('ins-voice-refresh-mics')?.addEventListener('click', async () => {
        try {
          const st = await callTool<{ recorder: RecorderStatus }>('app_record_status', {});
          recorder = st.recorder;
          renderDrawer();
          showStatus(`Found ${(recorder.devices || []).length} microphone(s).`, 1800);
        } catch (err: any) {
          showStatus(`Could not refresh microphones: ${err.message}`, 3000);
        }
      });
      document.getElementById('ins-title')?.addEventListener('input', (e) => {
        node.title = (e.target as HTMLInputElement).value;
        if (isDraftNew) {
          draftNewNodeDirty = true;
          renderCanvasOnly();
          return;
        }
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('ins-title')?.addEventListener('keydown', (e) => {
        if (isDraftNew && e.key === 'Enter') {
          e.preventDefault();
          resolveDraftNewNode(false);
          activeDrawer = 'none';
          renderAll();
        }
      });
      document.getElementById('ins-url')?.addEventListener('input', (e) => {
        node.url = (e.target as HTMLInputElement).value;
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('ins-open-url')?.addEventListener('click', () => {
        if (node.url && /^https?:\/\//i.test(node.url) && hostCanOpenLinks) {
          void app.openLink({ url: node.url });
        }
      });
      document.getElementById('ins-body')?.addEventListener('input', (e) => {
        node.body = (e.target as HTMLTextAreaElement).value;
        if (isDraftNew) {
          draftNewNodeDirty = true;
          renderCanvasOnly();
          return;
        }
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('ins-citation')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        if (isDraftNew) {
          draftNewNodeDirty = true;
          node.citation = checked;
          renderCanvasOnly();
          return;
        }
        pushUndo();
        node.citation = checked;
        renderCanvasOnly();
        persistStory(true, { historyLabel: `${checked ? 'Marked' : 'Unmarked'} citation on ${node.title}` });
      });
      document.getElementById('ins-copyedit-only')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        if (isDraftNew) {
          draftNewNodeDirty = true;
          node.copyeditOnly = checked;
          renderCanvasOnly();
          return;
        }
        pushUndo();
        node.copyeditOnly = checked;
        renderCanvasOnly();
        persistStory(true, { historyLabel: `${checked ? 'Enabled' : 'Disabled'} copyedit-only on ${node.title}` });
      });
      document.getElementById('ins-timeline')?.addEventListener('change', (e) => {
        if (isDraftNew) {
          draftNewNodeDirty = true;
          node.timelineId = (e.target as HTMLSelectElement).value;
          renderAll();
          return;
        }
        pushUndo();
        node.timelineId = (e.target as HTMLSelectElement).value;
        renderAll();
        persistStory(true);
      });
      document.getElementById('ins-t')?.addEventListener('input', (e) => {
        node.timelineT = Number((e.target as HTMLInputElement).value);
        node.x = SPINE_X0 + (node.timelineT / 100) * spineWidth(story);
        if (isDraftNew) {
          draftNewNodeDirty = true;
          renderCanvasOnly();
          return;
        }
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('ins-cluster')?.addEventListener('change', (e) => {
        if (isDraftNew) {
          draftNewNodeDirty = true;
          node.clusterId = (e.target as HTMLSelectElement).value;
          renderCanvasOnly();
          return;
        }
        pushUndo();
        node.clusterId = (e.target as HTMLSelectElement).value;
        renderCanvasOnly();
        persistStory(true);
      });
      document.getElementById('ins-connect')?.addEventListener('click', () => {
        branchMode = false;
        connectMode = true;
        connectFromId = node.id;
        activeDrawer = 'none';
        renderAll();
      });
      return;
    }

    if (selectedClusterId) {
      const cl = story.clusters.find((c) => c.id === selectedClusterId);
      if (!cl) { activeDrawer = 'none'; host.innerHTML = ''; return; }
      const memberCount = story.nodes.filter((n) => n.clusterId === cl.id).length;
      host.innerHTML = `
        <div class="inline-drawer drawer-right">
          <div class="drawer-header">
            <span>Inspect Cluster</span>
            <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
          </div>
          <div class="drawer-body">
            <div style="font-size:11px;color:var(--ui-text-muted)">Drag the cluster title pill on the canvas to move all ${memberCount} member node(s) together.</div>
            <div class="field">
              <label>Cluster Name</label>
              <input id="cl-edit-title" type="text" value="${escapeHtml(cl.title)}"/>
            </div>
            <div class="field">
              <label>Accent Color</label>
              <select id="cl-edit-color">
                ${[
                  ['#C7D2FE', 'Periwinkle'],
                  ['#86EFAC', 'Pistachio'],
                  ['#FDA4AF', 'Strawberry'],
                  ['#FEF08A', 'Lemon'],
                  ['#FDBA74', 'Apricot'],
                ].map(([hex, label]) => `<option value="${hex}" ${(cl.color || '#C7D2FE') === hex ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Timeline Anchor</label>
              <select id="cl-edit-timeline">
                <option value="">Floating (unattached)</option>
                ${story.timelines.map((tl) => `<option value="${escapeHtml(tl.id)}" ${cl.timelineId === tl.id ? 'selected' : ''}>${escapeHtml(tl.title)}</option>`).join('')}
              </select>
            </div>
            ${cl.timelineId ? `
              <div class="field">
                <label>Timeline Position (${Math.round(cl.timelineT ?? 50)}%)</label>
                <input id="cl-edit-t" type="range" min="0" max="100" value="${Math.round(cl.timelineT ?? 50)}"/>
              </div>
            ` : ''}
            <div class="row-between">
              <button class="btn-secondary" id="cl-connect">${icons.connect(14)}<span>Connect From Cluster</span></button>
              <button class="btn-danger" id="cl-delete">${icons.trash(14)}<span>Ungroup &amp; Delete</span></button>
            </div>
          </div>
        </div>
      `;
      document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
      document.getElementById('cl-edit-title')?.addEventListener('input', (e) => {
        cl.title = (e.target as HTMLInputElement).value;
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('cl-edit-color')?.addEventListener('change', (e) => {
        pushUndo();
        cl.color = (e.target as HTMLSelectElement).value;
        renderCanvasOnly();
        persistStory(true);
      });
      document.getElementById('cl-edit-timeline')?.addEventListener('change', (e) => {
        pushUndo();
        cl.timelineId = (e.target as HTMLSelectElement).value;
        if (cl.timelineId && cl.timelineT == null) {
          const members = story.nodes.filter((n) => n.clusterId === cl.id);
          const sw = spineWidth(story);
          const avgX = members.length > 0 ? members.reduce((acc, n) => acc + n.x, 0) / members.length : SPINE_X0 + sw / 2;
          cl.timelineT = Math.max(0, Math.min(100, ((avgX - SPINE_X0) / sw) * 100));
        }
        persistStory(true, { historyLabel: cl.timelineId ? `Anchored cluster ${cl.title} to timeline` : `Detached cluster ${cl.title}` });
        renderAll();
      });
      document.getElementById('cl-edit-t')?.addEventListener('input', (e) => {
        cl.timelineT = Number((e.target as HTMLInputElement).value);
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('cl-connect')?.addEventListener('click', () => {
        branchMode = false;
        connectMode = true;
        connectStyle = 'solid';
        connectFromId = cl.id;
        activeDrawer = 'none';
        renderAll();
      });
      document.getElementById('cl-delete')?.addEventListener('click', () => {
        pushUndo();
        deletedClusterIds.add(cl.id);
        story.edges.forEach((e) => { if (e.sourceId === cl.id || e.targetId === cl.id) deletedEdgeIds.add(e.id); });
        story.clusters = story.clusters.filter((c) => c.id !== cl.id);
        story.nodes.forEach((n) => { if (n.clusterId === cl.id) n.clusterId = ''; });
        story.edges = story.edges.filter((e) => e.sourceId !== cl.id && e.targetId !== cl.id);
        selectedClusterId = null;
        activeDrawer = 'none';
        persistStory(true, { historyLabel: `Deleted cluster: ${cl.title}` });
        renderAll();
      });
      return;
    }

    if (selectedEdgeId) {
      const edge = story.edges.find((e) => e.id === selectedEdgeId);
      if (!edge) { activeDrawer = 'none'; host.innerHTML = ''; return; }
      host.innerHTML = `
        <div class="inline-drawer drawer-right">
          <div class="drawer-header">
            <span>Inspect Edge</span>
            <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
          </div>
          <div class="drawer-body">
            <div class="field">
              <label>Relationship Label</label>
              <input id="edge-label" type="text" placeholder="e.g. inspires, foreshadows, contradicts" value="${escapeHtml(edge.label || '')}"/>
            </div>
            <div class="field">
              <label>Line Style</label>
              <div class="row">
                <button class="btn-secondary ${(edge.style || 'solid') === 'solid' ? 'active' : ''}" id="edge-style-solid" style="flex:1">Solid Link</button>
                <button class="btn-secondary ${edge.style === 'arc' ? 'active' : ''}" id="edge-style-arc" style="flex:1">${icons.arc(14)} Arc (Callback)</button>
              </div>
            </div>
            <div class="field">
              <label>Direction</label>
              <div class="row">
                <button class="btn-secondary ${edge.direction === 'directed' ? 'active' : ''}" id="edge-dir-one" style="flex:1">${icons.arrowRight(14)} Directed</button>
                <button class="btn-secondary ${edge.direction === 'bidirectional' ? 'active' : ''}" id="edge-dir-both" style="flex:1">${icons.arrowBoth(14)} Both</button>
              </div>
            </div>
            <button class="btn-danger" id="edge-delete">${icons.trash(14)}<span>Delete Edge</span></button>
          </div>
        </div>
      `;
      document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
      document.getElementById('edge-label')?.addEventListener('input', (e) => {
        edge.label = (e.target as HTMLInputElement).value;
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('edge-style-solid')?.addEventListener('click', () => {
        pushUndo();
        edge.style = 'solid';
        persistStory(true, { historyLabel: 'Changed edge to solid link' });
        renderAll();
      });
      document.getElementById('edge-style-arc')?.addEventListener('click', () => {
        pushUndo();
        edge.style = 'arc';
        persistStory(true, { historyLabel: 'Changed edge to narrative arc' });
        renderAll();
      });
      document.getElementById('edge-dir-one')?.addEventListener('click', () => {
        pushUndo();
        edge.direction = 'directed';
        persistStory(true, { historyLabel: 'Changed edge to directed' });
        renderAll();
      });
      document.getElementById('edge-dir-both')?.addEventListener('click', () => {
        pushUndo();
        edge.direction = 'bidirectional';
        persistStory(true, { historyLabel: 'Changed edge to bidirectional' });
        renderAll();
      });
      document.getElementById('edge-delete')?.addEventListener('click', () => {
        pushUndo();
        deletedEdgeIds.add(edge.id);
        story.edges = story.edges.filter((e) => e.id !== edge.id);
        selectedEdgeId = null;
        activeDrawer = 'none';
        persistStory(true, { historyLabel: 'Deleted connection' });
        renderAll();
      });
      return;
    }

    if (selectedTimelineId) {
      const tl = story.timelines.find((t) => t.id === selectedTimelineId);
      if (!tl) { activeDrawer = 'none'; host.innerHTML = ''; return; }
      const isMain = tl.id === 'main';
      const defaults = defaultCoverMeta(materialiseFormat, isMain);
      const coverRole = tl.heroRole?.trim() || defaults.role;
      const coverAspect = tl.heroAspect?.trim() || defaults.aspect;
      const coverAspects = ['16:9', '2:3', '3:4', '1:1', '4:3'];
      if (tl.heroRelPath) void loadPreviewForRelPath(tl.heroRelPath, tl.heroMimeType);
      const heroPreview = tl.heroRelPath ? previewCache.get(`${story.folderPath}:${tl.heroRelPath}`) : undefined;

      host.innerHTML = `
        <div class="inline-drawer drawer-right">
          <div class="drawer-header">
            <span>${isMain ? 'Sacred Timeline' : 'Timeline Branch'}</span>
            <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
          </div>
          <div class="drawer-body">
            <div class="field">
              <label>Title</label>
              <input id="tl-title" type="text" value="${escapeHtml(tl.title)}"/>
            </div>
            <div class="field">
              <label>Narrative Arc (Broad Strokes)</label>
              <textarea id="tl-narrative" rows="4" placeholder="${isMain ? 'Outline the overarching narrative, thesis, or broad strokes that tie every beat together…' : 'Describe how this branch or subplot weaves into the main story…'}">${escapeHtml(tl.narrative || '')}</textarea>
            </div>
            ${isMain ? `
              <div class="field">
                <label>Timeline Length (${Math.round(spineWidth(story))} px)</label>
                <div class="row">
                  <button class="btn-secondary" id="tl-shorten" title="Shorten timeline by 360px">- Shorten</button>
                  <input id="tl-length" type="range" min="600" max="4800" step="60" value="${Math.round(spineWidth(story))}" style="flex:1"/>
                  <button class="btn-secondary" id="tl-extend" title="Extend timeline by 360px">+ Extend</button>
                </div>
              </div>
            ` : ''}
            <div class="section-divider"></div>
            <div class="field">
              <label>Cover / Key Visual: ${escapeHtml(coverRole)} (${escapeHtml(coverAspect)})</label>
              ${heroPreview ? `<img class="preview-img" src="${heroPreview}" alt="${escapeHtml(tl.title)} ${escapeHtml(coverRole)}"/>` : ''}
              <div class="skill-chip-list">
                ${coverAspects.map((ar) => `<button class="skill-chip ${coverAspect === ar ? 'active' : ''}" data-cover-aspect="${ar}">${ar}</button>`).join('')}
              </div>
              <textarea id="tl-hero-prompt" rows="2" placeholder="Optional Nano Banana 3 visual prompt for the ${escapeHtml(coverRole.toLowerCase())}…">${escapeHtml(tl.heroPrompt || '')}</textarea>
              <div class="row">
                <button class="btn-primary" id="tl-hero-generate" style="flex:1">${icons.illustrate(14)}<span>${tl.heroRelPath ? 'Regenerate Image' : 'Generate Image'}</span></button>
                <button class="btn-secondary" id="tl-hero-attach" title="Attach an existing local image">${icons.image(14)}<span>Attach</span></button>
                ${tl.heroRelPath ? `<button class="btn-danger" id="tl-hero-clear" title="Remove cover image" style="padding:6px 8px">${icons.trash(13)}</button>` : ''}
              </div>
              ${tl.heroRelPath ? `<div style="font-size:11px;color:var(--ui-text-muted);word-break:break-all">Asset: ${escapeHtml(tl.heroRelPath)}</div>` : ''}
            </div>
            ${!isMain ? `
              <div class="section-divider"></div>
              <div class="field">
                <label>Fork Point (${Math.round(tl.forkT)}%)</label>
                <input id="tl-fork" type="range" min="5" max="88" value="${Math.round(tl.forkT)}"/>
              </div>
              <div class="field">
                <label>Merge Back Point (optional, 0 = stays open)</label>
                <input id="tl-merge" type="range" min="0" max="98" value="${tl.mergeT != null ? Math.round(tl.mergeT) : 0}"/>
              </div>
              <div class="field">
                <label>Branch Vertical Position (${Math.round(tl.offsetY)}px)</label>
                <input id="tl-offset" type="range" min="-360" max="360" step="15" value="${Math.round(tl.offsetY)}"/>
              </div>
              <button class="btn-danger" id="tl-delete">${icons.trash(14)}<span>Delete Branch</span></button>
            ` : ''}
          </div>
        </div>
      `;
      document.getElementById('drawer-close')?.addEventListener('click', () => { activeDrawer = 'none'; renderDrawer(); });
      document.getElementById('tl-title')?.addEventListener('input', (e) => {
        tl.title = (e.target as HTMLInputElement).value;
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('tl-narrative')?.addEventListener('input', (e) => {
        tl.narrative = (e.target as HTMLTextAreaElement).value;
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('tl-extend')?.addEventListener('click', () => {
        pushUndo();
        resizeStorySpine(story, spineWidth(story) + 360);
        persistStory(true, { historyLabel: 'Extended Sacred Timeline' });
        renderAll();
      });
      document.getElementById('tl-shorten')?.addEventListener('click', () => {
        pushUndo();
        resizeStorySpine(story, spineWidth(story) - 360);
        persistStory(true, { historyLabel: 'Shortened Sacred Timeline' });
        renderAll();
      });
      document.getElementById('tl-length')?.addEventListener('input', (e) => {
        resizeStorySpine(story, Number((e.target as HTMLInputElement).value));
        renderCanvasOnly();
        persistStory();
      });
      host.querySelectorAll('[data-cover-aspect]').forEach((el) => {
        el.addEventListener('click', () => {
          tl.heroAspect = (el as HTMLElement).dataset.coverAspect || '16:9';
          tl.heroRole = tl.heroRole || defaults.role;
          persistStory(true);
          renderDrawer();
        });
      });
      document.getElementById('tl-hero-prompt')?.addEventListener('input', (e) => {
        tl.heroPrompt = (e.target as HTMLTextAreaElement).value;
        persistStory();
      });
      document.getElementById('tl-hero-generate')?.addEventListener('click', () => void triggerHeroForTimeline(tl));
      document.getElementById('tl-hero-attach')?.addEventListener('click', () => void openDirectoryPicker('hero', workspaceDir, 'image', tl.id));
      document.getElementById('tl-hero-clear')?.addEventListener('click', () => {
        pushUndo();
        tl.heroRelPath = '';
        tl.heroAbsPath = '';
        tl.heroMimeType = '';
        persistStory(true, { historyLabel: `Cleared hero image on ${tl.title}` });
        renderAll();
      });
      document.getElementById('tl-fork')?.addEventListener('input', (e) => {
        tl.forkT = Number((e.target as HTMLInputElement).value);
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('tl-merge')?.addEventListener('input', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        tl.mergeT = v > tl.forkT + 8 ? v : null;
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('tl-offset')?.addEventListener('input', (e) => {
        tl.offsetY = Number((e.target as HTMLInputElement).value);
        renderCanvasOnly();
        persistStory();
      });
      document.getElementById('tl-delete')?.addEventListener('click', () => {
        pushUndo();
        deletedTimelineIds.add(tl.id);
        story.timelines = story.timelines.filter((t) => t.id !== tl.id);
        story.nodes.forEach((n) => { if (n.timelineId === tl.id) n.timelineId = ''; });
        selectedTimelineId = null;
        activeDrawer = 'none';
        persistStory(true, { historyLabel: `Deleted branch: ${tl.title}` });
        renderAll();
      });
    }
  }
}

async function openSettingsDialog(): Promise<void> {
  try {
    const st = await callTool<{ recorder: RecorderStatus }>('app_record_status', {});
    recorder = st.recorder;
  } catch {
    // Keep last known status
  }

  let dlg = document.getElementById('settings-dialog') as HTMLDialogElement | null;
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'settings-dialog';
    dlg.className = 'settings-dialog';
    dlg.setAttribute('closedby', 'any');
    dlg.setAttribute('aria-labelledby', 'settings-title');
    document.body.appendChild(dlg);

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      dlg.addEventListener('click', (event) => {
        if (event.target !== dlg) return;
        const rect = dlg!.getBoundingClientRect();
        const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
        if (!inside) dlg!.close();
      });
    }
  }

  const renderSettingsContent = (): void => {
    const devices = recorder.devices || [];
    const defaultDev = devices.find((d) => d.isDefault);
    const savedMicId = preferences.microphoneId || '';
    const savedMissing = Boolean(savedMicId && !devices.some((d) => d.id === savedMicId));
    const defaultLabel = defaultDev ? `System Default (${defaultDev.name})` : 'System Default';
    const micOptions = [
      `<option value="" ${savedMicId === '' ? 'selected' : ''}>${escapeHtml(defaultLabel)}</option>`,
      ...devices.map((d) => {
        const suffix = d.isDefault ? ' (Default)' : '';
        return `<option value="${escapeHtml(d.id)}" ${d.id === savedMicId ? 'selected' : ''}>${escapeHtml(d.name + suffix)}</option>`;
      }),
      ...(savedMissing ? [`<option value="${escapeHtml(savedMicId)}" selected>Saved microphone (disconnected)</option>`] : []),
    ].join('');

    dlg!.innerHTML = `
      <div class="drawer-header">
        <span id="settings-title" class="row">${brandLogoSVG('gw-sticker-halo-settings', 20)}<span>Ghostwriter Settings</span></span>
        <button class="icon-btn" id="settings-close">${icons.close(15)}</button>
      </div>
      <div class="settings-section">
        <h3>Voice Recording</h3>
        <div class="field-group">
          <label for="pref-mic">Input Microphone</label>
          <div class="row" style="gap:6px">
            <select id="pref-mic" class="input" style="flex:1" ${!recorder.available || recorder.recording ? 'disabled' : ''}>
              ${micOptions}
            </select>
            <button class="icon-btn" id="btn-refresh-mics" title="Refresh microphone list" ${recorder.recording ? 'disabled' : ''}>${icons.refresh(14)}</button>
          </div>
          <div style="font-size:11px;color:var(--ui-text-muted);margin-top:4px">${escapeHtml(recorder.detail)}</div>
        </div>
      </div>
      <div class="settings-section">
        <h3>Canvas Preferences</h3>
        <label class="row"><input type="checkbox" id="pref-snap" ${preferences.snapToTimeline ? 'checked' : ''}/> Snap dragged nodes to nearby timeline</label>
        <label class="row"><input type="checkbox" id="pref-grid" ${preferences.showGrid ? 'checked' : ''}/> Show canvas dot grid</label>
      </div>
      <div class="settings-section">
        <h3>Workspace (Read-only)</h3>
        <div class="readonly-pill"><strong>Active Workspace:</strong> ${escapeHtml(workspaceInfo.label)}${workspaceDir ? `<div style="font-size:10.5px;margin-top:2px">${escapeHtml(workspaceDir)}</div>` : ''}</div>
      </div>
    `;

    dlg!.querySelector('#settings-close')?.addEventListener('click', () => dlg!.close());
    dlg!.querySelector('#pref-mic')?.addEventListener('change', (e) => {
      preferences.microphoneId = (e.target as HTMLSelectElement).value;
      void callTool('app_save_preferences', { preferences });
      const chosen = (recorder.devices || []).find((d) => d.id === preferences.microphoneId);
      showStatus(`Microphone set to ${chosen ? chosen.name : 'System Default'}.`, 2000);
    });
    dlg!.querySelector('#btn-refresh-mics')?.addEventListener('click', async () => {
      try {
        const st = await callTool<{ recorder: RecorderStatus }>('app_record_status', {});
        recorder = st.recorder;
        renderSettingsContent();
        showStatus(`Found ${(recorder.devices || []).length} microphone(s).`, 1800);
      } catch (err: any) {
        showStatus(`Could not refresh microphones: ${err.message}`, 3000);
      }
    });
    dlg!.querySelector('#pref-snap')?.addEventListener('change', (e) => {
      preferences.snapToTimeline = (e.target as HTMLInputElement).checked;
      void callTool('app_save_preferences', { preferences });
    });
    dlg!.querySelector('#pref-grid')?.addEventListener('change', (e) => {
      preferences.showGrid = (e.target as HTMLInputElement).checked;
      renderCanvasOnly();
      void callTool('app_save_preferences', { preferences });
    });
  };

  renderSettingsContent();
  dlg.showModal();
}

function wireTooltips(): void {
  let tipEl = document.getElementById('tooltip-host');
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'tooltip-host';
    tipEl.className = 'tooltip-host';
    document.body.appendChild(tipEl);
  }
  root.querySelectorAll('[data-tip]').forEach((el) => {
    el.addEventListener('mouseenter', () => {
      const target = el as HTMLElement;
      const tip = target.dataset.tip || '';
      const kbd = target.dataset.kbd || '';
      tipEl!.innerHTML = `<span>${escapeHtml(tip)}</span>${kbd ? `<kbd>${escapeHtml(kbd)}</kbd>` : ''}`;
      tipEl!.style.display = 'inline-flex';
      const rect = target.getBoundingClientRect();
      tipEl!.style.left = `${Math.max(6, Math.min(window.innerWidth - 220, rect.left))}px`;
      tipEl!.style.top = `${rect.bottom + 6}px`;
    });
    el.addEventListener('mouseleave', () => {
      tipEl!.style.display = 'none';
    });
  });
}

function renderModePill(): string {
  if (historyPreviewStory && historyPreviewId) {
    const cp = checkpoints.find((c) => c.id === historyPreviewId);
    const label = cp ? cp.label : 'Historical snapshot';
    return `
      <div class="mode-pill preview-pill">
        <span>Previewing: ${escapeHtml(label)}</span>
        <button id="pill-restore-cp">Restore</button>
        <button id="pill-exit-cp">Exit</button>
      </div>
    `;
  }
  if (connectMode && !connectFromId) {
    const label = connectStyle === 'arc'
      ? 'Arc (1/2): Click source card or cluster'
      : 'Connect (1/2): Click source card or cluster';
    return `
      <div class="mode-pill">
        <span>${label}</span>
        <button id="pill-cancel-mode">Cancel</button>
      </div>
    `;
  }
  if (connectMode && connectFromId) {
    const srcNode = story.nodes.find((n) => n.id === connectFromId);
    const srcCluster = !srcNode ? story.clusters.find((c) => c.id === connectFromId) : undefined;
    const srcLabel = srcNode ? srcNode.title : (srcCluster ? `Cluster: ${srcCluster.title}` : 'item');
    const label = connectStyle === 'arc'
      ? `Arc (2/2): Weave "${escapeHtml(srcLabel)}" → click target card or cluster (Shift = ↔)`
      : `Connect (2/2): From "${escapeHtml(srcLabel)}" → click target card or cluster (Shift = ↔)`;
    return `
      <div class="mode-pill">
        <span>${label}</span>
        <button id="pill-connect-back">Back</button>
        <button id="pill-cancel-mode">Cancel</button>
      </div>
    `;
  }
  if (branchMode) {
    return `
      <div class="mode-pill">
        <span>Branch mode: Click along any timeline to fork there</span>
        <button id="pill-cancel-mode">Cancel</button>
      </div>
    `;
  }
  return '';
}

function renderAll(): void {
  const activeSkillsCount = storySkills().length;

  root.innerHTML = `
    <!-- Zone 1: Top Header Bar -->
    <header class="zone1">
      <div class="zone1-left">
        ${brandLogoSVG('gw-sticker-halo-top', 22)}
        <button class="story-pill" id="btn-story-pill" data-tip="Rename, switch, or create story in this workspace">${escapeHtml(story.title)}</button>
        ${workspaceInfo.isWorktree ? `<button class="icon-btn" id="btn-worktree-cue" data-tip="${escapeHtml(`${workspaceInfo.mainRepo ? workspaceInfo.mainRepo.split('/').pop() : workspaceInfo.label} · ${workspaceInfo.branch || 'linked'}`)}">${icons.branch(13)}</button>` : ''}
      </div>
      <div class="zone1-right">
        <button class="icon-btn ${activeDrawer === 'history' ? 'active' : ''}" id="btn-history" data-tip="Version history &amp; replay" data-kbd="H">${icons.history(15)}</button>
        <button class="icon-btn" id="btn-export-png" data-tip="Export timeline as PNG">${icons.exportImage(15)}</button>
        <button class="icon-btn" id="btn-refresh" data-tip="Sync canvas from disk">${icons.refresh(15)}</button>
        <button class="icon-btn" id="btn-fit" data-tip="Fit canvas" data-kbd="0">${icons.fit(15)}</button>
        <button class="icon-btn" id="btn-settings" data-tip="Settings" data-kbd="⌘,">${icons.settings(15)}</button>
      </div>
    </header>

    <!-- Zone 2: Contextual Strip -->
    <nav class="zone2" aria-label="Canvas tools">
      <div class="tool-group">
        <button class="icon-btn" id="btn-undo" data-tip="Undo" data-kbd="⌘Z" ${undoStack.length === 0 || historyPreviewStory ? 'disabled' : ''}>${icons.undo(15)}</button>
        <button class="icon-btn" id="btn-redo" data-tip="Redo" data-kbd="⇧⌘Z" ${redoStack.length === 0 || historyPreviewStory ? 'disabled' : ''}>${icons.redo(15)}</button>
        <div class="tool-divider"></div>
        <button class="icon-btn ${recorder.recording ? 'recording' : ''}" id="btn-voice" data-tip="${recorder.recording ? 'Stop voice recording' : 'Add voice note card'}" data-kbd="V">
          ${recorder.recording ? icons.stop(15) : icons.mic(15)}
          <span class="btn-label" id="rec-label">${recorder.recording ? `Stop (${recSeconds}s)` : 'Voice'}</span>
        </button>
        <button class="icon-btn" id="btn-note" data-tip="Add written note" data-kbd="N">${icons.note(15)}<span class="btn-label">Note</span></button>
        <button class="icon-btn" id="btn-image" data-tip="Attach image file or URL" data-kbd="I">${icons.image(15)}<span class="btn-label">Image</span></button>
        <button class="icon-btn" id="btn-video" data-tip="Attach video file or URL" data-kbd="M">${icons.video(15)}<span class="btn-label">Video</span></button>
        <button class="icon-btn" id="btn-file" data-tip="Attach any local file (PDF, audio, doc)" data-kbd="F">${icons.file(15)}<span class="btn-label">File</span></button>
        <button class="icon-btn" id="btn-url" data-tip="Attach URL" data-kbd="U">${icons.url(15)}<span class="btn-label">URL</span></button>
        <button class="icon-btn ${activeDrawer === 'research' ? 'active' : ''}" id="btn-research" data-tip="Add research topic (search agent)" data-kbd="R">${icons.search(15)}<span class="btn-label">Research</span></button>
        <button class="icon-btn ${activeDrawer === 'illustrate' ? 'active' : ''}" id="btn-illustrate" data-tip="Generate diagram or illustration (Nano Banana 3)" data-kbd="D">${icons.illustrate(15)}<span class="btn-label">Illustrate</span></button>
        <button class="icon-btn ${activeDrawer === 'task' ? 'active' : ''}" id="btn-task" data-tip="Add agent task card (run now or batch on Materialise)" data-kbd="T">${icons.task(15)}<span class="btn-label">Task</span></button>
        <div class="tool-divider"></div>
        <button class="icon-btn ${branchMode ? 'active' : ''}" id="btn-branch" data-tip="Fork a Sacred Timeline branch (click on timeline)" data-kbd="B">${icons.branch(15)}<span class="btn-label">Branch</span></button>
        <button class="icon-btn ${connectMode && connectStyle === 'solid' ? 'active' : ''}" id="btn-connect" data-tip="Connect two cards (step 1 → step 2)" data-kbd="C">${icons.connect(15)}<span class="btn-label">Connect</span></button>
        <button class="icon-btn ${connectMode && connectStyle === 'arc' ? 'active' : ''}" id="btn-arc" data-tip="Draw dashed narrative arc (recall / weave concepts)" data-kbd="A">${icons.arc(15)}<span class="btn-label">Arc</span></button>
        <button class="icon-btn" id="btn-cluster" data-tip="Create cluster group (drag cluster title to move all)" data-kbd="G">${icons.cluster(15)}<span class="btn-label">Cluster</span></button>
        <button class="icon-btn ${activeDrawer === 'skills' ? 'active' : ''}" id="btn-skills" data-tip="Select skills for Gemini to activate" data-kbd="S">
          ${icons.skills(15)}
          <span class="btn-label">Skills</span>
          ${activeSkillsCount > 0 ? `<span class="skill-badge">${activeSkillsCount}</span>` : ''}
        </button>
      </div>
    </nav>

    <!-- Zone 3: Primary Canvas + Inline Drawers -->
    <main class="zone3">
      <div class="status-banner" id="status-banner" style="display:none"></div>
      ${renderModePill()}
      <div class="canvas-viewport ${preferences.showGrid ? 'show-grid' : ''}" id="canvas-viewport">
        <svg class="canvas-svg" id="canvas-svg"></svg>
      </div>
      ${story.nodes.length === 0 && !needsWorkspace ? `<div class="canvas-hint">Drop images, audio, videos, or files anywhere · Drag cluster titles to move groups</div>` : ''}
      ${needsWorkspace ? `
        <div class="workspace-prompt-overlay" id="workspace-prompt">
          <div class="workspace-prompt-card">
            <div class="row">${brandLogoSVG('gw-sticker-halo-ws', 24)}<h2>Connect Workspace</h2></div>
            <p>Ghostwriter binds to this conversation's active workspace (or linked Git worktree) and stores each <code>*.ghostwriter</code> bundle inside it so you can version stories in Git.</p>
            ${hostCanMessage
              ? `<button class="btn-primary" id="btn-connect-workspace">${icons.folder(14)}<span>Connect Workspace</span></button>`
              : `<div class="readonly-pill">Ask Antigravity in chat to open Ghostwriter for this workspace.</div>`
            }
          </div>
        </div>
      ` : ''}
      <div id="drawer-host"></div>
      <button class="materialise-fab" id="btn-materialise" title="Hand off the timeline, skills, and all assets to Gemini">
        ${icons.materialise(16)}
        <span>Materialise</span>
      </button>
    </main>

    <!-- Zone 4: Bottom Agent Dock -->
    <footer class="zone4" id="zone4"></footer>
  `;

  const vp = document.getElementById('canvas-viewport')!;
  const svg = document.getElementById('canvas-svg') as unknown as SVGSVGElement;

  syncViewportModeClasses();
  renderCanvasSVG(svg, getCanvasState());
  attachCanvasInteractions(vp, svg, getCanvasState, renderCanvasOnly, {
    onSelectNode: (id) => {
      if (draftNewNodeId && id !== draftNewNodeId) {
        resolveDraftNewNode(false);
      }
      selectedNodeId = id;
      selectedEdgeId = null;
      selectedTimelineId = null;
      selectedClusterId = null;
      if (activeDrawer === 'inspector' && (!draftNewNodeId || id !== draftNewNodeId)) activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
    },
    onOpenNode: (id) => {
      if (draftNewNodeId && id !== draftNewNodeId) {
        resolveDraftNewNode(false);
      }
      selectedNodeId = id;
      selectedEdgeId = null;
      selectedTimelineId = null;
      selectedClusterId = null;
      activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
    },
    onSelectEdge: (id) => {
      resolveDraftNewNode(false);
      selectedEdgeId = id;
      selectedNodeId = null;
      selectedTimelineId = null;
      selectedClusterId = null;
      if (activeDrawer === 'inspector') activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
    },
    onOpenEdge: (id) => {
      resolveDraftNewNode(false);
      selectedEdgeId = id;
      selectedNodeId = null;
      selectedTimelineId = null;
      selectedClusterId = null;
      activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
    },
    onSelectTimeline: (id) => {
      resolveDraftNewNode(false);
      selectedTimelineId = id;
      selectedNodeId = null;
      selectedEdgeId = null;
      selectedClusterId = null;
      if (activeDrawer === 'inspector') activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
    },
    onOpenTimeline: (id) => {
      resolveDraftNewNode(false);
      selectedTimelineId = id;
      selectedNodeId = null;
      selectedEdgeId = null;
      selectedClusterId = null;
      activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
    },
    onSelectCluster: (id) => {
      resolveDraftNewNode(false);
      selectedClusterId = id;
      selectedNodeId = null;
      selectedEdgeId = null;
      selectedTimelineId = null;
      if (activeDrawer === 'inspector') activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
    },
    onOpenCluster: (id) => {
      resolveDraftNewNode(false);
      selectedClusterId = id;
      selectedNodeId = null;
      selectedEdgeId = null;
      selectedTimelineId = null;
      activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
    },
    onCanvasDoubleClick: (wx, wy) => {
      startNewNoteDraft({ x: wx, y: wy });
    },
    onToggleVoiceRecord: (nodeId) => {
      void toggleRecordingForNode(nodeId);
    },
    onConnectSourcePicked: (sourceId) => {
      connectFromId = sourceId;
      renderAll();
    },
    onConnectNodes: (sourceId, targetId, bidirectional) => {
      pushUndo();
      const isArc = connectStyle === 'arc';
      const edge: StoryEdge = {
        id: genId('edge'),
        sourceId,
        targetId,
        direction: bidirectional ? 'bidirectional' : 'directed',
        style: isArc ? 'arc' : 'solid',
        label: isArc ? 'recalls' : '',
      };
      story.edges.push(edge);
      exitInteractiveModes();
      selectedEdgeId = edge.id;
      selectedNodeId = null;
      selectedClusterId = null;
      activeDrawer = 'none';
      persistStory(true, { historyLabel: isArc ? 'Added narrative callback arc' : (bidirectional ? 'Added bidirectional connection' : 'Added connection') });
      renderAll();
      showStatus(isArc ? 'Added dashed narrative arc (⌘Z to undo · double-click to edit label).' : 'Connected cards (⌘Z to undo · double-click edge to edit).');
    },
    onBranchForkAt: (parentId, forkT, offsetY) => {
      pushUndo();
      const idx = story.timelines.length;
      const palette = ['#C7D2FE', '#86EFAC', '#FDA4AF', '#FEF08A'];
      const br: Timeline = {
        id: genId('branch'),
        title: `Branch ${idx}`,
        parentId,
        forkT: Math.round(forkT),
        mergeT: null,
        offsetY,
        color: palette[(idx - 1) % palette.length],
      };
      story.timelines.push(br);
      exitInteractiveModes();
      selectedTimelineId = br.id;
      selectedNodeId = null;
      selectedEdgeId = null;
      selectedClusterId = null;
      activeDrawer = 'inspector';
      persistStory(true, { historyLabel: `Forked ${br.title} at ${Math.round(forkT)}%` });
      renderAll();
      showStatus(`Forked "${br.title}" at ${Math.round(forkT)}% (⌘Z to undo).`);
    },
    onBeforeMutate: () => {
      pushUndo();
    },
    onStoryMutated: (saveNow) => {
      if (draftNewNodeId) {
        draftNewNodeDirty = true;
      }
      persistStory(saveNow);
      // Refresh undo button enabled state without tearing down drag
      const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
      if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    },
  });

  vp.addEventListener('dragover', (e) => {
    e.preventDefault();
    vp.classList.add('drop-active');
  });
  vp.addEventListener('dragleave', () => vp.classList.remove('drop-active'));
  vp.addEventListener('drop', (e) => {
    e.preventDefault();
    vp.classList.remove('drop-active');
    if (e.dataTransfer?.files?.length) void importDroppedFiles(e.dataTransfer.files);
  });

  // Mode pill buttons
  document.getElementById('pill-cancel-mode')?.addEventListener('click', () => {
    exitInteractiveModes();
    renderAll();
  });
  document.getElementById('pill-connect-back')?.addEventListener('click', () => {
    connectFromId = null;
    renderAll();
  });
  document.getElementById('pill-restore-cp')?.addEventListener('click', () => {
    if (historyPreviewId) void restoreCheckpoint(historyPreviewId);
  });
  document.getElementById('pill-exit-cp')?.addEventListener('click', () => exitHistoryPreview());

  // Header & Toolbar bindings
  document.getElementById('btn-connect-workspace')?.addEventListener('click', () => void triggerConnectWorkspace());
  document.getElementById('btn-story-pill')?.addEventListener('click', () => {
    if (needsWorkspace) {
      void triggerConnectWorkspace();
      return;
    }
    activeDrawer = activeDrawer === 'stories' ? 'none' : 'stories';
    renderDrawer();
  });
  document.getElementById('btn-worktree-cue')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'stories' ? 'none' : 'stories';
    renderDrawer();
  });
  document.getElementById('btn-history')?.addEventListener('click', () => {
    if (activeDrawer === 'history') {
      exitHistoryPreview();
      activeDrawer = 'none';
      renderAll();
    } else {
      exitInteractiveModes();
      activeDrawer = 'history';
      renderAll();
      void loadHistoryList(true);
    }
  });
  document.getElementById('btn-export-png')?.addEventListener('click', () => void exportTimelineAsPNG());
  document.getElementById('btn-refresh')?.addEventListener('click', () => void syncFromDisk(true));
  document.getElementById('btn-fit')?.addEventListener('click', fitCanvas);
  document.getElementById('btn-settings')?.addEventListener('click', () => void openSettingsDialog());
  document.getElementById('btn-undo')?.addEventListener('click', performUndo);
  document.getElementById('btn-redo')?.addEventListener('click', performRedo);
  document.getElementById('btn-voice')?.addEventListener('click', () => createVoiceNoteCard());
  document.getElementById('btn-note')?.addEventListener('click', () => {
    startNewNoteDraft();
  });
  document.getElementById('btn-image')?.addEventListener('click', () => void openDirectoryPicker('file', workspaceDir, 'image'));
  document.getElementById('btn-video')?.addEventListener('click', () => void openDirectoryPicker('file', workspaceDir, 'video'));
  document.getElementById('btn-file')?.addEventListener('click', () => void openDirectoryPicker('file', workspaceDir, 'all'));
  document.getElementById('btn-url')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'url' ? 'none' : 'url';
    renderDrawer();
  });
  document.getElementById('btn-research')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'research' ? 'none' : 'research';
    renderAll();
  });
  document.getElementById('btn-illustrate')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'illustrate' ? 'none' : 'illustrate';
    renderAll();
  });
  document.getElementById('btn-task')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'task' ? 'none' : 'task';
    renderAll();
  });
  document.getElementById('btn-branch')?.addEventListener('click', () => {
    if (historyPreviewStory) exitHistoryPreview();
    const next = !branchMode;
    exitInteractiveModes();
    branchMode = next;
    activeDrawer = 'none';
    renderAll();
  });
  document.getElementById('btn-connect')?.addEventListener('click', () => {
    if (historyPreviewStory) exitHistoryPreview();
    const next = !(connectMode && connectStyle === 'solid');
    exitInteractiveModes();
    connectMode = next;
    connectStyle = 'solid';
    activeDrawer = 'none';
    renderAll();
  });
  document.getElementById('btn-arc')?.addEventListener('click', () => {
    if (historyPreviewStory) exitHistoryPreview();
    const next = !(connectMode && connectStyle === 'arc');
    exitInteractiveModes();
    connectMode = next;
    connectStyle = 'arc';
    activeDrawer = 'none';
    renderAll();
  });
  document.getElementById('btn-cluster')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'cluster' ? 'none' : 'cluster';
    renderDrawer();
  });
  document.getElementById('btn-skills')?.addEventListener('click', async () => {
    activeDrawer = activeDrawer === 'skills' ? 'none' : 'skills';
    if (activeDrawer === 'skills' && availableSkills.length === 0) {
      try {
        const res = await callTool<{ skills: SkillInfo[] }>('app_list_skills', { workspace: workspaceDir });
        availableSkills = res.skills || [];
      } catch {
        // Keep empty list
      }
    }
    renderAll();
  });
  document.getElementById('btn-materialise')?.addEventListener('click', () => {
    activeDrawer = activeDrawer === 'materialise' ? 'none' : 'materialise';
    renderDrawer();
  });

  renderDrawer();
  renderZone4();
  updateStatusBanner();
  wireTooltips();
}

window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault();
    void openSettingsDialog();
    return;
  }
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (e.key === 'Escape' && draftNewNodeId) {
    e.preventDefault();
    resolveDraftNewNode(false);
    activeDrawer = 'none';
    renderAll();
    return;
  }
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) {
      performRedo();
    } else {
      performUndo();
    }
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    performRedo();
    return;
  }

  if (e.key === '0') fitCanvas();
  if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey) {
    exitInteractiveModes();
    activeDrawer = activeDrawer === 'task' ? 'none' : 'task';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'c' && !e.metaKey && !e.ctrlKey) {
    const next = !(connectMode && connectStyle === 'solid');
    exitInteractiveModes();
    connectMode = next;
    connectStyle = 'solid';
    activeDrawer = 'none';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'a' && !e.metaKey && !e.ctrlKey) {
    const next = !(connectMode && connectStyle === 'arc');
    exitInteractiveModes();
    connectMode = next;
    connectStyle = 'arc';
    activeDrawer = 'none';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey) {
    const next = !branchMode;
    exitInteractiveModes();
    branchMode = next;
    activeDrawer = 'none';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'd' && !e.metaKey && !e.ctrlKey) {
    exitInteractiveModes();
    activeDrawer = activeDrawer === 'illustrate' ? 'none' : 'illustrate';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'h' && !e.metaKey && !e.ctrlKey) {
    activeDrawer = activeDrawer === 'history' ? 'none' : 'history';
    if (activeDrawer === 'history') {
      exitInteractiveModes();
      void loadHistoryList(true);
    } else {
      exitHistoryPreview();
    }
    renderAll();
    return;
  }
  if (e.key === 'Enter' && !historyPreviewStory && (selectedNodeId || selectedEdgeId || selectedTimelineId || selectedClusterId)) {
    activeDrawer = 'inspector';
    renderDrawer();
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !historyPreviewStory && (selectedNodeId || selectedEdgeId)) {
    pushUndo();
    if (selectedNodeId) {
      deletedNodeIds.add(selectedNodeId);
      story.edges.forEach((edge) => { if (edge.sourceId === selectedNodeId || edge.targetId === selectedNodeId) deletedEdgeIds.add(edge.id); });
      story.nodes = story.nodes.filter((n) => n.id !== selectedNodeId);
      story.edges = story.edges.filter((edge) => edge.sourceId !== selectedNodeId && edge.targetId !== selectedNodeId);
      selectedNodeId = null;
    } else if (selectedEdgeId) {
      deletedEdgeIds.add(selectedEdgeId);
      story.edges = story.edges.filter((edge) => edge.id !== selectedEdgeId);
      selectedEdgeId = null;
    }
    activeDrawer = 'none';
    persistStory(true, { historyLabel: 'Deleted item' });
    renderAll();
  }
  if (e.key === 'Escape') {
    resolveDraftNewNode(false);
    exitInteractiveModes();
    if (historyPreviewStory) exitHistoryPreview();
    activeDrawer = 'none';
    renderAll();
  }
});

app.ontoolinput = () => {
  showStatus('Loading Ghostwriter canvas…', 1500);
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyBootstrap(result.structuredContent as Partial<BootstrapPayload>);
  }
};

app.onhostcontextchanged = (ctx) => {
  refreshHostCapabilities();
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  renderZone4();
};

async function init(): Promise<void> {
  renderAll();
  try {
    await app.connect();
    connected = true;
    refreshHostCapabilities();

    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
    renderZone4();

    window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void syncFromDisk(false);
      }
    }, 2000);
  } catch (err) {
    console.error('Ghostwriter MCP connect failed:', err);
  }
}

void init();
