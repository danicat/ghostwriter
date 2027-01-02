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
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
)

// Canonical canvas geometry constants shared 1:1 with ui/src/canvas_math.ts.
const (
	SpineX0           = 120.0
	SpineDefaultWidth = 960.0
	SpineMinWidth     = 600.0
	SpineMaxWidth     = 6000.0
	SpineY            = 300.0
	NodeWidth         = 168.0
	NodeHeight        = 62.0
	ClusterPadLeft    = 22.0
	ClusterPadTop     = 34.0
	ClusterPadRight   = 22.0
	ClusterPadBottom  = 22.0
)

// Deterministic pixel alignment modes shared 1:1 with ui/src/canvas_math.ts.
const (
	AlignLeft    = "left"
	AlignCenterX = "center_x"
	AlignRight   = "right"
	AlignTop     = "top"
	AlignCenterY = "center_y"
	AlignBottom  = "bottom"
)

// Deterministic spacing distribution modes shared 1:1 with ui/src/canvas_math.ts.
const (
	DistributeHorizontal = "horizontal"
	DistributeVertical   = "vertical"
)

// ClusterPadding documents the hull padding around cluster member bounding boxes.
type ClusterPadding struct {
	Left   float64 `json:"left"`
	Top    float64 `json:"top"`
	Right  float64 `json:"right"`
	Bottom float64 `json:"bottom"`
}

// NodeGeometry describes the exact rendered pixel bounding box of a canvas card.
type NodeGeometry struct {
	NodeID     string  `json:"nodeId"`
	Title      string  `json:"title"`
	X          float64 `json:"x"`
	Y          float64 `json:"y"`
	MinX       float64 `json:"minX"`
	MinY       float64 `json:"minY"`
	MaxX       float64 `json:"maxX"`
	MaxY       float64 `json:"maxY"`
	Width      float64 `json:"width"`
	Height     float64 `json:"height"`
	TimelineID string  `json:"timelineId,omitempty"`
	TimelineT  float64 `json:"timelineT,omitempty"`
	ClusterID  string  `json:"clusterId,omitempty"`
}

// ClusterGeometry describes the exact rendered hull bounding box of a cluster.
type ClusterGeometry struct {
	ClusterID  string   `json:"clusterId"`
	Title      string   `json:"title"`
	MemberIDs  []string `json:"memberIds"`
	Empty      bool     `json:"empty,omitempty"`
	MinX       float64  `json:"minX"`
	MinY       float64  `json:"minY"`
	MaxX       float64  `json:"maxX"`
	MaxY       float64  `json:"maxY"`
	CX         float64  `json:"cx"`
	CY         float64  `json:"cy"`
	Width      float64  `json:"width"`
	Height     float64  `json:"height"`
	TimelineID string   `json:"timelineId,omitempty"`
	TimelineT  float64  `json:"timelineT,omitempty"`
}

// TimelineGeometry describes the rendered axis and horizontal span of a timeline or branch.
type TimelineGeometry struct {
	TimelineID string   `json:"timelineId"`
	Title      string   `json:"title"`
	IsMain     bool     `json:"isMain"`
	ParentID   string   `json:"parentId,omitempty"`
	Y          float64  `json:"y"`
	MinX       float64  `json:"minX"`
	MaxX       float64  `json:"maxX"`
	MinY       float64  `json:"minY"`
	MaxY       float64  `json:"maxY"`
	ForkX      float64  `json:"forkX"`
	MergeX     *float64 `json:"mergeX,omitempty"`
	Length     float64  `json:"length"`
}

// NodeOverlap records an exact axis-aligned pixel overlap between two node cards.
type NodeOverlap struct {
	NodeAID  string  `json:"nodeAId"`
	NodeBID  string  `json:"nodeBId"`
	OverlapX float64 `json:"overlapX"`
	OverlapY float64 `json:"overlapY"`
	Area     float64 `json:"area"`
}

