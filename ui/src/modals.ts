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

import {
  createFilePickerDialog,
  createFolderSwitcher,
  createFormModal,
  createSettingsDialog,
  createToolbarLayoutSetting,
  createZone1FileActions,
  dismissKitTooltips,
  getDefaultModalStack,
  renderWorkspaceOverrideIndicator,
  type FilePickerDialogHandle,
  type FilePickerEntry,
  type FilePickerMode,
  type FolderState,
  type FolderSwitcherHandle,
  type FormModalHandle,
  type SettingsDialogHandle,
  type SettingsScope,
  type ThemePreference,
  type ToolbarLayout,
  type Zone1FileActionsHandle,
} from '@danicat/mcp-app-kit-ui';
import { createFilterCombobox } from './combobox';
import {
  BootstrapPayload,
  DirEntry,
  NodeKind,
  Preferences,
  RecorderStatus,
  SettingsSnapshot,
  SkillBindings,
  SkillInfo,
  StoryCluster,
  Timeline,
} from './types';
import { icons } from './icons';
import {
  applyEffectiveTheme,
  buildClusterOptionsList,
  buildMicOptionsList,
  buildTimelineOptionsList,
  callTool,
  ensureSkillBindings,
  escapeHtml,
  formatPathHtml,
  genId,
  nextBranchName,
  nextClusterName,
  normalizeUrl,
  pushUndo,
  showStatus,
  state,
  storySkills,
  uiHooks,
} from './state';
import {
  triggerIllustrateForNode,
  triggerResearchForNode,
  triggerTaskForNode,
} from './handoff';

function folderStateFromState(): FolderState | null {
  if (!state.workspaceBound || !state.workspaceDir) return null;
  const repoName = state.workspaceInfo.mainRepo
    ? state.workspaceInfo.mainRepo.split(/[\\/]/).filter(Boolean).pop()
    : state.workspaceDir.split(/[\\/]/).filter(Boolean).pop();
  return {
    path: state.workspaceDir,
    homeDir: state.homeDir || undefined,
    label: repoName || state.workspaceInfo.label || undefined,
    worktree: {
      kind: state.workspaceInfo.isWorktree ? 'linked' : (state.workspaceInfo.branch ? 'primary' : 'none'),
      repoName: repoName || undefined,
      branch: state.workspaceInfo.branch || undefined,
    },
  };
}

function ensureFolderBrowserDialog(): FilePickerDialogHandle {
  if (state.folderBrowserDialog) return state.folderBrowserDialog;
  state.folderBrowserDialog = createFilePickerDialog({
    mode: 'folder',
    title: 'Select Project Folder',
    workspaceBound: false,
    modalStack: getDefaultModalStack(),
    autoCloseOnConfirm: true,
    listDirectory: async (dirPath) => {
      const res = await callTool<{ dir: string; parent: string; entries: DirEntry[] }>('app_browse_dir', {
        dir: dirPath || state.workspaceDir || state.homeDir || '',
        scope: 'home',
      });
      const entries: FilePickerEntry[] = (res.entries || [])
        .filter((e) => e.isDir)
        .map((e) => ({
          name: e.name,
          path: e.path,
          kind: 'directory',
          size: e.size,
        }));
      return {
        currentDir: res.dir,
        parentDir: res.parent || null,
        rootLabel: 'Home ($HOME)',
        entries,
      };
    },
    onConfirm: async (targetPath, meta) => {
      const pickedDir = targetPath || meta.dir;
      const res = await callTool<BootstrapPayload>('app_select_folder', { path: pickedDir });
      uiHooks.applyBootstrap(res);
      showStatus(`Opened folder ${state.workspaceInfo.label}.`, 2600, 'success');
      return { savedPath: state.workspaceDir || pickedDir };
    },
  });
  return state.folderBrowserDialog;
}

export function ensureFolderSwitcher(): FolderSwitcherHandle {
  if (state.folderSwitcher) return state.folderSwitcher;
  state.folderSwitcher = createFolderSwitcher({
    initialFolder: folderStateFromState(),
    homeDir: state.homeDir || undefined,
    placeholder: 'Select folder',
    ariaLabel: 'Switch project folder',
    storageKey: 'ghostwriter:recent-folders',
    onSelectFolder: async (folderPath) => {
      const res = await callTool<BootstrapPayload>('app_select_folder', { path: folderPath });
      uiHooks.applyBootstrap(res);
      showStatus(`Opened folder ${state.workspaceInfo.label}.`, 2600, 'success');
      return folderStateFromState() || { path: folderPath, homeDir: state.homeDir || undefined };
    },
    onBrowse: async () => {
      dismissKitTooltips();
      const dlg = ensureFolderBrowserDialog();
      await dlg.open({
        mode: 'folder',
        initialDir: state.workspaceDir || state.homeDir || null,
        title: 'Select Project Folder',
      });
      return null;
    },
  });
  return state.folderSwitcher;
}

export function syncFolderSwitcherState(): void {
  const switcher = ensureFolderSwitcher();
  switcher.setFolder(folderStateFromState(), { recordRecent: Boolean(state.workspaceBound && state.workspaceDir) });
}

export function ensureZone1FileActions(): Zone1FileActionsHandle {
  if (state.zone1FileActions) return state.zone1FileActions;
  state.zone1FileActions = createZone1FileActions({
    onOpen: () => void openKitFilePicker('open'),
    onSave: () => void openKitFilePicker('save'),
    shortcuts: { open: '⌘O', save: '⌘S' },
  });
  return state.zone1FileActions;
}

