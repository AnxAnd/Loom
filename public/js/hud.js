import { api, el, escapeHtml, state } from './api.js';
import { extractArtifactsFromText } from './artifacts.js';
import { focusNodeInView } from './canvas.js';
import {
  openDrawer,
  openFolderMemoryModal,
  populateSettingsForm,
  refreshChatList,
  refreshWorkspaceTree,
} from './drawers.js';
import {
  addTurnNodes,
  extractTouchedFilesFromToolEvents,
  getEffectiveContextParentId,
  getNextNodeIndex,
  resolveAncestorChainIds,
  resolveAncestorMessages,
  upsertSidecarNodes,
} from './graph.js';
import { clearFilePreviewCache, openFullscreenArtifact, renderCanvasNodes, selectNode, updateSingleNode } from './nodes.js';

export async function saveCurrentGraph() {
  if (!state.graph) return;
  await api(`/api/chats/${state.graph.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.graph),
  });
  await refreshChatList();
}

export function updateActiveModelLabels() {
  const activeModel = el('model-select')?.value || state.settings?.defaultModel || 'Local AI';
  const input = el('prompt-input');
  if (input) {
    input.placeholder = `Message ${activeModel}...`;
  }
}

export function updateControlsSummary() {
  const effort = el('thinking-level-select')?.value || 'medium';
  const effortLabel = effort === 'off' ? 'OFF' : effort.toUpperCase();
  const summaryEl = el('controls-summary-text');
  if (summaryEl) summaryEl.textContent = `Thinking: ${effortLabel}`;
}

export function updateBranchIndicator() {
  const textEl = el('branch-indicator-text');
  const clearBtn = el('clear-branch-btn');
  const folderPill = el('folder-context-pill');
  const compactBtn = el('popover-compact-btn');
  const undoBtn = el('popover-undo-compact-btn');

  if (textEl) {
    const activeId = state.graph?.activeNodeId;
    const node = activeId ? state.graph?.nodes?.[activeId] : null;
    if (node) {
      const idx = String(node.index || 1).padStart(2, '0');
      const effId = getEffectiveContextParentId(state.graph, activeId);
      const effNode = effId ? state.graph?.nodes?.[effId] : node;
      const chainLen = resolveAncestorMessages(state.graph, effId || activeId).length;
      textEl.textContent = `Branch: [${idx} · ${node.type}] (${chainLen} ctx msgs)`;
      if (effNode && effNode.id !== node.id) {
        textEl.title = `Context resolves from ancestor [${String(effNode.index).padStart(2, '0')} · ${effNode.type}]`;
      } else {
        textEl.title = 'Click New Root to start an independent root branch';
      }
      if (clearBtn) clearBtn.hidden = false;
    } else {
      textEl.textContent = 'New Root';
      textEl.title = 'Prompt will start a fresh root branch on the canvas';
      if (clearBtn) clearBtn.hidden = true;
    }
  }

  if (folderPill) {
    const folder = state.folders.find((f) => f.id === state.graph?.folderId);
    if (folder) {
      folderPill.hidden = false;
      const hasMem = Boolean(folder.memory && folder.memory.trim());
      folderPill.textContent = hasMem ? `Folder: ${folder.name} · Memory` : `Folder: ${folder.name}`;
      folderPill.onclick = () => openFolderMemoryModal(folder.id);
    } else {
      folderPill.hidden = true;
    }
  }

  if (compactBtn) {
    const msgs = resolveAncestorMessages(state.graph);
    const hasNonSummary = msgs.some((m) => !m.isCompactionSummary);
    const alreadySingleSummary = msgs.length === 1 && msgs[0]?.isCompactionSummary;
    compactBtn.disabled = state.isCompacting || Boolean(state.abortController) || msgs.length === 0 || !hasNonSummary || alreadySingleSummary;
    compactBtn.textContent = state.isCompacting ? 'Compacting...' : 'Compact Branch';
  }

  if (undoBtn) {
    undoBtn.hidden = !(state.compactUndo && state.compactUndo.chatId === state.graph?.id);
  }
}

export async function refreshLlamaStatus() {
  try {
    const data = await api('/api/llama/status');
    state.models = data.models || [];
    state.hardware = data.hardware || state.hardware;
    state.llamaOnline = Boolean(data.online);

    const pill = el('llama-status-pill');
    const txt = el('llama-status-text');
    const startBtn = el('llama-start-btn');
    const select = el('model-select');
    const vramEl = el('hud-vram');

    if (vramEl && state.hardware) {
      if (state.hardware.vramTotalBytes > 0) {
        const usedGiB = (state.hardware.vramUsedBytes / 1024 ** 3).toFixed(1);
        const totalGiB = Number(state.hardware.vramTotalGiB).toFixed(1);
        vramEl.textContent = `VRAM ${usedGiB}GB / ${totalGiB}GB`;
      } else {
        vramEl.textContent = `RAM ${Number(state.hardware.ramTotalGiB).toFixed(1)}GB`;
      }
    }

    if (data.online) {
      pill.className = 'status-pill online';
      txt.textContent = 'Online';
      startBtn.hidden = true;
      const prev = select.value || state.settings?.defaultModel;
      select.innerHTML = '';
      for (const m of data.models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.id;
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
      description: 'Summarise active ancestor branch to free up context',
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

function formatCharCount(chars) {
  const n = Number(chars) || 0;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k chars` : `${n} chars`;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function renderPendingAttachments() {
  const bar = el('image-preview-bar');
  bar.innerHTML = '';
  const hasAny = state.pendingImages.length > 0 || state.pendingAttachments.length > 0;
  bar.hidden = !hasAny;

  state.pendingImages.forEach((src, i) => {
    const box = document.createElement('div');
    box.className = 'image-thumb';
    box.innerHTML = `<img src="${src}" /><button type="button" title="Remove">×</button>`;
    box.querySelector('button').onclick = () => {
      state.pendingImages.splice(i, 1);
      renderPendingAttachments();
    };
    bar.appendChild(box);
  });

  state.pendingAttachments.forEach((att, i) => {
    const chip = document.createElement('div');
    chip.className = 'doc-attach-chip';
    const extTag = escapeHtml(String(att.ext || 'doc').toUpperCase());
    const metaText = `${formatCharCount(att.chars)}${att.truncated ? ' · truncated' : ''}`;
    chip.innerHTML = `
      <span class="badge">${extTag}</span>
      <button type="button" class="doc-chip-open" title="Inspect extracted text">${escapeHtml(att.name)}</button>
      <span class="doc-chip-meta">${escapeHtml(metaText)}</span>
      <button type="button" class="doc-chip-remove" title="Remove">×</button>
    `;
    chip.querySelector('.doc-chip-open').onclick = () => {
      openFullscreenArtifact({
        title: `${att.name} (extracted text)`,
        type: 'code',
        content: att.text || '',
      });
    };
    chip.querySelector('.doc-chip-remove').onclick = () => {
      state.pendingAttachments.splice(i, 1);
      renderPendingAttachments();
    };
    bar.appendChild(chip);
  });
}

async function handleAttachedFiles(fileList) {
  for (const file of fileList || []) {
    if (file.type && file.type.startsWith('image/')) {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
      });
      state.pendingImages.push(dataUrl);
      renderPendingAttachments();
    } else {
      try {
        const buf = await file.arrayBuffer();
        const base64 = arrayBufferToBase64(buf);
        const res = await api('/api/attachments/extract', {
          method: 'POST',
          body: JSON.stringify({ name: file.name, mimeType: file.type || '', base64 }),
        });
        if (res?.attachment) {
          state.pendingAttachments.push(res.attachment);
          renderPendingAttachments();
        }
      } catch (err) {
        alert(`Could not attach "${file.name}": ${err.message}`);
      }
    }
  }
}

