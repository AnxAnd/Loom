# Loom

**Loom** is a local-first AI studio built as an infinite spatial node canvas on top of [`llama.cpp`](https://github.com/ggml-org/llama.cpp) (`llama-server`). Designed with zero frontend build tools (a pure Node.js HTTP/SSE backend paired with native ES modules, HTML5, and CSS), Loom turns prompts, reasoning traces, tool calls, workspace file trees, and live interactive artifacts into branchable, prunable DAG node graphs.

---

## Key Features

- **Infinite Spatial DAG Canvas:** Hardware-accelerated pan/zoom canvas with orthogonal stepped SVG wires, active ancestor path highlighting, and a live bottom-right minimap with zoom and recentre controls. Click **`+ Branch`** on any Prompt or Reasoning node to explore parallel paths side-by-side—prompts resolve context strictly along the active ancestor chain (`activeNodeId` → root) so sibling branches never bleed into one another, and **`Prune`** removes dead-end subtrees permanently.
- **Auto-Organise Layout Modes & Card Stacking:** Arrange canvases automatically with **`Tidy Tree`**, **`Vertical Thread`**, **`Outputs Gallery`**, or **`Freeform`** placement, configurable spacing density, and card stacking (manual multi-select decks as well as automatic sidecar, inactive-branch, and old-turn stacking) with one-click layout undo.
- **Theme Studio:** Switch between curated presets (monochrome, cosmic, and Omarchy-inspired palettes), customise per-window colours and text colours (Prompt, Reasoning, Workspace Tree, Artifact, and Chrome), build custom themes, or import/export **Omarchy TOML** (`colors.toml`) and **Apogee / Parallax JSON** themes.
- **Live Artifacts:** Render self-contained `html`, `svg`, offline `mermaid` diagrams, `markdown`, and syntax-highlighted `code` directly in sandboxed canvas cards with `Preview | Code` toggles, drag-to-resize, reload, and fullscreen pop-out.
- **Workspace File & Shell Tools:** Inspect, create, edit, and search files or execute shell commands inside the configured `workspaceRoot`, automatically attaching **`[ WORKSPACE FILE TREE ]`** sidecar nodes with click-to-inspect previews.
- **Document & Image Attachments:** Attach images (for vision models with `mmproj`) or extract text from `.pdf` (`pdftotext`), `.docx` (`python3`), Markdown, CSV, JSON, and source code files via `+ Attach` or drag-and-drop.
- **MCP Servers:** Manage stdio and HTTP/SSE Model Context Protocol servers through the drawer UI or raw JSON configuration.
- **Skills (`SKILL.md`):** Create, edit, and invoke reusable `/` slash-command workflows stored as `SKILL.md` files (with built-in starter skills seeded on first run).
- **Project Folder Memory:** Group related canvases into project folders with persistent shared memory and cross-canvas sibling search.
- **Local GGUF & Hugging Face Hub Manager:** Search Hugging Face GGUF repositories, evaluate hardware fit against local GPU VRAM/RAM, download models, and generate optimised `model-configs.ini` presets.

---

## Prerequisites

- **Node.js** (v20+ recommended; uses native `fetch`, `node:test`, and ES modules)
- **`llama-server`** from [`llama.cpp`](https://github.com/ggml-org/llama.cpp) serving an OpenAI-compatible API (defaults to `http://127.0.0.1:8083`)
- **Optional (for document attachments):**
  - `pdftotext` (Poppler utils) for `.pdf` extraction
  - `python3` for `.docx` extraction
- **Hardware Telemetry & GPU Detection:**
  - **Linux (AMD ROCm / Intel):** Reads `/sys/class/drm/card*/device/mem_info_vram_*`.
  - **NVIDIA (Linux & Windows):** Reads `nvidia-smi`.
  - **Apple Silicon (macOS):** Uses unified memory working-set sizing.
  - **Service Controls:** Optional start/stop/restart controls target `systemctl --user llama-server.service` on systemd-enabled Linux hosts; on macOS, Windows, or non-systemd Linux systems, start `llama-server` manually as shown below.

---

## Quick Start

```bash
git clone https://github.com/AnxAnd/Loom.git
cd Loom
npm install
```

Start `llama-server` (for macOS, Windows, or Linux setups without `systemd`):

```bash
llama-server --models-preset ~/llama.cpp/model-configs.ini --port 8083
```

Then start Loom and run tests if desired:

```bash
npm start
```

Open **`http://127.0.0.1:8084`** in a Chromium-based browser.

To run the unit test suite:

```bash
npm test
```

### Environment Variables (Optional)

| Variable | Default | Purpose |
|---|---|---|
| `LOOM_PORT` | `8084` | HTTP port Loom listens on |
| `LOOM_HOST` | `127.0.0.1` | Bind address for the Loom server |
| `LOOM_LLAMA_URL` | `http://127.0.0.1:8083` | Base URL for `llama-server` |
| `LOOM_WORKSPACE` | `~/Work` | Default workspace directory exposed to file/shell tools |
| `LOOM_LLAMA_DIR` | `~/llama.cpp` | Directory containing `models/` and `model-configs.ini` |
| `LOOM_DEFAULT_MODEL` | _(unset)_ | Optional default model preset ID when `llama-server` is offline or unconfigured |
| `HF_TOKEN` | _(unset)_ | Optional Hugging Face token for private/gated model downloads |

Persistent canvases, project folders, settings, MCP configs, and skills are stored in `~/.local/share/loom/`.

---

## Localhost Security Note

Loom is bound to `127.0.0.1` by default for local single-user use. When Workspace Tools are enabled, the `run_command` tool executes local shell commands inside `workspaceRoot`. **Do not expose Loom publicly on `0.0.0.0` or untrusted networks without placing it behind proper authentication.**

---

## Project Structure

```text
Loom/
├── LICENSE                  # MIT Licence
├── package.json             # Dependencies and npm scripts (start, test)
├── README.md
├── server.mjs               # Node.js HTTP/SSE API and static file server (port 8084)
├── lib/
│   ├── attachments.mjs      # PDF, DOCX, and text document extraction
│   ├── chat-agent.mjs       # Streaming completions + multi-round tool loop
│   ├── config.mjs           # Settings, folders, MCP, and starter skill seeding
│   ├── dag.mjs              # DAG normalisation & ancestor-chain resolution
│   ├── folder-memory.mjs    # Project folder memory & sibling-canvas search
│   ├── mcp-manager.mjs      # MCP client lifecycle (stdio / HTTP / SSE)
│   ├── models.mjs           # Hardware telemetry, Hugging Face search/download & presets
│   ├── skills.mjs           # SKILL.md parser & CRUD
│   └── workspace.mjs        # Scoped workspace file & shell tools
├── public/
│   ├── favicon.svg          # Loom vector icon
│   ├── index.html           # Application shell & slide-over drawers
│   ├── style.css            # Spatial canvas, HUD, node & theme styling
│   └── js/
│       ├── api.js           # API client & shared state
│       ├── artifacts.js     # Artifact parser, sanitiser & sandboxed Blob URL builder
│       ├── canvas.js        # Pan/zoom canvas engine & minimap
│       ├── drawers.js       # Slide-over drawers (Canvases, Workspace, Models, Settings)
│       ├── graph.js         # Client DAG operations, sidecar upserts & pruning
│       ├── hud.js           # Telemetry pill, composer dock & SSE client
│       ├── layout.js        # Auto-organise layout modes, card stacking & layout undo
│       ├── main.js          # Application bootstrap
│       ├── nodes.js         # Spatial node renderers & fullscreen artifact modal
│       ├── theme-studio.js  # Theme presets, window colour overrides & TOML/JSON import/export
│       └── wires.js         # Synchronised stepped orthogonal SVG wires
└── test/
    ├── artifacts-themes.test.mjs  # Artifact sanitisation, Mermaid srcdoc, themes & DOM ID checks
    ├── dag-layout.test.mjs        # DAG resolution, layout modes, stacking & undo tests
    └── workspace-security.test.mjs # Workspace CRUD & path-traversal security tests
```

---

## Licence

Released under the [MIT Licence](LICENSE).