// CanvasGeometry exposes exact canonical geometry derived from a Story without
// polluting story.json on disk.
type CanvasGeometry struct {
	SpineX0        float64            `json:"spineX0"`
	SpineY         float64            `json:"spineY"`
	SpineWidth     float64            `json:"spineWidth"`
	NodeWidth      float64            `json:"nodeWidth"`
	NodeHeight     float64            `json:"nodeHeight"`
	ClusterPadding ClusterPadding     `json:"clusterPadding"`
	Nodes          []NodeGeometry     `json:"nodes"`
	Clusters       []ClusterGeometry  `json:"clusters"`
	Timelines      []TimelineGeometry `json:"timelines"`
	Overlaps       []NodeOverlap      `json:"overlaps"`
}

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// SpineWidth returns the main Sacred Timeline width in canvas pixels (600..6000, default 960).
func SpineWidth(st *Story) float64 {
	if st == nil {
		return SpineDefaultWidth
	}
	for _, tl := range st.Timelines {
		if tl.ID == "main" && !math.IsNaN(tl.Length) && !math.IsInf(tl.Length, 0) && tl.Length >= SpineMinWidth {
			return math.Min(SpineMaxWidth, tl.Length)
		}
	}
	return SpineDefaultWidth
}

// TimelineX converts a 0..100 timeline percentage to its canvas X coordinate.
func TimelineX(t float64, st *Story) float64 {
	return SpineX0 + (clampFloat(t, 0, 100)/100.0)*SpineWidth(st)
}

// TimelineY returns the canvas Y coordinate of a timeline spine.
func TimelineY(st *Story, timelineID string) float64 {
	if st == nil {
		return SpineY
	}
	for _, tl := range st.Timelines {
		if tl.ID == timelineID {
			return SpineY + tl.OffsetY
		}
	}
	return SpineY
}

// TimelineTFromX maps a canvas X coordinate to a 0..100 timeline percentage so tethers stay straight.
func TimelineTFromX(x float64, st *Story) float64 {
	sw := SpineWidth(st)
	return clampFloat(((x-SpineX0)/sw)*100.0, 0, 100)
}

// ResizeMainSpine updates the main timeline's length in [600, 6000]. When
// rescaleAnchors is true, it rescales anchored node/cluster/branch timelineT,
// forkT, and mergeT values identically to human endcap resizing (resizeStorySpine).
func ResizeMainSpine(st *Story, nextWidth float64, rescaleAnchors bool) bool {
	if st == nil || math.IsNaN(nextWidth) || math.IsInf(nextWidth, 0) {
		return false
	}
	mainIdx := -1
	for i := range st.Timelines {
		if st.Timelines[i].ID == "main" {
			mainIdx = i
			break
		}
	}
	if mainIdx < 0 {
		return false
	}
	oldW := SpineWidth(st)
	clamped := clampFloat(nextWidth, SpineMinWidth, SpineMaxWidth)
	st.Timelines[mainIdx].Length = clamped
	if !rescaleAnchors || clamped == oldW {
		return true
	}
	ratio := oldW / clamped
	for i := range st.Nodes {
		if st.Nodes[i].TimelineID != "" {
			st.Nodes[i].TimelineT = clampFloat(((st.Nodes[i].X-SpineX0)/clamped)*100.0, 0, 100)
		}
	}
	for i := range st.Clusters {
		if st.Clusters[i].TimelineID != "" {
			st.Clusters[i].TimelineT = clampFloat(st.Clusters[i].TimelineT*ratio, 0, 100)
		}
	}
	for i := range st.Timelines {
		if st.Timelines[i].ID == "main" {
			continue
		}
		st.Timelines[i].ForkT = clampFloat(st.Timelines[i].ForkT*ratio, 2, 96)
		if st.Timelines[i].MergeT != nil {
			m := clampFloat(*st.Timelines[i].MergeT*ratio, st.Timelines[i].ForkT+4, 99)
			st.Timelines[i].MergeT = &m
		}
	}
	return true
}

