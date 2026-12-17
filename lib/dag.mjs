// Shared DAG graph utilities for Loom (used by both Node backend and browser ES modules).
// Kept dependency-free so server.mjs, folder-memory.mjs, and browser modules share one source of truth.

export function sanitiseArtifactContent(type, raw) {
  let content = String(raw || '').trim();
  const fenceMatch = content.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)(?:\r?\n```)?$/);
  if (fenceMatch) {
    content = fenceMatch[1].trim();
  }
  if (type === 'svg') {
    content = content.replace(/^\s*<\?xml[^>]*\?>\s*/i, '').replace(/^\s*<!DOCTYPE[^>]*>\s*/i, '');
    if (/xmlns\s*=\s*["'][^"']*["']/i.test(content)) {
      content = content.replace(/xmlns\s*=\s*["'][^"']*["']/i, 'xmlns="http://www.w3.org/2000/svg"');
    } else {
      content = content.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    if (!/viewBox\s*=/i.test(content)) {
      const wMatch = content.match(/<svg\b[^>]*\bwidth=["'](\d+(?:\.\d+)?)(?:px)?["']/i);
      const hMatch = content.match(/<svg\b[^>]*\bheight=["'](\d+(?:\.\d+)?)(?:px)?["']/i);
      if (wMatch && hMatch) {
        content = content.replace(/<svg\b/i, `<svg viewBox="0 0 ${wMatch[1]} ${hMatch[1]}"`);
      }
    }
  }
  return content;
}

export function extractArtifactsFromContent(text) {
  const found = [];
  const str = String(text || '');
  const closedRegex = /<artifact\s+([^>]*)>([\s\S]*?)<\/artifact>/gi;
  let lastIndex = 0;
  let match;
  while ((match = closedRegex.exec(str)) !== null) {
    const attrs = match[1] || '';
    const titleMatch = attrs.match(/title=["']([^"']+)["']/i);
    const typeMatch = attrs.match(/type=["']([^"']+)["']/i);
    const type = (typeMatch ? typeMatch[1] : 'html').toLowerCase();
    found.push({
      title: titleMatch ? titleMatch[1] : 'Artifact',
      type,
      incomplete: false,
      content: sanitiseArtifactContent(type, match[2] || ''),
    });
    lastIndex = closedRegex.lastIndex;
  }
  const tail = str.slice(lastIndex);
  const openMatch = tail.match(/<artifact\s+([^>]*)>([\s\S]*)$/i);
  if (openMatch) {
    const attrs = openMatch[1] || '';
    const titleMatch = attrs.match(/title=["']([^"']+)["']/i);
    const typeMatch = attrs.match(/type=["']([^"']+)["']/i);
    const type = (typeMatch ? typeMatch[1] : 'html').toLowerCase();
    found.push({
      title: titleMatch ? titleMatch[1] : 'Artifact',
      type,
      incomplete: true,
      content: sanitiseArtifactContent(type, openMatch[2] || ''),
    });
  }
  return found;
}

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

export function isDagChat(raw) {
  return Boolean(raw && typeof raw === 'object' && raw.nodes && !Array.isArray(raw.nodes) && Array.isArray(raw.edges));
}

export function convertLegacyChatToDag(raw) {
  const id = raw?.id || `chat_${Date.now()}`;
  const title = raw?.title || 'New Canvas';
  const folderId = raw?.folderId || null;
  const model = raw?.model || '';
  const updatedAt = raw?.updatedAt || Date.now();
  const messages = Array.isArray(raw?.messages) ? raw.messages : [];

  const nodes = {};
  const edges = [];
  let prevAnchorId = null;
  let cursorX = 80;
  const baseY = 120;
  let seq = 1;

  const makeEdge = (from, to, fromPort = 'right', toPort = 'left') => {
    edges.push({
      id: `edge_${from}_${to}`,
      from,
      to,
      fromPort,
      toPort,
    });
  };

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.isCompactionSummary) {
      const nodeId = `node_sum_${i + 1}`;
      nodes[nodeId] = {
        id: nodeId,
        type: 'reasoning',
        subtype: 'compaction_summary',
        index: seq++,
        x: cursorX,
        y: baseY + 40,
        width: 440,
        createdAt: updatedAt,
        data: {
          content: msg.content || '',
          reasoning: '',
          toolEvents: [],
          speedText: `${msg.compactedCount || 0} messages summarised`,
          isCompactionSummary: true,
          compactedCount: msg.compactedCount || 0,
        },
      };
      if (prevAnchorId) makeEdge(prevAnchorId, nodeId);
      prevAnchorId = nodeId;
      cursorX += 520;
      continue;
    }

    if (msg.role === 'user') {
      const nodeId = `node_p_${i + 1}`;
      nodes[nodeId] = {
        id: nodeId,
        type: 'prompt',
        subtype: 'task_definition',
        index: seq++,
        x: cursorX,
        y: baseY,
        width: 340,
        createdAt: updatedAt,
        data: {
          content: msg.content || '',
          images: Array.isArray(msg.images) ? msg.images : [],
          skills: [],
        },
      };
      if (prevAnchorId) makeEdge(prevAnchorId, nodeId);
      prevAnchorId = nodeId;
      cursorX += 420;
      continue;
    }

    if (msg.role === 'assistant') {
      const rId = `node_r_${i + 1}`;
      const toolEvents = Array.isArray(msg.toolEvents) ? msg.toolEvents : [];
      nodes[rId] = {
        id: rId,
        type: 'reasoning',
        subtype: 'tool_trace',
        index: seq++,
        x: cursorX,
        y: baseY + 60,
        width: 440,
        createdAt: updatedAt,
        data: {
          content: msg.content || '',
          reasoning: msg.reasoning || '',
          toolEvents,
          speedText: msg.speedText || '',
          thinkingLevel: 'legacy',
        },
      };
      if (prevAnchorId) makeEdge(prevAnchorId, rId);

      const touchedFiles = extractTouchedFilesFromToolEvents(toolEvents);
      const artifacts = extractArtifactsFromContent(msg.content || '');
      let sidecarOffsetY = 0;

      if (touchedFiles.length > 0) {
        const fId = `node_f_${i + 1}`;
        nodes[fId] = {
          id: fId,
          type: 'workspace_tree',
          subtype: 'file_tree',
          index: seq++,
          x: cursorX + 520,
          y: baseY + sidecarOffsetY,
          width: 400,
          createdAt: updatedAt,
          data: {
            touchedFiles,
            activePath: touchedFiles[touchedFiles.length - 1]?.path || null,
          },
        };
        makeEdge(rId, fId);
        sidecarOffsetY += 340;
      }

      artifacts.forEach((art, aIdx) => {
        const aId = `node_a_${i + 1}_${aIdx + 1}`;
        nodes[aId] = {
          id: aId,
          type: 'artifact',
          subtype: art.type || 'html',
          index: seq++,
          x: cursorX + 520,
          y: baseY + sidecarOffsetY,
          width: 480,
          height: 380,
          createdAt: updatedAt,
          data: {
            title: art.title,
            type: art.type,
            content: art.content,
            incomplete: art.incomplete,
          },
        };
        makeEdge(rId, aId);
        sidecarOffsetY += 430;
      });

      prevAnchorId = rId;
      cursorX += touchedFiles.length > 0 || artifacts.length > 0 ? 1040 : 520;
    }
  }

  return {
    id,
    title,
    folderId,
    model,
    updatedAt,
    viewport: { x: 80, y: 120, zoom: 1 },
    activeNodeId: prevAnchorId,
    nodes,
    edges,
  };
}

export function ensureDagChat(raw) {
  if (isDagChat(raw)) {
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
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  if (!startNodeId || !nodes[startNodeId]) return [];

  const parentMap = new Map();
  for (const edge of edges) {
    if (edge?.to && edge?.from && !parentMap.has(edge.to)) {
      parentMap.set(edge.to, edge.from);
    }
  }

  const chain = [];
  const visited = new Set();
  let cur = startNodeId;
  while (cur && nodes[cur] && !visited.has(cur)) {
    visited.add(cur);
    chain.push(cur);
    cur = parentMap.get(cur) || null;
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

export function resolveAncestorMessages(rawChat, targetNodeId = null, { fallbackToLast = true } = {}) {
  const dag = ensureDagChat(rawChat);
  let effectiveTarget = null;
  if (targetNodeId && dag.nodes[targetNodeId]) {
    effectiveTarget = targetNodeId;
  } else if (dag.activeNodeId && dag.nodes[dag.activeNodeId]) {
    effectiveTarget = dag.activeNodeId;
  } else if (fallbackToLast && !targetNodeId) {
    effectiveTarget = Object.keys(dag.nodes).pop() || null;
  }

  if (!effectiveTarget) return [];

  const chainIds = resolveAncestorChainIds(dag, effectiveTarget);
  const messages = [];
  for (const nid of chainIds) {
    const node = dag.nodes[nid];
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
