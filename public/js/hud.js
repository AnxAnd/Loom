import { api, el, escapeHtml, state } from './api.js';
import { extractArtifactsFromText } from './artifacts.js';
import { focusNodeInView, recentreCanvas } from './canvas.js';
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
import {
  captureLayoutSnapshot,
  measureCanvasNodes,
  organiseGraph,
  restoreLayoutSnapshot,
  stackSelectedNodes,
} from './layout.js';
import {
  applySelectionStyling,
  clearFilePreviewCache,
  openFullscreenArtifact,
  renderCanvasNodes,
  selectNode,
  updateSingleNode,
} from './nodes.js';

const LAYOUT_LABELS = {
  tidy_tree: 'Tidy Tree',
  vertical_thread: 'Vertical Thread',
  outputs_gallery: 'Outputs Gallery',
  freeform: 'Freeform (Tidy Tree)',
};

export function updateOrganiseControls() {
  const undoBtn = el('organise-undo-btn');
  if (undoBtn) {
    undoBtn.hidden = !(state.layoutUndo && state.layoutUndo.chatId === state.graph?.id);
  }
  for (const btnId of ['organise-now-btn', 'compact-organise-btn']) {
    const nowBtn = el(btnId);
    if (nowBtn) {
      const mode = state.settings?.canvasLayoutMode || 'tidy_tree';
      const label = LAYOUT_LABELS[mode] || 'Tidy Tree';
      nowBtn.title = `Organise canvas using ${label} (Ctrl + Shift + L)`;
    }
  }
}

export function updateMultiSelectBar() {
  const bar = el('multi-select-bar');
  if (!bar) return;
  const count = state.selectedNodeIds.size;
  bar.hidden = count === 0;
  if (count === 0) return;
  const countEl = el('multi-select-count');
  if (countEl) countEl.textContent = `${count} selected`;
  const stackBtn = el('multi-stack-btn');
  if (stackBtn) stackBtn.disabled = count < 2;
}

export async function organiseCurrentCanvas({ persist = true, recentre = false, isAuto = false } = {}) {
  if (!state.graph || Object.keys(state.graph.nodes || {}).length === 0) return;
  if (isAuto && !state.settings?.autoOrganiseOnChange) return;

  const mode = state.settings?.canvasLayoutMode || 'tidy_tree';
  const forceMode = !isAuto && mode === 'freeform' ? 'tidy_tree' : null;
  if (isAuto && mode === 'freeform' && !state.settings?.autoCollapseInactive) return;

  const snapshot = !isAuto ? captureLayoutSnapshot(state.graph) : null;
  const measured = measureCanvasNodes(el('nodes-layer'), state.graph);
  organiseGraph(state.graph, state.settings || {}, measured, { forceMode });

  if (!isAuto && snapshot) {
    state.layoutUndo = { chatId: state.graph.id, snapshot };
  }

  updateOrganiseControls();
  renderCanvasNodes();
  if (recentre) {
    requestAnimationFrame(() => recentreCanvas());
  }
  if (persist) {
    await saveCurrentGraph({ refreshList: false }).catch(() => {});
  }
}

export async function undoOrganiseCanvas() {
  if (!state.layoutUndo || state.layoutUndo.chatId !== state.graph?.id) return;
  restoreLayoutSnapshot(state.graph, state.layoutUndo.snapshot);
  state.layoutUndo = null;
  updateOrganiseControls();
  renderCanvasNodes();
  await saveCurrentGraph({ refreshList: false }).catch(() => {});
}

export async function saveCurrentGraph({ refreshList = true } = {}) {
  if (!state.graph) return;
  await api(`/api/chats/${state.graph.id}`, {
    method: 'PUT',
    body: JSON.stringify(state.graph),
  });
  if (refreshList) {
    await refreshChatList();
  }
}

let capabilityNoticeTimer = null;

export function hideCapabilityError() {
  const box = el('capability-notice');
  if (box) box.hidden = true;
  if (capabilityNoticeTimer) {
    clearTimeout(capabilityNoticeTimer);
    capabilityNoticeTimer = null;
  }
}

export function showCapabilityError(title, message) {
  const box = el('capability-notice');
  const titleEl = el('capability-notice-title');
  const textEl = el('capability-notice-text');
  if (!box || !titleEl || !textEl) return;
  titleEl.textContent = title;
  textEl.textContent = message;
  box.hidden = false;
  if (capabilityNoticeTimer) clearTimeout(capabilityNoticeTimer);
  capabilityNoticeTimer = setTimeout(() => {
    box.hidden = true;
    capabilityNoticeTimer = null;
  }, 6500);
}

