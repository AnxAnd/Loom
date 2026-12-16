# Loom

**Loom** is a local-first AI studio built as an infinite spatial node canvas on top of [`llama.cpp`](https://github.com/ggml-org/llama.cpp) (`llama-server`). Designed with zero frontend build tools (pure Node.js HTTP/SSE backend + native ES modules, HTML5, and CSS), Loom turns prompts, reasoning traces, tool calls, workspace file trees, and live interactive artifacts into branchable, prunable node graphs.

---

## Key Features

- **Infinite Spatial Node Canvas:** Hardware-accelerated pan/zoom canvas with orthogonal stepped SVG wires, active ancestor path highlighting, and a live bottom-right minimap with zoom/recentre controls.
- **Tree Branching & Context Pruning:** Click **`+ Branch`** on any Prompt or Reasoning node to explore parallel paths side-by-side. Prompts resolve context strictly along the active ancestor chain (`activeNodeId` → root) so sibling branches never bleed into each other, and **`Prune`** removes dead-end subtrees permanently.
- **Four Spatial Node Types:**
  - **`[ PROMPT · INPUT ]`** — Prompt text, image attachments, document attachments, and invoked `/skills`.
  - **`[ REASONING & TOOLS ]`** — Live SSE streaming thinking trace, expandable workspace/MCP/folder tool calls, and rendered Markdown.
  - **`[ WORKSPACE FILE TREE ]`** — Automatically attaches when workspace files are read, created, or modified, with click-to-inspect file previews.
  - **`[ LIVE ARTIFACT PREVIEW ]`** — Sandboxed live preview (`html`, `svg`, `mermaid`, `markdown`, `code`) directly on the canvas with `Preview | Code`, drag-to-resize, reload, and fullscreen pop-out.
- **Document & Image Attachments:** Attach images (for vision models with `mmproj`) or extract text from `.pdf` (`pdftotext`), `.docx` (`python3`), Markdown, CSV, JSON, and code files via `+ Attach` or drag-and-drop.
- **MCP Servers & `SKILL.md` Workflows:** Manage stdio and HTTP/SSE Model Context Protocol servers (UI or raw JSON), plus `/` slash-command skills and Project Folder Memory.
- **Local GGUF & Hugging Face Hub Manager:** Search Hugging Face GGUF repositories, evaluate hardware fit against local GPU VRAM/RAM, download models, and generate `model-configs.ini` presets.

---

## Prerequisites

- **Node.js** (v20+ recommended; uses native `fetch` and ES modules)
- **`llama-server`** from `llama.cpp` serving an OpenAI-compatible API (defaults to `http://127.0.0.1:8083`)
- **Optional (for document attachments):**
  - `pdftotext` (Poppler utils) for `.pdf` extraction
  - `python3` for `.docx` extraction
- **Hardware Telemetry & GPU Detection:**
  - **Linux (AMD ROCm / Intel):** Reads `/sys/class/drm/card*/device/mem_info_vram_*`.
  - **NVIDIA (Linux & Windows):** Reads `nvidia-smi`.
  - **Apple Silicon (macOS):** Uses unified memory working-set sizing.
  - **Service Controls:** Start/stop/restart controls target `systemctl --user llama-server.service` on Linux.

---

## Quick Start

```bash
git clone https://github.com/AnxAnd/Loom.git
cd Loom
npm install
npm start
```

Then open **`http://127.0.0.1:8084`** in a Chromium-based browser.

### Environment Variables (Optional)

| Variable | Default | Purpose |
|---|---|---|
| `LOOM_LLAMA_URL` | `http://127.0.0.1:8083` | Base URL for `llama-server` |
| `LOOM_WORKSPACE` | `~/Work` | Default workspace directory exposed to file/shell tools |
| `LOOM_LLAMA_DIR` | `~/llama.cpp` | Directory containing `models/` and `model-configs.ini` |
| `HF_TOKEN` | _(unset)_ | Optional Hugging Face token for private/gated model downloads |

Persistent canvases, project folders, settings, MCP configs, and skills are stored in `~/.local/share/loom/`.

---

## Project Structure

```text
Loom/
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
└── public/
    ├── index.html
    ├── style.css
    └── js/
        ├── api.js           # API client & shared state
        ├── artifacts.js     # Artifact parser, sanitiser & sandboxed Blob URL builder
        ├── canvas.js        # Pan/zoom canvas engine & minimap
        ├── drawers.js       # Slide-over drawers (Canvases, Workspace, Models, Settings)
        ├── graph.js         # Client DAG operations, auto-layout & pruning
        ├── hud.js           # Telemetry pill, composer dock & SSE client
        ├── main.js          # Application bootstrap
        ├── nodes.js         # 4 spatial node renderers & fullscreen artifact modal
        └── wires.js         # Synchronised stepped orthogonal SVG wires
```
