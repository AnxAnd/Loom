import { api, el, escapeHtml, formatTime, state } from './api.js';
import {
  createArtifactBlobUrl,
  highlightInside,
  renderMarkdown,
  renderMarkdownWithArtifacts,
  sanitiseArtifactContent,
} from './artifacts.js';
import { attachNodeDrag, focusNodeInView, renderMinimap, schedulePersistViewport, syncWires } from './canvas.js';
import { getActivePathHighlight, getChildrenIds, getSubtreeIds, pruneSubtree } from './graph.js';
import {
  cycleStackCard,
  fanOutStack,
  getOrderedStackMembers,
  getStackGroups,
  measureCanvasNodes,
  setStackActiveCard,
} from './layout.js';

let nodeCallbacks = {};
const filePreviewCache = new Map();
const artifactModes = new Map(); // nodeId -> 'preview' | 'code'

export function configureNodes(cbs) {
  nodeCallbacks = cbs || {};
}

function formatNodeIndex(node) {
  return String(node.index || 1).padStart(2, '0');
}

function createHeaderActions(node, { allowBranch = true, extraButtons = [] } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'node-header-actions';

  for (const btn of extraButtons) wrap.appendChild(btn);

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = `node-action-btn${node.collapsed ? ' active' : ''}`;
  collapseBtn.textContent = node.collapsed ? '▸' : '▾';
  collapseBtn.title = node.collapsed ? 'Expand card' : 'Collapse card';
  collapseBtn.onclick = async (e) => {
    e.stopPropagation();
    node.collapsed = !node.collapsed;
    updateSingleNode(node.id);
    nodeCallbacks.onNodeLayoutChanged?.();
    await nodeCallbacks.onPersistGraph?.({ refreshList: false });
  };
  wrap.appendChild(collapseBtn);

  if (allowBranch) {
    const branchBtn = document.createElement('button');
    branchBtn.type = 'button';
    branchBtn.className = 'node-action-btn';
    branchBtn.textContent = '+ Branch';
    branchBtn.title = 'Set this node as parent and branch a parallel path';
    branchBtn.onclick = (e) => {
      e.stopPropagation();
      selectNode(node.id);
      const input = el('prompt-input');
      if (input) input.focus();
    };
    wrap.appendChild(branchBtn);
  }

  const pruneBtn = document.createElement('button');
  pruneBtn.type = 'button';
  pruneBtn.className = 'node-action-btn danger';
  pruneBtn.textContent = 'Prune';
  pruneBtn.title = 'Delete this node and all downstream descendants';
  pruneBtn.onclick = async (e) => {
    e.stopPropagation();
    const subtree = getSubtreeIds(state.graph, node.id);
    if (subtree.size > 1) {
      const ok = confirm(
        `Prune node [${formatNodeIndex(node)}] and ${subtree.size - 1} downstream node(s)?\n\nThis removes the entire branch from the canvas and future context.`
      );
      if (!ok) return;
    }
    pruneSubtree(state.graph, node.id);
    renderCanvasNodes();
    nodeCallbacks.onGraphChanged?.();
    await nodeCallbacks.onPersistGraph?.();
  };
  wrap.appendChild(pruneBtn);

  return wrap;
}

function makeActionBtn(label, title, onClick, isActive = false) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `node-action-btn${isActive ? ' active' : ''}`;
  btn.textContent = label;
  btn.title = title;
  btn.onclick = (e) => {
    e.stopPropagation();
    onClick(btn);
  };
  return btn;
}

