import { el, state } from './api.js';
import { getActivePathHighlight } from './graph.js';
import { renderWires } from './wires.js';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;

let spaceDown = false;
let onViewportPersist = null;

function clampZoom(z) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

export function getViewport() {
  if (!state.graph) return { x: 80, y: 120, zoom: 1 };
  if (!state.graph.viewport) state.graph.viewport = { x: 80, y: 120, zoom: 1 };
  return state.graph.viewport;
}

export function applyViewportTransform() {
  const vp = getViewport();
  const viewportEl = el('canvas-viewport');
  const worldEl = el('canvas-world');
  if (!viewportEl || !worldEl) return;

  worldEl.style.transform = `translate3d(${vp.x}px, ${vp.y}px, 0) scale(${vp.zoom})`;

  // Scale radial dot grid smoothly with zoom
  let step = 24 * vp.zoom;
  while (step < 12) step *= 2;
  viewportEl.style.backgroundSize = `${step.toFixed(2)}px ${step.toFixed(2)}px`;
  viewportEl.style.backgroundPosition = `${vp.x.toFixed(1)}px ${vp.y.toFixed(1)}px`;

  const pct = Math.round(vp.zoom * 100);
  const miniZoom = el('minimap-zoom');
  if (miniZoom) miniZoom.textContent = `${pct}%`;

  renderMinimap();
}

export function syncWires() {
  if (!state.graph) return;
  const { activeEdgeIds } = getActivePathHighlight(state.graph, state.graph.activeNodeId);
  renderWires(state.graph, el('nodes-layer'), el('wires-svg'), activeEdgeIds, {
    showMutedWires: state.settings?.showMutedWires !== false,
  });
}

export function zoomAtScreenPoint(factor, clientX, clientY) {
  const viewportEl = el('canvas-viewport');
  if (!viewportEl) return;
  const rect = viewportEl.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;

  const vp = getViewport();
  const nextZoom = clampZoom(vp.zoom * factor);
  if (Math.abs(nextZoom - vp.zoom) < 0.0001) return;

  const worldX = (sx - vp.x) / vp.zoom;
  const worldY = (sy - vp.y) / vp.zoom;

  vp.zoom = nextZoom;
  vp.x = sx - worldX * nextZoom;
  vp.y = sy - worldY * nextZoom;
  applyViewportTransform();
  schedulePersistViewport();
}

export function zoomByStep(deltaFactor) {
  const viewportEl = el('canvas-viewport');
  if (!viewportEl) return;
  const rect = viewportEl.getBoundingClientRect();
  zoomAtScreenPoint(deltaFactor, rect.left + rect.width / 2, rect.top + rect.height / 2);
}

