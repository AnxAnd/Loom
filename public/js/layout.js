import { getActivePathHighlight, getChildrenIds, getSubtreeIds } from './graph.js';

const DENSITY_PRESETS = {
  compact: { colGap: 52, rowGap: 22, sidecarGap: 18, branchGap: 44, galleryGap: 24 },
  balanced: { colGap: 88, rowGap: 36, sidecarGap: 28, branchGap: 72, galleryGap: 34 },
  spacious: { colGap: 128, rowGap: 52, sidecarGap: 42, branchGap: 100, galleryGap: 48 },
};

const STACK_PEEK_OFFSET = 7;
const STACK_MAX_PEEK = 2;
const STACK_DECK_BAR_H = 30;

export function getDefaultNodeDimensions(node) {
  if (!node) return { w: 400, h: 240 };
  const w =
    node.width ||
    (node.type === 'prompt' ? 340 : node.type === 'artifact' ? 480 : node.type === 'workspace_tree' ? 400 : 440);
  const h = node.collapsed
    ? 74
    : node.height ||
      (node.type === 'prompt' ? 175 : node.type === 'artifact' ? 390 : node.type === 'workspace_tree' ? 280 : 280);
  return { w, h };
}

export function measureCanvasNodes(nodesLayer, graph) {
  const measured = new Map();
  for (const node of Object.values(graph?.nodes || {})) {
    const dom = nodesLayer?.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
    const def = getDefaultNodeDimensions(node);
    if (dom && dom.offsetWidth > 0 && dom.offsetHeight > 0) {
      measured.set(node.id, {
        w: dom.offsetWidth,
        h: dom.offsetHeight,
        collapsed: dom.classList.contains('collapsed'),
      });
    } else {
      measured.set(node.id, { w: def.w, h: def.h, collapsed: Boolean(node.collapsed) });
    }
  }
  return measured;
}

function getEffectiveBox(node, measuredBoxes) {
  const def = getDefaultNodeDimensions(node);
  const m = measuredBoxes?.get(node.id);
  const w = m?.w || def.w;
  let h;
  if (node.collapsed) {
    h = m && m.collapsed ? m.h : 74;
  } else {
    h = m && !m.collapsed ? m.h : def.h;
  }
  return { w, h };
}

export function captureLayoutSnapshot(graph) {
  if (!graph) return null;
  const nodes = {};
  for (const [id, n] of Object.entries(graph.nodes || {})) {
    nodes[id] = {
      x: n.x || 0,
      y: n.y || 0,
      collapsed: Boolean(n.collapsed),
      stackId: n.stackId || null,
      manualStackId: n.manualStackId || null,
      stackOrder: n.stackOrder ?? null,
    };
  }
  return {
    layoutMode: graph.layoutMode || null,
    stackActive: graph.stackActive ? { ...graph.stackActive } : {},
    nodes,
    edges: (graph.edges || []).map((e) => ({
      id: e.id,
      fromPort: e.fromPort || 'right',
      toPort: e.toPort || 'left',
    })),
  };
}

export function restoreLayoutSnapshot(graph, snapshot) {
  if (!graph || !snapshot) return false;
  graph.layoutMode = snapshot.layoutMode || null;
  graph.stackActive = snapshot.stackActive ? { ...snapshot.stackActive } : {};
  for (const [id, saved] of Object.entries(snapshot.nodes || {})) {
    const n = graph.nodes?.[id];
    if (!n) continue;
    n.x = saved.x;
    n.y = saved.y;
    n.collapsed = Boolean(saved.collapsed);
    if (saved.stackId) n.stackId = saved.stackId;
    else delete n.stackId;
    if (saved.manualStackId) n.manualStackId = saved.manualStackId;
    else delete n.manualStackId;
    if (saved.stackOrder != null) n.stackOrder = saved.stackOrder;
    else delete n.stackOrder;
  }
  const edgeMap = new Map((snapshot.edges || []).map((e) => [e.id, e]));
  for (const edge of graph.edges || []) {
    const saved = edgeMap.get(edge.id);
    if (saved) {
      edge.fromPort = saved.fromPort;
      edge.toPort = saved.toPort;
    }
  }
  return true;
}

