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

import { App } from '@modelcontextprotocol/ext-apps';
import {
  applyHostContext,
  applyTheme,
  createToastRegion,
  dismissKitTooltips,
  formatPathWithSlashBreaks,
  type FilePickerDialogHandle,
  type FilePickerMode,
  type FormModalHandle,
  type HostContextLike,
  type KitTooltipsHandle,
  type ResponsiveToolbarHandle,
  type SettingsDialogHandle,
  type ToastRegionHandle,
  type WorkspaceBindControlHandle,
  type Zone1FileActionsHandle,
} from '@danicat/mcp-app-kit-ui';
import {
  BootstrapPayload,
  DirEntry,
  EdgeStyle,
  NodeKind,
  Preferences,
  RecorderStatus,
  SettingsSnapshot,
  SkillBindings,
  SkillInfo,
  Story,
  StoryNode,
  StorySummary,
  VersionDetail,
  VersionMeta,
  WorkspaceInfo,
} from './types';
import { BranchPreview, Camera } from './canvas';

export type DrawerKind =
  | 'none'
  | 'stories'
  | 'versions'
  | 'picker'
  | 'inspector'
  | 'materialise'
  | 'url'
  | 'cluster'
  | 'branch'
  | 'research'
  | 'illustrate'
  | 'task'
  | 'skills';

export type PickerFilter = 'all' | 'image' | 'video';
export type PickerMode = 'file' | 'hero' | 'node-image' | 'open-story' | 'save-story' | 'export-png';

export const app = new App({ name: 'Ghostwriter', version: '0.3.2' }, {});
export const root = document.getElementById('app')!;

const MAX_UNDO = 60;
const MAX_PREVIEW_CACHE = 16;

export const state = {
  story: {
    version: 1,
    revision: 0,
    id: 'init',
    title: 'Untitled Story',
    slug: 'untitled-story',
    skillBindings: {},
    folderPath: '',
    updatedAt: '',
    timelines: [{ id: 'main', title: 'Sacred Timeline', forkT: 0, offsetY: 0, color: '#FDBA74' }],
    nodes: [],
    edges: [],
    clusters: [],
  } as Story,
  stories: [] as StorySummary[],
  availableSkills: [] as SkillInfo[],
  workspaceDir: '',
  workspaceBound: false,
  isScratch: true,
  scratchResourceUri: '',
  workspaceInfo: { scopeKey: '', label: 'Unbound scratchpad' } as WorkspaceInfo,
  preferences: { defaultFormat: 'short_story', snapToTimeline: true, showGrid: true, toolbarLayout: 'scroll', theme: 'system' } as Preferences,
  lastHostContext: null as HostContextLike | null,
  settingsSnapshot: null as SettingsSnapshot | null,
  recorder: { available: false, backend: 'none', detail: 'Checking…', recording: false } as RecorderStatus,

  camera: { x: -40, y: 10, scale: 0.78 } as Camera,
  selectedNodeId: null as string | null,
  selectedEdgeId: null as string | null,
  selectedTimelineId: null as string | null,
  selectedClusterId: null as string | null,
  draftNewNodeId: null as string | null,
  draftNewNodeDirty: false,
  draftNewNodeInit: null as { timelineId: string; x: number; y: number } | null,

  connectMode: false,
  connectStyle: 'solid' as EdgeStyle,
  connectFromId: null as string | null,
  branchMode: false,
  pointerWorld: null as { x: number; y: number } | null,
  hoverNodeId: null as string | null,
  branchPreview: null as BranchPreview | null,

  undoStack: [] as Story[],
  redoStack: [] as Story[],

  activeDrawer: 'none' as DrawerKind,
  pickerMode: 'file' as PickerMode,
  pickerReturnDrawer: 'none' as DrawerKind,
  pickerTargetId: '',
  pickerFilter: 'all' as PickerFilter,
  pickerDir: '',
  pickerParent: '',
  pickerEntries: [] as DirEntry[],
  illustrateStyle: 'diagram',
  illustrateAspect: '16:9',

  statusMsg: '',
  statusTimer: null as number | null,
  attachedSummary: '',
  recTimerHandle: null as number | null,
  recSeconds: 0,
  recordingNodeId: null as string | null,

  previewCache: new Map<string, string>(),
  materialiseFormat: 'short_story',
  materialiseCustom: '',
  materialiseInstructions: '',
  materialiseOutput: '',

  versions: [] as VersionMeta[],
  versionsLoading: false,
  versionsError: '',
  selectedVersionId: null as string | null,
  selectedVersionDetail: null as VersionDetail | null,
  versionInspectTab: 'draft' as 'draft' | 'ir' | 'timeline',
  versionDeleteConfirmId: null as string | null,

  hostCanMessage: false,
  hostCanContext: false,
  hostCanOpenLinks: false,
  connected: false,
  saveInFlight: false,
  syncInFlight: false,
  hasLoadedStory: false,
  voiceDevicesProbed: false,
  saveDebounce: null as number | null,

  deletedNodeIds: new Set<string>(),
  deletedEdgeIds: new Set<string>(),
  deletedTimelineIds: new Set<string>(),
  deletedClusterIds: new Set<string>(),

  toastRegion: null as ToastRegionHandle | null,
  kitTooltips: null as KitTooltipsHandle | null,
  workspaceBindControl: null as WorkspaceBindControlHandle<BootstrapPayload & { workspace: string }> | null,
  zone1FileActions: null as Zone1FileActionsHandle | null,
  filePickerDialog: null as FilePickerDialogHandle | null,
  responsiveToolbar: null as ResponsiveToolbarHandle | null,
  activeFormModal: null as FormModalHandle | null,
  settingsDialog: null as SettingsDialogHandle | null,
};

