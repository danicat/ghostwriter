// Copyright 2026 Daniela Petruzalek
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package story

import (
	"strings"
	"time"
)

// NodeKind identifies the multimodal asset type of a canvas node.
type NodeKind string

const (
	KindNote         NodeKind = "note"
	KindVoice        NodeKind = "voice"
	KindImage        NodeKind = "image"
	KindVideo        NodeKind = "video"
	KindFile         NodeKind = "file"
	KindURL          NodeKind = "url"
	KindResearch NodeKind = "research"
	KindTask     NodeKind = "task"
	KindVersion  NodeKind = "version"
)

// SkillBindings maps installed Agent Skills to lifecycle hooks and card types.
type SkillBindings struct {
	PreActivate []string              `json:"preActivate,omitempty"`
	ByCardType  map[NodeKind][]string `json:"byCardType,omitempty"`
	Review      []string              `json:"review,omitempty"`
}

// IsEmpty reports whether no skills are bound in any hook or card type.
func (b SkillBindings) IsEmpty() bool {
	if len(b.PreActivate) > 0 || len(b.Review) > 0 {
		return false
	}
	for _, list := range b.ByCardType {
		if len(list) > 0 {
			return false
		}
	}
	return true
}

// AllNames returns the deduplicated list of all referenced skill names in stable order.
func (b SkillBindings) AllNames() []string {
	seen := map[string]bool{}
	var out []string
	add := func(names []string) {
		for _, n := range names {
			clean := strings.TrimSpace(n)
			if clean == "" {
				continue
			}
			key := strings.ToLower(clean)
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, clean)
		}
	}
	add(b.PreActivate)
	for _, kind := range []NodeKind{KindNote, KindVoice, KindImage, KindVideo, KindFile, KindURL, KindResearch, KindTask} {
		add(b.ByCardType[kind])
	}
	add(b.Review)
	return out
}

// EdgeDirection defines whether an edge is directed (A -> B) or bidirectional (A <-> B).
type EdgeDirection string

const (
	EdgeDirected      EdgeDirection = "directed"
	EdgeBidirectional EdgeDirection = "bidirectional"
)

// EdgeStyle distinguishes standard structural links from dashed narrative callback arcs.
type EdgeStyle string

const (
	EdgeStyleSolid EdgeStyle = "solid"
	EdgeStyleArc   EdgeStyle = "arc"
)

// Timeline represents the Sacred Timeline spine or a Loki-style branch.
type Timeline struct {
	ID           string   `json:"id"`
	Title        string   `json:"title"`
	Narrative    string   `json:"narrative,omitempty"`
	HeroRelPath  string   `json:"heroRelPath,omitempty"`
	HeroAbsPath  string   `json:"heroAbsPath,omitempty"`
	HeroMimeType string   `json:"heroMimeType,omitempty"`
	HeroPrompt   string   `json:"heroPrompt,omitempty"`
	HeroAspect   string   `json:"heroAspect,omitempty"`
	HeroRole     string   `json:"heroRole,omitempty"`
	ParentID     string   `json:"parentId,omitempty"`
	ForkT        float64  `json:"forkT"`
	MergeT       *float64 `json:"mergeT,omitempty"`
	OffsetY      float64  `json:"offsetY"`
	Length       float64  `json:"length,omitempty"`
	Color        string   `json:"color,omitempty"`
}

// Node represents a multimodal narrative element on the canvas.
type Node struct {
	ID           string   `json:"id"`
	Kind         NodeKind `json:"kind"`
	Title        string   `json:"title"`
	Body         string   `json:"body,omitempty"`
	URL          string   `json:"url,omitempty"`
	VersionID    string   `json:"versionId,omitempty"`
	AssetRelPath string   `json:"assetRelPath,omitempty"`
	AssetAbsPath string   `json:"assetAbsPath,omitempty"`
	MimeType     string   `json:"mimeType,omitempty"`
	SizeBytes    int64    `json:"sizeBytes,omitempty"`
	DurationSec  float64  `json:"durationSec,omitempty"`
	TimelineID   string   `json:"timelineId,omitempty"`
	TimelineT    float64  `json:"timelineT,omitempty"`
	X            float64  `json:"x"`
	Y            float64  `json:"y"`
	ClusterID    string   `json:"clusterId,omitempty"`
	Tags         []string `json:"tags,omitempty"`
	Citation     bool     `json:"citation,omitempty"`
	CopyeditOnly bool     `json:"copyeditOnly,omitempty"`
	CreatedAt    string   `json:"createdAt"`
}

// Edge connects two endpoints (nodes and/or clusters) with a directed or bidirectional relationship.
type Edge struct {
	ID        string        `json:"id"`
	SourceID  string        `json:"sourceId"`
	TargetID  string        `json:"targetId"`
	Direction EdgeDirection `json:"direction"`
	Style     EdgeStyle     `json:"style,omitempty"`
	Label     string        `json:"label,omitempty"`
}

// Cluster groups related nodes under a named narrative theme, character, or arc.
type Cluster struct {
	ID          string  `json:"id"`
	Title       string  `json:"title"`
	Color       string  `json:"color,omitempty"`
	Description string  `json:"description,omitempty"`
	TimelineID  string  `json:"timelineId,omitempty"`
	TimelineT   float64 `json:"timelineT,omitempty"`
}

