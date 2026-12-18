# Ghostwriter

**Ghostwriter** is a local-first Antigravity MCP App in the Cat-Verse family. Drop voice notes, images, videos, PDFs, written notes, workspace files, URLs, research topics, illustration briefs, and agent task cards onto a branching Sacred Timeline and mind-map canvas, connect them into clusters, and click **Materialise** to hand the entire story graph and its multimodal assets to your coding agent.

## What it does

- **Sacred Timeline with branching and narrative spine**: Anchor beats along a draggable, stretchable primary timeline, attach a broad-strokes narrative thesis and cover/key visual (blog hero image, book cover, poster, or title illustration), and fork subplot branches that optionally merge back.
- **Multimodal cards and editorial flags**: Double-click empty canvas to jot a note, attach local files or URLs, place draggable Voice Note cards with explicit Record/Stop controls and selectable local microphone inputs (native macOS AVFoundation or `ffmpeg`/`sox`), or add `research`, `illustration`, and `task` cards. Mark note cards with **Citation** (preserve verbatim) or **Copyedit only** (grammar and typos without changing voice).
- **Clusters, callback arcs, and PNG export**: Group cards under named cluster halos, anchor clusters directly to the timeline, connect any two cards or clusters with directed (`->`), bidirectional (`<->`), or dashed narrative callback arcs, and export the full Sacred Timeline as a high-resolution 2x PNG.
- **Git-safe workspace bundles**: Every story lives as a self-contained `<slug>.ghostwriter/` folder (`story.json`, `assets/`, `history/`, and `materialise.json`) inside your active workspace or linked Git worktree, with zero absolute filesystem paths written to tracked JSON files.
- **Version history and replay**: Browse and restore automatic or manual checkpoints, and replay story evolution step by step.
- **Host-agent delegated AI**: Ghostwriter never asks for separate API keys. Research, Nano Banana 3 illustrations, canvas Task cards, and Materialise handoffs route cleanly through your active Antigravity conversation and enforce every story-selected Agent Skill.

## Install

```bash
agy plugin install https://github.com/danicat/ghostwriter
```

No Go toolchain or manual binary download is required. On first launch, Ghostwriter automatically downloads and SHA-256-verifies the matching release binary (and native macOS microphone helper) into `${PLUGIN_DATA}/bin/`, keeping `${PLUGIN_ROOT}` strictly read-only.

## Build from source (local dev)

```bash
chmod +x scripts/install.sh
./scripts/install.sh
```

This builds the single-file Vite UI, embeds it into the Go MCP server binary, compiles `ghostwriter-rec` on macOS when `swiftc` is available, and installs the local dev build into `~/.gemini/config/plugins/ghostwriter/` (local dev builds always take precedence over downloaded release binaries).

## Fast UI iteration

To reload UI edits without rebuilding the Go binary, set `GHOSTWRITER_APP_HTML` in `mcp_config.json` to `/path/to/ghostwriter/internal/mcpserver/app.html`, run `npm run build` in `ui/`, and reopen the side pane.

## License

Apache-2.0. See [LICENSE](LICENSE).

## Disclaimer

This is not an officially supported Google product.

---

<p align="center">
  <a href="https://github.com/danicat/speedgrapher">← Speedgrapher</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://danicat.dev">=^.^= Cat-Verse Plugins</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://github.com/danicat/chibiten">Chibiten →</a>
</p>
