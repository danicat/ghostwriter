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
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/danicat/mcp-app-kit/pathguard"
)

const (
	VersionsDirName   = "versions"
	VersionMetaFile   = "meta.json"
	VersionIRFile     = "story_ir.md"
	VersionDraftFile  = "draft.md"
)

// VersionVerdict captures Daniela's editorial judgement on a materialised version.
type VersionVerdict string

const (
	VerdictUnreviewed VersionVerdict = "unreviewed"
	VerdictAccepted   VersionVerdict = "accepted"
	VerdictPartial    VersionVerdict = "partial"
	VerdictRejected   VersionVerdict = "rejected"
)

// VersionKind distinguishes automatic Materialise snapshots from pre-restore safety snapshots.
type VersionKind string

const (
	VersionKindMaterialise   VersionKind = "materialise"
	VersionKindSafetyRestore VersionKind = "safety_restore"
)

// VersionMeta stores lightweight metadata and review annotations for a versioned snapshot.
type VersionMeta struct {
	ID            string         `json:"id"`
	Kind          VersionKind    `json:"kind"`
	CreatedAt     string         `json:"createdAt"`
	UpdatedAt     string         `json:"updatedAt"`
	StoryRevision int            `json:"storyRevision"`
	StoryTitle    string         `json:"storyTitle"`
	TargetFormat  string         `json:"targetFormat,omitempty"`
	CustomFormat  string         `json:"customFormat,omitempty"`
	ParentVersion string         `json:"parentVersion,omitempty"`
	Verdict       VersionVerdict `json:"verdict"`
	ReviewNotes   string         `json:"reviewNotes,omitempty"`
	OutputPath    string         `json:"outputPath,omitempty"`
	NodeCount     int            `json:"nodeCount"`
	TimelineCount int            `json:"timelineCount"`
	EdgeCount     int            `json:"edgeCount"`
	ClusterCount  int            `json:"clusterCount"`
	HasStoryIR    bool           `json:"hasStoryIR"`
	HasDraft      bool           `json:"hasDraft"`
}

// VersionDetail bundles metadata, the immutable Sacred Timeline snapshot, and saved Markdown artifacts.
type VersionDetail struct {
	Meta        VersionMeta `json:"meta"`
	Story       Story       `json:"story"`
	StoryIR     string      `json:"storyIR,omitempty"`
	Draft       string      `json:"draft,omitempty"`
	HasManifest bool        `json:"hasManifest"`
}

// CreateVersionOptions configures a new immutable snapshot under <storyDir>/versions/vNNN/.
type CreateVersionOptions struct {
	Kind          VersionKind
	TargetFormat  string
	CustomFormat  string
	ParentVersion string
	ReviewNotes   string
	OutputPath    string
	Manifest      *MaterialiseManifest
}

var versionIDRe = regexp.MustCompile(`^v(\d{3,})$`)

// ValidateVersionID ensures a version identifier is strictly of the form v001, v002, etc.
func ValidateVersionID(id string) (string, error) {
	clean := strings.TrimSpace(id)
	if !versionIDRe.MatchString(clean) {
		return "", fmt.Errorf("invalid version_id %q: expected format like v001", id)
	}
	return clean, nil
}

// NormalizeVerdict validates and normalizes a version verdict string.
func NormalizeVerdict(raw string) (VersionVerdict, error) {
	v := VersionVerdict(strings.ToLower(strings.TrimSpace(raw)))
	switch v {
	case VerdictUnreviewed, VerdictAccepted, VerdictPartial, VerdictRejected:
		return v, nil
	default:
		return "", fmt.Errorf("invalid verdict %q: must be unreviewed, accepted, partial, or rejected", raw)
	}
}

func versionNum(id string) int {
	m := versionIDRe.FindStringSubmatch(id)
	if len(m) != 2 {
		return 0
	}
	n, _ := strconv.Atoi(m[1])
	return n
}

func (s *Store) versionRoot(storyDir string) string {
	return filepath.Join(storyDir, VersionsDirName)
}

func (s *Store) versionDir(storyDir, versionID string) (string, error) {
	cleanID, err := ValidateVersionID(versionID)
	if err != nil {
		return "", err
	}
	return filepath.Join(s.versionRoot(storyDir), cleanID), nil
}

// nextVersionID allocates the next monotonic vNNN identifier without reusing existing directories.
func (s *Store) nextVersionID(storyDir string) (string, error) {
	root := s.versionRoot(storyDir)
	entries, err := os.ReadDir(root)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("read versions dir: %w", err)
	}
	maxNum := 0
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if n := versionNum(e.Name()); n > maxNum {
			maxNum = n
		}
	}
	return fmt.Sprintf("v%03d", maxNum+1), nil
}

