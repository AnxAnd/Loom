import { marked } from '/vendor/marked.esm.js';

marked.setOptions({
  breaks: true,
  gfm: true,
});

// Escape raw HTML in Markdown chat messages so model output or errors
// (e.g. <style> or <body> tags) can never alter Loom's own UI.
marked.use({
  renderer: {
    html(token) {
      const raw = typeof token === 'string' ? token : token.text;
      return escapeHtml(raw);
    },
  },
});

const SETTINGS_TITLES = {
  models: 'Models & Hugging Face Hub',
  general: 'General & Sampler',
  mcp: 'MCP Servers',
  skills: 'Skills',
};

const state = {
  settings: null,
  models: [],
  chats: [],
  folders: [],
  currentChat: null,
  activeMemoryFolderId: null,
  compactUndo: null,
  isCompacting: false,
  skills: [],
  selectedSkillIds: new Set(),
  skillFilterSource: 'all',
  skillSearch: '',
  mcpServers: [],
  mcpRaw: { mcpServers: {} },
  artifacts: [],
  workspaceArtifacts: [],
  activeArtifactIdx: -1,
  artifactSubView: 'gallery',
  artifactMode: 'preview',
  pendingImages: [],
  abortController: null,
  localInventory: null,
  downloads: [],
  downloadPollTimer: null,
  inspectedRepo: null,
};

const el = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

function updateActiveModelLabels() {
  const activeModel = el('model-select')?.value || state.settings?.defaultModel || 'Local AI';
  const badge = el('welcome-model-badge');
  if (badge) badge.textContent = `Local ROCm · ${activeModel}`;
  const input = el('prompt-input');
  if (input) {
    input.placeholder = `Message ${activeModel}... (Enter to send, Shift+Enter for new line, / for skills)`;
  }
}

function updateControlsSummary() {
  const toolsOn = el('toggle-workspace-tools')?.checked;
  const artOn = el('toggle-artifacts')?.checked;
  const effort = el('thinking-level-select')?.value || 'medium';
  const cap = toolsOn ? 'Tools' : artOn ? 'Artifacts' : 'Chat';
  const effortLabel = effort === 'off' ? 'Off' : effort.toUpperCase();
  const summaryEl = el('controls-summary-text');
  if (summaryEl) summaryEl.textContent = `${cap} · Thinking: ${effortLabel}`;
}

// --- Artifacts ---

function sanitiseArtifactContent(type, raw) {
  let content = String(raw || '').trim();
  const fenceMatch = content.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  if (fenceMatch) {
    content = fenceMatch[1].trim();
  }
  if (type === 'svg') {
    if (/xmlns\s*=\s*["'][^"']*["']/i.test(content)) {
      content = content.replace(
        /xmlns\s*=\s*["'][^"']*["']/i,
        'xmlns="http://www.w3.org/2000/svg"'
      );
    } else {
      content = content.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
  }
  return content;
}

function parseArtifactAttrs(attrs) {
  const titleMatch = attrs.match(/title=["']([^"']+)["']/i);
  const typeMatch = attrs.match(/type=["']([^"']+)["']/i);
  return {
    title: titleMatch ? titleMatch[1] : 'Artifact',
    type: (typeMatch ? typeMatch[1] : 'html').toLowerCase(),
  };
}

function extractArtifactsFromText(text) {
  const found = [];
  const str = String(text || '');
  const closedRegex = /<artifact\s+([^>]*)>([\s\S]*?)<\/artifact>/gi;
  let lastIndex = 0;
  let match;
  while ((match = closedRegex.exec(str)) !== null) {
    const { title, type } = parseArtifactAttrs(match[1] || '');
    found.push({
      title,
      type,
      source: 'Chat',
      incomplete: false,
      content: sanitiseArtifactContent(type, match[2] || ''),
    });
    lastIndex = closedRegex.lastIndex;
  }
  const tail = str.slice(lastIndex);
  const openMatch = tail.match(/<artifact\s+([^>]*)>([\s\S]*)$/i);
  if (openMatch) {
    const { title, type } = parseArtifactAttrs(openMatch[1] || '');
    found.push({
      title,
      type,
      source: 'Chat',
      incomplete: true,
      content: sanitiseArtifactContent(type, openMatch[2] || ''),
    });
  }
  return found;
}

function getAllArtifacts() {
  return [...state.artifacts, ...state.workspaceArtifacts];
}

function buildArtifactSrcdoc(art) {
  if (art.type === 'svg') {
    return `<!DOCTYPE html><html><head><style>
      html,body{margin:0;width:100%;height:100%;background:#10141d;display:flex;align-items:center;justify-content:center;overflow:hidden;}
      svg{width:92%;height:92%;max-width:92%;max-height:92%;display:block;}
    </style></head><body>${art.content}</body></html>`;
  }
  return art.content;
}

function renderMarkdownWithArtifacts(rawText) {
  const artifacts = [];
  const str = String(rawText || '');
  let idx = 0;
  let replaced = str.replace(/<artifact\s+([^>]*)>([\s\S]*?)<\/artifact>/gi, (_, attrs, body) => {
    const { title, type } = parseArtifactAttrs(attrs || '');
    artifacts.push({
      title,
      type,
      source: 'Chat',
      incomplete: false,
      content: sanitiseArtifactContent(type, body || ''),
    });
    return `\n\n@@LOOM_ARTIFACT_${idx++}@@\n\n`;
  });
  replaced = replaced.replace(/<artifact\s+([^>]*)>([\s\S]*)$/i, (_, attrs, body) => {
    const { title, type } = parseArtifactAttrs(attrs || '');
    artifacts.push({
      title,
      type,
      source: 'Chat',
      incomplete: true,
      content: sanitiseArtifactContent(type, body || ''),
    });
    return `\n\n@@LOOM_ARTIFACT_${idx++}@@\n\n`;
  });
  const html = marked.parse(replaced);
  return { html, artifacts };
}

function highlightInside(container) {
  if (!window.hljs) return;
  container.querySelectorAll('pre code').forEach((block) => {
    window.hljs.highlightElement(block);
  });
}

// --- Panels & Modals ---

function openRightPanel(tabName = 'artifact') {
  el('right-panel').classList.remove('hidden');
  document.querySelectorAll('.panel-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  document.querySelectorAll('.panel-body').forEach((b) => {
    b.classList.toggle('active', b.id === `tab-${tabName}`);
  });
  if (tabName === 'artifact') {
    refreshWorkspaceArtifacts().then(() => renderArtifactPanel());
  }
  if (tabName === 'workspace') refreshWorkspaceTree();
}

function openSettingsModal(sectionName = 'models') {
  el('settings-modal').hidden = false;
  el('composer-controls-menu').hidden = true;
  document.querySelectorAll('.modal-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.settingsTab === sectionName);
  });
  document.querySelectorAll('.settings-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `settings-tab-${sectionName}`);
  });
  el('settings-modal-title').textContent = SETTINGS_TITLES[sectionName] || 'Settings';

  if (sectionName === 'models') {
    refreshLocalModels();
  } else if (sectionName === 'mcp') {
    refreshMcp();
  } else if (sectionName === 'skills') {
    refreshSkills();
  }
}

function closeSettingsModal() {
  el('settings-modal').hidden = true;
}

async function refreshWorkspaceArtifacts() {
  try {
    const data = await api('/api/workspace/files');
    const candidateFiles = (data.files || []).filter(
      (f) => f.type === 'file' && /\.(svg|html|htm)$/i.test(f.path)
    );
    const loaded = [];
    for (const f of candidateFiles.slice(0, 24)) {
      try {
        const fileData = await api(`/api/workspace/file?path=${encodeURIComponent(f.path)}`);
        const ext = f.path.split('.').pop().toLowerCase();
        const type = ext === 'svg' ? 'svg' : 'html';
        loaded.push({
          title: f.path,
          type,
          source: 'Work/',
          content: sanitiseArtifactContent(type, fileData.rawContent || ''),
        });
      } catch {
        // Skip unreadable files
      }
    }
    state.workspaceArtifacts = loaded;
  } catch {
    // Ignore transient workspace errors
  }
}

function showArtifactGallery() {
  state.artifactSubView = 'gallery';
  renderArtifactPanel();
}

