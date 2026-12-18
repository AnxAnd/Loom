import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_DAG_URL = pathToFileURL(path.join(ROOT_DIR, 'lib', 'dag.mjs')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/shared/dag.mjs') {
      return { shortCircuit: true, url: SHARED_DAG_URL };
    }
    return nextResolve(specifier, context);
  },
});

const dag = await import('../lib/dag.mjs');
const graphMod = await import('../public/js/graph.js');
const layoutMod = await import('../public/js/layout.js');

const {
  convertLegacyChatToDag,
  ensureDagChat,
  resolveAncestorMessages,
  pruneSubtree,
  extractTouchedFilesFromToolEvents,
} = dag;

const {
  createEmptyGraph,
  addTurnNodes,
  upsertSidecarNodes,
} = graphMod;

const {
  organiseGraph,
  cycleStackCard,
  fanOutStack,
  stackSelectedNodes,
  captureLayoutSnapshot,
  restoreLayoutSnapshot,
  getStackGroups,
} = layoutMod;

/**
 * Helper to create a clean multi-turn branched DAG for layout and traversal tests.
 */
function buildSampleBranchedGraph() {
  const g = createEmptyGraph({ id: 'test_graph', title: 'Test Canvas' });
  const t1 = addTurnNodes(g, { promptText: 'Root prompt' });
  t1.reasoningNode.data._streaming = false;
  t1.reasoningNode.data.content = 'Root reply';

  // Primary branch (branch A)
  const a1 = addTurnNodes(g, { parentId: t1.reasoningNode.id, promptText: 'Branch A prompt' });
  a1.reasoningNode.data._streaming = false;
  a1.reasoningNode.data.content = 'Branch A reply';

  // Sibling branch (branch B) from root reasoning
  const b1 = addTurnNodes(g, { parentId: t1.reasoningNode.id, promptText: 'Branch B prompt' });
  b1.reasoningNode.data._streaming = false;
  b1.reasoningNode.data.content = 'Branch B reply';

  return { g, t1, a1, b1 };
}