async function compactActiveBranch() {
  if (!state.graph || state.isCompacting || state.abortController) return;
  const targetId = getEffectiveContextParentId(state.graph, state.graph.activeNodeId);
  const ancestorMsgs = resolveAncestorMessages(state.graph, targetId);
  if (ancestorMsgs.length === 0) return;

  state.isCompacting = true;
  updateBranchIndicator();
  try {
    const model = el('model-select').value || state.graph.model || state.settings.defaultModel;
    const res = await api('/api/chat/compact', {
      method: 'POST',
      body: JSON.stringify({ model, messages: ancestorMsgs, keepRecent: 2 }),
    });

    const snapshot = JSON.parse(JSON.stringify(state.graph));
    state.compactUndo = { chatId: state.graph.id, graphSnapshot: snapshot };

    const summaryMsg = (res.messages || []).find((m) => m.isCompactionSummary);
    if (summaryMsg) {
      const chainIds = resolveAncestorChainIds(state.graph, targetId);
      const anchor = state.graph.nodes[targetId];
      const sumId = `node_sum_${Date.now()}`;
      const sumNode = {
        id: sumId,
        type: 'reasoning',
        subtype: 'compaction_summary',
        index: getNextNodeIndex(state.graph),
        x: (anchor?.x || 80) + 500,
        y: anchor?.y || 120,
        width: 440,
        createdAt: Date.now(),
        data: {
          content: summaryMsg.content || '',
          reasoning: '',
          toolEvents: [],
          speedText: `${summaryMsg.compactedCount || 0} messages summarised`,
          isCompactionSummary: true,
          compactedCount: summaryMsg.compactedCount || 0,
        },
      };
      // Start a compacted continuation node from root so future turns carry the summary cleanly
      const oldSet = new Set(chainIds);
      for (const oid of oldSet) delete state.graph.nodes[oid];
      state.graph.edges = state.graph.edges.filter((e) => !oldSet.has(e.from) && !oldSet.has(e.to));
      state.graph.nodes[sumId] = sumNode;
      state.graph.activeNodeId = sumId;
      renderCanvasNodes();
      focusNodeInView(sumId);
      await saveCurrentGraph();
    }
  } catch (err) {
    alert(`Compaction failed: ${err.message}`);
  } finally {
    state.isCompacting = false;
    updateBranchIndicator();
  }
}

