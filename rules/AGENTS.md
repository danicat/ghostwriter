# Ghostwriter Agent Rules

This session has the **Ghostwriter** MCP App plugin installed (`open_ghostwriter`). Ghostwriter is a **Host AI** storytelling canvas for unrestricted multimodal capture, Sacred Timelines/branches/arcs, and phased Materialise.

1. **Pass the active workspace path**:
   - Whenever opening Ghostwriter for an active project, call `open_ghostwriter` with this conversation's exact active workspace or linked Git worktree directory as `workspace` (`workspace: "<active workspace path>"`). Never guess another repository path.
   - Calling `open_ghostwriter({})` with no workspace opens directly into an interactive scratch canvas (`ghostwriter://scratch/<session>/story.json`) where the user can switch to any folder under `$HOME` via the Zone 1 Folder Switcher and Host AI handoffs still work.
2. **Load `skills/ghostwriter/SKILL.md` for all Host AI handoffs**: Whenever you receive `[Ghostwriter · Research]`, `[Ghostwriter · Illustrate]`, `[Ghostwriter · Task]`, or `[Ghostwriter · Materialise]`, or when the user asks you to manipulate a Ghostwriter story graph, read and follow the bundled `ghostwriter` skill (`skills/ghostwriter/SKILL.md`) before taking action.
3. **Never collapse Materialise into one flat pass**: Materialise uses a 3-phase isolated pipeline (Phase 1 Distill -> Story IR, Phase 2 Blind Voice Draft, Phase 3 Optional Cold-Reader Marginalia) defined in `skills/ghostwriter/SKILL.md` so raw canvas dumps never share the prose writer's context window. Ghostwriter does not run `fog`/`slop`/`vale` prose linting (that belongs to Speedgrapher if installed).
4. **Live canvas refresh**: After any batch of canvas mutations (`add_story_node`, `update_story_node`, `connect_story_nodes`, etc.), call `open_ghostwriter(story_dir=...)` so the side pane focuses and refreshes.