function renderPromptBody(node, bodyEl) {
  bodyEl.innerHTML = '';
  const data = node.data || {};

  if (Array.isArray(data.images) && data.images.length > 0) {
    const imgRow = document.createElement('div');
    imgRow.className = 'node-images-row';
    for (const src of data.images) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = 'Attached image';
      imgRow.appendChild(img);
    }
    bodyEl.appendChild(imgRow);
  }

  const quote = document.createElement('div');
  quote.className = 'prompt-quote';
  quote.textContent = data.content || '';
  if (data.content) bodyEl.appendChild(quote);

  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  if (attachments.length > 0) {
    const docsRow = document.createElement('div');
    docsRow.className = 'prompt-tags';
    for (const att of attachments) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-chip clickable';
      const k = att.chars >= 1000 ? `${(att.chars / 1000).toFixed(1)}k` : `${att.chars || 0}`;
      btn.textContent = `${String(att.ext || 'doc').toUpperCase()} · ${att.name} (${k} chars)`;
      btn.title = 'Click to inspect extracted document text';
      btn.onclick = (e) => {
        e.stopPropagation();
        openFullscreenArtifact({
          title: `${att.name} (extracted text)`,
          type: 'code',
          content: att.text || '',
        });
      };
      docsRow.appendChild(btn);
    }
    bodyEl.appendChild(docsRow);
  }

  const skills = Array.isArray(data.skills) ? data.skills : [];
  const inlineMatches = [...String(data.content || '').matchAll(/(?:^|\s)\/([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
  const allTags = Array.from(new Set([...skills, ...inlineMatches]));
  if (allTags.length > 0) {
    const tagsRow = document.createElement('div');
    tagsRow.className = 'prompt-tags';
    for (const t of allTags) {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.textContent = `/${t}`;
      tagsRow.appendChild(chip);
    }
    bodyEl.appendChild(tagsRow);
  }
}

function renderReasoningBody(node, bodyEl) {
  bodyEl.innerHTML = '';
  const data = node.data || {};
  const scroll = document.createElement('div');
  scroll.className = 'reasoning-scroll';

  if (
    data._streaming &&
    !data.content &&
    !data.reasoning &&
    (!data.toolEvents || data.toolEvents.length === 0)
  ) {
    const wait = document.createElement('div');
    wait.className = 'streaming-indicator';
    wait.innerHTML = '<span class="pulse-dot"></span><span>Processing prompt on GPU...</span>';
    scroll.appendChild(wait);
  }

  if (data.reasoning) {
    const details = document.createElement('details');
    details.className = 'thinking-trace';
    if (data._streaming && !data.content) details.open = true;
    const label = data._streaming && !data.content
      ? `Thinking... (${data.reasoning.length} chars)`
      : `Thought process (${data.reasoning.length} chars)`;
    details.innerHTML = `<summary>${escapeHtml(label)}</summary><pre></pre>`;
    details.querySelector('pre').textContent = data.reasoning;
    scroll.appendChild(details);
  }

  if (Array.isArray(data.toolEvents) && data.toolEvents.length > 0) {
    const steps = document.createElement('div');
    steps.className = 'tool-steps';
    for (const te of data.toolEvents) {
      const det = document.createElement('details');
      det.className = `tool-step${te.isError ? ' error' : ''}`;
      const statusCls = te.isError ? 'error' : te.status === 'running...' || String(te.status || '').startsWith('generating') ? 'running' : '';
      const argHint = te.args?.path || te.args?.command || te.args?.query || '';
      const shortArg = argHint ? `(${String(argHint).slice(0, 36)})` : '';
      det.innerHTML = `
        <summary>
          <span class="tool-summary-left">▸ <strong>${escapeHtml(te.name)}</strong><span>${escapeHtml(shortArg)}</span></span>
          <span class="tool-status ${statusCls}">${escapeHtml(te.status || 'done')}</span>
        </summary>
        <pre></pre>
      `;
      const argsStr = te.args ? `Args: ${JSON.stringify(te.args, null, 2)}\n` : '';
      det.querySelector('pre').textContent = `${argsStr}${te.result || ''}`.trim();
      steps.appendChild(det);
    }
    scroll.appendChild(steps);
  }

  if (data.content) {
    const md = document.createElement('div');
    md.className = 'markdown-body';
    const { html, artifacts } = renderMarkdownWithArtifacts(data.content);
    md.innerHTML = html;
    highlightInside(md);

    artifacts.forEach((art, i) => {
      const token = `@@LOOM_ARTIFACT_${i}@@`;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'artifact-ref-chip';
      chip.textContent = art.incomplete
        ? `Generating Artifact: ${art.title} (${art.type})...`
        : `Artifact → ${art.title} (${art.type})`;
      chip.onclick = (e) => {
        e.stopPropagation();
        const childNodes = getChildrenIds(state.graph, node.id)
          .map((id) => state.graph?.nodes?.[id])
          .filter(Boolean);
        const linked =
          childNodes.find((n) => n.type === 'artifact' && n.data?.title === art.title) ||
          Object.values(state.graph?.nodes || {}).find(
            (n) => n.type === 'artifact' && n.data?.title === art.title
          );
        if (linked) {
          selectNode(linked.id);
          focusNodeInView(linked.id);
        }
      };

      const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = walker.nextNode())) {
        if (textNode.nodeValue && textNode.nodeValue.includes(token)) {
          const p = textNode.parentElement;
          if (p && p.tagName === 'P' && p.textContent.trim() === token) p.replaceWith(chip);
          else textNode.parentNode.replaceChild(chip, textNode);
          break;
        }
      }
    });

    scroll.appendChild(md);
  }

  bodyEl.appendChild(scroll);
}

function renderWorkspaceTreeBody(node, bodyEl, footerEl) {
  bodyEl.innerHTML = '';
  const data = node.data || {};
  const touched = Array.isArray(data.touchedFiles) ? data.touchedFiles : [];
  const touchedMap = new Map(touched.map((t) => [t.path, t]));

  // Merge touched files with live workspace files so the tree feels rich and accurate
  const entries = [];
  const seen = new Set();
  for (const t of touched) {
    if (t.path === '.') continue;
    seen.add(t.path);
    entries.push({ path: t.path, type: 'file', action: t.action, size: null });
  }
  for (const wf of state.workspaceFiles || []) {
    if (entries.length >= 18) break;
    if (!seen.has(wf.path)) {
      seen.add(wf.path);
      const t = touchedMap.get(wf.path);
      entries.push({ path: wf.path, type: wf.type, action: t?.action || null, size: wf.size });
    }
  }

  const list = document.createElement('div');
  list.className = 'tree-node-list';

  const preview = document.createElement('pre');
  preview.className = 'tree-code-preview';
  preview.hidden = true;

  const loadPreview = async (filePath) => {
    data.activePath = filePath;
    if (footerEl) footerEl.textContent = `Work / ${filePath}`;
    if (filePreviewCache.has(filePath)) {
      const cached = filePreviewCache.get(filePath);
      preview.hidden = false;
      preview.textContent = cached.previewText;
      return;
    }
    try {
      const fileData = await api(`/api/workspace/file?path=${encodeURIComponent(filePath)}`);
      const info = {
        totalLines: fileData.totalLines || 0,
        previewText: (fileData.rawContent || '').split(/\r?\n/).slice(0, 60).join('\n'),
      };
      filePreviewCache.set(filePath, info);
      preview.hidden = false;
      preview.textContent = info.previewText || '(empty file)';
    } catch (err) {
      preview.hidden = false;
      preview.textContent = err.message;
    }
  };

  for (const item of entries) {
    const row = document.createElement('div');
    const isActive = data.activePath === item.path;
    row.className = `tree-node-item${isActive ? ' active' : ''}`;
    const actionLabel =
      item.action === 'write_file' ? 'CREATED'
      : item.action === 'edit_file' || item.action === 'append_file' ? 'MODIFIED'
      : item.action === 'read_file' ? 'READ'
      : isActive ? 'ACTIVE'
      : '';
    const cached = filePreviewCache.get(item.path);
    const metaLabel = actionLabel
      ? cached ? `${actionLabel} · ${cached.totalLines}L` : actionLabel
      : item.type === 'dir' ? 'dir' : `${item.size ?? ''} B`;

    row.innerHTML = `<span>${item.type === 'dir' ? '▸' : '·'} ${escapeHtml(item.path)}</span>${metaLabel ? `<span class="tree-file-tag">${escapeHtml(metaLabel)}</span>` : ''}`;
    if (item.type === 'file') {
      row.onclick = (e) => {
        e.stopPropagation();
        list.querySelectorAll('.tree-node-item').forEach((r) => r.classList.remove('active'));
        row.classList.add('active');
        loadPreview(item.path);
      };
    }
    list.appendChild(row);
  }

  bodyEl.append(list, preview);
  if (data.activePath) {
    loadPreview(data.activePath);
  }
}

let fsActiveBlobUrl = null;

function revokeNodeBlob(elOrContainer) {
  const url = elOrContainer?.dataset?.blobUrl;
  if (url) {
    URL.revokeObjectURL(url);
    delete elOrContainer.dataset.blobUrl;
  }
}

function createMountedIframe(art, className) {
  const iframe = document.createElement('iframe');
  iframe.className = className;
  iframe.setAttribute('sandbox', 'allow-scripts allow-modals');
  const blobUrl = createArtifactBlobUrl(art);
  iframe.dataset.blobUrl = blobUrl;
  iframe.src = blobUrl;
  return iframe;
}

export function closeFullscreenArtifact() {
  const modal = el('artifact-fullscreen-modal');
  const stage = el('fs-artifact-stage');
  if (fsActiveBlobUrl) {
    URL.revokeObjectURL(fsActiveBlobUrl);
    fsActiveBlobUrl = null;
  }
  if (stage) stage.innerHTML = '';
  if (modal) modal.hidden = true;
}

export function openFullscreenArtifact(art) {
  const modal = el('artifact-fullscreen-modal');
  const stage = el('fs-artifact-stage');
  if (!modal || !stage || !art) return;

  const cleanArt = {
    ...art,
    type: String(art.type || 'html').toLowerCase(),
    content: sanitiseArtifactContent(String(art.type || 'html').toLowerCase(), art.content || ''),
  };

  modal.hidden = false;
  el('fs-artifact-title').textContent = cleanArt.title || 'Artifact';
  el('fs-artifact-badge').textContent = cleanArt.type || 'html';

  let mode = cleanArt.type === 'code' ? 'code' : 'preview';

  const cleanupFs = () => {
    if (fsActiveBlobUrl) {
      URL.revokeObjectURL(fsActiveBlobUrl);
      fsActiveBlobUrl = null;
    }
    stage.innerHTML = '';
  };

  const renderFs = () => {
    cleanupFs();
    el('fs-art-preview-btn').classList.toggle('active', mode === 'preview');
    el('fs-art-code-btn').classList.toggle('active', mode === 'code');

    if (mode === 'code' || cleanArt.type === 'code') {
      const pre = document.createElement('pre');
      pre.className = 'fs-artifact-code';
      const code = document.createElement('code');
      code.textContent = cleanArt.content || '';
      pre.appendChild(code);
      highlightInside(pre);
      stage.appendChild(pre);
    } else if (cleanArt.type === 'markdown' || cleanArt.type === 'md') {
      const md = document.createElement('div');
      md.className = 'fs-artifact-markdown markdown-body';
      md.innerHTML = renderMarkdown(cleanArt.content || '');
      highlightInside(md);
      stage.appendChild(md);
    } else {
      // Mount a brand-new iframe with a fresh Blob URL after modal is visible
      // so GPU-composited Chromium always commits and paints the frame reliably.
      requestAnimationFrame(() => {
        if (modal.hidden) return;
        const iframe = document.createElement('iframe');
        iframe.id = 'fs-artifact-iframe';
        iframe.className = 'fs-artifact-iframe';
        iframe.setAttribute('sandbox', 'allow-scripts allow-modals');
        const url = createArtifactBlobUrl(cleanArt);
        fsActiveBlobUrl = url;
        iframe.src = url;
        stage.appendChild(iframe);
      });
    }
  };

  el('fs-art-preview-btn').onclick = () => { mode = 'preview'; renderFs(); };
  el('fs-art-code-btn').onclick = () => { mode = 'code'; renderFs(); };
  el('fs-art-copy-btn').onclick = async () => {
    await navigator.clipboard.writeText(cleanArt.content || '');
  };
  el('fs-art-save-btn').onclick = async () => {
    const extMap = { html: 'html', svg: 'svg', markdown: 'md', md: 'md', mermaid: 'mmd' };
    const defName = `${(cleanArt.title || 'artifact').toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}.${extMap[cleanArt.type] || 'txt'}`;
    const target = prompt('Save artifact into workspace as:', defName);
    if (!target) return;
    const saved = await api('/api/workspace/save-artifact', {
      method: 'POST',
      body: JSON.stringify({ path: target, content: cleanArt.content || '' }),
    });
    alert(`Saved to ${saved.path}`);
  };
  el('close-fs-artifact-btn').onclick = closeFullscreenArtifact;
  modal.onclick = (e) => {
    if (e.target === modal) closeFullscreenArtifact();
  };
  renderFs();
}

function renderArtifactBody(node, bodyEl) {
  const existingFrame = bodyEl.querySelector('.artifact-node-iframe');
  revokeNodeBlob(existingFrame);
  bodyEl.innerHTML = '';
  bodyEl.className = 'node-body artifact-node-body';
  const data = node.data || {};
  const artType = String(data.type || 'html').toLowerCase();
  const cleanContent = sanitiseArtifactContent(artType, data.content || '');
  const cleanArt = { ...data, type: artType, content: cleanContent };
  const mode = artifactModes.get(node.id) || (artType === 'code' ? 'code' : 'preview');

  if (mode === 'code' || artType === 'code') {
    const pre = document.createElement('pre');
    pre.className = 'artifact-node-code';
    const code = document.createElement('code');
    code.textContent = cleanContent;
    pre.appendChild(code);
    highlightInside(pre);
    bodyEl.appendChild(pre);
  } else if (artType === 'markdown' || artType === 'md') {
    const md = document.createElement('div');
    md.className = 'artifact-node-md markdown-body';
    md.innerHTML = renderMarkdown(cleanContent);
    highlightInside(md);
    bodyEl.appendChild(md);
  } else if (data.incomplete && (artType === 'html' || artType === 'htm') && !/<\/html>/i.test(cleanContent)) {
    const streamWait = document.createElement('div');
    streamWait.className = 'artifact-node-md';
    const kb = (cleanContent.length / 1024).toFixed(1);
    streamWait.innerHTML = `<div class="streaming-indicator"><span class="pulse-dot"></span><span>Streaming HTML artifact (${kb} KB)... Preview renders automatically on completion.</span></div>`;
    bodyEl.appendChild(streamWait);
  } else {
    bodyEl.appendChild(createMountedIframe(cleanArt, 'artifact-node-iframe'));
  }

  // Bottom-right resize handle
  const handle = document.createElement('div');
  handle.className = 'artifact-resize-handle';
  handle.title = 'Drag to resize artifact preview';
  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const card = handle.closest('.canvas-node');
    const zoom = state.graph?.viewport?.zoom || 1;
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = card.offsetWidth || node.width || 480;
    const origH = card.offsetHeight || node.height || 390;
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev) => {
      node.width = Math.max(320, Math.round(origW + (ev.clientX - startX) / zoom));
      node.height = Math.max(260, Math.round(origH + (ev.clientY - startY) / zoom));
      card.style.width = `${node.width}px`;
      card.style.height = `${node.height}px`;
      syncWires();
      renderMinimap();
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      schedulePersistViewport();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  });
  bodyEl.appendChild(handle);
}

