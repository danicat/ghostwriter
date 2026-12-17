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
	"strings"
	"time"
)

const (
	HistoryDirName   = "history"
	HistoryIndexFile = "index.json"
	maxAutoHistory   = 120
)

// CheckpointMeta describes one persisted snapshot in <storyDir>/history/.
type CheckpointMeta struct {
	ID            string `json:"id"`
	Revision      int    `json:"revision"`
	Timestamp     string `json:"timestamp"`
	Label         string `json:"label"`
	Kind          string `json:"kind"`  // "auto", "manual", or "restore"
	Actor         string `json:"actor"` // "user" or "agent"
	NodeCount     int    `json:"nodeCount"`
	EdgeCount     int    `json:"edgeCount"`
	TimelineCount int    `json:"timelineCount"`
	ClusterCount  int    `json:"clusterCount"`
}

func (s *Store) historyDir(storyDir string) string {
	return filepath.Join(storyDir, HistoryDirName)
}

// ListCheckpoints returns saved checkpoints newest-first.
func (s *Store) ListCheckpoints(storyDir string) ([]CheckpointMeta, error) {
	if strings.TrimSpace(storyDir) == "" {
		return nil, errors.New("story directory is required")
	}
	raw, err := os.ReadFile(filepath.Join(s.historyDir(storyDir), HistoryIndexFile))
	if err != nil {
		if os.IsNotExist(err) {
			return []CheckpointMeta{}, nil
		}
		return nil, err
	}
	var list []CheckpointMeta
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	return list, nil
}

