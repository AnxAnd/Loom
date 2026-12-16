import { extractArtifactsFromText } from './artifacts.js';

export function extractTouchedFilesFromToolEvents(toolEvents) {
  const touched = [];
  const seen = new Map();
  for (const te of toolEvents || []) {
    const name = te?.name || '';
    const args = te?.args || {};
    if (['read_file', 'write_file', 'append_file', 'edit_file', 'list_files'].includes(name)) {
      const filePath = args.path || '.';
      if (!seen.has(filePath)) {
        const entry = { path: filePath, action: name, isError: Boolean(te.isError) };
        seen.set(filePath, entry);
        touched.push(entry);
      } else {
        const existing = seen.get(filePath);
        existing.action = name;
        existing.isError = Boolean(te.isError);
      }
    }
  }
  return touched;
}

export function createEmptyGraph({ id = null, title = 'New Canvas', folderId = null, model = '' } = {}) {
  return {
    id: id || `chat_${Date.now()}`,
    title,
    folderId: folderId || null,
    model: model || '',
    updatedAt: Date.now(),
    viewport: { x: 80, y: 120, zoom: 1 },
    activeNodeId: null,
    nodes: {},
    edges: [],
  };
}

export function isDagGraph(raw) {
  return Boolean(raw && typeof raw === 'object' && raw.nodes && !Array.isArray(raw.nodes) && Array.isArray(raw.edges));
}

export function convertLegacyChatToDag(raw) {
  const graph = createEmptyGraph({
    id: raw?.id,
    title: raw?.title || 'New Canvas',
    folderId: raw?.folderId || null,
    model: raw?.model || '',
  });
  graph.updatedAt = raw?.updatedAt || Date.now();
  const messages = Array.isArray(raw?.messages) ? raw.messages : [];

  let prevAnchorId = null;
  let cursorX = 80;
  const baseY = 120;
  let seq = 1;

  const link = (from, to) => {
    graph.edges.push({
      id: `edge_${from}_${to}`,
      from,
      to,
      fromPort: 'right',
      toPort: 'left',
    });
  };

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.isCompactionSummary) {
      const nodeId = `node_sum_${i + 1}`;
      graph.nodes[nodeId] = {
        id: nodeId,
        type: 'reasoning',
        subtype: 'compaction_summary',
        index: seq++,
        x: cursorX,
        y: baseY + 40,
        width: 440,
        createdAt: graph.updatedAt,
        data: {
          content: msg.content || '',
          reasoning: '',
          toolEvents: [],
          speedText: `${msg.compactedCount || 0} messages summarised`,
          isCompactionSummary: true,
          compactedCount: msg.compactedCount || 0,
        },
      };
      if (prevAnchorId) link(prevAnchorId, nodeId);
      prevAnchorId = nodeId;
      cursorX += 520;
      continue;
    }

    if (msg.role === 'user') {
      const nodeId = `node_p_${i + 1}`;
      graph.nodes[nodeId] = {
        id: nodeId,
        type: 'prompt',
        subtype: 'task_definition',
        index: seq++,
        x: cursorX,
        y: baseY,
        width: 340,
        createdAt: graph.updatedAt,
        data: {
          content: msg.content || '',
          images: Array.isArray(msg.images) ? msg.images : [],
          skills: [],
        },
      };
      if (prevAnchorId) link(prevAnchorId, nodeId);
      prevAnchorId = nodeId;
      cursorX += 420;
      continue;
    }

    if (msg.role === 'assistant') {
      const rId = `node_r_${i + 1}`;
      const toolEvents = Array.isArray(msg.toolEvents) ? msg.toolEvents : [];
      graph.nodes[rId] = {
        id: rId,
        type: 'reasoning',
        subtype: 'tool_trace',
        index: seq++,
        x: cursorX,
        y: baseY + 60,
        width: 440,
        createdAt: graph.updatedAt,
        data: {
          content: msg.content || '',
          reasoning: msg.reasoning || '',
          toolEvents,
          speedText: msg.speedText || '',
          thinkingLevel: 'legacy',
        },
      };
      if (prevAnchorId) link(prevAnchorId, rId);

      const touchedFiles = extractTouchedFilesFromToolEvents(toolEvents);
      const artifacts = extractArtifactsFromText(msg.content || '');
      let sidecarOffsetY = 0;

      if (touchedFiles.length > 0) {
        const fId = `node_f_${i + 1}`;
        graph.nodes[fId] = {
          id: fId,
          type: 'workspace_tree',
          subtype: 'file_tree',
          index: seq++,
          x: cursorX + 520,
          y: baseY + sidecarOffsetY,
          width: 400,
          createdAt: graph.updatedAt,
          data: {
            touchedFiles,
            activePath: touchedFiles[touchedFiles.length - 1]?.path || null,
          },
        };
        link(rId, fId);
        sidecarOffsetY += 340;
      }

      artifacts.forEach((art, aIdx) => {
        const aId = `node_a_${i + 1}_${aIdx + 1}`;
        graph.nodes[aId] = {
          id: aId,
          type: 'artifact',
          subtype: art.type || 'html',
          index: seq++,
          x: cursorX + 520,
          y: baseY + sidecarOffsetY,
          width: 480,
          height: 380,
          createdAt: graph.updatedAt,
          data: {
            title: art.title,
            type: art.type,
            content: art.content,
            incomplete: art.incomplete,
          },
        };
        link(rId, aId);
        sidecarOffsetY += 430;
      });

      prevAnchorId = rId;
      cursorX += touchedFiles.length > 0 || artifacts.length > 0 ? 1040 : 520;
    }
  }

  graph.activeNodeId = prevAnchorId;
  return graph;
}

