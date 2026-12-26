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
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/danicat/mcp-app-kit/pathguard"
)

const (
	StoryFolderSuffix = ".ghostwriter"
	StoryFileName     = "story.json"
	ManifestFileName  = "materialise.json"
	AssetsDirName     = "assets"
)

var slugRe = regexp.MustCompile(`[^a-z0-9]+`)

// Store manages portable *.ghostwriter story bundles and plugin preferences.
type Store struct {
	DataDir string
}

// NewStore creates a Store backed by dataDir (typically ${PLUGIN_DATA}).
func NewStore(dataDir string) (*Store, error) {
	dataDir = strings.TrimSpace(dataDir)
	if dataDir == "" {
		dataDir = strings.TrimSpace(os.Getenv("PLUGIN_DATA"))
	}
	if dataDir == "" {
		cfgDir, err := os.UserConfigDir()
		if err != nil {
			return nil, fmt.Errorf("resolve user config directory: %w", err)
		}
		dataDir = filepath.Join(cfgDir, "ghostwriter")
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create plugin data directory: %w", err)
	}
	return &Store{DataDir: dataDir}, nil
}

// NewID generates a short random identifier with a readable prefix.
func NewID(prefix string) string {
	buf := make([]byte, 5)
	_, _ = rand.Read(buf)
	return fmt.Sprintf("%s-%s", prefix, hex.EncodeToString(buf))
}

// Slugify turns a title into a safe lowercase folder slug.
func Slugify(title string) string {
	slug := strings.ToLower(strings.TrimSpace(title))
	slug = slugRe.ReplaceAllString(slug, "-")
	slug = strings.Trim(slug, "-")
	if slug == "" {
		slug = "untitled-story"
	}
	return slug
}

// CreateStory initializes a new portable <slug>.ghostwriter bundle inside baseDir.
func (s *Store) CreateStory(baseDir, title, description string) (*Story, error) {
	if strings.TrimSpace(title) == "" {
		title = "Untitled Story"
	}
	if strings.TrimSpace(baseDir) == "" {
		return nil, errors.New("a project workspace folder is required to create a story")
	}
	absBase, err := ValidateLocalWritePath(baseDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid base directory: %w", err)
	}
	if err := os.MkdirAll(absBase, 0o755); err != nil {
		return nil, fmt.Errorf("create base directory: %w", err)
	}

	slug := Slugify(title)
	storyDir := filepath.Join(absBase, slug+StoryFolderSuffix)
	if _, err := os.Stat(storyDir); err == nil {
		storyDir = filepath.Join(absBase, fmt.Sprintf("%s-%d%s", slug, time.Now().Unix()%10000, StoryFolderSuffix))
	}
	if err := os.MkdirAll(filepath.Join(storyDir, AssetsDirName), 0o755); err != nil {
		return nil, fmt.Errorf("create story assets directory: %w", err)
	}

	st := &Story{
		Version:     1,
		ID:          NewID("story"),
		Title:       strings.TrimSpace(title),
		Slug:        slug,
		Description: strings.TrimSpace(description),
		FolderPath:  storyDir,
		UpdatedAt:   NowRFC3339(),
		Timelines: []Timeline{
			{
				ID:      "main",
				Title:   "Sacred Timeline",
				ForkT:   0,
				OffsetY: 0,
				Color:   "#FDBA74",
			},
		},
		Nodes:    []Node{},
		Edges:    []Edge{},
		Clusters: []Cluster{},
	}
	if err := s.SaveStory(st); err != nil {
		return nil, err
	}
	return st, nil
}

// LoadStory reads story.json from a *.ghostwriter folder and resolves asset paths.
func (s *Store) LoadStory(storyDir string) (*Story, error) {
	absDir, err := ValidateLocalPath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}
	raw, err := os.ReadFile(filepath.Join(absDir, StoryFileName))
	if err != nil {
		return nil, fmt.Errorf("read story.json in %s: %w", absDir, err)
	}
	var st Story
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("parse story.json in %s: %w", absDir, err)
	}
	st.FolderPath = absDir
	if len(st.Timelines) == 0 {
		st.Timelines = []Timeline{{ID: "main", Title: "Sacred Timeline", Color: "#FDBA74"}}
	}
	if st.Nodes == nil {
		st.Nodes = []Node{}
	}
	if st.Edges == nil {
		st.Edges = []Edge{}
	}
	if st.Clusters == nil {
		st.Clusters = []Cluster{}
	}
	for i := range st.Timelines {
		if st.Timelines[i].HeroRelPath != "" {
			st.Timelines[i].HeroAbsPath = filepath.Join(absDir, st.Timelines[i].HeroRelPath)
		}
	}
	for i := range st.Nodes {
		if st.Nodes[i].AssetRelPath != "" {
			st.Nodes[i].AssetAbsPath = filepath.Join(absDir, st.Nodes[i].AssetRelPath)
		}
		if st.Nodes[i].URL != "" {
			st.Nodes[i].URL = NormalizeURL(st.Nodes[i].URL)
		}
		if strings.TrimSpace(st.Nodes[i].TimelineID) == "" {
			st.Nodes[i].TimelineT = 0
		}
	}
	return &st, nil
}