function getCollapsedSummary(node) {
  const d = node.data || {};
  if (node.type === 'prompt') {
    return (d.content || '').trim().replace(/\s+/g, ' ').slice(0, 96) || '(Empty prompt)';
  }
  if (node.type === 'reasoning') {
    if (d.isCompactionSummary) return d.speedText || 'Compacted branch summary';
    const raw = (d.content || d.reasoning || '').trim().replace(/\s+/g, ' ');
    return raw ? raw.slice(0, 96) : d._streaming ? 'Streaming...' : '(No text output)';
  }
  if (node.type === 'workspace_tree') {
    const count = Array.isArray(d.touchedFiles) ? d.touchedFiles.length : 0;
    return d.activePath ? `${d.activePath} (${count} touched)` : `${count} touched file(s)`;
  }
  if (node.type === 'artifact') {
    return `${d.title || 'Artifact'} (${d.type || 'html'})`;
  }
  return node.type;
}

function getStackLabel(stackId) {
  if (stackId.startsWith('stack_sidecar_')) return 'OUTPUTS';
  if (stackId.startsWith('stack_branch_')) return 'BRANCH';
  if (stackId.startsWith('stack_turns_')) return 'HISTORY';
  return 'DECK';
}

function buildStackDeckBar(group) {
  const bar = document.createElement('div');
  bar.className = 'stack-deck-bar';
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());

  const curIdx = Math.max(0, group.members.findIndex((m) => m.id === group.activeId));
  const title = document.createElement('span');
  title.className = 'stack-deck-title mono';
  title.textContent = `STACK · ${getStackLabel(group.stackId)} (${curIdx + 1}/${group.members.length})`;

  const controls = document.createElement('div');
  controls.className = 'stack-deck-controls';

  const prevBtn = makeActionBtn('◀', 'Previous card in stack', async () => {
    if (cycleStackCard(state.graph, group.stackId, -1)) {
      renderCanvasNodes();
      nodeCallbacks.onGraphChanged?.();
      await nodeCallbacks.onPersistGraph?.({ refreshList: false });
    }
  });
  const nextBtn = makeActionBtn('▶', 'Next card in stack', async () => {
    if (cycleStackCard(state.graph, group.stackId, 1)) {
      renderCanvasNodes();
      nodeCallbacks.onGraphChanged?.();
      await nodeCallbacks.onPersistGraph?.({ refreshList: false });
    }
  });
  const fanBtn = makeActionBtn('Fan Out', 'Unstack these cards onto the canvas', async () => {
    const measured = measureCanvasNodes(el('nodes-layer'), state.graph);
    if (fanOutStack(state.graph, group.stackId, measured)) {
      renderCanvasNodes();
      nodeCallbacks.onGraphChanged?.();
      await nodeCallbacks.onPersistGraph?.({ refreshList: false });
    }
  });

  controls.append(prevBtn, nextBtn, fanBtn);
  bar.append(title, controls);
  return bar;
}