// CreateVersionSnapshot writes an immutable snapshot of story.json (and optional materialise.json)
// under <storyDir>/versions/vNNN/. Media files under assets/ are referenced in place, never duplicated.
func (s *Store) CreateVersionSnapshot(st *Story, opts CreateVersionOptions) (*VersionMeta, error) {
	if st == nil || strings.TrimSpace(st.FolderPath) == "" {
		return nil, errors.New("story is not loaded")
	}
	storyDir, err := ValidateLocalWritePath(st.FolderPath, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}

	id, err := s.nextVersionID(storyDir)
	if err != nil {
		return nil, err
	}
	vDir := filepath.Join(s.versionRoot(storyDir), id)
	if err := os.MkdirAll(vDir, 0o755); err != nil {
		return nil, fmt.Errorf("create version directory: %w", err)
	}

	kind := opts.Kind
	if kind == "" {
		kind = VersionKindMaterialise
	}
	now := NowRFC3339()
	meta := &VersionMeta{
		ID:            id,
		Kind:          kind,
		CreatedAt:     now,
		UpdatedAt:     now,
		StoryRevision: st.Revision,
		StoryTitle:    st.Title,
		TargetFormat:  strings.TrimSpace(opts.TargetFormat),
		CustomFormat:  strings.TrimSpace(opts.CustomFormat),
		ParentVersion: strings.TrimSpace(opts.ParentVersion),
		Verdict:       VerdictUnreviewed,
		ReviewNotes:   strings.TrimSpace(opts.ReviewNotes),
		OutputPath:    strings.TrimSpace(opts.OutputPath),
		NodeCount:     len(st.Nodes),
		TimelineCount: len(st.Timelines),
		EdgeCount:     len(st.Edges),
		ClusterCount:  len(st.Clusters),
	}

	// Write immutable story.json snapshot (referencing assets/ by relative path, zero duplication).
	storyCopy := *st
	storyCopy.FolderPath = ""
	storyBytes, err := json.MarshalIndent(&storyCopy, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("marshal story snapshot: %w", err)
	}
	if err := pathguard.WriteFileAtomic(filepath.Join(vDir, StoryFileName), storyBytes, 0o644); err != nil {
		return nil, fmt.Errorf("write story snapshot: %w", err)
	}

	if opts.Manifest != nil {
		manifestCopy := *opts.Manifest
		manifestCopy.VersionID = id
		manifestBytes, err := json.MarshalIndent(&manifestCopy, "", "  ")
		if err != nil {
			return nil, fmt.Errorf("marshal manifest snapshot: %w", err)
		}
		if err := pathguard.WriteFileAtomic(filepath.Join(vDir, ManifestFileName), manifestBytes, 0o644); err != nil {
			return nil, fmt.Errorf("write manifest snapshot: %w", err)
		}
	}

	if err := writeVersionMeta(vDir, meta); err != nil {
		return nil, err
	}
	return meta, nil
}

func writeVersionMeta(vDir string, meta *VersionMeta) error {
	data, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal version meta: %w", err)
	}
	if err := pathguard.WriteFileAtomic(filepath.Join(vDir, VersionMetaFile), data, 0o644); err != nil {
		return fmt.Errorf("write version meta: %w", err)
	}
	return nil
}

func readVersionMeta(vDir string) (*VersionMeta, error) {
	raw, err := os.ReadFile(filepath.Join(vDir, VersionMetaFile))
	if err != nil {
		return nil, err
	}
	var meta VersionMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return nil, fmt.Errorf("parse version meta: %w", err)
	}
	if meta.Verdict == "" {
		meta.Verdict = VerdictUnreviewed
	}
	return &meta, nil
}

// ListVersions returns all saved versions for storyDir ordered newest-first.
// Existing stories without a versions/ folder cleanly return an empty slice.
func (s *Store) ListVersions(storyDir string) ([]VersionMeta, error) {
	canonDir, err := ValidateLocalPath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}
	entries, err := os.ReadDir(s.versionRoot(canonDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []VersionMeta{}, nil
		}
		return nil, fmt.Errorf("read versions dir: %w", err)
	}
	out := make([]VersionMeta, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() || !versionIDRe.MatchString(e.Name()) {
			continue
		}
		meta, err := readVersionMeta(filepath.Join(s.versionRoot(canonDir), e.Name()))
		if err != nil {
			continue
		}
		out = append(out, *meta)
	}
	sort.Slice(out, func(i, j int) bool {
		return versionNum(out[i].ID) > versionNum(out[j].ID)
	})
	return out, nil
}

// GetVersion loads full metadata, the immutable Sacred Timeline snapshot, and saved IR/draft Markdown.
func (s *Store) GetVersion(storyDir, versionID string) (*VersionDetail, error) {
	canonDir, err := ValidateLocalPath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}
	vDir, err := s.versionDir(canonDir, versionID)
	if err != nil {
		return nil, err
	}
	meta, err := readVersionMeta(vDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("version %q not found", versionID)
		}
		return nil, err
	}
	rawStory, err := os.ReadFile(filepath.Join(vDir, StoryFileName))
	if err != nil {
		return nil, fmt.Errorf("read version story snapshot: %w", err)
	}
	var snap Story
	if err := json.Unmarshal(rawStory, &snap); err != nil {
		return nil, fmt.Errorf("parse version story snapshot: %w", err)
	}
	snap.FolderPath = canonDir

	var storyIR, draft string
	if raw, rerr := os.ReadFile(filepath.Join(vDir, VersionIRFile)); rerr == nil {
		storyIR = string(raw)
		meta.HasStoryIR = true
	}
	if raw, rerr := os.ReadFile(filepath.Join(vDir, VersionDraftFile)); rerr == nil {
		draft = string(raw)
		meta.HasDraft = true
	}
	_, manifestErr := os.Stat(filepath.Join(vDir, ManifestFileName))

	return &VersionDetail{
		Meta:        *meta,
		Story:       snap,
		StoryIR:     storyIR,
		Draft:       draft,
		HasManifest: manifestErr == nil,
	}, nil
}

