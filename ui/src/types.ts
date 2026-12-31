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

export type NodeKind = 'note' | 'voice' | 'image' | 'video' | 'file' | 'url' | 'research' | 'task' | 'version';

export interface SkillBindings {
  preActivate?: string[];
  byCardType?: Partial<Record<NodeKind, string[]>>;
  review?: string[];
}
export type EdgeDirection = 'directed' | 'bidirectional';
export type EdgeStyle = 'solid' | 'arc';

export interface Timeline {
  id: string;
  title: string;
  narrative?: string;
  heroRelPath?: string;
  heroAbsPath?: string;
  heroMimeType?: string;
  heroPrompt?: string;
  heroAspect?: string;
  heroRole?: string;
  parentId?: string;
  forkT: number;
  mergeT?: number | null;
  offsetY: number;
  length?: number;
  color?: string;
}

export interface StoryNode {
  id: string;
  kind: NodeKind;
  title: string;
  body?: string;
  url?: string;
  versionId?: string;
  assetRelPath?: string;
  assetAbsPath?: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
  timelineId?: string;
  timelineT: number;
  x: number;
  y: number;
  clusterId?: string;
  tags?: string[];
  citation?: boolean;
  copyeditOnly?: boolean;
  createdAt: string;
}

export interface StoryEdge {
  id: string;
  sourceId: string;
  targetId: string;
  direction: EdgeDirection;
  style?: EdgeStyle;
  label?: string;
}

export interface StoryCluster {
  id: string;
  title: string;
  color?: string;
  description?: string;
  timelineId?: string;
  timelineT?: number;
}

export interface SkillInfo {
  name: string;
  description?: string;
  source: 'user' | 'plugin' | 'workspace';
}

export interface Story {
  version: number;
  revision?: number;
  id: string;
  title: string;
  slug: string;
  description?: string;
  skillBindings?: SkillBindings;
  folderPath: string;
  updatedAt: string;
  timelines: Timeline[];
  nodes: StoryNode[];
  edges: StoryEdge[];
  clusters: StoryCluster[];
}

export interface WorkspaceInfo {
  rootDir?: string;
  isWorktree?: boolean;
  mainRepo?: string;
  branch?: string;
  scopeKey: string;
  label: string;
}

export interface StorySummary {
  id: string;
  title: string;
  slug: string;
  folderPath: string;
  projectName?: string;
  nodeCount: number;
  updatedAt: string;
  scope: 'workspace' | 'worktree' | 'main-repo' | 'recent' | 'scratch';
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  isStory?: boolean;
}

export interface AudioDevice {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface RecorderStatus {
  available: boolean;
  backend: string;
  detail: string;
  recording: boolean;
  elapsedSec?: number;
  outputPath?: string;
  storyDir?: string;
  devices?: AudioDevice[];
}

export interface Preferences {
  defaultFormat?: string;
  microphoneId?: string;
  snapToTimeline: boolean;
  showGrid: boolean;
  toolbarLayout?: 'scroll' | 'wrap';
  theme?: 'system' | 'light' | 'dark';
}

export interface SettingsSnapshot {
  defaults: Record<string, any>;
  global: Record<string, any>;
  workspace: Record<string, any>;
  effective: Record<string, any>;
  overrides: string[];
  global_path: string;
  workspace_path?: string;
  workspace_bound: boolean;
}

export interface BootstrapPayload {
  story?: Story | null;
  needsWorkspace?: boolean;
  workspaceBound?: boolean;
  isScratch?: boolean;
  scratchSessionId?: string;
  scratchResourceUri?: string;
  savedPath?: string;
  stories: StorySummary[];
  availableSkills?: SkillInfo[];
  workspaceDir: string;
  homeDir?: string;
  workspaceInfo?: WorkspaceInfo;
  preferences: Preferences;
  settings?: SettingsSnapshot | null;
  settingsDigest?: string;
  recorder: RecorderStatus;
}

export type VersionVerdict = 'unreviewed' | 'accepted' | 'partial' | 'rejected';

export interface VersionMeta {
  id: string;
  kind: 'materialise' | 'safety_restore';
  createdAt: string;
  updatedAt: string;
  storyRevision: number;
  storyTitle: string;
  targetFormat?: string;
  customFormat?: string;
  parentVersion?: string;
  verdict: VersionVerdict;
  reviewNotes?: string;
  outputPath?: string;
  nodeCount: number;
  timelineCount: number;
  edgeCount: number;
  clusterCount: number;
  hasStoryIR: boolean;
  hasDraft: boolean;
}

export interface VersionDetail {
  meta: VersionMeta;
  story: Story;
  storyIR?: string;
  draft?: string;
  hasManifest: boolean;
}