// TranslateCluster shifts every member of clusterID by (dx, dy), updates
// anchored members' TimelineT, and updates the cluster's own TimelineT when
// anchored (unless explicitTimelineT is true), matching human cluster drag 1:1.
func TranslateCluster(st *Story, clusterID string, dx, dy *float64, explicitTimelineT bool) error {
	if st == nil {
		return errors.New("story is required")
	}
	clIdx := -1
	for i := range st.Clusters {
		if st.Clusters[i].ID == clusterID {
			clIdx = i
			break
		}
	}
	if clIdx < 0 {
		return fmt.Errorf("cluster %q not found", clusterID)
	}
	if dx != nil && (math.IsNaN(*dx) || math.IsInf(*dx, 0)) {
		return errors.New("dx must be a finite number")
	}
	if dy != nil && (math.IsNaN(*dy) || math.IsInf(*dy, 0)) {
		return errors.New("dy must be a finite number")
	}

	sw := SpineWidth(st)
	sumX := 0.0
	count := 0
	for i := range st.Nodes {
		if st.Nodes[i].ClusterID != clusterID {
			continue
		}
		if dx != nil {
			st.Nodes[i].X += *dx
			if st.Nodes[i].TimelineID != "" {
				st.Nodes[i].TimelineT = clampFloat(((st.Nodes[i].X-SpineX0)/sw)*100.0, 0, 100)
			}
		}
		if dy != nil {
			st.Nodes[i].Y += *dy
		}
		sumX += st.Nodes[i].X
		count++
	}

	cl := &st.Clusters[clIdx]
	if dx != nil && !explicitTimelineT && cl.TimelineID != "" {
		if count > 0 {
			centerX := sumX / float64(count)
			cl.TimelineT = clampFloat(((centerX-SpineX0)/sw)*100.0, 0, 100)
		} else {
			cl.TimelineT = clampFloat(cl.TimelineT+(*dx/sw)*100.0, 0, 100)
		}
	}
	return nil
}

// ComputeCanvasGeometry calculates exact canonical bounding boxes and pairwise
// node overlaps from st's persisted coordinates.
func ComputeCanvasGeometry(st *Story) CanvasGeometry {
	sw := SpineWidth(st)
	geom := CanvasGeometry{
		SpineX0:    SpineX0,
		SpineY:     SpineY,
		SpineWidth: sw,
		NodeWidth:  NodeWidth,
		NodeHeight: NodeHeight,
		ClusterPadding: ClusterPadding{
			Left:   ClusterPadLeft,
			Top:    ClusterPadTop,
			Right:  ClusterPadRight,
			Bottom: ClusterPadBottom,
		},
		Nodes:     []NodeGeometry{},
		Clusters:  []ClusterGeometry{},
		Timelines: []TimelineGeometry{},
		Overlaps:  []NodeOverlap{},
	}
	if st == nil {
		return geom
	}

	halfW := NodeWidth / 2.0
	halfH := NodeHeight / 2.0

	for _, n := range st.Nodes {
		geom.Nodes = append(geom.Nodes, NodeGeometry{
			NodeID:     n.ID,
			Title:      n.Title,
			X:          n.X,
			Y:          n.Y,
			MinX:       n.X - halfW,
			MinY:       n.Y - halfH,
			MaxX:       n.X + halfW,
			MaxY:       n.Y + halfH,
			Width:      NodeWidth,
			Height:     NodeHeight,
			TimelineID: n.TimelineID,
			TimelineT:  n.TimelineT,
			ClusterID:  n.ClusterID,
		})
	}

	for _, cl := range st.Clusters {
		cg := ClusterGeometry{
			ClusterID:  cl.ID,
			Title:      cl.Title,
			MemberIDs:  []string{},
			TimelineID: cl.TimelineID,
			TimelineT:  cl.TimelineT,
		}
		minX := math.Inf(1)
		minY := math.Inf(1)
		maxX := math.Inf(-1)
		maxY := math.Inf(-1)
		for _, n := range st.Nodes {
			if n.ClusterID != cl.ID {
				continue
			}
			cg.MemberIDs = append(cg.MemberIDs, n.ID)
			minX = math.Min(minX, n.X-halfW-ClusterPadLeft)
			minY = math.Min(minY, n.Y-halfH-ClusterPadTop)
			maxX = math.Max(maxX, n.X+halfW+ClusterPadRight)
			maxY = math.Max(maxY, n.Y+halfH+ClusterPadBottom)
		}
		if len(cg.MemberIDs) == 0 {
			cg.Empty = true
		} else {
			cg.MinX = minX
			cg.MinY = minY
			cg.MaxX = maxX
			cg.MaxY = maxY
			cg.CX = (minX + maxX) / 2.0
			cg.CY = (minY + maxY) / 2.0
			cg.Width = maxX - minX
			cg.Height = maxY - minY
		}
		geom.Clusters = append(geom.Clusters, cg)
	}

	for _, tl := range st.Timelines {
		y := SpineY + tl.OffsetY
		isMain := tl.ID == "main"
		if isMain {
			geom.Timelines = append(geom.Timelines, TimelineGeometry{
				TimelineID: tl.ID,
				Title:      tl.Title,
				IsMain:     true,
				Y:          y,
				MinX:       SpineX0,
				MaxX:       SpineX0 + sw,
				MinY:       y,
				MaxY:       y,
				ForkX:      SpineX0,
				Length:     sw,
			})
			continue
		}
		parentID := tl.ParentID
		if parentID == "" {
			parentID = "main"
		}
		parentY := TimelineY(st, parentID)
		forkX := TimelineX(tl.ForkT, st)
		maxX := SpineX0 + sw
		var mergeXPtr *float64
		if tl.MergeT != nil && *tl.MergeT > tl.ForkT+8 {
			mx := TimelineX(*tl.MergeT, st)
			mergeXPtr = &mx
			maxX = mx
		}
		geom.Timelines = append(geom.Timelines, TimelineGeometry{
			TimelineID: tl.ID,
			Title:      tl.Title,
			IsMain:     false,
			ParentID:   parentID,
			Y:          y,
			MinX:       forkX,
			MaxX:       maxX,
			MinY:       math.Min(y, parentY),
			MaxY:       math.Max(y, parentY),
			ForkX:      forkX,
			MergeX:     mergeXPtr,
			Length:     math.Max(0, maxX-forkX),
		})
	}

	for i := 0; i < len(geom.Nodes); i++ {
		a := geom.Nodes[i]
		for j := i + 1; j < len(geom.Nodes); j++ {
			b := geom.Nodes[j]
			ox := math.Min(a.MaxX, b.MaxX) - math.Max(a.MinX, b.MinX)
			oy := math.Min(a.MaxY, b.MaxY) - math.Max(a.MinY, b.MinY)
			if ox > 0 && oy > 0 {
				geom.Overlaps = append(geom.Overlaps, NodeOverlap{
					NodeAID:  a.NodeID,
					NodeBID:  b.NodeID,
					OverlapX: ox,
					OverlapY: oy,
					Area:     ox * oy,
				})
			}
		}
	}

	return geom
}

