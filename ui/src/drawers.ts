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

import { BootstrapPayload, RecorderStatus, Story, StoryCluster, StoryNode, Timeline, VersionDetail, VersionMeta, VersionVerdict } from './types';
import { resizeStorySpine, SPINE_X0, spineWidth } from './canvas';
import {
  alignNodes,
  AlignMode,
  clamp,
  distributeNodes,
  DistributeMode,
  syncAnchoredClusterTimelineT,
  timelineTFromX,
} from './canvas_math';
import { icons } from './icons';
import { contentLabelForNodeKind, resolveInspectorDropdowns } from './inspector_helpers';
import { renderSafeMarkdown } from './markdown';
import { createFilterCombobox } from './combobox';
import {
  app,
  buildClusterOptionsList,
  buildMicOptionsList,
  buildTimelineOptionsList,
  callTool,
  defaultCoverMeta,
  ensureSkillBindings,
  escapeHtml,
  formatPathHtml,
  getPreviewCache,
  hideTooltip,
  matchesPickerFilter,
  normalizeUrl,
  PickerFilter,
  pushUndo,
  setPreviewCache,
  showStatus,
  state,
  storySkills,
  uiHooks,
} from './state';
import {
  describeTaskScope,
  handleMaterialiseSubmit,
  triggerHeroForTimeline,
  triggerIllustrateForNode,
  triggerResearchForNode,
  triggerTaskForNode,
} from './handoff';

export async function loadPreviewForRelPath(relPath: string, mimeType?: string): Promise<void> {
  if (!relPath || !state.story.folderPath) return;
  const key = `${state.story.folderPath}:${relPath}`;
  if (getPreviewCache(key) !== undefined) return;
  try {
    const res = await callTool<{ dataUri: string }>('app_read_asset_preview', {
      storyDir: state.story.folderPath,
      relPath,
      mimeType: mimeType || '',
    });
    if (res.dataUri) {
      setPreviewCache(key, res.dataUri);
      if (state.activeDrawer === 'inspector') renderDrawer();
    }
  } catch {
    // Asset exceeds 12 MiB inline preview limit.
  }
}

export async function loadPreviewForNode(node: StoryNode): Promise<void> {
  if (!node.assetRelPath || !state.story.folderPath) return;
  if (node.kind !== 'image' && node.kind !== 'voice' && node.kind !== 'video') return;
  await loadPreviewForRelPath(node.assetRelPath, node.mimeType);
}

function verdictLabel(v: VersionVerdict): string {
  switch (v) {
    case 'accepted': return 'Accepted';
    case 'partial': return 'Partial';
    case 'rejected': return 'Rejected';
    default: return 'Unreviewed';
  }
}

export async function loadVersionsList(autoSelectFirst = true): Promise<void> {
  if (!state.story.folderPath) {
    state.versions = [];
    state.selectedVersionId = null;
    state.selectedVersionDetail = null;
    state.versionsError = '';
    if (state.activeDrawer === 'versions') renderDrawer();
    return;
  }
  state.versionsLoading = true;
  state.versionsError = '';
  if (state.activeDrawer === 'versions') renderDrawer();
  try {
    const res = await callTool<{ versions?: VersionMeta[] }>('story_versions', {
      action: 'list',
      story_dir: state.story.folderPath,
    });
    state.versions = res.versions || [];
    state.versionsLoading = false;
    if (state.selectedVersionId && !state.versions.some((v) => v.id === state.selectedVersionId)) {
      state.selectedVersionId = null;
      state.selectedVersionDetail = null;
    }
    if (autoSelectFirst && !state.selectedVersionId && state.versions.length > 0) {
      await loadVersionDetail(state.versions[0].id);
      return;
    }
    if (state.activeDrawer === 'versions') renderDrawer();
  } catch (err: any) {
    state.versionsLoading = false;
    state.versionsError = err?.message || 'Could not load versions.';
    if (state.activeDrawer === 'versions') renderDrawer();
  }
}

export async function loadVersionDetail(versionId: string): Promise<void> {
  if (!state.story.folderPath || !versionId) return;
  state.selectedVersionId = versionId;
  state.versionDeleteConfirmId = null;
  if (state.activeDrawer === 'versions') renderDrawer();
  try {
    const res = await callTool<{
      meta: VersionMeta;
      story: Story;
      story_ir?: string;
      draft?: string;
      has_manifest?: boolean;
    }>('story_versions', {
      action: 'get',
      story_dir: state.story.folderPath,
      version_id: versionId,
    });
    state.selectedVersionDetail = {
      meta: res.meta,
      story: res.story,
      storyIR: res.story_ir || '',
      draft: res.draft || '',
      hasManifest: Boolean(res.has_manifest),
    };
    if (state.activeDrawer === 'versions') renderDrawer();
  } catch (err: any) {
    showStatus(`Could not load ${versionId}: ${err?.message || String(err)}`, 4000, 'danger');
  }
}


function formatCoord(v: number): string {
  if (!Number.isFinite(v)) return '0';
  return String(Math.round(v * 10) / 10);
}

function isInspectorNodeDirty(node: StoryNode): boolean {
  const orig = state.inspectorOrigNode;
  if (!orig || state.inspectorNodeId !== node.id) return false;
  return (
    node.title !== orig.title ||
    (node.body || '') !== orig.body ||
    (node.url || '') !== orig.url ||
    (node.timelineId || '') !== orig.timelineId ||
    Math.abs((node.timelineT || 0) - orig.timelineT) > 1e-6 ||
    Math.abs(node.x - orig.x) > 1e-6 ||
    Math.abs(node.y - orig.y) > 1e-6 ||
    (node.clusterId || '') !== orig.clusterId ||
    Boolean(node.citation) !== orig.citation ||
    Boolean(node.copyeditOnly) !== orig.copyeditOnly
  );
}

function restoreInspectorNode(node: StoryNode): void {
  const orig = state.inspectorOrigNode;
  if (!orig || state.inspectorNodeId !== node.id) return;
  node.title = orig.title;
  node.body = orig.body;
  node.url = orig.url || undefined;
  node.timelineId = orig.timelineId;
  node.timelineT = orig.timelineT;
  node.x = orig.x;
  node.y = orig.y;
  node.clusterId = orig.clusterId || undefined;
  node.citation = orig.citation;
  node.copyeditOnly = orig.copyeditOnly;
}

export function requestCloseInspector(): boolean {
  if (state.activeDrawer !== 'inspector' || !state.selectedNodeId) return false;
  const node = state.story.nodes.find((n) => n.id === state.selectedNodeId);
  if (!node) {
    state.activeDrawer = 'none';
    state.inspectorNodeId = null;
    state.inspectorOrigNode = null;
    state.inspectorConfirmClose = false;
    renderDrawer();
    return true;
  }
  const isDraftNew = node.id === state.draftNewNodeId;
  if (isDraftNew) {
    uiHooks.resolveDraftNewNode(true);
    state.activeDrawer = 'none';
    state.inspectorNodeId = null;
    state.inspectorOrigNode = null;
    state.inspectorConfirmClose = false;
    uiHooks.renderAll();
    return true;
  }
  if (isInspectorNodeDirty(node)) {
    state.inspectorConfirmClose = true;
    renderDrawer();
    return true;
  }
  state.activeDrawer = 'none';
  state.inspectorNodeId = null;
  state.inspectorOrigNode = null;
  state.inspectorConfirmClose = false;
  renderDrawer();
  return true;
}