export function getActiveModelCapabilities() {
  const activeId = el('model-select')?.value || state.settings?.defaultModel || '';
  if (!activeId) {
    return { modelId: '', vision: null, tools: null, thinking: null };
  }
  const live = (state.models || []).find((m) => m.id === activeId);
  const caps = live?.capabilities || {};

  let vision = typeof caps.vision === 'boolean' ? caps.vision : null;
  if (vision === null && Array.isArray(live?.architecture?.input_modalities)) {
    vision = live.architecture.input_modalities.includes('image');
  }
  if (vision === null && typeof live?.status?.preset === 'string') {
    vision = /^\s*mmproj\s*=/m.test(live.status.preset);
  }
  if (vision === null) {
    for (const mod of state.localInventory?.models || []) {
      const p = (mod.presets || []).find((x) => x.id === activeId);
      if (p) {
        vision = Boolean(p.hasVision);
        break;
      }
    }
  }

  return {
    modelId: activeId,
    vision,
    tools: typeof caps.tools === 'boolean' ? caps.tools : null,
    thinking: typeof caps.thinking === 'boolean' ? caps.thinking : null,
  };
}

export function activeModelSupportsVision() {
  return getActiveModelCapabilities().vision;
}

export function applyModelCapabilityUI() {
  const caps = getActiveModelCapabilities();

  const imgBtn = el('attach-image-btn');
  if (imgBtn) {
    const disabled = caps.vision === false;
    imgBtn.classList.toggle('is-capability-disabled', disabled);
    imgBtn.setAttribute('aria-disabled', String(disabled));
    imgBtn.title = disabled
      ? `${caps.modelId || 'Current model'} does not support images (no mmproj loaded)`
      : 'Attach image (requires a vision-capable model with mmproj)';
  }

  const toolsRow = el('workspace-tools-row');
  if (toolsRow) {
    const disabled = caps.tools === false;
    toolsRow.classList.toggle('is-capability-disabled', disabled);
    toolsRow.setAttribute('aria-disabled', String(disabled));
    toolsRow.title = disabled
      ? `${caps.modelId || 'Current model'} does not support tool calling`
      : '';
  }

  const thinkingRow = el('thinking-level-row');
  if (thinkingRow) {
    const disabled = caps.thinking === false;
    thinkingRow.classList.toggle('is-capability-disabled', disabled);
    thinkingRow.setAttribute('aria-disabled', String(disabled));
    thinkingRow.title = disabled
      ? `${caps.modelId || 'Current model'} does not support thinking mode`
      : '';
  }
}

export function updateActiveModelLabels() {
  const activeModel = el('model-select')?.value || state.settings?.defaultModel || '';
  const input = el('prompt-input');
  if (input) {
    input.placeholder = activeModel ? `Message ${activeModel}...` : 'Message local AI...';
  }
  applyModelCapabilityUI();
  updateControlsSummary();
  if (state.pendingImages.length > 0 && el('image-preview-bar')) {
    renderPendingAttachments();
  }
}