// SaveStory atomically writes story.json inside st.FolderPath.
// If st.Title changed to a new slug, it also renames the *.ghostwriter folder on disk
// and updates any saved WorkspaceStories preferences pointing to the old path.
func (s *Store) SaveStory(st *Story) error {
	if st == nil || strings.TrimSpace(st.FolderPath) == "" {
		return errors.New("story folder path is required")
	}
	absDir, err := ValidateLocalWritePath(st.FolderPath, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return fmt.Errorf("invalid story folder: %w", err)
	}

	// Rename folder on disk when the story's title slug changes.
	newSlug := Slugify(st.Title)
	if newSlug != "" && st.Slug != newSlug {
		parentDir := filepath.Dir(absDir)
		targetDir := filepath.Join(parentDir, newSlug+StoryFolderSuffix)
		if CanonicalPath(targetDir) != absDir {
			if _, statErr := os.Stat(targetDir); statErr == nil {
				targetDir = filepath.Join(parentDir, fmt.Sprintf("%s-%d%s", newSlug, time.Now().Unix()%10000, StoryFolderSuffix))
				if _, statErr2 := os.Stat(targetDir); statErr2 == nil {
					targetDir = filepath.Join(parentDir, fmt.Sprintf("%s-%s%s", newSlug, NewID("s"), StoryFolderSuffix))
				}
			}
			if _, oldErr := os.Stat(absDir); oldErr == nil {
				if err := os.Rename(absDir, targetDir); err != nil {
					return fmt.Errorf("rename story folder %s -> %s: %w", absDir, targetDir, err)
				}
				oldDir := absDir
				absDir = CanonicalPath(targetDir)
				s.remapRememberedStoryPath(oldDir, absDir)
			} else {
				absDir = CanonicalPath(targetDir)
			}
		}
		st.Slug = newSlug
	}

	if err := os.MkdirAll(filepath.Join(absDir, AssetsDirName), 0o755); err != nil {
		return fmt.Errorf("ensure assets dir: %w", err)
	}
	st.FolderPath = absDir
	st.Revision++
	st.UpdatedAt = NowRFC3339()

	// Keep AssetAbsPath and HeroAbsPath resolved in memory, but strip all
	// machine-specific absolute paths before writing story.json so *.ghostwriter
	// folders can be safely committed to public Git repositories.
	for i := range st.Timelines {
		if st.Timelines[i].HeroRelPath != "" {
			st.Timelines[i].HeroAbsPath = filepath.Join(absDir, st.Timelines[i].HeroRelPath)
		}
	}
	for i := range st.Nodes {
		if st.Nodes[i].AssetRelPath != "" {
			st.Nodes[i].AssetAbsPath = filepath.Join(absDir, st.Nodes[i].AssetRelPath)
		}
		if st.Nodes[i].URL != "" {
			st.Nodes[i].URL = NormalizeURL(st.Nodes[i].URL)
		}
		if strings.TrimSpace(st.Nodes[i].TimelineID) == "" {
			st.Nodes[i].TimelineT = 0
		}
	}

	diskCopy := portableStoryForDisk(st)
	data, err := json.MarshalIndent(&diskCopy, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal story: %w", err)
	}
	target := filepath.Join(absDir, StoryFileName)
	if err := pathguard.WriteFileAtomic(target, data, 0o644); err != nil {
		return fmt.Errorf("commit story.json: %w", err)
	}
	return nil
}