async function undoLastCompact() {
  if (!state.compactUndo || state.compactUndo.chatId !== state.graph?.id) return;
  state.graph = state.compactUndo.graphSnapshot;
  state.compactUndo = null;
  renderCanvasNodes();
  await saveCurrentGraph().catch(() => {});
}

export async function sendPrompt(overrideText) {
  if (state.abortController) return;
  const input = el('prompt-input');
  const text = (overrideText ?? input.value).trim();
  if (!text && state.pendingImages.length === 0 && state.pendingAttachments.length === 0) return;

  if (!overrideText) {
    input.value = '';
    input.style.height = 'auto';
  }

  if (text.toLowerCase() === '/compact' && state.pendingImages.length === 0 && state.pendingAttachments.length === 0) {
    await compactActiveBranch();
    return;
  }

  const parentId = getEffectiveContextParentId(state.graph, state.graph.activeNodeId);
  const ancestorMessages = resolveAncestorMessages(state.graph, parentId);
  const images = [...state.pendingImages];
  const attachments = [...state.pendingAttachments];
  state.pendingImages = [];
  state.pendingAttachments = [];
  renderPendingAttachments();

  const requestMessages = [
    ...ancestorMessages,
    { role: 'user', content: text, images, attachments },
  ];

  if (Object.keys(state.graph.nodes || {}).length === 0 && (text || attachments.length > 0)) {
    state.graph.title = (text || attachments[0]?.name || 'New Canvas').slice(0, 48);
  }
  state.graph.model = el('model-select').value || state.settings?.defaultModel || '';

  const effort = el('thinking-level-select')?.value || state.settings?.reasoningEffort || 'medium';
  const { reasoningNode } = addTurnNodes(state.graph, {
    parentId,
    promptText: text,
    images,
    attachments,
    skills: Array.from(state.selectedSkillIds),
    thinkingLevel: effort,
  });

  renderCanvasNodes();
  focusNodeInView(reasoningNode.id);

  el('send-btn').hidden = true;
  el('stop-btn').hidden = false;
  state.abortController = new AbortController();

  let lastSidecarSyncAt = 0;
  let lastArtifactSignature = '';

  const syncSidecars = (force = false) => {
    const now = Date.now();
    const touchedFiles = extractTouchedFilesFromToolEvents(reasoningNode.data.toolEvents);
    const artifacts = extractArtifactsFromText(reasoningNode.data.content);
    const sig = JSON.stringify({
      f: touchedFiles.map((t) => `${t.path}:${t.action}`),
      a: artifacts.map((a) => `${a.title}:${a.incomplete}:${a.content.length}`),
    });
    if (!force && sig === lastArtifactSignature) return;
    if (!force && now - lastSidecarSyncAt < 900 && artifacts.some((a) => a.incomplete)) return;

    lastSidecarSyncAt = now;
    lastArtifactSignature = sig;
    const createdIds = upsertSidecarNodes(state.graph, reasoningNode.id, { touchedFiles, artifacts });
    if (createdIds.length > 0) {
      renderCanvasNodes();
      focusNodeInView(createdIds[createdIds.length - 1]);
    } else {
      // Update existing sidecars in place
      for (const edge of state.graph.edges) {
        if (edge.from === reasoningNode.id) {
          const child = state.graph.nodes[edge.to];
          if (child && (child.type === 'workspace_tree' || child.type === 'artifact')) {
            updateSingleNode(child.id);
          }
        }
      }
    }
  };

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: state.abortController.signal,
      body: JSON.stringify({
        model: state.graph.model,
        chatId: state.graph.id,
        folderId: state.graph.folderId || null,
        messages: requestMessages,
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
          reasoningNode.data.reasoning += payload.text;
          updateSingleNode(reasoningNode.id);
        } else if (evName === 'delta_content') {
          reasoningNode.data.content += payload.text;
          updateSingleNode(reasoningNode.id);
          if (reasoningNode.data.content.includes('<artifact')) syncSidecars(false);
        } else if (evName === 'tool_call_progress') {
          const kb = (Number(payload.bytes || 0) / 1024).toFixed(1);
          const existing = reasoningNode.data.toolEvents.find((t) => t.id === payload.id);
          if (existing) {
            existing.name = payload.name || existing.name;
            existing.status = `generating… (${kb} KB)`;
          } else {
            reasoningNode.data.toolEvents.push({
              id: payload.id,
              name: payload.name || 'tool',
              args: null,
              status: `generating… (${kb} KB)`,
              result: '',
            });
          }
          updateSingleNode(reasoningNode.id);
        } else if (evName === 'tool_call_start') {
          const existing = reasoningNode.data.toolEvents.find((t) => t.id === payload.id);
          if (existing) {
            existing.name = payload.name;
            existing.args = payload.args;
            existing.status = 'running...';
          } else {
            reasoningNode.data.toolEvents.push({
              id: payload.id,
              name: payload.name,
              args: payload.args,
              status: 'running...',
              result: '',
            });
          }
          updateSingleNode(reasoningNode.id);
        } else if (evName === 'tool_call_result') {
          const item = reasoningNode.data.toolEvents.find((t) => t.id === payload.id);
          if (item) {
            item.status = payload.isError ? 'error' : 'done';
            item.isError = payload.isError;
            item.result = payload.result;
          }
          updateSingleNode(reasoningNode.id);
          syncSidecars(true);
        } else if (evName === 'file_changed') {
          clearFilePreviewCache();
          await refreshWorkspaceTree().catch(() => {});
          syncSidecars(true);
        } else if (evName === 'folder_memory_updated') {
          refreshChatList().catch(() => {});
        } else if (evName === 'timings') {
          if (payload.predicted_per_second) {
            reasoningNode.data.speedText = `${payload.predicted_per_second.toFixed(1)} tok/s · ${payload.predicted_n || 0} tokens`;
          }
        } else if (evName === 'error') {
          reasoningNode.data.content += `\n\n> **Error:** ${payload.message}`;
          updateSingleNode(reasoningNode.id);
        }
      }
    }

    delete reasoningNode.data._streaming;
    updateSingleNode(reasoningNode.id);
    syncSidecars(true);
    await saveCurrentGraph();
    await refreshLlamaStatus();
  } catch (err) {
    delete reasoningNode.data._streaming;
    if (err.name !== 'AbortError') {
      reasoningNode.data.content += `\n\n> **Error:** ${err.message}`;
    }
    updateSingleNode(reasoningNode.id);
    syncSidecars(true);
    await saveCurrentGraph().catch(() => {});
  } finally {
    delete reasoningNode.data._streaming;
    el('send-btn').hidden = false;
    el('stop-btn').hidden = true;
    state.abortController = null;
    updateBranchIndicator();
  }
}