// Story is the root persisted document stored in <slug>.ghostwriter/story.json.
type Story struct {
	Version     int        `json:"version"`
	Revision    int        `json:"revision"`
	ID          string     `json:"id"`
	Title       string     `json:"title"`
	Slug        string     `json:"slug"`
	Description   string        `json:"description,omitempty"`
	SkillBindings SkillBindings `json:"skillBindings,omitempty"`
	FolderPath    string        `json:"folderPath,omitempty"`
	UpdatedAt   string     `json:"updatedAt"`
	Timelines   []Timeline `json:"timelines"`
	Nodes       []Node     `json:"nodes"`
	Edges       []Edge     `json:"edges"`
	Clusters    []Cluster  `json:"clusters"`
}

// SkillInfo describes an installed Agent Skill discovered on disk.
type SkillInfo struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"` // "user", "plugin", or "workspace"
	Path        string `json:"path,omitempty"`
}

// StorySummary is a compact listing entry for the story switcher drawer.
type StorySummary struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Slug        string `json:"slug"`
	FolderPath  string `json:"folderPath"`
	ProjectName string `json:"projectName,omitempty"`
	NodeCount   int    `json:"nodeCount"`
	UpdatedAt   string `json:"updatedAt"`
	Scope       string `json:"scope"` // "workspace", "worktree", "main-repo", or "recent"
}

// DirEntry is returned by the server-backed folder/file picker.
type DirEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size,omitempty"`
	IsStory bool   `json:"isStory,omitempty"`
}

// MaterialiseRequest specifies what artifact the user wants to generate.
type MaterialiseRequest struct {
	TargetFormat string   `json:"targetFormat"`
	CustomFormat string   `json:"customFormat,omitempty"`
	Instructions string   `json:"instructions,omitempty"`
	OutputPath    string        `json:"outputPath,omitempty"`
	SkillBindings SkillBindings `json:"skillBindings,omitempty"`
	WorkspaceDir  string        `json:"workspaceDir,omitempty"`
}

// TimelineSlice holds a timeline and its nodes sorted by TimelineT.
type TimelineSlice struct {
	Timeline Timeline `json:"timeline"`
	Nodes    []Node   `json:"nodes"`
}

// AssetRef lists a local file asset for the agent to read with read_file.
type AssetRef struct {
	NodeID   string   `json:"nodeId"`
	Kind     NodeKind `json:"kind"`
	Title    string   `json:"title"`
	AbsPath  string   `json:"absPath"`
	MimeType string   `json:"mimeType,omitempty"`
}

// VersionReference links a version node on the Sacred Timeline to its immutable snapshot
// and carries the user's extraction/reuse notes into Phase 1 (Distill -> Story IR).
type VersionReference struct {
	NodeID       string         `json:"nodeId"`
	VersionID    string         `json:"versionId"`
	Title        string         `json:"title"`
	Instructions string         `json:"instructions,omitempty"`
	TimelineID   string         `json:"timelineId,omitempty"`
	TimelineT    float64        `json:"timelineT,omitempty"`
	Verdict      VersionVerdict `json:"verdict"`
	ReviewNotes  string         `json:"reviewNotes,omitempty"`
	DraftPath    string         `json:"draftPath,omitempty"`
	StoryIRPath  string         `json:"storyIRPath,omitempty"`
	HasDraft     bool           `json:"hasDraft"`
	HasStoryIR   bool           `json:"hasStoryIR"`
}

// MaterialiseManifest is written to <storyDir>/materialise.json on Materialise.
type MaterialiseManifest struct {
	VersionID         string             `json:"versionId,omitempty"`
	StoryTitle        string             `json:"storyTitle"`
	StorySlug         string             `json:"storySlug,omitempty"`
	StoryDir          string             `json:"storyDir"`
	StoryDescription  string             `json:"storyDescription,omitempty"`
	SkillBindings     SkillBindings      `json:"skillBindings,omitempty"`
	ResolvedSkills    []SkillInfo        `json:"resolvedSkills,omitempty"`
	TargetFormat      string             `json:"targetFormat"`
	CustomFormat      string             `json:"customFormat,omitempty"`
	Instructions      string             `json:"instructions,omitempty"`
	OutputPath        string             `json:"outputPath,omitempty"`
	GeneratedAt       string             `json:"generatedAt"`
	Timelines         []TimelineSlice    `json:"timelines"`
	FloatingNodes     []Node             `json:"floatingNodes,omitempty"`
	PendingTasks      []Node             `json:"pendingTasks,omitempty"`
	VersionReferences []VersionReference `json:"versionReferences,omitempty"`
	Clusters          []Cluster          `json:"clusters,omitempty"`
	Edges             []Edge             `json:"edges,omitempty"`
	Assets            []AssetRef         `json:"assets,omitempty"`
}

// Preferences stores local UI ergonomics in ${PLUGIN_DATA}/preferences.json.
type Preferences struct {
	WorkspaceStories map[string]string `json:"workspaceStories,omitempty"`
	DefaultFormat    string            `json:"defaultFormat,omitempty"`
	MicrophoneID     string            `json:"microphoneId,omitempty"`
	SnapToTimeline   bool              `json:"snapToTimeline"`
	ShowGrid         bool              `json:"showGrid"`
	ToolbarLayout    string            `json:"toolbarLayout,omitempty"`
	Theme            string            `json:"theme,omitempty"`
}

// NormalizeURL ensures bare hostnames (e.g. "danicat.dev") receive an https:// scheme.
func NormalizeURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	lower := strings.ToLower(trimmed)
	if strings.Contains(trimmed, "://") || strings.HasPrefix(lower, "mailto:") || strings.HasPrefix(lower, "tel:") {
		return trimmed
	}
	return "https://" + trimmed
}

// NowRFC3339 returns the current UTC timestamp in RFC3339 format.
func NowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339)
}