describe('lib/dag.mjs', () => {
  it('extractTouchedFilesFromToolEvents extracts, deduplicates, and updates latest file action/error', () => {
    const events = [
      { name: 'list_files', args: {}, isError: false },
      { name: 'read_file', args: { path: 'src/app.js' }, isError: false },
      { name: 'run_command', args: { command: 'npm test' }, isError: false },
      { name: 'edit_file', args: { path: 'src/app.js' }, isError: true },
      { name: 'write_file', args: { path: 'README.md' }, isError: false },
      { name: 'append_file', args: { path: 'README.md' }, isError: false },
    ];

    const touched = extractTouchedFilesFromToolEvents(events);
    assert.deepEqual(touched, [
      { path: '.', action: 'list_files', isError: false },
      { path: 'src/app.js', action: 'edit_file', isError: true },
      { path: 'README.md', action: 'append_file', isError: false },
    ]);
    assert.deepEqual(extractTouchedFilesFromToolEvents(null), []);
  });

  it('convertLegacyChatToDag converts user, assistant, sidecars, and compaction summary messages', () => {
    const legacy = {
      id: 'legacy_1',
      title: 'Legacy Chat',
      folderId: 'folder_a',
      model: 'test-model',
      updatedAt: 1700000000000,
      messages: [
        { role: 'user', content: 'Build a counter', images: ['img1'] },
        {
          role: 'assistant',
          content: 'Done.\n<artifact title="Counter" type="html"><div>0</div></artifact>',
          reasoning: 'Thought about state.',
          toolEvents: [{ name: 'write_file', args: { path: 'counter.html' }, isError: false }],
          speedText: '40 tok/s',
        },
        {
          role: 'assistant',
          isCompactionSummary: true,
          compactedCount: 4,
          content: 'Summary of earlier turns.',
        },
      ],
    };

    const result = convertLegacyChatToDag(legacy);
    assert.equal(result.id, 'legacy_1');
    assert.equal(result.title, 'Legacy Chat');
    assert.equal(result.folderId, 'folder_a');
    assert.equal(result.model, 'test-model');
    assert.deepEqual(result.viewport, { x: 80, y: 120, zoom: 1 });

    // Nodes: node_p_1, node_r_2, node_f_2, node_a_2_1, node_sum_3
    assert.ok(result.nodes.node_p_1);
    assert.equal(result.nodes.node_p_1.type, 'prompt');
    assert.deepEqual(result.nodes.node_p_1.data.images, ['img1']);

    assert.ok(result.nodes.node_r_2);
    assert.equal(result.nodes.node_r_2.type, 'reasoning');
    assert.equal(result.nodes.node_r_2.data.reasoning, 'Thought about state.');

    assert.ok(result.nodes.node_f_2);
    assert.equal(result.nodes.node_f_2.type, 'workspace_tree');
    assert.equal(result.nodes.node_f_2.data.activePath, 'counter.html');

    assert.ok(result.nodes.node_a_2_1);
    assert.equal(result.nodes.node_a_2_1.type, 'artifact');
    assert.equal(result.nodes.node_a_2_1.data.title, 'Counter');
    assert.equal(result.nodes.node_a_2_1.data.content, '<div>0</div>');

    assert.ok(result.nodes.node_sum_3);
    assert.equal(result.nodes.node_sum_3.subtype, 'compaction_summary');
    assert.equal(result.nodes.node_sum_3.data.isCompactionSummary, true);
    assert.equal(result.nodes.node_sum_3.data.compactedCount, 4);
    assert.equal(result.activeNodeId, 'node_sum_3');

    const edgePairs = result.edges.map((e) => `${e.from}->${e.to}`);
    assert.deepEqual(edgePairs, [
      'node_p_1->node_r_2',
      'node_r_2->node_f_2',
      'node_r_2->node_a_2_1',
      'node_r_2->node_sum_3',
    ]);
  });

  it('ensureDagChat preserves existing DAG graphs with defaults and converts legacy chats', () => {
    const partialDag = {
      id: 'dag_1',
      nodes: { n1: { id: 'n1', type: 'prompt', data: { content: 'hi' } } },
      edges: [],
    };
    const ensured = ensureDagChat(partialDag);
    assert.equal(ensured.id, 'dag_1');
    assert.deepEqual(ensured.viewport, { x: 80, y: 120, zoom: 1 });
    assert.equal(ensured.activeNodeId, null);
    assert.equal(ensured.nodes.n1.data.content, 'hi');

    const fromLegacy = ensureDagChat({
      id: 'leg_2',
      messages: [{ role: 'user', content: 'Hello' }],
    });
    assert.ok(fromLegacy.nodes.node_p_1);
    assert.equal(fromLegacy.activeNodeId, 'node_p_1');
  });

  it('resolveAncestorMessages handles fallbackToLast true/false and isolates sibling branches', () => {
    const { g, t1, a1, b1 } = buildSampleBranchedGraph();

    // Remove activeNodeId to test fallbackToLast behaviour
    g.activeNodeId = null;

    const withoutFallback = resolveAncestorMessages(g, null, { fallbackToLast: false });
    assert.deepEqual(withoutFallback, []);

    const withFallback = resolveAncestorMessages(g, null, { fallbackToLast: true });
    // Last node inserted is b1.reasoningNode
    assert.deepEqual(
      withFallback.map((m) => `${m.role}:${m.content}`),
      ['user:Root prompt', 'assistant:Root reply', 'user:Branch B prompt', 'assistant:Branch B reply']
    );

    // Explicit non-existent target returns [] regardless of fallbackToLast
    assert.deepEqual(resolveAncestorMessages(g, 'does_not_exist', { fallbackToLast: true }), []);

    // Branch isolation: Branch A does not include Branch B, and vice versa
    const branchAMsgs = resolveAncestorMessages(g, a1.reasoningNode.id);
    assert.deepEqual(
      branchAMsgs.map((m) => `${m.role}:${m.content}`),
      ['user:Root prompt', 'assistant:Root reply', 'user:Branch A prompt', 'assistant:Branch A reply']
    );

    const branchBMsgs = resolveAncestorMessages(g, b1.reasoningNode.id);
    assert.deepEqual(
      branchBMsgs.map((m) => `${m.role}:${m.content}`),
      ['user:Root prompt', 'assistant:Root reply', 'user:Branch B prompt', 'assistant:Branch B reply']
    );

    // Streaming reasoning nodes are excluded from resolved messages
    a1.reasoningNode.data._streaming = true;
    const whileStreaming = resolveAncestorMessages(g, a1.reasoningNode.id);
    assert.deepEqual(
      whileStreaming.map((m) => `${m.role}:${m.content}`),
      ['user:Root prompt', 'assistant:Root reply', 'user:Branch A prompt']
    );

    // Root node check
    assert.equal(resolveAncestorMessages(g, t1.promptNode.id).length, 1);
  });

  it('pruneSubtree removes descendants, edges, and updates activeNodeId when pruned', () => {
    const { g, t1, a1, b1 } = buildSampleBranchedGraph();
    upsertSidecarNodes(g, a1.reasoningNode.id, {
      touchedFiles: [{ path: 'a.txt', action: 'write_file', isError: false }],
      artifacts: [{ title: 'A Art', type: 'html', content: '<p>A</p>' }],
    });

    // Set activeNodeId inside branch A
    g.activeNodeId = `node_a_${a1.reasoningNode.id}_1`;

    const res = pruneSubtree(g, a1.promptNode.id);
    assert.equal(res.removedIds.length, 4);
    assert.ok(res.removedIds.includes(a1.promptNode.id));
    assert.ok(res.removedIds.includes(a1.reasoningNode.id));
    assert.ok(res.removedIds.includes(`node_f_${a1.reasoningNode.id}`));
    assert.ok(res.removedIds.includes(`node_a_${a1.reasoningNode.id}_1`));

    // Active node falls back to parent of pruned root (t1.reasoningNode)
    assert.equal(res.nextActiveId, t1.reasoningNode.id);
    assert.equal(g.activeNodeId, t1.reasoningNode.id);

    // Branch B remains intact
    assert.ok(g.nodes[b1.promptNode.id]);
    assert.ok(g.nodes[b1.reasoningNode.id]);
    assert.ok(!g.edges.some((e) => res.removedIds.includes(e.from) || res.removedIds.includes(e.to)));

    // Pruning non-existent node is a no-op
    assert.deepEqual(pruneSubtree(g, 'missing_id'), { removedIds: [] });
  });
});