export function ensureFilePickerDialog(): FilePickerDialogHandle {
  if (state.filePickerDialog) return state.filePickerDialog;
  state.filePickerDialog = createFilePickerDialog({
    workspaceBound: state.workspaceBound,
    workspaceLabel: state.workspaceInfo.label || state.workspaceDir || undefined,
    modalStack: getDefaultModalStack(),
    autoCloseOnConfirm: true,
    listDirectory: async (dirPath) => {
      const res = await callTool<{ dir: string; parent: string; entries: DirEntry[] }>('app_browse_dir', {
        dir: dirPath || state.workspaceDir || '',
      });
      const entries: FilePickerEntry[] = (res.entries || [])
        .filter((e) => e.isDir)
        .map((e) => ({
          name: e.name,
          path: e.path,
          kind: e.isStory ? 'file' : 'directory',
          size: e.size,
        }));
      return {
        currentDir: res.dir,
        parentDir: res.parent || null,
        rootLabel: state.workspaceBound ? (state.workspaceInfo.label || 'Workspace') : 'Home ($HOME)',
        entries,
      };
    },
    onConfirm: async (targetPath, meta) => {
      if (meta.mode === 'open') {
        const res = await callTool<BootstrapPayload>('app_load_story', { storyDir: targetPath });
        state.activeDrawer = 'none';
        uiHooks.applyBootstrap(res);
        showStatus(`Opened "${res.story?.title || targetPath}".`, 3500, 'success');
        return { savedPath: res.story?.folderPath || targetPath };
      }
      if (meta.mode === 'save') {
        const res = await callTool<BootstrapPayload & { savedPath?: string }>('app_save_story_as', {
          story: state.story,
          targetDir: meta.dir,
        });
        state.activeDrawer = 'none';
        uiHooks.applyBootstrap(res);
        const saved = res.savedPath || state.story.folderPath;
        showStatus(`Saved story to ${saved}`, 5500, 'success');
        return { savedPath: saved };
      }
      await uiHooks.exportTimelineAsPNG(meta.dir);
      return { savedPath: meta.dir };
    },
  });
  return state.filePickerDialog;
}

export async function openKitFilePicker(mode: FilePickerMode): Promise<void> {
  dismissKitTooltips();
  const dlg = ensureFilePickerDialog();
  dlg.setWorkspaceBound(state.workspaceBound, state.workspaceInfo.label || state.workspaceDir || undefined);
  const slug = (state.story.slug || 'story').replace(/[^a-z0-9-_]+/gi, '-');
  await dlg.open({
    mode,
    initialDir: state.workspaceDir || null,
    defaultFileName: mode === 'export' ? `${slug}-timeline.png` : `${slug}.ghostwriter`,
    title: mode === 'open'
      ? 'Open Story Bundle (*.ghostwriter)'
      : mode === 'save'
        ? 'Save Story Copy As…'
        : 'Export Timeline PNG To…',
  });
}

export function openFormModalHelper(opts: Parameters<typeof createFormModal>[0]): FormModalHandle {
  dismissKitTooltips();
  state.activeFormModal?.destroy();
  const modal = createFormModal({
    ...opts,
    stack: getDefaultModalStack(),
    onClose: () => {
      opts.onClose?.();
    },
  });
  state.activeFormModal = modal;
  return modal;
}

export function openResearchModal(): void {
  const modal = openFormModalHelper({
    title: 'Add Research Topic',
    mode: 'add',
    runImmediately: {
      label: 'Run immediately',
      hint: 'Dispatch research to Host AI right away instead of queuing on canvas.',
      defaultChecked: false,
    },
    onSubmit: ({ runImmediately }) => {
      const title = (modal.body.querySelector('#res-topic') as HTMLInputElement | null)?.value.trim() || '';
      if (!title) throw new Error('Enter a research topic first.');
      const body = (modal.body.querySelector('#res-notes') as HTMLTextAreaElement | null)?.value.trim() || '';
      const timelineId = (modal.body.querySelector('#res-timeline') as HTMLSelectElement | null)?.value ?? 'main';
      const clusterId = (modal.body.querySelector('#res-cluster') as HTMLSelectElement | null)?.value || '';
      const node = uiHooks.addNodeToCanvas({ kind: 'research', title, body, timelineId, clusterId });
      if (runImmediately && node) void triggerResearchForNode(node);
    },
  });
  modal.body.innerHTML = `
    <div class="field"><label>Topic or Question</label><input id="res-topic" type="text" placeholder="e.g. MCP Apps CSP sandbox limitations"/></div>
    <div class="field"><label>Focus / Sources to Look For (optional)</label><textarea id="res-notes" placeholder="Official specs, benchmarks, examples, or opposing views…"></textarea></div>
    <div class="field"><label>Attach to Timeline</label><div id="res-timeline-slot"></div></div>
    ${state.story.clusters.length > 0 ? `<div class="field"><label>Cluster (optional)</label><div id="res-cluster-slot"></div></div>` : ''}
  `;
  modal.body.querySelector('#res-timeline-slot')?.appendChild(
    createFilterCombobox({ id: 'res-timeline', options: buildTimelineOptionsList(), value: 'main', ariaLabel: 'Attach to Timeline' }).element,
  );
  modal.body.querySelector('#res-cluster-slot')?.appendChild(
    createFilterCombobox({ id: 'res-cluster', options: buildClusterOptionsList(), value: '', ariaLabel: 'Cluster' }).element,
  );
  modal.open();
}