func (s *Store) saveCheckpointIndex(storyDir string, list []CheckpointMeta) error {
	hDir := s.historyDir(storyDir)
	if err := os.MkdirAll(hDir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(hDir, HistoryIndexFile+".tmp")
	target := filepath.Join(hDir, HistoryIndexFile)
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

// RecordCheckpoint saves a full immutable snapshot of st into <storyDir>/history/.
// When force is false (auto checkpoints), consecutive coordinate-only drags within 20s
// are coalesced so history stays readable.
func (s *Store) RecordCheckpoint(st *Story, kind, actor, label string, force bool) (*CheckpointMeta, error) {
	if st == nil || strings.TrimSpace(st.FolderPath) == "" {
		return nil, errors.New("story folder path is required")
	}
	if kind == "" {
		kind = "auto"
	}
	if actor == "" {
		actor = "user"
	}

	list, err := s.ListCheckpoints(st.FolderPath)
	if err != nil {
		return nil, err
	}

	if !force && len(list) > 0 && list[0].Kind == "auto" && list[0].Actor == actor {
		prev := list[0]
		sameCounts := prev.NodeCount == len(st.Nodes) &&
			prev.EdgeCount == len(st.Edges) &&
			prev.TimelineCount == len(st.Timelines) &&
			prev.ClusterCount == len(st.Clusters)
		if sameCounts {
			if prevTime, err := time.Parse(time.RFC3339, prev.Timestamp); err == nil {
				if time.Since(prevTime) < 20*time.Second {
					// Coalesce rapid drag/typing saves into the latest auto checkpoint.
					if err := s.writeCheckpointSnapshot(st.FolderPath, prev.ID, st); err == nil {
						list[0].Revision = st.Revision
						list[0].Timestamp = NowRFC3339()
						_ = s.saveCheckpointIndex(st.FolderPath, list)
						return &list[0], nil
					}
				}
			}
		}
	}

	if strings.TrimSpace(label) == "" {
		label = summarizeCheckpoint(st, list, actor)
	}

	meta := CheckpointMeta{
		ID:            NewID("cp"),
		Revision:      st.Revision,
		Timestamp:     NowRFC3339(),
		Label:         strings.TrimSpace(label),
		Kind:          kind,
		Actor:         actor,
		NodeCount:     len(st.Nodes),
		EdgeCount:     len(st.Edges),
		TimelineCount: len(st.Timelines),
		ClusterCount:  len(st.Clusters),
	}

	if err := s.writeCheckpointSnapshot(st.FolderPath, meta.ID, st); err != nil {
		return nil, err
	}

	// Prepend newest-first
	list = append([]CheckpointMeta{meta}, list...)

	// Prune oldest auto checkpoints beyond maxAutoHistory (never prune manual checkpoints)
	autoCount := 0
	var pruned []CheckpointMeta
	for _, item := range list {
		if item.Kind == "auto" {
			autoCount++
			if autoCount > maxAutoHistory {
				_ = os.Remove(filepath.Join(s.historyDir(st.FolderPath), item.ID+".json"))
				continue
			}
		}
		pruned = append(pruned, item)
	}

	if err := s.saveCheckpointIndex(st.FolderPath, pruned); err != nil {
		return nil, err
	}
	return &meta, nil
}

func (s *Store) writeCheckpointSnapshot(storyDir, id string, st *Story) error {
	hDir := s.historyDir(storyDir)
	if err := os.MkdirAll(hDir, 0o755); err != nil {
		return err
	}
	diskCopy := portableStoryForDisk(st)
	data, err := json.MarshalIndent(&diskCopy, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(hDir, id+".json"), data, 0o644)
}

// LoadCheckpoint reads the full Story snapshot for checkpointId.
func (s *Store) LoadCheckpoint(storyDir, checkpointID string) (*Story, error) {
	validStoryDir, err := ValidateLocalPath(storyDir, DefaultAllowedRoots())
	if err != nil {
		return nil, fmt.Errorf("invalid story directory: %w", err)
	}
	cpPath, err := ValidateRelativeChild(s.historyDir(validStoryDir), checkpointID+".json")
	if err != nil {
		return nil, fmt.Errorf("invalid checkpoint ID %q: %w", checkpointID, err)
	}
	raw, err := os.ReadFile(cpPath)
	if err != nil {
		return nil, fmt.Errorf("read checkpoint %s: %w", checkpointID, err)
	}
	var st Story
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("parse checkpoint %s: %w", checkpointID, err)
	}
	absDir := CanonicalPath(storyDir)
	st.FolderPath = absDir
	for i := range st.Timelines {
		if st.Timelines[i].HeroRelPath != "" {
			st.Timelines[i].HeroAbsPath = filepath.Join(absDir, st.Timelines[i].HeroRelPath)
		}
	}
	for i := range st.Nodes {
		if st.Nodes[i].AssetRelPath != "" {
			st.Nodes[i].AssetAbsPath = filepath.Join(absDir, st.Nodes[i].AssetRelPath)
		}
	}
	return &st, nil
}

// RestoreCheckpoint saves a safety checkpoint of the current story, then restores checkpointID.
func (s *Store) RestoreCheckpoint(storyDir, checkpointID string) (*Story, *CheckpointMeta, error) {
	current, err := s.LoadStory(storyDir)
	if err == nil {
		_, _ = s.RecordCheckpoint(current, "auto", "user", "Before rewind", true)
	}

	snap, err := s.LoadCheckpoint(storyDir, checkpointID)
	if err != nil {
		return nil, nil, err
	}
	if current != nil && current.Revision > snap.Revision {
		snap.Revision = current.Revision
	}
	if err := s.SaveStory(snap); err != nil {
		return nil, nil, err
	}
	cpLabel := fmt.Sprintf("Restored checkpoint %s", checkpointID)
	if list, err := s.ListCheckpoints(storyDir); err == nil {
		for _, item := range list {
			if item.ID == checkpointID {
				cpLabel = fmt.Sprintf("Restored: %s", item.Label)
				break
			}
		}
	}
	meta, err := s.RecordCheckpoint(snap, "restore", "user", cpLabel, true)
	if err != nil {
		return snap, nil, nil
	}
	return snap, meta, nil
}

func summarizeCheckpoint(st *Story, existing []CheckpointMeta, actor string) string {
	prefix := ""
	if actor == "agent" {
		prefix = "Agent: "
	}
	if len(existing) == 0 {
		return fmt.Sprintf("%sInitial snapshot (%d nodes, %d edges)", prefix, len(st.Nodes), len(st.Edges))
	}
	prev := existing[0]
	var parts []string
	if d := len(st.Nodes) - prev.NodeCount; d > 0 {
		parts = append(parts, fmt.Sprintf("+%d node(s)", d))
	} else if d < 0 {
		parts = append(parts, fmt.Sprintf("%d node(s)", d))
	}
	if d := len(st.Edges) - prev.EdgeCount; d > 0 {
		parts = append(parts, fmt.Sprintf("+%d edge(s)", d))
	} else if d < 0 {
		parts = append(parts, fmt.Sprintf("%d edge(s)", d))
	}
	if d := len(st.Timelines) - prev.TimelineCount; d > 0 {
		parts = append(parts, fmt.Sprintf("+%d branch(es)", d))
	} else if d < 0 {
		parts = append(parts, fmt.Sprintf("%d branch(es)", d))
	}
	if d := len(st.Clusters) - prev.ClusterCount; d > 0 {
		parts = append(parts, fmt.Sprintf("+%d cluster(s)", d))
	} else if d < 0 {
		parts = append(parts, fmt.Sprintf("%d cluster(s)", d))
	}
	if len(parts) == 0 {
		return fmt.Sprintf("%sUpdated canvas (%d nodes, %d edges)", prefix, len(st.Nodes), len(st.Edges))
	}
	return prefix + strings.Join(parts, ", ")
}
