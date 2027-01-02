---
name: ghostwriter
description: >
  Open and manipulate every aspect of the Ghostwriter Sacred Timeline and
  multimodal mind-map canvas, run research topics that populate reviewable
  canvas cards, generate Nano Banana 3 diagrams and covers, execute canvas
  tasks, and materialise voice notes, images, videos, files, URLs, and notes
  into narratives via a 3-phase isolated pipeline.
license: Apache-2.0
metadata:
  category: writing
  tags: "ghostwriter, storytelling, timeline, mind-map, multimodal, mcp-app, cat-verse"
  author: Daniela Petruzalek (daniela@danicat.dev)
  version: "0.2.3"
---

# Ghostwriter

Ghostwriter owns storytelling, unrestricted messy multimodal capture, Sacred Timelines/branches/arcs, and phased Materialise. Creative copyediting and advisory prose linters (`fog`, `slop`, `vale`) belong to Speedgrapher (when installed), never to Ghostwriter.

## Canvas Tools

- **Open, discover & manage stories**: `open_ghostwriter`, `list_stories`, `create_story`, `save_story_copy`, `get_story_graph` (also returns canonical `canvasGeometry` bounding boxes and pairwise node `overlaps`), `update_story_meta`, `list_skills`, `prepare_materialise`
- **Version snapshots & reviews**: `story_versions` (`action: "list" | "get" | "save_output" | "review" | "restore" | "delete"`) — browse immutable `<story_dir>/versions/vNNN/` timeline snapshots, attach Phase 1 Story IR and Phase 2 drafts, set verdicts (`accepted` / `partial` / `rejected`) + review notes, restore a timeline (auto-saving a pre-restore safety snapshot), or delete unwanted versions.
- **Settings**: `get_settings`, `update_settings` (non-secret two-tier General + This Workspace preferences including `theme: "system" | "light" | "dark"`)
- **Nodes**: `add_story_node` (supports `kind: "version"` + `version_id: "vNNN"` to place any saved version onto the Sacred Timeline with extraction/reuse notes in `body`; honors explicit `x`/`y` verbatim without collision nudging and derives `timeline_t` from `x` when `timeline_id` is set and `timeline_t` is omitted), `update_story_node`, `delete_story_node`
- **Timelines & branches**: `add_story_branch`, `update_story_timeline` (supports `clear_hero: true` to remove a cover/hero image and `rescale_anchors: true` when changing `main` spine `length` from `600` to `6000` px), `delete_story_branch`
- **Edges**: `connect_story_nodes`, `update_story_edge`, `delete_story_edge`
- **Clusters**: `add_story_cluster`, `update_story_cluster` (translating members by `dx`/`dy` also updates `timelineT` on anchored clusters), `delete_story_cluster`
- **Batch positioning & alignment**: `position_story_elements` — single atomic revision update that sets exact pixel coordinates for multiple `nodes` (`node_id`, `x`, `y`, `timeline_id`, `timeline_t`), `timelines` (`timeline_id`, `offset_y`, `fork_t`, `merge_t`, `length`, `rescale_anchors`), and `clusters` (`cluster_id`, `timeline_id`, `timeline_t`, `dx`, `dy`), and applies deterministic pixel `align` (`left | center_x | right | top | center_y | bottom`) and `distribute` (`horizontal | vertical` with optional border `gap` px) on explicit `node_ids`.

### Canonical Pixel Coordinate Contract

Ghostwriter renders every card, cluster hull, and timeline directly from its saved coordinates with zero auto-layout overrides:

- **Sacred Timeline spine**: starts at `spineX0 = 120`, runs horizontally at `spineY = 300`, with length `spineWidth` from `600` to `6000` px (default `960`). Branches sit at `y = 300 + timeline.offsetY`.
- **Node cards**: fixed size `168 × 62` px centered at `(node.x, node.y)` (bounding box `[x - 84, x + 84] × [y - 31, y + 31]`). A straight vertical tether occurs when `timeline_t = clamp(((x - 120) / spineWidth) * 100, 0, 100)`.
- **Cluster hulls**: tight rectangle around member node boxes expanded by `clusterPadding = { left: 22, top: 34, right: 22, bottom: 22 }`.
- **Geometry inspection & overlap checks**: Call `get_story_graph` (or inspect `canvasGeometry` returned by `position_story_elements`) to read exact node, cluster, and timeline bounding boxes plus pairwise `overlaps[]`. Place cards with `>= 24` px horizontal or vertical clearance when arranging rows or columns cleanly.

