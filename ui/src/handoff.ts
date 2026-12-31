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

import { Story, StoryNode, Timeline } from './types';
import { icons } from './icons';
import {
  app,
  callTool,
  defaultCoverMeta,
  ensureSkillBindings,
  escapeHtml,
  showStatus,
  state,
  storySkills,
  uiHooks,
} from './state';

export function buildCanonicalEnvelope(
  contextType: string,
  userNote: string,
  manifestPath?: string,
  extraContext?: string,
  explicitTarget?: string,
  omitSelectedTarget = false,
  resourceUri?: string,
): string {
  const lines: string[] = [`[Ghostwriter · ${contextType}]`];
  if (userNote.trim()) lines.push(userNote.trim());
  const effectiveResourceUri = resourceUri || (state.isScratch ? state.scratchResourceUri : '');
  if (effectiveResourceUri) {
    lines.push(`Resource: ${effectiveResourceUri}`);
  } else if (manifestPath || state.story.folderPath) {
    lines.push(`File: ${manifestPath || `${state.story.folderPath}/story.json`}`);
  }
  if (state.workspaceInfo.isWorktree) {
    lines.push(`Worktree: ${state.workspaceInfo.branch || 'detached'} (linked)`);
  }
  const activeSkills = storySkills();
  if (activeSkills.length > 0) lines.push(`Skills: ${activeSkills.join(', ')}`);
  if (explicitTarget) {
    lines.push(`Target: ${explicitTarget}`);
  } else if (!omitSelectedTarget && state.selectedNodeId) {
    const n = state.story.nodes.find((x) => x.id === state.selectedNodeId);
    if (n) lines.push(`Target: node ${n.id} (${n.kind}: ${n.title})`);
  }
  const summary = extraContext ||
    `Story "${state.story.title}" with ${state.story.timelines.length} timeline(s), ${state.story.nodes.length} node(s), ${state.story.edges.length} edge(s), ${state.story.clusters.length} cluster(s).`;
  lines.push(`Context: ${summary}`);
  return lines.join('\n');
}

export function refreshHostCapabilities(): void {
  if (!state.connected) return;
  const caps = app.getHostCapabilities() as Record<string, any> | undefined;
  state.hostCanMessage = Boolean(caps?.message);
  state.hostCanContext = Boolean(caps?.updateModelContext);
  state.hostCanResourceLink = Boolean(caps?.updateModelContext?.resourceLink);
  state.hostCanOpenLinks = Boolean(caps?.openLinks);
}

async function flushStoryBeforeHandoff(): Promise<void> {
  if (!state.story.folderPath) return;
  if (state.saveDebounce) {
    window.clearTimeout(state.saveDebounce);
    state.saveDebounce = null;
  }
  try {
    const res = await callTool<{ story?: Story }>('app_save_story', {
      story: state.story,
      baseRevision: state.story.revision || 0,
    });
    if (res?.story) {
      state.story.revision = res.story.revision;
      state.story.updatedAt = res.story.updatedAt;
    }
  } catch {
    // Allow handoff to proceed if disk flush hits a transient error.
  }
}

export async function dispatchAgentMessage(envelope: string, successStatus: string): Promise<boolean> {
  refreshHostCapabilities();
  if (!state.hostCanMessage) {
    showStatus('Cannot send: no conversation is attached to this Ghostwriter pane. Open Ghostwriter inside a Host AI conversation to send tasks or materialise.', 6000, 'warning');
    renderZone4();
    return false;
  }
  try {
    const res = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: envelope }] });
    if (res?.isError) {
      showStatus('Message not delivered: no active conversation found for this window. Start or focus a chat in this window, then try again.', 6000, 'danger');
      return false;
    }
    showStatus(successStatus, 2600, 'success');
    return true;
  } catch (err: any) {
    showStatus(`Send failed: ${err?.message || 'could not reach active conversation'}`, 6000, 'danger');
    return false;
  }
}

