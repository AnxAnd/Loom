import fs from 'node:fs/promises';
import path from 'node:path';
import { CHATS_DIR, readFolders, writeFolders } from './config.mjs';
import { resolveAncestorMessages } from './dag.mjs';

export const FOLDER_TOOL_NAMES = new Set([
  'list_folder_chats',
  'search_folder_chats',
  'read_folder_chat',
  'update_folder_memory',
]);

function sanitiseId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function formatDateShort(ts) {
  if (!ts) return 'unknown';
  try {
    return new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
  } catch {
    return 'unknown';
  }
}

async function loadFolderChats(folderId) {
  if (!folderId) return [];
  const files = await fs.readdir(CHATS_DIR).catch(() => []);
  const chats = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await fs.readFile(path.join(CHATS_DIR, file), 'utf8'));
      if (data?.folderId === folderId) {
        if (!Array.isArray(data.messages)) {
          data.messages = resolveAncestorMessages(data);
        }
        chats.push(data);
      }
    } catch {
      // Skip malformed chat file
    }
  }
  chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return chats;
}

function formatToolEventsShort(toolEvents) {
  if (!Array.isArray(toolEvents) || toolEvents.length === 0) return '';
  const lines = toolEvents.slice(0, 12).map((te) => {
    const argsStr = te.args ? JSON.stringify(te.args).slice(0, 180) : '';
    const resStr = String(te.result || '').slice(0, 260);
    return `  - ${te.name}(${argsStr}) -> ${te.isError ? 'ERROR: ' : ''}${resStr}`;
  });
  return `[Tools]\n${lines.join('\n')}`;
}

function formatChatMessageText(msg) {
  if (!msg) return '';
  if (msg.isCompactionSummary) {
    return `[Compacted Summary (${msg.compactedCount || 0} msgs)]: ${msg.content || ''}`;
  }
  const parts = [];
  if (msg.role === 'assistant') {
    const toolText = formatToolEventsShort(msg.toolEvents);
    if (toolText) parts.push(toolText);
  }
  if (msg.content) {
    parts.push(msg.content);
  }
  return parts.join('\n');
}

export function getFolderToolSchemas() {
  return [
    {
      type: 'function',
      function: {
        name: 'list_folder_chats',
        description:
          'List all other chats inside the current project folder with their IDs, titles, timestamps, and short previews.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_folder_chats',
        description:
          'Search across all other chats in the current project folder for keywords, filenames, decisions, errors, or code snippets.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search terms or phrase to match across sibling chats in this folder.',
            },
            limit: {
              type: 'integer',
              description: 'Maximum matching snippets to return (default 10).',
            },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_folder_chat',
        description:
          'Read messages from a specific sibling chat in the current project folder by its chatId.',
        parameters: {
          type: 'object',
          properties: {
            chatId: {
              type: 'string',
              description: 'The chatId from list_folder_chats, search_folder_chats, or the Project Folder Context.',
            },
            offset: {
              type: 'integer',
              description: 'Starting message index (0-based, default 0).',
            },
            limit: {
              type: 'integer',
              description: 'Maximum number of messages to return (default 20).',
            },
          },
          required: ['chatId'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'update_folder_memory',
        description:
          'Save or update the persistent Project Memory note for the current folder so future chats in this project retain key decisions and context.',
        parameters: {
          type: 'object',
          properties: {
            memory: {
              type: 'string',
              description: 'Markdown project memory text to save or append.',
            },
            mode: {
              type: 'string',
              enum: ['append', 'replace'],
              description: 'Whether to append to existing folder memory (default) or replace it entirely.',
            },
          },
          required: ['memory'],
        },
      },
    },
  ];
}

export async function getFolderContextForPrompt(folderId, currentChatId) {
  if (!folderId) return null;
  const folders = await readFolders();
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) return null;

  const allInFolder = await loadFolderChats(folderId);
  const siblings = allInFolder.filter((c) => c.id !== currentChatId);

  const lines = [`## Project Folder Context: "${folder.name}"`];
  if (folder.memory && folder.memory.trim()) {
    lines.push(
      `### Persistent Project Memory\n${folder.memory.trim().slice(0, 8000)}`
    );
  } else {
    lines.push('### Persistent Project Memory\n_(No folder memory saved yet.)_');
  }

  if (siblings.length > 0) {
    const siblingLines = siblings.slice(0, 20).map((c) => {
      const msgCount = Array.isArray(c.messages) ? c.messages.length : 0;
      return `- \`${c.id}\`: "${c.title || 'New Chat'}" (${msgCount} msgs, updated ${formatDateShort(c.updatedAt)})`;
    });
    lines.push(
      `### Other Chats in This Project Folder (${siblings.length})\n${siblingLines.join('\n')}`
    );
  } else {
    lines.push('### Other Chats in This Project Folder\n_(No other saved chats in this folder yet.)_');
  }

  lines.push(
    'You have folder memory tools (`list_folder_chats`, `search_folder_chats`, `read_folder_chat`, `update_folder_memory`) scoped to this folder. Use them whenever you need details from another chat in this project or when asked to remember/summarise project-level facts.'
  );

  return {
    folder,
    siblings,
    promptSection: lines.join('\n\n'),
  };
}