func resolveNodeIndices(st *Story, nodeIDs []string) ([]int, error) {
	if st == nil {
		return nil, errors.New("story is required")
	}
	byID := make(map[string]int, len(st.Nodes))
	for i, n := range st.Nodes {
		byID[n.ID] = i
	}
	seen := make(map[string]bool, len(nodeIDs))
	indices := make([]int, 0, len(nodeIDs))
	for _, raw := range nodeIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			return nil, errors.New("node_ids must not contain empty IDs")
		}
		idx, ok := byID[id]
		if !ok {
			return nil, fmt.Errorf("node %q not found", id)
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		indices = append(indices, idx)
	}
	return indices, nil
}

// AlignNodes applies deterministic pixel alignment to the explicit nodeIDs
// (matching ui/src/canvas_math.ts alignNodes pixel-for-pixel).
func AlignNodes(st *Story, nodeIDs []string, mode string) (int, error) {
	cleanMode := strings.ToLower(strings.TrimSpace(mode))
	switch cleanMode {
	case AlignLeft, AlignCenterX, AlignRight, AlignTop, AlignCenterY, AlignBottom:
	default:
		return 0, fmt.Errorf("invalid align mode %q: must be left, center_x, right, top, center_y, or bottom", mode)
	}
	indices, err := resolveNodeIndices(st, nodeIDs)
	if err != nil {
		return 0, err
	}
	if len(indices) < 2 {
		return 0, fmt.Errorf("align %q requires at least 2 distinct node_ids (got %d)", cleanMode, len(indices))
	}

	minX := math.Inf(1)
	maxX := math.Inf(-1)
	minY := math.Inf(1)
	maxY := math.Inf(-1)
	for _, idx := range indices {
		n := st.Nodes[idx]
		if n.X < minX {
			minX = n.X
		}
		if n.X > maxX {
			maxX = n.X
		}
		if n.Y < minY {
			minY = n.Y
		}
		if n.Y > maxY {
			maxY = n.Y
		}
	}
	centerX := (minX + maxX) / 2.0
	centerY := (minY + maxY) / 2.0
	updatesX := cleanMode == AlignLeft || cleanMode == AlignCenterX || cleanMode == AlignRight

	for _, idx := range indices {
		n := &st.Nodes[idx]
		switch cleanMode {
		case AlignLeft:
			n.X = minX
		case AlignCenterX:
			n.X = centerX
		case AlignRight:
			n.X = maxX
		case AlignTop:
			n.Y = minY
		case AlignCenterY:
			n.Y = centerY
		case AlignBottom:
			n.Y = maxY
		}
		if updatesX && n.TimelineID != "" {
			n.TimelineT = TimelineTFromX(n.X, st)
		}
	}
	return len(indices), nil
}