export async function triggerResearchForNode(node: StoryNode): Promise<void> {
  if (!state.story.folderPath) return;
  try {
    await callTool('app_save_story', { story: state.story, baseRevision: state.story.revision || 0 });
    const query = node.body?.trim() ? `${node.title} (${node.body.trim()})` : node.title;
    const note = `Research topic: "${query}". Use web search or a research agent to gather key facts, references, and primary sources. For each finding, call add_story_node (story_dir="${state.story.folderPath}", kind="url" or "note", tags=["research-finding","unreviewed"], cluster_id="${node.clusterId || ''}", placed near x=${Math.round(node.x)}, y=${Math.round(node.y)}) and link it to ${node.id} with connect_story_nodes, then call open_ghostwriter(story_dir="${state.story.folderPath}") so I can review the cards on the canvas.`;
    const envelope = buildCanonicalEnvelope(
      'Research',
      note,
      `${state.story.folderPath}/story.json`,
      `Research topic node ${node.id} in "${state.story.title}" (${state.story.folderPath}).`,
      `node ${node.id} (research: ${node.title})`,
    );
    await dispatchAgentMessage(envelope, 'Research dispatched to Host AI. New cards will appear on the canvas.');
  } catch (err: any) {
    showStatus(`Research handoff failed: ${err.message}`, 4500, 'danger');
  }
}

export async function handleMaterialiseSubmit(): Promise<void> {
  if (!state.story.folderPath) return;
  try {
    showStatus('Writing materialise manifest…', 0, 'info');
    const activeSkills = storySkills();
    const res = await callTool<{ story?: Story; versionId?: string; manifestPath: string; manifestResourceUri?: string; manifest: any }>('app_materialise', {
      story: state.story,
      baseRevision: state.story.revision || 0,
      targetFormat: state.materialiseFormat,
      customFormat: state.materialiseCustom,
      instructions: state.materialiseInstructions,
      outputPath: state.materialiseOutput,
      skillBindings: ensureSkillBindings(),
    });
    if (res?.story) {
      state.story = res.story;
      ensureSkillBindings();
    }
    state.preferences.defaultFormat = state.materialiseFormat;
    void callTool('app_save_preferences', { preferences: state.preferences });

    const formatLabel = state.materialiseFormat === 'custom' && state.materialiseCustom.trim()
      ? state.materialiseCustom.trim()
      : state.materialiseFormat.replace('_', ' ');
    const versionId = res.versionId || res.manifest?.versionId || '';
    const versionInstructions = versionId
      ? ` Snapshot ${versionId} was auto-saved under versions/${versionId}/. Persist Phase 1 Story IR and Phase 2 draft into this snapshot by calling story_versions(action="save_output", story_dir="${state.story.folderPath}", version_id="${versionId}", story_ir="<phase 1 IR markdown>", draft="<phase 2 draft markdown>", output_path="<saved draft path>").`
      : '';
    const assetCount = res.manifest?.assets?.length || 0;
    const pendingTaskCount = res.manifest?.pendingTasks?.length || 0;
    const resolved: Array<{ name: string; path?: string }> = res.manifest?.resolvedSkills || [];
    const skillInstructions = activeSkills.length > 0
      ? ` Follow Ghostwriter's 3-phase Materialise workflow (skills/ghostwriter/SKILL.md) to load resolvedSkills[] in their proper phases (${resolved.map((s) => s.path ? `${s.name}: ${s.path}` : s.name).join('; ')}) so raw canvas material stays isolated from the voice draft.`
      : ` Follow Ghostwriter's 3-phase Materialise workflow (skills/ghostwriter/SKILL.md) so raw canvas material stays isolated from the voice draft.`;
    const taskInstructions = pendingTaskCount > 0
      ? ` Process the ${pendingTaskCount} pending task card(s) listed in pendingTasks[] in materialise.json during Phase 1 (updating the canvas and marking executed task cards with tags=["task-done"]).`
      : '';
    const hasCitations = state.story.nodes.some((n) => n.kind === 'note' && n.citation);
    const hasCopyeditOnly = state.story.nodes.some((n) => n.kind === 'note' && n.copyeditOnly);
    const flagParts: string[] = [];
    if (hasCitations) flagParts.push('preserve any note with citation:true verbatim (exact full quote, no paraphrasing)');
    if (hasCopyeditOnly) flagParts.push('treat any note with copyeditOnly:true at face value (fix typos/grammar only without changing tone, voice, or phrasing)');
    const flagInstructions = flagParts.length > 0 ? ` Editorial note flags: ${flagParts.join('; ')}.` : '';
    const note = `Materialise "${state.story.title}" as a ${formatLabel}. Read materialise.json and every attached asset file listed in assets[], honouring timeline order, branches, clusters, and edge relationships (including node-to-node, cluster-to-node, node-to-cluster, and cluster-to-cluster links and dashed callback arcs).${flagInstructions}${taskInstructions}${skillInstructions}${versionInstructions}${state.materialiseInstructions.trim() ? ` Style notes: ${state.materialiseInstructions.trim()}` : ''}${state.materialiseOutput.trim() ? ` Save output to: ${state.materialiseOutput.trim()}` : ''}`;
    const envelope = buildCanonicalEnvelope(
      'Materialise',
      note,
      res.manifestPath,
      `${state.story.timelines.length} timeline(s), ${state.story.nodes.length} node(s), ${assetCount} local asset file(s), ${state.story.edges.length} edge(s).`,
      undefined,
      true,
      res.manifestResourceUri,
    );

    const sent = await dispatchAgentMessage(envelope, 'Sent to Host AI to materialise.');
    if (sent) {
      state.activeDrawer = 'none';
      uiHooks.renderDrawer();
    } else {
      showStatus(`Manifest saved to ${res.manifestPath}, but message could not be sent to a conversation. Open a chat in this window and retry.`, 6500, 'warning');
    }
  } catch (err: any) {
    showStatus(`Materialise failed: ${err.message}`, 5000, 'danger');
  }
}