export function getStackGroups(graph) {
  const byId = new Map();
  for (const node of Object.values(graph?.nodes || {})) {
    if (!node?.stackId) continue;
    if (!byId.has(node.stackId)) byId.set(node.stackId, []);
    byId.get(node.stackId).push(node);
  }

  const groups = new Map();
  for (const [stackId, rawMembers] of byId.entries()) {
    if (rawMembers.length < 2) continue;
    const members = [...rawMembers].sort(
      (a, b) => (a.stackOrder ?? a.index ?? 0) - (b.stackOrder ?? b.index ?? 0)
    );
    const savedActive = graph.stackActive?.[stackId];
    let activeId = members.some((m) => m.id === savedActive) ? savedActive : null;
    if (!activeId && graph.activeNodeId && members.some((m) => m.id === graph.activeNodeId)) {
      activeId = graph.activeNodeId;
    }
    if (!activeId) {
      activeId = stackId.startsWith('stack_sidecar_')
        ? members[members.length - 1].id
        : members[0].id;
    }
    groups.set(stackId, { stackId, members, activeId });
  }
  return groups;
}

export function getOrderedStackMembers(group) {
  if (!group) return [];
  const activeIdx = group.members.findIndex((m) => m.id === group.activeId);
  if (activeIdx <= 0) return group.members;
  return [
    group.members[activeIdx],
    ...group.members.slice(activeIdx + 1),
    ...group.members.slice(0, activeIdx),
  ];
}

export function applyStackPositions(graph, group, baseX, baseY) {
  const ordered = getOrderedStackMembers(group);
  ordered.forEach((member, idx) => {
    const peek = Math.min(idx, STACK_MAX_PEEK) * STACK_PEEK_OFFSET;
    member.x = Math.round(baseX + peek);
    member.y = Math.round(baseY + peek);
  });
}

export function setStackActiveCard(graph, stackId, targetNodeId) {
  const groups = getStackGroups(graph);
  const group = groups.get(stackId);
  if (!group || !group.members.some((m) => m.id === targetNodeId)) return false;

  const prevTop = graph.nodes[group.activeId] || group.members[0];
  const baseX = prevTop?.x ?? 80;
  const baseY = prevTop?.y ?? 120;

  if (!graph.stackActive) graph.stackActive = {};
  graph.stackActive[stackId] = targetNodeId;
  group.activeId = targetNodeId;
  applyStackPositions(graph, group, baseX, baseY);
  return true;
}

export function cycleStackCard(graph, stackId, delta = 1) {
  const groups = getStackGroups(graph);
  const group = groups.get(stackId);
  if (!group || group.members.length < 2) return false;
  const curIdx = Math.max(0, group.members.findIndex((m) => m.id === group.activeId));
  const nextIdx = (curIdx + delta + group.members.length) % group.members.length;
  return setStackActiveCard(graph, stackId, group.members[nextIdx].id);
}

export function fanOutStack(graph, stackId, measuredBoxes = null) {
  const groups = getStackGroups(graph);
  const group = groups.get(stackId);
  if (!group) return false;

  const top = graph.nodes[group.activeId] || group.members[0];
  let cursorX = top?.x ?? 80;
  const baseY = top?.y ?? 120;
  const gap = 28;

  for (const m of group.members) {
    delete m.stackId;
    delete m.manualStackId;
    delete m.stackOrder;
    const box = getEffectiveBox(m, measuredBoxes);
    m.x = Math.round(cursorX);
    m.y = Math.round(baseY);
    cursorX += box.w + gap;
  }
  if (graph.stackActive) delete graph.stackActive[stackId];
  return true;
}