export function recentreCanvas() {
  const viewportEl = el('canvas-viewport');
  if (!viewportEl || !state.graph) return;
  const rect = viewportEl.getBoundingClientRect();
  const nodes = Object.values(state.graph.nodes || {});
  const vp = getViewport();

  if (nodes.length === 0) {
    vp.x = Math.round(rect.width * 0.12);
    vp.y = Math.round(rect.height * 0.16);
    vp.zoom = 1;
    applyViewportTransform();
    schedulePersistViewport();
    return;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const layer = el('nodes-layer');

  for (const n of nodes) {
    const dom = layer?.querySelector(`[data-node-id="${CSS.escape(n.id)}"]`);
    const w = dom && dom.offsetWidth > 0 ? dom.offsetWidth : (n.width || 380);
    const h = dom && dom.offsetHeight > 0 ? dom.offsetHeight : (n.height || 200);
    minX = Math.min(minX, n.x || 0);
    minY = Math.min(minY, n.y || 0);
    maxX = Math.max(maxX, (n.x || 0) + w);
    maxY = Math.max(maxY, (n.y || 0) + h);
  }

  const graphW = Math.max(200, maxX - minX);
  const graphH = Math.max(200, maxY - minY);
  const padW = rect.width - 140;
  const padH = rect.height - 200;
  const fitZoom = clampZoom(Math.min(1, padW / graphW, padH / graphH));

  vp.zoom = fitZoom;
  vp.x = Math.round((rect.width - graphW * fitZoom) / 2 - minX * fitZoom);
  vp.y = Math.round((rect.height - graphH * fitZoom) / 2 - minY * fitZoom - 16);
  applyViewportTransform();
  schedulePersistViewport();
}

export function focusNodeInView(nodeId) {
  const viewportEl = el('canvas-viewport');
  const node = state.graph?.nodes?.[nodeId];
  if (!viewportEl || !node) return;
  const rect = viewportEl.getBoundingClientRect();
  const vp = getViewport();
  const dom = el('nodes-layer')?.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
  const w = dom && dom.offsetWidth > 0 ? dom.offsetWidth : (node.width || 400);
  const h = dom && dom.offsetHeight > 0 ? dom.offsetHeight : (node.height || 240);

  const sx = node.x * vp.zoom + vp.x;
  const sy = node.y * vp.zoom + vp.y;
  const sw = w * vp.zoom;
  const sh = h * vp.zoom;

  const marginX = 90;
  const marginTop = 90;
  const marginBottom = 140;

  let dx = 0;
  let dy = 0;
  if (sx + sw > rect.width - marginX) dx = (rect.width - marginX) - (sx + sw);
  if (sx + dx < marginX) dx = marginX - sx;
  if (sy + sh > rect.height - marginBottom) dy = (rect.height - marginBottom) - (sy + sh);
  if (sy + dy < marginTop) dy = marginTop - sy;

  if (dx !== 0 || dy !== 0) {
    vp.x += dx;
    vp.y += dy;
    applyViewportTransform();
    schedulePersistViewport();
  }
}

let persistTimer = null;
export function schedulePersistViewport() {
  if (!onViewportPersist) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    onViewportPersist().catch(() => {});
  }, 500);
}

function getWorldBounds() {
  const nodes = Object.values(state.graph?.nodes || {});
  const layer = el('nodes-layer');
  let minX = 0;
  let minY = 0;
  let maxX = 1200;
  let maxY = 800;

  if (nodes.length > 0) {
    minX = Infinity;
    minY = Infinity;
    maxX = -Infinity;
    maxY = -Infinity;
    for (const n of nodes) {
      const dom = layer?.querySelector(`[data-node-id="${CSS.escape(n.id)}"]`);
      const w = dom && dom.offsetWidth > 0 ? dom.offsetWidth : (n.width || 380);
      const h = dom && dom.offsetHeight > 0 ? dom.offsetHeight : (n.height || 200);
      minX = Math.min(minX, n.x || 0);
      minY = Math.min(minY, n.y || 0);
      maxX = Math.max(maxX, (n.x || 0) + w);
      maxY = Math.max(maxY, (n.y || 0) + h);
    }
  }

  const viewportEl = el('canvas-viewport');
  const vp = getViewport();
  if (viewportEl) {
    const r = viewportEl.getBoundingClientRect();
    const vx1 = -vp.x / vp.zoom;
    const vy1 = -vp.y / vp.zoom;
    const vx2 = vx1 + r.width / vp.zoom;
    const vy2 = vy1 + r.height / vp.zoom;
    minX = Math.min(minX, vx1);
    minY = Math.min(minY, vy1);
    maxX = Math.max(maxX, vx2);
    maxY = Math.max(maxY, vy2);
  }

  const pad = 160;
  return {
    minX: minX - pad,
    minY: minY - pad,
    width: Math.max(400, maxX - minX + pad * 2),
    height: Math.max(300, maxY - minY + pad * 2),
  };
}

let minimapState = null;

