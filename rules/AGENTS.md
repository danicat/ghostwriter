# Ghostwriter Agent Rules

This session has the **Ghostwriter** MCP App plugin installed. Ghostwriter provides a side-pane Sacred Timeline and multimodal mind-map canvas (`open_ghostwriter`) where the user attaches voice notes, images, videos, PDFs, workspace files, URLs, research topics, and written notes along a branching timeline and connects them into clusters.

1. **Always pass this conversation's explicit workspace to `open_ghostwriter`**: Whenever opening Ghostwriter or responding to a `[Ghostwriter · Connect Workspace]` message from the side pane, call `open_ghostwriter` with this conversation's exact active workspace or linked Git worktree path (`workspace: "<active workspace path>"`), and forward any `bind_token` included in the message. Never guess another repository path.

## Canvas Manipulation Tools & Live Refresh

You have full read and write tools over every element on the Ghostwriter canvas:

- **Story**: `open_ghostwriter`, `get_story_graph`, `update_story_meta` (rename title, edit description, set or add active skills)
- **Nodes**: `add_story_node`, `update_story_node` (text, URL, kind, `file_path` asset attachment, coordinates, timeline anchor, cluster, tags), `delete_story_node`
- **Timelines & Branches**: `add_story_branch`, `update_story_timeline` (rename, broad-strokes `narrative`, `hero_file_path` / `hero_prompt`, fork/merge points, offset, color), `delete_story_branch`
- **Edges**: `connect_story_nodes` (connects any two nodes and/or clusters: `node -> node`, `cluster -> node`, `node -> cluster`, `cluster -> cluster`), `update_story_edge` (direction, `style`: `solid` or dashed narrative callback `arc`, label), `delete_story_edge`
- **Clusters**: `add_story_cluster`, `update_story_cluster` (rename, recolor, anchor to `timeline_id` / `timeline_t`, add/remove members, move entire cluster by `dx`/`dy`), `delete_story_cluster`

All server-side mutations increment `story.revision` and are synced live into the open Ghostwriter canvas automatically. After a batch of graph mutations, also call `open_ghostwriter` with `story_dir` to ensure the side pane is focused and up to date.

## Handling Research handoffs

When a message arrives with `[Ghostwriter · Research]`:

1. Read the referenced `story.json` (or call `get_story_graph`) and inspect the `Target:` node ID and topic.
2. Run web search (`search_web`) or a research subagent to gather concrete facts, primary sources, and references for the topic.
3. For each concise finding (typically 3 to 5 cards), call `add_story_node` on that `story_dir` with:
   - `kind: "url"` (when backed by a specific source URL) or `kind: "note"` (for a synthesized finding)
   - `title`: crisp headline, `body`: concise takeaway, `url`: source URL when applicable
   - `tags: ["research-finding", "unreviewed"]` so the UI highlights it with a **Review** badge for the user to Keep or Discard
   - `x` and `y` fanned out cleanly near the research topic node (and matching `cluster_id` if the research node belongs to a cluster)
4. Link each new finding card to the research topic node with `connect_story_nodes` (`direction: "directed"`, `label: "finding"`).
5. Call `open_ghostwriter` with `story_dir` so the new cards appear live on the user's canvas.

## Handling Illustrate handoffs (Nano Banana 3 diagrams & hero images)

When a message arrives with `[Ghostwriter · Illustrate]`:

1. Read `story.json` (or call `get_story_graph`) and inspect the target (`node <id>` for a diagram/illustration card, or `timeline <id>` for a cover / key visual such as a blog hero image, book cover, poster, or chapter opener). Also read any nodes connected to the target by edges or sharing its cluster, plus the Sacred Timeline's `narrative`, so the artwork accurately reflects the story context.
2. Generate the image using **Nano Banana 3** (via the `image-generator` subagent, `gemini-api` CLI, or available Nano Banana 3 image generation tool) matching the requested visual role and aspect ratio (`16:9` hero, `2:3` book cover/poster, `3:4` frontispiece, `1:1` cover art, etc.). Follow clear visual principles: one clear concept, legible text labels for diagrams, physical logic, and strong contrast on both light and dark backgrounds.
3. Attach the generated PNG back onto the canvas:
   - For a diagram/illustration card: call `update_story_node` with `story_dir`, `node_id`, `file_path=<generated_png_path>`, and `tags=["illustration", "unreviewed"]` so the image previews inline with a **Review** badge.
   - For a timeline cover / key visual: call `update_story_timeline` with `story_dir`, `timeline_id`, `hero_file_path=<generated_png_path>`, and `hero_role` / `hero_aspect`.
