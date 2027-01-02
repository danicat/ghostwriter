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
  createResponsiveToolbar,
  initKitTooltips,
  type HostContextLike,
} from '@danicat/mcp-app-kit-ui';
import {
  BootstrapPayload,
  DirEntry,
  Preferences,
  RecorderStatus,
  SettingsSnapshot,
  Story,
  StoryEdge,
  StoryNode,
  StorySummary,
  Timeline,
} from './types';
import {
  attachCanvasInteractions,
  CanvasState,
  computeCanvasBounds,
  findNearestTimelineForPoint,
  NODE_H,
  NODE_W,
  renderCanvasSVG,
  resizeStorySpine,
  SPINE_X0,
  SPINE_Y,
  spineWidth,
} from './canvas';
import {
  alignNodes,
  AlignMode,
  distributeNodes,
  DistributeMode,
} from './canvas_math';
import { brandLogoSVG, icons } from './icons';
import {
  app,
  applyEffectiveTheme,
  avoidNodeCollisionLocal,
  callTool,
  cloneStory,
  DrawerKind,
  ensureSkillBindings,
  ensureToastRegion,
  escapeHtml,
  genId,
  hideTooltip,
  normalizeUrl,
  PickerFilter,
  PickerMode,
  pushUndo,
  root,
  showStatus,
  state,
  storySkills,
  uiHooks,
  updateStatusBanner,
} from './state';
import { refreshHostCapabilities, renderZone4 } from './handoff';
import {
  ensureFolderSwitcher,
  ensureSettingsDialog,
  ensureZone1FileActions,
  openBranchModal,
  openClusterModal,
  openImageModal,
  openKitFilePicker,
  openResearchModal,
  openSettingsDialog,
  openSkillsModal,
  openTaskModal,
  openUrlModal,
  syncFolderSwitcherState,
} from './modals';
import { loadPreviewForRelPath, loadVersionsList, renderDrawer, requestCloseInspector } from './drawers';

let activeSavePromise: Promise<void> | null = null;

function persistStory(immediate = false, opts?: { replace?: boolean }): Promise<void> {
  if (!state.story.folderPath) return Promise.resolve();
  const run = async () => {
    state.saveDebounce = null;
    if (activeSavePromise) {
      await activeSavePromise;
    }
    state.saveInFlight = true;
    const delNodes = Array.from(state.deletedNodeIds);
    const delEdges = Array.from(state.deletedEdgeIds);
    const delTimelines = Array.from(state.deletedTimelineIds);
    const delClusters = Array.from(state.deletedClusterIds);
    state.deletedNodeIds.clear();
    state.deletedEdgeIds.clear();
    state.deletedTimelineIds.clear();
    state.deletedClusterIds.clear();
    try {
      const res = await callTool<{ story?: Story; merged?: boolean }>('app_save_story', {
        story: state.story,
        baseRevision: state.story.revision || 0,
        replace: Boolean(opts?.replace),
        deletedNodeIds: delNodes,
        deletedEdgeIds: delEdges,
        deletedTimelineIds: delTimelines,
        deletedClusterIds: delClusters,
      });
      if (res?.story) {
        if (res.merged) {
          state.story = res.story;
          ensureSkillBindings();
          renderAll();
          showStatus('Synced updates from Host AI.', 2600, 'info');
        } else {
          if (res.story.folderPath && res.story.folderPath !== state.story.folderPath) {
            state.previewCache.clear();
            state.story.folderPath = res.story.folderPath;
            state.story.slug = res.story.slug;
          }
          state.story.revision = res.story.revision;
          state.story.updatedAt = res.story.updatedAt;
        }
      }
    } catch (err: any) {
      showStatus(`Save error: ${err.message}`, 4000, 'danger');
    } finally {
      state.saveInFlight = false;
    }
  };
  if (state.saveDebounce) {
    window.clearTimeout(state.saveDebounce);
    state.saveDebounce = null;
  }
  if (immediate) {
    const p = run().finally(() => {
      if (activeSavePromise === p) activeSavePromise = null;
    });
    activeSavePromise = p;
    return p;
  }
  return new Promise<void>((resolve) => {
    state.saveDebounce = window.setTimeout(() => {
      const p = run().finally(() => {
        if (activeSavePromise === p) activeSavePromise = null;
        resolve();
      });
      activeSavePromise = p;
    }, 220);
  });
}

function performUndo(): void {
  if (state.undoStack.length === 0) return;
  const prev = state.undoStack.pop()!;
  state.redoStack.push(cloneStory(state.story));
  state.story = prev;
  ensureSkillBindings();
  clearStaleSelection();
  persistStory(true, { replace: true });
  renderAll();
  showStatus('Undid last change.', 2000, 'info');
}

function performRedo(): void {
  if (state.redoStack.length === 0) return;
  const next = state.redoStack.pop()!;
  state.undoStack.push(cloneStory(state.story));
  state.story = next;
  ensureSkillBindings();
  clearStaleSelection();
  persistStory(true, { replace: true });
  renderAll();
  showStatus('Redid change.', 2000, 'info');
}

function clearStaleSelection(): void {
  const validNodeIds = new Set(state.story.nodes.map((n) => n.id));
  if (state.selectedNodeId && !validNodeIds.has(state.selectedNodeId)) state.selectedNodeId = null;
  state.selectedNodeIds = state.selectedNodeIds.filter((id) => validNodeIds.has(id));
  if (!state.selectedNodeId && state.selectedNodeIds.length > 0) {
    state.selectedNodeId = state.selectedNodeIds[state.selectedNodeIds.length - 1];
  }
  if (state.selectedEdgeId && !state.story.edges.some((e) => e.id === state.selectedEdgeId)) state.selectedEdgeId = null;
  if (state.selectedTimelineId && !state.story.timelines.some((t) => t.id === state.selectedTimelineId)) state.selectedTimelineId = null;
  if (state.selectedClusterId && !state.story.clusters.some((c) => c.id === state.selectedClusterId)) state.selectedClusterId = null;
}

function exitInteractiveModes(): void {
  state.connectMode = false;
  state.connectStyle = 'solid';
  state.connectFromId = null;
  state.branchMode = false;
  state.pointerWorld = null;
  state.hoverNodeId = null;
  state.branchPreview = null;
}

function activeDisplayStory(): Story {
  return state.story;
}