export function renderDrawer(): void {
  hideTooltip();
  if (state.draftNewNodeId && (state.activeDrawer !== 'inspector' || state.selectedNodeId !== state.draftNewNodeId)) {
    uiHooks.resolveDraftNewNode(false);
    uiHooks.renderCanvasOnly();
  }
  const host = document.getElementById('drawer-host');
  if (!host) return;
  if (state.activeDrawer === 'none') {
    host.innerHTML = '';
    return;
  }

  if (state.activeDrawer === 'versions') {
    const sel = state.selectedVersionDetail && state.selectedVersionDetail.meta.id === state.selectedVersionId
      ? state.selectedVersionDetail
      : null;
    const verdict = sel?.meta.verdict || 'unreviewed';
    const tab = state.versionInspectTab;
    const timelineSummary = sel
      ? [
          `Title: ${sel.story.title}`,
          `Revision: ${sel.meta.storyRevision}`,
          `Timelines (${sel.story.timelines.length}): ${sel.story.timelines.map((t) => t.title).join(', ') || 'none'}`,
          `Nodes (${sel.story.nodes.length}):`,
          ...sel.story.nodes.map((n) => `  • [${n.kind}] ${n.title}${n.timelineId ? ` (${n.timelineId} @ ${Math.round(n.timelineT)}%)` : ' (floating)'}`),
          `Edges: ${sel.story.edges.length} · Clusters: ${sel.story.clusters.length}`,
        ].join('\n')
      : '';
    const tabBody = !sel
      ? ''
      : tab === 'draft'
        ? (sel.draft?.trim() || 'No materialised draft attached yet. Host AI saves draft.md here at the end of Phase 2.')
        : tab === 'ir'
          ? (sel.storyIR?.trim() || 'No Story IR attached yet. Host AI saves story_ir.md here at the end of Phase 1.')
          : timelineSummary;

    host.innerHTML = `
      <div class="inline-drawer drawer-versions">
        <div class="drawer-header">
          <span>Versions (${state.versions.length})</span>
          <div class="row" style="gap:4px">
            <button class="icon-btn" id="btn-versions-refresh" data-kit-tooltip="Refresh versions" aria-label="Refresh versions">${icons.refresh(13)}</button>
            <button class="icon-btn" id="drawer-close" aria-label="Close versions">${icons.close(14)}</button>
          </div>
        </div>
        <div class="drawer-body">
          ${state.versionsLoading ? `<div style="font-size:12px;color:var(--ui-text-muted)">Loading versions…</div>` : ''}
          ${state.versionsError ? `<div style="font-size:12px;color:var(--ui-danger)">${escapeHtml(state.versionsError)}</div>` : ''}
          ${!state.versionsLoading && state.versions.length === 0 ? `
            <div style="font-size:12px;color:var(--ui-text-muted);line-height:1.45">
              No saved versions yet. Every Materialise run automatically saves an immutable snapshot of your Sacred Timeline, Story IR, and draft here.
            </div>
          ` : `
            <div class="version-list" id="version-list">
              ${state.versions.map((v) => {
                const kindLabel = v.kind === 'safety_restore'
                  ? 'Pre-restore safety'
                  : (v.targetFormat ? v.targetFormat.replace(/_/g, ' ') : 'materialise');
                const when = v.createdAt ? new Date(v.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                return `
                  <button class="version-row ${v.id === state.selectedVersionId ? 'active' : ''}" data-version-id="${escapeHtml(v.id)}" type="button">
                    <div style="min-width:0;overflow:hidden">
                      <div style="font-weight:700;font-size:12px">${escapeHtml(v.id)} · ${escapeHtml(kindLabel)}</div>
                      <div style="font-size:11px;color:var(--ui-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${v.nodeCount} ${v.nodeCount === 1 ? 'node' : 'nodes'}${when ? ` · ${escapeHtml(when)}` : ''}</div>
                    </div>
                    <span class="verdict-pill verdict-${escapeHtml(v.verdict)}">${verdictLabel(v.verdict)}</span>
                  </button>
                `;
              }).join('')}
            </div>
          `}
          ${sel ? `
            <div class="section-divider"></div>
            <div class="field">
              <label>Verdict for ${escapeHtml(sel.meta.id)}</label>
              <div class="verdict-btn-row" id="verdict-btn-row">
                ${(['unreviewed', 'accepted', 'partial', 'rejected'] as VersionVerdict[]).map((v) => `
                  <button class="verdict-btn ${verdict === v ? 'active' : ''}" data-verdict="${v}" type="button">${verdictLabel(v)}</button>
                `).join('')}
              </div>
            </div>
            <div class="field">
              <label for="ver-review-notes">Review Notes</label>
              <textarea id="ver-review-notes" rows="2" placeholder="Why was this version kept, partially used, or discarded?">${escapeHtml(sel.meta.reviewNotes || '')}</textarea>
              <div class="row" style="justify-content:flex-end">
                <button class="btn-primary" id="btn-ver-save-review" type="button">${icons.check(13)}<span>Save Review</span></button>
              </div>
            </div>
            <div class="field">
              <div class="version-tabs">
                <button class="version-tab ${tab === 'draft' ? 'active' : ''}" data-vtab="draft" type="button">Draft${sel.meta.hasDraft ? ' ✓' : ''}</button>
                <button class="version-tab ${tab === 'ir' ? 'active' : ''}" data-vtab="ir" type="button">Story IR${sel.meta.hasStoryIR ? ' ✓' : ''}</button>
                <button class="version-tab ${tab === 'timeline' ? 'active' : ''}" data-vtab="timeline" type="button">Timeline</button>
              </div>
              <div class="version-doc-preview" id="ver-doc-preview">${escapeHtml(tabBody)}</div>
            </div>
            <div class="row" style="gap:6px">
              <button class="btn-primary" id="btn-ver-add-timeline" style="flex:1" type="button">${icons.plus(13)}<span>Add to Timeline</span></button>
            </div>
            <div class="row" style="gap:6px">
              <button class="btn-secondary" id="btn-ver-restore" style="flex:1" type="button">${icons.history(13)}<span>Restore Timeline</span></button>
              <button class="btn-danger" id="btn-ver-delete" type="button">${icons.trash(13)}<span>${state.versionDeleteConfirmId === sel.meta.id ? 'Confirm Delete' : 'Delete'}</span></button>
            </div>
          ` : ''}
        </div>
      </div>
    `;

    document.getElementById('drawer-close')?.addEventListener('click', () => {
      state.activeDrawer = 'none';
      state.versionDeleteConfirmId = null;
      renderDrawer();
    });
    document.getElementById('btn-versions-refresh')?.addEventListener('click', () => void loadVersionsList(false));
    host.querySelectorAll('[data-version-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const vid = (el as HTMLElement).dataset.versionId!;
        void loadVersionDetail(vid);
      });
    });

    if (sel) {
      let pendingVerdict: VersionVerdict = sel.meta.verdict;
      host.querySelectorAll('[data-verdict]').forEach((el) => {
        el.addEventListener('click', () => {
          pendingVerdict = ((el as HTMLElement).dataset.verdict || 'unreviewed') as VersionVerdict;
          host.querySelectorAll('[data-verdict]').forEach((b) => {
            b.classList.toggle('active', (b as HTMLElement).dataset.verdict === pendingVerdict);
          });
        });
      });
      host.querySelectorAll('[data-vtab]').forEach((el) => {
        el.addEventListener('click', () => {
          state.versionInspectTab = ((el as HTMLElement).dataset.vtab || 'draft') as 'draft' | 'ir' | 'timeline';
          renderDrawer();
        });
      });
      document.getElementById('btn-ver-save-review')?.addEventListener('click', async () => {
        const notes = (document.getElementById('ver-review-notes') as HTMLTextAreaElement | null)?.value || '';
        try {
          const res = await callTool<{ meta: VersionMeta }>('story_versions', {
            action: 'review',
            story_dir: state.story.folderPath,
            version_id: sel.meta.id,
            verdict: pendingVerdict,
            review_notes: notes,
          });
          if (res?.meta) {
            state.selectedVersionDetail = { ...sel, meta: res.meta };
            state.versions = state.versions.map((v) => (v.id === res.meta.id ? res.meta : v));
          }
          renderDrawer();
          showStatus(`Saved ${verdictLabel(pendingVerdict).toLowerCase()} review for ${sel.meta.id}.`, 2400, 'success');
        } catch (err: any) {
          showStatus(`Review save failed: ${err?.message || String(err)}`, 4000, 'danger');
        }
      });
      document.getElementById('btn-ver-add-timeline')?.addEventListener('click', () => {
        const fmt = sel.meta.targetFormat ? ` (${sel.meta.targetFormat.replace(/_/g, ' ')})` : '';
        const node = uiHooks.addNodeToCanvas({
          kind: 'version',
          versionId: sel.meta.id,
          title: `Version ${sel.meta.id}${fmt}`,
          body: sel.meta.reviewNotes || '',
          timelineId: 'main',
        }, true);
        showStatus(`Added ${sel.meta.id} to Sacred Timeline. Add extraction notes in the inspector.`, 3200, 'success');
        const bodyEl = document.getElementById('ins-body') as HTMLTextAreaElement | null;
        if (bodyEl && state.selectedNodeId === node.id) {
          bodyEl.focus();
        }
      });
      document.getElementById('btn-ver-restore')?.addEventListener('click', async () => {
        try {
          const res = await callTool<{ story?: Story; safety_version?: VersionMeta }>('story_versions', {
            action: 'restore',
            story_dir: state.story.folderPath,
            version_id: sel.meta.id,
          });
          if (res?.story) {
            state.story = res.story;
            ensureSkillBindings();
            uiHooks.renderAll();
          }
          await loadVersionsList(false);
          const safetyId = res?.safety_version?.id ? ` (saved safety snapshot ${res.safety_version.id})` : '';
          showStatus(`Restored timeline from ${sel.meta.id}${safetyId}.`, 4500, 'success');
        } catch (err: any) {
          showStatus(`Restore failed: ${err?.message || String(err)}`, 4500, 'danger');
        }
      });
      document.getElementById('btn-ver-delete')?.addEventListener('click', async () => {
        if (state.versionDeleteConfirmId !== sel.meta.id) {
          state.versionDeleteConfirmId = sel.meta.id;
          renderDrawer();
          return;
        }
        try {
          await callTool('story_versions', {
            action: 'delete',
            story_dir: state.story.folderPath,
            version_id: sel.meta.id,
          });
          state.versionDeleteConfirmId = null;
          state.selectedVersionId = null;
          state.selectedVersionDetail = null;
          await loadVersionsList(true);
          showStatus(`Deleted version ${sel.meta.id}.`, 2400, 'success');
        } catch (err: any) {
          showStatus(`Delete failed: ${err?.message || String(err)}`, 4000, 'danger');
        }
      });
    }
    return;
  }

  if (state.activeDrawer === 'materialise') {
    const formats = [
      ['blog_post', 'Blog Post'],
      ['social_campaign', 'Social Campaign'],
      ['short_story', 'Short Story'],
      ['poem', 'Poem'],
      ['chapter', 'Chapter'],
      ['book', 'Book'],
      ['screenplay', 'Screenplay'],
      ['play', 'Stage Play'],
      ['outline', 'Outline'],
      ['custom', 'Custom'],
    ];
    const isSocialCampaign = state.materialiseFormat === 'social_campaign';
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
                <button class="format-chip ${state.materialiseFormat === id ? 'active' : ''}" data-fmt="${id}">${label}</button>
              `).join('')}
            </div>
          </div>
          ${state.materialiseFormat === 'custom' ? `
            <div class="field">
              <label>Custom Format</label>
              <input id="mat-custom" type="text" placeholder="e.g. Technical blog post, podcast episode" value="${escapeHtml(state.materialiseCustom)}"/>
            </div>
          ` : ''}
          ${(() => {
            const sb = ensureSkillBindings();
            const preCount = (sb.preActivate || []).length;
            const cardCount = Object.values(sb.byCardType || {}).reduce((acc, arr) => acc + (arr?.length || 0), 0);
            const revCount = (sb.review || []).length;
            const total = storySkills().length;
            return `
              <div class="field">
                <label>Scoped Skills (${total} active)</label>
                <div class="row" style="align-items:center;justify-content:space-between;gap:8px">
                  <span style="font-size:11px;color:var(--ui-text-muted)">Pre: ${preCount} · Cards: ${cardCount} · Review: ${revCount}</span>
                  <button class="btn-secondary" id="btn-mat-setup-skills" type="button">${icons.skills(13)}<span>Setup Skills</span></button>
                </div>
              </div>
            `;
          })()}
          <div class="field">
            <label>Style &amp; Direction (optional)</label>
            <textarea id="mat-instructions" placeholder="Voice, tone, POV, pacing, or anything Host AI should emphasise…">${escapeHtml(state.materialiseInstructions)}</textarea>
          </div>
          <div class="field">
            <label>${isSocialCampaign ? 'Output Folder (optional)' : 'Output File Name (optional)'}</label>
            <input id="mat-output" type="text" placeholder="${isSocialCampaign ? 'e.g. posts/' : 'e.g. draft.md'}" value="${escapeHtml(state.materialiseOutput)}"/>
          </div>
          <button class="btn-primary" id="btn-run-materialise">${icons.materialise(15)}<span>Send to Host AI to Materialise</span></button>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { state.activeDrawer = 'none'; renderDrawer(); });
    host.querySelectorAll('.format-chip').forEach((el) => {
      el.addEventListener('click', () => {
        state.materialiseFormat = (el as HTMLElement).dataset.fmt || 'short_story';
        renderDrawer();
      });
    });
    document.getElementById('btn-mat-setup-skills')?.addEventListener('click', () => void uiHooks.openSkillsModal());
    document.getElementById('mat-custom')?.addEventListener('input', (e) => { state.materialiseCustom = (e.target as HTMLInputElement).value; });
    document.getElementById('mat-instructions')?.addEventListener('input', (e) => { state.materialiseInstructions = (e.target as HTMLTextAreaElement).value; });
    document.getElementById('mat-output')?.addEventListener('input', (e) => { state.materialiseOutput = (e.target as HTMLInputElement).value; });
    document.getElementById('btn-run-materialise')?.addEventListener('click', () => void handleMaterialiseSubmit());
    return;
  }


  if (state.activeDrawer === 'stories') {
    const liveStories = state.stories.map((st) => (
      st.folderPath === state.story.folderPath
        ? { ...st, title: state.story.title, nodeCount: state.story.nodes.length, updatedAt: state.story.updatedAt }
        : st
    ));
    host.innerHTML = `
      <div class="inline-drawer drawer-left">
        <div class="drawer-header">
          <span>Stories</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          <div class="readonly-pill">
            <strong>${state.workspaceBound ? 'Folder' : 'Mode'}:</strong> ${escapeHtml(state.workspaceInfo.label)}
            ${state.story.folderPath ? `<div class="path-text">${formatPathHtml(state.story.folderPath)}</div>` : ''}
          </div>
          <div class="row" style="gap:6px">
            <button class="btn-secondary" id="btn-open-story-bundle" style="flex:1">${icons.folder(13)} Open Bundle…</button>
            <button class="btn-secondary" id="btn-save-story-as" style="flex:1">${icons.file(13)} Save Copy As…</button>
          </div>
          <div class="field">
            <label>Rename Current Story</label>
            <div class="row">
              <input id="rename-story-title" type="text" value="${escapeHtml(state.story.title)}"/>
              <button class="btn-primary" id="btn-rename-story" data-kit-tooltip="Save story name" aria-label="Save story name">${icons.check(14)}</button>
            </div>
          </div>
          <div class="section-divider"></div>
          <div class="field">
            <label>New Story</label>
            <div class="row">
              <input id="new-story-title" type="text" placeholder="Story title…"/>
              <button class="btn-secondary" id="btn-create-story" data-kit-tooltip="Create new story" aria-label="Create new story">${icons.plus(14)}</button>
            </div>
          </div>
          <div class="field">
            <label>Available Stories (${liveStories.length})</label>
            ${liveStories.map((st) => `
              <div class="list-item ${st.folderPath === state.story.folderPath ? 'active' : ''}" data-story-dir="${escapeHtml(st.folderPath)}">
                <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  <strong>${escapeHtml(st.title)}</strong>
                  <div style="font-size:11px;color:var(--ui-text-muted)">${st.nodeCount} ${st.nodeCount === 1 ? 'node' : 'nodes'} · ${st.scope === 'recent' && st.projectName ? `${escapeHtml(st.projectName)} · recent` : escapeHtml(st.scope)}</div>
                </div>
              </div>
            `).join('') || '<div style="font-size:12px;color:var(--ui-text-muted)">No stories yet.</div>'}
          </div>
        </div>
      </div>
    `;
    document.getElementById('drawer-close')?.addEventListener('click', () => { state.activeDrawer = 'none'; renderDrawer(); });
    const doRename = async () => {
      const inp = document.getElementById('rename-story-title') as HTMLInputElement;
      const next = inp.value.trim();
      if (!next) return;
      pushUndo();
      state.story.title = next;
      try {
        const res = await callTool<{ story?: Story }>('app_save_story', {
          story: state.story,
          baseRevision: state.story.revision || 0,
        });
        if (res?.story) {
          if (res.story.folderPath && res.story.folderPath !== state.story.folderPath) {
            state.previewCache.clear();
          }
          state.story = res.story;
          ensureSkillBindings();
        }
        const listed = await callTool<any>('app_list_stories', { workspace: state.workspaceDir });
        state.stories = listed.stories || state.stories;
        uiHooks.renderAll();
        showStatus(`Renamed story to "${next}".`, 2600, 'success');
      } catch (err: any) {
        showStatus(`Rename failed: ${err.message}`, 4000, 'danger');
      }
    };
    document.getElementById('btn-rename-story')?.addEventListener('click', () => void doRename());
    document.getElementById('rename-story-title')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void doRename();
      }
    });
    document.getElementById('btn-open-story-bundle')?.addEventListener('click', () => {
      void uiHooks.openKitFilePicker('open');
    });
    document.getElementById('btn-save-story-as')?.addEventListener('click', () => {
      void uiHooks.openKitFilePicker('save');
    });
    document.getElementById('btn-create-story')?.addEventListener('click', async () => {
      const inp = document.getElementById('new-story-title') as HTMLInputElement;
      const title = inp.value.trim() || 'Untitled Story';
      try {
        const res = await callTool<BootstrapPayload>('app_create_story', { title, baseDir: state.workspaceDir });
        state.activeDrawer = 'none';
        uiHooks.applyBootstrap(res);
        showStatus(`Created "${title}".`, 2600, 'success');
      } catch (err: any) {
        showStatus(`Create failed: ${err.message}`, 4000, 'danger');
      }
    });
    host.querySelectorAll('[data-story-dir]').forEach((el) => {
      el.addEventListener('click', async () => {
        const dir = (el as HTMLElement).dataset.storyDir!;
        try {
          const res = await callTool<BootstrapPayload>('app_load_story', { storyDir: dir });
          state.activeDrawer = 'none';
          uiHooks.applyBootstrap(res);
        } catch (err: any) {
          showStatus(`Open failed: ${err.message}`, 4000, 'danger');
        }
      });
    });
    return;
  }

  if (state.activeDrawer === 'picker') {
    const title = state.pickerMode === 'open-story'
      ? 'Open Story Bundle (*.ghostwriter)'
      : state.pickerMode === 'save-story'
        ? 'Save Story Copy As…'
        : state.pickerMode === 'export-png'
          ? 'Export Timeline PNG To…'
          : state.pickerMode === 'hero'
            ? 'Attach Timeline Hero Image'
            : state.pickerMode === 'node-image'
              ? 'Attach Image to Card'
              : state.pickerFilter === 'image'
                ? 'Attach Image'
                : state.pickerFilter === 'video'
                  ? 'Attach Video'
                  : 'Attach Local File';
    const isFolderPicker = state.pickerMode === 'open-story' || state.pickerMode === 'save-story' || state.pickerMode === 'export-png';
    const visibleEntries = isFolderPicker
      ? state.pickerEntries.filter((e) => e.isDir)
      : state.pickerEntries.filter(matchesPickerFilter);

    host.innerHTML = `
      <div class="inline-drawer drawer-left">
        <div class="drawer-header">
          <span>${title}</span>
          <button class="icon-btn" id="drawer-close">${icons.close(14)}</button>
        </div>
        <div class="drawer-body">
          ${state.pickerMode === 'save-story' ? `
            <div class="row" style="gap:6px">
              <button class="btn-primary" id="picker-save-here" style="flex:1">${icons.check(14)} Save "${escapeHtml(state.story.title)}" Here</button>
              <button class="btn-secondary" id="picker-cancel">Cancel</button>
            </div>
          ` : ''}
          ${state.pickerMode === 'export-png' ? `
            <div class="row" style="gap:6px">
              <button class="btn-primary" id="picker-export-here" style="flex:1">${icons.exportImage(14)} Export PNG Here</button>
              <button class="btn-secondary" id="picker-cancel">Cancel</button>
            </div>
          ` : ''}
          ${state.pickerMode === 'open-story' ? `
            <div class="row-between">
              <span style="font-size:11px;color:var(--ui-text-muted)">Select a <code>*.ghostwriter</code> folder to open.</span>
              <button class="btn-secondary" id="picker-cancel" style="padding:3px 8px;font-size:11px">Cancel</button>
            </div>
          ` : ''}
          ${state.pickerMode === 'file' ? `
            <div class="row">
              <button class="skill-chip ${state.pickerFilter === 'all' ? 'active' : ''}" data-pfilter="all">All</button>
              <button class="skill-chip ${state.pickerFilter === 'image' ? 'active' : ''}" data-pfilter="image">Images</button>
              <button class="skill-chip ${state.pickerFilter === 'video' ? 'active' : ''}" data-pfilter="video">Videos</button>
            </div>
          ` : ''}
          <div class="row-between">
            <span class="path-text" style="margin-top:0;min-width:0;flex:1" data-kit-tooltip="${escapeHtml(state.pickerDir)}">${formatPathHtml(state.pickerDir)}</span>
            ${state.pickerParent ? `<button class="btn-secondary" id="picker-up" style="padding:3px 7px;font-size:11px;flex-shrink:0">${icons.chevronUp(12)} Up</button>` : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;max-height:240px;overflow-y:auto">
            ${visibleEntries.map((ent) => `
              <div class="list-item" data-path="${escapeHtml(ent.path)}" data-isdir="${ent.isDir ? '1' : '0'}" data-isstory="${ent.isStory ? '1' : '0'}">
                <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  ${ent.isDir ? icons.folder(14) : (state.pickerFilter === 'image' ? icons.image(14) : state.pickerFilter === 'video' ? icons.video(14) : icons.file(14))}
                  <span>${escapeHtml(ent.name)}</span>
                </span>
              </div>
            `).join('') || `<div style="font-size:12px;color:var(--ui-text-muted)">${isFolderPicker ? 'No subfolders here.' : 'No matching files in this folder.'}</div>`}
          </div>
          ${state.pickerMode === 'file' && (state.pickerFilter === 'image' || state.pickerFilter === 'video') ? `
            <div class="section-divider"></div>
            <div class="field">
              <label>Or paste ${state.pickerFilter} URL</label>
              <div class="row">
                <input id="picker-media-url" type="url" placeholder="https://…"/>
                <button class="btn-secondary" id="picker-add-url">Add</button>
              </div>
            </div>
          ` : ''}
        </div>
      </div>
    `;
    const closePicker = () => {
      state.activeDrawer = state.pickerReturnDrawer;
      state.pickerReturnDrawer = 'none';
      renderDrawer();
    };
    document.getElementById('drawer-close')?.addEventListener('click', closePicker);
    document.getElementById('picker-cancel')?.addEventListener('click', closePicker);
    host.querySelectorAll('[data-pfilter]').forEach((el) => {
      el.addEventListener('click', () => {
        state.pickerFilter = ((el as HTMLElement).dataset.pfilter as PickerFilter) || 'all';
        renderDrawer();
      });
    });
    document.getElementById('picker-up')?.addEventListener('click', () => void uiHooks.openDirectoryPicker(state.pickerMode, state.pickerParent, state.pickerFilter, state.pickerTargetId, state.pickerReturnDrawer));
    document.getElementById('picker-export-here')?.addEventListener('click', async () => {
      if (!state.pickerDir) return;
      const dest = state.pickerDir;
      state.activeDrawer = 'none';
      state.pickerReturnDrawer = 'none';
      renderDrawer();
      await uiHooks.exportTimelineAsPNG(dest);
    });
    document.getElementById('picker-save-here')?.addEventListener('click', async () => {
      if (!state.pickerDir) return;
      try {
        const res = await callTool<BootstrapPayload & { savedPath?: string }>('app_save_story_as', {
          story: state.story,
          targetDir: state.pickerDir,
        });
        state.activeDrawer = 'none';
        uiHooks.applyBootstrap(res);
        showStatus(`Saved story to ${res.savedPath || state.story.folderPath}`, 5000, 'success');
      } catch (err: any) {
        showStatus(`Save failed: ${err.message}`, 5000, 'danger');
      }
    });
    document.getElementById('picker-add-url')?.addEventListener('click', () => {
      const url = (document.getElementById('picker-media-url') as HTMLInputElement).value.trim();
      if (!url) return;
      const kind = state.pickerFilter === 'image' ? 'image' : 'video';
      uiHooks.addNodeToCanvas({ kind, title: kind === 'image' ? 'Image Link' : 'Video Link', url });
      showStatus(`Added ${kind} URL node.`, 2600, 'success');
    });
    host.querySelectorAll('[data-path]').forEach((el) => {
      el.addEventListener('click', async () => {
        const p = (el as HTMLElement).dataset.path!;
        const isDir = (el as HTMLElement).dataset.isdir === '1';
        const isStory = (el as HTMLElement).dataset.isstory === '1';
        if (state.pickerMode === 'open-story' && isStory) {
          try {
            const res = await callTool<BootstrapPayload>('app_load_story', { storyDir: p });
            state.activeDrawer = 'none';
            uiHooks.applyBootstrap(res);
            showStatus(`Opened ${res.story?.title || p}`, 2600, 'success');
          } catch (err: any) {
            showStatus(`Open failed: ${err.message}`, 4500, 'danger');
          }
          return;
        }
        if (isDir) {
          void uiHooks.openDirectoryPicker(state.pickerMode, p, state.pickerFilter, state.pickerTargetId, state.pickerReturnDrawer);
          return;
        }
        if (state.pickerMode === 'hero' && state.pickerTargetId) {
          try {
            const res = await callTool<any>('app_import_file', { storyDir: state.story.folderPath, srcPath: p });
            const tl = state.story.timelines.find((t) => t.id === state.pickerTargetId);
            if (tl) {
              pushUndo();
              tl.heroRelPath = res.relPath;
              tl.heroAbsPath = res.absPath;
              tl.heroMimeType = res.mimeType;
              state.selectedTimelineId = tl.id;
              state.activeDrawer = 'inspector';
              uiHooks.persistStory(true);
              uiHooks.renderAll();
              showStatus(`Attached hero image: ${res.title}`, 2600, 'success');
            }
          } catch (err: any) {
            showStatus(`Attach hero failed: ${err.message}`, 4500, 'danger');
          }
          return;
        }
        if (state.pickerMode === 'node-image' && state.pickerTargetId) {
          try {
            const res = await callTool<any>('app_import_file', { storyDir: state.story.folderPath, srcPath: p });
            const node = state.story.nodes.find((n) => n.id === state.pickerTargetId);
            if (node) {
              pushUndo();
              node.assetRelPath = res.relPath;
              node.assetAbsPath = res.absPath;
              node.mimeType = res.mimeType;
              node.sizeBytes = res.sizeBytes;
              state.selectedNodeId = node.id;
              state.activeDrawer = 'inspector';
              uiHooks.persistStory(true);
              uiHooks.renderAll();
              showStatus(`Attached ${res.title}.`, 2600, 'success');
            }
          } catch (err: any) {
            showStatus(`Attach failed: ${err.message}`, 4500, 'danger');
          }
          return;
        }
        if (state.pickerMode === 'file') {
          try {
            const res = await callTool<any>('app_import_file', { storyDir: state.story.folderPath, srcPath: p });
            uiHooks.addNodeToCanvas({
              kind: res.kind,
              title: res.title,
              assetRelPath: res.relPath,
              assetAbsPath: res.absPath,
              mimeType: res.mimeType,
              sizeBytes: res.sizeBytes,
            });
            showStatus(`Attached ${res.title}.`, 2600, 'success');
          } catch (err: any) {
            showStatus(`Attach failed: ${err.message}`, 4500, 'danger');
          }
        }
      });
    });
    return;
  }


  if (state.activeDrawer === 'inspector') {
    if (state.selectedNodeId) {
      const node = state.story.nodes.find((n) => n.id === state.selectedNodeId);
      if (!node) {
        state.activeDrawer = 'none';
        state.inspectorNodeId = null;
        state.inspectorOrigNode = null;
        state.inspectorConfirmClose = false;
        host.innerHTML = '';
        return;
      }
      void loadPreviewForNode(node);
      if (node.kind === 'voice') {
        void uiHooks.ensureVoiceDevicesLoaded();
      }
      const previewUri = node.assetRelPath ? getPreviewCache(`${state.story.folderPath}:${node.assetRelPath}`) : undefined;
      const isUnreviewed = Boolean(node.tags?.includes('unreviewed'));
      const isDraftNew = node.id === state.draftNewNodeId;
      const { timelineId: resolvedTimelineId, clusterId: resolvedClusterId } = resolveInspectorDropdowns(
        node,
        state.story.timelines,
        state.story.clusters,
      );

      if (state.inspectorNodeId !== node.id) {
        state.inspectorNodeId = node.id;
        state.inspectorConfirmClose = false;
        state.inspectorBodyMode = (isDraftNew || !(node.body || '').trim()) ? 'edit' : 'read';
        state.inspectorOrigNode = !isDraftNew ? {
          title: node.title,
          body: node.body || '',
          url: node.url || '',
          timelineId: resolvedTimelineId,
          timelineT: node.timelineT || 0,
          x: node.x,
          y: node.y,
          clusterId: resolvedClusterId,
          citation: Boolean(node.citation),
          copyeditOnly: Boolean(node.copyeditOnly),
        } : null;
      }

      const contentLabel = contentLabelForNodeKind(node.kind);
      const isDirty = !isDraftNew && isInspectorNodeDirty(node);
      const renderedBodyHtml = renderSafeMarkdown(node.body || '');

      host.innerHTML = `
        <div class="inline-drawer drawer-right drawer-inspector">
          <div class="drawer-header">
            <span>${isDraftNew ? 'New Note' : `Inspect ${escapeHtml(node.kind.toUpperCase())}`}</span>
            <button class="icon-btn" id="drawer-close" aria-label="Close inspector" data-kit-tooltip="Close" data-kit-kbd="Esc">${icons.close(14)}</button>
          </div>
          <div class="drawer-body inspector-body">
            ${isUnreviewed ? `
              <div class="review-banner">
                <strong>Agent research finding — needs review</strong>
                <div class="row">
                  <button class="btn-primary" id="ins-approve" style="flex:1;padding:5px 8px">${icons.check(13)}<span>Keep</span></button>
                  <button class="btn-danger" id="ins-discard" style="flex:1;padding:5px 8px">${icons.trash(13)}<span>Discard</span></button>
                </div>
              </div>
            ` : ''}
            ${previewUri && node.kind === 'image' ? `<img class="preview-img" src="${previewUri}" alt="${escapeHtml(node.title)}"/>` : ''}
            ${previewUri && node.kind === 'voice' ? `<audio class="preview-audio" controls src="${previewUri}"></audio>` : ''}
            ${node.kind === 'voice' ? (() => {
              const isRecThis = state.recorder.recording && state.recordingNodeId === node.id;
              const isRecOther = state.recorder.recording && state.recordingNodeId !== node.id;
              return `
                <div class="voice-recorder-box">
                  <div class="row" style="gap:6px">
                    <div id="ins-voice-mic-slot" style="flex:1"></div>
                    <button class="icon-btn" id="ins-voice-refresh-mics" data-kit-tooltip="Refresh microphone list" aria-label="Refresh microphone list" ${state.recorder.recording ? 'disabled' : ''}>${icons.refresh(13)}</button>
                  </div>
                  <button class="${isRecThis ? 'btn-danger' : 'btn-voice-record'}" id="ins-voice-record" ${!state.recorder.available || isRecOther ? 'disabled' : ''}>
                    ${isRecThis ? icons.stop(14) : icons.mic(14)}
                    <span id="ins-voice-record-label">${isRecThis ? `Stop Recording (${state.recSeconds}s)` : (node.assetRelPath ? 'Re-record Voice Note' : 'Record Voice Note')}</span>
                  </button>
                </div>
              `;
            })() : ''}
            ${previewUri && node.kind === 'video' ? `<video class="preview-video" controls src="${previewUri}"></video>` : ''}
            ${node.kind === 'version' ? `
              <div class="readonly-pill row-between" style="gap:6px;align-items:center">
                <span><strong>Linked Version:</strong> ${escapeHtml(node.versionId || 'missing')}</span>
                ${node.versionId ? `<button class="btn-secondary" id="ins-open-version" style="padding:3px 7px;font-size:11px" type="button">${icons.history(12)}<span>View</span></button>` : ''}
              </div>
            ` : ''}
            <div class="field">
              <label for="ins-title">Title</label>
              <input id="ins-title" type="text" value="${escapeHtml(node.title)}"/>
            </div>
            ${(node.kind === 'url' || node.url) ? `
              <div class="field">
                <label for="ins-url">URL</label>
                <div class="row">
                  <input id="ins-url" type="url" value="${escapeHtml(node.url || '')}"/>
                  ${node.url && /^https?:\/\//i.test(node.url) && state.hostCanOpenLinks ? `<button class="btn-secondary" id="ins-open-url" data-kit-tooltip="Open URL in browser" aria-label="Open URL in browser">${icons.externalLink(14)}</button>` : ''}
                </div>
              </div>
            ` : ''}
            <div class="field inspector-content-field">
              <div class="row-between inspector-content-header">
                <label for="ins-body">${escapeHtml(contentLabel)}</label>
                <div class="seg-toggle" role="tablist" aria-label="${escapeHtml(contentLabel)} view mode">
                  <button type="button" class="seg-btn ${state.inspectorBodyMode === 'read' ? 'active' : ''}" id="ins-mode-read" role="tab" aria-selected="${state.inspectorBodyMode === 'read' ? 'true' : 'false'}">Read</button>
                  <button type="button" class="seg-btn ${state.inspectorBodyMode === 'edit' ? 'active' : ''}" id="ins-mode-edit" role="tab" aria-selected="${state.inspectorBodyMode === 'edit' ? 'true' : 'false'}">Edit</button>
                </div>
              </div>
              ${state.inspectorBodyMode === 'read' ? `
                <div id="ins-body-preview" class="md-preview" tabindex="0" aria-label="${escapeHtml(contentLabel)} preview">
                  ${renderedBodyHtml || '<p class="md-preview-empty">Click to add content…</p>'}
                </div>
              ` : `
                <textarea id="ins-body" class="ins-body-hero" placeholder="${node.kind === 'version' ? 'e.g. Extract 1st paragraph, use the 2nd table, or keep the opening hook only…' : node.kind === 'task' ? 'e.g. Summarise this cluster and replace them with one card, or split this beat into 3 cards…' : 'Write content in Markdown…'}">${escapeHtml(node.body || '')}</textarea>
              `}
            </div>
            ${node.kind === 'note' ? `
              <div class="note-flags-inline">
                <label class="flag-chip" data-kit-tooltip="Preserve the full quote verbatim when materialising.">
                  <input id="ins-citation" type="checkbox" ${node.citation ? 'checked' : ''}/>
                  <span>Citation</span>
                </label>
                <label class="flag-chip" data-kit-tooltip="Fix typos and grammar without changing tone or voice.">
                  <input id="ins-copyedit-only" type="checkbox" ${node.copyeditOnly ? 'checked' : ''}/>
                  <span>Copyedit only</span>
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
            ${node.kind === 'image' ? `
              <div class="row">
                <button class="btn-primary" id="ins-run-illustrate" style="flex:1">${icons.illustrate(14)}<span>${node.assetRelPath ? 'Regenerate' : 'Generate'} (Host AI)</span></button>
                <button class="btn-secondary" id="ins-attach-ill-img" data-kit-tooltip="Attach or replace image file">${icons.image(14)}<span>${node.assetRelPath ? 'Replace' : 'Attach'}</span></button>
              </div>
            ` : ''}
            <div class="inspector-meta-grid">
              <div class="field">
                <label for="ins-timeline">Timeline Anchor</label>
                <div id="ins-timeline-slot"></div>
              </div>
              <div class="field">
                <label for="ins-cluster">Cluster</label>
                <div id="ins-cluster-slot"></div>
              </div>
            </div>
            <div class="inspector-pos-grid ${resolvedTimelineId ? 'has-t' : ''}">
              <div class="field">
                <label for="ins-x">X (px)</label>
                <input id="ins-x" type="number" step="1" value="${formatCoord(node.x)}"/>
              </div>
              <div class="field">
                <label for="ins-y">Y (px)</label>
                <input id="ins-y" type="number" step="1" value="${formatCoord(node.y)}"/>
              </div>
              ${resolvedTimelineId ? `
                <div class="field">
                  <label for="ins-timeline-t">Timeline %</label>
                  <input id="ins-timeline-t" type="number" min="0" max="100" step="0.5" value="${formatCoord(node.timelineT || 0)}"/>
                </div>
              ` : ''}
            </div>
            ${node.assetRelPath ? `<div class="path-text">Asset: ${formatPathHtml(node.assetRelPath)}</div>` : ''}
          </div>
          ${state.inspectorConfirmClose ? `
            <div class="inspector-dirty-bar" role="alert">
              <span>Unsaved changes</span>
              <div class="row" style="gap:6px">
                <button type="button" class="btn-secondary" id="ins-keep-editing" style="padding:4px 9px;font-size:11.5px">Keep editing</button>
                <button type="button" class="btn-danger" id="ins-discard-changes" style="padding:4px 9px;font-size:11.5px">Discard</button>
              </div>
            </div>
          ` : ''}
          <div class="drawer-footer">
            ${isDraftNew ? `
              <span></span>
              <button class="btn-primary" id="ins-save-draft">${icons.plus(14)}<span>Add</span></button>
            ` : `
              <button class="btn-danger" id="ins-delete">${icons.trash(14)}<span>Delete</span></button>
              <button class="btn-primary" id="ins-save-existing" ${isDirty ? '' : 'disabled'}>${icons.check(14)}<span>Save</span></button>
            `}
          </div>
        </div>
      `;

      const syncDirtyBtn = () => {
        const saveBtn = document.getElementById('ins-save-existing') as HTMLButtonElement | null;
        if (!saveBtn || isDraftNew) return;
        saveBtn.disabled = !isInspectorNodeDirty(node);
      };

      // Mount bounded typeable comboboxes for Timeline Anchor, Cluster, and Voice Microphone.
      document.getElementById('ins-timeline-slot')?.appendChild(
        createFilterCombobox({
          id: 'ins-timeline',
          ariaLabel: 'Timeline Anchor',
          options: buildTimelineOptionsList({ floatingFirst: true }),
          value: resolvedTimelineId,
          onChange: (val) => {
            const wasAnchored = Boolean(node.timelineId);
            node.timelineId = val;
            if (!val) {
              node.timelineT = 0;
            } else if (!wasAnchored) {
              node.timelineT = timelineTFromX(node.x, state.story);
            }
            state.inspectorConfirmClose = false;
            if (isDraftNew) {
              state.draftNewNodeDirty = true;
            }
            uiHooks.renderCanvasOnly();
            renderDrawer();
          },
        }).element,
      );
      document.getElementById('ins-cluster-slot')?.appendChild(
        createFilterCombobox({
          id: 'ins-cluster',
          ariaLabel: 'Cluster',
          options: buildClusterOptionsList(),
          value: resolvedClusterId,
          onChange: (val) => {
            node.clusterId = val;
            state.inspectorConfirmClose = false;
            if (isDraftNew) {
              state.draftNewNodeDirty = true;
              uiHooks.renderCanvasOnly();
              return;
            }
            uiHooks.renderCanvasOnly();
            syncDirtyBtn();
          },
        }).element,
      );
      if (node.kind === 'voice') {
        document.getElementById('ins-voice-mic-slot')?.appendChild(
          createFilterCombobox({
            id: 'ins-voice-mic',
            ariaLabel: 'Input Microphone',
            options: buildMicOptionsList(state.preferences.microphoneId || ''),
            value: state.preferences.microphoneId || '',
            disabled: !state.recorder.available || state.recorder.recording,
            onChange: (val) => {
              state.preferences.microphoneId = val;
              void callTool('app_save_preferences', { preferences: state.preferences });
              const chosen = (state.recorder.devices || []).find((d) => d.id === state.preferences.microphoneId);
              showStatus(`Microphone set to ${chosen ? chosen.name : 'System Default'}.`, 2000, 'success');
            },
          }).element,
        );
      }

      document.getElementById('drawer-close')?.addEventListener('click', () => {
        requestCloseInspector();
      });
      document.getElementById('ins-keep-editing')?.addEventListener('click', () => {
        state.inspectorConfirmClose = false;
        renderDrawer();
      });
      document.getElementById('ins-discard-changes')?.addEventListener('click', () => {
        restoreInspectorNode(node);
        state.activeDrawer = 'none';
        state.inspectorNodeId = null;
        state.inspectorOrigNode = null;
        state.inspectorConfirmClose = false;
        uiHooks.renderAll();
      });
      document.getElementById('ins-mode-read')?.addEventListener('click', () => {
        if (state.inspectorBodyMode === 'read') return;
        state.inspectorBodyMode = 'read';
        renderDrawer();
      });
      document.getElementById('ins-mode-edit')?.addEventListener('click', () => {
        if (state.inspectorBodyMode === 'edit') return;
        state.inspectorBodyMode = 'edit';
        renderDrawer();
        const ta = document.getElementById('ins-body') as HTMLTextAreaElement | null;
        ta?.focus();
      });
      document.getElementById('ins-body-preview')?.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('a')) return;
        const sel = window.getSelection?.();
        if (sel && sel.toString().length > 0) return;
        state.inspectorBodyMode = 'edit';
        renderDrawer();
        const ta = document.getElementById('ins-body') as HTMLTextAreaElement | null;
        ta?.focus();
      });
      document.getElementById('ins-save-draft')?.addEventListener('click', () => {
        uiHooks.commitDraftNewNode();
        state.activeDrawer = 'none';
        state.inspectorNodeId = null;
        state.inspectorOrigNode = null;
        state.inspectorConfirmClose = false;
        uiHooks.renderAll();
      });
      const saveExistingInspectorNode = () => {
        const edited = {
          title: node.title,
          body: node.body,
          url: node.url ? normalizeUrl(node.url) : undefined,
          timelineId: node.timelineId,
          timelineT: node.timelineT,
          x: node.x,
          y: node.y,
          clusterId: node.clusterId,
          citation: node.citation,
          copyeditOnly: node.copyeditOnly,
        };
        restoreInspectorNode(node);
        pushUndo();
        node.title = edited.title;
        node.body = edited.body;
        node.url = edited.url;
        node.timelineId = edited.timelineId;
        node.timelineT = edited.timelineT;
        node.x = edited.x;
        node.y = edited.y;
        node.clusterId = edited.clusterId;
        node.citation = edited.citation;
        node.copyeditOnly = edited.copyeditOnly;
        uiHooks.persistStory(true);
        state.activeDrawer = 'none';
        state.inspectorNodeId = null;
        state.inspectorOrigNode = null;
        state.inspectorConfirmClose = false;
        uiHooks.renderAll();
        showStatus(`Saved "${node.title}".`, 1800, 'success');
      };
      if (!isDraftNew) {
        const saveBtn = document.getElementById('ins-save-existing') as HTMLButtonElement | null;
        saveBtn?.addEventListener('click', saveExistingInspectorNode);
      }
      document.getElementById('ins-approve')?.addEventListener('click', () => {
        pushUndo();
        node.tags = (node.tags || []).filter((t) => t !== 'unreviewed');
        uiHooks.persistStory(true);
        uiHooks.renderAll();
        showStatus('Marked finding as reviewed.', 2600, 'success');
      });
      const deleteNode = () => {
        pushUndo();
        state.deletedNodeIds.add(node.id);
        state.story.edges.forEach((e) => { if (e.sourceId === node.id || e.targetId === node.id) state.deletedEdgeIds.add(e.id); });
        state.story.nodes = state.story.nodes.filter((n) => n.id !== node.id);
        state.story.edges = state.story.edges.filter((e) => e.sourceId !== node.id && e.targetId !== node.id);
        state.selectedNodeId = null;
        state.activeDrawer = 'none';
        state.inspectorNodeId = null;
        state.inspectorOrigNode = null;
        state.inspectorConfirmClose = false;
        uiHooks.persistStory(true);
        uiHooks.renderAll();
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
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('ins-run-illustrate')?.addEventListener('click', () => void triggerIllustrateForNode(node));
      document.getElementById('ins-attach-ill-img')?.addEventListener('click', () => void uiHooks.openDirectoryPicker('node-image', state.workspaceDir, 'image', node.id));
      document.getElementById('ins-voice-record')?.addEventListener('click', () => void uiHooks.toggleRecordingForNode(node.id));
      document.getElementById('ins-voice-refresh-mics')?.addEventListener('click', async () => {
        try {
          const st = await callTool<{ recorder: RecorderStatus }>('app_record_status', {});
          state.recorder = st.recorder;
          renderDrawer();
          showStatus(`Found ${(state.recorder.devices || []).length} microphone(s).`, 1800, 'info');
        } catch (err: any) {
          showStatus(`Could not refresh microphones: ${err.message}`, 3000, 'danger');
        }
      });
      document.getElementById('ins-title')?.addEventListener('input', (e) => {
        node.title = (e.target as HTMLInputElement).value;
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-title')?.addEventListener('keydown', (e) => {
        if (isDraftNew && e.key === 'Enter') {
          e.preventDefault();
          uiHooks.resolveDraftNewNode(false);
          state.activeDrawer = 'none';
          state.inspectorNodeId = null;
          state.inspectorOrigNode = null;
          uiHooks.renderAll();
        }
      });
      document.getElementById('ins-url')?.addEventListener('input', (e) => {
        node.url = (e.target as HTMLInputElement).value;
        state.inspectorConfirmClose = false;
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-open-url')?.addEventListener('click', () => {
        if (node.url && /^https?:\/\//i.test(node.url) && state.hostCanOpenLinks) {
          void app.openLink({ url: node.url });
        }
      });
      document.getElementById('ins-open-version')?.addEventListener('click', () => {
        if (!node.versionId) return;
        state.activeDrawer = 'versions';
        state.selectedVersionId = node.versionId;
        state.inspectorNodeId = null;
        state.inspectorOrigNode = null;
        state.inspectorConfirmClose = false;
        renderDrawer();
        void loadVersionsList(false).then(() => loadVersionDetail(node.versionId!));
      });
      document.getElementById('ins-body')?.addEventListener('input', (e) => {
        node.body = (e.target as HTMLTextAreaElement).value;
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-citation')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        node.citation = checked;
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-copyedit-only')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        node.copyeditOnly = checked;
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      const onPosEnter = (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (isDraftNew) {
          uiHooks.commitDraftNewNode();
          state.activeDrawer = 'none';
          state.inspectorNodeId = null;
          state.inspectorOrigNode = null;
          uiHooks.renderAll();
        } else if (isInspectorNodeDirty(node)) {
          saveExistingInspectorNode();
        }
      };
      document.getElementById('ins-x')?.addEventListener('input', (e) => {
        const raw = (e.target as HTMLInputElement).value.trim();
        if (raw === '') return;
        const val = Number(raw);
        if (!Number.isFinite(val)) return;
        node.x = val;
        if (node.timelineId) {
          node.timelineT = timelineTFromX(node.x, state.story);
          const tEl = document.getElementById('ins-timeline-t') as HTMLInputElement | null;
          if (tEl) tEl.value = formatCoord(node.timelineT);
        }
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-x')?.addEventListener('keydown', onPosEnter);
      document.getElementById('ins-y')?.addEventListener('input', (e) => {
        const raw = (e.target as HTMLInputElement).value.trim();
        if (raw === '') return;
        const val = Number(raw);
        if (!Number.isFinite(val)) return;
        node.y = val;
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-y')?.addEventListener('keydown', onPosEnter);
      document.getElementById('ins-timeline-t')?.addEventListener('input', (e) => {
        const raw = (e.target as HTMLInputElement).value.trim();
        if (raw === '') return;
        const val = Number(raw);
        if (!Number.isFinite(val)) return;
        node.timelineT = clamp(val, 0, 100);
        state.inspectorConfirmClose = false;
        if (isDraftNew) {
          state.draftNewNodeDirty = true;
          uiHooks.renderCanvasOnly();
          return;
        }
        uiHooks.renderCanvasOnly();
        syncDirtyBtn();
      });
      document.getElementById('ins-timeline-t')?.addEventListener('keydown', onPosEnter);
      return;
    }

    if (state.selectedClusterId) {
      const cl = state.story.clusters.find((c) => c.id === state.selectedClusterId);
      if (!cl) { state.activeDrawer = 'none'; host.innerHTML = ''; return; }
      const members = state.story.nodes.filter((n) => n.clusterId === cl.id);
      const memberCount = members.length;
      host.innerHTML = `
        <div class="inline-drawer drawer-right">
          <div class="drawer-header">
            <span>Inspect Cluster</span>
            <button class="icon-btn" id="drawer-close" aria-label="Close cluster inspector">${icons.close(14)}</button>
          </div>
          <div class="drawer-body">
            <div style="font-size:11px;color:var(--ui-text-muted)">Drag the cluster title pill on the canvas to move all ${memberCount} member node(s) together.</div>
            <div class="field">
              <label for="cl-edit-title">Cluster Name</label>
              <input id="cl-edit-title" type="text" value="${escapeHtml(cl.title)}"/>
            </div>
            <div class="field">
              <label for="cl-edit-color">Accent Color</label>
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
              <div id="cl-edit-timeline-slot"></div>
            </div>
            ${cl.timelineId ? `
              <div class="field">
                <label for="cl-edit-t">Timeline Position (${Math.round(cl.timelineT ?? 50)}%)</label>
                <input id="cl-edit-t" type="range" min="0" max="100" value="${Math.round(cl.timelineT ?? 50)}"/>
              </div>
            ` : ''}
            ${memberCount >= 2 ? `
              <div class="section-divider"></div>
              <div class="field">
                <label>Align Members</label>
                <div class="align-btn-grid">
                  <button type="button" class="align-action-btn" data-cl-align="left" data-kit-tooltip="Align member cards left" aria-label="Align Left">${icons.alignLeft(14)}<span>Left</span></button>
                  <button type="button" class="align-action-btn" data-cl-align="center_x" data-kit-tooltip="Align member cards horizontal center" aria-label="Align Center Horizontal">${icons.alignCenterH(14)}<span>Center H</span></button>
                  <button type="button" class="align-action-btn" data-cl-align="right" data-kit-tooltip="Align member cards right" aria-label="Align Right">${icons.alignRight(14)}<span>Right</span></button>
                  <button type="button" class="align-action-btn" data-cl-align="top" data-kit-tooltip="Align member cards top" aria-label="Align Top">${icons.alignTop(14)}<span>Top</span></button>
                  <button type="button" class="align-action-btn" data-cl-align="center_y" data-kit-tooltip="Align member cards vertical center" aria-label="Align Center Vertical">${icons.alignCenterV(14)}<span>Center V</span></button>
                  <button type="button" class="align-action-btn" data-cl-align="bottom" data-kit-tooltip="Align member cards bottom" aria-label="Align Bottom">${icons.alignBottom(14)}<span>Bottom</span></button>
                </div>
              </div>
              <div class="field">
                <label>Distribute Members</label>
                <div class="row" style="gap:6px">
                  <button type="button" class="align-action-btn" data-cl-dist="horizontal" style="flex:1" data-kit-tooltip="Distribute member cards horizontally" aria-label="Distribute Horizontally">${icons.distributeH(14)}<span>Horizontal</span></button>
                  <button type="button" class="align-action-btn" data-cl-dist="vertical" style="flex:1" data-kit-tooltip="Distribute member cards vertically" aria-label="Distribute Vertically">${icons.distributeV(14)}<span>Vertical</span></button>
                </div>
              </div>
              <div class="field">
                <label for="cl-dist-gap">Spacing Gap (px, optional)</label>
                <input id="cl-dist-gap" type="number" step="4" placeholder="Auto (even spacing)" value="${escapeHtml(state.alignGapPx)}"/>
              </div>
              <button type="button" class="btn-secondary" id="cl-select-members">Select All ${memberCount} Members</button>
            ` : ''}
            <div class="section-divider"></div>
            <div class="row-between">
              <button class="btn-secondary" id="cl-connect">${icons.connect(14)}<span>Connect From Cluster</span></button>
              <button class="btn-danger" id="cl-delete">${icons.trash(14)}<span>Delete Cluster</span></button>
            </div>
          </div>
        </div>
      `;
      document.getElementById('drawer-close')?.addEventListener('click', () => { state.activeDrawer = 'none'; renderDrawer(); });
      document.getElementById('cl-edit-title')?.addEventListener('input', (e) => {
        cl.title = (e.target as HTMLInputElement).value;
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('cl-edit-color')?.addEventListener('change', (e) => {
        pushUndo();
        cl.color = (e.target as HTMLSelectElement).value;
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory(true);
      });
      document.getElementById('cl-edit-timeline-slot')?.appendChild(
        createFilterCombobox({
          id: 'cl-edit-timeline',
          ariaLabel: 'Timeline Anchor',
          options: buildTimelineOptionsList({ floatingFirst: true }),
          value: cl.timelineId || '',
          onChange: (val) => {
            pushUndo();
            cl.timelineId = val;
            if (cl.timelineId && cl.timelineT == null) {
              const sw = spineWidth(state.story);
              const avgX = members.length > 0 ? members.reduce((acc, n) => acc + n.x, 0) / members.length : SPINE_X0 + sw / 2;
              cl.timelineT = Math.max(0, Math.min(100, ((avgX - SPINE_X0) / sw) * 100));
            }
            uiHooks.persistStory(true);
            uiHooks.renderAll();
          },
        }).element,
      );
      document.getElementById('cl-edit-t')?.addEventListener('input', (e) => {
        cl.timelineT = Number((e.target as HTMLInputElement).value);
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('cl-dist-gap')?.addEventListener('input', (e) => {
        state.alignGapPx = (e.target as HTMLInputElement).value;
      });
      const memberIds = members.map((m) => m.id);
      host.querySelectorAll('[data-cl-align]').forEach((el) => {
        el.addEventListener('click', () => {
          const mode = (el as HTMLElement).dataset.clAlign as AlignMode;
          pushUndo();
          const moved = alignNodes(state.story, memberIds, mode);
          if (moved > 0) {
            if (mode === 'left' || mode === 'center_x' || mode === 'right') {
              syncAnchoredClusterTimelineT(state.story, cl.id);
            }
            uiHooks.persistStory(true);
            uiHooks.renderAll();
            showStatus(`Aligned ${moved} cards in "${cl.title}".`, 2200, 'success');
          }
        });
      });
      host.querySelectorAll('[data-cl-dist]').forEach((el) => {
        el.addEventListener('click', () => {
          const mode = (el as HTMLElement).dataset.clDist as DistributeMode;
          const gapInput = document.getElementById('cl-dist-gap') as HTMLInputElement | null;
          const raw = (gapInput ? gapInput.value : state.alignGapPx).trim();
          state.alignGapPx = raw;
          const gapPx = raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
          if (gapPx === undefined && memberIds.length < 3) {
            showStatus('Enter a pixel gap or add a 3rd card to distribute evenly.', 3000, 'info');
            return;
          }
          pushUndo();
          const moved = distributeNodes(state.story, memberIds, mode, gapPx);
          if (moved > 0) {
            if (mode === 'horizontal') {
              syncAnchoredClusterTimelineT(state.story, cl.id);
            }
            uiHooks.persistStory(true);
            uiHooks.renderAll();
            const suffix = gapPx !== undefined ? ` (${gapPx} px gap)` : '';
            showStatus(`Distributed ${moved} cards in "${cl.title}" ${mode === 'horizontal' ? 'horizontally' : 'vertically'}${suffix}.`, 2200, 'success');
          }
        });
      });
      document.getElementById('cl-select-members')?.addEventListener('click', () => {
        state.selectedClusterId = null;
        state.selectedNodeIds = [...memberIds];
        state.selectedNodeId = memberIds[memberIds.length - 1] ?? null;
        state.activeDrawer = 'none';
        uiHooks.renderAll();
      });
      document.getElementById('cl-connect')?.addEventListener('click', () => {
        state.branchMode = false;
        state.connectMode = true;
        state.connectStyle = 'solid';
        state.connectFromId = cl.id;
        state.activeDrawer = 'none';
        uiHooks.renderAll();
      });
      document.getElementById('cl-delete')?.addEventListener('click', () => {
        pushUndo();
        state.deletedClusterIds.add(cl.id);
        state.story.edges.forEach((e) => { if (e.sourceId === cl.id || e.targetId === cl.id) state.deletedEdgeIds.add(e.id); });
        state.story.clusters = state.story.clusters.filter((c) => c.id !== cl.id);
        state.story.nodes.forEach((n) => { if (n.clusterId === cl.id) n.clusterId = ''; });
        state.story.edges = state.story.edges.filter((e) => e.sourceId !== cl.id && e.targetId !== cl.id);
        state.selectedClusterId = null;
        state.activeDrawer = 'none';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      return;
    }

    if (state.selectedEdgeId) {
      const edge = state.story.edges.find((e) => e.id === state.selectedEdgeId);
      if (!edge) { state.activeDrawer = 'none'; host.innerHTML = ''; return; }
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
      document.getElementById('drawer-close')?.addEventListener('click', () => { state.activeDrawer = 'none'; renderDrawer(); });
      document.getElementById('edge-label')?.addEventListener('input', (e) => {
        edge.label = (e.target as HTMLInputElement).value;
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('edge-style-solid')?.addEventListener('click', () => {
        pushUndo();
        edge.style = 'solid';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('edge-style-arc')?.addEventListener('click', () => {
        pushUndo();
        edge.style = 'arc';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('edge-dir-one')?.addEventListener('click', () => {
        pushUndo();
        edge.direction = 'directed';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('edge-dir-both')?.addEventListener('click', () => {
        pushUndo();
        edge.direction = 'bidirectional';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('edge-delete')?.addEventListener('click', () => {
        pushUndo();
        state.deletedEdgeIds.add(edge.id);
        state.story.edges = state.story.edges.filter((e) => e.id !== edge.id);
        state.selectedEdgeId = null;
        state.activeDrawer = 'none';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      return;
    }

    if (state.selectedTimelineId) {
      const tl = state.story.timelines.find((t) => t.id === state.selectedTimelineId);
      if (!tl) { state.activeDrawer = 'none'; host.innerHTML = ''; return; }
      const isMain = tl.id === 'main';
      const defaults = defaultCoverMeta(state.materialiseFormat, isMain);
      const coverRole = tl.heroRole?.trim() || defaults.role;
      const coverAspect = tl.heroAspect?.trim() || defaults.aspect;
      const coverAspects = ['16:9', '2:3', '3:4', '1:1', '4:3'];
      if (tl.heroRelPath) void loadPreviewForRelPath(tl.heroRelPath, tl.heroMimeType);
      const heroPreview = tl.heroRelPath ? getPreviewCache(`${state.story.folderPath}:${tl.heroRelPath}`) : undefined;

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
                <label>Timeline Length (${Math.round(spineWidth(state.story))} px)</label>
                <div class="row">
                  <button class="btn-secondary" id="tl-shorten" data-kit-tooltip="Shorten timeline by 360px">- Shorten</button>
                  <input id="tl-length" type="range" min="600" max="6000" step="60" value="${Math.round(spineWidth(state.story))}" style="flex:1"/>
                  <button class="btn-secondary" id="tl-extend" data-kit-tooltip="Extend timeline by 360px">+ Extend</button>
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
                <button class="btn-secondary" id="tl-hero-attach" data-kit-tooltip="Attach an existing local image">${icons.image(14)}<span>Attach</span></button>
                ${tl.heroRelPath ? `<button class="btn-danger" id="tl-hero-clear" data-kit-tooltip="Remove cover image" aria-label="Remove cover image" style="padding:6px 8px">${icons.trash(13)}</button>` : ''}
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
      document.getElementById('drawer-close')?.addEventListener('click', () => { state.activeDrawer = 'none'; renderDrawer(); });
      document.getElementById('tl-title')?.addEventListener('input', (e) => {
        tl.title = (e.target as HTMLInputElement).value;
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('tl-narrative')?.addEventListener('input', (e) => {
        tl.narrative = (e.target as HTMLTextAreaElement).value;
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('tl-extend')?.addEventListener('click', () => {
        pushUndo();
        resizeStorySpine(state.story, spineWidth(state.story) + 360);
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('tl-shorten')?.addEventListener('click', () => {
        pushUndo();
        resizeStorySpine(state.story, spineWidth(state.story) - 360);
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('tl-length')?.addEventListener('input', (e) => {
        resizeStorySpine(state.story, Number((e.target as HTMLInputElement).value));
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      host.querySelectorAll('[data-cover-aspect]').forEach((el) => {
        el.addEventListener('click', () => {
          tl.heroAspect = (el as HTMLElement).dataset.coverAspect || '16:9';
          tl.heroRole = tl.heroRole || defaults.role;
          uiHooks.persistStory(true);
          renderDrawer();
        });
      });
      document.getElementById('tl-hero-prompt')?.addEventListener('input', (e) => {
        tl.heroPrompt = (e.target as HTMLTextAreaElement).value;
        uiHooks.persistStory();
      });
      document.getElementById('tl-hero-generate')?.addEventListener('click', () => void triggerHeroForTimeline(tl));
      document.getElementById('tl-hero-attach')?.addEventListener('click', () => void uiHooks.openDirectoryPicker('hero', state.workspaceDir, 'image', tl.id));
      document.getElementById('tl-hero-clear')?.addEventListener('click', () => {
        pushUndo();
        tl.heroRelPath = '';
        tl.heroAbsPath = '';
        tl.heroMimeType = '';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
      document.getElementById('tl-fork')?.addEventListener('input', (e) => {
        tl.forkT = Number((e.target as HTMLInputElement).value);
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('tl-merge')?.addEventListener('input', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        tl.mergeT = v > tl.forkT + 8 ? v : null;
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('tl-offset')?.addEventListener('input', (e) => {
        tl.offsetY = Number((e.target as HTMLInputElement).value);
        uiHooks.renderCanvasOnly();
        uiHooks.persistStory();
      });
      document.getElementById('tl-delete')?.addEventListener('click', () => {
        pushUndo();
        state.deletedTimelineIds.add(tl.id);
        state.story.timelines = state.story.timelines.filter((t) => t.id !== tl.id);
        state.story.nodes.forEach((n) => { if (n.timelineId === tl.id) n.timelineId = ''; });
        state.selectedTimelineId = null;
        state.activeDrawer = 'none';
        uiHooks.persistStory(true);
        uiHooks.renderAll();
      });
    }
  }
}