// MergeRemoteAdditions preserves items added on disk (for example by agent MCP tools)
// when the UI saves from an older baseRevision, preventing stale-UI clobbers.
func MergeRemoteAdditions(incoming, disk *Story, deletedNodeIDs, deletedEdgeIDs, deletedTimelineIDs, deletedClusterIDs []string) *Story {
	if disk == nil || incoming == nil {
		return incoming
	}
	delNodes := toSet(deletedNodeIDs)
	delEdges := toSet(deletedEdgeIDs)
	delTimelines := toSet(deletedTimelineIDs)
	delClusters := toSet(deletedClusterIDs)

	seenNodes := map[string]bool{}
	for _, n := range incoming.Nodes {
		seenNodes[n.ID] = true
	}
	for _, dn := range disk.Nodes {
		if !seenNodes[dn.ID] && !delNodes[dn.ID] {
			incoming.Nodes = append(incoming.Nodes, dn)
			seenNodes[dn.ID] = true
		}
	}

	seenTimelines := map[string]bool{}
	for _, t := range incoming.Timelines {
		seenTimelines[t.ID] = true
	}
	for _, dt := range disk.Timelines {
		if !seenTimelines[dt.ID] && !delTimelines[dt.ID] {
			incoming.Timelines = append(incoming.Timelines, dt)
			seenTimelines[dt.ID] = true
		}
	}

	seenClusters := map[string]bool{}
	for _, c := range incoming.Clusters {
		seenClusters[c.ID] = true
	}
	for _, dc := range disk.Clusters {
		if !seenClusters[dc.ID] && !delClusters[dc.ID] {
			incoming.Clusters = append(incoming.Clusters, dc)
			seenClusters[dc.ID] = true
		}
	}

	seenEdges := map[string]bool{}
	for _, e := range incoming.Edges {
		seenEdges[e.ID] = true
	}
	for _, de := range disk.Edges {
		srcOK := seenNodes[de.SourceID] || seenClusters[de.SourceID]
		dstOK := seenNodes[de.TargetID] || seenClusters[de.TargetID]
		if !seenEdges[de.ID] && !delEdges[de.ID] && srcOK && dstOK {
			incoming.Edges = append(incoming.Edges, de)
			seenEdges[de.ID] = true
		}
	}

	if disk.Revision > incoming.Revision {
		incoming.Revision = disk.Revision
	}
	return incoming
}

func toSet(ids []string) map[string]bool {
	m := make(map[string]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	return m
}

// ListStoriesInDir scans a single directory for *.ghostwriter bundles.
func (s *Store) ListStoriesInDir(dir, scope string) []StorySummary {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	absDir := CanonicalPath(dir)
	entries, err := os.ReadDir(absDir)
	if err != nil {
		return nil
	}
	var out []StorySummary
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasSuffix(entry.Name(), StoryFolderSuffix) {
			continue
		}
		full := CanonicalPath(filepath.Join(absDir, entry.Name()))
		st, err := s.LoadStory(full)
		if err != nil {
			continue
		}
	out = append(out, StorySummary{
			ID:          st.ID,
			Title:       st.Title,
			Slug:        st.Slug,
			FolderPath:  st.FolderPath,
			ProjectName: filepath.Base(filepath.Dir(st.FolderPath)),
			NodeCount:   len(st.Nodes),
			UpdatedAt:   st.UpdatedAt,
			Scope:       scope,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	return out
}

// ListStories returns *.ghostwriter bundles strictly inside the active workspace/worktree.
// When no workspace is selected, it returns an empty slice (never cross-workspace stories).
func (s *Store) ListStories(workspaceDir string) ([]StorySummary, error) {
	ws := ResolveWorkspace(workspaceDir)
	if ws.RootDir == "" {
		return []StorySummary{}, nil
	}
	scope := "workspace"
	if ws.IsWorktree {
		scope = "worktree"
	}
	return s.ListStoriesInDir(ws.RootDir, scope), nil
}

// portableStoryForDisk clones st and strips machine-specific absolute paths so
// story.json is clean and safe to commit to Git.
func portableStoryForDisk(st *Story) Story {
	cp := *st
	cp.FolderPath = ""
	if len(st.Timelines) > 0 {
		cp.Timelines = make([]Timeline, len(st.Timelines))
		copy(cp.Timelines, st.Timelines)
		for i := range cp.Timelines {
			cp.Timelines[i].HeroAbsPath = ""
		}
	}
	if len(st.Nodes) > 0 {
		cp.Nodes = make([]Node, len(st.Nodes))
		copy(cp.Nodes, st.Nodes)
		for i := range cp.Nodes {
			cp.Nodes[i].AssetAbsPath = ""
		}
	}
	return cp
}

// ImportFileAsset copies a local file into <storyDir>/assets/ and returns its metadata.
func (s *Store) ImportFileAsset(storyDir, srcPath string) (relPath, absPath, mimeType string, size int64, kind NodeKind, err error) {
	absSrc, err := ValidateLocalPath(srcPath, DefaultAllowedRoots(filepath.Dir(storyDir)))
	if err != nil {
		return "", "", "", 0, "", fmt.Errorf("blocked source file: %w", err)
	}
	validStoryDir, err := ValidateLocalWritePath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return "", "", "", 0, "", fmt.Errorf("invalid story directory: %w", err)
	}
	storyDir = validStoryDir
	info, err := os.Stat(absSrc)
	if err != nil {
		return "", "", "", 0, "", fmt.Errorf("stat source file %s: %w", absSrc, err)
	}
	if info.IsDir() {
		return "", "", "", 0, "", fmt.Errorf("cannot attach directory %s as a file asset", absSrc)
	}

	safeName := fmt.Sprintf("%d-%s", time.Now().UnixMilli(), sanitizeFileName(filepath.Base(absSrc)))
	relPath = filepath.Join(AssetsDirName, safeName)
	absPath = filepath.Join(storyDir, relPath)
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return "", "", "", 0, "", fmt.Errorf("ensure assets dir: %w", err)
	}

	in, err := os.Open(absSrc)
	if err != nil {
		return "", "", "", 0, "", fmt.Errorf("open source file: %w", err)
	}
	defer in.Close()

	out, err := os.Create(absPath)
	if err != nil {
		return "", "", "", 0, "", fmt.Errorf("create asset file: %w", err)
	}
	n, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return "", "", "", 0, "", fmt.Errorf("copy asset bytes: %w", copyErr)
	}
	if closeErr != nil {
		return "", "", "", 0, "", fmt.Errorf("close asset file: %w", closeErr)
	}

	mimeType = detectMime(absSrc, "")
	kind = InferKindFromMime(mimeType, absSrc)
	return relPath, absPath, mimeType, n, kind, nil
}