function renderArtifactPanel() {
  const all = getAllArtifacts();
  el('artifact-count-label').textContent = `${all.length} ${all.length === 1 ? 'item' : 'items'}`;
  const artBadge = el('artifact-badge');
  if (artBadge) {
    artBadge.textContent = String(all.length);
    artBadge.hidden = all.length === 0;
  }

  el('artifact-detail-btn').hidden = state.activeArtifactIdx < 0 || state.activeArtifactIdx >= all.length;
  el('artifact-grid-btn').classList.toggle('active', state.artifactSubView === 'gallery');
  el('artifact-detail-btn').classList.toggle('active', state.artifactSubView === 'detail');

  if (all.length === 0) {
    el('artifact-empty').hidden = false;
    el('artifact-gallery').hidden = true;
    el('artifact-view').hidden = true;
    return;
  }

  el('artifact-empty').hidden = true;

  if (state.artifactSubView === 'gallery' || state.activeArtifactIdx < 0 || state.activeArtifactIdx >= all.length) {
    state.artifactSubView = 'gallery';
    el('artifact-gallery').hidden = false;
    el('artifact-view').hidden = true;
    el('artifact-grid-btn').classList.add('active');
    el('artifact-detail-btn').classList.remove('active');

    const gallery = el('artifact-gallery');
    gallery.innerHTML = '';
    all.forEach((art, idx) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `artifact-card ${idx === state.activeArtifactIdx ? 'active' : ''}`;

      const thumb = document.createElement('div');
      thumb.className = 'artifact-thumb';
      if (art.type === 'svg' || art.type === 'html') {
        const mini = document.createElement('iframe');
        mini.setAttribute('sandbox', 'allow-scripts');
        mini.srcdoc = buildArtifactSrcdoc(art);
        thumb.appendChild(mini);
      } else {
        const icon = document.createElement('span');
        icon.className = 'artifact-thumb-icon';
        icon.textContent = art.type.toUpperCase();
        thumb.appendChild(icon);
      }

      const info = document.createElement('div');
      info.className = 'artifact-card-info';
      info.innerHTML = `
        <div class="artifact-card-title" title="${escapeHtml(art.title)}">${escapeHtml(art.title)}</div>
        <div class="artifact-card-meta">
          <span class="badge">${escapeHtml(art.type)}</span>
          <span>${escapeHtml(art.source || 'Chat')}</span>
        </div>
      `;

      card.append(thumb, info);
      card.onclick = () => showArtifact(idx);
      gallery.appendChild(card);
    });
    return;
  }

  el('artifact-gallery').hidden = true;
  el('artifact-view').hidden = false;
  const art = all[state.activeArtifactIdx];
  el('artifact-title').textContent = art.title;
  el('artifact-type-badge').textContent = art.type;

  const strip = el('artifact-list-strip');
  strip.innerHTML = '';
  all.forEach((item, i) => {
    const btn = document.createElement('button');
    btn.className = `btn-ghost btn-xs ${i === state.activeArtifactIdx ? 'active' : ''}`;
    btn.textContent = `${i + 1}. ${item.title}`;
    btn.onclick = () => showArtifact(i);
    strip.appendChild(btn);
  });

  const iframe = el('artifact-iframe');
  const mdBox = el('artifact-markdown');
  const codeBox = el('artifact-code');

  iframe.hidden = true;
  mdBox.hidden = true;
  codeBox.hidden = true;

  if (state.artifactMode === 'code' || art.type === 'code') {
    codeBox.hidden = false;
    codeBox.querySelector('code').textContent = art.content;
    highlightInside(codeBox);
  } else if (art.type === 'markdown' || art.type === 'md') {
    mdBox.hidden = false;
    mdBox.innerHTML = marked.parse(art.content);
    highlightInside(mdBox);
  } else {
    iframe.hidden = false;
    iframe.srcdoc = buildArtifactSrcdoc(art);
  }
}

function showArtifact(idx) {
  const all = getAllArtifacts();
  if (idx < 0 || idx >= all.length) return;
  state.activeArtifactIdx = idx;
  state.artifactSubView = 'detail';
  openRightPanel('artifact');
  renderArtifactPanel();
}

function registerArtifacts(newArtifacts) {
  if (!newArtifacts || newArtifacts.length === 0) return;
  for (const art of newArtifacts) {
    const existingIdx = state.artifacts.findIndex(
      (a) => a.title === art.title && a.content === art.content
    );
    if (existingIdx === -1) {
      state.artifacts.push(art);
    }
  }
  showArtifact(state.artifacts.length - 1);
}

// --- Chat Rendering ---

function createMessageElement(msg) {
  if (msg?.isCompactionSummary) {
    const details = document.createElement('details');
    details.className = 'compaction-card';
    const countLabel = msg.compactedCount ? `${msg.compactedCount} messages summarised` : 'Summarised history';
    details.innerHTML = `<summary><span>Compacted Context Summary</span><span class="badge">${escapeHtml(countLabel)}</span></summary><div class="compaction-card-body markdown-body"></div>`;
    const body = details.querySelector('.compaction-card-body');
    body.innerHTML = marked.parse(msg.content || '');
    highlightInside(body);
    return details;
  }

  const wrap = document.createElement('div');
  wrap.className = `msg ${msg.role}`;

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  if (Array.isArray(msg.images) && msg.images.length > 0) {
    const imgRow = document.createElement('div');
    imgRow.className = 'msg-images';
    for (const src of msg.images) {
      const img = document.createElement('img');
      img.src = src;
      imgRow.appendChild(img);
    }
    bubble.appendChild(imgRow);
  }

  if (msg.role === 'user') {
    const textDiv = document.createElement('div');
    textDiv.textContent = msg.content || '';
    textDiv.style.whiteSpace = 'pre-wrap';
    bubble.appendChild(textDiv);
  } else {
    if (msg._streaming && !msg.content && !msg.reasoning && (!msg.toolEvents || msg.toolEvents.length === 0)) {
      const waitEl = document.createElement('div');
      waitEl.className = 'streaming-status';
      waitEl.innerHTML = `<span class="pulse-dot"></span><span>Processing prompt on GPU...</span>`;
      bubble.appendChild(waitEl);
    }

    if (msg.reasoning) {
      const details = document.createElement('details');
      details.className = 'thinking-box';
      const isActivelyThinking = Boolean(msg._streaming && !msg.content);
      if (isActivelyThinking) details.open = true;
      const summaryLabel = isActivelyThinking
        ? `Thinking... (${msg.reasoning.length} chars)`
        : `Thought process (${msg.reasoning.length} chars)`;
      details.innerHTML = `<summary>${summaryLabel}</summary><pre></pre>`;
      details.querySelector('pre').textContent = msg.reasoning;
      bubble.appendChild(details);
    }

    if (Array.isArray(msg.toolEvents)) {
      for (const te of msg.toolEvents) {
        const card = document.createElement('div');
        card.className = `tool-card ${te.isError ? 'error' : ''}`;
        card.innerHTML = `<div class="tool-card-header"><strong>${escapeHtml(te.name)}</strong><span>${te.status || 'done'}</span></div>`;
        const pre = document.createElement('pre');
        const argsStr = te.args ? `Args: ${JSON.stringify(te.args)}\n` : '';
        pre.textContent = `${argsStr}${te.result || ''}`.trim();
        card.appendChild(pre);
        bubble.appendChild(card);
      }
    }

    const mdDiv = document.createElement('div');
    mdDiv.className = 'markdown-body';
    const { html, artifacts } = renderMarkdownWithArtifacts(msg.content || '');
    mdDiv.innerHTML = html;
    highlightInside(mdDiv);

    artifacts.forEach((art, i) => {
      const token = `@@LOOM_ARTIFACT_${i}@@`;
      const btn = document.createElement('button');
      btn.className = 'artifact-chip-btn';
      if (art.incomplete) {
        const kb = (art.content.length / 1024).toFixed(1);
        btn.textContent = state.abortController
          ? `Generating Artifact: ${art.title} (${art.type} · ${kb} KB)...`
          : `Artifact: ${art.title} (${art.type} · incomplete)`;
      } else {
        btn.textContent = `Artifact: ${art.title} (${art.type})`;
      }
      btn.onclick = () => {
        const matchIdx = state.artifacts.findIndex(
          (a) => a.title === art.title && a.content === art.content
        );
        if (matchIdx >= 0) showArtifact(matchIdx);
        else registerArtifacts([art]);
      };
      const walker = document.createTreeWalker(mdDiv, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue && node.nodeValue.includes(token)) {
          const parent = node.parentElement;
          if (parent && parent.tagName === 'P' && parent.textContent.trim() === token) {
            parent.replaceWith(btn);
          } else {
            node.parentNode.replaceChild(btn, node);
          }
          break;
        }
      }
    });

    bubble.appendChild(mdDiv);
  }

  wrap.appendChild(bubble);

  if (msg.speedText) {
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = msg.speedText;
    wrap.appendChild(meta);
  }

  return wrap;
}

function renderMessages() {
  const container = el('messages');
  container.innerHTML = '';
  const msgs = state.currentChat?.messages || [];
  el('welcome-screen').hidden = msgs.length > 0;

  state.artifacts = [];
  for (const msg of msgs) {
    if (msg.role === 'assistant' && msg.content) {
      state.artifacts.push(...extractArtifactsFromText(msg.content));
    }
    container.appendChild(createMessageElement(msg));
  }
  if (state.artifacts.length > 0 && state.activeArtifactIdx < 0) {
    state.artifactSubView = 'gallery';
  }
  renderArtifactPanel();
  updateChatContextMeta();
  el('messages-container').scrollTop = el('messages-container').scrollHeight;
}

function estimateChatChars(msgs) {
  let chars = 0;
  for (const m of msgs || []) {
    chars += (m.content || '').length;
    if (Array.isArray(m.toolEvents)) {
      for (const te of m.toolEvents) {
        chars += JSON.stringify(te.args || '').length + String(te.result || '').length;
      }
    }
  }
  return chars;
}

function updateChatContextMeta() {
  const msgs = (state.currentChat?.messages || []).filter((m) => !m._streaming);
  const metaEl = el('chat-context-meta');
  const compactBtn = el('compact-chat-btn');
  const undoBtn = el('compact-undo-btn');

  if (metaEl) {
    if (msgs.length === 0) {
      metaEl.textContent = '';
    } else {
      const approxTokens = Math.max(1, Math.round(estimateChatChars(msgs) / 4));
      const tokLabel = approxTokens >= 1000 ? `${(approxTokens / 1000).toFixed(1)}k` : String(approxTokens);
      metaEl.textContent = `${msgs.length} msg${msgs.length === 1 ? '' : 's'} · ~${tokLabel} tok`;
    }
  }

  if (compactBtn) {
    const hasNonSummary = msgs.some((m) => !m.isCompactionSummary);
    const alreadySingleSummary = msgs.length === 1 && msgs[0]?.isCompactionSummary;
    compactBtn.disabled = state.isCompacting || Boolean(state.abortController) || msgs.length === 0 || !hasNonSummary || alreadySingleSummary;
    compactBtn.textContent = state.isCompacting ? 'Compacting...' : 'Compact';
  }

  if (undoBtn) {
    undoBtn.hidden = !(state.compactUndo && state.compactUndo.chatId === state.currentChat?.id);
  }

  const folderPill = el('folder-context-pill');
  if (folderPill) {
    const folder = state.folders.find((f) => f.id === state.currentChat?.folderId);
    if (folder) {
      folderPill.hidden = false;
      const hasMem = Boolean(folder.memory && folder.memory.trim());
      folderPill.textContent = hasMem ? `📁 ${folder.name} · Memory` : `📁 ${folder.name}`;
      folderPill.onclick = () => openFolderMemoryModal(folder.id);
    } else {
      folderPill.hidden = true;
    }
  }
}