export function bindHudEvents() {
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

  el('clear-branch-btn').onclick = () => selectNode(null);

  el('controls-menu-btn').onclick = (e) => {
    e.stopPropagation();
    el('composer-controls-menu').hidden = !el('composer-controls-menu').hidden;
  };
  el('composer-controls-menu').onclick = (e) => e.stopPropagation();
  document.addEventListener('click', () => {
    el('composer-controls-menu').hidden = true;
  });

  el('composer-skills-btn').onclick = () => openDrawer('settings', 'skills');
  el('popover-compact-btn').onclick = () => {
    el('composer-controls-menu').hidden = true;
    compactActiveBranch();
  };
  el('popover-undo-compact-btn').onclick = () => {
    el('composer-controls-menu').hidden = true;
    undoLastCompact();
  };

  el('thinking-level-select').onchange = async (e) => {
    const val = e.target.value;
    state.settings = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ reasoningEffort: val, enableThinking: val !== 'off' }),
    });
    populateSettingsForm(state.settings);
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
    const nextH = Math.min(promptInput.scrollHeight, 160);
    promptInput.style.height = `${nextH}px`;
    promptInput.style.overflowY = promptInput.scrollHeight > 160 ? 'auto' : 'hidden';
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
    await handleAttachedFiles(e.target.files);
    e.target.value = '';
  };

  const dock = el('composer-dock');
  if (dock) {
    dock.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
        dock.classList.add('drag-over');
      }
    });
    dock.addEventListener('dragleave', () => {
      dock.classList.remove('drag-over');
    });
    dock.addEventListener('drop', async (e) => {
      if (e.dataTransfer?.files?.length) {
        e.preventDefault();
        dock.classList.remove('drag-over');
        await handleAttachedFiles(e.dataTransfer.files);
      }
    });
  }
}
