# Changelog

All notable changes to **Loom** are documented in this file.

The format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.0.0] — 2026-12-17

### Added
- **Infinite Spatial DAG Canvas**: Hardware-accelerated pan/zoom canvas with branchable Prompt, Reasoning, Workspace File Tree sidecar, and Artifact cards, stepped orthogonal SVG wires, active ancestor-path highlighting, live minimap, and subtree pruning.
- **Auto-Organise & Card Stacking**: Four canvas layout modes (`Tidy Tree`, `Vertical Thread`, `Outputs Gallery`, `Freeform`), configurable density, manual and automatic card decks (sidecars, inactive branches, old turns), and one-click layout undo.
- **Live Sandboxed Artifacts**: Inline extraction and sandboxed rendering for `html`, `svg`, offline `mermaid` diagrams (with CDN-to-local `/vendor/mermaid.min.js` rewrite), `markdown`, and syntax-highlighted `code` with `Preview | Code` toggles and fullscreen pop-out.
- **Theme Studio**: Curated monochrome, cosmic, and Omarchy-inspired presets, per-window colour and text-colour customisation, plus Omarchy `colors.toml` and Apogee/Parallax JSON import/export.
- **Workspace Tools, Attachments, Skills & MCP**: Scoped workspace file CRUD and shell commands, PDF/DOCX/document/image attachments, project folder memory, `SKILL.md` slash-command workflows, and stdio/HTTP/SSE MCP server management.
- **Local GGUF & Hardware Manager**: AMD/Intel DRM, NVIDIA (`nvidia-smi`), and Apple Silicon memory telemetry, Hugging Face GGUF search, split-shard model inspection and downloads, and `model-configs.ini` preset optimisation.
- **Release Readiness & Test Suite**: Automated Node test suites covering DAG resolution and layouts, workspace path-traversal containment, artifact sanitisation and Theme Studio, neutral defaults, and isolated blank-slate server startup (`npm test`).

### Fixed
- Hardened static file serving, chat ID sanitisation, request body size limits, and symlink-aware `realpath` workspace containment.
- Deduplicated shared DAG normalisation and ancestor resolution between backend and frontend via `lib/dag.mjs` (`/shared/dag.mjs`).
- Added neutral blank-slate defaults and non-systemd fallback handling for `llama-server` controls.