function handleNodePointerDown(node, e) {
  if (e.shiftKey) {
    e.stopPropagation();
    if (state.selectedNodeIds.has(node.id)) state.selectedNodeIds.delete(node.id);
    else state.selectedNodeIds.add(node.id);
    applySelectionStyling();
    nodeCallbacks.onMultiSelectChanged?.();
    return;
  }
  if (state.selectedNodeIds.size > 0) {
    state.selectedNodeIds.clear();
    nodeCallbacks.onMultiSelectChanged?.();
  }
  selectNode(node.id);
}

function buildNodeElement(node, stackGroup = null) {
  const card = document.createElement('article');
  card.className = 'canvas-node';
  if (node.collapsed) card.classList.add('collapsed');
  card.dataset.nodeId = node.id;
  card.dataset.nodeType = node.type;
  card.style.left = `${node.x || 0}px`;
  card.style.top = `${node.y || 0}px`;
  card.style.width = `${node.width || (node.type === 'prompt' ? 340 : node.type === 'artifact' ? 480 : node.type === 'workspace_tree' ? 400 : 440)}px`;
  if (node.height && !node.collapsed) card.style.height = `${node.height}px`;

  let stackRank = -1;
  if (stackGroup && stackGroup.members.length > 1) {
    const ordered = getOrderedStackMembers(stackGroup);
    stackRank = ordered.findIndex((m) => m.id === node.id);
    if (stackRank === 0) {
      card.classList.add('in-stack-top');
      card.style.zIndex = '10';
      card.appendChild(buildStackDeckBar(stackGroup));
    } else if (stackRank === 1 || stackRank === 2) {
      card.classList.add('in-stack-peek');
      card.style.zIndex = String(9 - stackRank);
      card.title = 'Click to bring this stacked card to the front';
    } else {
      card.classList.add('in-stack-buried');
    }
  }

  card.addEventListener('pointerdown', (e) => {
    if (stackRank > 0 && stackGroup) {
      e.stopPropagation();
      if (setStackActiveCard(state.graph, stackGroup.stackId, node.id)) {
        renderCanvasNodes();
        nodeCallbacks.onGraphChanged?.();
        nodeCallbacks.onPersistGraph?.({ refreshList: false });
      }
      return;
    }
    handleNodePointerDown(node, e);
  });

  // Input/Output ports
  const portLeft = document.createElement('span');
  portLeft.className = 'node-port left';
  const portRight = document.createElement('span');
  portRight.className = 'node-port right';
  const portTop = document.createElement('span');
  portTop.className = 'node-port top';
  const portBottom = document.createElement('span');
  portBottom.className = 'node-port bottom';
  card.append(portLeft, portRight, portTop, portBottom);

  const header = document.createElement('div');
  header.className = 'node-header';

  const headerLeft = document.createElement('div');
  headerLeft.className = 'node-header-left';

  const idxStr = formatNodeIndex(node);
  let titleText = `[ ${node.type.toUpperCase()} ]`;
  let subText = `${idxStr} · ${node.subtype || 'node'}`;
  let headerActions;

  const body = document.createElement('div');
  body.className = 'node-body';

  const footer = document.createElement('div');
  footer.className = 'node-footer';

  const skipBody = node.collapsed || stackRank > 0;
  if (node.type === 'prompt') {
    titleText = '[ PROMPT · INPUT ]';
    subText = `${idxStr} · task_definition`;
    headerActions = createHeaderActions(node, { allowBranch: true });
    if (!skipBody) renderPromptBody(node, body);
    footer.innerHTML = `<span>Input</span><span>Created: ${formatTime(node.createdAt)}</span>`;
  } else if (node.type === 'reasoning') {
    titleText = node.data?.isCompactionSummary ? '[ CONTEXT · COMPACTED ]' : '[ REASONING & TOOLS ]';
    const effort = String(node.data?.thinkingLevel || 'medium').toUpperCase();
    subText = `${idxStr} · tool_trace · Thinking: ${effort}`;
    headerActions = createHeaderActions(node, { allowBranch: true });
    if (!skipBody) renderReasoningBody(node, body);
    const speed = node.data?.speedText || (node.data?._streaming ? 'Streaming...' : 'Complete');
    footer.innerHTML = `<span>${escapeHtml(speed)}</span><span>${formatTime(node.createdAt)}</span>`;
  } else if (node.type === 'workspace_tree') {
    titleText = '[ WORKSPACE FILE TREE ]';
    subText = `${idxStr} · file_tree`;
    headerActions = createHeaderActions(node, { allowBranch: false });
    footer.textContent = node.data?.activePath ? `Work / ${node.data.activePath}` : 'Work /';
    if (!skipBody) renderWorkspaceTreeBody(node, body, footer);
  } else if (node.type === 'artifact') {
    titleText = '[ LIVE ARTIFACT PREVIEW ]';
    subText = `${idxStr} · ${node.data?.title || 'artifact'}`;
    const mode = artifactModes.get(node.id) || (node.data?.type === 'code' ? 'code' : 'preview');
    const previewBtn = makeActionBtn('Preview', 'Live preview', () => {
      artifactModes.set(node.id, 'preview');
      if (node.collapsed) node.collapsed = false;
      updateSingleNode(node.id);
    }, mode === 'preview');
    const codeBtn = makeActionBtn('Code', 'Source code', () => {
      artifactModes.set(node.id, 'code');
      if (node.collapsed) node.collapsed = false;
      updateSingleNode(node.id);
    }, mode === 'code');
    const reloadBtn = makeActionBtn('↻', 'Reload preview', () => {
      if (node.collapsed) return;
      const existingFrame = body.querySelector('.artifact-node-iframe');
      if (existingFrame) {
        revokeNodeBlob(existingFrame);
        existingFrame.replaceWith(createMountedIframe(node.data || {}, 'artifact-node-iframe'));
      } else {
        renderArtifactBody(node, body);
      }
    });
    const popBtn = makeActionBtn('⛶', 'Fullscreen pop-out', () => {
      openFullscreenArtifact(node.data || {});
    });
    headerActions = createHeaderActions(node, {
      allowBranch: false,
      extraButtons: [previewBtn, codeBtn, reloadBtn, popBtn],
    });
    if (!skipBody) renderArtifactBody(node, body);
    const statusLabel = node.data?.incomplete ? 'Status: STREAMING' : `Status: READY · ${node.data?.type || 'html'}`;
    footer.innerHTML = `<span>${escapeHtml(statusLabel)}</span><span>${formatTime(node.createdAt)}</span>`;
  }

  if (node.collapsed) {
    body.className = 'node-body node-collapsed-body';
    const summary = document.createElement('div');
    summary.className = 'node-collapsed-summary';
    summary.textContent = getCollapsedSummary(node);
    body.appendChild(summary);
  }

  headerLeft.innerHTML = `<div class="node-type-tag">${escapeHtml(titleText)}</div><div class="node-sub-meta">${escapeHtml(subText)}</div>`;
  header.append(headerLeft, headerActions);
  card.append(header, body, footer);

  attachNodeDrag(header, node, {
    onSelect: (id, ev) => handleNodePointerDown({ id }, ev || {}),
    onMoved: () => nodeCallbacks.onPersistGraph?.({ refreshList: false }),
  });

  return card;
}