export function stackSelectedNodes(graph, nodeIds) {
  const uniqueIds = Array.from(new Set(nodeIds)).filter((id) => Boolean(graph?.nodes?.[id]));
  if (uniqueIds.length < 2) return null;

  const members = uniqueIds
    .map((id) => graph.nodes[id])
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const stackId = `stack_manual_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  const anchor = members[0];
  const baseX = anchor.x ?? 80;
  const baseY = anchor.y ?? 120;

  members.forEach((m, i) => {
    m.stackId = stackId;
    m.manualStackId = stackId;
    m.stackOrder = i + 1;
  });
  if (!graph.stackActive) graph.stackActive = {};
  graph.stackActive[stackId] = anchor.id;

  const group = getStackGroups(graph).get(stackId);
  if (group) applyStackPositions(graph, group, baseX, baseY);
  return stackId;
}

function isSidecarType(type) {
  return type === 'workspace_tree' || type === 'artifact';
}

function applyAutoGrouping(graph, settings) {
  const nodes = Object.values(graph.nodes || {});
  if (nodes.length === 0) return;

  // Preserve manual stacks; reset auto stacks so setting toggles are reversible
  for (const n of nodes) {
    if (n.manualStackId) {
      n.stackId = n.manualStackId;
    } else {
      delete n.stackId;
    }
  }

  const { activeNodeIds } = getActivePathHighlight(graph, graph.activeNodeId);
  const hasActive = Boolean(graph.activeNodeId && graph.nodes[graph.activeNodeId]);

  if (settings?.autoCollapseInactive && hasActive) {
    for (const n of nodes) {
      n.collapsed = !activeNodeIds.has(n.id);
    }
  }

  // 1. Stack sidecar outputs per reasoning node
  if (settings?.stackSidecarOutputs) {
    for (const n of nodes) {
      if (n.type !== 'reasoning') continue;
      const sidecars = getChildrenIds(graph, n.id)
        .map((cid) => graph.nodes[cid])
        .filter((c) => c && isSidecarType(c.type) && !c.manualStackId)
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (sidecars.length >= 2) {
        const sid = `stack_sidecar_${n.id}`;
        sidecars.forEach((sc, idx) => {
          sc.stackId = sid;
          sc.stackOrder = idx + 1;
        });
      }
    }
  }

  // 2. Stack inactive sibling branches
  if (settings?.stackInactiveBranches && hasActive) {
    const branchRoots = [];
    for (const activeId of activeNodeIds) {
      const node = graph.nodes[activeId];
      if (!node || isSidecarType(node.type)) continue;
      for (const cid of getChildrenIds(graph, activeId)) {
        const child = graph.nodes[cid];
        if (!child || isSidecarType(child.type)) continue;
        if (!activeNodeIds.has(cid)) branchRoots.push(cid);
      }
    }

    // Also include completely disconnected root trees that don't touch activeNodeIds
    const hasIncoming = new Set((graph.edges || []).map((e) => e.to));
    for (const n of nodes) {
      if (!hasIncoming.has(n.id) && !activeNodeIds.has(n.id)) {
        const sub = getSubtreeIds(graph, n.id);
        let touchesActive = false;
        for (const id of sub) {
          if (activeNodeIds.has(id)) {
            touchesActive = true;
            break;
          }
        }
        if (!touchesActive) branchRoots.push(n.id);
      }
    }

    for (const rootId of branchRoots) {
      const subIds = Array.from(getSubtreeIds(graph, rootId));
      const members = subIds
        .map((id) => graph.nodes[id])
        .filter((m) => m && !m.manualStackId && !m.stackId && !activeNodeIds.has(m.id))
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (members.length >= 2) {
        const sid = `stack_branch_${rootId}`;
        members.forEach((m, idx) => {
          m.stackId = sid;
          m.stackOrder = idx + 1;
        });
      }
    }
  }

  // 3. Stack older linear turns along chains (keeping the latest turn expanded)
  if (settings?.stackOldTurns) {
    const hasIncoming = new Set((graph.edges || []).map((e) => e.to));
    const spineRoots = nodes
      .filter((n) => !hasIncoming.has(n.id) && !isSidecarType(n.type))
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    const visited = new Set();
    const walkLinearSegment = (startId) => {
      const segment = [];
      let curId = startId;
      while (curId && !visited.has(curId)) {
        const cur = graph.nodes[curId];
        if (!cur || isSidecarType(cur.type)) break;
        visited.add(curId);
        segment.push(cur);

        const spineChildren = getChildrenIds(graph, curId)
          .map((cid) => graph.nodes[cid])
          .filter((c) => c && !isSidecarType(c.type));

        if (spineChildren.length === 1) {
          curId = spineChildren[0].id;
        } else {
          // Fork or end of segment; process segment then recurse on forks
          if (segment.length >= 4) {
            // Keep the last 2 spine nodes (latest Prompt + Reasoning) expanded
            const older = segment
              .slice(0, segment.length - 2)
              .filter((m) => !m.manualStackId && !m.stackId);
            if (older.length >= 2) {
              const sid = `stack_turns_${startId}`;
              older.forEach((m, idx) => {
                m.stackId = sid;
                m.stackOrder = idx + 1;
              });
            }
          }
          for (const fork of spineChildren) walkLinearSegment(fork.id);
          return;
        }
      }
      if (segment.length >= 4) {
        const older = segment
          .slice(0, segment.length - 2)
          .filter((m) => !m.manualStackId && !m.stackId);
        if (older.length >= 2) {
          const sid = `stack_turns_${startId}`;
          older.forEach((m, idx) => {
            m.stackId = sid;
            m.stackOrder = idx + 1;
          });
        }
      }
    };

    for (const root of spineRoots) {
      walkLinearSegment(root.id);
    }
  }
}

function buildUnitModel(graph, measuredBoxes) {
  const stackGroups = getStackGroups(graph);
  const nodeToUnit = new Map();
  const units = new Map();

  for (const [stackId, group] of stackGroups.entries()) {
    let maxW = 0;
    let maxH = 0;
    let hasSpine = false;
    let minIndex = Infinity;

    for (const m of group.members) {
      nodeToUnit.set(m.id, stackId);
      const box = getEffectiveBox(m, measuredBoxes);
      maxW = Math.max(maxW, box.w);
      maxH = Math.max(maxH, box.h);
      if (!isSidecarType(m.type)) hasSpine = true;
      if ((m.index ?? 0) < minIndex) minIndex = m.index ?? 0;
    }

    const peekCount = Math.min(group.members.length - 1, STACK_MAX_PEEK);
    units.set(stackId, {
      id: stackId,
      isStack: true,
      group,
      repNode: graph.nodes[group.activeId] || group.members[0],
      w: maxW + peekCount * STACK_PEEK_OFFSET,
      h: maxH + peekCount * STACK_PEEK_OFFSET + STACK_DECK_BAR_H,
      isSidecar: !hasSpine,
      order: minIndex,
      spineChildren: [],
      sidecarChildren: [],
      parents: new Set(),
    });
  }

  for (const node of Object.values(graph.nodes || {})) {
    if (nodeToUnit.has(node.id)) continue;
    nodeToUnit.set(node.id, node.id);
    const box = getEffectiveBox(node, measuredBoxes);
    units.set(node.id, {
      id: node.id,
      isStack: false,
      group: null,
      repNode: node,
      w: box.w,
      h: box.h,
      isSidecar: isSidecarType(node.type),
      order: node.index ?? 0,
      spineChildren: [],
      sidecarChildren: [],
      parents: new Set(),
    });
  }

  const seenEdges = new Set();
  for (const edge of graph.edges || []) {
    const fromU = nodeToUnit.get(edge.from);
    const toU = nodeToUnit.get(edge.to);
    if (!fromU || !toU || fromU === toU) continue;
    const key = `${fromU}->${toU}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);

    const parentUnit = units.get(fromU);
    const childUnit = units.get(toU);
    if (!parentUnit || !childUnit) continue;
    childUnit.parents.add(fromU);
    if (childUnit.isSidecar) parentUnit.sidecarChildren.push(toU);
    else parentUnit.spineChildren.push(toU);
  }

  for (const u of units.values()) {
    u.spineChildren.sort((a, b) => units.get(a).order - units.get(b).order);
    u.sidecarChildren.sort((a, b) => units.get(a).order - units.get(b).order);
  }

  return { units, nodeToUnit };
}