// DistributeNodes applies deterministic horizontal or vertical spacing to the
// explicit nodeIDs (matching ui/src/canvas_math.ts distributeNodes pixel-for-pixel).
func DistributeNodes(st *Story, nodeIDs []string, mode string, gapPx *float64) (int, error) {
	cleanMode := strings.ToLower(strings.TrimSpace(mode))
	switch cleanMode {
	case DistributeHorizontal, DistributeVertical:
	default:
		return 0, fmt.Errorf("invalid distribute mode %q: must be horizontal or vertical", mode)
	}
	if gapPx != nil && (math.IsNaN(*gapPx) || math.IsInf(*gapPx, 0)) {
		return 0, errors.New("gap must be a finite number")
	}
	indices, err := resolveNodeIndices(st, nodeIDs)
	if err != nil {
		return 0, err
	}
	if len(indices) < 2 {
		return 0, fmt.Errorf("distribute %q requires at least 2 distinct node_ids (got %d)", cleanMode, len(indices))
	}

	type entry struct {
		nodeIdx int
		order   int
	}
	sorted := make([]entry, len(indices))
	for i, idx := range indices {
		sorted[i] = entry{nodeIdx: idx, order: i}
	}
	sort.SliceStable(sorted, func(i, j int) bool {
		a := st.Nodes[sorted[i].nodeIdx]
		b := st.Nodes[sorted[j].nodeIdx]
		if cleanMode == DistributeHorizontal {
			if a.X != b.X {
				return a.X < b.X
			}
			if a.Y != b.Y {
				return a.Y < b.Y
			}
		} else {
			if a.Y != b.Y {
				return a.Y < b.Y
			}
			if a.X != b.X {
				return a.X < b.X
			}
		}
		return sorted[i].order < sorted[j].order
	})

	if cleanMode == DistributeHorizontal {
		if gapPx != nil {
			startX := st.Nodes[sorted[0].nodeIdx].X
			step := NodeWidth + *gapPx
			for i, e := range sorted {
				n := &st.Nodes[e.nodeIdx]
				n.X = startX + float64(i)*step
				if n.TimelineID != "" {
					n.TimelineT = TimelineTFromX(n.X, st)
				}
			}
		} else if len(sorted) >= 3 {
			startX := st.Nodes[sorted[0].nodeIdx].X
			endX := st.Nodes[sorted[len(sorted)-1].nodeIdx].X
			step := (endX - startX) / float64(len(sorted)-1)
			for i := 1; i < len(sorted)-1; i++ {
				n := &st.Nodes[sorted[i].nodeIdx]
				n.X = startX + float64(i)*step
				if n.TimelineID != "" {
					n.TimelineT = TimelineTFromX(n.X, st)
				}
			}
		}
	} else {
		if gapPx != nil {
			startY := st.Nodes[sorted[0].nodeIdx].Y
			step := NodeHeight + *gapPx
			for i, e := range sorted {
				st.Nodes[e.nodeIdx].Y = startY + float64(i)*step
			}
		} else if len(sorted) >= 3 {
			startY := st.Nodes[sorted[0].nodeIdx].Y
			endY := st.Nodes[sorted[len(sorted)-1].nodeIdx].Y
			step := (endY - startY) / float64(len(sorted)-1)
			for i := 1; i < len(sorted)-1; i++ {
				st.Nodes[sorted[i].nodeIdx].Y = startY + float64(i)*step
			}
		}
	}

	return len(sorted), nil
}
