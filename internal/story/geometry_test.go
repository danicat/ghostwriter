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
	"math"
	"testing"
)

func almostEqual(a, b float64) bool {
	return math.Abs(a-b) < 1e-6
}

func TestComputeCanvasGeometryAndOverlaps(t *testing.T) {
	mergeT := 80.0
	st := &Story{
		ID:    "s-geom",
		Title: "Geometry Check",
		Timelines: []Timeline{
			{ID: "main", Title: "Sacred Timeline", ForkT: 0, OffsetY: 0, Length: 2400},
			{ID: "br-1", Title: "Subplot", ParentID: "main", ForkT: 25, MergeT: &mergeT, OffsetY: -180},
		},
		Clusters: []Cluster{
			{ID: "cl-1", Title: "Act I", TimelineID: "main", TimelineT: 30},
			{ID: "cl-empty", Title: "Empty"},
		},
		Nodes: []Node{
			{ID: "n1", Kind: KindNote, Title: "Card A", ClusterID: "cl-1", TimelineID: "main", TimelineT: 10, X: 300, Y: 180},
			// Overlaps n1 horizontally by 68 px (300+84 - (400-84) = 68) and vertically by 42 px (180+31 - (200-31) = 42)
			{ID: "n2", Kind: KindNote, Title: "Card B", ClusterID: "cl-1", TimelineID: "main", TimelineT: 15, X: 400, Y: 200},
			// Flush edge-to-edge with n1 horizontally (300 + 168 = 468): zero overlap
			{ID: "n3", Kind: KindNote, Title: "Card C", X: 468, Y: 180},
		},
	}

	g := ComputeCanvasGeometry(st)
	if g.SpineX0 != 120 || g.SpineY != 300 || g.SpineWidth != 2400 || g.NodeWidth != 168 || g.NodeHeight != 62 {
		t.Fatalf("unexpected canonical constants: %+v", g)
	}
	if g.ClusterPadding != (ClusterPadding{Left: 22, Top: 34, Right: 22, Bottom: 22}) {
		t.Fatalf("unexpected clusterPadding: %+v", g.ClusterPadding)
	}
	if len(g.Nodes) != 3 {
		t.Fatalf("expected 3 nodes, got %d", len(g.Nodes))
	}
	if g.Nodes[0].MinX != 216 || g.Nodes[0].MaxX != 384 || g.Nodes[0].MinY != 149 || g.Nodes[0].MaxY != 211 {
		t.Fatalf("unexpected n1 bbox: %+v", g.Nodes[0])
	}
	if len(g.Clusters) != 2 {
		t.Fatalf("expected 2 clusters, got %d", len(g.Clusters))
	}
	cl1 := g.Clusters[0]
	if cl1.Empty || cl1.MinX != 216-22 || cl1.MinY != 149-34 || cl1.MaxX != 484+22 || cl1.MaxY != 231+22 {
		t.Fatalf("unexpected cl-1 bbox: %+v", cl1)
	}
	if !g.Clusters[1].Empty {
		t.Fatalf("expected cl-empty to have Empty=true, got %+v", g.Clusters[1])
	}
	if len(g.Timelines) != 2 || g.Timelines[0].MaxX != 2520 || g.Timelines[1].Y != 120 || g.Timelines[1].ForkX != 720 || g.Timelines[1].MergeX == nil || *g.Timelines[1].MergeX != 2040 {
		t.Fatalf("unexpected timelines geometry: %+v", g.Timelines)
	}
	// Pairwise overlaps: n1-n2 overlaps (68x42), n2-n3 overlaps (100x42), n1-n3 is flush (0x62 -> NOT overlapping)
	if len(g.Overlaps) != 2 {
		t.Fatalf("expected 2 overlaps (n1-n2 and n2-n3, not flush n1-n3), got %+v", g.Overlaps)
	}
	if g.Overlaps[0].NodeAID != "n1" || g.Overlaps[0].NodeBID != "n2" || !almostEqual(g.Overlaps[0].OverlapX, 68) || !almostEqual(g.Overlaps[0].OverlapY, 42) {
		t.Fatalf("unexpected first overlap: %+v", g.Overlaps[0])
	}
}