async function saveCurrentChat() {
  if (!state.currentChat) return;
  await api(`/api/chats/${state.currentChat.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.currentChat),
  });
  await refreshChatList();
}

function newChat(folderId = null) {
  state.currentChat = {
    id: `chat_${Date.now()}`,
    title: 'New Chat',
    folderId: folderId || null,
    model: el('model-select').value || state.settings.defaultModel,
    messages: [],
  };
  state.compactUndo = null;
  state.artifacts = [];
  state.activeArtifactIdx = -1;
  state.artifactSubView = 'gallery';
  renderMessages();
  renderChatList();
}

async function createFolder() {
  const name = prompt('Project folder name:');
  if (!name || !name.trim()) return;
  await api('/api/folders', {
    method: 'POST',
    body: JSON.stringify({ name: name.trim() }),
  });
  await refreshChatList();
}

async function renameFolder(folder) {
  const next = prompt('Rename project folder:', folder.name);
  if (!next || !next.trim() || next.trim() === folder.name) return;
  await api(`/api/folders/${folder.id}`, {
    method: 'PUT',
    body: JSON.stringify({ name: next.trim() }),
  });
  await refreshChatList();
}

async function toggleFolderCollapse(folder) {
  folder.collapsed = !folder.collapsed;
  renderChatList();
  await api(`/api/folders/${folder.id}`, {
    method: 'PUT',
    body: JSON.stringify({ collapsed: folder.collapsed }),
  }).catch(() => {});
}

async function deleteFolder(folder) {
  const count = state.chats.filter((c) => c.folderId === folder.id).length;
  const msg = count > 0
    ? `Delete project folder "${folder.name}"? Its ${count} chat(s) will be kept under Recent Chats.`
    : `Delete empty project folder "${folder.name}"?`;
  if (!confirm(msg)) return;
  await api(`/api/folders/${folder.id}`, { method: 'DELETE' });
  if (state.currentChat?.folderId === folder.id) {
    state.currentChat.folderId = null;
  }
  await refreshChatList();
}

function openFolderMemoryModal(folderId) {
  const folder = state.folders.find((f) => f.id === folderId);
  if (!folder) return;
  state.activeMemoryFolderId = folder.id;
  const chatCount = state.chats.filter((c) => c.folderId === folder.id).length;
  const updatedText = folder.memoryUpdatedAt
    ? `Last updated ${new Date(folder.memoryUpdatedAt).toLocaleString()}`
    : 'Not summarised yet';

  el('folder-memory-title').textContent = `Project Memory: ${folder.name}`;
  el('folder-memory-meta').textContent = `${chatCount} chat${chatCount === 1 ? '' : 's'} in folder · ${updatedText}`;
  el('folder-memory-text').value = folder.memory || '';
  el('folder-summarise-btn').disabled = chatCount === 0;
  el('folder-memory-modal').hidden = false;
}

function closeFolderMemoryModal() {
  el('folder-memory-modal').hidden = true;
  state.activeMemoryFolderId = null;
}

async function saveFolderMemory(overrideText) {
  const folderId = state.activeMemoryFolderId;
  if (!folderId) return;
  const memory = overrideText !== undefined ? overrideText : el('folder-memory-text').value;
  await api(`/api/folders/${folderId}`, {
    method: 'PUT',
    body: JSON.stringify({ memory }),
  });
  await refreshChatList();
  openFolderMemoryModal(folderId);
}

async function summariseFolderMemory() {
  const folderId = state.activeMemoryFolderId;
  if (!folderId) return;
  const btn = el('folder-summarise-btn');
  btn.disabled = true;
  btn.textContent = 'Summarising...';
  try {
    const model = el('model-select').value || state.settings?.defaultModel;
    const res = await api(`/api/folders/${folderId}/summarise`, {
      method: 'POST',
      body: JSON.stringify({ model }),
    });
    state.folders = res.folders || state.folders;
    el('folder-memory-text').value = res.folder?.memory || '';
    await refreshChatList();
    openFolderMemoryModal(folderId);
  } catch (err) {
    alert(`Failed to summarise folder: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Summarise Folder Chats';
  }
}

async function moveChatToFolder(chatId, folderId) {
  await api(`/api/chats/${chatId}`, {
    method: 'PATCH',
    body: JSON.stringify({ folderId: folderId || null }),
  });
  if (state.currentChat?.id === chatId) {
    state.currentChat.folderId = folderId || null;
  }
  await refreshChatList();
}

function attachChatDropTarget(targetEl, folderId) {
  targetEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    targetEl.classList.add('drop-target-active');
  });
  targetEl.addEventListener('dragleave', () => {
    targetEl.classList.remove('drop-target-active');
  });
  targetEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    targetEl.classList.remove('drop-target-active');
    const chatId = e.dataTransfer?.getData('text/plain');
    if (chatId) {
      await moveChatToFolder(chatId, folderId);
    }
  });
}

function buildChatItemElement(chat) {
  const row = document.createElement('div');
  row.className = `chat-item ${state.currentChat?.id === chat.id ? 'active' : ''}`;
  row.draggable = true;
  row.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData('text/plain', chat.id);
  });

  if (chat.isCompacted) {
    const dot = document.createElement('span');
    dot.className = 'chat-compact-dot';
    dot.textContent = '◈';
    dot.title = 'Compacted chat';
    row.appendChild(dot);
  }

  const title = document.createElement('span');
  title.className = 'chat-item-title';
  title.textContent = chat.title || 'New Chat';
  row.appendChild(title);

  row.onclick = async () => {
    state.currentChat = await api(`/api/chats/${chat.id}`);
    state.compactUndo = null;
    if (state.currentChat.model && [...el('model-select').options].some((o) => o.value === state.currentChat.model)) {
      el('model-select').value = state.currentChat.model;
      updateActiveModelLabels();
    }
    renderMessages();
    renderChatList();
  };

  const actions = document.createElement('div');
  actions.className = 'chat-item-actions';

  if (state.folders.length > 0) {
    const moveBtn = document.createElement('button');
    moveBtn.className = 'chat-action-btn';
    moveBtn.textContent = '📁';
    moveBtn.title = 'Move to project folder';
    moveBtn.onclick = (e) => {
      e.stopPropagation();
      const select = document.createElement('select');
      select.className = 'chat-move-select';
      select.onclick = (ev) => ev.stopPropagation();

      const unfiledOpt = document.createElement('option');
      unfiledOpt.value = '';
      unfiledOpt.textContent = 'Recent Chats';
      if (!chat.folderId) unfiledOpt.selected = true;
      select.appendChild(unfiledOpt);

      for (const f of state.folders) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.name;
        if (chat.folderId === f.id) opt.selected = true;
        select.appendChild(opt);
      }

      select.onchange = async (ev) => {
        ev.stopPropagation();
        await moveChatToFolder(chat.id, select.value || null);
      };
      select.onblur = () => renderChatList();
      actions.replaceWith(select);
      select.focus();
    };
    actions.appendChild(moveBtn);
  }

  const del = document.createElement('button');
  del.className = 'chat-action-btn danger';
  del.textContent = '✕';
  del.title = 'Delete chat';
  del.onclick = async (e) => {
    e.stopPropagation();
    await api(`/api/chats/${chat.id}`, { method: 'DELETE' });
    if (state.currentChat?.id === chat.id) newChat(chat.folderId || null);
    await refreshChatList();
  };
  actions.appendChild(del);

  row.appendChild(actions);
  return row;
}

function renderChatList() {
  const list = el('chat-list');
  list.innerHTML = '';

  const folderIds = new Set(state.folders.map((f) => f.id));

  for (const folder of state.folders) {
    const folderChats = state.chats.filter((c) => c.folderId === folder.id);
    const group = document.createElement('div');
    group.className = 'folder-group';

    const header = document.createElement('div');
    header.className = 'folder-header';
    attachChatDropTarget(header, folder.id);

    const left = document.createElement('div');
    left.className = 'folder-header-left';
    left.innerHTML = `<span class="folder-chevron">${folder.collapsed ? '▸' : '▾'}</span><span class="folder-name">${escapeHtml(folder.name)}</span><span class="folder-count">${folderChats.length}</span>`;
    header.onclick = () => toggleFolderCollapse(folder);

    const actions = document.createElement('div');
    actions.className = 'folder-actions';

    const memBtn = document.createElement('button');
    const hasMem = Boolean(folder.memory && folder.memory.trim());
    memBtn.className = `chat-action-btn ${hasMem ? 'has-memory' : ''}`;
    memBtn.textContent = '🧠';
    memBtn.title = hasMem ? 'View / update project memory (saved)' : 'Project memory & folder summary';
    memBtn.onclick = (e) => {
      e.stopPropagation();
      openFolderMemoryModal(folder.id);
    };

    const addBtn = document.createElement('button');
    addBtn.className = 'chat-action-btn';
    addBtn.textContent = '+';
    addBtn.title = `New chat in ${folder.name}`;
    addBtn.onclick = async (e) => {
      e.stopPropagation();
      if (folder.collapsed) {
        await toggleFolderCollapse(folder);
      }
      newChat(folder.id);
    };

    const renBtn = document.createElement('button');
    renBtn.className = 'chat-action-btn';
    renBtn.textContent = '✎';
    renBtn.title = 'Rename folder';
    renBtn.onclick = async (e) => {
      e.stopPropagation();
      await renameFolder(folder);
    };

    const delBtn = document.createElement('button');
    delBtn.className = 'chat-action-btn danger';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete folder';
    delBtn.onclick = async (e) => {
      e.stopPropagation();
      await deleteFolder(folder);
    };

    actions.append(memBtn, addBtn, renBtn, delBtn);
    header.append(left, actions);
    group.appendChild(header);

    if (!folder.collapsed) {
      const container = document.createElement('div');
      container.className = 'folder-chats';
      if (folderChats.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'folder-empty-hint';
        empty.textContent = 'Empty project — click + or drag a chat here';
        container.appendChild(empty);
      } else {
        for (const chat of folderChats) {
          container.appendChild(buildChatItemElement(chat));
        }
      }
      group.appendChild(container);
    }

    list.appendChild(group);
  }

  const unfiledChats = state.chats.filter((c) => !c.folderId || !folderIds.has(c.folderId));
  if (state.folders.length > 0) {
    const unfiledHeader = document.createElement('div');
    unfiledHeader.className = 'unfiled-section-header';
    unfiledHeader.textContent = `Recent Chats (${unfiledChats.length})`;
    attachChatDropTarget(unfiledHeader, null);
    list.appendChild(unfiledHeader);
  }

  for (const chat of unfiledChats) {
    list.appendChild(buildChatItemElement(chat));
  }
}