// WriteBase64File validates storyDir and relPath, strips any optional data:...;base64,
// prefix, decodes the base64 payload, creates parent directories, and writes the file.
func WriteBase64File(storyDir, relPath, b64Data string) (absPath string, size int64, err error) {
	validStoryDir, err := ValidateLocalWritePath(storyDir, DefaultAllowedRoots())
	if err != nil {
		return "", 0, fmt.Errorf("invalid story directory: %w", err)
	}
	absPath, err = ValidateRelativeWriteChild(validStoryDir, relPath)
	if err != nil {
		return "", 0, fmt.Errorf("invalid destination path: %w", err)
	}
	raw := strings.TrimSpace(b64Data)
	if idx := strings.Index(raw, ","); idx != -1 && strings.HasPrefix(raw[:idx], "data:") {
		raw = raw[idx+1:]
	}
	decoded, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		return "", 0, fmt.Errorf("decode base64 data: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return "", 0, fmt.Errorf("ensure parent directory: %w", err)
	}
	if err := pathguard.WriteFileAtomic(absPath, decoded, 0o644); err != nil {
		return "", 0, fmt.Errorf("write file: %w", err)
	}
	return absPath, int64(len(decoded)), nil
}

// ImportBase64Asset decodes a base64 payload (from UI drag-and-drop) into <storyDir>/assets/.
func (s *Store) ImportBase64Asset(storyDir, filename, declaredMime, b64Data string) (relPath, absPath, mimeType string, size int64, kind NodeKind, err error) {
	safeName := fmt.Sprintf("%d-%s", time.Now().UnixMilli(), sanitizeFileName(filename))
	relPath = filepath.Join(AssetsDirName, safeName)
	absPath, size, err = WriteBase64File(storyDir, relPath, b64Data)
	if err != nil {
		return "", "", "", 0, "", err
	}
	mimeType = detectMime(filename, declaredMime)
	kind = InferKindFromMime(mimeType, filename)
	return relPath, absPath, mimeType, size, kind, nil
}

// ReadAssetDataURI returns a data: URI for small previewable assets (images/audio) up to maxBytes.
func (s *Store) ReadAssetDataURI(storyDir, relPath, mimeType string, maxBytes int64) (string, error) {
	validStoryDir, err := ValidateLocalPath(storyDir, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return "", fmt.Errorf("invalid story directory: %w", err)
	}
	cleanAsset, err := ValidateRelativeChild(validStoryDir, relPath)
	if err != nil {
		return "", fmt.Errorf("asset path escapes story directory: %w", err)
	}
	info, err := os.Stat(cleanAsset)
	if err != nil {
		return "", err
	}
	if info.Size() > maxBytes {
		return "", fmt.Errorf("asset exceeds preview limit (%d bytes > %d bytes)", info.Size(), maxBytes)
	}
	raw, err := os.ReadFile(cleanAsset)
	if err != nil {
		return "", err
	}
	if mimeType == "" {
		mimeType = detectMime(cleanAsset, "")
	}
	return fmt.Sprintf("data:%s;base64,%s", mimeType, base64.StdEncoding.EncodeToString(raw)), nil
}