export function ensureDagGraph(raw) {
  if (isDagGraph(raw)) {
    return {
      ...raw,
      viewport: raw.viewport || { x: 80, y: 120, zoom: 1 },
      activeNodeId: raw.activeNodeId || null,
      nodes: raw.nodes || {},
      edges: Array.isArray(raw.edges) ? raw.edges : [],
    };
  }
  return convertLegacyChatToDag(raw);
}

export function getNextNodeIndex(graph) {
  let max = 0;
  for (const n of Object.values(graph?.nodes || {})) {
    if (typeof n.index === 'number' && n.index > max) max = n.index;
  }
  return max + 1;
}

export function getParentId(graph, nodeId) {
  const edge = (graph?.edges || []).find((e) => e.to === nodeId);
  return edge ? edge.from : null;
}

export function getChildrenIds(graph, nodeId) {
  return (graph?.edges || []).filter((e) => e.from === nodeId).map((e) => e.to);
}

export function getEffectiveContextParentId(graph, nodeId) {
  if (!nodeId || !graph?.nodes?.[nodeId]) return null;
  let cur = nodeId;
  const guard = new Set();
  while (cur && graph.nodes[cur] && !guard.has(cur)) {
    guard.add(cur);
    const n = graph.nodes[cur];
    if (n.type === 'prompt' || n.type === 'reasoning') return cur;
    cur = getParentId(graph, cur);
  }
  return null;
}

export function resolveAncestorChainIds(graph, startNodeId) {
  const nodes = graph?.nodes || {};
  if (!startNodeId || !nodes[startNodeId]) return [];

  const chain = [];
  const visited = new Set();
  let cur = startNodeId;
  while (cur && nodes[cur] && !visited.has(cur)) {
    visited.add(cur);
    chain.push(cur);
    cur = getParentId(graph, cur);
  }
  chain.reverse();
  return chain;
}

export function getActivePathHighlight(graph, activeNodeId) {
  const activeNodeIds = new Set();
  const activeEdgeIds = new Set();
  if (!graph || !activeNodeId || !graph.nodes?.[activeNodeId]) {
    return { activeNodeIds, activeEdgeIds };
  }

  const chain = resolveAncestorChainIds(graph, activeNodeId);
  for (const nid of chain) activeNodeIds.add(nid);

  // Also highlight direct workspace_tree / artifact sidecars of the active reasoning node
  const tailId = getEffectiveContextParentId(graph, activeNodeId);
  if (tailId && graph.nodes[tailId]?.type === 'reasoning') {
    for (const childId of getChildrenIds(graph, tailId)) {
      const child = graph.nodes[childId];
      if (child && (child.type === 'workspace_tree' || child.type === 'artifact')) {
        activeNodeIds.add(childId);
      }
    }
  }

  for (const edge of graph.edges || []) {
    if (activeNodeIds.has(edge.from) && activeNodeIds.has(edge.to)) {
      activeEdgeIds.add(edge.id);
    }
  }
  return { activeNodeIds, activeEdgeIds };
}

