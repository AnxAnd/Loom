// Shared API client, formatting helpers, and global Loom application state

export const state = {
  settings: null,
  models: [],
  hardware: null,
  llamaOnline: false,
  isModelLoading: false,
  isProcessing: false,
  chats: [],
  folders: [],
  graph: null, // Active DAG canvas { id, title, folderId, model, viewport, activeNodeId, nodes, edges }
  selectedNodeIds: new Set(),
  layoutUndo: null,
  activeMemoryFolderId: null,
  compactUndo: null,
  isCompacting: false,
  skills: [],
  selectedSkillIds: new Set(),
  skillFilterSource: 'all',
  skillSearch: '',
  mcpServers: [],
  mcpRaw: { mcpServers: {} },
  pendingImages: [],
  pendingAttachments: [],
  abortController: null,
  localInventory: null,
  downloads: [],
  downloadPollTimer: null,
  inspectedRepo: null,
  workspaceFiles: [],
};

export const el = (id) => document.getElementById(id);

export async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

export function formatTime(ts) {
  if (!ts) return '--:--:--';
  try {
    return new Date(ts).toTimeString().slice(0, 8);
  } catch {
    return '--:--:--';
  }
}
