import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHATS_DIR,
  ensureInitialised,
  readFolders,
  readSettings,
  writeFolders,
  writeSettings,
} from './lib/config.mjs';
import { mcpManager } from './lib/mcp-manager.mjs';
import { deleteSkill, listSkills, saveSkill } from './lib/skills.mjs';
import { listWorkspaceTree, readWorkspaceFile, writeWorkspaceFile } from './lib/workspace.mjs';
import { compactChatHistory, runChatTurn } from './lib/chat-agent.mjs';
import { summariseFolder } from './lib/folder-memory.mjs';
import {
  applyOptimisedPreset,
  cancelDownload,
  controlLlamaService,
  deleteModelCompletely,
  getHardwareInfo,
  hasLlamaSystemdService,
  inspectHfRepo,
  listDownloads,
  listLocalModels,
  searchHfModels,
  startModelDownload,
} from './lib/models.mjs';
import { ensureDagChat, isDagChat, resolveAncestorMessages } from './lib/dag.mjs';
import { extractDocumentAttachment } from './lib/attachments.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.LOOM_PORT) || 8084;
const HOST = process.env.LOOM_HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      const err = new Error(`Request body exceeds limit of ${maxBytes} bytes.`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function serveFile(res, filePath) {
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

function buildModelCapabilities(model, props) {
  const presetStr = typeof model?.status?.preset === 'string' ? model.status.preset : '';
  const hasMmprojPreset = /^\s*mmproj\s*=/m.test(presetStr);
  const inputMods = Array.isArray(model?.architecture?.input_modalities)
    ? model.architecture.input_modalities
    : null;

  let vision = null;
  if (typeof props?.modalities?.vision === 'boolean') {
    vision = props.modalities.vision;
  } else if (inputMods) {
    vision = inputMods.includes('image');
  } else if (presetStr) {
    vision = hasMmprojPreset;
  }

  const caps = props?.chat_template_caps || null;
  const template = typeof props?.chat_template === 'string' ? props.chat_template : '';
  const tools = typeof caps?.supports_tools === 'boolean' ? caps.supports_tools : null;
  const hasThinkTags = /enable_thinking|<think>|reasoning_content|reasoning_effort/i.test(template);
  const thinking = caps
    ? Boolean(caps.supports_reasoning_effort || caps.supports_preserve_reasoning || hasThinkTags)
    : (template ? hasThinkTags : null);

  return {
    vision,
    tools,
    thinking,
    reasoningEffortLevels: Array.isArray(caps?.reasoning_effort_levels)
      ? caps.reasoning_effort_levels
      : null,
    reasoningEffortRejected: Array.isArray(caps?.reasoning_effort_rejected)
      ? caps.reasoning_effort_rejected
      : null,
  };
}

async function getLlamaProps(llamaUrl, modelId) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const qs = modelId ? `?model=${encodeURIComponent(modelId)}` : '';
    const res = await fetch(`${llamaUrl}/props${qs}`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getLlamaStatus(llamaUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${llamaUrl}/v1/models`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { online: false, models: [] };
    const data = await res.json();
    const rawModels = Array.isArray(data?.data) ? data.data : [];
    const models = await Promise.all(
      rawModels.map(async (m) => {
        const props = m?.status?.value === 'loaded' ? await getLlamaProps(llamaUrl, m.id) : null;
        return {
          ...m,
          capabilities: buildModelCapabilities(m, props),
        };
      })
    );
    return { online: true, models };
  } catch {
    return { online: false, models: [] };
  }
}

async function listChats() {
  const files = await fs.readdir(CHATS_DIR).catch(() => []);
  const chats = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await fs.readFile(path.join(CHATS_DIR, file), 'utf8'));
      if (isDagChat(data)) {
        const nodeValues = Object.values(data.nodes || {});
        const msgs = resolveAncestorMessages(data);
        chats.push({
          id: data.id,
          title: data.title || 'New Canvas',
          updatedAt: data.updatedAt || 0,
          model: data.model || '',
          folderId: data.folderId || null,
          isCompacted: nodeValues.some((n) => Boolean(n?.data?.isCompactionSummary)),
          nodeCount: nodeValues.length,
          messageCount: msgs.length,
          format: 'dag',
        });
      } else {
        const msgs = Array.isArray(data.messages) ? data.messages : [];
        chats.push({
          id: data.id,
          title: data.title || 'New Chat',
          updatedAt: data.updatedAt || 0,
          model: data.model || '',
          folderId: data.folderId || null,
          isCompacted: Boolean(msgs.some((m) => m?.isCompactionSummary)),
          nodeCount: msgs.length,
          messageCount: msgs.length,
          format: 'linear',
        });
      }
    } catch {
      // Skip malformed chat file
    }
  }
  chats.sort((a, b) => b.updatedAt - a.updatedAt);
  return chats;
}

function sanitiseChatId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = reqUrl.pathname;

  try {
    // Shared and vendor assets for offline Markdown, syntax highlighting, and diagrams
    if (pathname === '/shared/dag.mjs') {
      return await serveFile(res, path.join(__dirname, 'lib/dag.mjs'));
    }
    if (pathname === '/vendor/marked.esm.js') {
      return await serveFile(res, path.join(__dirname, 'node_modules/marked/lib/marked.esm.js'));
    }
    if (pathname === '/vendor/highlight.min.js') {
      return await serveFile(res, path.join(__dirname, 'node_modules/@highlightjs/cdn-assets/highlight.min.js'));
    }
    if (pathname === '/vendor/github-dark.min.css') {
      return await serveFile(res, path.join(__dirname, 'node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css'));
    }
    if (pathname === '/vendor/mermaid.min.js') {
      return await serveFile(res, path.join(__dirname, 'node_modules/mermaid/dist/mermaid.min.js'));
    }

    // API routes
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/llama/status' && req.method === 'GET') {
      const settings = await readSettings();
      const [status, hardware, systemdAvailable] = await Promise.all([
        getLlamaStatus(settings.llamaServerUrl),
        getHardwareInfo().catch(() => null),
        hasLlamaSystemdService(),
      ]);
      return sendJson(res, 200, { ...status, hardware, systemdAvailable });
    }

    if (pathname === '/api/llama/control' && req.method === 'POST') {
      const { action } = await readBody(req);
      if (!['start', 'stop', 'restart'].includes(action)) {
        return sendJson(res, 400, { ok: false, error: 'Invalid action' });
      }
      try {
        await controlLlamaService(action);
      } catch (err) {
        const status = err?.statusCode || 500;
        return sendJson(res, status, { ok: false, error: err?.message || String(err) });
      }
      const settings = await readSettings();
      const status = await getLlamaStatus(settings.llamaServerUrl);
      return sendJson(res, 200, { ok: true, ...status });
    }

    if (pathname === '/api/llama/load' && req.method === 'POST') {
      const { model } = await readBody(req);
      const settings = await readSettings();
      const resp = await fetch(`${settings.llamaServerUrl}/models/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      const data = await resp.json().catch(() => ({}));
      return sendJson(res, resp.status, data);
    }

    // Local Model Management & Hugging Face REST API
    if (pathname === '/api/models/local' && req.method === 'GET') {
      const settings = await readSettings();
      const status = await getLlamaStatus(settings.llamaServerUrl);
      return sendJson(res, 200, await listLocalModels(status));
    }

    if (pathname === '/api/models/local/optimise' && req.method === 'POST') {
      const body = await readBody(req);
      const opt = await applyOptimisedPreset(body);
      return sendJson(res, 200, { ok: true, optimisation: opt });
    }

    if (pathname.startsWith('/api/models/local/') && req.method === 'DELETE') {
      const filename = decodeURIComponent(pathname.slice('/api/models/local/'.length));
      const result = await deleteModelCompletely(filename);
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (pathname === '/api/models/hf/search' && req.method === 'GET') {
      const q = reqUrl.searchParams.get('q') || '';
      return sendJson(res, 200, await searchHfModels(q));
    }

    if (pathname === '/api/models/hf/repo' && req.method === 'GET') {
      const id = reqUrl.searchParams.get('id') || '';
      const targetCtx = reqUrl.searchParams.get('ctx') || 'auto';
      const allowSpill = reqUrl.searchParams.get('spill') === '1' || reqUrl.searchParams.get('spill') === 'true';
      return sendJson(res, 200, await inspectHfRepo(id, { targetCtx, allowSpill }));
    }

    if (pathname === '/api/models/downloads' && req.method === 'GET') {
      return sendJson(res, 200, { downloads: listDownloads() });
    }

    if (pathname === '/api/models/download' && req.method === 'POST') {
      const body = await readBody(req);
      const job = await startModelDownload(body);
      return sendJson(res, 200, { job });
    }

    if (pathname.startsWith('/api/models/downloads/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/models/downloads/'.length));
      const result = await cancelDownload(id);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
      return sendJson(res, 200, await readSettings());
    }

    if (pathname === '/api/settings' && req.method === 'PUT') {
      const body = await readBody(req);
      return sendJson(res, 200, await writeSettings(body));
    }

    // Chats & Project Folders CRUD
    if (pathname === '/api/chats' && req.method === 'GET') {
      const [chats, folders] = await Promise.all([listChats(), readFolders()]);
      return sendJson(res, 200, { chats, folders });
    }

    if (pathname === '/api/folders' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body?.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Folder name is required.' });
      const folders = await readFolders();
      const folder = {
        id: `folder_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: name.slice(0, 64),
        collapsed: false,
        memory: '',
        memoryUpdatedAt: null,
        memoryChatCount: 0,
        createdAt: Date.now(),
      };
      folders.push(folder);
      await writeFolders(folders);
      return sendJson(res, 200, { folder, folders });
    }

    if (pathname.startsWith('/api/folders/')) {
      const subPath = pathname.slice('/api/folders/'.length);
      const [rawId, action] = subPath.split('/');
      const id = sanitiseChatId(rawId);
      if (!id) return sendJson(res, 400, { error: 'Invalid folder ID' });

      if (action === 'summarise' && req.method === 'POST') {
        const body = await readBody(req).catch((err) => {
          if (err?.statusCode === 413) throw err;
          return {};
        });
        const settings = await readSettings();
        const result = await summariseFolder({
          settings,
          model: body.model,
          folderId: id,
        });
        return sendJson(res, 200, result);
      }

      const folders = await readFolders();
      const target = folders.find((f) => f.id === id);
      if (!target) return sendJson(res, 404, { error: 'Folder not found' });

      if (req.method === 'PUT') {
        const body = await readBody(req);
        if (typeof body.name === 'string' && body.name.trim()) {
          target.name = body.name.trim().slice(0, 64);
        }
        if (typeof body.collapsed === 'boolean') {
          target.collapsed = body.collapsed;
        }
        if (typeof body.memory === 'string') {
          target.memory = body.memory.slice(0, 16000);
          target.memoryUpdatedAt = Date.now();
        }
        await writeFolders(folders);
        return sendJson(res, 200, { folder: target, folders });
      }

      if (req.method === 'DELETE') {
        const nextFolders = folders.filter((f) => f.id !== id);
        await writeFolders(nextFolders);
        // Move chats in this folder back to unfiled instead of deleting them
        const files = await fs.readdir(CHATS_DIR).catch(() => []);
        for (const file of files) {
          if (!file.endsWith('.json')) continue;
          const p = path.join(CHATS_DIR, file);
          try {
            const data = JSON.parse(await fs.readFile(p, 'utf8'));
            if (data.folderId === id) {
              data.folderId = null;
              await fs.writeFile(p, JSON.stringify(data, null, 2), 'utf8');
            }
          } catch {
            // Skip malformed chat
          }
        }
        return sendJson(res, 200, { deleted: id, folders: nextFolders });
      }
    }

    if (pathname.startsWith('/api/chats/')) {
      const id = sanitiseChatId(pathname.slice('/api/chats/'.length));
      if (!id) return sendJson(res, 400, { error: 'Invalid chat ID' });
      const chatPath = path.join(CHATS_DIR, `${id}.json`);

      if (req.method === 'GET') {
        const raw = JSON.parse(await fs.readFile(chatPath, 'utf8'));
        const wasLegacy = !isDagChat(raw);
        const dag = ensureDagChat(raw);
        return sendJson(res, 200, { ...dag, _convertedFromLegacy: wasLegacy });
      }
      if (req.method === 'PUT') {
        const body = await readBody(req, 40 * 1024 * 1024);
        const payload = { ...body, id, updatedAt: Date.now() };
        delete payload._convertedFromLegacy;
        await fs.writeFile(chatPath, JSON.stringify(payload, null, 2), 'utf8');
        return sendJson(res, 200, payload);
      }
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        const data = JSON.parse(await fs.readFile(chatPath, 'utf8'));
        if ('folderId' in body) {
          data.folderId = body.folderId ? sanitiseChatId(body.folderId) : null;
        }
        if (typeof body.title === 'string' && body.title.trim()) {
          data.title = body.title.trim().slice(0, 120);
        }
        await fs.writeFile(chatPath, JSON.stringify(data, null, 2), 'utf8');
        return sendJson(res, 200, data);
      }
      if (req.method === 'DELETE') {
        await fs.rm(chatPath, { force: true });
        return sendJson(res, 200, { deleted: id });
      }
    }

    // Workspace endpoints
    if (pathname === '/api/workspace/files' && req.method === 'GET') {
      const settings = await readSettings();
      const files = await listWorkspaceTree(settings.workspaceRoot, '.', 3);
      return sendJson(res, 200, { root: settings.workspaceRoot, files });
    }

    if (pathname === '/api/workspace/file' && req.method === 'GET') {
      const settings = await readSettings();
      const filePath = reqUrl.searchParams.get('path') || '';
      const data = await readWorkspaceFile(settings.workspaceRoot, filePath, 1, 2000);
      return sendJson(res, 200, data);
    }

    if (pathname === '/api/workspace/save-artifact' && req.method === 'POST') {
      const settings = await readSettings();
      const { path: targetPath, content } = await readBody(req);
      const saved = await writeWorkspaceFile(settings.workspaceRoot, targetPath, content ?? '');
      return sendJson(res, 200, saved);
    }

    // MCP endpoints
    if (pathname === '/api/mcp' && req.method === 'GET') {
      return sendJson(res, 200, await mcpManager.listServersWithStatus());
    }

    if (pathname === '/api/mcp/server' && req.method === 'POST') {
      const { name, config } = await readBody(req);
      return sendJson(res, 200, await mcpManager.upsertServer(name, config));
    }

    if (pathname === '/api/mcp/toggle' && req.method === 'POST') {
      const { name, enabled } = await readBody(req);
      return sendJson(res, 200, await mcpManager.toggleServer(name, enabled));
    }

    if (pathname === '/api/mcp/reconnect' && req.method === 'POST') {
      const body = await readBody(req).catch((err) => {
        if (err?.statusCode === 413) throw err;
        return {};
      });
      return sendJson(res, 200, await mcpManager.reconnect(body?.name));
    }

    if (pathname === '/api/mcp/raw' && req.method === 'PUT') {
      const body = await readBody(req);
      return sendJson(res, 200, await mcpManager.replaceRawConfig(body));
    }

    if (pathname.startsWith('/api/mcp/server/') && req.method === 'DELETE') {
      const name = decodeURIComponent(pathname.slice('/api/mcp/server/'.length));
      return sendJson(res, 200, await mcpManager.deleteServer(name));
    }

    // Skills endpoints
    if (pathname === '/api/skills' && req.method === 'GET') {
      return sendJson(res, 200, { skills: await listSkills() });
    }

    if (pathname === '/api/skills' && req.method === 'POST') {
      const body = await readBody(req);
      const skill = await saveSkill(body);
      return sendJson(res, 200, { skill, skills: await listSkills() });
    }

    if (pathname.startsWith('/api/skills/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/skills/'.length));
      await deleteSkill(id);
      return sendJson(res, 200, { skills: await listSkills() });
    }

    // Document attachment text extraction
    if (pathname === '/api/attachments/extract' && req.method === 'POST') {
      const body = await readBody(req, 40 * 1024 * 1024);
      const doc = await extractDocumentAttachment(body);
      return sendJson(res, 200, { attachment: doc });
    }

    // Compact chat history into summary
    if (pathname === '/api/chat/compact' && req.method === 'POST') {
      const body = await readBody(req);
      const settings = await readSettings();
      const result = await compactChatHistory({
        settings,
        model: body.model,
        messages: body.messages || [],
        keepRecent: Number.isFinite(Number(body.keepRecent)) ? Number(body.keepRecent) : 2,
      });
      return sendJson(res, 200, result);
    }

    // Streaming Chat + Agent Loop (SSE)
    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const settings = await readSettings();
      const abortController = new AbortController();
      req.on('close', () => abortController.abort());

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const sendEvent = (event, data) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      try {
        await runChatTurn({
          settings,
          model: body.model,
          chatId: body.chatId || null,
          folderId: body.folderId || null,
          messages: body.messages || [],
          skillIds: body.skillIds || [],
          signal: abortController.signal,
          sendEvent,
        });
      } catch (err) {
        if (err?.name !== 'AbortError') {
          sendEvent('error', { message: err?.message || String(err) });
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    if (pathname === '/favicon.ico' && req.method === 'GET') {
      res.writeHead(204);
      return res.end();
    }

    // Static UI files
    let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolvedStatic = path.resolve(PUBLIC_DIR, relPath);
    if (resolvedStatic !== PUBLIC_DIR && !resolvedStatic.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    return await serveFile(res, resolvedStatic);
  } catch (err) {
    if (!res.headersSent) {
      const status = err?.statusCode || (err?.code === 'ENOENT' ? 404 : 500);
      return sendJson(res, status, { error: err?.message || String(err) });
    }
  }
});

await ensureInitialised();

server.listen(PORT, HOST, () => {
  console.log(`Loom running at http://${HOST}:${PORT}`);
  mcpManager.initEnabledOnStartup().catch((err) => {
    console.error('MCP startup initialisation error:', err);
  });
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await mcpManager.shutdownAll();
    process.exit(0);
  });
}