Every write increments `story.revision` so the open canvas refreshes live automatically. Follow any batch of graph edits with `open_ghostwriter(story_dir=...)` to focus the side pane.

## Handoff Workflows

### 1. Research (`[Ghostwriter · Research]`)
1. Read `story.json` (or call `get_story_graph`) and inspect the `Target:` node ID and topic.
2. Run `search_web` or a `research` subagent to gather concrete facts and primary sources.
3. Add 3 to 5 reviewable cards via `add_story_node` (`kind: "url"` or `"note"`, `tags: ["research-finding", "unreviewed"]`), fanned out near the topic node (matching `cluster_id` if inside a cluster).
4. Link each finding to the topic node with `connect_story_nodes` (`direction: "directed"`, `label: "finding"`), then call `open_ghostwriter(story_dir=...)`.

### 2. Illustrate (`[Ghostwriter · Illustrate]`)
1. Read `story.json` (including connected nodes, cluster context, and timeline `narrative`) for the target `image` card or timeline cover/key visual (blog hero, book cover, poster, title illustration).
2. Generate the artwork with **Nano Banana 3** matching the requested role and aspect ratio (one clear concept, legible text labels for diagrams, strong contrast on light and dark backgrounds).
3. Attach the PNG via `update_story_node(story_dir=..., node_id=..., file_path=..., tags=["nano-banana-3", "unreviewed"])` for `image` cards, or `update_story_timeline(story_dir=..., timeline_id=..., hero_file_path=..., hero_role=..., hero_aspect=...)` for timeline covers. Call `open_ghostwriter(story_dir=...)`.

### 3. Canvas Task (`[Ghostwriter · Task]`)
1. Read `story.json` for the target `task` node, its instructions (`body`), its `clusterId` peers, and connected edges.
2. Execute the requested graph edit directly with Ghostwriter's CRUD tools (summarising/replacing a group, splitting a beat into multiple cards, reorganising links, etc.).
3. Mark the task card done with `update_story_node(story_dir=..., node_id=..., tags=["task-done"])` (or delete it if replaced), then call `open_ghostwriter(story_dir=...)`.

### 4. Phased Materialise (`[Ghostwriter · Materialise]`)

Never run Materialise as one flat pass that loads raw canvas dumps, assets, and every skill into the same context window. Execute **3 isolated phases** using `run_workflow` or separate subagents (`invoke_subagent`) so raw spec dumps never contaminate the prose writer's context:

#### Phase 1: Distill -> Story IR (Isolated Context)
- **Inputs**: `materialise.json`, every local file in `assets[]` (voice notes, images, videos, PDFs, attached docs, and linked `versionReferences[].draftPath`), and **only** domain/reference skills (load zero voice, SEO, or lint skills in Phase 1).
- **Tasks**:
  - Process any batched `pendingTasks[]` first (updating the canvas and marking executed tasks `tags: ["task-done"]` when they request graph edits).
  - Process any `versionReferences[]` placed on the Sacred Timeline: read each entry's linked `draftPath` (`versions/vNNN/draft.md`) and follow that node's `instructions` (`body`, e.g. *"extract 1st paragraph"*, *"use the 2nd table"*, *"keep the opening hook only"*) to distill only the requested passages or structures into Story IR at that node's timeline position.
  - Never police what the user dropped onto canvas notes.
  - Anchor the narrative around each timeline's `narrative`, follow `timelines[]` sorted by `timelineT` (note that timeline-anchored cluster members inherit their cluster's `timelineId`/`timelineT`), weave branches at `forkT`/`mergeT`, and honor edges (`node`/`cluster` links and dashed callback `arc` edges).
  - Preserve editorial locks losslessly:
    - `citation: true`: verbatim lock (exact full quote, zero paraphrasing or trimming).
    - `copyeditOnly: true`: face-value lock (grammar/typo fixes only; keep tone and phrasing intact).
