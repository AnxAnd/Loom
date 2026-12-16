// Synchronised SVG orthogonal stepped wire renderer

function getNodeRect(node, nodesLayer) {
  const el = nodesLayer?.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
  const w = el && el.offsetWidth > 0 ? el.offsetWidth : (node.width || 380);
  const h = el && el.offsetHeight > 0 ? el.offsetHeight : (node.height || 180);
  return { x: node.x || 0, y: node.y || 0, w, h };
}

function buildOrthogonalPath(x1, y1, x2, y2) {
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

export function renderWires(graph, nodesLayer, wiresSvg, activeEdgeIds = new Set()) {
  if (!wiresSvg || !graph) return;
  const nodes = graph.nodes || {};
  const edges = graph.edges || [];

  const inactive = [];
  const active = [];

  for (const edge of edges) {
    const fromNode = nodes[edge.from];
    const toNode = nodes[edge.to];
    if (!fromNode || !toNode) continue;

    const r1 = getNodeRect(fromNode, nodesLayer);
    const r2 = getNodeRect(toNode, nodesLayer);
    const x1 = Math.round(r1.x + r1.w);
    const y1 = Math.round(r1.y + r1.h / 2);
    const x2 = Math.round(r2.x);
    const y2 = Math.round(r2.y + r2.h / 2);

    const d = buildOrthogonalPath(x1, y1, x2, y2);
    const isActive = activeEdgeIds.has(edge.id);
    const item = { id: edge.id, d, isActive };
    if (isActive) active.push(item);
    else inactive.push(item);
  }

  wiresSvg.innerHTML = '';
  for (const item of [...inactive, ...active]) {
    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', item.d);
    pathEl.setAttribute('class', `wire-path${item.isActive ? ' active' : ''}`);
    pathEl.dataset.edgeId = item.id;
    wiresSvg.appendChild(pathEl);
  }
}