function positionUnit(graph, unit, x, y) {
  unit.x = Math.round(x);
  unit.y = Math.round(y);
  if (unit.isStack && unit.group) {
    applyStackPositions(graph, unit.group, unit.x, unit.y);
  } else if (unit.repNode) {
    unit.repNode.x = unit.x;
    unit.repNode.y = unit.y;
  }
}

function layoutTidyTree(graph, model, gaps) {
  const { units } = model;
  const visited = new Set();

  // Compute bounding box height & sidecar column width for each subtree
  const measureSubtree = (uid) => {
    const u = units.get(uid);
    if (!u || visited.has(uid)) return { h: 0 };
    visited.add(uid);

    let sidecarH = 0;
    let sidecarMaxW = 0;
    if (u.sidecarChildren.length > 0) {
      u.sidecarChildren.forEach((sid, idx) => {
        const su = units.get(sid);
        if (!su) return;
        sidecarMaxW = Math.max(sidecarMaxW, su.w);
        sidecarH += su.h + (idx > 0 ? gaps.sidecarGap : 0);
      });
    }

    let childrenH = 0;
    u.spineChildren.forEach((cid, idx) => {
      const ch = measureSubtree(cid);
      childrenH += ch.h + (idx > 0 ? gaps.rowGap : 0);
    });

    const selfBlockH = Math.max(u.h, sidecarH);
    u._subtreeH = Math.max(selfBlockH, childrenH);
    u._sidecarMaxW = sidecarMaxW;
    return { h: u._subtreeH };
  };

  const roots = Array.from(units.values())
    .filter((u) => u.parents.size === 0)
    .sort((a, b) => a.order - b.order);

  // Include any unreached nodes in case of disconnected/cyclic subgraphs
  for (const u of roots) measureSubtree(u.id);
  for (const u of units.values()) {
    if (!visited.has(u.id)) {
      roots.push(u);
      measureSubtree(u.id);
    }
  }

  const placed = new Set();
  const placeSubtree = (uid, startX, startY) => {
    const u = units.get(uid);
    if (!u || placed.has(uid)) return;
    placed.add(uid);

    const selfY = startY;
    positionUnit(graph, u, startX, selfY);

    // Sidecars sit immediately to the right of this node
    let nextColX = startX + u.w + gaps.colGap;
    if (u.sidecarChildren.length > 0) {
      let sy = selfY;
      for (const sid of u.sidecarChildren) {
        const su = units.get(sid);
        if (!su || placed.has(sid)) continue;
        placed.add(sid);
        positionUnit(graph, su, nextColX, sy);
        sy += su.h + gaps.sidecarGap;
      }
      nextColX += u._sidecarMaxW + gaps.colGap;
    }

    let childY = startY;
    for (const cid of u.spineChildren) {
      const cu = units.get(cid);
      if (!cu || placed.has(cid)) continue;
      placeSubtree(cid, nextColX, childY);
      childY += cu._subtreeH + gaps.rowGap;
    }
  };

  let rootY = 100;
  for (const root of roots) {
    if (placed.has(root.id)) continue;
    placeSubtree(root.id, 80, rootY);
    rootY += (root._subtreeH || root.h) + gaps.branchGap;
  }

  for (const edge of graph.edges || []) {
    edge.fromPort = 'right';
    edge.toPort = 'left';
  }
}