- **Output**:
  1. A clean **Story IR** (plain-English narrative beats in timeline/branch/arc order, with visual asset placements for `heroRelPath` and `image`/`video` cards, plus explicit verbatim/copyedit locks). When `targetFormat` is `social_campaign`, distill the canvas graph (`timelines`, `clusters`, `edges`, `assets`) into clean day-by-day campaign beats paired with their source asset paths (`<storyDir>/assets/...`), without leaking raw canvas dumps.
  2. Respect `skillBindings` (`preActivate` loaded once before reading cards, `byCardType` activated per card kind, and `review` run in Phase 3 after drafting).
  3. A **quarantined evidence/B-roll ledger** (raw citations, URLs, spec details, and background facts kept separate from the narrative beats).
  4. If `materialise.json` includes `versionId`, persist Phase 1 Story IR into the immutable snapshot with `story_versions(action="save_output", story_dir=..., version_id=<versionId>, story_ir=...)`.

#### Phase 2: Blind Voice Draft (Fresh Isolated Context)
- **Inputs**: **ONLY** the Phase 1 Story IR, verbatim/copyedit locks, target format (`targetFormat` / `customFormat`) and `instructions`, active clarity/voice skills from `resolvedSkills[]` (such as `plain-english` and `my-voice`, fresh-read via `read_file`), and optionally 2-3 curated workspace excerpts matching the target form.
- **Strict isolation**: This writer NEVER sees raw `materialise.json`, raw spec dumps, or unflagged research cards.
- **Output**:
  - For single-document formats (`blog_post`, `short_story`, etc.): save the finished draft to disk (`outputPath` if specified, otherwise `<storyDir>/<storySlug>-<targetFormat>.md`) and persist it into the snapshot with `story_versions(action="save_output", story_dir=..., version_id=<versionId>, draft=..., output_path=...)`.
  - For `social_campaign`: write one individual Markdown post per beat into `<outputPath>/<NN>-<slug>.md` (default `<storyDir>/posts/`), copy each post's paired image or video into `<outputPath>` and reference it with a local relative link (`./<asset-file>`) so any output folder is self-contained, and save a concise campaign index (listing each post file and its paired media) normally via `story_versions(action="save_output", story_dir=..., version_id=<versionId>, draft=<campaign index markdown>, output_path=<postsDir>)`.
  - Do **not** run `fog`, `slop`, or `vale` in Ghostwriter.

#### Phase 3: Optional Cold-Reader Marginalia & Speedgrapher Handoff (Fresh Isolated Context)
- **Inputs**: **ONLY** the rendered draft from Phase 2 plus a 1-line reader floor (who the reader is and what they know).
- **Task**: Act as a blind first-time reader and inject **at most 5 to 7** typed inline review comments directly below the relevant paragraphs on disk using Speedgrapher's standard HTML comment syntax:
  `<!-- review(id="r1", quote="short anchor excerpt"): [TAG] Concise reader reaction. -->`
  Allowed tags: `[LOST]`, `[SKIMMING]`, `[SPEC-DUMP]`, `[META]`, and positive `[WANT MORE]` sparks.
- **Handoff**:
  - If `open_speedgrapher` is available in this session, call `open_speedgrapher(workspace=<active workspace>, path=<draft path>, mode="reviewer")` (or `"editor"`) so the user can review the marginalia and polish the draft in Speedgrapher.
  - For `social_campaign`, add brief inline review notes across the generated post files on disk (staying concise per post), open the first post `.md` file in Speedgrapher when installed (never pass a folder path to `open_speedgrapher`), and list all generated post files in chat.
  - If Speedgrapher is **not** installed, skip `open_speedgrapher` cleanly, link the saved Markdown file in chat, and keep standalone Ghostwriter working without errors.
