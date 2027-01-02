# Changelog

All notable changes to Ghostwriter are documented in this file.

## [0.5.3] - 2027-01-02

### Fixed
- **Folder Switcher dropdown visibility**: Stopped the top header from clipping the Folder Switcher popover so the full menu (path entry, Browse..., and Recent folders) floats cleanly below the header, stays bounded inside narrow side panes, closes when Browse... is clicked, and keeps the Ghostwriter logo and story title visible.

## [0.5.2] - 2027-01-02

### Added
- **Exact pixel positioning and alignment**: Added `X (px)`, `Y (px)`, and `Timeline %` inputs to the Node Inspector, plus **Align** and **Distribute** controls (with optional pixel gap) for Shift-selected cards and cluster members.
- **1:1 AI layout parity**: Added canonical `canvasGeometry` bounding boxes and pairwise overlap reporting to `get_story_graph`, along with an atomic `position_story_elements` MCP tool for batch coordinate updates, alignment, and spacing distribution.

### Changed
- **Freeform canvas and direct links**: Removed forced auto-layout, obstacle-avoiding edge routing, and hover dimming so cards and clusters stay exactly where you place them, with direct links between elements and uncapped 600 to 6000 px timeline spine scaling.

### Fixed
- **Coordinate and anchor fidelity**: Preserved explicit `(x, y)` coordinates verbatim in `add_story_node` and `update_story_node` without collision nudging, and kept anchored timeline positions synced when translating clusters or rescaling the main spine.

## [0.5.1] - 2026-12-31

### Added
- **Plain-English starter prompts**: Added three plain-English suggested prompts in `plugin.json` for starting a new story timeline, opening the current story canvas, and turning a story board into a draft.
- **In-pane Folder Switcher**: Replaced the Connect Workspace handshake with a Folder Switcher combobox so you can switch directly to any project folder under your home directory from the header.

### Changed
- **Upgraded to `mcp-app-kit` v0.6.0**: Updated the Go and UI kits, aligned the UI and Host AI handoff flow with the latest design standards, and switched `ui` tests to run the Node test suite directly without Playwright.

### Fixed
- **Folder switcher, handoff persistence, and file picker polish**: Fixed combobox interaction edge cases, persisted Host AI handoff state, validated folder-switching targets strictly within your home directory, and reused the shared file picker across modals.

## [0.2.3] - 2026-12-21

### Added
- **Desktop-first unbound scratch canvas**: Opening Ghostwriter with `{}` launches straight into an interactive blank Sacred Timeline (`Untitled Story`) backed by `${PLUGIN_DATA}/scratch/<session>` and exposed via native MCP resources (`ghostwriter://scratch/{session}/{name}`).
- **Unbound `$HOME` Open/Save & top-level header controls**: Added top-level Zone 1 **Open** and **Save** buttons, mode-aware `pathguard.ResolveModeRead/Write` confinement, explicit `$HOME` Save/Export PNG folder pickers, and two-tier Settings (`General` + `This Workspace`) with **Tool bar layout (Scroll | Wrap)**.
- **OS-scoped macOS recorder companion**: Scoped `ghostwriter-rec` strictly to `darwin` in `bin/launch.config.json` and removed the unused Linux/Windows stub binary.

### Fixed
- **Session workspace preservation on close/reopen**: Closing and reopening the side pane within the same live MCP server session now restores the bound workspace and active story via `app_bootstrap`.
- **Live QA Round 1 fixes**: Prevented scratch session IDs from leaking as workspace names, refreshed live node counts in Stories, restored parent drawer on picker Cancel, added `createInlineNoticeBanner` for `bind_error`, deduplicated and auto-loaded microphones in Inspect VOICE/Settings, added collision avoidance on new node placement, normalized bare URL hostnames, omitted `timelineT` on floating nodes, standardized Add/Save/Cancel drawers (`Cluster 1` / `Branch 1`, optional `Run immediately` checkbox), dismissed lingering tooltips, and wrapped paths cleanly at slash boundaries.

## [0.2.2] - 2026-12-20

### Fixed
- **Backwards-compatible MCP App UI metadata & Windows path handling**: Upgraded `github.com/danicat/mcp-app-kit` to `v0.1.3` (emitting both flat `ui/resourceUri` and nested `ui.resourceUri`, plus Windows 8.3 short-path canonicalization) and made `internal/story/pathguard_test.go` OS-aware.

## [0.2.1] - 2026-12-20

### Changed
- **Adopted `mcp-app-kit` `v0.1.1` and `@danicat/mcp-app-kit-ui` `v0.1.1`**: Migrated stdio framing, path containment, Git worktree discovery, workspace bind-token rendezvous, MCP UI helpers, theme/dialog primitives, and canonical `bin/launch.mjs` (`bin/launch.config.json`) onto the shared Cat-Verse kit.
- **Reusable CI & canonical release naming**: Adopted `danicat/mcp-app-kit/.github/workflows/ci-go.yml@v0.1.1` and canonical `ghostwriter-v<version>-<os>-<arch>` / `ghostwriter-rec-v<version>-<os>-<arch>` release assets with a non-macOS `cmd/ghostwriter-rec` stub.