export async function handleDockAttach(): Promise<void> {
  refreshHostCapabilities();
  if (!state.hostCanContext) {
    showStatus('Attach is unavailable: no active conversation in this window.', 5000, 'warning');
    return;
  }
  try {
    await flushStoryBeforeHandoff();
    const input = document.getElementById('dock-input') as HTMLInputElement | null;
    const note = input?.value || '';
    const text = buildCanonicalEnvelope('Story Context', note);
    const selNode = state.selectedNodeId ? state.story.nodes.find((n) => n.id === state.selectedNodeId) : undefined;
    const chipLabel = selNode ? `Ghostwriter: ${selNode.title}` : `Ghostwriter: ${state.story.title}`;
    const attachScratchLink = Boolean(state.isScratch && state.scratchResourceUri && state.hostCanResourceLink);
    const uiMeta = attachScratchLink
      ? { label: chipLabel, group: 'ghostwriter-scratch' }
      : { label: chipLabel };
    const content: any[] = [{
      type: 'text',
      text,
      _meta: { 'com.google.antigravity/ui': uiMeta },
    }];
    if (attachScratchLink) {
      content.push({
        type: 'resource_link',
        uri: state.scratchResourceUri,
        name: `${state.story.title} (story.json)`,
        mimeType: 'application/json',
        _meta: { 'com.google.antigravity/ui': uiMeta },
      });
    }
    const res = await app.updateModelContext({ content }) as { isError?: boolean } | undefined;
    if (res?.isError) {
      showStatus('Attach failed: no active conversation found for this window.', 5000, 'danger');
      return;
    }
    state.attachedSummary = state.selectedNodeId
      ? `Attached node + "${state.story.title}"`
      : `Attached "${state.story.title}"`;
    renderZone4();
  } catch (err: any) {
    showStatus(`Attach failed: ${err?.message || 'unable to attach context'}`, 5000, 'danger');
  }
}

export async function handleDockClear(): Promise<void> {
  if (!state.hostCanContext) return;
  try {
    const res = await app.updateModelContext({ content: [] }) as { isError?: boolean } | undefined;
    if (res?.isError) {
      showStatus('Clear failed: no active conversation found for this window.', 5000, 'danger');
      return;
    }
    state.attachedSummary = '';
    renderZone4();
  } catch (err: any) {
    showStatus(`Clear failed: ${err?.message || 'unable to clear context'}`, 5000, 'danger');
  }
}

export async function handleDockSend(): Promise<void> {
  await flushStoryBeforeHandoff();
  const input = document.getElementById('dock-input') as HTMLInputElement | null;
  const note = input?.value.trim() || `Review the current "${state.story.title}" storyboard and suggest next beats or connections.`;
  const text = buildCanonicalEnvelope('Canvas Note', note);
  const sent = await dispatchAgentMessage(text, 'Sent to Host AI.');
  if (sent && input) input.value = '';
}