export function renderMinimap() {
  const stage = el('minimap-stage');
  const nodesBox = el('minimap-nodes');
  const vpBox = el('minimap-viewport');
  const viewportEl = el('canvas-viewport');
  if (!stage || !nodesBox || !vpBox || !viewportEl || !state.graph) return;

  const sw = stage.clientWidth || 196;
  const sh = stage.clientHeight || 112;
  const bounds = getWorldBounds();
  const scale = Math.min(sw / bounds.width, sh / bounds.height);
  const ox = (sw - bounds.width * scale) / 2;
  const oy = (sh - bounds.height * scale) / 2;
  minimapState = { bounds, scale, ox, oy };

  const { activeNodeIds } = getActivePathHighlight(state.graph, state.graph.activeNodeId);
  const layer = el('nodes-layer');

  nodesBox.innerHTML = '';
  for (const n of Object.values(state.graph.nodes || {})) {
    const dom = layer?.querySelector(`[data-node-id="${CSS.escape(n.id)}"]`);
    if (dom && dom.classList.contains('in-stack-buried')) continue;
    const w = dom && dom.offsetWidth > 0 ? dom.offsetWidth : (n.width || 380);
    const h = dom && dom.offsetHeight > 0 ? dom.offsetHeight : (n.height || 200);
    const div = document.createElement('div');
    div.className = `minimap-node${activeNodeIds.has(n.id) ? ' active' : ''}`;
    div.style.left = `${ox + ((n.x || 0) - bounds.minX) * scale}px`;
    div.style.top = `${oy + ((n.y || 0) - bounds.minY) * scale}px`;
    div.style.width = `${Math.max(4, w * scale)}px`;
    div.style.height = `${Math.max(3, h * scale)}px`;
    nodesBox.appendChild(div);
  }

  const vp = getViewport();
  const r = viewportEl.getBoundingClientRect();
  const vx = -vp.x / vp.zoom;
  const vy = -vp.y / vp.zoom;
  const vw = r.width / vp.zoom;
  const vh = r.height / vp.zoom;

  vpBox.style.left = `${ox + (vx - bounds.minX) * scale}px`;
  vpBox.style.top = `${oy + (vy - bounds.minY) * scale}px`;
  vpBox.style.width = `${Math.max(10, vw * scale)}px`;
  vpBox.style.height = `${Math.max(8, vh * scale)}px`;
}