export function resolveAncestorMessages(graph, targetNodeId = null) {
  const effectiveTarget = targetNodeId && graph?.nodes?.[targetNodeId]
    ? targetNodeId
    : graph?.activeNodeId || null;
  if (!effectiveTarget) return [];

  const chainIds = resolveAncestorChainIds(graph, effectiveTarget);
  const messages = [];
  for (const nid of chainIds) {
    const node = graph.nodes[nid];
    if (!node) continue;
    if (node.type === 'prompt') {
      messages.push({
        role: 'user',
        content: node.data?.content || '',
        images: Array.isArray(node.data?.images) ? node.data.images : [],
        attachments: Array.isArray(node.data?.attachments) ? node.data.attachments : [],
      });
    } else if (node.type === 'reasoning') {
      if (node.data?._streaming) continue;
      if (node.data?.isCompactionSummary) {
        messages.push({
          role: 'assistant',
          isCompactionSummary: true,
          compactedCount: node.data.compactedCount || 0,
          content: node.data.content || '',
        });
      } else {
        messages.push({
          role: 'assistant',
          content: node.data?.content || '',
          reasoning: node.data?.reasoning || '',
          toolEvents: Array.isArray(node.data?.toolEvents) ? node.data.toolEvents : [],
          speedText: node.data?.speedText || '',
        });
      }
    }
  }
  return messages;
}

export function getSubtreeIds(graph, rootId) {
  const result = new Set();
  if (!graph?.nodes?.[rootId]) return result;
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (result.has(cur)) continue;
    result.add(cur);
    for (const childId of getChildrenIds(graph, cur)) {
      if (!result.has(childId)) queue.push(childId);
    }
  }
  return result;
}

export function pruneSubtree(graph, rootId) {
  if (!graph?.nodes?.[rootId]) return { removedIds: [] };
  const parentId = getParentId(graph, rootId);
  const toRemove = getSubtreeIds(graph, rootId);

  for (const id of toRemove) {
    delete graph.nodes[id];
  }
  graph.edges = (graph.edges || []).filter(
    (e) => !toRemove.has(e.from) && !toRemove.has(e.to)
  );

  if (toRemove.has(graph.activeNodeId)) {
    graph.activeNodeId = parentId && graph.nodes[parentId] ? parentId : Object.keys(graph.nodes)[0] || null;
  }
  return { removedIds: Array.from(toRemove), nextActiveId: graph.activeNodeId };
}

function estimateNodeBox(node) {
  const w = node.width || (node.type === 'prompt' ? 340 : node.type === 'artifact' ? 480 : node.type === 'workspace_tree' ? 400 : 440);
  const h = node.height || (node.type === 'prompt' ? 175 : node.type === 'artifact' ? 390 : node.type === 'workspace_tree' ? 280 : 280);
  return { x: node.x || 0, y: node.y || 0, w, h };
}

function findNonOverlappingPos(graph, targetX, desiredY, width, height) {
  let y = desiredY;
  const existing = Object.values(graph?.nodes || {}).map(estimateNodeBox);
  const gap = 34;
  let shifted = true;
  let guard = 0;
  while (shifted && guard < 40) {
    shifted = false;
    guard++;
    for (const box of existing) {
      const xOverlap = targetX < box.x + box.w + 24 && targetX + width + 24 > box.x;
      const yOverlap = y < box.y + box.h + gap && y + height + gap > box.y;
      if (xOverlap && yOverlap) {
        y = box.y + box.h + gap;
        shifted = true;
      }
    }
  }
  return { x: targetX, y };
}