export function applySelectionStyling() {
  if (!state.graph) return;
  const activeId = state.graph.activeNodeId;
  const { activeNodeIds } = getActivePathHighlight(state.graph, activeId);
  const hasSelection = Boolean(activeId && state.graph.nodes?.[activeId]);

  document.querySelectorAll('.canvas-node').forEach((card) => {
    const nid = card.dataset.nodeId;
    const isSel = nid === activeId;
    const inBranch = activeNodeIds.has(nid);
    const isMulti = state.selectedNodeIds.has(nid);
    card.classList.toggle('selected', isSel);
    card.classList.toggle('multi-selected', isMulti);
    card.classList.toggle('in-active-branch', inBranch);
    card.classList.toggle('dimmed', hasSelection && !inBranch && !isMulti);
  });

  syncWires();
  renderMinimap();
  nodeCallbacks.onSelectionChanged?.();
}

export function selectNode(nodeId) {
  if (!state.graph) return;
  state.graph.activeNodeId = nodeId && state.graph.nodes?.[nodeId] ? nodeId : null;
  applySelectionStyling();
}

export function renderCanvasNodes() {
  const layer = el('nodes-layer');
  const emptyEl = el('canvas-empty-state');
  if (!layer || !state.graph) return;

  const nodes = Object.values(state.graph.nodes || {});
  if (emptyEl) emptyEl.hidden = nodes.length > 0;

  layer.dataset.layoutMode = state.graph.layoutMode || 'tidy_tree';
  const stackGroups = getStackGroups(state.graph);

  layer.querySelectorAll('.artifact-node-iframe').forEach(revokeNodeBlob);
  layer.innerHTML = '';
  for (const node of nodes) {
    const group = node.stackId ? stackGroups.get(node.stackId) : null;
    layer.appendChild(buildNodeElement(node, group));
  }

  for (const group of stackGroups.values()) {
    const topCard = layer.querySelector(`[data-node-id="${CSS.escape(group.activeId)}"]`);
    if (!topCard) continue;
    const w = topCard.offsetWidth;
    const h = topCard.offsetHeight;
    if (w > 0 && h > 0) {
      for (const m of group.members) {
        if (m.id === group.activeId) continue;
        const peekCard = layer.querySelector(`[data-node-id="${CSS.escape(m.id)}"]`);
        if (peekCard && peekCard.classList.contains('in-stack-peek')) {
          peekCard.style.width = `${w}px`;
          peekCard.style.height = `${h}px`;
        }
      }
    }
  }

  applySelectionStyling();
  requestAnimationFrame(() => syncWires());
}