### Fixed
- **Read-only `PLUGIN_ROOT` write protection & atomic writes**: Cached a shared `*pathguard.Guard`, enforced `ResolveWrite` / `AssertNotPluginRoot` across all write paths, and switched base64 asset and materialise manifest writes to `pathguard.WriteFileAtomic`.
- **Fail-fast macOS install**: `scripts/install.sh` now fails fast with a clear Xcode Command Line Tools error when `swiftc` is missing on macOS.

## [0.2.0] - 2026-12-19

### Changed
- **`mcp-app-design` v0.2.3 alignment**: Upgraded `bind_token` Connect Workspace rendezvous to bounded sequential long-poll waits (`wait_ms` up to 15 s) with instant channel wakeup, token format validation, earliest-expiring eviction, visible `Connecting…` state, and actionable timeout/error recovery.
- **Removed custom `history/` checkpoints & replay**: Rely on in-memory Undo/Redo (`⌘Z` / `⇧⌘Z`) and Git for durable story versioning.
- **Backend & cache cleanups**: Removed unbounded `syncCache`, unified path helpers into `pathguard.go` and base64 writes into `story.WriteBase64File`, moved microphone device probing out of `storyMu` during bootstrap (`BasicStatus()`), and capped UI `previewCache` to a 16-entry LRU.
- **UI hygiene & security**: Removed `(Read-only)` meta-commentary from Settings, checked `res?.isError` on `Clear` context, and sanitized untrusted `story.json` hex colors in SVG rendering.

### Fixed
- **Path containment runtime bugs**: Passed `story.DefaultAllowedRoots()` instead of `nil` in `app_sync_story` and `app_export_image`, and added `ValidateLocalPath` guards to `app_record_start`, `SaveStory`, `WriteMaterialiseManifest`, and test coverage for concurrent launcher rename recovery.

## [0.1.3] - 2026-12-18

### Fixed
- **Read-only `${PLUGIN_ROOT}` compliance**: Moved runtime binary and macOS `ghostwriter-rec` caching out of `${PLUGIN_ROOT}/bin/` into `${PLUGIN_DATA}/bin/` (with OS user cache directory fallback when `PLUGIN_DATA` is unset), using unique temp files, race-safe atomic renames, and `ENOENT`/`EBUSY`/`EPERM`-tolerant pruning.
- **Standalone data directory default**: Updated `story.NewStore("")` to default to `$PLUGIN_DATA` or `os.UserConfigDir()/ghostwriter` instead of writing under `~/.gemini/config/plugins/ghostwriter/data`.
- **Versioned macOS helper discovery**: `recorder.Manager` now checks `GHOSTWRITER_REC_PATH` (passed by `bin/launch.mjs`) before sibling `ghostwriter-rec` and `PATH`.

## [0.1.2] - 2026-12-17

### Added
- **One-command clean-machine install (`agy plugin install https://github.com/danicat/ghostwriter`)**: Added zero-dependency Node 18+ launcher trampoline (`bin/launch.mjs` + `bin/launch.test.mjs`) that downloads and SHA-256-verifies the matching release binary (and macOS `ghostwriter-rec` helper) on first run with no Go toolchain required.
- **Windows & cross-platform standalone release binaries**: Updated `.github/workflows/release.yml` to cross-compile `darwin/arm64`, `darwin/amd64`, `linux/amd64`, `linux/arm64`, `windows/amd64`, macOS `ghostwriter-rec` helpers, and `checksums.txt`.

### Changed
- **MCP config & README**: Switched `mcp_config.json` to invoke `node ${PLUGIN_ROOT}/bin/launch.mjs --data_dir ${PLUGIN_DATA}` and simplified `README.md` install instructions.

## [0.1.1] - 2026-12-17

### Changed
- **3-phase isolated Materialise**: Replaced monolithic single-pass Materialise in `skills/ghostwriter/SKILL.md` with three isolated phases (Phase 1 Distill -> Story IR + quarantined evidence ledger, Phase 2 Blind Voice Draft, Phase 3 Optional Cold-Reader Marginalia + optional Speedgrapher handoff) and removed prose linting (`fog`/`slop`/`vale`) from Ghostwriter.
- **Slimmed `rules/AGENTS.md`**: Trimmed from 9.8 KB down to a 1.7 KB trigger router pointing to `skills/ghostwriter/SKILL.md`.
- **UI Materialise handoff**: Deferred skill loading to the 3-phase Materialise workflow and stopped leaking a stray selected node as `Target:` on whole-story Materialise.

### Fixed
- **Symlinked skill & plugin discovery**: `DiscoverSkills` now follows symlinks via `os.Stat` when scanning skill and plugin directories.
- **Timeline-anchored cluster manifest split**: Member nodes of timeline-anchored clusters now inherit `cluster.timelineId` and `cluster.timelineT` in `materialise.json` instead of landing in `floatingNodes[]`.
- **Manifest cleanups**: Added `storySlug` to `materialise.json` and stopped duplicating `task` nodes inside `timelines[].nodes` or `floatingNodes[]`.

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