export async function executeFolderTool({ folderId, currentChatId, toolName, args = {} }) {
  if (!folderId) {
    throw new Error('This chat is not inside a project folder.');
  }
  const folders = await readFolders();
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) {
    throw new Error(`Project folder "${folderId}" not found.`);
  }

  if (toolName === 'list_folder_chats') {
    const siblings = (await loadFolderChats(folderId)).filter((c) => c.id !== currentChatId);
    return {
      folderId: folder.id,
      folderName: folder.name,
      chats: siblings.map((c) => {
        const msgs = Array.isArray(c.messages) ? c.messages : [];
        const firstUser = msgs.find((m) => m.role === 'user' && m.content);
        return {
          chatId: c.id,
          title: c.title || 'New Chat',
          updatedAt: formatDateShort(c.updatedAt),
          messageCount: msgs.length,
          isCompacted: msgs.some((m) => m?.isCompactionSummary),
          preview: firstUser ? firstUser.content.slice(0, 160) : '',
        };
      }),
    };
  }

  if (toolName === 'search_folder_chats') {
    const rawQuery = String(args.query || '').trim();
    if (!rawQuery) throw new Error('query is required.');
    const limit = Math.min(30, Math.max(1, Number(args.limit) || 10));
    const terms = rawQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const siblings = (await loadFolderChats(folderId)).filter((c) => c.id !== currentChatId);

    const matches = [];
    for (const chat of siblings) {
      const msgs = Array.isArray(chat.messages) ? chat.messages : [];
      const titleLower = (chat.title || '').toLowerCase();
      const titleScore = terms.reduce((n, t) => n + (titleLower.includes(t) ? 2 : 0), 0);

      for (let i = 0; i < msgs.length; i++) {
        const text = formatChatMessageText(msgs[i]);
        if (!text) continue;
        const lower = text.toLowerCase();
        let score = titleScore;
        let firstIdx = -1;
        for (const t of terms) {
          const idx = lower.indexOf(t);
          if (idx !== -1) {
            score += 1;
            if (firstIdx === -1 || idx < firstIdx) firstIdx = idx;
          }
        }
        if (score > titleScore) {
          const start = Math.max(0, firstIdx - 140);
          const snippet = text.slice(start, start + 500);
          matches.push({
            score,
            chatId: chat.id,
            chatTitle: chat.title || 'New Chat',
            updatedAt: formatDateShort(chat.updatedAt),
            messageIndex: i,
            role: msgs[i].isCompactionSummary ? 'summary' : msgs[i].role,
            snippet: `${start > 0 ? '...' : ''}${snippet}${start + 500 < text.length ? '...' : ''}`,
          });
        }
      }
    }

    matches.sort((a, b) => b.score - a.score);
    return {
      query: rawQuery,
      totalMatches: matches.length,
      results: matches.slice(0, limit),
    };
  }

  if (toolName === 'read_folder_chat') {
    const chatId = sanitiseId(args.chatId);
    if (!chatId) throw new Error('chatId is required.');
    const chatPath = path.join(CHATS_DIR, `${chatId}.json`);
    let data;
    try {
      data = JSON.parse(await fs.readFile(chatPath, 'utf8'));
    } catch {
      throw new Error(`Chat "${chatId}" not found.`);
    }
    if (data.folderId !== folderId) {
      throw new Error(`Chat "${chatId}" does not belong to folder "${folder.name}".`);
    }

    const msgs = Array.isArray(data.messages) ? data.messages : resolveAncestorMessages(data);
    const offset = Math.max(0, Number(args.offset) || 0);
    const limit = Math.min(40, Math.max(1, Number(args.limit) || 20));
    const slice = msgs.slice(offset, offset + limit).map((m, idx) => ({
      index: offset + idx,
      role: m.isCompactionSummary ? 'summary' : m.role,
      content: formatChatMessageText(m).slice(0, 2000),
    }));

    return {
      chatId: data.id,
      title: data.title || 'New Chat',
      updatedAt: formatDateShort(data.updatedAt),
      totalMessages: msgs.length,
      offset,
      messages: slice,
    };
  }

  if (toolName === 'update_folder_memory') {
    const incoming = String(args.memory || '').trim();
    if (!incoming) throw new Error('memory text is required.');
    const mode = args.mode === 'replace' ? 'replace' : 'append';
    const existing = (folder.memory || '').trim();
    const nextMemory = mode === 'replace' || !existing
      ? incoming
      : `${existing}\n\n${incoming}`;

    folder.memory = nextMemory.slice(0, 16000);
    folder.memoryUpdatedAt = Date.now();
    await writeFolders(folders);
    return {
      ok: true,
      folderId: folder.id,
      folderName: folder.name,
      mode,
      memoryLength: folder.memory.length,
      _folderUpdated: true,
    };
  }

  throw new Error(`Unknown folder tool "${toolName}".`);
}