function layoutVerticalThread(graph, model, gaps) {
  const { units, nodeToUnit } = model;
  const visited = new Set();

  // Compute column width required for each vertical subtree
  const measureColumn = (uid) => {
    const u = units.get(uid);
    if (!u || visited.has(uid)) return { w: 0 };
    visited.add(uid);

    let sidecarW = 0;
    for (const sid of u.sidecarChildren) {
      const su = units.get(sid);
      if (su) sidecarW = Math.max(sidecarW, su.w);
    }
    const selfRowW = u.w + (sidecarW > 0 ? gaps.colGap * 0.75 + sidecarW : 0);

    let branchColsW = 0;
    if (u.spineChildren.length > 0) {
      u.spineChildren.forEach((cid, idx) => {
        const cw = measureColumn(cid).w;
        if (idx === 0) branchColsW = Math.max(selfRowW, cw);
        else branchColsW += gaps.branchGap + cw;
      });
    } else {
      branchColsW = selfRowW;
    }

    u._selfRowW = selfRowW;
    u._colW = Math.max(selfRowW, branchColsW);
    return { w: u._colW };
  };

  const roots = Array.from(units.values())
    .filter((u) => u.parents.size === 0)
    .sort((a, b) => a.order - b.order);

  for (const u of roots) measureColumn(u.id);
  for (const u of units.values()) {
    if (!visited.has(u.id)) {
      roots.push(u);
      measureColumn(u.id);
    }
  }

  const placed = new Set();
  const placeColumn = (uid, colX, startY) => {
    const u = units.get(uid);
    if (!u || placed.has(uid)) return;
    placed.add(uid);

    positionUnit(graph, u, colX, startY);

    let sidecarH = 0;
    if (u.sidecarChildren.length > 0) {
      const sx = colX + u.w + Math.round(gaps.colGap * 0.75);
      let sy = startY;
      u.sidecarChildren.forEach((sid, idx) => {
        const su = units.get(sid);
        if (!su || placed.has(sid)) return;
        placed.add(sid);
        positionUnit(graph, su, sx, sy);
        sy += su.h + gaps.sidecarGap;
        sidecarH += su.h + (idx > 0 ? gaps.sidecarGap : 0);
      });
    }

    const rowBottom = startY + Math.max(u.h, sidecarH);
    const nextY = rowBottom + gaps.rowGap;

    if (u.spineChildren.length > 0) {
      // Primary continuation flows straight down
      const primaryId = u.spineChildren[0];
      if (!placed.has(primaryId)) {
        placeColumn(primaryId, colX, nextY);
      }
      // Parallel forks open adjacent columns to the right
      let forkX = colX + (u._selfRowW || u.w) + gaps.branchGap;
      for (let i = 1; i < u.spineChildren.length; i++) {
        const fid = u.spineChildren[i];
        const fu = units.get(fid);
        if (!fu || placed.has(fid)) continue;
        placeColumn(fid, forkX, nextY);
        forkX += (fu._colW || fu.w) + gaps.branchGap;
      }
    }
  };

  let rootX = 80;
  for (const root of roots) {
    if (placed.has(root.id)) continue;
    placeColumn(root.id, rootX, 80);
    rootX += (root._colW || root.w) + gaps.branchGap;
  }

  for (const edge of graph.edges || []) {
    const fromUid = nodeToUnit.get(edge.from);
    const toUid = nodeToUnit.get(edge.to);
    const fu = units.get(fromUid);
    const tu = units.get(toUid);
    if (!fu || !tu) continue;
    if (tu.isSidecar) {
      edge.fromPort = 'right';
      edge.toPort = 'left';
    } else if (Math.abs((tu.x || 0) - (fu.x || 0)) < 24) {
      edge.fromPort = 'bottom';
      edge.toPort = 'top';
    } else {
      edge.fromPort = 'right';
      edge.toPort = 'top';
    }
  }
}

