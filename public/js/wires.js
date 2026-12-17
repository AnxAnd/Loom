// Synchronised SVG orthogonal stepped wire renderer
import { getStackGroups } from './layout.js';

function getNodeRect(node, nodesLayer) {
  const el = nodesLayer?.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
  const w = el && el.offsetWidth > 0 ? el.offsetWidth : (node.width || 380);
  const h = el && el.offsetHeight > 0 ? el.offsetHeight : (node.height || 180);
  return { x: node.x || 0, y: node.y || 0, w, h };
}

function getPortPoint(rect, port = 'left') {
  switch (port) {
    case 'top':
      return { x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y) };
    case 'bottom':
      return { x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h) };
    case 'right':
      return { x: Math.round(rect.x + rect.w), y: Math.round(rect.y + rect.h / 2) };
    case 'left':
    default:
      return { x: Math.round(rect.x), y: Math.round(rect.y + rect.h / 2) };
  }
}

function buildOrthogonalPath(x1, y1, x2, y2, fromPort = 'right', toPort = 'left') {
  if (fromPort === 'bottom' && toPort === 'top') {
    const dy = y2 - y1;
    if (Math.abs(x2 - x1) < 1 && dy >= 0) {
      return `M ${x1} ${y1} V ${y2}`;
    }
    if (dy >= 20) {
      const my = Math.round(y1 + dy / 2);
      return `M ${x1} ${y1} V ${my} H ${x2} V ${y2}`;
    }
    const pad = 24;
    const mx = Math.round((x1 + x2) / 2);
    return `M ${x1} ${y1} V ${y1 + pad} H ${mx} V ${y2 - pad} H ${x2} V ${y2}`;
  }

  if (fromPort === 'right' && toPort === 'top') {
    const pad = 24;
    if (x2 >= x1 + 12 && y2 >= y1) {
      return `M ${x1} ${y1} H ${x2} V ${y2}`;
    }
    const dropY = Math.min(y1, y2 - pad);
    return `M ${x1} ${y1} H ${x1 + pad} V ${dropY} H ${x2} V ${y2}`;
  }

  const dx = x2 - x1;
  if (Math.abs(y2 - y1) < 1 && dx >= 0) {
    return `M ${x1} ${y1} H ${x2}`;
  }
  if (dx >= 24) {
    const mx = Math.round(x1 + dx / 2);
    return `M ${x1} ${y1} H ${mx} V ${y2} H ${x2}`;
  }
  // Wrap-around elbow when target is dragged left of source
  const pad = 28;
  const my = Math.round((y1 + y2) / 2);
  return `M ${x1} ${y1} H ${x1 + pad} V ${my} H ${x2 - pad} V ${y2} H ${x2}`;
}

function isSidecarType(type) {
  return type === 'workspace_tree' || type === 'artifact';
}

export function renderWires(graph, nodesLayer, wiresSvg, activeEdgeIds = new Set(), options = {}) {
  if (!wiresSvg || !graph) return;
  const nodes = graph.nodes || {};
  const edges = graph.edges || [];
  const showMutedWires = options.showMutedWires !== false;
  const isGallery = graph.layoutMode === 'outputs_gallery';

  const stackGroups = getStackGroups(graph);
  const stackTopByNode = new Map();
  for (const group of stackGroups.values()) {
    for (const m of group.members) {
      stackTopByNode.set(m.id, { stackId: group.stackId, topId: group.activeId });
    }
  }

  const inactive = [];
  const active = [];
  const seenVisualPairs = new Set();

  for (const edge of edges) {
    const rawFrom = nodes[edge.from];
    const rawTo = nodes[edge.to];
    if (!rawFrom || !rawTo) continue;

    const fromStack = stackTopByNode.get(edge.from);
    const toStack = stackTopByNode.get(edge.to);

    // Hide internal edges inside the same stacked deck
    if (fromStack && toStack && fromStack.stackId === toStack.stackId) continue;

    const visFromId = fromStack ? fromStack.topId : edge.from;
    const visToId = toStack ? toStack.topId : edge.to;
    if (visFromId === visToId) continue;

    const fromNode = nodes[visFromId];
    const toNode = nodes[visToId];
    if (!fromNode || !toNode) continue;

    const isActive = activeEdgeIds.has(edge.id);
    const isCrossGallery = isGallery && isSidecarType(rawTo.type);
    const isMuted = isCrossGallery || Boolean(fromStack || toStack);

    if (!showMutedWires && isCrossGallery && !isActive) continue;

    const pairKey = `${visFromId}->${visToId}:${edge.fromPort || 'right'}->${edge.toPort || 'left'}`;
    if (seenVisualPairs.has(pairKey) && !isActive) continue;
    seenVisualPairs.add(pairKey);

    const r1 = getNodeRect(fromNode, nodesLayer);
    const r2 = getNodeRect(toNode, nodesLayer);
    const fromPort = edge.fromPort || 'right';
    const toPort = edge.toPort || 'left';
    const p1 = getPortPoint(r1, fromPort);
    const p2 = getPortPoint(r2, toPort);

    const d = buildOrthogonalPath(p1.x, p1.y, p2.x, p2.y, fromPort, toPort);
    const item = { id: edge.id, d, isActive, isMuted: isMuted && !isActive };
    if (isActive) active.push(item);
    else inactive.push(item);
  }

  wiresSvg.innerHTML = '';
  for (const item of [...inactive, ...active]) {
    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', item.d);
    pathEl.setAttribute(
      'class',
      `wire-path${item.isActive ? ' active' : ''}${item.isMuted ? ' muted' : ''}`
    );
    pathEl.dataset.edgeId = item.id;
    wiresSvg.appendChild(pathEl);
  }
}
