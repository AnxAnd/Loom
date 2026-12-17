import fs from 'node:fs/promises';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

function isWithinRoot(candidate, base) {
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return candidate === base || candidate.startsWith(prefix);
}

async function resolveSafePath(workspaceRoot, targetPath = '.') {
  const root = path.resolve(workspaceRoot);
  const realRoot = await fs.realpath(root);
  const cleaned = typeof targetPath === 'string' && targetPath.trim() ? targetPath.trim() : '.';
  const resolved = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(root, cleaned);
  if (!isWithinRoot(resolved, root)) {
    throw new Error(`Path "${targetPath}" is outside the workspace (${root}).`);
  }

  // Walk up to the nearest existing entry using lstat so dangling symlinks are inspected rather than skipped.
  let probe = resolved;
  while (true) {
    try {
      await fs.lstat(probe);
      break;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      const parent = path.dirname(probe);
      if (parent === probe) {
        throw new Error(`Path "${targetPath}" is outside the workspace (${root}).`);
      }
      probe = parent;
    }
  }

  let realTarget;
  try {
    realTarget = await fs.realpath(probe);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(`Path "${targetPath}" contains an unresolvable symlink outside the workspace (${root}).`);
    }
    throw err;
  }

  if (!isWithinRoot(realTarget, realRoot)) {
    throw new Error(`Path "${targetPath}" resolves outside the workspace (${root}).`);
  }

  return { root, resolved, relative: path.relative(root, resolved) || '.' };
}

async function collectTree(dir, root, depth, maxDepth, out) {
  if (depth > maxDepth || out.length >= 250) return;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const entry of entries) {
    if (out.length >= 250) break;
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full);
    if (entry.isDirectory()) {
      out.push({ path: rel, type: 'dir' });
      await collectTree(full, root, depth + 1, maxDepth, out);
    } else {
      const stat = await fs.stat(full).catch(() => null);
      out.push({ path: rel, type: 'file', size: stat ? stat.size : 0 });
    }
  }
}

export async function listWorkspaceTree(workspaceRoot, subPath = '.', maxDepth = 3) {
  const { root, resolved } = await resolveSafePath(workspaceRoot, subPath);
  const out = [];
  await collectTree(resolved, root, 0, Math.min(Number(maxDepth) || 3, 6), out);
  return out;
}

export async function readWorkspaceFile(workspaceRoot, filePath, startLine = 1, endLine = 400) {
  const { resolved, relative } = await resolveSafePath(workspaceRoot, filePath);
  const content = await fs.readFile(resolved, 'utf8');
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, Number(startLine) || 1);
  const end = Math.min(lines.length, Number(endLine) || start + 399);
  const numbered = lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx}: ${line}`)
    .join('\n');
  return {
    path: relative,
    totalLines: lines.length,
    shownRange: `${start}-${end}`,
    content: numbered,
    rawContent: content,
  };
}

export async function writeWorkspaceFile(workspaceRoot, filePath, content) {
  const { resolved, relative } = await resolveSafePath(workspaceRoot, filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, 'utf8');
  return { path: relative, bytes: Buffer.byteLength(content, 'utf8') };
}

export async function appendWorkspaceFile(workspaceRoot, filePath, content) {
  const { resolved, relative } = await resolveSafePath(workspaceRoot, filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.appendFile(resolved, content, 'utf8');
  const stat = await fs.stat(resolved);
  return { path: relative, appendedBytes: Buffer.byteLength(content, 'utf8'), totalBytes: stat.size };
}

export async function editWorkspaceFile(workspaceRoot, filePath, target, replacement) {
  const { resolved, relative } = await resolveSafePath(workspaceRoot, filePath);
  const original = await fs.readFile(resolved, 'utf8');
  if (!target) {
    throw new Error('Target string cannot be empty.');
  }
  const occurrences = original.split(target).length - 1;
  if (occurrences === 0) {
    throw new Error(`Target text not found in ${relative}.`);
  }
  if (occurrences > 1) {
    throw new Error(`Target text matched ${occurrences} times in ${relative}; provide more surrounding context.`);
  }
  const updated = original.replace(target, replacement);
  await fs.writeFile(resolved, updated, 'utf8');
  return { path: relative, replaced: true };
}

export async function runWorkspaceCommand(workspaceRoot, command) {
  const { resolved } = await resolveSafePath(workspaceRoot, '.');
  const envPath = `${process.env.HOME}/.local/share/mise/shims:${process.env.HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`;
  const { stdout, stderr } = await execAsync(command, {
    cwd: resolved,
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, PATH: envPath },
  }).catch((err) => ({
    stdout: err.stdout || '',
    stderr: `${err.stderr || ''}\n[exit ${err.code ?? 1}] ${err.message || ''}`.trim(),
  }));
  return {
    stdout: (stdout || '').slice(0, 12000),
    stderr: (stderr || '').slice(0, 6000),
  };
}

export function getWorkspaceToolSchemas(includeShell = true) {
  const tools = [
    {
      type: 'function',
      function: {
        name: 'list_files',
        description: 'List files and directories inside the local workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative directory path (default ".")' },
            max_depth: { type: 'integer', description: 'Max recursion depth (default 3)' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_file',
        description: 'Read a text file from the local workspace with line numbers.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to workspace' },
            start_line: { type: 'integer', description: '1-based start line (default 1)' },
            end_line: { type: 'integer', description: '1-based end line (default 400)' },
          },
          required: ['path'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'write_file',
        description: 'Create or overwrite a file in the local workspace. Keep each call concise (under ~10 KB) by splitting large apps into modular files or using append_file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to workspace' },
            content: { type: 'string', description: 'File content to write' },
          },
          required: ['path', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'append_file',
        description: 'Append content to the end of an existing workspace file (ideal for writing large files in clean chunks).',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to workspace' },
            content: { type: 'string', description: 'Content to append' },
          },
          required: ['path', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'edit_file',
        description: 'Replace an exact unique text block in an existing workspace file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to workspace' },
            target: { type: 'string', description: 'Exact existing text to replace (must occur once)' },
            replacement: { type: 'string', description: 'New replacement text' },
          },
          required: ['path', 'target', 'replacement'],
        },
      },
    },
  ];

  if (includeShell) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_command',
        description: 'Execute a shell command inside the local workspace directory (30s timeout).',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Shell command to execute' },
          },
          required: ['command'],
        },
      },
    });
  }

  return tools;
}

export async function executeWorkspaceTool(workspaceRoot, name, args, includeShell = true) {
  switch (name) {
    case 'list_files':
      return await listWorkspaceTree(workspaceRoot, args?.path || '.', args?.max_depth || 3);
    case 'read_file':
      return await readWorkspaceFile(workspaceRoot, args?.path, args?.start_line, args?.end_line);
    case 'write_file':
      return await writeWorkspaceFile(workspaceRoot, args?.path, args?.content ?? '');
    case 'append_file':
      return await appendWorkspaceFile(workspaceRoot, args?.path, args?.content ?? '');
    case 'edit_file':
      return await editWorkspaceFile(workspaceRoot, args?.path, args?.target ?? '', args?.replacement ?? '');
    case 'run_command':
      if (!includeShell) throw new Error('Shell command execution is disabled in settings.');
      return await runWorkspaceCommand(workspaceRoot, args?.command || '');
    default:
      throw new Error(`Unknown workspace tool: ${name}`);
  }
}