function buildFolderDigest(folder, chats, maxTotalChars = 46000) {
  const parts = [];
  if (folder.memory && folder.memory.trim()) {
    parts.push(`## Existing Project Memory\n${folder.memory.trim().slice(0, 6000)}`);
  }

  const ordered = [...chats].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
  const perChatBudget = Math.max(1500, Math.floor((maxTotalChars - 6000) / Math.max(1, ordered.length)));

  for (const chat of ordered) {
    const msgs = (Array.isArray(chat.messages) ? chat.messages : []).filter((m) => !m._streaming);
    if (msgs.length === 0) continue;
    const msgLines = [];
    for (const m of msgs) {
      const label = m.isCompactionSummary ? 'SUMMARY' : String(m.role || 'user').toUpperCase();
      const text = formatChatMessageText(m);
      if (text) {
        msgLines.push(`${label}: ${text.slice(0, 1200)}`);
      }
    }
    let chatBlock = msgLines.join('\n\n');
    if (chatBlock.length > perChatBudget) {
      const head = Math.floor(perChatBudget * 0.35);
      const tail = perChatBudget - head - 40;
      chatBlock = `${chatBlock.slice(0, head)}\n...[middle omitted]...\n${chatBlock.slice(-tail)}`;
    }
    parts.push(
      `## Chat: "${chat.title || 'New Chat'}" (id: ${chat.id}, updated: ${formatDateShort(chat.updatedAt)}, ${msgs.length} msgs)\n${chatBlock}`
    );
  }

  return parts.join('\n\n---\n\n').slice(0, maxTotalChars);
}

export async function summariseFolder({ settings, model, folderId }) {
  const folders = await readFolders();
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) throw new Error(`Project folder "${folderId}" not found.`);

  const chats = await loadFolderChats(folderId);
  const nonEmptyChats = chats.filter((c) => Array.isArray(c.messages) && c.messages.length > 0);
  if (nonEmptyChats.length === 0) {
    throw new Error('This project folder has no chat messages to summarise yet.');
  }

  const activeModel = model || settings.defaultModel;
  const runSynthesis = async (digest) => {
    const res = await fetch(`${settings.llamaServerUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: activeModel,
        temperature: 0.2,
        top_p: 0.9,
        max_tokens: 2048,
        stream: false,
        reasoning_budget_tokens: 0,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          {
            role: 'system',
            content:
              'You are a project memory synthesiser for a coding assistant. Produce a clean, dense Markdown Project Memory document covering all chats in this project folder.\n'
              + 'Include:\n'
              + '1. **Project Overview & Goals**\n'
              + '2. **Architecture, Key Files & Symbols** (preserve exact file paths, commands, URLs, and configs)\n'
              + '3. **Decisions Made & Problems Solved** (note which chat covered what if helpful)\n'
              + '4. **Open Tasks / Next Steps**\n'
              + 'Keep it factual, well-organised, and concise so every future chat in this folder has instant project context.',
          },
          {
            role: 'user',
            content: `Synthesise Project Memory for folder "${folder.name}" across ${nonEmptyChats.length} chat(s):\n\n${digest}`,
          },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`llama-server error (${res.status}): ${errText}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error('Model returned an empty folder summary.');
    return content;
  };

  let memoryText;
  try {
    memoryText = await runSynthesis(buildFolderDigest(folder, nonEmptyChats, 46000));
  } catch (err) {
    if (/exceeds the available context size|context size|n_ctx/i.test(err?.message || '')) {
      memoryText = await runSynthesis(buildFolderDigest(folder, nonEmptyChats, 18000));
    } else {
      throw err;
    }
  }

  folder.memory = memoryText;
  folder.memoryUpdatedAt = Date.now();
  folder.memoryChatCount = nonEmptyChats.length;
  await writeFolders(folders);

  return {
    folder,
    folders,
    stats: {
      chatCount: nonEmptyChats.length,
      memoryChars: memoryText.length,
    },
  };
}