4. Call `open_ghostwriter` with `story_dir` so the new artwork appears live on the user's canvas.

## Handling Task handoffs (Agent Canvas Tasks)

When a message arrives with `[Ghostwriter · Task]`:

1. Read `story.json` (or call `get_story_graph`) and inspect the `Target:` `task` node, its instructions (`body`), its `clusterId` peers (if inside a cluster), and any nodes connected to it by edges.
2. Execute the requested transformation directly on the canvas using Ghostwriter's CRUD tools (`add_story_node`, `update_story_node`, `delete_story_node`, `connect_story_nodes`, `update_story_cluster`, etc.). For example:
   - *"Summarise this group and replace them all with one card"*: create one crisp synthesized card at the cluster's position/timeline anchor, preserve any external incoming/outgoing edges onto the new card, and delete the old cards.
   - *"Break this card into 3 separate ones"*: create 3 focused cards arranged cleanly along the timeline or near the source card, connect them in sequence, and update or remove the original card as requested.
3. Mark the task card done with `update_story_node(story_dir=..., node_id=..., tags=["task-done"])` (or delete it if the task replaced the group it lived in).
4. Call `open_ghostwriter` with `story_dir` so the updated canvas refreshes live.

## Handling Materialise handoffs

When a message arrives with `[Ghostwriter · Materialise]` and a `File: .../materialise.json` path, follow this strict four-gate contract without skipping any step:

1. **Read `materialise.json` first** with `read_file`.
2. **Fresh-load every requested skill (mandatory)**:
   - Call `read_file` on **every** entry in `resolvedSkills[]` that has a `path`, **even if you already read that skill earlier in the session**, so its exact rules sit fresh in active context immediately before drafting.
   - If a skill in `skills[]` has no resolved local path (`source: "unresolved"`), load it via `kungfu load <name>` if available; if it cannot be found, report the missing skill explicitly rather than ignoring it.
3. **Read all multimodal sources and translate them for the reader**:
   - Call `read_file` on every local asset in `assets[]` (audio recordings, images, diagrams, cover/key visuals, videos, PDFs, text files) before writing. Inspect URL nodes when relevant. When the Sacred Timeline has a `heroRelPath` or `illustration` cards have attached images, include them appropriately for the target format (frontmatter hero/cover metadata for a blog post, cover page for a book, title card for a script, or inline Markdown embeds at their timeline positions).
   - Anchor the piece around each timeline's broad-strokes `narrative` (using the Sacred Timeline's `narrative` as the overarching through-line and each branch's `narrative` as its subplot arc), follow `timelines` sorted by `timelineT`, weave Loki-style branches at their `forkT` and `mergeT` points, place timeline-anchored `clusters` (`cluster.timelineId` / `cluster.timelineT`) at their exact spine positions, and honor directed (`A -> B`), bidirectional (`A <-> B`), and dashed narrative callback `arc` (`style: "arc"`) edges between nodes and/or clusters (explicitly recalling and weaving the source card or cluster into the target card or cluster when an `arc` edge connects them).
   - Process any batched `pendingTasks[]` listed in `materialise.json`: apply their structural or editorial instructions (updating the canvas and marking them `tags: ["task-done"]` when they request graph changes, or honoring them directly in the generated narrative).
   - Treat canvas notes and research cards as **raw source material**, not copy-paste prose — **except** when a note card sets editorial flags:
     - `citation: true`: preserve the full quote verbatim without paraphrasing, trimming, or rewriting.
     - `copyeditOnly: true`: take the card at face value, allowing only light grammar, spelling, and punctuation fixes without changing the author's tone, voice, or phrasing.
     - For unflagged notes and research cards, translate raw internal symbols, method names, config keys, and inline code into clear, reader-facing language unless the user explicitly asked for an API reference or code tutorial.
4. **Mandatory pre-save skill compliance audit**:
   - Before saving the final file and presenting it to the user, audit your draft line by line against **every** active skill you loaded in Step 2:
     - When `plain-english` is active: inspect every inline-code span (backticks) and remove implementation leaks (raw method names, internal config keys, MIME strings, or code identifiers) unless the reader must literally type or edit that symbol. Check verdict-first framing and zero assumed context.
     - When `readability` is active: purge status jargon, AI tropes, and em dashes, and verify with `fog`/`slop`/`vale` if Speedgrapher is available.
     - When a voice skill (such as `my-voice`) is active: apply its full final filter (spelling, punctuation, banned words, and cadence).
   - Fix every violation before writing the final output to disk (using `outputPath` if provided, or `<storyDir>/<slug>-<format>.md` by default) and linking to it cleanly in chat.
