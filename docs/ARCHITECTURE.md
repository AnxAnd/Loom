# Loom Architecture Overview

Loom combines a zero-build native ES-module spatial DAG canvas with a local Node.js HTTP/SSE server that coordinates `llama-server` completions, scoped workspace file/shell tools, MCP servers, and local GGUF model management.

---

## Runtime Topology

```mermaid
flowchart LR
    UI["Frontend (public/js/ — Native ESM + HTML5/CSS)"]
    Server["Node.js HTTP/SSE Server (server.mjs)"]
    Agent["Chat & Tool Loop (lib/chat-agent.mjs)"]
    Store["JSON Persistence (~/.local/share/loom/)"]
    Llama["llama.cpp (llama-server /v1/*)"]
    MCP["MCP Servers (stdio / HTTP / SSE)"]
    Workspace["Scoped Workspace (workspaceRoot)"]

    UI <-->|"REST + SSE + /shared/dag.mjs"| Server
    Server --> Store
    Server --> Agent
    Agent <-->|"OpenAI-compatible SSE"| Llama
    Agent <-->|"MCP SDK"| MCP
    Agent <-->|"Path-guarded CRUD & shell"| Workspace
```

---

## Core Subsystems

### 1. Spatial DAG Engine & Canvas (`lib/dag.mjs`, `public/js/`)
- **Shared DAG Core (`lib/dag.mjs`, served at `/shared/dag.mjs`)**: Keeps graph normalisation, legacy linear-chat migration (`convertLegacyChatToDag`), and ancestor-chain resolution (`resolveAncestorMessages`) identical between Node and browser modules with zero third-party dependencies.
- **Branch Isolation**: Prompts resolve conversation context strictly along `activeNodeId` → root so sibling branches never leak into one another; pruning permanently removes dead-end subtrees.
- **Pan/Zoom Canvas & Wires (`canvas.js`, `nodes.js`, `wires.js`, `graph.js`)**: Renders Prompt, Reasoning, Workspace File Tree sidecar, and Artifact cards with stepped orthogonal SVG wires, active-path highlighting, and a live minimap.
- **Auto-Organise & Stacking (`layout.js`)**: Provides `Tidy Tree`, `Vertical Thread`, `Outputs Gallery`, and `Freeform` modes, configurable spacing density, manual/automatic card decks, and layout undo.

### 2. Sandboxed Artifacts & Theme Studio (`public/js/artifacts.js`, `public/js/theme-studio.js`)
- **Inline Extraction & Rendering**: Extracts `<artifact title="..." type="...">` blocks (`html`, `svg`, `mermaid`, `markdown`, `code`) during streaming and renders them inside sandboxed views with `Preview | Code` toggles and fullscreen pop-out.
- **Offline Bundled Libraries**: `server.mjs` serves `marked`, `highlight.js`, and `mermaid` from local `node_modules` under `/vendor/*`; `artifacts.js` rewrites external Mermaid CDN `<script>` tags in generated HTML artifacts to `/vendor/mermaid.min.js` and runs Mermaid with `securityLevel: 'strict'`.
- **Markdown Sanitisation**: `marked` escapes raw HTML tokens in chat messages so model output cannot inject styles or markup into Loom's own UI.
- **Theme Studio (`theme-studio.js`)**: Applies curated presets and per-window colour overrides via CSS variables, and supports importing/exporting Omarchy TOML (`colors.toml`) and Apogee/Parallax JSON theme definitions.

### 3. Backend Agent Loop, Tools & Memory (`server.mjs`, `lib/`)
- **Streaming Tool Loop (`lib/chat-agent.mjs`)**: Streams completions from `llama-server`, dispatches multi-round workspace and MCP tool calls, tracks touched files for `[ WORKSPACE FILE TREE ]` sidecars, and compacts long threads.
- **Scoped Workspace Guardrails (`lib/workspace.mjs`)**: Resolves paths with `fs.realpath` containment checks (including nearest-existing-parent probing for dangling symlinks) so file listing, reading, editing, and writing stay inside `workspaceRoot`.
- **Document & Image Attachments (`lib/attachments.mjs`)**: Extracts text from `.pdf` (`pdftotext`), `.docx` (`python3`), Markdown, CSV, JSON, and source files, or encodes images for multimodal `mmproj` models.
- **MCP, Skills & Folder Memory (`lib/mcp-manager.mjs`, `lib/skills.mjs`, `lib/folder-memory.mjs`)**: Manages stdio/HTTP/SSE MCP servers, `/` slash-command `SKILL.md` workflows, and persistent cross-canvas project folder memory.
- **Local GGUF & Hardware Telemetry (`lib/models.mjs`)**: Inspects AMD/Intel DRM VRAM, `nvidia-smi`, or Apple Silicon unified memory, searches Hugging Face GGUF repositories, downloads multi-shard weights, and generates `model-configs.ini` presets.

---

## Project Structure

```text
Loom/
├── LICENSE                        # MIT Licence
├── README.md                      # Project overview & quick start
├── CHANGELOG.md                   # Release history
├── CONTRIBUTING.md                # Contributor setup & conventions
├── SECURITY.md                    # Security model & vulnerability reporting
├── package.json                   # Dependencies and npm scripts (start, test)
├── server.mjs                     # Node.js HTTP/SSE API and static server (port 8084)
├── assets/
│   └── loom_logo.png              # Project logo
├── docs/
│   └── ARCHITECTURE.md            # This architecture reference
├── lib/
│   ├── attachments.mjs            # PDF, DOCX, and text document extraction
│   ├── chat-agent.mjs             # Streaming completions + multi-round tool loop
│   ├── config.mjs                 # Settings, folders, MCP, and starter skill seeding
│   ├── dag.mjs                    # DAG normalisation & ancestor-chain resolution
│   ├── folder-memory.mjs          # Project folder memory & sibling-canvas search
│   ├── mcp-manager.mjs            # MCP client lifecycle (stdio / HTTP / SSE)
│   ├── models.mjs                 # Hardware telemetry, HF search/download & presets
│   ├── skills.mjs                 # SKILL.md parser & CRUD
│   └── workspace.mjs              # Scoped workspace file & shell tools
├── public/
│   ├── favicon.svg                # Browser favicon
│   ├── index.html                 # Application shell & slide-over drawers
│   ├── style.css                  # Spatial canvas, HUD, node & theme styling
│   └── js/
│       ├── api.js                 # API client & shared state
│       ├── artifacts.js           # Artifact parser, sanitiser & sandboxed srcdoc builder
│       ├── canvas.js              # Pan/zoom canvas engine & minimap
│       ├── drawers.js             # Slide-over drawers (Canvases, Workspace, Models, Settings)
│       ├── graph.js               # Client DAG operations, sidecar upserts & pruning
│       ├── hud.js                 # Telemetry pill, composer dock & SSE client
│       ├── layout.js              # Auto-organise layout modes, card stacking & layout undo
│       ├── main.js                # Application bootstrap
│       ├── nodes.js               # Spatial node renderers & fullscreen artifact modal
│       ├── theme-studio.js        # Theme presets, window colour overrides & TOML/JSON import/export
│       └── wires.js               # Synchronised stepped orthogonal SVG wires
└── test/
    ├── artifacts-themes.test.mjs  # Artifact sanitisation, Mermaid srcdoc, themes & DOM ID checks
    ├── dag-layout.test.mjs        # DAG resolution, layout modes, stacking & undo tests
    ├── release-readiness.test.mjs # Documentation, neutral defaults & blank-slate server checks
    └── workspace-security.test.mjs # Workspace CRUD & path-traversal security tests
```