describe('public/js/graph.js & public/js/layout.js', () => {
  it('addTurnNodes resolves effective context parent through sidecars and avoids overlap', () => {
    const g = createEmptyGraph();
    const t1 = addTurnNodes(g, { promptText: 'Turn 1', thinkingLevel: 'high' });
    t1.reasoningNode.data._streaming = false;

    const sidecarIds = upsertSidecarNodes(g, t1.reasoningNode.id, {
      artifacts: [{ title: 'Widget', type: 'html', content: '<b>hi</b>' }],
    });
    assert.equal(sidecarIds.length, 1);
    const artId = sidecarIds[0];

    // Passing artifact ID as parentId should attach new prompt to t1.reasoningNode
    const t2 = addTurnNodes(g, { parentId: artId, promptText: 'Turn 2' });
    assert.ok(
      g.edges.some((e) => e.from === t1.reasoningNode.id && e.to === t2.promptNode.id),
      'New turn should connect to parent reasoning node rather than sidecar artifact'
    );
    assert.equal(g.activeNodeId, t2.reasoningNode.id);

    // Starting a disconnected root turn with parentId = null places below existing nodes
    const t3 = addTurnNodes(g, { parentId: null, promptText: 'Independent root' });
    assert.equal(t3.promptNode.x, 80);
    assert.ok(t3.promptNode.y > t1.reasoningNode.y);
  });

  it('upsertSidecarNodes creates and updates workspace_tree and artifact nodes idempotently', () => {
    const g = createEmptyGraph();
    const t1 = addTurnNodes(g, { promptText: 'Create files' });

    const created = upsertSidecarNodes(g, t1.reasoningNode.id, {
      touchedFiles: [{ path: 'index.html', action: 'write_file', isError: false }],
      artifacts: [{ title: 'App v1', type: 'html', content: '<h1>v1</h1>', incomplete: true }],
    });
    assert.equal(created.length, 2);

    const updated = upsertSidecarNodes(g, t1.reasoningNode.id, {
      touchedFiles: [
        { path: 'index.html', action: 'write_file', isError: false },
        { path: 'style.css', action: 'write_file', isError: false },
      ],
      artifacts: [{ title: 'App v2', type: 'html', content: '<h1>v2</h1>', incomplete: false }],
    });
    assert.deepEqual(updated, []);

    const fileNode = g.nodes[`node_f_${t1.reasoningNode.id}`];
    const artNode = g.nodes[`node_a_${t1.reasoningNode.id}_1`];
    assert.equal(fileNode.data.touchedFiles.length, 2);
    assert.equal(fileNode.data.activePath, 'style.css');
    assert.equal(artNode.data.title, 'App v2');
    assert.equal(artNode.data.incomplete, false);

    assert.deepEqual(upsertSidecarNodes(g, 'nonexistent', { touchedFiles: [] }), []);
  });

  it('organiseGraph lays out tidy_tree, vertical_thread, outputs_gallery, and freeform modes', () => {
    const { g, t1, a1, b1 } = buildSampleBranchedGraph();
    upsertSidecarNodes(g, a1.reasoningNode.id, {
      touchedFiles: [{ path: 'main.js', action: 'write_file', isError: false }],
      artifacts: [{ title: 'Diagram', type: 'mermaid', content: 'graph TD; A-->B;' }],
    });

    // 1. tidy_tree
    const resTidy = organiseGraph(g, { canvasLayoutMode: 'tidy_tree', layoutDensity: 'balanced' });
    assert.deepEqual(resTidy, { changed: true, mode: 'tidy_tree' });
    assert.equal(g.layoutMode, 'tidy_tree');
    assert.equal(t1.promptNode.x, 80);
    assert.ok(t1.reasoningNode.x > t1.promptNode.x);
    assert.ok(b1.promptNode.y > a1.promptNode.y, 'Sibling branch should be placed below primary branch');
    assert.ok(g.edges.every((e) => e.fromPort === 'right' && e.toPort === 'left'));

    // 2. vertical_thread
    const resVert = organiseGraph(g, { canvasLayoutMode: 'vertical_thread', layoutDensity: 'compact' });
    assert.deepEqual(resVert, { changed: true, mode: 'vertical_thread' });
    assert.equal(g.layoutMode, 'vertical_thread');
    assert.equal(t1.promptNode.x, t1.reasoningNode.x, 'Primary vertical thread shares column X');
    assert.ok(t1.reasoningNode.y > t1.promptNode.y);
    assert.ok(b1.promptNode.x > a1.promptNode.x, 'Fork branch opens in a column to the right');
    const fileSidecar = g.nodes[`node_f_${a1.reasoningNode.id}`];
    assert.ok(fileSidecar.x > a1.reasoningNode.x);

    // 3. outputs_gallery
    const resGallery = organiseGraph(g, { canvasLayoutMode: 'outputs_gallery', layoutDensity: 'spacious' });
    assert.deepEqual(resGallery, { changed: true, mode: 'outputs_gallery' });
    assert.equal(g.layoutMode, 'outputs_gallery');
    for (const spineNode of [t1.promptNode, t1.reasoningNode, a1.promptNode, a1.reasoningNode, b1.promptNode, b1.reasoningNode]) {
      assert.equal(spineNode.x, 80, 'All spine nodes sit on the left conversation rail');
    }
    const artSidecar = g.nodes[`node_a_${a1.reasoningNode.id}_1`];
    assert.ok(fileSidecar.x > 80 && artSidecar.x > 80, 'Outputs sit in right-hand gallery');

    // 4. freeform preserves coordinates
    t1.promptNode.x = 777;
    t1.promptNode.y = 333;
    const resFree = organiseGraph(g, { canvasLayoutMode: 'freeform' });
    assert.deepEqual(resFree, { changed: false, mode: 'freeform' });
    assert.equal(g.layoutMode, 'freeform');
    assert.equal(t1.promptNode.x, 777);
    assert.equal(t1.promptNode.y, 333);

    // Empty graph
    assert.deepEqual(organiseGraph(createEmptyGraph(), { canvasLayoutMode: 'tidy_tree' }), {
      changed: false,
      mode: 'tidy_tree',
    });
  });

  it('organiseGraph supports stackSidecarOutputs, stackInactiveBranches, stackOldTurns, and autoCollapseInactive', () => {
    // stackSidecarOutputs
    const { g, t1, a1, b1 } = buildSampleBranchedGraph();
    const sidecars = upsertSidecarNodes(g, a1.reasoningNode.id, {
      touchedFiles: [{ path: 'one.js', action: 'write_file', isError: false }],
      artifacts: [
        { title: 'Art 1', type: 'html', content: '<p>1</p>' },
        { title: 'Art 2', type: 'svg', content: '<svg></svg>' },
      ],
    });
    g.activeNodeId = a1.reasoningNode.id;

    organiseGraph(g, {
      canvasLayoutMode: 'tidy_tree',
      stackSidecarOutputs: true,
      stackInactiveBranches: true,
      autoCollapseInactive: true,
    });

    const expectedSidecarStackId = `stack_sidecar_${a1.reasoningNode.id}`;
    for (const sid of sidecars) {
      assert.equal(g.nodes[sid].stackId, expectedSidecarStackId);
    }

    // Inactive branch B (b1.promptNode + b1.reasoningNode) should be stacked together
    const expectedBranchStackId = `stack_branch_${b1.promptNode.id}`;
    assert.equal(g.nodes[b1.promptNode.id].stackId, expectedBranchStackId);
    assert.equal(g.nodes[b1.reasoningNode.id].stackId, expectedBranchStackId);

    // Active path nodes remain uncollapsed, inactive branch nodes collapsed
    assert.equal(t1.promptNode.collapsed, false);
    assert.equal(a1.reasoningNode.collapsed, false);
    assert.equal(g.nodes[sidecars[0]].collapsed, false);
    assert.equal(b1.promptNode.collapsed, true);
    assert.equal(b1.reasoningNode.collapsed, true);

    // Toggling stackSidecarOutputs off clears auto sidecar stacks
    organiseGraph(g, {
      canvasLayoutMode: 'tidy_tree',
      stackSidecarOutputs: false,
      stackInactiveBranches: false,
    });
    for (const sid of sidecars) {
      assert.equal(g.nodes[sid].stackId, undefined);
    }
    assert.equal(b1.promptNode.stackId, undefined);

    // stackOldTurns on a 3-turn linear chain (6 spine nodes -> first 4 stacked, last 2 expanded)
    const linear = createEmptyGraph();
    const l1 = addTurnNodes(linear, { promptText: 'Turn 1' });
    const l2 = addTurnNodes(linear, { parentId: l1.reasoningNode.id, promptText: 'Turn 2' });
    const l3 = addTurnNodes(linear, { parentId: l2.reasoningNode.id, promptText: 'Turn 3' });
    organiseGraph(linear, { canvasLayoutMode: 'tidy_tree', stackOldTurns: true });

    const turnsStackId = `stack_turns_${l1.promptNode.id}`;
    assert.equal(l1.promptNode.stackId, turnsStackId);
    assert.equal(l1.reasoningNode.stackId, turnsStackId);
    assert.equal(l2.promptNode.stackId, turnsStackId);
    assert.equal(l2.reasoningNode.stackId, turnsStackId);
    assert.equal(l3.promptNode.stackId, undefined);
    assert.equal(l3.reasoningNode.stackId, undefined);
  });

  it('stackSelectedNodes, cycleStackCard, and fanOutStack manage manual stacks and card ordering', () => {
    const g = createEmptyGraph();
    const t1 = addTurnNodes(g, { promptText: 'One' });
    const t2 = addTurnNodes(g, { parentId: t1.reasoningNode.id, promptText: 'Two' });
    const ids = [t1.promptNode.id, t1.reasoningNode.id, t2.promptNode.id];

    // Fewer than 2 valid nodes returns null
    assert.equal(stackSelectedNodes(g, [t1.promptNode.id, 'missing']), null);

    const stackId = stackSelectedNodes(g, ids);
    assert.ok(stackId && stackId.startsWith('stack_manual_'));
    assert.equal(g.stackActive[stackId], t1.promptNode.id);

    const baseX = t1.promptNode.x;
    const baseY = t1.promptNode.y;
    assert.equal(t1.reasoningNode.x, baseX + 7);
    assert.equal(t1.reasoningNode.y, baseY + 7);
    assert.equal(t2.promptNode.x, baseX + 14);

    // Cycle forward
    assert.equal(cycleStackCard(g, stackId, 1), true);
    assert.equal(g.stackActive[stackId], t1.reasoningNode.id);
    assert.equal(t1.reasoningNode.x, baseX);
    assert.equal(t2.promptNode.x, baseX + 7);
    assert.equal(t1.promptNode.x, baseX + 14);

    // Cycle backward wraps back to first card
    assert.equal(cycleStackCard(g, stackId, -1), true);
    assert.equal(g.stackActive[stackId], t1.promptNode.id);

    // Manual stack is preserved by organiseGraph
    organiseGraph(g, { canvasLayoutMode: 'tidy_tree', stackSidecarOutputs: false });
    assert.equal(getStackGroups(g).has(stackId), true);
    assert.equal(t1.promptNode.manualStackId, stackId);

    // Fan out stack clears stack metadata and lays cards horizontally
    assert.equal(fanOutStack(g, stackId), true);
    assert.equal(getStackGroups(g).has(stackId), false);
    assert.equal(g.stackActive[stackId], undefined);
    assert.equal(t1.promptNode.stackId, undefined);
    assert.equal(t1.promptNode.manualStackId, undefined);
    assert.equal(t1.promptNode.y, t1.reasoningNode.y);
    assert.ok(t1.reasoningNode.x > t1.promptNode.x);
    assert.ok(t2.promptNode.x > t1.reasoningNode.x);
    assert.equal(fanOutStack(g, 'nonexistent_stack'), false);
  });

  it('captureLayoutSnapshot and restoreLayoutSnapshot revert coordinates, ports, collapse, and stacks', () => {
    const { g, t1, a1 } = buildSampleBranchedGraph();
    t1.promptNode.x = 123;
    t1.promptNode.y = 456;
    a1.reasoningNode.collapsed = true;
    const manualId = stackSelectedNodes(g, [a1.promptNode.id, a1.reasoningNode.id]);
    g.layoutMode = 'freeform';

    const snap = captureLayoutSnapshot(g);
    assert.ok(snap);

    // Mutate layout via vertical_thread and fan out stack
    fanOutStack(g, manualId);
    organiseGraph(g, { canvasLayoutMode: 'vertical_thread', autoCollapseInactive: true });
    assert.equal(g.layoutMode, 'vertical_thread');
    assert.notEqual(t1.promptNode.x, 123);
    assert.equal(a1.promptNode.stackId, undefined);

    // Restore snapshot
    assert.equal(restoreLayoutSnapshot(g, snap), true);
    assert.equal(g.layoutMode, 'freeform');
    assert.equal(t1.promptNode.x, 123);
    assert.equal(t1.promptNode.y, 456);
    assert.equal(a1.reasoningNode.collapsed, true);
    assert.equal(a1.promptNode.stackId, manualId);
    assert.equal(a1.promptNode.manualStackId, manualId);
    assert.equal(g.stackActive[manualId], a1.promptNode.id);
    assert.ok(g.edges.every((e) => e.fromPort === 'right' && e.toPort === 'left'));

    assert.equal(captureLayoutSnapshot(null), null);
    assert.equal(restoreLayoutSnapshot(g, null), false);
  });
});
