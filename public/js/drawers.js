import { api, el, escapeHtml, formatBytes, state } from './api.js';
import { createEmptyGraph, ensureDagGraph } from './graph.js';
import { applyThemeToDocument, bindThemeStudioEvents, renderThemeStudio } from './theme-studio.js';

let callbacks = {};

export function configureDrawers(cbs) {
  callbacks = cbs || {};
}

export function openDrawer(name, settingsTab = null) {
  closeAllDrawers(false);
  const backdrop = el('drawer-backdrop');
  const drawer = el(`drawer-${name}`);
  if (!drawer) return;

  if (backdrop) backdrop.hidden = false;
  drawer.hidden = false;

  document.querySelectorAll('.hud-nav-btn').forEach((b) => {
    b.classList.toggle('active', b.id === `nav-${name}-btn`);
  });

  if (name === 'projects') refreshChatList();
  else if (name === 'workspace') refreshWorkspaceTree();
  else if (name === 'models') refreshLocalModels();
  else if (name === 'settings') switchSettingsTab(settingsTab || 'general');
}

export function closeAllDrawers(hideBackdrop = true) {
  document.querySelectorAll('.drawer').forEach((d) => {
    d.hidden = true;
  });
  document.querySelectorAll('.hud-nav-btn').forEach((b) => {
    b.classList.remove('active');
  });
  if (hideBackdrop && el('drawer-backdrop')) {
    el('drawer-backdrop').hidden = true;
  }
}

export function switchSettingsTab(tabName) {
  document.querySelectorAll('.drawer-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.settingsTab === tabName);
  });
  document.querySelectorAll('.settings-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `settings-tab-${tabName}`);
  });
  if (tabName === 'mcp') refreshMcp();
  else if (tabName === 'skills') refreshSkills();
  else if (tabName === 'theme') renderThemeStudio();
}

// --- Projects & Saved Canvases ---

export async function refreshChatList() {
  const data = await api('/api/chats');
  state.chats = data.chats || [];
  state.folders = data.folders || [];
  renderChatList();
  callbacks.onGraphMetaChanged?.();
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
    ? `Delete project folder "${folder.name}"? Its ${count} canvas(es) will be kept under Recent Canvases.`
    : `Delete empty project folder "${folder.name}"?`;
  if (!confirm(msg)) return;
  await api(`/api/folders/${folder.id}`, { method: 'DELETE' });
  if (state.graph?.folderId === folder.id) {
    state.graph.folderId = null;
  }
  await refreshChatList();
}

async function moveChatToFolder(chatId, folderId) {
  await api(`/api/chats/${chatId}`, {
    method: 'PATCH',
    body: JSON.stringify({ folderId: folderId || null }),
  });
  if (state.graph?.id === chatId) {
    state.graph.folderId = folderId || null;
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
    if (chatId) await moveChatToFolder(chatId, folderId);
  });
}