export function describeTaskScope(node: StoryNode): {
  clusterTitle: string;
  clusterPeers: StoryNode[];
  connectedNodes: StoryNode[];
  summaryText: string;
} {
  const cluster = node.clusterId ? state.story.clusters.find((c) => c.id === node.clusterId) : undefined;
  const clusterPeers = cluster
    ? state.story.nodes.filter((n) => n.clusterId === cluster.id && n.id !== node.id)
    : [];
  const connectedIds = new Set<string>();
  for (const e of state.story.edges) {
    if (e.sourceId === node.id) connectedIds.add(e.targetId);
    if (e.targetId === node.id) connectedIds.add(e.sourceId);
  }
  const connectedNodes = state.story.nodes.filter((n) => connectedIds.has(n.id));
  const connectedClusters = state.story.clusters.filter((c) => connectedIds.has(c.id));
  const parts: string[] = [];
  if (cluster) parts.push(`Cluster "${cluster.title}" (${clusterPeers.length} peer card${clusterPeers.length === 1 ? '' : 's'})`);
  if (connectedClusters.length > 0) parts.push(`Connected to cluster${connectedClusters.length === 1 ? '' : 's'} ${connectedClusters.map((c) => `"${c.title}"`).join(', ')}`);
  if (connectedNodes.length > 0) parts.push(`Connected to ${connectedNodes.length} card${connectedNodes.length === 1 ? '' : 's'} (${connectedNodes.map((n) => `"${n.title}"`).slice(0, 3).join(', ')}${connectedNodes.length > 3 ? '…' : ''})`);
  const summaryText = parts.length > 0
    ? parts.join(' · ')
    : 'Not linked to a cluster or card yet (operates on its timeline position or the whole story).';
  return { clusterTitle: cluster?.title || '', clusterPeers, connectedNodes, summaryText };
}

export async function triggerTaskForNode(node: StoryNode): Promise<void> {
  if (!state.story.folderPath) return;
  try {
    await callTool('app_save_story', { story: state.story, baseRevision: state.story.revision || 0 });
    const scope = describeTaskScope(node);
    const instruction = node.body?.trim() ? `${node.title}: ${node.body.trim()}` : node.title;
    const scopeDetail = [
      scope.clusterTitle ? `Cluster "${scope.clusterTitle}" members: ${scope.clusterPeers.map((n) => `${n.id} ("${n.title}")`).join(', ') || 'none'}.` : '',
      scope.connectedNodes.length > 0 ? `Connected cards: ${scope.connectedNodes.map((n) => `${n.id} ("${n.title}")`).join(', ')}.` : '',
    ].filter(Boolean).join(' ');
    const note = `Execute canvas task "${instruction}". Read story.json and inspect the target scope (${scopeDetail || 'entire story / timeline position'}). Perform the requested canvas transformation directly using Ghostwriter's CRUD tools (add_story_node, update_story_node, delete_story_node, connect_story_nodes, update_story_cluster, etc.). When finished, mark this task card done with update_story_node(story_dir="${state.story.folderPath}", node_id="${node.id}", tags=["task-done"]) (or delete it if the task replaced it) and call open_ghostwriter(story_dir="${state.story.folderPath}") so I can see the updated canvas live.`;
    const envelope = buildCanonicalEnvelope(
      'Task',
      note,
      `${state.story.folderPath}/story.json`,
      `Task card ${node.id} in "${state.story.title}" (${state.story.folderPath}). ${scope.summaryText}`,
      `node ${node.id} (task: ${node.title})`,
    );
    await dispatchAgentMessage(envelope, 'Task dispatched to Host AI. Canvas will update automatically.');
  } catch (err: any) {
    showStatus(`Task handoff failed: ${err.message}`, 4500, 'danger');
  }
}