async function syncFromDisk(manual = false): Promise<void> {
  if (!state.connected || !state.story.folderPath || state.saveInFlight || state.saveDebounce || state.syncInFlight || state.draftNewNodeId) return;
  const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
  if (!manual && (activeTag === 'INPUT' || activeTag === 'TEXTAREA')) return;
  state.syncInFlight = true;
  try {
    const res = await callTool<{
      changed?: boolean;
      story?: Story;
      settingsChanged?: boolean;
      preferences?: Preferences;
      settings?: SettingsSnapshot | null;
      settingsDigest?: string;
    }>('app_sync_story', {
      storyDir: state.story.folderPath,
      revision: state.story.revision || 0,
      updatedAt: state.story.updatedAt || '',
      settingsDigest: state.settingsDigest || '',
    });
    if (state.draftNewNodeId || state.saveInFlight || state.saveDebounce) return;
    if (res?.settingsDigest) state.settingsDigest = res.settingsDigest;
    if (res?.settingsChanged && res.preferences) {
      state.preferences = res.preferences;
      if (res.settings !== undefined) state.settingsSnapshot = res.settings;
      if (state.preferences.defaultFormat) state.materialiseFormat = state.preferences.defaultFormat;
      state.responsiveToolbar?.setLayout(state.preferences.toolbarLayout === 'wrap' ? 'wrap' : 'scroll');
      applyEffectiveTheme();
      renderCanvasOnly();
    }
    if (res?.changed && res.story) {
      state.story = res.story;
      ensureSkillBindings();
      clearStaleSelection();
      renderAll();
      showStatus('Canvas refreshed with latest updates.', 1800, 'info');
    } else if (manual) {
      showStatus('Canvas is up to date.', 1400, 'info');
    }
  } catch (err: any) {
    if (manual) {
      showStatus(`Sync failed: ${err?.message || 'could not reach local server'}`, 3500, 'danger');
    }
  } finally {
    state.syncInFlight = false;
  }
}

function applyBootstrap(payload: Partial<BootstrapPayload>): void {
  const prevDir = state.story.folderPath;
  const sameStory = Boolean(state.hasLoadedStory && payload.story && payload.story.folderPath && payload.story.folderPath === prevDir);
  if (payload.story) {
    state.story = payload.story;
    ensureSkillBindings();
    if (!sameStory) {
      state.previewCache.clear();
      state.undoStack = [];
      state.redoStack = [];
    }
  }
  if (payload.stories) state.stories = payload.stories;
  if (payload.availableSkills) state.availableSkills = payload.availableSkills;
  if (payload.homeDir !== undefined) state.homeDir = payload.homeDir || '';
  if (payload.workspaceDir !== undefined) state.workspaceDir = payload.workspaceDir;
  if (payload.workspaceInfo) state.workspaceInfo = payload.workspaceInfo;
  if (payload.workspaceBound !== undefined) {
    state.workspaceBound = Boolean(payload.workspaceBound);
  } else if (payload.workspaceDir !== undefined) {
    state.workspaceBound = Boolean(payload.workspaceDir);
  }
  if (payload.isScratch !== undefined) state.isScratch = Boolean(payload.isScratch);
  if (payload.scratchResourceUri !== undefined) state.scratchResourceUri = payload.scratchResourceUri || '';
  if (payload.settings !== undefined) state.settingsSnapshot = payload.settings || null;
  if (payload.settingsDigest !== undefined) state.settingsDigest = payload.settingsDigest || '';
  if (payload.preferences) {
    state.preferences = payload.preferences;
    if (state.preferences.defaultFormat) state.materialiseFormat = state.preferences.defaultFormat;
    if (state.responsiveToolbar) {
      state.responsiveToolbar.setLayout(state.preferences.toolbarLayout === 'wrap' ? 'wrap' : 'scroll');
    }
    applyEffectiveTheme();
  }
  if (payload.recorder) state.recorder = payload.recorder;

  syncFolderSwitcherState();
  if (state.settingsDialog) {
    state.settingsDialog.setWorkspaceBound(state.workspaceBound, state.workspaceInfo.label || state.workspaceDir);
  }
  if (state.filePickerDialog) {
    state.filePickerDialog.setWorkspaceBound(state.workspaceBound, state.workspaceInfo.label || state.workspaceDir || undefined);
  }

  if (!sameStory) {
    state.selectedNodeId = null;
    state.selectedNodeIds = [];
    state.selectedEdgeId = null;
    state.selectedTimelineId = null;
    state.selectedClusterId = null;
  }
  renderAll();
  if (!sameStory) {
    state.hasLoadedStory = true;
    fitCanvas();
  }
}

function fitCanvas(): void {
  const viewport = document.getElementById('canvas-viewport');
  if (!viewport) return;
  const rect = viewport.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return;

  const activeStory = activeDisplayStory();
  const fullBounds = computeCanvasBounds(activeStory);

  const padX = 28;
  const padY = 28;
  const minX = fullBounds.minX - padX;
  const maxX = fullBounds.maxX + padX;
  const minY = fullBounds.minY - padY;
  const maxY = fullBounds.maxY + padY;

  const w = Math.max(300, maxX - minX);
  const h = Math.max(220, maxY - minY);
  const scale = Math.max(0.2, Math.min(1.15, Math.min((rect.width - 24) / w, (rect.height - 28) / h)));
  state.camera.scale = scale;
  state.camera.x = (rect.width - w * scale) / 2 - minX * scale;
  state.camera.y = (rect.height - h * scale) / 2 - minY * scale;
  renderCanvasOnly();
}

function getCanvasState(): CanvasState {
  return {
    story: activeDisplayStory(),
    camera: state.camera,
    selectedNodeId: state.selectedNodeId,
    selectedNodeIds: state.selectedNodeIds,
    selectedEdgeId: state.selectedEdgeId,
    selectedTimelineId: state.selectedTimelineId,
    selectedClusterId: state.selectedClusterId,
    connectMode: state.connectMode,
    connectStyle: state.connectStyle,
    connectFromId: state.connectFromId,
    branchMode: state.branchMode,
    readOnly: false,
    snapToTimeline: state.preferences.snapToTimeline,
    pointerWorld: state.pointerWorld,
    hoverNodeId: state.hoverNodeId,
    branchPreview: state.branchPreview,
    recordingNodeId: state.recordingNodeId,
    recordingSec: state.recSeconds,
  };
}

function syncViewportModeClasses(): void {
  const vp = document.getElementById('canvas-viewport');
  if (!vp) return;
  vp.classList.toggle('show-grid', state.preferences.showGrid);
  vp.classList.toggle('mode-connect-source', state.connectMode && !state.connectFromId);
  vp.classList.toggle('mode-connect-target', state.connectMode && Boolean(state.connectFromId));
  vp.classList.toggle('mode-branch', state.branchMode);
}

function renderCanvasOnly(): void {
  const svg = document.getElementById('canvas-svg') as SVGSVGElement | null;
  syncViewportModeClasses();
  if (svg) {
    renderCanvasSVG(svg, getCanvasState());
  }
}