async function refreshChatList() {
  const data = await api('/api/chats');
  state.chats = data.chats || [];
  state.folders = data.folders || [];
  renderChatList();
  updateChatContextMeta();
}

async function refreshLlamaStatus() {
  try {
    const data = await api('/api/llama/status');
    state.models = data.models || [];
    const pill = el('llama-status-pill');
    const txt = el('llama-status-text');
    const startBtn = el('llama-start-btn');
    const select = el('model-select');

    if (data.online) {
      pill.className = 'status-pill online';
      txt.textContent = 'Online';
      startBtn.hidden = true;
      const prev = select.value || state.settings?.defaultModel;
      select.innerHTML = '';
      for (const m of data.models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        const statusTag = m.status?.value === 'loaded' ? ' (loaded)' : '';
        opt.textContent = `${m.id}${statusTag}`;
        select.appendChild(opt);
      }
      if (prev && [...select.options].some((o) => o.value === prev)) {
        select.value = prev;
      }
    } else {
      pill.className = 'status-pill offline';
      txt.textContent = 'Offline';
      startBtn.hidden = false;
      const fallback = state.settings?.defaultModel || 'swift-1.5-qwen3.8-27b-48k';
      if (select.options.length === 0) {
        const opt = document.createElement('option');
        opt.value = fallback;
        opt.textContent = fallback;
        select.appendChild(opt);
      }
    }
    updateActiveModelLabels();
  } catch {
    // Ignore transient poll errors
  }
}

// --- Local Models & Hugging Face Hub ---

function renderHardwareBar(hw) {
  const bar = el('hw-summary-bar');
  if (!hw) return;
  bar.innerHTML = `
    <span><strong>${escapeHtml(hw.gpuName)}</strong>: ${hw.vramTotalGiB} GiB VRAM</span>
    <span><strong>RAM</strong>: ${hw.ramTotalGiB} GiB (${hw.cpuCores} threads)</span>
    <span><strong>Disk Free</strong>: ${hw.diskFreeGiB} GiB</span>
  `;
}