function isScrollableTarget(target) {
  let cur = target;
  while (cur && cur.id !== 'canvas-viewport') {
    if (cur.nodeType === 1) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight + 2) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

export function initCanvasEngine({ persistCallback }) {
  onViewportPersist = persistCallback;
  const viewportEl = el('canvas-viewport');
  const worldEl = el('canvas-world');
  const nodesLayer = el('nodes-layer');
  const wiresSvg = el('wires-svg');

  // Space-bar panning mode
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space' && !e.repeat) {
      spaceDown = true;
      viewportEl.style.cursor = 'grab';
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      zoomByStep(1.15);
    } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
      e.preventDefault();
      zoomByStep(1 / 1.15);
    } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      recentreCanvas();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown = false;
      viewportEl.style.cursor = '';
    }
  });

  // Panning via middle-click, Space+drag, or empty-canvas left-drag
  let panDrag = null;
  viewportEl.addEventListener('pointerdown', (e) => {
    const isEmptyCanvas =
      e.target === viewportEl ||
      e.target === worldEl ||
      e.target === nodesLayer ||
      e.target === wiresSvg ||
      e.target.closest?.('.canvas-empty-state') === null && !e.target.closest?.('.canvas-node');

    if (e.button === 1 || (e.button === 0 && (spaceDown || isEmptyCanvas))) {
      e.preventDefault();
      const vp = getViewport();
      panDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origX: vp.x,
        origY: vp.y,
      };
      viewportEl.classList.add('panning');
      viewportEl.setPointerCapture(e.pointerId);
    }
  });

  viewportEl.addEventListener('pointermove', (e) => {
    if (!panDrag || e.pointerId !== panDrag.pointerId) return;
    const vp = getViewport();
    vp.x = panDrag.origX + (e.clientX - panDrag.startX);
    vp.y = panDrag.origY + (e.clientY - panDrag.startY);
    applyViewportTransform();
  });

  const endPan = (e) => {
    if (!panDrag || e.pointerId !== panDrag.pointerId) return;
    viewportEl.classList.remove('panning');
    try {
      viewportEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    panDrag = null;
    schedulePersistViewport();
  };
  viewportEl.addEventListener('pointerup', endPan);
  viewportEl.addEventListener('pointercancel', endPan);

  // Cursor-centred Ctrl/Cmd+wheel & trackpad pinch zoom; wheel pan on empty canvas
  viewportEl.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.008);
        zoomAtScreenPoint(factor, e.clientX, e.clientY);
        return;
      }
      if (!isScrollableTarget(e.target)) {
        e.preventDefault();
        const vp = getViewport();
        vp.x -= e.deltaX;
        vp.y -= e.deltaY;
        applyViewportTransform();
        schedulePersistViewport();
      }
    },
    { passive: false }
  );

  // Minimap click & drag navigation
  const minimapStage = el('minimap-stage');
  let miniDrag = false;
  const panFromMinimap = (e) => {
    if (!minimapState || !minimapStage) return;
    const rect = minimapStage.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { bounds, scale, ox, oy } = minimapState;
    const worldX = bounds.minX + (mx - ox) / scale;
    const worldY = bounds.minY + (my - oy) / scale;

    const vp = getViewport();
    const vr = viewportEl.getBoundingClientRect();
    vp.x = vr.width / 2 - worldX * vp.zoom;
    vp.y = vr.height / 2 - worldY * vp.zoom;
    applyViewportTransform();
  };

  minimapStage?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    miniDrag = true;
    minimapStage.setPointerCapture(e.pointerId);
    panFromMinimap(e);
  });
  minimapStage?.addEventListener('pointermove', (e) => {
    if (miniDrag) panFromMinimap(e);
  });
  minimapStage?.addEventListener('pointerup', (e) => {
    if (!miniDrag) return;
    miniDrag = false;
    try {
      minimapStage.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    schedulePersistViewport();
  });

  // Top-left zoom & recentre controls
  el('zoom-in-btn').onclick = () => zoomByStep(1.18);
  el('zoom-out-btn').onclick = () => zoomByStep(1 / 1.18);
  el('recentre-btn').onclick = recentreCanvas;
  window.addEventListener('resize', () => {
    applyViewportTransform();
  });

  applyViewportTransform();
}

export function attachNodeDrag(headerEl, node, { onSelect, onMoved }) {
  let drag = null;
  headerEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || spaceDown || e.target.closest('button')) return;
    e.stopPropagation();
    onSelect?.(node.id, e);
    if (e.shiftKey) return;
    const vp = getViewport();
    const layer = el('nodes-layer');
    const stackMembers = node.stackId
      ? Object.values(state.graph?.nodes || {}).filter((n) => n.stackId === node.stackId)
      : [node];
    const items = stackMembers.map((m) => {
      const card = layer?.querySelector(`[data-node-id="${CSS.escape(m.id)}"]`);
      card?.classList.add('dragging');
      return { node: m, card, origX: m.x || 0, origY: m.y || 0 };
    });
    drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      items,
      zoom: vp.zoom,
      moved: false,
    };
    headerEl.setPointerCapture(e.pointerId);
  });

  headerEl.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = Math.round((e.clientX - drag.startX) / drag.zoom);
    const dy = Math.round((e.clientY - drag.startY) / drag.zoom);
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
    for (const item of drag.items) {
      item.node.x = Math.round(item.origX + dx);
      item.node.y = Math.round(item.origY + dy);
      if (item.card) {
        item.card.style.left = `${item.node.x}px`;
        item.card.style.top = `${item.node.y}px`;
      }
    }
    syncWires();
    renderMinimap();
  });

  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    try {
      headerEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    for (const item of drag.items) {
      item.card?.classList.remove('dragging');
    }
    const didMove = drag.moved;
    drag = null;
    if (didMove) onMoved?.(node);
  };
  headerEl.addEventListener('pointerup', endDrag);
  headerEl.addEventListener('pointercancel', endDrag);
}