function layoutOutputsGallery(graph, model, gaps) {
  const { units, nodeToUnit } = model;
  const spineUnits = Array.from(units.values())
    .filter((u) => !u.isSidecar)
    .sort((a, b) => a.order - b.order);
  const outputUnits = Array.from(units.values())
    .filter((u) => u.isSidecar)
    .sort((a, b) => a.order - b.order);

  // Left conversation rail
  let railY = 80;
  let railMaxW = 440;
  for (const u of spineUnits) {
    positionUnit(graph, u, 80, railY);
    railMaxW = Math.max(railMaxW, u.w);
    railY += u.h + gaps.rowGap;
  }

  // Right deliverables grid (2-3 columns depending on width)
  const galleryStartX = 80 + railMaxW + gaps.colGap * 1.2;
  const maxGridWidth = 1080;
  let gx = galleryStartX;
  let gy = 80;
  let rowMaxH = 0;

  for (const u of outputUnits) {
    if (gx > galleryStartX && gx + u.w - galleryStartX > maxGridWidth) {
      gx = galleryStartX;
      gy += rowMaxH + gaps.galleryGap;
      rowMaxH = 0;
    }
    positionUnit(graph, u, gx, gy);
    gx += u.w + gaps.galleryGap;
    rowMaxH = Math.max(rowMaxH, u.h);
  }

  for (const edge of graph.edges || []) {
    const fu = units.get(nodeToUnit.get(edge.from));
    const tu = units.get(nodeToUnit.get(edge.to));
    if (!fu || !tu) continue;
    if (tu.isSidecar) {
      edge.fromPort = 'right';
      edge.toPort = 'left';
    } else {
      edge.fromPort = 'bottom';
      edge.toPort = 'top';
    }
  }
}

export function organiseGraph(graph, settings = {}, measuredBoxes = null, { forceMode = null } = {}) {
  if (!graph || !graph.nodes || Object.keys(graph.nodes).length === 0) {
    return { changed: false, mode: settings?.canvasLayoutMode || 'tidy_tree' };
  }

  const configuredMode = forceMode || settings?.canvasLayoutMode || 'tidy_tree';
  const mode = configuredMode === 'freeform' ? (forceMode ? 'tidy_tree' : 'freeform') : configuredMode;

  applyAutoGrouping(graph, settings);

  if (mode === 'freeform') {
    graph.layoutMode = 'freeform';
    return { changed: false, mode };
  }

  const gaps = DENSITY_PRESETS[settings?.layoutDensity] || DENSITY_PRESETS.balanced;
  const model = buildUnitModel(graph, measuredBoxes);

  if (mode === 'vertical_thread') {
    layoutVerticalThread(graph, model, gaps);
  } else if (mode === 'outputs_gallery') {
    layoutOutputsGallery(graph, model, gaps);
  } else {
    layoutTidyTree(graph, model, gaps);
  }

  graph.layoutMode = mode;
  return { changed: true, mode };
}