export async function triggerIllustrateForNode(node: StoryNode): Promise<void> {
  if (!state.story.folderPath) return;
  try {
    await callTool('app_save_story', { story: state.story, baseRevision: state.story.revision || 0 });
    const brief = node.body?.trim() ? `${node.title}: ${node.body.trim()}` : node.title;
    const tagSummary = node.tags && node.tags.length > 0 ? ` Tags/specs: ${node.tags.join(', ')}.` : '';
    const note = `Generate an image/diagram using Nano Banana 3 for "${brief}".${tagSummary} Inspect story.json and any nodes connected to ${node.id} (or sharing its cluster) so the visual accurately reflects the surrounding concepts. Keep the visual clean, legible on light and dark themes, and focused on one clear concept. Save the generated PNG, then attach it directly to this card with update_story_node(story_dir="${state.story.folderPath}", node_id="${node.id}", file_path="<generated_png_path>", tags=["nano-banana-3","unreviewed"]) and call open_ghostwriter(story_dir="${state.story.folderPath}") so I can preview and review it on the canvas.`;
    const envelope = buildCanonicalEnvelope(
      'Illustrate',
      note,
      `${state.story.folderPath}/story.json`,
      `Image/diagram card ${node.id} in "${state.story.title}" (${state.story.folderPath}).`,
      `node ${node.id} (image: ${node.title})`,
    );
    await dispatchAgentMessage(envelope, 'Illustration request sent to Nano Banana 3.');
  } catch (err: any) {
    showStatus(`Illustrate handoff failed: ${err.message}`, 4500, 'danger');
  }
}

export async function triggerHeroForTimeline(tl: Timeline): Promise<void> {
  if (!state.story.folderPath) return;
  try {
    const defaults = defaultCoverMeta(state.materialiseFormat, tl.id === 'main');
    const role = tl.heroRole?.trim() || defaults.role;
    const aspect = tl.heroAspect?.trim() || defaults.aspect;
    tl.heroRole = role;
    tl.heroAspect = aspect;
    await callTool('app_save_story', { story: state.story, baseRevision: state.story.revision || 0 });
    const promptPart = tl.heroPrompt?.trim()
      ? ` Visual direction: ${tl.heroPrompt.trim()}.`
      : '';
    const arcPart = tl.narrative?.trim()
      ? ` Narrative arc: ${tl.narrative.trim()}.`
      : '';
    const note = `Generate a ${aspect} ${role} using Nano Banana 3 for "${state.story.title}" (${tl.title}).${promptPart}${arcPart} Read story.json to capture the overarching theme in one clear, uncluttered visual concept (not a laundry list of icons) that fits a ${role} and reads cleanly on light and dark backgrounds. Save the generated PNG, then attach it directly to the timeline with update_story_timeline(story_dir="${state.story.folderPath}", timeline_id="${tl.id}", hero_file_path="<generated_png_path>", hero_role="${role}", hero_aspect="${aspect}") and call open_ghostwriter(story_dir="${state.story.folderPath}") so I can preview it in the Timeline Inspector.`;
    const envelope = buildCanonicalEnvelope(
      'Illustrate',
      note,
      `${state.story.folderPath}/story.json`,
      `${role} (${aspect}) for timeline ${tl.id} ("${tl.title}") in "${state.story.title}".`,
      `timeline ${tl.id} (${role})`,
    );
    await dispatchAgentMessage(envelope, `${role} (${aspect}) request sent to Nano Banana 3.`);
  } catch (err: any) {
    showStatus(`Cover visual handoff failed: ${err.message}`, 4500, 'danger');
  }
}

export function renderZone4(): void {
  const z4 = document.getElementById('zone4');
  if (!z4) return;
  if (!state.hostCanMessage && !state.hostCanContext) {
    z4.style.display = 'flex';
    z4.innerHTML = `<div style="font-size:11px;color:var(--ui-text-muted);padding:4px 8px">No active conversation in this window. Open Ghostwriter inside a Host AI conversation to send tasks or materialise.</div>`;
    return;
  }
  z4.style.display = 'flex';
  z4.innerHTML = `
    ${state.attachedSummary ? `
      <div class="attached-banner">
        <span>${escapeHtml(state.attachedSummary)}</span>
        <button class="btn-secondary" id="btn-clear-attach" style="padding:2px 7px;font-size:11px">Clear</button>
      </div>
    ` : ''}
    <div class="dock-row">
      <input id="dock-input" class="dock-input" type="text" placeholder="Ask Host AI about this timeline or selection…"/>
      ${state.hostCanContext ? `<button class="btn-secondary" id="btn-dock-attach" data-kit-tooltip="Attach context to your next chat message" data-kit-kbd="⇧⌘↵">${icons.attach(14)}<span>Attach</span></button>` : ''}
      ${state.hostCanMessage ? `<button class="btn-primary" id="btn-dock-send" data-kit-tooltip="Send now to chat" data-kit-kbd="⌘↵">${icons.send(14)}<span>Send</span></button>` : ''}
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