export function updateSingleNode(nodeId) {
  const node = state.graph?.nodes?.[nodeId];
  const layer = el('nodes-layer');
  if (!node || !layer) return;

  const existing = layer.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
  if (!existing) {
    renderCanvasNodes();
    return;
  }

  const stackGroup = node.stackId ? getStackGroups(state.graph).get(node.stackId) || null : null;
  const collapseChanged = existing.classList.contains('collapsed') !== Boolean(node.collapsed);
  if (node.collapsed || collapseChanged) {
    const oldFrame = existing.querySelector('.artifact-node-iframe');
    revokeNodeBlob(oldFrame);
    existing.replaceWith(buildNodeElement(node, stackGroup));
    applySelectionStyling();
    return;
  }

  if (node.type === 'reasoning') {
    const body = existing.querySelector('.node-body');
    const prevScroll = body?.querySelector('.reasoning-scroll')?.scrollTop || 0;
    renderReasoningBody(node, body);
    const sc = body?.querySelector('.reasoning-scroll');
    if (sc) sc.scrollTop = node.data?._streaming ? sc.scrollHeight : prevScroll;

    const footer = existing.querySelector('.node-footer');
    if (footer) {
      const speed = node.data?.speedText || (node.data?._streaming ? 'Streaming...' : 'Complete');
      footer.innerHTML = `<span>${escapeHtml(speed)}</span><span>${formatTime(node.createdAt)}</span>`;
    }
  } else if (node.type === 'workspace_tree') {
    const body = existing.querySelector('.node-body');
    const footer = existing.querySelector('.node-footer');
    renderWorkspaceTreeBody(node, body, footer);
  } else if (node.type === 'artifact') {
    const sig = `${artifactModes.get(node.id) || 'preview'}:${Boolean(node.data?.incomplete)}:${node.data?.type || ''}:${(node.data?.content || '').length}`;
    if (existing.dataset.artSig === sig) {
      applySelectionStyling();
      return;
    }
    const fresh = buildNodeElement(node, stackGroup);
    fresh.dataset.artSig = sig;
    existing.replaceWith(fresh);
  } else {
    const fresh = buildNodeElement(node, stackGroup);
    existing.replaceWith(fresh);
  }

  applySelectionStyling();
}

export function clearFilePreviewCache() {
  filePreviewCache.clear();
}