function renderDownloadsList(downloads) {
  state.downloads = downloads || [];
  const sec = el('downloads-section');
  const list = el('downloads-list');
  const visible = state.downloads.filter(
    (d) => d.status === 'downloading' || (d.finishedAt && Date.now() - d.finishedAt < 60000)
  );
  sec.hidden = visible.length === 0;
  list.innerHTML = '';

  for (const job of visible) {
    const card = document.createElement('div');
    card.className = 'item-card';
    const speedMb = job.speedBps ? `${(job.speedBps / (1024 * 1024)).toFixed(2)} MB/s` : '';
    const progressText =
      job.totalBytes > 0
        ? `${formatBytes(job.bytesDownloaded)} / ${formatBytes(job.totalBytes)} (${job.percent}%)`
        : formatBytes(job.bytesDownloaded);

    const statusBadgeClass =
      job.status === 'completed' ? 'ok' : job.status === 'error' || job.status === 'cancelled' ? 'err' : 'warn';

    card.innerHTML = `
      <div class="item-card-top">
        <div class="row-gap">
          <strong>${escapeHtml(job.currentFileLabel || job.filename)}</strong>
          <span class="badge ${statusBadgeClass}">${escapeHtml(job.status)}</span>
        </div>
        ${
          job.status === 'downloading'
            ? '<button type="button" class="btn-danger-outline btn-xs cancel-dl-btn">Cancel</button>'
            : ''
        }
      </div>
      <div class="hint">${escapeHtml(job.stage)} · ${escapeHtml(progressText)} ${speedMb ? `· ${escapeHtml(speedMb)}` : ''}</div>
      <div class="progress-track"><div class="progress-fill" style="width:${Number(job.percent) || 0}%"></div></div>
      ${job.error ? `<div class="error-text">${escapeHtml(job.error)}</div>` : ''}
    `;

    const cancelBtn = card.querySelector('.cancel-dl-btn');
    if (cancelBtn) {
      cancelBtn.onclick = async () => {
        await api(`/api/models/downloads/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
        await refreshDownloads();
      };
    }
    list.appendChild(card);
  }

  const anyActive = state.downloads.some((d) => d.status === 'downloading');
  if (anyActive && !state.downloadPollTimer) {
    state.downloadPollTimer = setInterval(refreshDownloads, 1200);
  } else if (!anyActive && state.downloadPollTimer) {
    clearInterval(state.downloadPollTimer);
    state.downloadPollTimer = null;
    refreshLocalModels();
    refreshLlamaStatus();
    api('/api/settings').then((s) => {
      state.settings = s;
      populateSettingsForm(s);
    }).catch(() => {});
  }
}

async function refreshDownloads() {
  try {
    const data = await api('/api/models/downloads');
    renderDownloadsList(data.downloads || []);
  } catch {
    // Ignore transient poll errors
  }
}

function renderLocalModels(data) {
  state.localInventory = data;
  renderHardwareBar(data.hardware);
  renderDownloadsList(data.downloads || []);

  const models = data.models || [];
  el('badge-models').textContent = String(models.filter((m) => !m.isOrphanMmproj).length);

  const list = el('local-models-list');
  list.innerHTML = '';
  if (models.length === 0) {
    list.innerHTML = '<div class="empty-state">No GGUF models found in /home/james/llama.cpp/models. Search Hugging Face below to install one.</div>';
    return;
  }

  for (const m of models) {
    const card = document.createElement('div');
    card.className = `item-card ${m.isLoaded ? 'recommended' : ''}`;

    const badges = [];
    if (m.isLoaded) badges.push('<span class="badge ok">Loaded</span>');
    if (m.isStartup) badges.push('<span class="badge ok">Startup Default</span>');
    if (m.hasVision) badges.push('<span class="badge">Vision (mmproj)</span>');
    if (m.isOrphanMmproj) badges.push('<span class="badge warn">Unused mmproj</span>');
    if (m.isDownloading) badges.push('<span class="badge warn">Downloading</span>');

    const presetsHtml = (m.presets || [])
      .map((p) => {
        const ctxLabel = p.ctx ? `${Math.round(p.ctx / 1024)}k` : '';
        const extra = [ctxLabel, p.specType, p.fit ? '--fit' : ''].filter(Boolean).join(' · ');
        return `<span class="badge ${p.loaded ? 'ok' : ''}">${escapeHtml(p.id)}${extra ? ` (${escapeHtml(extra)})` : ''}</span>`;
      })
      .join(' ');

    const mmprojText = (m.mmproj || []).map((mm) => `${mm.filename} (${formatBytes(mm.sizeBytes)})`).join(', ');

    card.innerHTML = `
      <div class="item-card-top">
        <div class="row-gap">
          <strong>${escapeHtml(m.filename)}</strong>
          <span class="badge">${formatBytes(m.totalSizeBytes)}</span>
          ${badges.join('')}
        </div>
        <div class="row-gap">
          ${
            !m.isOrphanMmproj && m.presets?.[0] && !m.isLoaded
              ? `<button type="button" class="btn-ghost btn-xs load-model-btn">Load</button>`
              : ''
          }
          ${
            !m.isOrphanMmproj
              ? `<button type="button" class="btn-ghost btn-xs optimise-model-btn" title="Generate optimal presets for your GPU &amp; set as default">Optimise &amp; Set Default</button>`
              : ''
          }
          <button type="button" class="btn-danger-outline btn-xs delete-model-btn">Remove Model</button>
        </div>
      </div>
      ${presetsHtml ? `<div class="row-gap">${presetsHtml}</div>` : '<div class="hint">No presets in model-configs.ini yet.</div>'}
      ${mmprojText ? `<div class="item-card-sub">Vision projector: ${escapeHtml(mmprojText)}</div>` : ''}
    `;

    const loadBtn = card.querySelector('.load-model-btn');
    if (loadBtn) {
      loadBtn.onclick = async () => {
        loadBtn.disabled = true;
        loadBtn.textContent = 'Loading...';
        try {
          const targetId = m.presets[0].id;
          await api('/api/llama/load', { method: 'POST', body: JSON.stringify({ model: targetId }) });
          el('model-select').value = targetId;
          await refreshLlamaStatus();
          await refreshLocalModels();
        } catch (err) {
          alert(`Failed to load preset: ${err.message}`);
          loadBtn.disabled = false;
          loadBtn.textContent = 'Load';
        }
      };
    }

    const optBtn = card.querySelector('.optimise-model-btn');
    if (optBtn) {
      optBtn.onclick = async () => {
        optBtn.disabled = true;
        optBtn.textContent = 'Optimising...';
        try {
          const res = await api('/api/models/local/optimise', {
            method: 'POST',
            body: JSON.stringify({
              filename: m.filename,
              sizeBytes: m.sizeBytes,
              mmprojFilename: m.mmproj?.[0]?.filename || null,
              mmprojBytes: m.mmproj?.[0]?.sizeBytes || 0,
              setAsDefault: true,
              restartServer: true,
            }),
          });
          state.settings = await api('/api/settings');
          populateSettingsForm(state.settings);
          setTimeout(refreshLlamaStatus, 2500);
          await refreshLocalModels();
          alert(`Configured ${res.optimisation.primaryPresetId} (${res.optimisation.fit.label}) and restarted llama-server.`);
        } catch (err) {
          alert(`Optimisation failed: ${err.message}`);
        } finally {
          optBtn.disabled = false;
          optBtn.textContent = 'Optimise & Set Default';
        }
      };
    }

    const delBtn = card.querySelector('.delete-model-btn');
    delBtn.onclick = async () => {
      const extraMm = m.mmproj?.length ? ` + ${m.mmproj.map((x) => x.filename).join(', ')}` : '';
      const presetNames = m.presets?.map((p) => p.id).join(', ') || 'none';
      const ok = confirm(
        `Fully remove ${m.filename}${extraMm}?\n\nThis will:\n• Stop llama-server if loaded\n• Delete the model file(s) (${formatBytes(m.totalSizeBytes)})\n• Remove presets (${presetNames}) from model-configs.ini`
      );
      if (!ok) return;
      delBtn.disabled = true;
      delBtn.textContent = 'Removing...';
      try {
        const res = await api(`/api/models/local/${encodeURIComponent(m.filename)}`, {
          method: 'DELETE',
        });
        state.settings = await api('/api/settings');
        populateSettingsForm(state.settings);
        await refreshLocalModels();
        setTimeout(refreshLlamaStatus, 1500);
        if (res.nextDefaultPreset) {
          el('model-select').value = res.nextDefaultPreset;
        }
      } catch (err) {
        alert(`Failed to remove model: ${err.message}`);
      } finally {
        delBtn.disabled = false;
        delBtn.textContent = 'Remove Model';
      }
    };

    list.appendChild(card);
  }
}

async function refreshLocalModels() {
  try {
    const data = await api('/api/models/local');
    renderLocalModels(data);
  } catch (err) {
    el('local-models-list').innerHTML = `<div class="error-text">${escapeHtml(err.message)}</div>`;
  }
}

async function searchHuggingFace(query) {
  const q = String(query || '').trim();
  if (!q) return;
  const status = el('hf-status-msg');
  const resultsList = el('hf-results-list');
  el('hf-repo-detail').hidden = true;
  resultsList.innerHTML = '';
  status.hidden = false;
  status.textContent = `Searching Hugging Face for "${q}"...`;

  try {
    const data = await api(`/api/models/hf/search?q=${encodeURIComponent(q)}`);
    const results = data.results || [];
    if (results.length === 0) {
      status.textContent = `No GGUF repositories found for "${q}". Try pasting an exact owner/repo ID.`;
      return;
    }
    status.hidden = true;
    for (const item of results) {
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="item-card-top">
          <div class="row-gap">
            <strong>${escapeHtml(item.id)}</strong>
            ${item.pipelineTag ? `<span class="badge">${escapeHtml(item.pipelineTag)}</span>` : ''}
          </div>
          <div class="row-gap">
            <span class="hint">↓ ${item.downloads.toLocaleString()} · ♥ ${item.likes.toLocaleString()}</span>
            <button type="button" class="btn-primary btn-xs inspect-repo-btn">Inspect Files</button>
          </div>
        </div>
      `;
      card.querySelector('.inspect-repo-btn').onclick = () => inspectHfRepo(item.id);
      resultsList.appendChild(card);
    }
  } catch (err) {
    status.textContent = `Search failed: ${err.message}`;
  }
}

async function inspectHfRepo(repoId) {
  const status = el('hf-status-msg');
  const detail = el('hf-repo-detail');
  const resultsList = el('hf-results-list');
  status.hidden = false;
  status.textContent = `Inspecting ${repoId} files and hardware fit...`;

  try {
    const repo = await api(`/api/models/hf/repo?id=${encodeURIComponent(repoId)}`);
    state.inspectedRepo = repo;
    status.hidden = true;
    resultsList.hidden = true;
    detail.hidden = false;

    el('hf-repo-title').textContent = repo.id;
    el('hf-repo-meta').textContent = `${repo.files.length} GGUF quants · ↓ ${(repo.downloads || 0).toLocaleString()} · ♥ ${(repo.likes || 0).toLocaleString()}`;

    const mmWrap = el('hf-mmproj-wrap');
    if (repo.bestMmproj) {
      mmWrap.hidden = false;
      el('hf-mmproj-label').textContent = `Include vision projector (${repo.bestMmproj.filename} · ${formatBytes(repo.bestMmproj.sizeBytes)})`;
    } else {
      mmWrap.hidden = true;
    }

    const banner = el('hf-optimisation-banner');
    if (repo.optimisation) {
      const opt = repo.optimisation;
      banner.hidden = false;
      banner.innerHTML = `
        <div><strong>Auto-Optimised Setup Plan:</strong> Preset <code>${escapeHtml(opt.primaryPresetId)}</code> · <strong>${escapeHtml(opt.fit.label)}</strong>${opt.hasMtp ? ' · <code>draft-mtp</code> speculative decoding' : ''}</div>
        <div class="hint">Family: ${escapeHtml(opt.sampler.family)} · Sampler: temp=${opt.sampler.temp}, top-p=${opt.sampler.topP}, top-k=${opt.sampler.topK}, min-p=${opt.sampler.minP}, thinking=${escapeHtml(opt.sampler.reasoningEffort)}${opt.presetRefMatched ? ` · Matched preset reference (${escapeHtml(opt.presetRefMatched)})` : ''}</div>
      `;
    } else {
      banner.hidden = true;
    }

    const filesList = el('hf-files-list');
    filesList.innerHTML = '';
    if (repo.files.length === 0) {
      filesList.innerHTML = '<div class="empty-state">No single-file GGUF quants found in this repository.</div>';
      return;
    }

    for (const f of repo.files) {
      const card = document.createElement('div');
      card.className = `item-card ${f.isRecommended ? 'recommended' : ''}`;
      const fitBadgeClass =
        f.fit.tier === 'optimal' ? 'ok' : f.fit.tier === 'too_large' ? 'err' : 'warn';

      card.innerHTML = `
        <div class="item-card-top">
          <div class="row-gap">
            <strong>${escapeHtml(f.filename)}</strong>
            <span class="badge">${escapeHtml(f.quant)}</span>
            <span class="badge">${formatBytes(f.sizeBytes)}</span>
            ${f.hasMtp ? '<span class="badge ok">MTP</span>' : ''}
            ${f.isRecommended ? '<span class="badge ok">Best Fit</span>' : ''}
            <span class="badge ${fitBadgeClass}">${escapeHtml(f.fit.label)}</span>
          </div>
          <button type="button" class="btn-primary btn-xs dl-file-btn" ${!f.fit.diskOk ? 'disabled' : ''}>
            Download &amp; Optimise
          </button>
        </div>
      `;

      card.querySelector('.dl-file-btn').onclick = async () => {
        const setAsDefault = el('hf-opt-default').checked;
        const includeMmproj = Boolean(repo.bestMmproj && el('hf-opt-mmproj').checked);
        try {
          await api('/api/models/download', {
            method: 'POST',
            body: JSON.stringify({
              repoId: repo.id,
              rfilename: f.rfilename,
              sizeBytes: f.sizeBytes,
              mmprojRfilename: includeMmproj ? repo.bestMmproj.rfilename : null,
              mmprojSizeBytes: includeMmproj ? repo.bestMmproj.sizeBytes : 0,
              setAsDefault,
              autoOptimise: true,
            }),
          });
          await refreshDownloads();
          detail.hidden = true;
          resultsList.hidden = false;
          el('downloads-section').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
          alert(`Download failed to start: ${err.message}`);
        }
      };

      filesList.appendChild(card);
    }
  } catch (err) {
    status.hidden = false;
    status.textContent = `Could not inspect repo: ${err.message}`;
  }
}

// --- Workspace, MCP, Skills ---

async function refreshWorkspaceTree() {
  const data = await api('/api/workspace/files');
  el('workspace-root-label').textContent = data.root;
  const tree = el('workspace-tree');
  tree.innerHTML = '';
  for (const item of data.files) {
    const row = document.createElement('div');
    row.className = 'tree-row';
    const icon = item.type === 'dir' ? '📁' : '📄';
    row.innerHTML = `<span>${icon} ${escapeHtml(item.path)}</span><span class="mono-dim">${item.type === 'file' ? `${item.size} B` : ''}</span>`;
    if (item.type === 'file') {
      row.onclick = async () => {
        const fileData = await api(`/api/workspace/file?path=${encodeURIComponent(item.path)}`);
        const preview = el('workspace-file-preview');
        preview.hidden = false;
        preview.textContent = fileData.rawContent;
      };
    }
    tree.appendChild(row);
  }
}

async function refreshMcp() {
  const data = await api('/api/mcp');
  state.mcpServers = data.servers || [];
  state.mcpRaw = data.raw || { mcpServers: {} };
  const connectedCount = state.mcpServers.filter((s) => s.status === 'connected').length;
  const failedEnabledCount = state.mcpServers.filter((s) => s.enabled && s.status !== 'connected').length;
  el('badge-mcp').textContent = `${connectedCount}/${state.mcpServers.length}`;
  const reconnectAllBtn = el('mcp-reconnect-all-btn');
  if (reconnectAllBtn) reconnectAllBtn.hidden = failedEnabledCount === 0;
  el('mcp-raw-json').value = JSON.stringify(state.mcpRaw, null, 2);

  const list = el('mcp-list');
  list.innerHTML = '';
  for (const srv of state.mcpServers) {
    const card = document.createElement('div');
    card.className = 'item-card';

    const statusClass = srv.status === 'connected' ? 'ok' : srv.status === 'error' ? 'err' : '';
    const cmdLine = srv.url || `${srv.command} ${(srv.args || []).join(' ')}`;
    const descHtml = srv.description
      ? `<div class="item-card-desc">${escapeHtml(srv.description)}</div>`
      : '';

    card.innerHTML = `
      <div class="item-card-top">
        <div class="row-gap">
          <strong>${escapeHtml(srv.name)}</strong>
          <span class="badge ${statusClass}">${escapeHtml(srv.status)} (${srv.tools.length} tools)</span>
        </div>
        <div class="row-gap">
          <label class="checkbox-row">
            <input type="checkbox" ${srv.enabled ? 'checked' : ''} />
            <span>Enabled</span>
          </label>
          ${srv.enabled ? '<button type="button" class="btn-ghost btn-xs reconnect-btn">Reconnect</button>' : ''}
          <button type="button" class="btn-danger-outline btn-xs del-btn">Delete</button>
        </div>
      </div>
      ${descHtml}
      <div class="item-card-sub">${escapeHtml(cmdLine)}</div>
      ${srv.error ? `<div class="error-text">${escapeHtml(srv.error)}</div>` : ''}
    `;

    if (srv.tools.length > 0) {
      const toolsDet = document.createElement('details');
      toolsDet.innerHTML = `<summary class="hint">Tools (${srv.tools.length})</summary><div class="mono-dim">${srv.tools.map((t) => escapeHtml(t.name)).join(', ')}</div>`;
      card.appendChild(toolsDet);
    }

    card.querySelector('input[type="checkbox"]').onchange = async (e) => {
      e.target.disabled = true;
      try {
        await api('/api/mcp/toggle', {
          method: 'POST',
          body: JSON.stringify({ name: srv.name, enabled: e.target.checked }),
        });
      } catch (err) {
        alert(err.message);
      }
      await refreshMcp();
    };

    const reconnectBtn = card.querySelector('.reconnect-btn');
    if (reconnectBtn) {
      reconnectBtn.onclick = async () => {
        reconnectBtn.disabled = true;
        reconnectBtn.textContent = 'Connecting...';
        try {
          await api('/api/mcp/reconnect', {
            method: 'POST',
            body: JSON.stringify({ name: srv.name }),
          });
        } catch (err) {
          alert(err.message);
        }
        await refreshMcp();
      };
    }

    card.querySelector('.del-btn').onclick = async () => {
      await api(`/api/mcp/server/${encodeURIComponent(srv.name)}`, { method: 'DELETE' });
      await refreshMcp();
    };

    list.appendChild(card);
  }
}

function renderActiveSkillPills() {
  const bar = el('active-skills-bar');
  bar.innerHTML = '';
  const count = state.selectedSkillIds.size;
  const skillsLabel = el('composer-skills-label');
  if (skillsLabel) skillsLabel.textContent = count > 0 ? `Skills (${count})` : 'Skills';

  bar.hidden = count === 0;
  if (count === 0) return;

  for (const skill of state.skills) {
    if (!state.selectedSkillIds.has(skill.id)) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'skill-pill';
    btn.title = `Click to remove /${skill.id}`;
    btn.textContent = `✓ /${skill.id} ×`;
    btn.onclick = () => {
      state.selectedSkillIds.delete(skill.id);
      renderActiveSkillPills();
      renderSkillsList();
    };
    bar.appendChild(btn);
  }
}

function renderSkillsList() {
  const list = el('skills-list');
  if (!list) return;
  list.innerHTML = '';
  const q = state.skillSearch.trim().toLowerCase();
  const filtered = state.skills.filter((s) => {
    if (state.skillFilterSource !== 'all' && s.source !== state.skillFilterSource) return false;
    if (!q) return true;
    return (
      s.id.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      (s.description || '').toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    list.innerHTML = '<div class="hint">No matching skills.</div>';
    return;
  }

  for (const skill of filtered) {
    const active = state.selectedSkillIds.has(skill.id);
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <div class="item-card-top">
        <div class="row-gap">
          <strong>/${escapeHtml(skill.id)}</strong>
          <span class="badge">${escapeHtml(skill.source || 'custom')}</span>
        </div>
        <div class="row-gap">
          <button type="button" class="btn-ghost btn-xs toggle-use-btn ${active ? 'active' : ''}">${active ? '✓ Active' : '+ Use'}</button>
          <button type="button" class="btn-ghost btn-xs edit-btn">Edit</button>
          <button type="button" class="btn-ghost btn-xs del-btn">Delete</button>
        </div>
      </div>
      <div class="hint">${escapeHtml(skill.description || skill.name)}</div>
    `;
    card.querySelector('.toggle-use-btn').onclick = () => {
      if (state.selectedSkillIds.has(skill.id)) state.selectedSkillIds.delete(skill.id);
      else state.selectedSkillIds.add(skill.id);
      renderActiveSkillPills();
      renderSkillsList();
    };
    card.querySelector('.edit-btn').onclick = () => {
      el('skill-editor-form').hidden = false;
      el('skill-id').value = skill.id;
      el('skill-name').value = skill.name;
      el('skill-desc').value = skill.description || '';
      el('skill-body').value = skill.body || '';
    };
    const reconnectBtn = card.querySelector('.reconnect-btn');
    if (reconnectBtn) {
      reconnectBtn.onclick = async () => {
        reconnectBtn.disabled = true;
        reconnectBtn.textContent = 'Connecting...';
        try {
          await api('/api/mcp/reconnect', {
            method: 'POST',
            body: JSON.stringify({ name: srv.name }),
          });
        } catch (err) {
          alert(err.message);
        }
        await refreshMcp();
      };
    }

    card.querySelector('.del-btn').onclick = async () => {
      await api(`/api/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE' });
      state.selectedSkillIds.delete(skill.id);
      await refreshSkills();
    };
    list.appendChild(card);
  }
}

function updateSlashMenu() {
  const input = el('prompt-input');
  const menu = el('slash-menu');
  const val = input.value;
  const match = val.slice(0, input.selectionStart).match(/(?:^|\s)\/([a-zA-Z0-9_-]*)$/);
  if (!match) {
    menu.hidden = true;
    return;
  }
  const needle = match[1].toLowerCase();
  const builtinCommands = [
    {
      id: 'compact',
      name: 'compact',
      description: 'Summarise older chat history to free up context',
      source: 'built-in',
    },
  ];
  const matches = [...builtinCommands, ...state.skills]
    .filter((s) => s.id.toLowerCase().includes(needle) || s.name.toLowerCase().includes(needle))
    .slice(0, 10);
  if (matches.length === 0) {
    menu.hidden = true;
    return;
  }
  menu.innerHTML = '';
  for (const s of matches) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'slash-item';
    item.innerHTML = `<strong>/${escapeHtml(s.id)}</strong><span class="slash-item-desc">${escapeHtml(s.description || s.name)}</span><span class="badge">${escapeHtml(s.source || 'custom')}</span>`;
    item.onclick = () => {
      const before = val.slice(0, input.selectionStart).replace(/\/[a-zA-Z0-9_-]*$/, `/${s.id} `);
      const after = val.slice(input.selectionStart);
      input.value = before + after;
      menu.hidden = true;
      input.focus();
    };
    menu.appendChild(item);
  }
  menu.hidden = false;
}

async function refreshSkills() {
  const data = await api('/api/skills');
  state.skills = data.skills || [];
  el('badge-skills').textContent = String(state.skills.length);
  renderActiveSkillPills();
  renderSkillsList();
}

function renderPendingImages() {
  const bar = el('image-preview-bar');
  bar.innerHTML = '';
  bar.hidden = state.pendingImages.length === 0;
  state.pendingImages.forEach((src, i) => {
    const box = document.createElement('div');
    box.className = 'image-thumb';
    box.innerHTML = `<img src="${src}" /><button title="Remove">×</button>`;
    box.querySelector('button').onclick = () => {
      state.pendingImages.splice(i, 1);
      renderPendingImages();
    };
    bar.appendChild(box);
  });
}

function populateSettingsForm(settings) {
  if (!settings) return;
  const effort = settings.enableThinking === false ? 'off' : (settings.reasoningEffort || 'medium');
  el('toggle-workspace-tools').checked = settings.enableWorkspaceTools;
  el('thinking-level-select').value = effort;
  el('toggle-artifacts').checked = settings.enableArtifacts;
  el('set-workspace').value = settings.workspaceRoot;
  el('set-llama-url').value = settings.llamaServerUrl;
  el('set-system-prompt').value = settings.systemPrompt;
  el('set-temp').value = settings.temperature ?? 1.0;
  el('set-top-p').value = settings.topP ?? 0.95;
  el('set-top-k').value = settings.topK ?? 20;
  el('set-min-p').value = settings.minP ?? 0.0;
  el('set-max-tokens').value = settings.maxTokens ?? -1;
  el('set-reasoning-effort').value = effort;
  el('set-shell-tool').checked = settings.enableShellTool;
  el('badge-workspace').textContent = settings.workspaceRoot.split('/').pop() || 'Work';
  updateControlsSummary();
  updateActiveModelLabels();
}

// --- Chat Compaction & Sending ---

async function compactCurrentChat() {
  if (!state.currentChat || state.isCompacting || state.abortController) return;
  const cleanMsgs = (state.currentChat.messages || []).filter((m) => !m._streaming);
  if (cleanMsgs.length === 0) return;

  state.isCompacting = true;
  updateChatContextMeta();
  try {
    const model = el('model-select').value || state.currentChat.model || state.settings.defaultModel;
    const res = await api('/api/chat/compact', {
      method: 'POST',
      body: JSON.stringify({
        model,
        messages: cleanMsgs,
        keepRecent: 2,
      }),
    });
    state.compactUndo = {
      chatId: state.currentChat.id,
      messages: cleanMsgs,
    };
    state.currentChat.messages = res.messages;
    renderMessages();
    await saveCurrentChat();
  } catch (err) {
    alert(`Compaction failed: ${err.message}`);
  } finally {
    state.isCompacting = false;
    updateChatContextMeta();
  }
}

async function undoLastCompact() {
  if (!state.compactUndo || state.compactUndo.chatId !== state.currentChat?.id) return;
  state.currentChat.messages = state.compactUndo.messages;
  state.compactUndo = null;
  renderMessages();
  await saveCurrentChat().catch(() => {});
}

async function sendPrompt(overrideText) {
  const input = el('prompt-input');
  const text = (overrideText ?? input.value).trim();
  if (!text && state.pendingImages.length === 0) return;

  if (!overrideText) {
    input.value = '';
    input.style.height = 'auto';
  }

  if (text.toLowerCase() === '/compact' && state.pendingImages.length === 0) {
    await compactCurrentChat();
    return;
  }

  const userMsg = {
    role: 'user',
    content: text,
    images: [...state.pendingImages],
  };
  state.pendingImages = [];
  renderPendingImages();

  if (state.currentChat.messages.length === 0 && text) {
    state.currentChat.title = text.slice(0, 48);
  }
  state.currentChat.model = el('model-select').value;
  state.currentChat.messages.push(userMsg);

  const assistantMsg = {
    role: 'assistant',
    content: '',
    reasoning: '',
    toolEvents: [],
    speedText: '',
    _streaming: true,
  };
  state.currentChat.messages.push(assistantMsg);
  renderMessages();

  el('send-btn').hidden = true;
  el('stop-btn').hidden = false;
  state.abortController = new AbortController();

  const updateLiveAssistant = () => {
    const container = el('messages');
    const lastNode = container.lastElementChild;
    const fresh = createMessageElement(assistantMsg);
    if (lastNode) container.replaceChild(fresh, lastNode);
    else container.appendChild(fresh);
    el('messages-container').scrollTop = el('messages-container').scrollHeight;
  };

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: state.abortController.signal,
      body: JSON.stringify({
        model: state.currentChat.model,
        chatId: state.currentChat.id,
        folderId: state.currentChat.folderId || null,
        messages: state.currentChat.messages.slice(0, -1),
        skillIds: Array.from(state.selectedSkillIds),
      }),
    });

    if (!res.ok) throw new Error(`Request failed (${res.status})`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sep;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const lines = block.split('\n');
        let evName = 'message';
        let dataRaw = '';
        for (const l of lines) {
          if (l.startsWith('event:')) evName = l.slice(6).trim();
          if (l.startsWith('data:')) dataRaw += l.slice(5).trim();
        }
        if (!dataRaw) continue;
        const payload = JSON.parse(dataRaw);

        if (evName === 'delta_reasoning') {
          assistantMsg.reasoning += payload.text;
          updateLiveAssistant();
        } else if (evName === 'delta_content') {
          assistantMsg.content += payload.text;
          updateLiveAssistant();
        } else if (evName === 'tool_call_progress') {
          const kb = (Number(payload.bytes || 0) / 1024).toFixed(1);
          const existing = assistantMsg.toolEvents.find((t) => t.id === payload.id);
          if (existing) {
            existing.name = payload.name || existing.name;
            existing.status = `generating… (${kb} KB)`;
          } else {
            assistantMsg.toolEvents.push({
              id: payload.id,
              name: payload.name || 'tool',
              args: null,
              status: `generating… (${kb} KB)`,
              result: '',
            });
          }
          updateLiveAssistant();
        } else if (evName === 'tool_call_start') {
          const existing = assistantMsg.toolEvents.find((t) => t.id === payload.id);
          if (existing) {
            existing.name = payload.name;
            existing.args = payload.args;
            existing.status = 'running...';
          } else {
            assistantMsg.toolEvents.push({
              id: payload.id,
              name: payload.name,
              args: payload.args,
              status: 'running...',
              result: '',
            });
          }
          updateLiveAssistant();
        } else if (evName === 'tool_call_result') {
          const item = assistantMsg.toolEvents.find((t) => t.id === payload.id);
          if (item) {
            item.status = payload.isError ? 'error' : 'done';
            item.isError = payload.isError;
            item.result = payload.result;
          }
          updateLiveAssistant();
        } else if (evName === 'file_changed') {
          refreshWorkspaceTree().catch(() => {});
          refreshWorkspaceArtifacts().then(() => renderArtifactPanel()).catch(() => {});
        } else if (evName === 'folder_memory_updated') {
          refreshChatList().catch(() => {});
        } else if (evName === 'timings') {
          if (payload.predicted_per_second) {
            assistantMsg.speedText = `${payload.predicted_per_second.toFixed(1)} tok/s · ${payload.predicted_n || 0} tokens`;
          }
        } else if (evName === 'error') {
          assistantMsg.content += `\n\n> **Error:** ${payload.message}`;
          updateLiveAssistant();
        }
      }
    }

    delete assistantMsg._streaming;
    updateLiveAssistant();
    const arts = extractArtifactsFromText(assistantMsg.content);
    if (arts.length > 0) registerArtifacts(arts);
    await saveCurrentChat();
    await refreshLlamaStatus();
  } catch (err) {
    delete assistantMsg._streaming;
    if (err.name !== 'AbortError') {
      assistantMsg.content += `\n\n> **Error:** ${err.message}`;
    }
    updateLiveAssistant();
    await saveCurrentChat().catch(() => {});
  } finally {
    delete assistantMsg._streaming;
    el('send-btn').hidden = false;
    el('stop-btn').hidden = true;
    state.abortController = null;
    updateChatContextMeta();
  }
}

