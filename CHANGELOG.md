# Changelog

All notable changes to Ghostwriter are documented in this file.

## [0.1.0] - 2026-12-17

Initial open-source release of **Ghostwriter**, a local-first Antigravity MCP App in the Cat-Verse family.

### Added
- **Sacred Timeline and Loki-style branching**: Drag-to-stretch primary timeline spine, subplot branches with configurable fork and merge points, broad-strokes narrative thesis, and cover/key visual support (hero image, book cover, poster, title illustration).
- **Multimodal canvas cards**: `note` (with `citation` and `copyeditOnly` flags), `voice`, `image`, `video`, `file`, `url`, `research`, `illustration`, and `task` cards, plus double-click empty canvas to create notes.
- **Clusters and callback arcs**: Named cluster halos anchored to the timeline, plus directed, bidirectional, and dashed narrative callback edges between any combination of nodes and clusters.
- **Local microphone recording**: Place-first Voice Note cards with explicit on-card and inspector Record/Stop controls, selectable local microphone devices, and server-side capture via native macOS AVFoundation (`ghostwriter-rec`) or `ffmpeg`/`sox`.
- **High-resolution PNG export**: One-click 2x Retina PNG export of the full Sacred Timeline canvas saved directly into the story folder.
- **Version history and replay**: Automatic and manual checkpoints with live preview, rewind, and step-by-step replay.
- **Workspace and worktree isolation**: Stateless MCP server with workspace-scoped `*.ghostwriter/` bundles, Git-safe relative paths on disk, linked-worktree badge and envelope reporting, and single-use `bind_token` Connect Workspace handoff.
- **Host-agent delegated AI**: `Research`, `Illustrate`, `Task`, and `Materialise` handoffs routed through the active Antigravity conversation with fresh-loaded Agent Skill enforcement.
- **Security hardening**: `requireUIClient` capability gating across all `app_*` tools and canonical symlink/traversal path validation (`pathguard`).