export interface UIHooks {
  renderAll: () => void;
  renderDrawer: () => void;
  renderCanvasOnly: () => void;
  persistStory: (immediate?: boolean, opts?: { replace?: boolean }) => void;
  addNodeToCanvas: (partial: Partial<StoryNode>, openInspector?: boolean) => StoryNode;
  openDirectoryPicker: (mode: PickerMode, startDir?: string, filter?: PickerFilter, targetId?: string, returnDrawer?: DrawerKind) => Promise<void>;
  openKitFilePicker: (mode: FilePickerMode) => Promise<void>;
  openSkillsModal: () => void;
  toggleRecordingForNode: (targetNodeId?: string) => Promise<void>;
  resolveDraftNewNode: (rerender?: boolean) => void;
  cancelDraftNewNode: (rerender?: boolean) => void;
  commitDraftNewNode: (silent?: boolean) => void;
  applyBootstrap: (payload: Partial<BootstrapPayload>) => void;
  exportTimelineAsPNG: (targetDir?: string) => Promise<void>;
  ensureVoiceDevicesLoaded: () => Promise<void>;
}

export const uiHooks: UIHooks = {
  renderAll: () => {},
  renderDrawer: () => {},
  renderCanvasOnly: () => {},
  persistStory: () => {},
  addNodeToCanvas: () => { throw new Error('addNodeToCanvas not wired'); },
  openDirectoryPicker: async () => {},
  openKitFilePicker: async () => {},
  openSkillsModal: () => {},
  toggleRecordingForNode: async () => {},
  resolveDraftNewNode: () => {},
  cancelDraftNewNode: () => {},
  commitDraftNewNode: () => {},
  applyBootstrap: () => {},
  exportTimelineAsPNG: async () => {},
  ensureVoiceDevicesLoaded: async () => {},
};

export function getPreviewCache(key: string): string | undefined {
  const val = state.previewCache.get(key);
  if (val !== undefined) {
    state.previewCache.delete(key);
    state.previewCache.set(key, val);
  }
  return val;
}

export function setPreviewCache(key: string, dataUri: string): void {
  state.previewCache.delete(key);
  state.previewCache.set(key, dataUri);
  while (state.previewCache.size > MAX_PREVIEW_CACHE) {
    const oldest = state.previewCache.keys().next().value;
    if (oldest !== undefined) state.previewCache.delete(oldest);
  }
}

export function genId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function cloneStory(s: Story): Story {
  return JSON.parse(JSON.stringify(s));
}

export function pushUndo(): void {
  state.undoStack.push(cloneStory(state.story));
  if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
  state.redoStack = [];
}

export function ensureToastRegion(): ToastRegionHandle {
  if (!state.toastRegion) {
    state.toastRegion = createToastRegion({ ariaLabel: 'Ghostwriter notifications' });
  }
  return state.toastRegion;
}

export function hideTooltip(): void {
  dismissKitTooltips();
}

export function showStatus(msg: string, duration = 2600): void {
  dismissKitTooltips();
  state.statusMsg = msg;
  if (state.statusTimer) window.clearTimeout(state.statusTimer);
  if (!msg) return;
  const lower = msg.toLowerCase();
  const tone = lower.includes('failed') || lower.includes('error') || lower.includes('could not')
    ? 'danger'
    : lower.includes('cannot') || lower.includes('warning')
      ? 'warning'
      : lower.includes('saved') || lower.includes('exported') || lower.includes('connected') || lower.includes('created') || lower.includes('added')
        ? 'success'
        : 'info';
  ensureToastRegion().show({
    id: 'gw-status',
    tone,
    message: msg,
    durationMs: duration,
  });
}

export function updateStatusBanner(): void {
  // Handled by Shadow-DOM top-layer ToastRegion (non-clipping).
}

/**
 * Remove host-injected inline CSS theme variables (`--color-*`) from `:root`
 * so explicit Light or Dark overrides are never overwritten by an opposite-theme host.
 */