// --- Bootstrap ---

async function init() {
  state.settings = await api('/api/settings');
  populateSettingsForm(state.settings);

  await Promise.all([
    refreshLlamaStatus(),
    refreshChatList(),
    refreshSkills(),
    refreshMcp(),
    refreshWorkspaceArtifacts(),
    refreshLocalModels(),
  ]);
  newChat();
  setInterval(refreshLlamaStatus, 8000);

  // Navigation
  el('new-chat-btn').onclick = () => newChat(state.currentChat?.folderId || null);
  el('new-folder-btn').onclick = createFolder;
  el('compact-chat-btn').onclick = compactCurrentChat;
  el('compact-undo-btn').onclick = undoLastCompact;
  el('toggle-sidebar-btn').onclick = () => el('sidebar').classList.toggle('collapsed');
  el('toggle-right-panel-btn').onclick = () => {
    const panel = el('right-panel');
    if (panel.classList.contains('hidden')) openRightPanel('artifact');
    else panel.classList.add('hidden');
  };
  el('close-panel-btn').onclick = () => el('right-panel').classList.add('hidden');

  el('open-workspace-btn').onclick = () => openRightPanel('workspace');
  el('open-models-nav-btn').onclick = () => openSettingsModal('models');
  el('open-models-btn').onclick = () => openSettingsModal('models');
  el('open-settings-btn').onclick = () => openSettingsModal('general');
  el('close-settings-btn').onclick = closeSettingsModal;
  el('settings-modal').onclick = (e) => {
    if (e.target === el('settings-modal')) closeSettingsModal();
  };
  el('close-folder-memory-btn').onclick = closeFolderMemoryModal;
  el('folder-memory-modal').onclick = (e) => {
    if (e.target === el('folder-memory-modal')) closeFolderMemoryModal();
  };
  el('folder-summarise-btn').onclick = summariseFolderMemory;
  el('folder-memory-save-btn').onclick = () => saveFolderMemory();
  el('folder-memory-clear-btn').onclick = () => {
    if (confirm('Clear saved project memory for this folder?')) {
      saveFolderMemory('');
    }
  };

  document.querySelectorAll('.modal-nav-btn').forEach((btn) => {
    btn.onclick = () => openSettingsModal(btn.dataset.settingsTab);
  });
  document.querySelectorAll('.panel-tab').forEach((tab) => {
    tab.onclick = () => openRightPanel(tab.dataset.tab);
  });

  // Model switching & llama-server control
  el('model-select').onchange = async (e) => {
    const chosen = e.target.value;
    updateActiveModelLabels();
    const match = state.models.find((m) => m.id === chosen);
    if (match && match.status?.value !== 'loaded') {
      el('llama-status-text').textContent = 'Loading...';
      try {
        await api('/api/llama/load', { method: 'POST', body: JSON.stringify({ model: chosen }) });
        await refreshLlamaStatus();
      } catch (err) {
        alert(`Could not load ${chosen}: ${err.message}`);
        await refreshLlamaStatus();
      }
    }
  };

  el('llama-start-btn').onclick = async () => {
    el('llama-status-text').textContent = 'Starting...';
    await api('/api/llama/control', { method: 'POST', body: JSON.stringify({ action: 'start' }) });
    setTimeout(refreshLlamaStatus, 3000);
  };

  // Composer Controls Popover
  el('controls-menu-btn').onclick = (e) => {
    e.stopPropagation();
    el('composer-controls-menu').hidden = !el('composer-controls-menu').hidden;
  };
  el('composer-controls-menu').onclick = (e) => e.stopPropagation();
  document.addEventListener('click', () => {
    el('composer-controls-menu').hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      el('composer-controls-menu').hidden = true;
      el('slash-menu').hidden = true;
      closeSettingsModal();
      closeFolderMemoryModal();
    }
  });

  el('composer-skills-btn').onclick = () => openSettingsModal('skills');
  el('popover-open-mcp-btn').onclick = () => openSettingsModal('mcp');
  el('popover-open-skills-btn').onclick = () => openSettingsModal('skills');
  el('popover-open-general-btn').onclick = () => openSettingsModal('general');

  el('thinking-level-select').onchange = async (e) => {
    const val = e.target.value;
    state.settings = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        reasoningEffort: val,
        enableThinking: val !== 'off',
      }),
    });
    el('set-reasoning-effort').value = val;
    updateControlsSummary();
  };

  for (const [id, key] of [
    ['toggle-workspace-tools', 'enableWorkspaceTools'],
    ['toggle-artifacts', 'enableArtifacts'],
  ]) {
    el(id).onchange = async (e) => {
      state.settings = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ [key]: e.target.checked }),
      });
      updateControlsSummary();
    };
  }

  document.querySelectorAll('.starter-card').forEach((card) => {
    card.onclick = () => sendPrompt(card.dataset.prompt);
  });

  const promptInput = el('prompt-input');
  promptInput.addEventListener('input', () => {
    promptInput.style.height = 'auto';
    promptInput.style.height = `${Math.min(promptInput.scrollHeight, 200)}px`;
    updateSlashMenu();
  });
  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      el('slash-menu').hidden = true;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      el('slash-menu').hidden = true;
      sendPrompt();
    }
  });

  el('send-btn').onclick = () => sendPrompt();
  el('stop-btn').onclick = () => state.abortController?.abort();

  el('image-input').onchange = async (e) => {
    for (const file of e.target.files || []) {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
      });
      state.pendingImages.push(dataUrl);
    }
    e.target.value = '';
    renderPendingImages();
  };

  // Hugging Face & Local Models controls
  el('refresh-local-models-btn').onclick = refreshLocalModels;
  el('hf-search-form').onsubmit = (e) => {
    e.preventDefault();
    el('hf-results-list').hidden = false;
    searchHuggingFace(el('hf-search-input').value);
  };
  document.querySelectorAll('[data-hf-q]').forEach((btn) => {
    btn.onclick = () => {
      el('hf-search-input').value = btn.dataset.hfQ;
      el('hf-results-list').hidden = false;
      searchHuggingFace(btn.dataset.hfQ);
    };
  });
  el('hf-repo-close-btn').onclick = () => {
    el('hf-repo-detail').hidden = true;
    el('hf-results-list').hidden = false;
  };

  // Artifact controls
  el('artifact-grid-btn').onclick = showArtifactGallery;
  el('artifact-back-btn').onclick = showArtifactGallery;
  el('artifact-detail-btn').onclick = () => {
    const all = getAllArtifacts();
    if (state.activeArtifactIdx >= 0 && state.activeArtifactIdx < all.length) {
      showArtifact(state.activeArtifactIdx);
    } else if (all.length > 0) {
      showArtifact(0);
    }
  };
  document.querySelectorAll('[data-art-mode]').forEach((btn) => {
    btn.onclick = () => {
      state.artifactMode = btn.dataset.artMode;
      document.querySelectorAll('[data-art-mode]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      showArtifact(state.activeArtifactIdx);
    };
  });
  el('artifact-copy-btn').onclick = async () => {
    const art = getAllArtifacts()[state.activeArtifactIdx];
    if (art) await navigator.clipboard.writeText(art.content);
  };
  el('artifact-save-btn').onclick = async () => {
    const art = getAllArtifacts()[state.activeArtifactIdx];
    if (!art) return;
    const extMap = { html: 'html', svg: 'svg', markdown: 'md', md: 'md', mermaid: 'mmd' };
    const defaultName = `${art.title.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}.${extMap[art.type] || 'txt'}`;
    const target = prompt('Save artifact into workspace as:', defaultName);
    if (!target) return;
    const saved = await api('/api/workspace/save-artifact', {
      method: 'POST',
      body: JSON.stringify({ path: target, content: art.content }),
    });
    alert(`Saved to ${saved.path}`);
    refreshWorkspaceTree().catch(() => {});
    refreshWorkspaceArtifacts().then(() => renderArtifactPanel());
  };

  // Workspace
  el('refresh-files-btn').onclick = refreshWorkspaceTree;

  // MCP
  const reconnectAllBtn = el('mcp-reconnect-all-btn');
  if (reconnectAllBtn) {
    reconnectAllBtn.onclick = async () => {
      reconnectAllBtn.disabled = true;
      reconnectAllBtn.textContent = 'Reconnecting...';
      try {
        await api('/api/mcp/reconnect', { method: 'POST', body: JSON.stringify({}) });
      } catch (err) {
        alert(`Failed to reconnect MCP servers: ${err.message}`);
      } finally {
        reconnectAllBtn.disabled = false;
        reconnectAllBtn.textContent = 'Reconnect Failed';
      }
      await refreshMcp();
    };
  }
  el('mcp-mode-ui-btn').onclick = () => {
    el('mcp-cards-view').hidden = false;
    el('mcp-json-view').hidden = true;
    el('mcp-mode-ui-btn').classList.add('active');
    el('mcp-mode-json-btn').classList.remove('active');
  };
  el('mcp-mode-json-btn').onclick = () => {
    el('mcp-cards-view').hidden = true;
    el('mcp-json-view').hidden = false;
    el('mcp-mode-json-btn').classList.add('active');
    el('mcp-mode-ui-btn').classList.remove('active');
  };
  el('mcp-add-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const name = el('mcp-name').value.trim();
      const description = el('mcp-desc').value.trim();
      const command = el('mcp-command').value.trim();
      const argsRaw = el('mcp-args').value.trim();
      const url = el('mcp-url').value.trim();
      const envRaw = el('mcp-env').value.trim();
      const config = { enabled: true };
      if (description) config.description = description;
      if (url) config.url = url;
      else {
        config.command = command;
        config.args = argsRaw ? argsRaw.split(/\s+/) : [];
        if (envRaw) config.env = JSON.parse(envRaw);
      }
      await api('/api/mcp/server', {
        method: 'POST',
        body: JSON.stringify({ name, config }),
      });
      e.target.reset();
      await refreshMcp();
    } catch (err) {
      alert(`Failed to add MCP server: ${err.message}`);
    }
  };
  el('mcp-save-raw-btn').onclick = async () => {
    try {
      const parsed = JSON.parse(el('mcp-raw-json').value);
      await api('/api/mcp/raw', { method: 'PUT', body: JSON.stringify(parsed) });
      await refreshMcp();
    } catch (err) {
      alert(`Failed to apply MCP JSON: ${err.message}`);
    }
  };

  // Skills
  el('skill-search-input').addEventListener('input', (e) => {
    state.skillSearch = e.target.value;
    renderSkillsList();
  });
  document.querySelectorAll('[data-skill-source]').forEach((btn) => {
    btn.onclick = () => {
      state.skillFilterSource = btn.dataset.skillSource;
      document.querySelectorAll('[data-skill-source]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      renderSkillsList();
    };
  });
  el('skill-new-btn').onclick = () => {
    el('skill-editor-form').hidden = false;
    el('skill-id').value = '';
    el('skill-name').value = '';
    el('skill-desc').value = '';
    el('skill-body').value = '';
  };
  el('skill-cancel-btn').onclick = () => {
    el('skill-editor-form').hidden = true;
  };
  el('skill-editor-form').onsubmit = async (e) => {
    e.preventDefault();
    await api('/api/skills', {
      method: 'POST',
      body: JSON.stringify({
        id: el('skill-id').value.trim(),
        name: el('skill-name').value.trim(),
        description: el('skill-desc').value.trim(),
        body: el('skill-body').value,
      }),
    });
    el('skill-editor-form').hidden = true;
    await refreshSkills();
  };

  // General Settings
  el('reset-sampler-btn').onclick = () => {
    el('set-temp').value = 1.0;
    el('set-top-p').value = 0.95;
    el('set-top-k').value = 20;
    el('set-min-p').value = 0.0;
    el('set-max-tokens').value = -1;
    el('set-reasoning-effort').value = 'xhigh';
  };
  el('settings-form').onsubmit = async (e) => {
    e.preventDefault();
    const effortVal = el('set-reasoning-effort').value;
    state.settings = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        workspaceRoot: el('set-workspace').value.trim(),
        llamaServerUrl: el('set-llama-url').value.trim().replace(/\/+$/, ''),
        systemPrompt: el('set-system-prompt').value,
        temperature: Number(el('set-temp').value),
        topP: Number(el('set-top-p').value),
        topK: Number(el('set-top-k').value),
        minP: Number(el('set-min-p').value),
        maxTokens: Number(el('set-max-tokens').value),
        reasoningEffort: effortVal,
        enableThinking: effortVal !== 'off',
        enableShellTool: el('set-shell-tool').checked,
      }),
    });
    populateSettingsForm(state.settings);
    el('settings-saved-msg').hidden = false;
    setTimeout(() => (el('settings-saved-msg').hidden = true), 2000);
  };
}

init();