function buildChatItemElement(chat) {
  const row = document.createElement('div');
  row.className = `chat-item${state.graph?.id === chat.id ? ' active' : ''}`;
  row.draggable = true;
  row.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData('text/plain', chat.id);
  });

  if (chat.isCompacted) {
    const dot = document.createElement('span');
    dot.className = 'mono-dim';
    dot.textContent = '◈';
    dot.title = 'Compacted branch';
    row.appendChild(dot);
  }

  const title = document.createElement('span');
  title.className = 'chat-item-title';
  title.textContent = chat.title || 'New Canvas';
  row.appendChild(title);

  const meta = document.createElement('span');
  meta.className = 'chat-item-meta';
  const count = chat.nodeCount ?? chat.messageCount ?? 0;
  meta.textContent = `${count}n`;
  row.appendChild(meta);

  row.onclick = async () => {
    const raw = await api(`/api/chats/${chat.id}`);
    state.graph = ensureDagGraph(raw);
    state.compactUndo = null;
    state.layoutUndo = null;
    if (state.graph.model && [...el('model-select').options].some((o) => o.value === state.graph.model)) {
      el('model-select').value = state.graph.model;
    }
    callbacks.onCanvasLoaded?.();
    renderChatList();
    closeAllDrawers();
  };

  const actions = document.createElement('div');
  actions.className = 'chat-item-actions';

  if (state.folders.length > 0) {
    const moveBtn = document.createElement('button');
    moveBtn.type = 'button';
    moveBtn.className = 'chat-action-btn';
    moveBtn.textContent = '↳';
    moveBtn.title = 'Move to project folder';
    moveBtn.onclick = (e) => {
      e.stopPropagation();
      const select = document.createElement('select');
      select.onclick = (ev) => ev.stopPropagation();
      const unfiledOpt = document.createElement('option');
      unfiledOpt.value = '';
      unfiledOpt.textContent = 'Recent Canvases';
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
  del.type = 'button';
  del.className = 'chat-action-btn danger';
  del.textContent = '✕';
  del.title = 'Delete canvas';
  del.onclick = async (e) => {
    e.stopPropagation();
    await api(`/api/chats/${chat.id}`, { method: 'DELETE' });
    if (state.graph?.id === chat.id) {
      state.graph = createEmptyGraph({
        folderId: chat.folderId || null,
        model: el('model-select')?.value || state.settings?.defaultModel || '',
      });
      callbacks.onCanvasLoaded?.();
    }
    await refreshChatList();
  };
  actions.appendChild(del);

  row.appendChild(actions);
  return row;
}

export function renderChatList() {
  const list = el('chat-list');
  if (!list) return;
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
    left.innerHTML = `<span>${folder.collapsed ? '▸' : '▾'}</span><span>${escapeHtml(folder.name)}</span><span class="folder-count">${folderChats.length}</span>`;
    header.onclick = () => toggleFolderCollapse(folder);

    const actions = document.createElement('div');
    actions.className = 'folder-actions';

    const memBtn = document.createElement('button');
    memBtn.type = 'button';
    const hasMem = Boolean(folder.memory && folder.memory.trim());
    memBtn.className = `chat-action-btn${hasMem ? ' has-memory' : ''}`;
    memBtn.textContent = 'MEM';
    memBtn.title = hasMem ? 'View / update project memory (saved)' : 'Project memory & folder summary';
    memBtn.onclick = (e) => {
      e.stopPropagation();
      openFolderMemoryModal(folder.id);
    };

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'chat-action-btn';
    addBtn.textContent = '+';
    addBtn.title = `New canvas in ${folder.name}`;
    addBtn.onclick = async (e) => {
      e.stopPropagation();
      if (folder.collapsed) await toggleFolderCollapse(folder);
      state.graph = createEmptyGraph({
        folderId: folder.id,
        model: el('model-select')?.value || state.settings?.defaultModel || '',
      });
      callbacks.onCanvasLoaded?.();
      renderChatList();
      closeAllDrawers();
    };

    const renBtn = document.createElement('button');
    renBtn.type = 'button';
    renBtn.className = 'chat-action-btn';
    renBtn.textContent = '✎';
    renBtn.title = 'Rename folder';
    renBtn.onclick = async (e) => {
      e.stopPropagation();
      await renameFolder(folder);
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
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
        empty.textContent = 'Empty folder — click + or drag a canvas here';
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
  const unfiledHeader = document.createElement('div');
  unfiledHeader.className = 'unfiled-section-header';
  unfiledHeader.textContent = `Recent Canvases (${unfiledChats.length})`;
  attachChatDropTarget(unfiledHeader, null);
  list.appendChild(unfiledHeader);

  if (unfiledChats.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No saved canvases yet. Run a prompt to create one.';
    list.appendChild(empty);
  } else {
    for (const chat of unfiledChats) {
      list.appendChild(buildChatItemElement(chat));
    }
  }
}

// --- Folder Memory Modal ---

export function openFolderMemoryModal(folderId) {
  const folder = state.folders.find((f) => f.id === folderId);
  if (!folder) return;
  state.activeMemoryFolderId = folder.id;
  const chatCount = state.chats.filter((c) => c.folderId === folder.id).length;
  const updatedText = folder.memoryUpdatedAt
    ? `Last updated ${new Date(folder.memoryUpdatedAt).toLocaleString()}`
    : 'Not summarised yet';

  el('folder-memory-title').textContent = `Project Memory: ${folder.name}`;
  el('folder-memory-meta').textContent = `${chatCount} canvas${chatCount === 1 ? '' : 'es'} in folder · ${updatedText}`;
  el('folder-memory-text').value = folder.memory || '';
  el('folder-summarise-btn').disabled = chatCount === 0;
  el('folder-memory-modal').hidden = false;
}

export function closeFolderMemoryModal() {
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
  state.isProcessing = true;
  callbacks.onProcessingChanged?.();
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
    state.isProcessing = false;
    callbacks.onProcessingChanged?.();
    btn.disabled = false;
    btn.textContent = 'Summarise Folder Chats';
  }
}

// --- Workspace Drawer ---

export async function refreshWorkspaceTree() {
  try {
    const data = await api('/api/workspace/files');
    state.workspaceFiles = data.files || [];
    el('workspace-root-label').textContent = data.root;
    const tree = el('workspace-tree');
    tree.innerHTML = '';
    for (const item of state.workspaceFiles) {
      const row = document.createElement('div');
      row.className = 'tree-row';
      const prefix = item.type === 'dir' ? '▸' : '·';
      row.innerHTML = `<span>${prefix} ${escapeHtml(item.path)}</span><span class="mono-dim">${item.type === 'file' ? `${item.size} B` : 'dir'}</span>`;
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
    const memBtn = el('open-active-folder-memory-btn');
    if (memBtn) {
      const folder = state.folders.find((f) => f.id === state.graph?.folderId);
      memBtn.hidden = !folder;
      if (folder) memBtn.onclick = () => openFolderMemoryModal(folder.id);
    }
  } catch {
    // Ignore transient workspace errors
  }
}

// --- Local Models & Hugging Face Hub ---

function renderHardwareBar(hw) {
  const bar = el('hw-summary-bar');
  if (!hw || !bar) return;
  const gpuLabel = hw.vramDetected
    ? `<strong>${escapeHtml(hw.gpuName)}</strong>: ${hw.vramTotalGiB} GiB VRAM`
    : `<strong>${escapeHtml(hw.gpuName)}</strong> (no GPU VRAM detected)`;
  bar.innerHTML = `
    <span>${gpuLabel}</span>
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
        ${job.status === 'downloading' ? '<button type="button" class="btn-danger-outline btn-xs cancel-dl-btn">Cancel</button>' : ''}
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
    callbacks.onRefreshLlamaStatus?.();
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
  const badge = el('badge-models');
  if (badge) badge.textContent = String(models.filter((m) => !m.isOrphanMmproj).length);

  const list = el('local-models-list');
  list.innerHTML = '';
  if (models.length === 0) {
    list.innerHTML = `<div class="empty-state">No GGUF models found in ${escapeHtml(data.modelsDir || '~/llama.cpp/models')}. Search Hugging Face below to install one.</div>`;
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
          ${!m.isOrphanMmproj && m.presets?.[0] && !m.isLoaded ? '<button type="button" class="btn-ghost btn-xs load-model-btn">Load</button>' : ''}
          ${
            !m.isOrphanMmproj
              ? `<select class="hud-select mono local-ctx-select" title="Target context window (larger contexts enable --fit RAM spill)">
                  <option value="auto">Ctx: Auto</option>
                  <option value="32768">Ctx: 32k</option>
                  <option value="49152">Ctx: 48k</option>
                  <option value="65536">Ctx: 64k</option>
                  <option value="98304">Ctx: 96k (Spill)</option>
                  <option value="131072">Ctx: 128k (Spill)</option>
                </select>
                <button type="button" class="btn-ghost btn-xs optimise-model-btn">Optimise &amp; Default</button>`
              : ''
          }
          <button type="button" class="btn-danger-outline btn-xs delete-model-btn">Remove</button>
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
          await callbacks.onRefreshLlamaStatus?.();
          await refreshLocalModels();
        } catch (err) {
          alert(`Failed to load preset: ${err.message}`);
          loadBtn.disabled = false;
          loadBtn.textContent = 'Load';
        }
      };
    }

    const optBtn = card.querySelector('.optimise-model-btn');
    const ctxSelect = card.querySelector('.local-ctx-select');
    if (optBtn) {
      optBtn.onclick = async () => {
        optBtn.disabled = true;
        optBtn.textContent = 'Optimising...';
        const chosenCtx = ctxSelect?.value || 'auto';
        const allowSpill = chosenCtx === '98304' || chosenCtx === '131072';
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
              targetCtx: chosenCtx,
              allowSpill,
            }),
          });
          state.settings = await api('/api/settings');
          populateSettingsForm(state.settings);
          setTimeout(() => callbacks.onRefreshLlamaStatus?.(), 2500);
          await refreshLocalModels();
          const msg = res.optimisation?.systemdSkipped
            ? `Configured ${res.optimisation.primaryPresetId} (${res.optimisation.fit.label}) in model-configs.ini. Restart llama-server manually to load it.`
            : `Configured ${res.optimisation.primaryPresetId} (${res.optimisation.fit.label}) and restarted llama-server.`;
          alert(msg);
        } catch (err) {
          alert(`Optimisation failed: ${err.message}`);
        } finally {
          optBtn.disabled = false;
          optBtn.textContent = 'Optimise & Default';
        }
      };
    }

    card.querySelector('.delete-model-btn').onclick = async () => {
      const extraMm = m.mmproj?.length ? ` + ${m.mmproj.map((x) => x.filename).join(', ')}` : '';
      const presetNames = m.presets?.map((p) => p.id).join(', ') || 'none';
      const ok = confirm(
        `Fully remove ${m.filename}${extraMm}?\n\nThis will:\n• Stop llama-server if loaded\n• Delete the model file(s) (${formatBytes(m.totalSizeBytes)})\n• Remove presets (${presetNames}) from model-configs.ini`
      );
      if (!ok) return;
      try {
        const res = await api(`/api/models/local/${encodeURIComponent(m.filename)}`, { method: 'DELETE' });
        state.settings = await api('/api/settings');
        populateSettingsForm(state.settings);
        await refreshLocalModels();
        setTimeout(() => callbacks.onRefreshLlamaStatus?.(), 1500);
        if (res.nextDefaultPreset) el('model-select').value = res.nextDefaultPreset;
      } catch (err) {
        alert(`Failed to remove model: ${err.message}`);
      }
    };

    list.appendChild(card);
  }
}

export async function refreshLocalModels() {
  try {
    const data = await api('/api/models/local');
    renderLocalModels(data);
  } catch (err) {
    const list = el('local-models-list');
    if (list) list.innerHTML = `<div class="error-text">${escapeHtml(err.message)}</div>`;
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
            <button type="button" class="btn-primary btn-xs inspect-repo-btn">Inspect</button>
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
    const targetCtx = el('hf-opt-ctx')?.value || 'auto';
    const allowSpill = Boolean(el('hf-opt-spill')?.checked);
    const qs = `id=${encodeURIComponent(repoId)}&ctx=${encodeURIComponent(targetCtx)}&spill=${allowSpill ? '1' : '0'}`;
    const repo = await api(`/api/models/hf/repo?${qs}`);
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
      filesList.innerHTML = '<div class="empty-state">No GGUF quants found in this repository.</div>';
      return;
    }

    // Group quants by bit-width (like Hugging Face's GGUF bit buckets)
    const groupsMap = new Map();
    for (const f of repo.files) {
      const bits = Number(f.bits ?? 99);
      const label = f.bitLabel || (bits < 99 ? `${bits}-bit` : 'Other');
      if (!groupsMap.has(bits)) {
        groupsMap.set(bits, { bits, label, files: [] });
      }
      groupsMap.get(bits).files.push(f);
    }

    const groups = Array.from(groupsMap.values()).sort((a, b) => a.bits - b.bits);
    const expandAll = groups.length <= 3;

    for (const grp of groups) {
      grp.files.sort((a, b) => (a.sizeBytes || 0) - (b.sizeBytes || 0));
      const hasRecommended = grp.files.some((f) => f.isRecommended);
      const minSize = Math.min(...grp.files.map((f) => f.sizeBytes || 0));
      const maxSize = Math.max(...grp.files.map((f) => f.sizeBytes || 0));
      const sizeRange = minSize === maxSize
        ? formatBytes(minSize)
        : `${formatBytes(minSize)} – ${formatBytes(maxSize)}`;

      const details = document.createElement('details');
      details.className = `quant-group${hasRecommended ? ' has-recommended' : ''}`;
      if (expandAll || hasRecommended) details.open = true;

      const summary = document.createElement('summary');
      summary.className = 'quant-group-header';
      summary.innerHTML = `
        <div class="row-gap">
          <strong>${escapeHtml(grp.label)}</strong>
          <span class="badge">${grp.files.length} ${grp.files.length === 1 ? 'quant' : 'quants'}</span>
          <span class="mono-dim">${escapeHtml(sizeRange)}</span>
          ${hasRecommended ? '<span class="badge ok">Includes Best Fit</span>' : ''}
        </div>
      `;

      const groupBody = document.createElement('div');
      groupBody.className = 'quant-group-body';

      for (const f of grp.files) {
        const card = document.createElement('div');
        card.className = `item-card ${f.isRecommended ? 'recommended' : ''}`;
        const fitBadgeClass = f.fit.tier === 'optimal' ? 'ok' : f.fit.tier === 'too_large' ? 'err' : 'warn';

        card.innerHTML = `
          <div class="item-card-top">
            <div class="row-gap">
              <strong>${escapeHtml(f.quant)}</strong>
              <span class="badge">${formatBytes(f.sizeBytes)}</span>
              ${f.shardCount > 1 ? `<span class="badge">${f.shardCount} shards</span>` : ''}
              ${f.hasMtp ? '<span class="badge ok">MTP</span>' : ''}
              ${f.isRecommended ? '<span class="badge ok">Best Fit</span>' : ''}
              <span class="badge ${fitBadgeClass}">${escapeHtml(f.fit.label)}</span>
            </div>
            <button type="button" class="btn-primary btn-xs dl-file-btn" ${!f.fit.diskOk ? 'disabled' : ''}>Download &amp; Optimise</button>
          </div>
          <div class="item-card-sub">${escapeHtml(f.filename)}</div>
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
                shardRfilenames: f.shardRfilenames || [f.rfilename],
                sizeBytes: f.sizeBytes,
                mmprojRfilename: includeMmproj ? repo.bestMmproj.rfilename : null,
                mmprojSizeBytes: includeMmproj ? repo.bestMmproj.sizeBytes : 0,
                setAsDefault,
                autoOptimise: true,
                targetCtx: el('hf-opt-ctx')?.value || 'auto',
                allowSpill: Boolean(el('hf-opt-spill')?.checked),
              }),
            });
            await refreshDownloads();
            detail.hidden = true;
            resultsList.hidden = false;
          } catch (err) {
            alert(`Download failed to start: ${err.message}`);
          }
        };
        groupBody.appendChild(card);
      }

      details.append(summary, groupBody);
      filesList.appendChild(details);
    }
  } catch (err) {
    status.hidden = false;
    status.textContent = `Could not inspect repo: ${err.message}`;
  }
}