export function addTurnNodes(graph, { parentId = null, promptText = '', images = [], attachments = [], skills = [], thinkingLevel = 'medium' }) {
  const effectiveParent = getEffectiveContextParentId(graph, parentId);
  const parentNode = effectiveParent ? graph.nodes[effectiveParent] : null;
  const now = Date.now();
  const uid = `${now}_${Math.random().toString(36).slice(2, 6)}`;

  let promptX = 80;
  let promptY = 120;

  if (parentNode) {
    const pBox = estimateNodeBox(parentNode);
    promptX = pBox.x + pBox.w + 88;
    promptY = pBox.y;
  } else if (Object.keys(graph.nodes).length > 0) {
    const maxY = Math.max(...Object.values(graph.nodes).map((n) => estimateNodeBox(n).y + estimateNodeBox(n).h));
    promptX = 80;
    promptY = maxY + 60;
  }

  const pPos = findNonOverlappingPos(graph, promptX, promptY, 340, 180);
  const promptId = `node_p_${uid}`;
  const promptNode = {
    id: promptId,
    type: 'prompt',
    subtype: 'task_definition',
    index: getNextNodeIndex(graph),
    x: pPos.x,
    y: pPos.y,
    width: 340,
    createdAt: now,
    data: {
      content: promptText,
      images: [...images],
      attachments: [...attachments],
      skills: [...skills],
    },
  };
  graph.nodes[promptId] = promptNode;

  if (parentNode) {
    graph.edges.push({
      id: `edge_${parentNode.id}_${promptId}`,
      from: parentNode.id,
      to: promptId,
      fromPort: 'right',
      toPort: 'left',
    });
  }

  const rPos = findNonOverlappingPos(graph, pPos.x + 340 + 88, pPos.y + 44, 440, 280);
  const reasoningId = `node_r_${uid}`;
  const reasoningNode = {
    id: reasoningId,
    type: 'reasoning',
    subtype: 'tool_trace',
    index: getNextNodeIndex(graph),
    x: rPos.x,
    y: rPos.y,
    width: 440,
    createdAt: now,
    data: {
      content: '',
      reasoning: '',
      toolEvents: [],
      speedText: '',
      thinkingLevel,
      _streaming: true,
    },
  };
  graph.nodes[reasoningId] = reasoningNode;
  graph.edges.push({
    id: `edge_${promptId}_${reasoningId}`,
    from: promptId,
    to: reasoningId,
    fromPort: 'right',
    toPort: 'left',
  });

  graph.activeNodeId = reasoningId;
  return { promptNode, reasoningNode };
}

export function upsertSidecarNodes(graph, reasoningId, { touchedFiles = [], artifacts = [] }) {
  const rNode = graph?.nodes?.[reasoningId];
  if (!rNode) return [];

  const createdIds = [];
  const children = getChildrenIds(graph, reasoningId)
    .map((id) => graph.nodes[id])
    .filter(Boolean);

  const rBox = estimateNodeBox(rNode);
  const sidecarX = rBox.x + rBox.w + 92;

  if (touchedFiles.length > 0) {
    let fileNode = children.find((c) => c.type === 'workspace_tree');
    if (!fileNode) {
      const fPos = findNonOverlappingPos(graph, sidecarX, Math.max(40, rBox.y - 60), 400, 280);
      const fileId = `node_f_${reasoningId}`;
      fileNode = {
        id: fileId,
        type: 'workspace_tree',
        subtype: 'file_tree',
        index: getNextNodeIndex(graph),
        x: fPos.x,
        y: fPos.y,
        width: 400,
        createdAt: Date.now(),
        data: {
          touchedFiles,
          activePath: touchedFiles[touchedFiles.length - 1]?.path || null,
        },
      };
      graph.nodes[fileId] = fileNode;
      graph.edges.push({
        id: `edge_${reasoningId}_${fileId}`,
        from: reasoningId,
        to: fileId,
        fromPort: 'right',
        toPort: 'left',
      });
      createdIds.push(fileId);
    } else {
      fileNode.data.touchedFiles = touchedFiles;
      fileNode.data.activePath = touchedFiles[touchedFiles.length - 1]?.path || fileNode.data.activePath;
    }
  }

  const existingArtifacts = children.filter((c) => c.type === 'artifact');
  artifacts.forEach((art, idx) => {
    let artNode = existingArtifacts[idx];
    if (!artNode) {
      const aPos = findNonOverlappingPos(graph, sidecarX, rBox.y + idx * 420, 480, 390);
      const artId = `node_a_${reasoningId}_${idx + 1}`;
      artNode = {
        id: artId,
        type: 'artifact',
        subtype: art.type || 'html',
        index: getNextNodeIndex(graph),
        x: aPos.x,
        y: aPos.y,
        width: 480,
        height: 390,
        createdAt: Date.now(),
        data: {
          title: art.title,
          type: art.type,
          content: art.content,
          incomplete: Boolean(art.incomplete),
        },
      };
      graph.nodes[artId] = artNode;
      graph.edges.push({
        id: `edge_${reasoningId}_${artId}`,
        from: reasoningId,
        to: artId,
        fromPort: 'right',
        toPort: 'left',
      });
      createdIds.push(artId);
    } else {
      artNode.subtype = art.type || 'html';
      artNode.data.title = art.title;
      artNode.data.type = art.type;
      artNode.data.content = art.content;
      artNode.data.incomplete = Boolean(art.incomplete);
    }
  });

  return createdIds;
}