// BrowseDirectory lists directories and files for the server-backed picker,
// enforcing path containment and blocking system and credential directories.
func (s *Store) BrowseDirectory(dir string) (string, []DirEntry, error) {
	return s.BrowseDirectoryInMode(dir, "")
}

// BrowseDirectoryInMode lists directories and files confined to workspace when bound,
// or strictly under $HOME (via pathguard.ResolveModeRead) when unbound.
func (s *Store) BrowseDirectoryInMode(dir, workspace string) (string, []DirEntry, error) {
	ws := strings.TrimSpace(workspace)
	if strings.TrimSpace(dir) == "" {
		if ws != "" {
			dir = ws
		} else {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", nil, err
			}
			dir = home
		}
	}
	absDir, err := ResolveModeStoryRead(ws, dir)
	if err != nil {
		return "", nil, err
	}
	entries, err := os.ReadDir(absDir)
	if err != nil {
		return "", nil, err
	}
	var out []DirEntry
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		isDir := entry.IsDir()
		out = append(out, DirEntry{
			Name:    name,
			Path:    filepath.Join(absDir, name),
			IsDir:   isDir,
			Size:    info.Size(),
			IsStory: isDir && strings.HasSuffix(name, StoryFolderSuffix),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return absDir, out, nil
}

// SaveStoryAs copies the story bundle (including assets/) to a new *.ghostwriter folder
// under targetParentDir, confined to workspace when bound or strictly under $HOME when unbound.
func (s *Store) SaveStoryAs(st *Story, targetParentDir, workspace string) (*Story, error) {
	if st == nil {
		return nil, errors.New("story is required")
	}
	absParent, err := ResolveModeStoryWrite(workspace, targetParentDir)
	if err != nil {
		return nil, fmt.Errorf("invalid save directory: %w", err)
	}
	if err := os.MkdirAll(absParent, 0o755); err != nil {
		return nil, fmt.Errorf("create save directory: %w", err)
	}

	slug := Slugify(st.Title)
	targetDir := filepath.Join(absParent, slug+StoryFolderSuffix)
	if strings.HasSuffix(strings.ToLower(absParent), StoryFolderSuffix) {
		targetDir = absParent
	} else if CanonicalPath(targetDir) != CanonicalPath(st.FolderPath) {
		if _, err := os.Stat(targetDir); err == nil {
			targetDir = filepath.Join(absParent, fmt.Sprintf("%s-%d%s", slug, time.Now().Unix()%10000, StoryFolderSuffix))
		}
	}

	if err := os.MkdirAll(filepath.Join(targetDir, AssetsDirName), 0o755); err != nil {
		return nil, fmt.Errorf("create target story assets directory: %w", err)
	}

	// Copy any existing local assets into the new bundle when moving/saving to a different folder.
	oldDir := CanonicalPath(st.FolderPath)
	newCanon := CanonicalPath(targetDir)
	if oldDir != "" && oldDir != newCanon {
		oldAssets := filepath.Join(oldDir, AssetsDirName)
		if entries, err := os.ReadDir(oldAssets); err == nil {
			for _, e := range entries {
				if e.IsDir() {
					continue
				}
				src := filepath.Join(oldAssets, e.Name())
				dst := filepath.Join(targetDir, AssetsDirName, e.Name())
				data, rerr := os.ReadFile(src)
				if rerr != nil {
					continue
				}
				if werr := pathguard.WriteFileAtomic(dst, data, 0o644); werr != nil {
					return nil, fmt.Errorf("copy asset %s: %w", e.Name(), werr)
				}
			}
		}
	}

	copied := *st
	copied.Slug = slug
	copied.FolderPath = targetDir
	if err := s.SaveStory(&copied); err != nil {
		return nil, err
	}
	return &copied, nil
}

// WriteMaterialiseManifest compiles the story graph into <storyDir>/materialise.json.
func (s *Store) WriteMaterialiseManifest(st *Story, req MaterialiseRequest) (*MaterialiseManifest, string, error) {
	if st == nil || strings.TrimSpace(st.FolderPath) == "" {
		return nil, "", errors.New("story is not loaded")
	}
	storyDir, err := ValidateLocalWritePath(st.FolderPath, DefaultAllowedRoots(s.DataDir))
	if err != nil {
		return nil, "", fmt.Errorf("invalid story directory: %w", err)
	}
	format := strings.TrimSpace(req.TargetFormat)
	if format == "" {
		format = "short_story"
	}

	clustersByID := make(map[string]Cluster, len(st.Clusters))
	for _, cl := range st.Clusters {
		clustersByID[cl.ID] = cl
	}

	nodesByTimeline := map[string][]Node{}
	var floating []Node
	var pendingTasks []Node
	var versionRefs []VersionReference
	var assets []AssetRef

	for _, n := range st.Nodes {
		if n.Kind == KindTask {
			if !hasTag(n.Tags, "task-done") {
				pendingTasks = append(pendingTasks, n)
			}
			continue
		}
		if n.Kind == KindVersion || strings.TrimSpace(n.VersionID) != "" {
			cleanVID, verr := ValidateVersionID(n.VersionID)
			if verr != nil {
				return nil, "", fmt.Errorf("cannot materialise: version node %q (%s) has an invalid version reference (%v). Update or remove that card on the canvas and try again", n.Title, n.ID, verr)
			}
			detail, verr := s.GetVersion(storyDir, cleanVID)
			if verr != nil {
				return nil, "", fmt.Errorf("cannot materialise: version node %q (%s) references deleted or missing version %q. Remove or update that card on the canvas and try again", n.Title, n.ID, cleanVID)
			}
			vDir := filepath.Join(storyDir, VersionsDirName, cleanVID)
			vRef := VersionReference{
				NodeID:       n.ID,
				VersionID:    cleanVID,
				Title:        n.Title,
				Instructions: strings.TrimSpace(n.Body),
				TimelineID:   n.TimelineID,
				TimelineT:    n.TimelineT,
				Verdict:      detail.Meta.Verdict,
				ReviewNotes:  detail.Meta.ReviewNotes,
				HasDraft:     detail.Meta.HasDraft,
				HasStoryIR:   detail.Meta.HasStoryIR,
			}
			if detail.Meta.HasDraft {
				vRef.DraftPath = filepath.Join(vDir, VersionDraftFile)
				assets = append(assets, AssetRef{
					NodeID:   n.ID,
					Kind:     KindVersion,
					Title:    fmt.Sprintf("%s (%s draft)", n.Title, cleanVID),
					AbsPath:  vRef.DraftPath,
					MimeType: "text/markdown",
				})
			}
			if detail.Meta.HasStoryIR {
				vRef.StoryIRPath = filepath.Join(vDir, VersionIRFile)
			}
			versionRefs = append(versionRefs, vRef)
		}
		if n.AssetRelPath != "" {
			n.AssetAbsPath = filepath.Join(storyDir, n.AssetRelPath)
			assets = append(assets, AssetRef{
				NodeID:   n.ID,
				Kind:     n.Kind,
				Title:    n.Title,
				AbsPath:  n.AssetAbsPath,
				MimeType: n.MimeType,
			})
		}
		if n.TimelineID == "" && n.ClusterID != "" {
			if cl, ok := clustersByID[n.ClusterID]; ok && cl.TimelineID != "" {
				n.TimelineID = cl.TimelineID
				n.TimelineT = cl.TimelineT
			}
		}
		if n.TimelineID != "" {
			nodesByTimeline[n.TimelineID] = append(nodesByTimeline[n.TimelineID], n)
		} else {
			floating = append(floating, n)
		}
	}

	var slices []TimelineSlice
	for _, tl := range st.Timelines {
		if tl.HeroRelPath != "" {
			tl.HeroAbsPath = filepath.Join(storyDir, tl.HeroRelPath)
			role := strings.TrimSpace(tl.HeroRole)
			if role == "" {
				role = "Cover / Key Visual"
			}
			assets = append(assets, AssetRef{
				NodeID:   "timeline:" + tl.ID,
				Kind:     KindImage,
				Title:    fmt.Sprintf("%s (%s)", tl.Title, role),
				AbsPath:  tl.HeroAbsPath,
				MimeType: tl.HeroMimeType,
			})
		}
		tlNodes := nodesByTimeline[tl.ID]
		sort.Slice(tlNodes, func(i, j int) bool {
			if tlNodes[i].TimelineT == tlNodes[j].TimelineT {
				return tlNodes[i].CreatedAt < tlNodes[j].CreatedAt
			}
			return tlNodes[i].TimelineT < tlNodes[j].TimelineT
		})
		slices = append(slices, TimelineSlice{
			Timeline: tl,
			Nodes:    tlNodes,
		})
	}

	bindings := req.SkillBindings
	if bindings.IsEmpty() {
		bindings = st.SkillBindings
	}
	allSkillNames := bindings.AllNames()

	var resolvedSkills []SkillInfo
	if len(allSkillNames) > 0 {
		wsDir := req.WorkspaceDir
		if wsDir == "" {
			wsDir = filepath.Dir(storyDir)
		}
		discovered := s.DiscoverSkills(wsDir)
		byName := make(map[string]SkillInfo, len(discovered))
		for _, sk := range discovered {
			byName[strings.ToLower(sk.Name)] = sk
		}
		for _, name := range allSkillNames {
			clean := strings.TrimSpace(name)
			if clean == "" {
				continue
			}
			if found, ok := byName[strings.ToLower(clean)]; ok {
				resolvedSkills = append(resolvedSkills, found)
			} else {
				resolvedSkills = append(resolvedSkills, SkillInfo{Name: clean, Source: "unresolved"})
			}
		}
	}

	manifest := &MaterialiseManifest{
		StoryTitle:       st.Title,
		StorySlug:        st.Slug,
		StoryDir:         storyDir,
		StoryDescription: st.Description,
		SkillBindings:    bindings,
		ResolvedSkills:   resolvedSkills,
		TargetFormat:     format,
		CustomFormat:     strings.TrimSpace(req.CustomFormat),
		Instructions:     strings.TrimSpace(req.Instructions),
		OutputPath:       strings.TrimSpace(req.OutputPath),
		GeneratedAt:      NowRFC3339(),
		Timelines:         slices,
		FloatingNodes:     floating,
		PendingTasks:      pendingTasks,
		VersionReferences: versionRefs,
		Clusters:          st.Clusters,
		Edges:            st.Edges,
		Assets:           assets,
	}

	manifestPath := filepath.Join(storyDir, ManifestFileName)
	snapMeta, err := s.CreateVersionSnapshot(st, CreateVersionOptions{
		Kind:         VersionKindMaterialise,
		TargetFormat: format,
		CustomFormat: strings.TrimSpace(req.CustomFormat),
		OutputPath:   strings.TrimSpace(req.OutputPath),
		Manifest:     manifest,
	})
	if err != nil {
		return nil, "", fmt.Errorf("create materialise version snapshot: %w", err)
	}
	manifest.VersionID = snapMeta.ID

	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, "", fmt.Errorf("marshal materialise manifest: %w", err)
	}
	if err := pathguard.WriteFileAtomic(manifestPath, data, 0o644); err != nil {
		return nil, "", fmt.Errorf("write materialise.json: %w", err)
	}
	return manifest, manifestPath, nil
}

