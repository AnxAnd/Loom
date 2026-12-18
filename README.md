<div align="center">

<img src="assets/loom_logo.png" alt="Loom Logo" width="100" height="100" />

# Loom

**A fast, private spatial AI studio that runs locally on your machine — offline and zero build.**

[Changelog](CHANGELOG.md) &middot; [Architecture](docs/ARCHITECTURE.md) &middot; [Contributing](CONTRIBUTING.md) &middot; [Security](SECURITY.md)

</div>

---

## Why Loom?

Linear chat threads bury reasoning, force endless scrolling when exploring alternatives, and lock everyday workflows behind cloud accounts or heavy desktop wrappers. **Loom** models every conversation as an interactive spatial DAG on top of [`llama.cpp`](https://github.com/ggml-org/llama.cpp), stored as plain JSON files on your machine with zero frontend build tools.

* **Private by default**: Prompts, workspace files, and local models stay on your hardware. No accounts, no telemetry, no cloud lock-in.
* **Branch without context bleed**: Fork any Prompt or Reasoning node into parallel paths — context resolves strictly along the active ancestor chain (`activeNodeId` → root), while **Prune** removes dead ends cleanly.
* **Live sandboxed outputs**: Render interactive HTML apps, SVGs, offline Mermaid diagrams, Markdown, and syntax-highlighted code directly as resizable canvas cards.
* **Full workspace & model control**: Grant models scoped file and shell tools, attach PDFs/DOCX/images, connect MCP servers, and manage local GGUF models from one HUD.

---

## What's Inside

* **Canvas** — Hardware-accelerated pan/zoom DAG with orthogonal SVG wires, active-path highlighting, live minimap, four auto-organise layout modes (`Tidy Tree`, `Vertical Thread`, `Outputs Gallery`, `Freeform`), card stacking, and one-click layout undo.
* **Artifacts** — Self-contained `html`, `svg`, offline `mermaid`, `markdown`, and `code` cards rendered in sandboxed views with `Preview | Code` toggles, drag-to-resize, reload, and fullscreen pop-out.
* **Workspace & Skills** — Scoped file CRUD and shell execution inside your workspace with **`[ WORKSPACE FILE TREE ]`** sidecar nodes, document/image attachments, project folder memory, MCP servers, and reusable `/` `SKILL.md` workflows.
* **Models & Studio** — Hardware VRAM/RAM telemetry, Hugging Face GGUF search and multi-shard downloads, `model-configs.ini` preset tuning, and Theme Studio with Omarchy TOML (`colors.toml`) and Apogee/Parallax JSON import/export.

---

## Formats & Integrations

| Format / Component | Use Case |
| :--- | :--- |
| **Canvas Graphs (`.json`)** | Branchable DAG nodes, edges, coordinates, and stacks persisted in `~/.local/share/loom/chats/`. |
| **Live Artifacts** | Sandboxed `html`, `svg`, offline `mermaid`, `markdown`, and `code` outputs extracted inline from turns. |
| **Skills (`SKILL.md`)** | Reusable `/` slash-command workflows stored in `~/.local/share/loom/skills/`. |
| **Theme Studio (`colors.toml` / `.json`)** | Curated presets, per-window colour overrides, and Omarchy TOML or Apogee/Parallax JSON themes. |
| **MCP Servers (`mcp-servers.json`)** | Stdio and HTTP/SSE Model Context Protocol tool servers configured via UI or JSON. |

---

## Quick Start

### Requirements
* **Node.js** 20+ (native `fetch`, `node:test`, and ES modules)
* **`llama-server`** from [`llama.cpp`](https://github.com/ggml-org/llama.cpp) serving an OpenAI-compatible API (defaults to `http://127.0.0.1:8083`)
* **Optional**: `pdftotext` (Poppler utils) for `.pdf` attachments, `python3` for `.docx` extraction

### Setup & Run

```bash
git clone https://github.com/AnxAnd/Loom.git
cd Loom
npm install

# Start llama-server (if not managed by systemd --user llama-server.service)
llama-server --models-preset ~/llama.cpp/model-configs.ini --port 8083

# Start Loom and open http://127.0.0.1:8084 in a Chromium-based browser
npm start

# Run the unit and release-readiness test suite
npm test
```

### Configuration

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `LOOM_PORT` | `8084` | HTTP port Loom listens on |
| `LOOM_HOST` | `127.0.0.1` | Bind address for the Loom server |
| `LOOM_LLAMA_URL` | `http://127.0.0.1:8083` | Base URL for `llama-server` |
| `LOOM_WORKSPACE` | `~/Work` | Default workspace directory exposed to file/shell tools |
| `LOOM_LLAMA_DIR` | `~/llama.cpp` | Directory containing `models/` and `model-configs.ini` |
| `LOOM_DEFAULT_MODEL` | _(unset)_ | Optional default model preset ID when `llama-server` is offline |
| `HF_TOKEN` | _(unset)_ | Optional Hugging Face token for private/gated GGUF downloads |

---

## Localhost Security

Loom binds to `127.0.0.1` by default for single-user local use. When Workspace Tools are enabled, `run_command` executes shell commands inside `workspaceRoot`. **Do not expose Loom publicly on `0.0.0.0` or untrusted networks without placing it behind proper authentication.** See [SECURITY.md](SECURITY.md) for details.

---

## More Documentation

* [Changelog](CHANGELOG.md)
* [Architecture Overview](docs/ARCHITECTURE.md)
* [Contributing Guide](CONTRIBUTING.md)
* [Security Policy](SECURITY.md)

---

## Licence

Released under the [MIT Licence](LICENSE).