// SaveVersionOutput attaches Phase 1 Story IR and/or Phase 2 materialised draft Markdown to a saved version.
func (s *Store) SaveVersionOutput(storyDir, versionID string, storyIR, draft, outputPath *string) (*VersionMeta, error) {
	canonDir, err := ValidateLocalWritePath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}
	vDir, err := s.versionDir(canonDir, versionID)
	if err != nil {
		return nil, err
	}
	meta, err := readVersionMeta(vDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("version %q not found", versionID)
		}
		return nil, err
	}
	if storyIR == nil && draft == nil && outputPath == nil {
		return nil, errors.New("at least one of story_ir, draft, or output_path is required")
	}
	if storyIR != nil {
		if err := pathguard.WriteFileAtomic(filepath.Join(vDir, VersionIRFile), []byte(*storyIR), 0o644); err != nil {
			return nil, fmt.Errorf("write story_ir.md: %w", err)
		}
		meta.HasStoryIR = strings.TrimSpace(*storyIR) != ""
	}
	if draft != nil {
		if err := pathguard.WriteFileAtomic(filepath.Join(vDir, VersionDraftFile), []byte(*draft), 0o644); err != nil {
			return nil, fmt.Errorf("write draft.md: %w", err)
		}
		meta.HasDraft = strings.TrimSpace(*draft) != ""
	}
	if outputPath != nil {
		meta.OutputPath = strings.TrimSpace(*outputPath)
	}
	meta.UpdatedAt = NowRFC3339()
	if err := writeVersionMeta(vDir, meta); err != nil {
		return nil, err
	}
	return meta, nil
}

// ReviewVersion updates a saved version's verdict and justification review notes.
func (s *Store) ReviewVersion(storyDir, versionID, verdict string, reviewNotes *string) (*VersionMeta, error) {
	canonDir, err := ValidateLocalWritePath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}
	vDir, err := s.versionDir(canonDir, versionID)
	if err != nil {
		return nil, err
	}
	meta, err := readVersionMeta(vDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("version %q not found", versionID)
		}
		return nil, err
	}
	normVerdict, err := NormalizeVerdict(verdict)
	if err != nil {
		return nil, err
	}
	meta.Verdict = normVerdict
	if reviewNotes != nil {
		meta.ReviewNotes = strings.TrimSpace(*reviewNotes)
	}
	meta.UpdatedAt = NowRFC3339()
	if err := writeVersionMeta(vDir, meta); err != nil {
		return nil, err
	}
	return meta, nil
}

// RestoreVersion saves an automatic pre-restore safety snapshot of the current live story.json,
// then restores the target version's Sacred Timeline onto the live story.json with a bumped revision.
func (s *Store) RestoreVersion(storyDir, versionID string) (*Story, *VersionMeta, error) {
	canonDir, err := ValidateLocalWritePath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, nil, fmt.Errorf("invalid story directory: %w", err)
	}
	detail, err := s.GetVersion(canonDir, versionID)
	if err != nil {
		return nil, nil, err
	}
	currentLive, err := s.LoadStory(canonDir)
	if err != nil {
		return nil, nil, fmt.Errorf("load live story before restore: %w", err)
	}
	safetyMeta, err := s.CreateVersionSnapshot(currentLive, CreateVersionOptions{
		Kind:          VersionKindSafetyRestore,
		ParentVersion: detail.Meta.ID,
		ReviewNotes:   fmt.Sprintf("Automatic safety snapshot before restoring %s.", detail.Meta.ID),
	})
	if err != nil {
		return nil, nil, fmt.Errorf("create pre-restore safety snapshot: %w", err)
	}

	restored := detail.Story
	restored.FolderPath = canonDir
	// Ensure SaveStory increments cleanly above the current live revision so UI sync refreshes immediately.
	if currentLive.Revision > restored.Revision {
		restored.Revision = currentLive.Revision
	}
	if err := s.SaveStory(&restored); err != nil {
		return nil, safetyMeta, fmt.Errorf("save restored story: %w", err)
	}
	return &restored, safetyMeta, nil
}

// DeleteVersion permanently removes a single saved version directory under <storyDir>/versions/vNNN/.
func (s *Store) DeleteVersion(storyDir, versionID string) error {
	canonDir, err := ValidateLocalWritePath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return fmt.Errorf("invalid story directory: %w", err)
	}
	vDir, err := s.versionDir(canonDir, versionID)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(vDir, VersionMetaFile)); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("version %q not found", versionID)
		}
		return err
	}
	if err := os.RemoveAll(vDir); err != nil {
		return fmt.Errorf("delete version %s: %w", versionID, err)
	}
	return nil
}