// DiscoverSkills scans local Antigravity user, plugin, and workspace skill directories.
func (s *Store) DiscoverSkills(workspaceDir string) []SkillInfo {
	seen := map[string]bool{}
	var out []SkillInfo

	isDirFollowingSymlinks := func(path string) bool {
		info, err := os.Stat(path)
		return err == nil && info.IsDir()
	}

	scanSkillsRoot := func(root, source string) {
		if root == "" {
			return
		}
		entries, err := os.ReadDir(root)
		if err != nil {
			return
		}
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), ".") {
				continue
			}
			entryDir := filepath.Join(root, e.Name())
			if !isDirFollowingSymlinks(entryDir) {
				continue
			}
			skillFile := filepath.Join(entryDir, "SKILL.md")
			raw, err := os.ReadFile(skillFile)
			if err != nil {
				continue
			}
			name, desc := parseSkillFrontmatter(string(raw), e.Name())
			if name == "" || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, SkillInfo{
				Name:        name,
				Description: desc,
				Source:      source,
				Path:        skillFile,
			})
		}
	}

	ws := ResolveWorkspace(workspaceDir)
	if ws.RootDir != "" {
		scanSkillsRoot(filepath.Join(ws.RootDir, "skills"), "workspace")
		scanSkillsRoot(filepath.Join(ws.RootDir, ".gemini", "skills"), "workspace")
	}
	if ws.IsWorktree && ws.MainRepo != "" {
		scanSkillsRoot(filepath.Join(ws.MainRepo, "skills"), "workspace")
		scanSkillsRoot(filepath.Join(ws.MainRepo, ".gemini", "skills"), "workspace")
	}

	if home, err := os.UserHomeDir(); err == nil {
		scanSkillsRoot(filepath.Join(home, ".gemini", "config", "skills"), "user")
		pluginsDir := filepath.Join(home, ".gemini", "config", "plugins")
		if plugins, err := os.ReadDir(pluginsDir); err == nil {
			for _, p := range plugins {
				if strings.HasPrefix(p.Name(), ".") {
					continue
				}
				pluginDir := filepath.Join(pluginsDir, p.Name())
				if !isDirFollowingSymlinks(pluginDir) {
					continue
				}
				scanSkillsRoot(filepath.Join(pluginDir, "skills"), "plugin")
			}
		}
	}

	sort.Slice(out, func(i, j int) bool {
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

func parseSkillFrontmatter(content, fallbackName string) (name, desc string) {
	name = fallbackName
	if !strings.HasPrefix(content, "---") {
		return name, ""
	}
	parts := strings.SplitN(content, "---", 3)
	if len(parts) < 3 {
		return name, ""
	}
	lines := strings.Split(parts[1], "\n")
	for i := 0; i < len(lines); i++ {
		line := strings.TrimSpace(lines[i])
		if strings.HasPrefix(line, "name:") {
			v := strings.TrimSpace(strings.Trim(strings.TrimPrefix(line, "name:"), `"'`))
			if v != "" {
				name = v
			}
		} else if strings.HasPrefix(line, "description:") {
			v := strings.TrimSpace(strings.TrimPrefix(line, "description:"))
			if v == ">" || v == "|" || v == ">-" || v == "|-" {
				var buf []string
				for j := i + 1; j < len(lines); j++ {
					if len(lines[j]) > 0 && (lines[j][0] == ' ' || lines[j][0] == '\t') {
						buf = append(buf, strings.TrimSpace(lines[j]))
					} else {
						break
					}
				}
				desc = strings.Join(buf, " ")
			} else {
				desc = strings.Trim(v, `"'`)
			}
		}
	}
	if len(desc) > 140 {
		desc = desc[:137] + "..."
	}
	return name, desc
}

// LoadPreferences reads ${PLUGIN_DATA}/preferences.json, returning defaults if absent.
func (s *Store) LoadPreferences() Preferences {
	prefs := Preferences{
		WorkspaceStories: map[string]string{},
		DefaultFormat:    "short_story",
		SnapToTimeline:   true,
		ShowGrid:         true,
	}
	raw, err := os.ReadFile(filepath.Join(s.DataDir, "preferences.json"))
	if err != nil {
		return prefs
	}
	_ = json.Unmarshal(raw, &prefs)
	if prefs.WorkspaceStories == nil {
		prefs.WorkspaceStories = map[string]string{}
	}
	return prefs
}

// SavePreferences writes ${PLUGIN_DATA}/preferences.json.
func (s *Store) SavePreferences(prefs Preferences) error {
	if err := os.MkdirAll(s.DataDir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(prefs, "", "  ")
	if err != nil {
		return err
	}
	return pathguard.WriteFileAtomic(filepath.Join(s.DataDir, "preferences.json"), data, 0o644)
}

func (s *Store) remapRememberedStoryPath(oldDir, newDir string) {
	prefs := s.LoadPreferences()
	cOld := CanonicalPath(oldDir)
	cNew := CanonicalPath(newDir)
	changed := false
	for k, v := range prefs.WorkspaceStories {
		if CanonicalPath(v) == cOld {
			prefs.WorkspaceStories[k] = cNew
			changed = true
		}
	}
	if changed {
		_ = s.SavePreferences(prefs)
	}
}

func sanitizeFileName(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" {
		return "asset.bin"
	}
	base = strings.ReplaceAll(base, " ", "_")
	return base
}

func detectMime(filename, declared string) string {
	if declared != "" && declared != "application/octet-stream" {
		return declared
	}
	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".m4a":
		return "audio/mp4"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".ogg", ".oga":
		return "audio/ogg"
	case ".webm":
		return "audio/webm"
	case ".mp4", ".mov":
		return "video/mp4"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".pdf":
		return "application/pdf"
	case ".md", ".markdown":
		return "text/markdown"
	case ".txt":
		return "text/plain"
	}
	if detected := mime.TypeByExtension(ext); detected != "" {
		return detected
	}
	return "application/octet-stream"
}

// InferKindFromMime maps MIME type or extension to a Ghostwriter NodeKind.
func InferKindFromMime(mimeType, filename string) NodeKind {
	m := strings.ToLower(mimeType)
	switch {
	case strings.HasPrefix(m, "audio/"):
		return KindVoice
	case strings.HasPrefix(m, "image/"):
		return KindImage
	case strings.HasPrefix(m, "video/"):
		return KindVideo
	default:
		ext := strings.ToLower(filepath.Ext(filename))
		switch ext {
		case ".m4a", ".mp3", ".wav", ".ogg", ".aac", ".flac":
			return KindVoice
		case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg":
			return KindImage
		case ".mp4", ".mov", ".mkv", ".avi", ".webm":
			return KindVideo
		}
		return KindFile
	}
}

func hasTag(tags []string, want string) bool {
	for _, t := range tags {
		if strings.EqualFold(strings.TrimSpace(t), want) {
			return true
		}
	}
	return false
}
