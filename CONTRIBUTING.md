# Contributing to Loom

Thank you for contributing to Loom! This guide covers local setup, project layout, coding conventions, and running the test suite.

---

## Prerequisites

1. **Node.js**: v20 or newer (`node -v`) and `npm`
2. **`llama-server`** from [`llama.cpp`](https://github.com/ggml-org/llama.cpp) (required for live model inference; unit tests run without a live server)
3. **Optional tools**: `pdftotext` (Poppler utils) and `python3` for `.pdf` / `.docx` attachment extraction tests or workflows

---

## Getting Started

```bash
git clone https://github.com/Sisstem88/Loom.git
cd Loom
npm install
```

### Running Locally

```bash
# Start llama-server on port 8083 (or configure LOOM_LLAMA_URL)
llama-server --models-preset ~/llama.cpp/model-configs.ini --port 8083

# Start Loom (serves http://127.0.0.1:8084 with zero frontend build step)
npm start
```

---

## Verification & Testing

Always run the test suite before opening a pull request:

```bash
npm test
```

Individual test files can also be run directly with Node's built-in test runner:

```bash
node --test test/dag-layout.test.mjs
node --test test/artifacts-themes.test.mjs
node --test test/workspace-security.test.mjs
node --test test/release-readiness.test.mjs
```

---

## Repository Structure

See [Architecture Overview](docs/ARCHITECTURE.md) for the full module tree and runtime topology across `server.mjs`, `lib/`, `public/`, and `test/`.

---

## Coding Conventions

- **Zero Frontend Build Step**: Keep `public/js/*.js` as clean native ES modules loaded directly by the browser, and keep `lib/dag.mjs` dependency-free so both Node and the browser share one source of truth.
- **Local-First & Neutral Defaults**: Never commit personal paths, local model names, API tokens, or background telemetry. Read overrides from environment variables (`LOOM_*`, `HF_TOKEN`) and `~/.local/share/loom/`.
- **Security Boundaries**: Maintain `resolveSafePath` symlink/traversal containment in `lib/workspace.mjs`, escape user/model HTML in `marked` rendering, and keep artifact previews sandboxed.
- **UK English Spelling**: Use UK English spelling in documentation, UI copy, and comments (while preserving existing code identifiers and third-party API names).
