# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.x` | Yes |

---

## Security Model Overview

Loom is designed for single-user local execution with no cloud accounts or telemetry:

- **Localhost Binding**: `server.mjs` binds to `127.0.0.1` on port `8084` by default (`LOOM_HOST` / `LOOM_PORT`). Loom does not include built-in user authentication; **do not expose Loom on `0.0.0.0` or untrusted networks without placing it behind proper authentication and TLS.**
- **Workspace Containment**: `lib/workspace.mjs` guards file tools (`list_files`, `read_file`, `write_file`, `append_file`, `edit_file`) with `fs.realpath` containment checks — including walking up to the nearest existing parent for dangling symlinks — to block `..` traversal and symlink escapes outside `workspaceRoot`.
- **Shell Execution Scope**: When Workspace Tools and the shell tool are enabled, `run_command` executes local shell commands inside `workspaceRoot`. Disable Workspace/Shell tools in Settings when running untrusted prompts or models.
- **Sandboxed Artifacts & Markdown Escaping**: `public/js/artifacts.js` escapes raw HTML in Markdown chat messages and isolates `html`, `svg`, and `mermaid` (`securityLevel: 'strict'`) artifact previews inside sandboxed frames using locally served `/vendor/*` scripts.
- **Static & API Hardening**: `server.mjs` enforces a 2 MiB JSON request body limit, sanitises chat IDs, and restricts static file serving strictly within `public/`.

---

## Reporting a Vulnerability

If you discover a security issue in Loom (such as workspace path-traversal bypasses, XSS in chat/artifact rendering, unsafe static file access, or command-injection flaws):

1. **Do not open a public GitHub issue** with exploit details before a fix is available.
2. Report privately via [GitHub Security Advisories](https://github.com/Sisstem88/Loom/security/advisories/new) on `Sisstem88/Loom`.
3. Include the affected file or endpoint, reproduction steps or proof of concept, and potential impact.

We aim to acknowledge reports promptly and coordinate a fix and advisory before public disclosure.
