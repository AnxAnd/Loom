import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const DATA_DIR = path.join(os.homedir(), '.local', 'share', 'loom');
export const CHATS_DIR = path.join(DATA_DIR, 'chats');
export const SKILLS_DIR = path.join(DATA_DIR, 'skills');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const MCP_FILE = path.join(DATA_DIR, 'mcp-servers.json');
export const FOLDERS_FILE = path.join(DATA_DIR, 'folders.json');
const OTERM_CONFIG = path.join(os.homedir(), '.local', 'share', 'oterm', 'config.json');

export const DEFAULT_SETTINGS = {
  llamaServerUrl: process.env.LOOM_LLAMA_URL || 'http://127.0.0.1:8083',
  workspaceRoot: process.env.LOOM_WORKSPACE || path.join(os.homedir(), 'Work'),
  defaultModel: 'swift-1.5-qwen3.8-27b-48k',
  systemPrompt:
    'You are Loom, a capable local coding, research, and creative assistant running on Swift 1.5 Qwen3.8 27B. Be direct, accurate, and practical.',
  temperature: 1.0,
  topP: 0.95,
  topK: 20,
  minP: 0.0,
  maxTokens: -1,
  enableWorkspaceTools: true,
  enableShellTool: true,
  enableArtifacts: true,
  enableThinking: true,
  reasoningEffort: 'medium',
  canvasLayoutMode: 'tidy_tree',
  autoOrganiseOnChange: false,
  stackSidecarOutputs: false,
  stackInactiveBranches: false,
  stackOldTurns: false,
  autoCollapseInactive: false,
  layoutDensity: 'balanced',
  showMutedWires: true,
  activeThemeId: 'loom-monochrome',
  customThemes: [],
  windowColors: {
    prompt: '',
    reasoning: '',
    workspace_tree: '',
    artifact: '',
    chrome: '',
  },
  windowTextColors: {
    prompt: '',
    reasoning: '',
    workspace_tree: '',
    artifact: '',
    chrome: '',
  },
  windowColorStyle: 'solid',
};

const STARTER_SKILLS = {
  'artifact-builder': `---
name: artifact-builder
description: Build rich interactive HTML, SVG, CSS, JS, or Markdown artifacts rendered live in the side panel.
---

When the user asks for a web page, interactive tool, visualiser, dashboard, game, diagram, or standalone document:
- Output a clean, self-contained artifact wrapped in:
  <artifact title="Short Title" type="html">
  ...complete code...
  </artifact>
- Supported artifact types: \`html\` (full interactive HTML/CSS/JS), \`svg\`, \`markdown\`, \`mermaid\`, or \`code\`.
- Keep HTML artifacts self-contained (inline CSS and JS, no external network dependencies unless requested).
- If the user also wants it saved locally, write it into the workspace using \`write_file\`.
`,
  'local-coder': `---
name: local-coder
description: Inspect, plan, edit, and verify projects directly in your local workspace like Claude Code.
---

When working on a coding or project task in the local workspace:
1. Inspect existing files first with \`list_files\` and \`read_file\` before making assumptions.
2. Prefer targeted \`edit_file\` changes for existing files and \`write_file\` for new files.
3. Run tests, linters, or scripts with \`run_command\` after editing to verify everything actually works.
4. Summarise the exact files changed and observed command output concisely.
`,
  'godot-helper': `---
name: godot-helper
description: Expert Godot 4 GDScript, scenes (.tscn), shaders, and pixel-art/3D workflow guide.
---

When building Godot 4 projects in the workspace:
- Target Godot 4.x syntax (\`@export\`, \`@onready\`, typed GDScript \`var speed: float = 200.0\`, \`CharacterBody2D\` / \`CharacterBody3D\`).
- Keep \`project.godot\`, scenes (\`.tscn\`), and scripts (\`.gd\`) cleanly organised under \`scenes/\`, \`scripts/\`, and \`assets/\`.
- If the \`godot\` or \`fs\` MCP server is enabled, prefer using its dedicated tools alongside workspace file checks.
`,
};

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureInitialised() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(CHATS_DIR, { recursive: true });
  await fs.mkdir(SKILLS_DIR, { recursive: true });

  if (!(await fileExists(SETTINGS_FILE))) {
    await fs.writeFile(SETTINGS_FILE, JSON.stringify(DEFAULT_SETTINGS, null, 2));
  }

  if (!(await fileExists(MCP_FILE))) {
    const seeded = { mcpServers: {} };
    if (await fileExists(OTERM_CONFIG)) {
      try {
        const raw = JSON.parse(await fs.readFile(OTERM_CONFIG, 'utf8'));
        if (raw && typeof raw.mcpServers === 'object') {
          for (const [name, cfg] of Object.entries(raw.mcpServers)) {
            seeded.mcpServers[name] = {
              ...cfg,
              enabled: false,
            };
          }
        }
      } catch {
        // Ignore malformed external config
      }
    }
    await fs.writeFile(MCP_FILE, JSON.stringify(seeded, null, 2));
  }

  // Seed starter skills if skills directory is empty
  const existingSkills = await fs.readdir(SKILLS_DIR);
  if (existingSkills.length === 0) {
    for (const [slug, content] of Object.entries(STARTER_SKILLS)) {
      const dir = path.join(SKILLS_DIR, slug);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'SKILL.md'), content, 'utf8');
    }
  }
}

export async function readSettings() {
  try {
    const raw = JSON.parse(await fs.readFile(SETTINGS_FILE, 'utf8'));
    return { ...DEFAULT_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function writeSettings(patch) {
  const current = await readSettings();
  const next = { ...current, ...patch };
  await fs.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

export async function readMcpConfig() {
  try {
    const raw = JSON.parse(await fs.readFile(MCP_FILE, 'utf8'));
    if (!raw || typeof raw.mcpServers !== 'object' || Array.isArray(raw.mcpServers)) {
      return { mcpServers: {} };
    }
    return raw;
  } catch {
    return { mcpServers: {} };
  }
}

export async function writeMcpConfig(config) {
  const normalised = {
    mcpServers: config && typeof config.mcpServers === 'object' ? config.mcpServers : {},
  };
  await fs.writeFile(MCP_FILE, JSON.stringify(normalised, null, 2));
  return normalised;
}

export async function readFolders() {
  try {
    const raw = JSON.parse(await fs.readFile(FOLDERS_FILE, 'utf8'));
    return Array.isArray(raw?.folders) ? raw.folders : [];
  } catch {
    return [];
  }
}

export async function writeFolders(folders) {
  const normalised = Array.isArray(folders) ? folders : [];
  await fs.writeFile(FOLDERS_FILE, JSON.stringify({ folders: normalised }, null, 2), 'utf8');
  return normalised;
}
