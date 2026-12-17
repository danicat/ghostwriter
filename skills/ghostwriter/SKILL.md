---
name: ghostwriter
description: >
  Open and manipulate every aspect of the Ghostwriter Sacred Timeline and
  multimodal mind-map canvas, run research topics that populate reviewable
  canvas cards, and materialise voice notes, images, videos, files, URLs, and
  written notes into complete narratives while strictly enforcing story-selected
  skills.
license: Apache-2.0
metadata:
  category: writing
  tags: "ghostwriter, storytelling, timeline, mind-map, multimodal, mcp-app, cat-verse"
  author: Daniela Petruzalek (daniela@danicat.dev)
  version: "0.1.0"
---

# Ghostwriter

Ghostwriter turns a visual story graph into finished creative or technical narratives.

## Canvas Tools

- **Open & inspect**: `open_ghostwriter`, `get_story_graph`, `update_story_meta`
- **Nodes**: `add_story_node`, `update_story_node`, `delete_story_node`
- **Timelines & branches**: `add_story_branch`, `update_story_timeline`, `delete_story_branch`
- **Edges**: `connect_story_nodes`, `update_story_edge`, `delete_story_edge`
- **Clusters**: `add_story_cluster`, `update_story_cluster`, `delete_story_cluster`

Every write increments the story's revision so the open Ghostwriter canvas refreshes live automatically. Follow a batch of edits with `open_ghostwriter(story_dir=...)` to focus the pane.

## Workflow

1. **Co-author the graph**: Inspect with `get_story_graph` and manipulate nodes, branches, edges, clusters, title, or active skills with the tools above.
2. **Research topics (`[Ghostwriter · Research]`)**:
   - Use `search_web` or a research agent to investigate the topic node.
   - Create 3 to 5 concise reviewable cards via `add_story_node` (`kind: "url"` or `"note"`, `tags: ["research-finding", "unreviewed"]`), fanned out near the topic node's coordinates.
   - Link each card to the topic node via `connect_story_nodes` (`label: "finding"`), then call `open_ghostwriter(story_dir=...)`.
3. **Illustrations, diagrams & cover/key visuals (`[Ghostwriter · Illustrate]`)**:
   - Inspect `story.json` (including connected nodes, cluster context, and timeline `narrative`) for the target `illustration` card or timeline cover/key visual (blog hero, book cover, poster, chapter opener, etc.).
   - Generate the artwork with **Nano Banana 3** matching the requested role and aspect ratio (clean, uncluttered, one clear concept, legible labels, high contrast on light and dark backgrounds).
   - Attach the generated PNG directly using `update_story_node(node_id=..., file_path=..., tags=["illustration", "unreviewed"])` for diagram cards or `update_story_timeline(timeline_id=..., hero_file_path=..., hero_role=..., hero_aspect=...)` for cover/key visuals, then call `open_ghostwriter(story_dir=...)`.
4. **Canvas task cards (`[Ghostwriter · Task]`)**:
   - Inspect `story.json` for the target `task` card, its cluster peers, and connected cards.
   - Execute the requested canvas edit using Ghostwriter's CRUD tools (summarising/replacing a group, splitting a card into multiple beats, reorganising connections, etc.).
   - Mark the task card done with `update_story_node(node_id=..., tags=["task-done"])` (or delete it if replaced), then call `open_ghostwriter(story_dir=...)`.
5. **Materialise a narrative (`[Ghostwriter · Materialise]`)**:
   - Read `<storyDir>/materialise.json` first, including any batched `pendingTasks[]`.
   - **Fresh-load every skill**: Call `read_file` on every `resolvedSkills[].path` right before drafting, even if the skill was loaded earlier in the conversation. Never skip a listed skill; if a listed skill is unresolved on disk, load it via `kungfu` or report the missing skill explicitly.
   - Call `read_file` on every file path in `assets[]` so voice notes, images, videos, PDFs, and attached documents all inform the draft.
   - Anchor the piece around each timeline's broad-strokes `narrative` (the Sacred Timeline's overarching through-line and each branch's subplot arc), follow `timelines` in `timelineT` order, place timeline-anchored `clusters` (`timelineId`/`timelineT`) at their exact spine positions, weave branches at their `forkT`/`mergeT` points, and honor `edges` (which may connect nodes and/or clusters: `node -> node`, `cluster -> node`, `node -> cluster`, or `cluster -> cluster`) — especially dashed narrative callback `arc` edges (`style: "arc"`), where you explicitly recall and weave the source card or cluster into the target card or cluster.
   - **Honor note editorial flags**: Preserve `citation: true` notes verbatim (full exact quote); treat `copyeditOnly: true` notes at face value (fix typos/grammar only, keeping tone and voice intact).
   - **Translate raw source cards**: For unflagged notes and research cards, do not copy raw API symbols, config keys, or inline code into reader prose unless the user explicitly requested a code tutorial or API reference.
   - **Self-audit before saving**: Check the completed draft against every constraint of every loaded skill (for example: audit all backticks and implementation leaks for `plain-english`; run `fog`/`slop`/`vale` for `readability`; apply voice filters for `my-voice`). Fix all violations before saving the final file to disk and presenting it to the user.