export function clearHostInlineThemeVars(rootEl: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null): void {
  if (!rootEl) return;
  const toRemove: string[] = [];
  for (let i = 0; i < rootEl.style.length; i++) {
    const prop = rootEl.style.item(i);
    if (prop && prop.startsWith('--color-')) {
      toRemove.push(prop);
    }
  }
  for (const prop of toRemove) {
    rootEl.style.removeProperty(prop);
  }
}

/**
 * Apply the user's effective Theme preference (`system` | `light` | `dark`).
 * Host CSS variables are applied ONLY in `system` mode; explicit `light` or
 * `dark` overrides strip any prior host inline `--color-*` tokens.
 */
export function applyEffectiveTheme(): void {
  const pref = state.preferences.theme || 'system';
  if (pref === 'light' || pref === 'dark') {
    clearHostInlineThemeVars();
    applyTheme(pref);
    return;
  }
  if (state.lastHostContext) {
    applyHostContext(state.lastHostContext);
    return;
  }
  clearHostInlineThemeVars();
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    applyTheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  } else {
    applyTheme('light');
  }
}

export async function callTool<T = any>(name: string, args: Record<string, any> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const errText = res.content?.map((c: any) => c.text || '').join(' ') || `${name} failed`;
    throw new Error(errText);
  }
  return (res.structuredContent ?? {}) as T;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function formatPathHtml(rawPath: string): string {
  return formatPathWithSlashBreaks(rawPath).outerHTML;
}

export function buildMicOptionsHtml(savedMicId: string): string {
  const devices = state.recorder.devices || [];
  const defaultDev = devices.find((d) => d.isDefault);
  const effectiveSaved = savedMicId && defaultDev && savedMicId === defaultDev.id ? '' : savedMicId;
  const savedMissing = Boolean(effectiveSaved && !devices.some((d) => d.id === effectiveSaved));
  const defaultLabel = defaultDev ? `System Default (${defaultDev.name})` : 'System Default';
  const nonDefaultDevices = devices.filter((d) => !d.isDefault);
  return [
    `<option value="" ${effectiveSaved === '' ? 'selected' : ''}>${escapeHtml(defaultLabel)}</option>`,
    ...nonDefaultDevices.map((d) => `<option value="${escapeHtml(d.id)}" ${d.id === effectiveSaved ? 'selected' : ''}>${escapeHtml(d.name)}</option>`),
    ...(savedMissing ? [`<option value="${escapeHtml(effectiveSaved)}" selected>Saved microphone (disconnected)</option>`] : []),
  ].join('');
}

export function nextClusterName(): string {
  const existing = new Set(state.story.clusters.map((c) => c.title.toLowerCase()));
  let n = state.story.clusters.length + 1;
  while (existing.has(`cluster ${n}`)) n++;
  return `Cluster ${n}`;
}

export function nextBranchName(): string {
  const branchCount = state.story.timelines.filter((t) => t.id !== 'main').length;
  const existing = new Set(state.story.timelines.map((t) => t.title.toLowerCase()));
  let n = branchCount + 1;
  while (existing.has(`branch ${n}`)) n++;
  return `Branch ${n}`;
}

export function avoidNodeCollisionLocal(x: number, y: number): { x: number; y: number } {
  const minDX = 90;
  const minDY = 64;
  let cx = x;
  let cy = y;
  for (let attempt = 0; attempt < 24; attempt++) {
    const hits = state.story.nodes.some((n) => Math.abs(n.x - cx) < minDX && Math.abs(n.y - cy) < minDY);
    if (!hits) return { x: cx, y: cy };
    cx += 60;
    cy += attempt % 2 === 0 ? 48 : -48;
  }
  return { x: cx, y: cy };
}

export function ensureSkillBindings(): SkillBindings {
  if (!state.story.skillBindings) state.story.skillBindings = {};
  if (!state.story.skillBindings.preActivate) state.story.skillBindings.preActivate = [];
  if (!state.story.skillBindings.byCardType) state.story.skillBindings.byCardType = {};
  if (!state.story.skillBindings.review) state.story.skillBindings.review = [];
  return state.story.skillBindings;
}

export function storySkills(): string[] {
  const b = ensureSkillBindings();
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (list?: string[]) => {
    for (const s of list || []) {
      const clean = s.trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  };
  add(b.preActivate);
  for (const kind of ['note', 'voice', 'image', 'video', 'file', 'url', 'research', 'task', 'version'] as NodeKind[]) {
    add(b.byCardType?.[kind]);
  }
  add(b.review);
  return out;
}

export function matchesPickerFilter(ent: DirEntry): boolean {
  if (ent.isDir) return true;
  if (state.pickerFilter === 'all') return true;
  const ext = ent.name.toLowerCase().split('.').pop() || '';
  if (state.pickerFilter === 'image') return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext);
  if (state.pickerFilter === 'video') return ['mp4', 'mov', 'webm', 'm4v', 'mkv'].includes(ext);
  return true;
}

export function defaultCoverMeta(format: string, isMain: boolean): { role: string; aspect: string } {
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