async function exportTimelineAsPNG(targetDir?: string): Promise<void> {
  if (!state.story.folderPath && !targetDir) {
    showStatus('No active story to export.', 3000, 'warning');
    return;
  }
  // In unbound scratch mode, never silently write into the hidden scratch folder:
  // open the shared Shadow-DOM File Picker in export mode so the user chooses a $HOME path.
  if (!state.workspaceBound && !targetDir) {
    void openKitFilePicker('export');
    return;
  }
  const svgEl = document.getElementById('canvas-svg') as SVGSVGElement | null;
  const worldEl = svgEl?.querySelector('#world') as SVGGElement | null;
  if (!svgEl || !worldEl) return;

  showStatus('Rendering high-resolution timeline PNG…', 0, 'info');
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
    if (state.preferences.showGrid) {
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

    if (state.preferences.showGrid) {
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
    titleText.textContent = state.story.title || 'Ghostwriter Timeline';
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
    const slug = (state.story.slug || 'story').replace(/[^a-z0-9-_]+/gi, '-');
    const filename = `${slug}-timeline.png`;
    const saved = await callTool<{ absPath: string; filename: string }>('app_export_image', {
      storyDir: state.story.folderPath,
      targetDir: targetDir || '',
      filename,
      data: pngDataUrl,
    });
    showStatus(`Exported ${saved.filename} (${canvas.width}×${canvas.height}) → ${saved.absPath}`, 6000, 'success');
  } catch (err: any) {
    showStatus(`Export failed: ${err.message}`, 5000, 'danger');
  }
}

async function ensureVoiceDevicesLoaded(): Promise<void> {
  if (state.voiceDevicesProbed && (state.recorder.devices?.length || 0) > 0) return;
  state.voiceDevicesProbed = true;
  try {
    const st = await callTool<{ recorder: RecorderStatus }>('app_record_status', {});
    if (st?.recorder) {
      state.recorder = st.recorder;
      if (state.activeDrawer === 'inspector') renderDrawer();
    }
  } catch {
    state.voiceDevicesProbed = false;
  }
}

function syncDraftFromInputs(): void {
  if (!state.draftNewNodeId) return;
  const node = state.story.nodes.find((n) => n.id === state.draftNewNodeId);
  if (!node) return;
  const titleEl = document.getElementById('ins-title') as HTMLInputElement | null;
  const bodyEl = document.getElementById('ins-body') as HTMLTextAreaElement | null;
  const tlEl = document.getElementById('ins-timeline') as HTMLInputElement | null;
  const clEl = document.getElementById('ins-cluster') as HTMLInputElement | null;
  const xEl = document.getElementById('ins-x') as HTMLInputElement | null;
  const yEl = document.getElementById('ins-y') as HTMLInputElement | null;
  const tEl = document.getElementById('ins-timeline-t') as HTMLInputElement | null;
  const citEl = document.getElementById('ins-citation') as HTMLInputElement | null;
  const ceEl = document.getElementById('ins-copyedit-only') as HTMLInputElement | null;
  if (titleEl) node.title = titleEl.value;
  if (bodyEl) node.body = bodyEl.value;
  if (tlEl) node.timelineId = tlEl.value;
  if (clEl) node.clusterId = clEl.value;
  if (xEl && xEl.value.trim() !== '' && Number.isFinite(Number(xEl.value))) node.x = Number(xEl.value);
  if (yEl && yEl.value.trim() !== '' && Number.isFinite(Number(yEl.value))) node.y = Number(yEl.value);
  if (tEl && tEl.value.trim() !== '' && Number.isFinite(Number(tEl.value))) {
    node.timelineT = Math.max(0, Math.min(100, Number(tEl.value)));
  }
  if (citEl) node.citation = citEl.checked;
  if (ceEl) node.copyeditOnly = ceEl.checked;
}

function isDraftNodeModified(node: StoryNode): boolean {
  if (state.draftNewNodeDirty) return true;
  const title = node.title.trim();
  const body = (node.body || '').trim();
  if (title !== '' && title !== 'Story Beat') return true;
  if (body !== '') return true;
  if (node.clusterId) return true;
  if (node.citation || node.copyeditOnly) return true;
  if (state.draftNewNodeInit) {
    if ((node.timelineId || '') !== state.draftNewNodeInit.timelineId) return true;
    if (Math.hypot(node.x - state.draftNewNodeInit.x, node.y - state.draftNewNodeInit.y) > 4) return true;
  }
  return false;
}

function cancelDraftNewNode(rerender = true): void {
  if (!state.draftNewNodeId) return;
  const id = state.draftNewNodeId;
  state.draftNewNodeId = null;
  state.draftNewNodeDirty = false;
  state.draftNewNodeInit = null;
  state.story.nodes = state.story.nodes.filter((n) => n.id !== id);
  state.story.edges = state.story.edges.filter((e) => e.sourceId !== id && e.targetId !== id);
  if (state.selectedNodeId === id) state.selectedNodeId = null;
  state.selectedNodeIds = state.selectedNodeIds.filter((x) => x !== id);
  if (state.activeDrawer === 'inspector') state.activeDrawer = 'none';
  if (rerender) renderAll();
}

function commitDraftNewNode(silent = false): void {
  if (!state.draftNewNodeId) return;
  syncDraftFromInputs();
  const id = state.draftNewNodeId;
  const idx = state.story.nodes.findIndex((n) => n.id === id);
  state.draftNewNodeId = null;
  state.draftNewNodeDirty = false;
  state.draftNewNodeInit = null;
  if (idx < 0) return;
  const node = state.story.nodes[idx];
  if (!node.title.trim()) node.title = 'Story Beat';
  state.story.nodes.splice(idx, 1);
  pushUndo();
  state.story.nodes.splice(idx, 0, node);
  persistStory(true);
  if (!silent) showStatus(`Saved note "${node.title}".`, 1800, 'success');
}

function resolveDraftNewNode(rerender = false): void {
  if (!state.draftNewNodeId) return;
  syncDraftFromInputs();
  const node = state.story.nodes.find((n) => n.id === state.draftNewNodeId);
  if (!node || !isDraftNodeModified(node)) {
    cancelDraftNewNode(rerender);
  } else {
    commitDraftNewNode(false);
    if (rerender) renderAll();
  }
}

function startNewNoteDraft(opts?: { x?: number; y?: number }): void {
  resolveDraftNewNode(false);

  let x: number;
  let y: number;
  let timelineId = '';
  let timelineT = 50;

  if (opts?.x != null && opts?.y != null) {
    x = opts.x;
    y = opts.y;
    if (state.preferences.snapToTimeline) {
      const hit = findNearestTimelineForPoint(state.story, x, y, 165);
      if (hit) {
        timelineId = hit.timeline.id;
        timelineT = hit.t;
      }
    }
  } else {
    const sw = spineWidth(state.story);
    timelineId = 'main';
    timelineT = Math.min(92, Math.max(8, (state.story.nodes.length + 1) * 14));
    const dir = state.story.nodes.length % 2 === 0 ? -1 : 1;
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

  state.story.nodes.push(node);
  state.draftNewNodeId = node.id;
  state.draftNewNodeDirty = false;
  state.draftNewNodeInit = { timelineId, x, y };
  state.selectedNodeId = node.id;
  state.selectedNodeIds = [node.id];
  state.selectedEdgeId = null;
  state.selectedTimelineId = null;
  state.selectedClusterId = null;
  state.activeDrawer = 'inspector';
  renderAll();
  const titleInp = document.getElementById('ins-title') as HTMLInputElement | null;
  if (titleInp) {
    titleInp.focus();
    titleInp.select();
  }
}

function addNodeToCanvas(partial: Partial<StoryNode>, openInspector = false): StoryNode {
  resolveDraftNewNode(false);
  pushUndo();
  const timelineId = partial.timelineId !== undefined ? partial.timelineId : 'main';
  const t = Math.min(92, Math.max(8, (state.story.nodes.length + 1) * 14));
  const dir = state.story.nodes.length % 2 === 0 ? -1 : 1;
  const baseX = partial.x ?? (SPINE_X0 + (t / 100) * spineWidth(state.story));
  const baseY = partial.y ?? (SPINE_Y + dir * 115);
  const placed = (partial.x === undefined || partial.y === undefined)
    ? avoidNodeCollisionLocal(baseX, baseY)
    : { x: baseX, y: baseY };
  const computedT = timelineId
    ? (partial.timelineT ?? Math.min(96, Math.max(4, ((placed.x - SPINE_X0) / spineWidth(state.story)) * 100)))
    : 0;
  const node: StoryNode = {
    id: genId('node'),
    kind: partial.kind || 'note',
    title: partial.title || 'New Note',
    body: partial.body || '',
    url: partial.url ? normalizeUrl(partial.url) : '',
    versionId: partial.versionId,
    assetRelPath: partial.assetRelPath,
    assetAbsPath: partial.assetAbsPath,
    mimeType: partial.mimeType,
    sizeBytes: partial.sizeBytes,
    durationSec: partial.durationSec,
    timelineId,
    timelineT: computedT,
    x: placed.x,
    y: placed.y,
    clusterId: partial.clusterId,
    tags: partial.tags || [],
    createdAt: new Date().toISOString(),
  };
  state.story.nodes.push(node);
  state.selectedNodeId = node.id;
  state.selectedNodeIds = [node.id];
  state.selectedEdgeId = null;
  state.selectedTimelineId = null;
  state.selectedClusterId = null;
  state.activeDrawer = openInspector ? 'inspector' : 'none';
  persistStory(true);
  renderAll();
  return node;
}

function createVoiceNoteCard(): void {
  if (!state.story.folderPath) return;
  if (state.recorder.recording) {
    void toggleRecordingForNode(state.recordingNodeId || undefined);
    return;
  }
  resolveDraftNewNode(false);
  exitInteractiveModes();
  const node = addNodeToCanvas({
    kind: 'voice',
    title: 'Voice Note',
  });
  state.selectedNodeId = node.id;
  state.activeDrawer = 'inspector';
  renderAll();
  showStatus('Voice card placed — drag it anywhere and click Record when ready.', 3200, 'info');
}

async function toggleRecordingForNode(targetNodeId?: string): Promise<void> {
  if (!state.story.folderPath) return;
  if (!state.recorder.recording) {
    let target = targetNodeId ? state.story.nodes.find((n) => n.id === targetNodeId && n.kind === 'voice') : undefined;
    if (!target) {
      target = addNodeToCanvas({ kind: 'voice', title: 'Voice Note' });
    }
    try {
      const res = await callTool<{ recorder: RecorderStatus }>('app_record_start', {
        storyDir: state.story.folderPath,
        deviceId: state.preferences.microphoneId || '',
      });
      state.recorder = res.recorder;
      state.recordingNodeId = target.id;
      state.recSeconds = 0;
      state.recTimerHandle = window.setInterval(() => {
        state.recSeconds += 1;
        const lbl = document.getElementById('rec-label');
        if (lbl) lbl.textContent = `Stop (${state.recSeconds}s)`;
        const insBtn = document.getElementById('ins-voice-record-label');
        if (insBtn) insBtn.textContent = `Stop Recording (${state.recSeconds}s)`;
        renderCanvasOnly();
      }, 1000);
      const chosenDev = (state.recorder.devices || []).find((d) => d.id === state.preferences.microphoneId);
      const micNote = chosenDev ? ` (${chosenDev.name})` : '';
      showStatus(`Recording voice note${micNote}… click Stop when done.`, 0, 'info');
      renderAll();
    } catch (err: any) {
      state.recordingNodeId = null;
      showStatus(`Mic error: ${err.message}`, 5000, 'danger');
    }
  } else {
    if (state.recTimerHandle) {
      window.clearInterval(state.recTimerHandle);
      state.recTimerHandle = null;
    }
    const activeRecId = state.recordingNodeId;
    state.recordingNodeId = null;
    try {
      const res = await callTool<{ result: any; recorder: RecorderStatus }>('app_record_stop', {});
      state.recorder = res.recorder;
      const r = res.result;
      const dur = Math.max(1, Math.round(r.durationSec || state.recSeconds));
      const existing = activeRecId ? state.story.nodes.find((n) => n.id === activeRecId) : undefined;
      if (existing) {
        pushUndo();
        if (existing.assetRelPath) {
          state.previewCache.delete(`${state.story.folderPath}:${existing.assetRelPath}`);
        }
        if (!existing.title || existing.title === 'Voice Note' || /^Voice Note \(\d+s\)$/.test(existing.title)) {
          existing.title = `Voice Note (${dur}s)`;
        }
        existing.assetRelPath = r.relPath;
        existing.assetAbsPath = r.absPath;
        existing.mimeType = r.mimeType;
        existing.sizeBytes = r.sizeBytes;
        existing.durationSec = r.durationSec || state.recSeconds;
        state.selectedNodeId = existing.id;
        persistStory(true);
        void loadPreviewForRelPath(r.relPath, r.mimeType);
      } else {
        addNodeToCanvas({
          kind: 'voice',
          title: `Voice Note (${dur}s)`,
          assetRelPath: r.relPath,
          assetAbsPath: r.absPath,
          mimeType: r.mimeType,
          sizeBytes: r.sizeBytes,
          durationSec: r.durationSec || state.recSeconds,
        });
      }
      showStatus(`Saved voice note (${dur}s).`, 3000, 'success');
      renderAll();
    } catch (err: any) {
      state.recorder.recording = false;
      showStatus(`Stop error: ${err.message}`, 5000, 'danger');
      renderAll();
    }
  }
}

async function openDirectoryPicker(
  mode: 'file' | 'hero' | 'node-image' | 'open-story' | 'save-story' | 'export-png',
  startDir?: string,
  filter: PickerFilter = 'all',
  targetId = '',
  returnDrawer: DrawerKind = 'none',
): Promise<void> {
  hideTooltip();
  state.pickerMode = mode;
  state.pickerFilter = filter;
  state.pickerTargetId = targetId;
  state.pickerReturnDrawer = returnDrawer;
  state.activeDrawer = 'picker';
  try {
    const res = await callTool<{ dir: string; parent: string; entries: DirEntry[] }>('app_browse_dir', {
      dir: startDir || state.workspaceDir || '',
    });
    state.pickerDir = res.dir;
    state.pickerParent = res.parent;
    state.pickerEntries = res.entries || [];
    renderDrawer();
  } catch (err: any) {
    showStatus(`Browse failed: ${err.message}`, 4000, 'danger');
  }
}

async function importDroppedFiles(files: FileList): Promise<void> {
  if (!state.story.folderPath || files.length === 0) return;
  for (const file of Array.from(files)) {
    if (file.size > 15 * 1024 * 1024) {
      showStatus(`${file.name} is over 15 MB; use Image, Video, or File to copy directly on disk.`, 4500, 'warning');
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
        storyDir: state.story.folderPath,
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
      showStatus(`Attached ${file.name}.`, 2600, 'success');
    } catch (err: any) {
      showStatus(`Drop failed: ${err.message}`, 4500, 'danger');
    }
  }
}

function wireTooltips(): void {
  // Handled globally via Shadow-DOM top-layer initKitTooltips({ root }).
}

function parseOptionalGapPx(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function alignModeLabel(mode: AlignMode): string {
  switch (mode) {
    case 'left': return 'left';
    case 'center_x': return 'horizontal center';
    case 'right': return 'right';
    case 'top': return 'top';
    case 'center_y': return 'vertical center';
    case 'bottom': return 'bottom';
  }
}

function renderSelectionAlignBar(): void {
  const host = document.getElementById('selection-align-host');
  if (!host) return;
  const count = state.selectedNodeIds.length;
  if (state.connectMode || state.branchMode || count < 2) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = `
    <div class="align-bar" role="toolbar" aria-label="Align and distribute selected cards">
      <span class="align-bar-count">${count} selected</span>
      <div class="align-bar-sep"></div>
      <button class="icon-btn" type="button" data-sel-align="left" data-kit-tooltip="Align Left" aria-label="Align Left">${icons.alignLeft(15)}</button>
      <button class="icon-btn" type="button" data-sel-align="center_x" data-kit-tooltip="Align Center Horizontal" aria-label="Align Center Horizontal">${icons.alignCenterH(15)}</button>
      <button class="icon-btn" type="button" data-sel-align="right" data-kit-tooltip="Align Right" aria-label="Align Right">${icons.alignRight(15)}</button>
      <button class="icon-btn" type="button" data-sel-align="top" data-kit-tooltip="Align Top" aria-label="Align Top">${icons.alignTop(15)}</button>
      <button class="icon-btn" type="button" data-sel-align="center_y" data-kit-tooltip="Align Center Vertical" aria-label="Align Center Vertical">${icons.alignCenterV(15)}</button>
      <button class="icon-btn" type="button" data-sel-align="bottom" data-kit-tooltip="Align Bottom" aria-label="Align Bottom">${icons.alignBottom(15)}</button>
      <div class="align-bar-sep"></div>
      <button class="icon-btn" type="button" data-sel-dist="horizontal" data-kit-tooltip="Distribute Horizontally" aria-label="Distribute Horizontally">${icons.distributeH(15)}</button>
      <button class="icon-btn" type="button" data-sel-dist="vertical" data-kit-tooltip="Distribute Vertically" aria-label="Distribute Vertically">${icons.distributeV(15)}</button>
      <label class="align-gap-wrap" data-kit-tooltip="Optional gap between card borders in pixels (blank distributes evenly)">
        <span>Gap</span>
        <input id="sel-dist-gap" class="align-gap-input" type="number" step="4" placeholder="Auto" value="${escapeHtml(state.alignGapPx)}" aria-label="Spacing gap in pixels"/>
      </label>
      <div class="align-bar-sep"></div>
      <button class="icon-btn" type="button" id="sel-align-clear" data-kit-tooltip="Clear selection" aria-label="Clear selection">${icons.close(14)}</button>
    </div>
  `;

  host.querySelectorAll('[data-sel-align]').forEach((el) => {
    el.addEventListener('click', () => {
      const mode = (el as HTMLElement).dataset.selAlign as AlignMode;
      pushUndo();
      const moved = alignNodes(state.story, state.selectedNodeIds, mode);
      if (moved > 0) {
        persistStory(true);
        renderAll();
        showStatus(`Aligned ${moved} cards (${alignModeLabel(mode)}).`, 2200, 'success');
      }
    });
  });

  host.querySelectorAll('[data-sel-dist]').forEach((el) => {
    el.addEventListener('click', () => {
      const mode = (el as HTMLElement).dataset.selDist as DistributeMode;
      const gapEl = document.getElementById('sel-dist-gap') as HTMLInputElement | null;
      const rawGap = gapEl ? gapEl.value : state.alignGapPx;
      state.alignGapPx = rawGap;
      const gapPx = parseOptionalGapPx(rawGap);
      if (gapPx === undefined && state.selectedNodeIds.length < 3) {
        showStatus('Enter a pixel gap or select 3+ cards to distribute evenly.', 3000, 'info');
        return;
      }
      pushUndo();
      const moved = distributeNodes(state.story, state.selectedNodeIds, mode, gapPx);
      if (moved > 0) {
        persistStory(true);
        renderAll();
        const suffix = gapPx !== undefined ? ` (${gapPx} px gap)` : '';
        showStatus(`Distributed ${moved} cards ${mode === 'horizontal' ? 'horizontally' : 'vertically'}${suffix}.`, 2200, 'success');
      }
    });
  });

  document.getElementById('sel-dist-gap')?.addEventListener('input', (e) => {
    state.alignGapPx = (e.target as HTMLInputElement).value;
  });

  document.getElementById('sel-align-clear')?.addEventListener('click', () => {
    state.selectedNodeId = null;
    state.selectedNodeIds = [];
    renderCanvasOnly();
    renderSelectionAlignBar();
  });
}

function renderModePill(): string {
  if (state.connectMode && !state.connectFromId) {
    const label = state.connectStyle === 'arc'
      ? 'Arc (1/2): Click source card or cluster'
      : 'Connect (1/2): Click source card or cluster';
    return `
      <div class="mode-pill">
        <span>${label}</span>
        <button id="pill-cancel-mode">Cancel</button>
      </div>
    `;
  }
  if (state.connectMode && state.connectFromId) {
    const srcNode = state.story.nodes.find((n) => n.id === state.connectFromId);
    const srcCluster = !srcNode ? state.story.clusters.find((c) => c.id === state.connectFromId) : undefined;
    const srcLabel = srcNode ? srcNode.title : (srcCluster ? `Cluster: ${srcCluster.title}` : 'item');
    const label = state.connectStyle === 'arc'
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
  if (state.branchMode) {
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
    <header class="zone1 kit-zone-header">
      <div class="zone1-left">
        ${brandLogoSVG('gw-sticker-halo-top', 22)}
        <button class="story-pill" id="btn-story-pill" data-kit-tooltip="Rename or switch story">${escapeHtml(state.story.title)}</button>
        <span id="zone1-folder-slot"></span>
      </div>
      <div class="zone1-right">
        <span id="zone1-file-actions-slot"></span>
        <button class="icon-btn" id="btn-versions" data-kit-tooltip="Version history &amp; snapshots" aria-label="Version history">${icons.history(15)}</button>
        <button class="icon-btn" id="btn-export-png" data-kit-tooltip="Export timeline as PNG" aria-label="Export timeline as PNG">${icons.exportImage(15)}</button>
        <button class="icon-btn" id="btn-refresh" data-kit-tooltip="Sync canvas from disk" aria-label="Sync canvas from disk">${icons.refresh(15)}</button>
        <button class="icon-btn" id="btn-fit" data-kit-tooltip="Fit canvas" data-kit-kbd="0" aria-label="Fit canvas">${icons.fit(15)}</button>
        <button class="icon-btn" id="btn-settings" data-kit-tooltip="Settings" data-kit-kbd="⌘," aria-label="Settings">${icons.settings(15)}</button>
      </div>
    </header>

    <!-- Zone 2: Contextual Strip (Responsive Toolbar) -->
    <nav class="zone2" id="zone2-host" aria-label="Canvas tools">
      <div class="tool-group" id="zone2-tool-group">
        <button class="icon-btn" id="btn-undo" data-kit-tooltip="Undo" data-kit-kbd="⌘Z" ${state.undoStack.length === 0 ? 'disabled' : ''}>${icons.undo(15)}</button>
        <button class="icon-btn" id="btn-redo" data-kit-tooltip="Redo" data-kit-kbd="⇧⌘Z" ${state.redoStack.length === 0 ? 'disabled' : ''}>${icons.redo(15)}</button>
        <div class="tool-divider"></div>
        <button class="icon-btn ${state.recorder.recording ? 'recording' : ''}" id="btn-voice" data-kit-tooltip="${state.recorder.recording ? 'Stop voice recording' : 'Add voice note card'}" data-kit-kbd="V">
          ${state.recorder.recording ? icons.stop(15) : icons.mic(15)}
          <span class="btn-label" id="rec-label">${state.recorder.recording ? `Stop (${state.recSeconds}s)` : 'Voice'}</span>
        </button>
        <button class="icon-btn" id="btn-note" data-kit-tooltip="Add written note" data-kit-kbd="N">${icons.note(15)}<span class="btn-label">Note</span></button>
        <button class="icon-btn" id="btn-image" data-kit-tooltip="Add or generate image (file, URL, or Host AI)" data-kit-kbd="I">${icons.image(15)}<span class="btn-label">Image</span></button>
        <button class="icon-btn" id="btn-video" data-kit-tooltip="Attach video file or URL" data-kit-kbd="M">${icons.video(15)}<span class="btn-label">Video</span></button>
        <button class="icon-btn" id="btn-file" data-kit-tooltip="Attach any local file (PDF, audio, doc)" data-kit-kbd="F">${icons.file(15)}<span class="btn-label">File</span></button>
        <button class="icon-btn" id="btn-url" data-kit-tooltip="Attach URL" data-kit-kbd="U">${icons.url(15)}<span class="btn-label">URL</span></button>
        <button class="icon-btn" id="btn-research" data-kit-tooltip="Add research topic (search agent)" data-kit-kbd="R">${icons.search(15)}<span class="btn-label">Research</span></button>
        <button class="icon-btn" id="btn-task" data-kit-tooltip="Add agent task card (run now or batch on Materialise)" data-kit-kbd="T">${icons.task(15)}<span class="btn-label">Task</span></button>
        <div class="tool-divider"></div>
        <button class="icon-btn" id="btn-branch" data-kit-tooltip="Add a Sacred Timeline branch" data-kit-kbd="B">${icons.branch(15)}<span class="btn-label">Branch</span></button>
        <button class="icon-btn ${state.connectMode && state.connectStyle === 'solid' ? 'active' : ''}" id="btn-connect" data-kit-tooltip="Connect two cards (step 1 → step 2)" data-kit-kbd="C">${icons.connect(15)}<span class="btn-label">Connect</span></button>
        <button class="icon-btn ${state.connectMode && state.connectStyle === 'arc' ? 'active' : ''}" id="btn-arc" data-kit-tooltip="Draw dashed narrative arc (recall / weave concepts)" data-kit-kbd="A">${icons.arc(15)}<span class="btn-label">Arc</span></button>
        <button class="icon-btn" id="btn-cluster" data-kit-tooltip="Create cluster group (drag cluster title to move all)" data-kit-kbd="G">${icons.cluster(15)}<span class="btn-label">Cluster</span></button>
        <button class="icon-btn" id="btn-skills" data-kit-tooltip="Configure scoped skills for Host AI" data-kit-kbd="S">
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
      <div id="selection-align-host"></div>
      <div class="canvas-viewport ${state.preferences.showGrid ? 'show-grid' : ''}" id="canvas-viewport">
        <svg class="canvas-svg" id="canvas-svg"></svg>
      </div>
      ${state.story.nodes.length === 0 ? `<div class="canvas-hint">Drop images, audio, videos, or files anywhere · Drag cluster titles to move groups</div>` : ''}
      <div id="drawer-host"></div>
      <button class="materialise-fab" id="btn-materialise" data-kit-tooltip="Hand off the timeline, skills, and assets to Host AI">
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
      if (state.draftNewNodeId && id !== state.draftNewNodeId) {
        resolveDraftNewNode(false);
      }
      state.selectedNodeId = id;
      state.selectedNodeIds = id ? [id] : [];
      state.selectedEdgeId = null;
      state.selectedTimelineId = null;
      state.selectedClusterId = null;
      if (state.activeDrawer === 'inspector' && (!state.draftNewNodeId || id !== state.draftNewNodeId)) state.activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onToggleSelectNode: (id) => {
      if (state.draftNewNodeId && id !== state.draftNewNodeId) {
        resolveDraftNewNode(false);
      }
      const next = [...state.selectedNodeIds];
      if (state.selectedNodeId && !next.includes(state.selectedNodeId)) {
        next.push(state.selectedNodeId);
      }
      const existingIdx = next.indexOf(id);
      if (existingIdx >= 0) {
        next.splice(existingIdx, 1);
      } else {
        next.push(id);
      }
      state.selectedNodeIds = next;
      state.selectedNodeId = next.length > 0 ? next[next.length - 1] : null;
      state.selectedEdgeId = null;
      state.selectedTimelineId = null;
      state.selectedClusterId = null;
      if (next.length !== 1 && state.activeDrawer === 'inspector') {
        state.activeDrawer = 'none';
      }
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onOpenNode: (id) => {
      if (state.draftNewNodeId && id !== state.draftNewNodeId) {
        resolveDraftNewNode(false);
      }
      state.selectedNodeId = id;
      state.selectedNodeIds = [id];
      state.selectedEdgeId = null;
      state.selectedTimelineId = null;
      state.selectedClusterId = null;
      state.activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onSelectEdge: (id) => {
      resolveDraftNewNode(false);
      state.selectedEdgeId = id;
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
      state.selectedTimelineId = null;
      state.selectedClusterId = null;
      if (state.activeDrawer === 'inspector') state.activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onOpenEdge: (id) => {
      resolveDraftNewNode(false);
      state.selectedEdgeId = id;
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
      state.selectedTimelineId = null;
      state.selectedClusterId = null;
      state.activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onSelectTimeline: (id) => {
      resolveDraftNewNode(false);
      state.selectedTimelineId = id;
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
      state.selectedEdgeId = null;
      state.selectedClusterId = null;
      if (state.activeDrawer === 'inspector') state.activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onOpenTimeline: (id) => {
      resolveDraftNewNode(false);
      state.selectedTimelineId = id;
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
      state.selectedEdgeId = null;
      state.selectedClusterId = null;
      state.activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onSelectCluster: (id) => {
      resolveDraftNewNode(false);
      state.selectedClusterId = id;
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
      state.selectedEdgeId = null;
      state.selectedTimelineId = null;
      if (state.activeDrawer === 'inspector') state.activeDrawer = 'none';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onOpenCluster: (id) => {
      resolveDraftNewNode(false);
      state.selectedClusterId = id;
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
      state.selectedEdgeId = null;
      state.selectedTimelineId = null;
      state.activeDrawer = 'inspector';
      renderCanvasOnly();
      renderDrawer();
      renderSelectionAlignBar();
    },
    onCanvasDoubleClick: (wx, wy) => {
      startNewNoteDraft({ x: wx, y: wy });
    },
    onToggleVoiceRecord: (nodeId) => {
      void toggleRecordingForNode(nodeId);
    },
    onConnectSourcePicked: (sourceId) => {
      state.connectFromId = sourceId;
      renderAll();
    },
    onConnectNodes: (sourceId, targetId, bidirectional) => {
      pushUndo();
      const isArc = state.connectStyle === 'arc';
      const edge: StoryEdge = {
        id: genId('edge'),
        sourceId,
        targetId,
        direction: bidirectional ? 'bidirectional' : 'directed',
        style: isArc ? 'arc' : 'solid',
        label: isArc ? 'recalls' : '',
      };
      state.story.edges.push(edge);
      exitInteractiveModes();
      state.selectedEdgeId = edge.id;
      state.selectedNodeId = null;
      state.selectedClusterId = null;
      state.activeDrawer = 'none';
      persistStory(true);
      renderAll();
      showStatus(isArc ? 'Added dashed narrative arc (⌘Z to undo · double-click to edit label).' : 'Connected cards (⌘Z to undo · double-click edge to edit).', 2600, 'success');
    },
    onBranchForkAt: (parentId, forkT, offsetY) => {
      pushUndo();
      const idx = state.story.timelines.length;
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
      state.story.timelines.push(br);
      exitInteractiveModes();
      state.selectedTimelineId = br.id;
      state.selectedNodeId = null;
      state.selectedEdgeId = null;
      state.selectedClusterId = null;
      state.activeDrawer = 'inspector';
      persistStory(true);
      renderAll();
      showStatus(`Forked "${br.title}" at ${Math.round(forkT)}% (⌘Z to undo).`, 2600, 'success');
    },
    onBeforeMutate: () => {
      pushUndo();
    },
    onStoryMutated: (saveNow) => {
      if (state.draftNewNodeId) {
        state.draftNewNodeDirty = true;
      }
      persistStory(saveNow);
      // Refresh undo button enabled state without tearing down drag
      const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
      if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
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
    state.connectFromId = null;
    renderAll();
  });

  // Mount persistent Zone 1 direct Folder Switcher (Browse... + Recent folders),
  // standard Zone 1 File Actions (Open / Save), and Responsive Toolbar (Wrap / Scroll).
  const folderSlot = document.getElementById('zone1-folder-slot');
  if (folderSlot) folderSlot.appendChild(ensureFolderSwitcher().element);
  const fileActionsSlot = document.getElementById('zone1-file-actions-slot');
  if (fileActionsSlot) fileActionsSlot.appendChild(ensureZone1FileActions().element);

  const z2Host = document.getElementById('zone2-host');
  const z2Group = document.getElementById('zone2-tool-group');
  if (z2Host && z2Group) {
    state.responsiveToolbar?.destroy();
    state.responsiveToolbar = createResponsiveToolbar({
      layout: state.preferences.toolbarLayout === 'wrap' ? 'wrap' : 'scroll',
      ariaLabel: 'Canvas tools',
      className: 'gw-kit-toolbar',
    });
    while (z2Group.firstChild) {
      state.responsiveToolbar.append(z2Group.firstChild);
    }
    z2Group.replaceWith(state.responsiveToolbar.element);
  }

  // Header & Toolbar bindings
  document.getElementById('btn-story-pill')?.addEventListener('click', () => {
    hideTooltip();
    state.activeDrawer = state.activeDrawer === 'stories' ? 'none' : 'stories';
    renderDrawer();
    if (state.activeDrawer === 'stories') {
      void callTool<{ stories?: StorySummary[] }>('app_list_stories', { workspace: state.workspaceDir || '' })
        .then((listed) => {
          if (listed?.stories) {
            state.stories = listed.stories;
            if (state.activeDrawer === 'stories') renderDrawer();
          }
        })
        .catch(() => {});
    }
  });
  document.getElementById('btn-versions')?.addEventListener('click', () => {
    hideTooltip();
    state.activeDrawer = state.activeDrawer === 'versions' ? 'none' : 'versions';
    renderDrawer();
    if (state.activeDrawer === 'versions') {
      void loadVersionsList(true);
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
  document.getElementById('btn-image')?.addEventListener('click', () => openImageModal());
  document.getElementById('btn-video')?.addEventListener('click', () => void openDirectoryPicker('file', state.workspaceDir, 'video'));
  document.getElementById('btn-file')?.addEventListener('click', () => void openDirectoryPicker('file', state.workspaceDir, 'all'));
  document.getElementById('btn-url')?.addEventListener('click', () => openUrlModal());
  document.getElementById('btn-research')?.addEventListener('click', () => openResearchModal());
  document.getElementById('btn-task')?.addEventListener('click', () => openTaskModal());
  document.getElementById('btn-branch')?.addEventListener('click', () => openBranchModal());
  document.getElementById('btn-connect')?.addEventListener('click', () => {
    const next = !(state.connectMode && state.connectStyle === 'solid');
    exitInteractiveModes();
    state.connectMode = next;
    state.connectStyle = 'solid';
    state.activeDrawer = 'none';
    renderAll();
  });
  document.getElementById('btn-arc')?.addEventListener('click', () => {
    const next = !(state.connectMode && state.connectStyle === 'arc');
    exitInteractiveModes();
    state.connectMode = next;
    state.connectStyle = 'arc';
    state.activeDrawer = 'none';
    renderAll();
  });
  document.getElementById('btn-cluster')?.addEventListener('click', () => openClusterModal());
  document.getElementById('btn-skills')?.addEventListener('click', () => void openSkillsModal());
  document.getElementById('btn-materialise')?.addEventListener('click', () => {
    state.activeDrawer = state.activeDrawer === 'materialise' ? 'none' : 'materialise';
    renderDrawer();
  });

  renderDrawer();
  renderSelectionAlignBar();
  renderZone4();
  updateStatusBanner();
  wireTooltips();
}

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (e.key === 'Escape' && state.activeDrawer === 'inspector') {
    e.preventDefault();
    requestCloseInspector();
    return;
  }
  if (e.key === 'Escape' && state.draftNewNodeId) {
    e.preventDefault();
    resolveDraftNewNode(false);
    state.activeDrawer = 'none';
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
    openTaskModal();
    return;
  }
  if (e.key.toLowerCase() === 'c' && !e.metaKey && !e.ctrlKey) {
    const next = !(state.connectMode && state.connectStyle === 'solid');
    exitInteractiveModes();
    state.connectMode = next;
    state.connectStyle = 'solid';
    state.activeDrawer = 'none';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'a' && !e.metaKey && !e.ctrlKey) {
    const next = !(state.connectMode && state.connectStyle === 'arc');
    exitInteractiveModes();
    state.connectMode = next;
    state.connectStyle = 'arc';
    state.activeDrawer = 'none';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey) {
    const next = !state.branchMode;
    exitInteractiveModes();
    state.branchMode = next;
    state.activeDrawer = 'none';
    renderAll();
    return;
  }
  if (e.key.toLowerCase() === 'd' && !e.metaKey && !e.ctrlKey) {
    exitInteractiveModes();
    openImageModal();
    return;
  }
  if (e.key === 'Enter' && (state.selectedNodeId || state.selectedEdgeId || state.selectedTimelineId || state.selectedClusterId)) {
    state.activeDrawer = 'inspector';
    renderDrawer();
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && (state.selectedNodeIds.length > 0 || state.selectedNodeId || state.selectedEdgeId)) {
    pushUndo();
    if (state.selectedNodeIds.length > 0 || state.selectedNodeId) {
      const delSet = new Set<string>(state.selectedNodeIds);
      if (state.selectedNodeId) delSet.add(state.selectedNodeId);
      delSet.forEach((id) => state.deletedNodeIds.add(id));
      state.story.edges.forEach((edge) => {
        if (delSet.has(edge.sourceId) || delSet.has(edge.targetId)) state.deletedEdgeIds.add(edge.id);
      });
      state.story.nodes = state.story.nodes.filter((n) => !delSet.has(n.id));
      state.story.edges = state.story.edges.filter((edge) => !delSet.has(edge.sourceId) && !delSet.has(edge.targetId));
      state.selectedNodeId = null;
      state.selectedNodeIds = [];
    } else if (state.selectedEdgeId) {
      state.deletedEdgeIds.add(state.selectedEdgeId);
      state.story.edges = state.story.edges.filter((edge) => edge.id !== state.selectedEdgeId);
      state.selectedEdgeId = null;
    }
    state.activeDrawer = 'none';
    persistStory(true);
    renderAll();
  }
  if (e.key === 'Escape') {
    resolveDraftNewNode(false);
    exitInteractiveModes();
    state.activeDrawer = 'none';
    state.selectedNodeIds = state.selectedNodeId ? [state.selectedNodeId] : [];
    renderAll();
  }
});

app.ontoolinput = () => {
  showStatus('Loading Ghostwriter canvas…', 1500, 'info');
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyBootstrap(result.structuredContent as Partial<BootstrapPayload>);
  }
};

app.onhostcontextchanged = (ctx) => {
  state.lastHostContext = (ctx as unknown as HostContextLike) || null;
  refreshHostCapabilities();
  applyEffectiveTheme();
  renderZone4();
};

async function init(): Promise<void> {
  ensureToastRegion();
  state.kitTooltips = initKitTooltips({ root });
  ensureSettingsDialog();
  renderAll();
  try {
    await app.connect();
    state.connected = true;
    refreshHostCapabilities();
    syncFolderSwitcherState();

    state.lastHostContext = (app.getHostContext() as unknown as HostContextLike) || null;
    applyEffectiveTheme();
    renderZone4();

    // Restore bound workspace/story on side-pane close/reopen, or initialize blank
    // unbound scratch canvas if no native tool-result arrived immediately.
    window.setTimeout(() => {
      if (!state.hasLoadedStory) {
        void callTool<BootstrapPayload>('app_bootstrap', {})
          .then((payload) => {
            if (!state.hasLoadedStory && payload) {
              applyBootstrap(payload);
            }
          })
          .catch(() => {
            // Standalone preview without MCP backend keeps blank interactive canvas.
          });
      }
    }, 60);

    window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void syncFromDisk(false);
      }
    }, 2000);
  } catch {
    applyEffectiveTheme();
  }
}


Object.assign(uiHooks, {
  renderAll,
  renderDrawer,
  renderCanvasOnly,
  persistStory,
  addNodeToCanvas,
  openDirectoryPicker,
  openKitFilePicker,
  openSkillsModal,
  toggleRecordingForNode,
  resolveDraftNewNode,
  cancelDraftNewNode,
  commitDraftNewNode,
  applyBootstrap,
  exportTimelineAsPNG,
  ensureVoiceDevicesLoaded,
});

void init();

