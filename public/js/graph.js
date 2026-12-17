import {
  extractTouchedFilesFromToolEvents,
  isDagChat,
  convertLegacyChatToDag,
  ensureDagChat,
  getParentId,
  getChildrenIds,
  getEffectiveContextParentId,
  resolveAncestorChainIds,
  resolveAncestorMessages as resolveDagAncestorMessages,
  getActivePathHighlight,
  getSubtreeIds,
  pruneSubtree,
} from '/shared/dag.mjs';

export {
  extractTouchedFilesFromToolEvents,
  isDagChat,
  isDagChat as isDagGraph,
  convertLegacyChatToDag,
  ensureDagChat,
  ensureDagChat as ensureDagGraph,
  getParentId,
  getChildrenIds,
  getEffectiveContextParentId,
  resolveAncestorChainIds,
  getActivePathHighlight,
  getSubtreeIds,
  pruneSubtree,
};

export function resolveAncestorMessages(graph, targetNodeId = null) {
  return resolveDagAncestorMessages(graph, targetNodeId, { fallbackToLast: false });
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

export function getNextNodeIndex(graph) {
  let max = 0;
  for (const n of Object.values(graph?.nodes || {})) {
    if (typeof n.index === 'number' && n.index > max) max = n.index;
  }
  return max + 1;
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