func TestResizeMainSpineAndTranslateCluster(t *testing.T) {
	mergeT := 80.0
	st := &Story{
		Timelines: []Timeline{
			{ID: "main", Title: "Sacred", Length: 1200},
			{ID: "br", Title: "Sub", ParentID: "main", ForkT: 40, MergeT: &mergeT, OffsetY: -150},
		},
		Clusters: []Cluster{
			{ID: "cl-1", Title: "Group", TimelineID: "main", TimelineT: 50},
		},
		Nodes: []Node{
			{ID: "n1", ClusterID: "cl-1", TimelineID: "main", TimelineT: 40, X: 600, Y: 180},
			{ID: "n2", ClusterID: "cl-1", TimelineID: "main", TimelineT: 60, X: 840, Y: 180},
		},
	}

	// Translate cluster by (+120, -30) -> members move to 720, 960 (avg 840 -> t = (840-120)/1200*100 = 60%)
	dx, dy := 120.0, -30.0
	if err := TranslateCluster(st, "cl-1", &dx, &dy, false); err != nil {
		t.Fatalf("TranslateCluster: %v", err)
	}
	if st.Nodes[0].X != 720 || st.Nodes[0].Y != 150 || st.Nodes[1].X != 960 || st.Nodes[1].Y != 150 {
		t.Fatalf("unexpected translated member positions: %+v", st.Nodes)
	}
	if !almostEqual(st.Nodes[0].TimelineT, 50) || !almostEqual(st.Nodes[1].TimelineT, 70) {
		t.Fatalf("unexpected member timelineT after cluster translate: %+v", st.Nodes)
	}
	if !almostEqual(st.Clusters[0].TimelineT, 60) {
		t.Fatalf("cluster TimelineT = %v, want 60", st.Clusters[0].TimelineT)
	}

	// Stretch main spine to 2400 with rescaleAnchors=true (ratio 0.5)
	ResizeMainSpine(st, 2400, true)
	if SpineWidth(st) != 2400 {
		t.Fatalf("SpineWidth = %v, want 2400", SpineWidth(st))
	}
	if !almostEqual(st.Nodes[0].TimelineT, 25) || !almostEqual(st.Clusters[0].TimelineT, 30) || !almostEqual(st.Timelines[1].ForkT, 20) || !almostEqual(*st.Timelines[1].MergeT, 40) {
		t.Fatalf("unexpected rescaled anchors: nodes=%+v clusters=%+v timelines=%+v", st.Nodes, st.Clusters, st.Timelines)
	}
}

func TestAlignAndDistributeNodesDeterministicParity(t *testing.T) {
	st := &Story{
		Timelines: []Timeline{{ID: "main", Title: "Sacred", Length: 960}},
		Nodes: []Node{
			{ID: "a", TimelineID: "main", TimelineT: 10, X: 216, Y: 120},
			{ID: "b", TimelineID: "main", TimelineT: 50, X: 600, Y: 200},
			{ID: "c", TimelineID: "", TimelineT: 0, X: 800, Y: 160},
		},
	}

	if _, err := AlignNodes(st, []string{"a", "b", "c"}, AlignTop); err != nil {
		t.Fatalf("AlignNodes(top): %v", err)
	}
	for _, n := range st.Nodes {
		if n.Y != 120 {
			t.Fatalf("expected all Y=120, got %+v", st.Nodes)
		}
	}

	gap := 32.0
	if _, err := DistributeNodes(st, []string{"c", "a", "b"}, DistributeHorizontal, &gap); err != nil {
		t.Fatalf("DistributeNodes(horizontal, gap=32): %v", err)
	}
	if st.Nodes[0].X != 216 || st.Nodes[1].X != 416 || st.Nodes[2].X != 616 {
		t.Fatalf("expected [216, 416, 616], got [%v, %v, %v]", st.Nodes[0].X, st.Nodes[1].X, st.Nodes[2].X)
	}
	if !almostEqual(st.Nodes[1].TimelineT, ((416.0-120.0)/960.0)*100.0) {
		t.Fatalf("expected anchored node b timelineT synced, got %v", st.Nodes[1].TimelineT)
	}
	if st.Nodes[2].TimelineT != 0 {
		t.Fatalf("expected floating node c timelineT=0, got %v", st.Nodes[2].TimelineT)
	}

	// Verify zero overlaps after gap=32 distribution
	if g := ComputeCanvasGeometry(st); len(g.Overlaps) != 0 {
		t.Fatalf("expected 0 overlaps after gap=32 distribution, got %+v", g.Overlaps)
	}

	// Even distribution without gap
	st.Nodes[2].X = 816
	if _, err := DistributeNodes(st, []string{"a", "b", "c"}, DistributeHorizontal, nil); err != nil {
		t.Fatalf("DistributeNodes(horizontal, even): %v", err)
	}
	if !almostEqual(st.Nodes[1].X, 516) {
		t.Fatalf("expected middle node at 516, got %v", st.Nodes[1].X)
	}

	// Align center_x, right, left, bottom, center_y
	if _, err := AlignNodes(st, []string{"a", "b", "c"}, AlignCenterX); err != nil {
		t.Fatalf("AlignNodes(center_x): %v", err)
	}
	if !almostEqual(st.Nodes[0].X, 516) || !almostEqual(st.Nodes[2].X, 516) {
		t.Fatalf("expected all X=516, got %+v", st.Nodes)
	}

	// Validation errors
	if _, err := AlignNodes(st, []string{"a"}, AlignLeft); err == nil {
		t.Fatalf("expected error for <2 nodes")
	}
	if _, err := AlignNodes(st, []string{"a", "missing"}, AlignLeft); err == nil {
		t.Fatalf("expected error for unknown node")
	}
	if _, err := AlignNodes(st, []string{"a", "b"}, "diagonal"); err == nil {
		t.Fatalf("expected error for invalid align mode")
	}
	if _, err := DistributeNodes(st, []string{"a", "b"}, "radial", nil); err == nil {
		t.Fatalf("expected error for invalid distribute mode")
	}
}