// --- MCP Servers & Skills ---

export async function refreshMcp() {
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
      ${srv.description ? `<div class="item-card-desc">${escapeHtml(srv.description)}</div>` : ''}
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

export function renderActiveSkillPills() {
  const bar = el('active-skills-bar');
  if (!bar) return;
  bar.innerHTML = '';
  const count = state.selectedSkillIds.size;
  const skillsLabel = el('composer-skills-label');
  if (skillsLabel) skillsLabel.textContent = count > 0 ? `/ Skills (${count})` : '/ Skills';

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

export function renderSkillsList() {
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
          <button type="button" class="btn-danger-outline btn-xs del-btn">Delete</button>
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
    card.querySelector('.del-btn').onclick = async () => {
      await api(`/api/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE' });
      state.selectedSkillIds.delete(skill.id);
      await refreshSkills();
    };
    list.appendChild(card);
  }
}

export async function refreshSkills() {
  const data = await api('/api/skills');
  state.skills = data.skills || [];
  const badge = el('badge-skills');
  if (badge) badge.textContent = String(state.skills.length);
  renderActiveSkillPills();
  renderSkillsList();
}

export function populateSettingsForm(settings) {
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

  if (el('set-canvas-layout-mode')) {
    el('set-canvas-layout-mode').value = settings.canvasLayoutMode || 'tidy_tree';
    el('set-layout-density').value = settings.layoutDensity || 'balanced';
    el('set-auto-organise').checked = Boolean(settings.autoOrganiseOnChange);
    el('set-stack-sidecars').checked = Boolean(settings.stackSidecarOutputs);
    el('set-stack-inactive-branches').checked = Boolean(settings.stackInactiveBranches);
    el('set-stack-old-turns').checked = Boolean(settings.stackOldTurns);
    el('set-auto-collapse-inactive').checked = Boolean(settings.autoCollapseInactive);
    el('set-show-muted-wires').checked = settings.showMutedWires !== false;
  }

  applyThemeToDocument(settings);
  callbacks.onControlsChanged?.();
}

export function bindDrawerEvents() {
  el('nav-projects-btn').onclick = () => openDrawer('projects');
  el('nav-workspace-btn').onclick = () => openDrawer('workspace');
  el('nav-models-btn').onclick = () => openDrawer('models');
  el('nav-settings-btn').onclick = () => openDrawer('settings', 'general');
  el('nav-theme-btn')?.addEventListener('click', () => openDrawer('settings', 'theme'));
  el('drawer-backdrop').onclick = () => closeAllDrawers();
  bindThemeStudioEvents();

  document.querySelectorAll('.drawer-close-btn').forEach((btn) => {
    btn.onclick = () => closeAllDrawers();
  });
  document.querySelectorAll('.drawer-tab').forEach((tab) => {
    tab.onclick = () => switchSettingsTab(tab.dataset.settingsTab);
  });

  el('new-folder-btn').onclick = createFolder;
  el('new-chat-btn').onclick = () => {
    state.graph = createEmptyGraph({
      folderId: state.graph?.folderId || null,
      model: el('model-select')?.value || state.settings?.defaultModel || '',
    });
    state.compactUndo = null;
    state.layoutUndo = null;
    callbacks.onCanvasLoaded?.();
    renderChatList();
    closeAllDrawers();
  };

  el('refresh-files-btn').onclick = refreshWorkspaceTree;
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
  el('hf-opt-ctx').onchange = () => {
    if (state.inspectedRepo?.id) inspectHfRepo(state.inspectedRepo.id);
  };
  el('hf-opt-spill').onchange = () => {
    if (state.inspectedRepo?.id) inspectHfRepo(state.inspectedRepo.id);
  };

  // Folder memory modal
  el('close-folder-memory-btn').onclick = closeFolderMemoryModal;
  el('folder-memory-modal').onclick = (e) => {
    if (e.target === el('folder-memory-modal')) closeFolderMemoryModal();
  };
  el('folder-summarise-btn').onclick = summariseFolderMemory;
  el('folder-memory-save-btn').onclick = () => saveFolderMemory();
  el('folder-memory-clear-btn').onclick = () => {
    if (confirm('Clear saved project memory for this folder?')) saveFolderMemory('');
  };

  // MCP controls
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

  // Skills controls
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

  const readCanvasSettingsPatch = () => ({
    canvasLayoutMode: el('set-canvas-layout-mode').value,
    layoutDensity: el('set-layout-density').value,
    autoOrganiseOnChange: el('set-auto-organise').checked,
    stackSidecarOutputs: el('set-stack-sidecars').checked,
    stackInactiveBranches: el('set-stack-inactive-branches').checked,
    stackOldTurns: el('set-stack-old-turns').checked,
    autoCollapseInactive: el('set-auto-collapse-inactive').checked,
    showMutedWires: el('set-show-muted-wires').checked,
  });

  const saveCanvasSettings = async (applyAfter = false) => {
    state.settings = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(readCanvasSettingsPatch()),
    });
    populateSettingsForm(state.settings);
    if (applyAfter) {
      await callbacks.onOrganiseRequested?.();
    } else {
      callbacks.onWiresRefresh?.();
    }
    const msg = el('canvas-settings-saved-msg');
    if (msg) {
      msg.hidden = false;
      setTimeout(() => (msg.hidden = true), 2000);
    }
  };

  el('canvas-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveCanvasSettings(false);
  });
  el('canvas-save-apply-btn')?.addEventListener('click', () => saveCanvasSettings(true));
  el('canvas-reset-btn')?.addEventListener('click', () => {
    el('set-canvas-layout-mode').value = 'tidy_tree';
    el('set-layout-density').value = 'balanced';
    el('set-auto-organise').checked = false;
    el('set-stack-sidecars').checked = false;
    el('set-stack-inactive-branches').checked = false;
    el('set-stack-old-turns').checked = false;
    el('set-auto-collapse-inactive').checked = false;
    el('set-show-muted-wires').checked = true;
  });
}