export function openImageModal(): void {
  let imageTab: 'import' | 'generate' = 'import';
  const styles = [['diagram', 'Diagram'], ['architecture', 'Architecture'], ['illustration', 'Illustration'], ['infographic', 'Infographic'], ['sketch', 'Sketch']];
  const aspects = ['16:9', '4:3', '1:1', '3:2', '9:16'];
  const modal = openFormModalHelper({
    title: 'Add Image',
    mode: 'add',
    runImmediately: {
      label: 'Run immediately (Generate tab only)',
      hint: 'Generate image with Host AI right away instead of queuing on canvas.',
      defaultChecked: false,
    },
    onSubmit: ({ runImmediately }) => {
      if (imageTab === 'import') {
        const rawUrl = (modal.body.querySelector('#img-import-url') as HTMLInputElement | null)?.value.trim() || '';
        if (!rawUrl) throw new Error('Choose a local image file or paste an image URL.');
        const url = normalizeUrl(rawUrl);
        const title = (modal.body.querySelector('#img-import-title') as HTMLInputElement | null)?.value.trim() || 'Image';
        uiHooks.addNodeToCanvas({ kind: 'image', title, url });
        return;
      }
      const title = (modal.body.querySelector('#ill-title') as HTMLInputElement | null)?.value.trim() || '';
      if (!title) throw new Error('Enter an image or diagram title first.');
      const body = (modal.body.querySelector('#ill-brief') as HTMLTextAreaElement | null)?.value.trim() || '';
      const timelineId = (modal.body.querySelector('#ill-timeline') as HTMLSelectElement | null)?.value ?? 'main';
      const clusterId = (modal.body.querySelector('#ill-cluster') as HTMLSelectElement | null)?.value || '';
      const node = uiHooks.addNodeToCanvas({
        kind: 'image',
        title,
        body,
        timelineId,
        clusterId,
        tags: ['nano-banana-3', state.illustrateStyle, `aspect:${state.illustrateAspect}`],
      });
      if (runImmediately && node) void triggerIllustrateForNode(node);
    },
  });

  const renderImageTabs = () => {
    modal.body.innerHTML = `
      <div class="row" style="gap:6px;margin-bottom:8px">
        <button type="button" class="skill-chip ${imageTab === 'import' ? 'active' : ''}" id="img-tab-import" style="flex:1">Import File / URL</button>
        <button type="button" class="skill-chip ${imageTab === 'generate' ? 'active' : ''}" id="img-tab-generate" style="flex:1">Generate with Host AI</button>
      </div>
      ${imageTab === 'import' ? `
        <div class="field">
          <button type="button" class="btn-secondary" id="img-browse-local" style="width:100%">${icons.folder(14)}<span>Browse Local Image File…</span></button>
        </div>
        <div class="field"><label>Or Paste Image URL</label><input id="img-import-url" type="url" placeholder="https://…"/></div>
        <div class="field"><label>Title (optional)</label><input id="img-import-title" type="text" placeholder="e.g. Architecture Diagram"/></div>
      ` : `
        <div class="field"><label>Title</label><input id="ill-title" type="text" placeholder="e.g. MCP Apps Security Layers Diagram"/></div>
        <div class="field"><label>Visual Type</label><select id="ill-style-sel">${styles.map(([id, label]) => `<option value="${id}" ${state.illustrateStyle === id ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
        <div class="field"><label>Aspect Ratio</label><select id="ill-aspect-sel">${aspects.map((ar) => `<option value="${ar}" ${state.illustrateAspect === ar ? 'selected' : ''}>${ar}</option>`).join('')}</select></div>
        <div class="field"><label>Visual Brief / Prompt</label><textarea id="ill-brief" placeholder="Describe the boxes, flow, metaphor, palette, or mood…"></textarea></div>
        <div class="field"><label>Attach to Timeline</label><div id="ill-timeline-slot"></div></div>
        ${state.story.clusters.length > 0 ? `<div class="field"><label>Cluster (optional)</label><div id="ill-cluster-slot"></div></div>` : ''}
      `}
    `;
    modal.body.querySelector('#ill-timeline-slot')?.appendChild(
      createFilterCombobox({ id: 'ill-timeline', options: buildTimelineOptionsList(), value: 'main', ariaLabel: 'Attach to Timeline' }).element,
    );
    modal.body.querySelector('#ill-cluster-slot')?.appendChild(
      createFilterCombobox({ id: 'ill-cluster', options: buildClusterOptionsList(), value: '', ariaLabel: 'Cluster' }).element,
    );
    modal.body.querySelector('#img-tab-import')?.addEventListener('click', () => { imageTab = 'import'; renderImageTabs(); });
    modal.body.querySelector('#img-tab-generate')?.addEventListener('click', () => { imageTab = 'generate'; renderImageTabs(); });
    modal.body.querySelector('#img-browse-local')?.addEventListener('click', () => {
      modal.close();
      void uiHooks.openDirectoryPicker('file', state.workspaceDir, 'image');
    });
    modal.body.querySelector('#ill-style-sel')?.addEventListener('change', (e) => { state.illustrateStyle = (e.target as HTMLSelectElement).value || 'diagram'; });
    modal.body.querySelector('#ill-aspect-sel')?.addEventListener('change', (e) => { state.illustrateAspect = (e.target as HTMLSelectElement).value || '16:9'; });
  };

  renderImageTabs();
  modal.open();
}

export function openSkillsModal(): void {
  if (state.availableSkills.length === 0) {
    void callTool<{ skills: SkillInfo[] }>('app_list_skills', { workspace: state.workspaceDir || '' })
      .then((res) => {
        if (res?.skills) state.availableSkills = res.skills;
        renderSkillsBody();
      })
      .catch(() => {});
  }
  const b = ensureSkillBindings();
  const draft: SkillBindings = {
    preActivate: [...(b.preActivate || [])],
    byCardType: JSON.parse(JSON.stringify(b.byCardType || {})),
    review: [...(b.review || [])],
  };
  let activeCardKind: NodeKind = 'note';
  const cardKinds: Array<[NodeKind, string]> = [
    ['note', 'Note'], ['voice', 'Voice'], ['image', 'Image'], ['video', 'Video'],
    ['file', 'File'], ['url', 'URL'], ['research', 'Research'], ['task', 'Task'],
  ];

  const modal = openFormModalHelper({
    title: 'Setup Skills',
    mode: 'edit',
    submitLabel: 'Save',
    onSubmit: () => {
      pushUndo();
      state.story.skillBindings = draft;
      uiHooks.persistStory(true);
      uiHooks.renderAll();
      showStatus(`Saved ${storySkills().length} skill binding(s).`, 2600, 'success');
    },
  });

  const toggleIn = (arr: string[], name: string) => {
    const idx = arr.indexOf(name);
    if (idx >= 0) arr.splice(idx, 1);
    else arr.push(name);
    modal.setDirty(true);
    renderSkillsBody();
  };

  const renderSection = (sectionId: string, label: string, hint: string, selected: string[]) => {
    const names = Array.from(new Set([...state.availableSkills.map((s) => s.name), ...selected]));
    return `
      <div class="field" style="margin-bottom:10px">
        <label>${label} (${selected.length})</label>
        <div style="font-size:11px;color:var(--ui-text-muted);margin-bottom:4px">${hint}</div>
        <div class="skill-chip-list">
          ${names.map((name) => `<button type="button" class="skill-chip ${selected.includes(name) ? 'active' : ''}" data-sk-sec="${sectionId}" data-sk-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join('') || '<span style="font-size:11px;color:var(--ui-text-muted)">No installed skills found.</span>'}
        </div>
      </div>
    `;
  };

  const renderSkillsBody = () => {
    const cardList = draft.byCardType?.[activeCardKind] || [];
    modal.body.innerHTML = `
      ${renderSection('pre', 'Pre-activation', 'Loaded once before reading any cards.', draft.preActivate || [])}
      <div class="field" style="margin-bottom:10px">
        <label>By Card Type</label>
        <div style="font-size:11px;color:var(--ui-text-muted);margin-bottom:4px">Activated when processing cards of the selected kind.</div>
        <div id="sk-card-kind-slot" style="margin-bottom:6px"></div>
        <div class="skill-chip-list">
          ${Array.from(new Set([...state.availableSkills.map((s) => s.name), ...cardList])).map((name) => `<button type="button" class="skill-chip ${cardList.includes(name) ? 'active' : ''}" data-sk-sec="card" data-sk-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join('') || '<span style="font-size:11px;color:var(--ui-text-muted)">No installed skills found.</span>'}
        </div>
      </div>
      ${renderSection('review', 'Review', 'Run after all cards are drafted (Phase 3 review).', draft.review || [])}
    `;
    modal.body.querySelector('#sk-card-kind-slot')?.appendChild(
      createFilterCombobox({
        id: 'sk-card-kind',
        ariaLabel: 'Card type',
        value: activeCardKind,
        options: cardKinds.map(([k, lbl]) => {
          const cnt = draft.byCardType?.[k]?.length || 0;
          return { value: k, label: `${lbl}${cnt > 0 ? ` (${cnt})` : ''}` };
        }),
        onChange: (val) => {
          activeCardKind = (val as NodeKind) || 'note';
          renderSkillsBody();
        },
      }).element,
    );
    modal.body.querySelectorAll('[data-sk-sec]').forEach((el) => {
      el.addEventListener('click', () => {
        const sec = (el as HTMLElement).dataset.skSec!;
        const name = (el as HTMLElement).dataset.skName!;
        if (sec === 'pre') {
          if (!draft.preActivate) draft.preActivate = [];
          toggleIn(draft.preActivate, name);
        } else if (sec === 'review') {
          if (!draft.review) draft.review = [];
          toggleIn(draft.review, name);
        } else {
          if (!draft.byCardType) draft.byCardType = {};
          if (!draft.byCardType[activeCardKind]) draft.byCardType[activeCardKind] = [];
          toggleIn(draft.byCardType[activeCardKind]!, name);
        }
      });
    });
  };

  renderSkillsBody();
  modal.open();
}

export function openTaskModal(): void {
  const modal = openFormModalHelper({
    title: 'Add Agent Task Card',
    mode: 'add',
    runImmediately: {
      label: 'Run immediately',
      hint: 'Otherwise queued on canvas for Materialise.',
      defaultChecked: false,
    },
    onSubmit: ({ runImmediately }) => {
      const title = (modal.body.querySelector('#task-title') as HTMLInputElement | null)?.value.trim() || '';
      if (!title) throw new Error('Enter a task title first.');
      const body = (modal.body.querySelector('#task-body') as HTMLTextAreaElement | null)?.value.trim() || '';
      const timelineId = (modal.body.querySelector('#task-timeline') as HTMLSelectElement | null)?.value ?? 'main';
      const clusterId = (modal.body.querySelector('#task-cluster') as HTMLSelectElement | null)?.value || '';
      const node = uiHooks.addNodeToCanvas({ kind: 'task', title, body, timelineId, clusterId });
      if (runImmediately && node) {
        void triggerTaskForNode(node);
      } else if (node) {
        showStatus('Task card added to canvas.', 2600, 'success');
      }
    },
  });
  modal.body.innerHTML = `
    <div class="field"><label>Task Title</label><input id="task-title" type="text" placeholder="e.g. Summarise group into one card"/></div>
    <div class="field"><label>Instructions for Host AI</label><textarea id="task-body" rows="4" placeholder="e.g. Summarise all cards in this cluster and replace them with one concise card…"></textarea></div>
    <div class="field"><label>Attach to Timeline</label><div id="task-timeline-slot"></div></div>
    ${state.story.clusters.length > 0 ? `<div class="field"><label>Target Cluster (optional)</label><div id="task-cluster-slot"></div></div>` : ''}
  `;
  modal.body.querySelector('#task-timeline-slot')?.appendChild(
    createFilterCombobox({ id: 'task-timeline', options: buildTimelineOptionsList(), value: 'main', ariaLabel: 'Attach to Timeline' }).element,
  );
  modal.body.querySelector('#task-cluster-slot')?.appendChild(
    createFilterCombobox({ id: 'task-cluster', options: buildClusterOptionsList(), value: '', ariaLabel: 'Target Cluster' }).element,
  );
  modal.open();
}

export function openUrlModal(): void {
  const modal = openFormModalHelper({
    title: 'Attach URL Reference',
    mode: 'add',
    onSubmit: () => {
      const rawUrl = (modal.body.querySelector('#url-href') as HTMLInputElement | null)?.value.trim() || '';
      if (!rawUrl) throw new Error('Enter a URL first.');
      const url = normalizeUrl(rawUrl);
      const title = (modal.body.querySelector('#url-title') as HTMLInputElement | null)?.value.trim() || rawUrl;
      const body = (modal.body.querySelector('#url-body') as HTMLTextAreaElement | null)?.value.trim() || '';
      uiHooks.addNodeToCanvas({ kind: 'url', title, url, body });
    },
  });
  modal.body.innerHTML = `
    <div class="field"><label>Title</label><input id="url-title" type="text" placeholder="e.g. Research article, reference video"/></div>
    <div class="field"><label>URL</label><input id="url-href" type="url" placeholder="https://…"/></div>
    <div class="field"><label>Notes (optional)</label><textarea id="url-body" placeholder="Why this link matters to the story…"></textarea></div>
  `;
  modal.open();
}

export function openBranchModal(): void {
  const defaultTitle = nextBranchName();
  const modal = openFormModalHelper({
    title: 'Add Timeline Branch',
    mode: 'add',
    onSubmit: () => {
      pushUndo();
      const title = (modal.body.querySelector('#br-title') as HTMLInputElement | null)?.value.trim() || defaultTitle;
      const forkT = Number((modal.body.querySelector('#br-fork') as HTMLInputElement | null)?.value) || 35;
      const narrative = (modal.body.querySelector('#br-narrative') as HTMLTextAreaElement | null)?.value.trim() || '';
      const palette = ['#86EFAC', '#C7D2FE', '#FDA4AF', '#FEF08A', '#99F6E4'];
      const branchIdx = state.story.timelines.filter((t) => t.id !== 'main').length;
      const sign = branchIdx % 2 === 0 ? -1 : 1;
      const offsetY = sign * (145 + Math.floor(branchIdx / 2) * 110);
      const tl: Timeline = { id: genId('tl'), title, narrative, parentId: 'main', forkT, offsetY, color: palette[branchIdx % palette.length] };
      state.story.timelines.push(tl);
      state.selectedTimelineId = tl.id;
      state.selectedNodeId = null;
      state.selectedEdgeId = null;
      state.selectedClusterId = null;
      uiHooks.persistStory(true);
      uiHooks.renderAll();
      showStatus(`Added branch "${title}".`, 2600, 'success');
    },
  });
  modal.body.innerHTML = `
    <div class="field"><label>Branch Title</label><input id="br-title" type="text" value="${escapeHtml(defaultTitle)}"/></div>
    <div class="field"><label>Fork Point (<span id="br-fork-val">35</span>%)</label><input id="br-fork" type="range" min="5" max="90" value="35"/></div>
    <div class="field"><label>Narrative Arc (optional)</label><textarea id="br-narrative" placeholder="Describe how this branch or subplot weaves into the Sacred Timeline…"></textarea></div>
  `;
  modal.body.querySelector('#br-fork')?.addEventListener('input', (e) => {
    const lbl = modal.body.querySelector('#br-fork-val');
    if (lbl) lbl.textContent = (e.target as HTMLInputElement).value;
  });
  modal.open();
}

export function openClusterModal(): void {
  const defaultTitle = nextClusterName();
  const modal = openFormModalHelper({
    title: 'New Cluster Group',
    mode: 'add',
    onSubmit: () => {
      pushUndo();
      const title = (modal.body.querySelector('#cl-title') as HTMLInputElement | null)?.value.trim() || defaultTitle;
      const color = (modal.body.querySelector('#cl-color') as HTMLSelectElement | null)?.value || '#C7D2FE';
      const timelineId = (modal.body.querySelector('#cl-timeline') as HTMLSelectElement | null)?.value || '';
      const cl: StoryCluster = { id: genId('cluster'), title, color, timelineId, timelineT: timelineId ? 50 : undefined };
      state.story.clusters.push(cl);
      if (state.selectedNodeId) {
        const n = state.story.nodes.find((x) => x.id === state.selectedNodeId);
        if (n) n.clusterId = cl.id;
      }
      uiHooks.persistStory(true);
      uiHooks.renderAll();
      showStatus(`Created cluster "${title}".`, 2600, 'success');
    },
  });
  modal.body.innerHTML = `
    <div class="field"><label>Cluster Name</label><input id="cl-title" type="text" value="${escapeHtml(defaultTitle)}" placeholder="e.g. Characters, Patterns, Act II"/></div>
    <div class="field"><label>Accent Color</label><select id="cl-color">
      <option value="#C7D2FE">Periwinkle</option><option value="#86EFAC">Pistachio</option>
      <option value="#FDA4AF">Strawberry</option><option value="#FEF08A">Lemon</option><option value="#FDBA74">Apricot</option>
    </select></div>
    <div class="field"><label>Timeline Anchor (optional)</label><div id="cl-timeline-slot"></div></div>
  `;
  modal.body.querySelector('#cl-timeline-slot')?.appendChild(
    createFilterCombobox({ id: 'cl-timeline', options: buildTimelineOptionsList({ floatingFirst: true }), value: '', ariaLabel: 'Timeline Anchor' }).element,
  );
  modal.open();
}

let pendingDraft: Partial<Preferences> = {};

function clearPendingSettingsDraft(): void {
  pendingDraft = {};
}

function hasPendingSettingsDraft(): boolean {
  return Object.keys(pendingDraft).length > 0;
}

function hasPendingThemePreview(): boolean {
  return pendingDraft.theme !== undefined;
}

function applyCommittedPreferences(reapplyTheme = true): void {
  if (state.preferences.defaultFormat) state.materialiseFormat = state.preferences.defaultFormat;
  if (reapplyTheme) applyEffectiveTheme();
  state.responsiveToolbar?.setLayout(state.preferences.toolbarLayout === 'wrap' ? 'wrap' : 'scroll');
  uiHooks.renderCanvasOnly();
}

function stageScopedSetting<K extends keyof Preferences>(
  scope: SettingsScope,
  key: K,
  value: Preferences[K],
  fallback: Preferences[K],
): void {
  const committed = getScopedPref(scope, key, fallback);
  if (value === committed) {
    delete pendingDraft[key];
  } else {
    pendingDraft[key] = value;
  }
  const dlg = ensureSettingsDialog();
  dlg.setError(null);
  dlg.setDirty(hasPendingSettingsDraft());
}

function getDraftPref<T extends Preferences[keyof Preferences]>(
  scope: SettingsScope,
  key: keyof Preferences,
  fallback: T,
): T {
  const pending = pendingDraft[key];
  if (pending !== undefined) return pending as T;
  return getScopedPref<T>(scope, key, fallback);
}

async function commitPendingSettings(): Promise<void> {
  const dlg = ensureSettingsDialog();
  const scope = dlg.getScope();
  if (!hasPendingSettingsDraft()) return;
  const patch = { ...pendingDraft };
  const res = await callTool<{ settings: SettingsSnapshot | null; preferences: Preferences }>('app_save_settings', {
    scope,
    workspace: state.workspaceDir || '',
    patch,
  });
  if (res?.settings) state.settingsSnapshot = res.settings;
  if (res?.preferences) {
    state.preferences = res.preferences;
  } else {
    state.preferences = { ...state.preferences, ...patch };
  }
  clearPendingSettingsDraft();
  applyCommittedPreferences(true);
  showStatus('Settings saved.', 2000, 'success');
}

export function ensureSettingsDialog(): SettingsDialogHandle {
  if (state.settingsDialog) return state.settingsDialog;
  state.settingsDialog = createSettingsDialog({
    title: 'Ghostwriter Settings',
    bindShortcut: true,
    transactional: true,
    scopes: {
      workspaceBound: state.workspaceBound,
      workspaceLabel: state.workspaceInfo.label || state.workspaceDir || undefined,
      initialScope: 'global',
      onScopeChange: () => {
        clearPendingSettingsDraft();
        renderSettingsBody();
      },
    },
    themePreview: {
      getCurrent: () => (state.preferences.theme as ThemePreference) || 'system',
      apply: (pref) => {
        applyEffectiveTheme(pref);
      },
    },
    onOpen: () => {
      clearPendingSettingsDraft();
      renderSettingsBody();
      void refreshSettingsAndRecorder();
    },
    onClose: () => {
      clearPendingSettingsDraft();
      applyEffectiveTheme();
    },
    onSave: async () => {
      await commitPendingSettings();
    },
    onDiscard: () => {
      clearPendingSettingsDraft();
    },
  });
  return state.settingsDialog;
}

export async function refreshSettingsAndRecorder(): Promise<void> {
  try {
    const [recRes, setRes] = await Promise.all([
      callTool<{ recorder: RecorderStatus }>('app_record_status', {}).catch(() => null),
      callTool<{ settings: SettingsSnapshot | null; preferences: Preferences }>('app_get_settings', {
        workspace: state.workspaceDir || '',
      }).catch(() => null),
    ]);
    if (recRes?.recorder) state.recorder = recRes.recorder;
    if (setRes?.settings) state.settingsSnapshot = setRes.settings;
    if (setRes?.preferences) {
      state.preferences = setRes.preferences;
      applyCommittedPreferences(!hasPendingThemePreview());
    }
  } finally {
    renderSettingsBody();
  }
}

function getScopedPref<T>(scope: SettingsScope, key: keyof Preferences, fallback: T): T {
  const snap = state.settingsSnapshot;
  if (!snap) {
    const val = (state.preferences as any)[key];
    return (val !== undefined ? val : fallback) as T;
  }
  if (scope === 'workspace' && snap.workspace_bound) {
    if (snap.workspace && key in snap.workspace && snap.workspace[key] !== undefined) {
      return snap.workspace[key] as T;
    }
  }
  if (snap.global && key in snap.global && snap.global[key] !== undefined) {
    return snap.global[key] as T;
  }
  if (snap.defaults && key in snap.defaults && snap.defaults[key] !== undefined) {
    return snap.defaults[key] as T;
  }
  return fallback;
}

function isKeyOverridden(key: string): boolean {
  return Boolean(state.settingsSnapshot?.workspace_bound && state.settingsSnapshot.overrides?.includes(key));
}

async function resetWorkspaceSetting(key?: string): Promise<void> {
  try {
    const res = await callTool<{ settings: SettingsSnapshot | null; preferences: Preferences }>('app_reset_settings', {
      workspace: state.workspaceDir || '',
      key: key || '',
    });
    const dlg = ensureSettingsDialog();
    if (key) {
      delete pendingDraft[key as keyof Preferences];
    } else {
      clearPendingSettingsDraft();
    }
    if (res?.settings) state.settingsSnapshot = res.settings;
    if (res?.preferences) {
      state.preferences = res.preferences;
    }
    if (!key || key === 'theme') {
      dlg.revertThemePreview();
    }
    applyCommittedPreferences(!hasPendingThemePreview());
    dlg.setDirty(hasPendingSettingsDraft());
    renderSettingsBody();
    showStatus(key ? `Reset "${key}" to General.` : 'Reset all workspace overrides to General.', 2200, 'success');
  } catch (err: any) {
    showStatus(`Could not reset setting: ${err?.message || String(err)}`, 4000, 'danger');
  }
}

export function renderSettingsBody(): void {
  const dlg = ensureSettingsDialog();
  const scope: SettingsScope = dlg.getScope();
  const body = dlg.body;
  const savedMicId = getDraftPref<string>(scope, 'microphoneId', '');
  const savedTheme = getDraftPref<'system' | 'light' | 'dark'>(scope, 'theme', 'system');
  const savedSnap = getDraftPref<boolean>(scope, 'snapToTimeline', true);
  const savedGrid = getDraftPref<boolean>(scope, 'showGrid', true);
  const savedFmt = getDraftPref<string>(scope, 'defaultFormat', 'short_story');
  const savedToolbar = getDraftPref<ToolbarLayout>(scope, 'toolbarLayout', 'scroll');

  body.innerHTML = `
    <div class="settings-section">
      <h3>Appearance</h3>
      <div class="field-group">
        <div class="row-between">
          <label for="pref-theme">Theme</label>
          <span id="ov-theme"></span>
        </div>
        <select id="pref-theme" class="input">
          <option value="system" ${savedTheme === 'system' ? 'selected' : ''}>System</option>
          <option value="light" ${savedTheme === 'light' ? 'selected' : ''}>Light</option>
          <option value="dark" ${savedTheme === 'dark' ? 'selected' : ''}>Dark</option>
        </select>
      </div>
    </div>
    <div class="settings-section">
      <h3>Voice Recording</h3>
      <div class="field-group">
        <div class="row-between">
          <label for="pref-mic">Input Microphone</label>
          <span id="ov-mic"></span>
        </div>
        <div class="row" style="gap:6px">
          <div id="pref-mic-slot" style="flex:1"></div>
          <button class="icon-btn" id="btn-refresh-mics" data-kit-tooltip="Refresh microphone list" aria-label="Refresh microphone list" ${state.recorder.recording ? 'disabled' : ''}>${icons.refresh(14)}</button>
        </div>
        <div style="font-size:11px;color:var(--ui-text-muted);margin-top:4px">${escapeHtml(state.recorder.detail)}</div>
      </div>
    </div>
    <div class="settings-section">
      <h3>Canvas Preferences</h3>
      <div class="row-between">
        <label class="row"><input type="checkbox" id="pref-snap" ${savedSnap ? 'checked' : ''}/> Snap dragged nodes to nearby timeline</label>
        <span id="ov-snap"></span>
      </div>
      <div class="row-between">
        <label class="row"><input type="checkbox" id="pref-grid" ${savedGrid ? 'checked' : ''}/> Show canvas dot grid</label>
        <span id="ov-grid"></span>
      </div>
      <div class="field-group" style="margin-top:6px" id="pref-toolbar-layout-slot"></div>
      <div class="field-group" style="margin-top:6px">
        <div class="row-between">
          <label for="pref-format">Default Materialise Format</label>
          <span id="ov-format"></span>
        </div>
        <div id="pref-format-slot"></div>
      </div>
      ${state.workspaceBound && (state.settingsSnapshot?.overrides?.length || 0) > 0 ? `
        <div style="margin-top:8px">
          <button class="btn-secondary" id="btn-reset-all-ws" style="font-size:11.5px">Reset all workspace overrides</button>
        </div>
      ` : ''}
    </div>
    <div class="settings-section">
      <h3>Folder</h3>
      <div class="readonly-pill"><strong>${state.workspaceBound ? 'Active Folder' : 'Mode'}:</strong> ${escapeHtml(state.workspaceInfo.label)}${state.workspaceDir ? `<div class="path-text">${formatPathHtml(state.workspaceDir)}</div>` : ''}</div>
    </div>
  `;

  const formatOptions = [
    { value: 'blog_post', label: 'Blog Post' },
    { value: 'social_campaign', label: 'Social Campaign' },
    { value: 'short_story', label: 'Short Story' },
    { value: 'poem', label: 'Poem' },
    { value: 'chapter', label: 'Chapter' },
    { value: 'book', label: 'Book' },
    { value: 'screenplay', label: 'Screenplay' },
    { value: 'play', label: 'Stage Play' },
    { value: 'outline', label: 'Outline' },
  ];
  body.querySelector('#pref-mic-slot')?.appendChild(
    createFilterCombobox({
      id: 'pref-mic',
      ariaLabel: 'Input Microphone',
      options: buildMicOptionsList(savedMicId),
      value: savedMicId,
      disabled: !state.recorder.available || state.recorder.recording,
      onChange: (val) => stageScopedSetting(scope, 'microphoneId', val, ''),
    }).element,
  );
  body.querySelector('#pref-format-slot')?.appendChild(
    createFilterCombobox({
      id: 'pref-format',
      ariaLabel: 'Default Materialise Format',
      options: formatOptions,
      value: savedFmt,
      onChange: (val) => stageScopedSetting(scope, 'defaultFormat', val, 'short_story'),
    }).element,
  );

  const toolbarLayoutControl = createToolbarLayoutSetting({
    label: 'Tool bar layout',
    defaultLayout: 'scroll',
    scope,
    bare: true,
    snapshot: {
      globalLayout: (scope === 'global' ? (pendingDraft.toolbarLayout ?? state.settingsSnapshot?.global?.toolbarLayout ?? savedToolbar) : (state.settingsSnapshot?.global?.toolbarLayout ?? 'scroll')) as ToolbarLayout,
      workspaceLayout: (scope === 'workspace' ? (pendingDraft.toolbarLayout ?? state.settingsSnapshot?.workspace?.toolbarLayout) : state.settingsSnapshot?.workspace?.toolbarLayout) as ToolbarLayout | undefined,
      workspaceBound: state.workspaceBound,
      workspaceOverridden: isKeyOverridden('toolbarLayout'),
      defaultLayout: 'scroll',
    },
    onChange: (layout, targetScope) => {
      stageScopedSetting(targetScope, 'toolbarLayout', layout, 'scroll');
      if (targetScope === 'workspace' && pendingDraft.toolbarLayout === undefined) {
        renderSettingsBody();
      }
    },
    onResetWorkspaceOverride: async () => {
      await resetWorkspaceSetting('toolbarLayout');
    },
  });
  body.querySelector('#pref-toolbar-layout-slot')?.appendChild(toolbarLayoutControl.element);

  if (scope === 'workspace' && state.workspaceBound) {
    body.querySelector('#ov-theme')?.replaceWith(renderWorkspaceOverrideIndicator(isKeyOverridden('theme'), () => void resetWorkspaceSetting('theme')));
    body.querySelector('#ov-mic')?.replaceWith(renderWorkspaceOverrideIndicator(isKeyOverridden('microphoneId'), () => void resetWorkspaceSetting('microphoneId')));
    body.querySelector('#ov-snap')?.replaceWith(renderWorkspaceOverrideIndicator(isKeyOverridden('snapToTimeline'), () => void resetWorkspaceSetting('snapToTimeline')));
    body.querySelector('#ov-grid')?.replaceWith(renderWorkspaceOverrideIndicator(isKeyOverridden('showGrid'), () => void resetWorkspaceSetting('showGrid')));
    body.querySelector('#ov-format')?.replaceWith(renderWorkspaceOverrideIndicator(isKeyOverridden('defaultFormat'), () => void resetWorkspaceSetting('defaultFormat')));
  }

  body.querySelector('#pref-theme')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value as ThemePreference;
    stageScopedSetting(scope, 'theme', val, 'system');
    if (hasPendingThemePreview()) {
      dlg.previewTheme(val);
    } else {
      dlg.revertThemePreview();
      applyEffectiveTheme();
    }
  });

  body.querySelector('#btn-refresh-mics')?.addEventListener('click', async () => {
    try {
      const st = await callTool<{ recorder: RecorderStatus }>('app_record_status', {});
      state.recorder = st.recorder;
      renderSettingsBody();
      showStatus(`Found ${(state.recorder.devices || []).length} microphone(s).`, 1800, 'info');
    } catch (err: any) {
      showStatus(`Could not refresh microphones: ${err.message}`, 3000, 'danger');
    }
  });
  body.querySelector('#pref-snap')?.addEventListener('change', (e) => {
    stageScopedSetting(scope, 'snapToTimeline', (e.target as HTMLInputElement).checked, true);
  });
  body.querySelector('#pref-grid')?.addEventListener('change', (e) => {
    stageScopedSetting(scope, 'showGrid', (e.target as HTMLInputElement).checked, true);
  });
  body.querySelector('#btn-reset-all-ws')?.addEventListener('click', () => {
    void resetWorkspaceSetting();
  });
}

export function openSettingsDialog(): void {
  const dlg = ensureSettingsDialog();
  dlg.setWorkspaceBound(state.workspaceBound, state.workspaceInfo.label || state.workspaceDir || undefined);
  dlg.open();
}