export function updateControlsSummary() {
  const caps = getActiveModelCapabilities();
  const summaryEl = el('controls-summary-text');
  if (!summaryEl) return;
  if (caps.thinking === false) {
    summaryEl.textContent = 'Thinking: N/A';
    return;
  }
  const effort = el('thinking-level-select')?.value || 'medium';
  const effortLabel = effort === 'off' ? 'OFF' : effort.toUpperCase();
  summaryEl.textContent = `Thinking: ${effortLabel}`;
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

export function renderTopbarStatus() {
  const pill = el('llama-status-pill');
  const txt = el('llama-status-text');
  const startBtn = el('llama-start-btn');
  const loadingPill = el('llama-loading-pill');
  const loadingText = el('llama-loading-text');
  const loadingFill = el('vram-zigzag-fill');
  if (!pill || !txt) return;

  const modelLoading =
    state.isModelLoading || (state.models || []).some((m) => m.status?.value === 'loading');
  const isProcessing =
    Boolean(state.abortController) || Boolean(state.isCompacting) || Boolean(state.isProcessing);

  if (modelLoading) {
    pill.hidden = true;
    if (startBtn) startBtn.hidden = true;
    if (loadingPill) loadingPill.hidden = false;

    const hw = state.hardware;
    if (hw && hw.vramTotalBytes > 0) {
      const pct = Math.max(8, Math.min(100, Math.round((hw.vramUsedBytes / hw.vramTotalBytes) * 100)));
      const usedGiB = (hw.vramUsedBytes / 1024 ** 3).toFixed(1);
      const totalGiB = Number(hw.vramTotalGiB).toFixed(1);
      if (loadingFill) loadingFill.style.width = `${pct}%`;
      if (loadingText) loadingText.textContent = `Loading ${usedGiB}/${totalGiB}G`;
    } else {
      if (loadingFill) loadingFill.style.width = '55%';
      if (loadingText) loadingText.textContent = 'Loading VRAM…';
    }
    return;
  }

  if (loadingPill) loadingPill.hidden = true;
  pill.hidden = false;

  if (state.llamaOnline) {
    if (startBtn) startBtn.hidden = true;
    pill.title = '';
    if (isProcessing) {
      pill.className = 'status-pill processing';
      txt.textContent = 'Processing';
    } else {
      pill.className = 'status-pill online';
      txt.textContent = 'Online';
    }
  } else {
    pill.className = 'status-pill offline';
    txt.textContent = 'Offline';
    if (state.systemdAvailable === false) {
      if (startBtn) startBtn.hidden = true;
      pill.title = 'llama-server offline — start llama-server on port 8083';
    } else {
      if (startBtn) startBtn.hidden = false;
      pill.title = '';
    }
  }
}

export async function refreshLlamaStatus() {
  try {
    const data = await api('/api/llama/status');
    state.models = data.models || [];
    state.hardware = data.hardware || state.hardware;
    state.llamaOnline = Boolean(data.online);
    state.systemdAvailable = data.systemdAvailable !== false;

    const select = el('model-select');

    if (data.online) {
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
      } else {
        const preferred = data.models.find((m) => m.status?.value === 'loaded')?.id || data.models[0]?.id || '';
        if (preferred) select.value = preferred;
      }
    } else {
      const fallback = state.settings?.defaultModel || 'local-model';
      if (select.options.length === 0) {
        const opt = document.createElement('option');
        opt.value = fallback;
        opt.textContent = fallback;
        select.appendChild(opt);
      }
    }
    renderTopbarStatus();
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

  if (state.pendingImages.length > 0 && activeModelSupportsVision() === false) {
    const activeModel = el('model-select')?.value || state.settings?.defaultModel || 'this model';
    const warn = document.createElement('div');
    warn.className = 'vision-warning-chip';
    warn.innerHTML = `<strong>No vision projector (mmproj)</strong><span>"${escapeHtml(activeModel)}" is text-only — switch to a vision model or attach an SVG/text file instead.</span>`;
    bar.appendChild(warn);
  }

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
  const caps = getActiveModelCapabilities();
  for (const file of fileList || []) {
    const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '');
    if (file.type && file.type.startsWith('image/') && !isSvg) {
      if (caps.vision === false) {
        showCapabilityError(
          "This model can't read images",
          `The loaded model "${caps.modelId}" doesn't have image vision (mmproj). Switch to a vision model in Models, or use + File for PDF, DOCX, SVG, and text files.`
        );
        continue;
      }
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
  renderTopbarStatus();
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
    renderTopbarStatus();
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

  const caps = getActiveModelCapabilities();
  if (state.pendingImages.length > 0 && caps.vision === false) {
    showCapabilityError(
      "This model can't read images",
      `The loaded model "${caps.modelId}" doesn't have image vision (mmproj). Remove the image or switch to a vision model in Models.`
    );
    return;
  }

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
  if (state.settings?.autoOrganiseOnChange) {
    await organiseCurrentCanvas({ isAuto: true, persist: false });
  }
  focusNodeInView(reasoningNode.id);

  el('send-btn').hidden = true;
  el('stop-btn').hidden = false;
  state.abortController = new AbortController();
  renderTopbarStatus();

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
    if (state.settings?.autoOrganiseOnChange) {
      await organiseCurrentCanvas({ isAuto: true, persist: false });
    }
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
    renderTopbarStatus();
    updateBranchIndicator();
  }
}

export function bindHudEvents() {
  el('model-select').onchange = async (e) => {
    const chosen = e.target.value;
    updateActiveModelLabels();
    const match = state.models.find((m) => m.id === chosen);
    if (match && match.status?.value !== 'loaded') {
      state.isModelLoading = true;
      renderTopbarStatus();
      const pollId = setInterval(refreshLlamaStatus, 450);
      try {
        await api('/api/llama/load', { method: 'POST', body: JSON.stringify({ model: chosen }) });
      } catch (err) {
        alert(`Could not load ${chosen}: ${err.message}`);
      } finally {
        clearInterval(pollId);
        state.isModelLoading = false;
        await refreshLlamaStatus();
      }
    }
  };

  el('llama-start-btn').onclick = async () => {
    state.isModelLoading = true;
    renderTopbarStatus();
    const pollId = setInterval(refreshLlamaStatus, 500);
    try {
      await api('/api/llama/control', { method: 'POST', body: JSON.stringify({ action: 'start' }) });
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 700));
        await refreshLlamaStatus();
        if (state.llamaOnline && !(state.models || []).some((m) => m.status?.value === 'loading')) break;
      }
    } catch (err) {
      alert(err.message);
    } finally {
      clearInterval(pollId);
      state.isModelLoading = false;
      await refreshLlamaStatus();
    }
  };

  el('clear-branch-btn').onclick = () => selectNode(null);

  el('organise-now-btn')?.addEventListener('click', () => {
    organiseCurrentCanvas({ persist: true, recentre: true });
  });
  el('compact-organise-btn')?.addEventListener('click', () => {
    organiseCurrentCanvas({ persist: true, recentre: true });
  });
  el('organise-undo-btn')?.addEventListener('click', () => {
    undoOrganiseCanvas();
  });
  el('organise-settings-btn')?.addEventListener('click', () => {
    openDrawer('settings', 'canvas');
  });

  el('multi-stack-btn')?.addEventListener('click', async () => {
    const ids = Array.from(state.selectedNodeIds);
    if (ids.length < 2 || !state.graph) return;
    state.layoutUndo = { chatId: state.graph.id, snapshot: captureLayoutSnapshot(state.graph) };
    stackSelectedNodes(state.graph, ids);
    state.selectedNodeIds.clear();
    updateMultiSelectBar();
    updateOrganiseControls();
    renderCanvasNodes();
    await saveCurrentGraph({ refreshList: false }).catch(() => {});
  });

  const setCollapsedForSelected = async (collapsed) => {
    if (!state.graph) return;
    for (const id of state.selectedNodeIds) {
      if (state.graph.nodes?.[id]) state.graph.nodes[id].collapsed = collapsed;
    }
    state.selectedNodeIds.clear();
    updateMultiSelectBar();
    renderCanvasNodes();
    if (state.settings?.autoOrganiseOnChange) {
      await organiseCurrentCanvas({ isAuto: true, persist: false });
    }
    await saveCurrentGraph({ refreshList: false }).catch(() => {});
  };

  el('multi-collapse-btn')?.addEventListener('click', () => setCollapsedForSelected(true));
  el('multi-expand-btn')?.addEventListener('click', () => setCollapsedForSelected(false));
  el('multi-clear-btn')?.addEventListener('click', () => {
    state.selectedNodeIds.clear();
    updateMultiSelectBar();
    applySelectionStyling();
  });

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

  el('capability-notice-close')?.addEventListener('click', hideCapabilityError);

  el('attach-image-btn')?.addEventListener('click', () => {
    const caps = getActiveModelCapabilities();
    if (caps.vision === false) {
      showCapabilityError(
        "This model can't read images",
        `The loaded model "${caps.modelId}" doesn't have image vision (mmproj). Switch to a vision model in Models, or use + File for PDF, DOCX, SVG, and text files.`
      );
      return;
    }
    el('raster-image-input')?.click();
  });

  el('raster-image-input')?.addEventListener('change', async (e) => {
    await handleAttachedFiles(e.target.files);
    e.target.value = '';
  });

  el('workspace-tools-row')?.addEventListener('click', (e) => {
    const caps = getActiveModelCapabilities();
    if (caps.tools === false) {
      e.preventDefault();
      e.stopPropagation();
      showCapabilityError(
        "This model can't use tools",
        `The loaded model "${caps.modelId}" doesn't support tool calling, so Code & Workspace Tools aren't available.`
      );
    }
  });

  el('thinking-level-row')?.addEventListener('click', (e) => {
    const caps = getActiveModelCapabilities();
    if (caps.thinking === false) {
      e.preventDefault();
      e.stopPropagation();
      showCapabilityError(
        "This model doesn't support thinking",
        `The loaded model "${caps.modelId}" doesn't have thinking / reasoning mode enabled.`
      );
    }
  });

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
