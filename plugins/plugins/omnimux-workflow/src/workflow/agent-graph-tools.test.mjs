/**
 * PR2 agent write-tool tests: workflow_create / workflow_node_add /
 * workflow_node_update / workflow_node_remove / workflow_connect /
 * workflow_disconnect registered by mountWorkflowHost, exercised in-process
 * over a temp $DSH_HOME (mock gateway; no real model calls).
 *
 * Success paths: create, add (default + explicit tool/position/prompt),
 * update (label/prompt/tool/params/position), connect, disconnect (by id
 * and by endpoints), remove (cascading edges).
 * Error paths: bad material_type, tool/type mismatch, missing node, edge
 * validation rejection (type_contract), missing edge, unknown workspace.
 *
 * Runs against the built dist/index.js (node scripts/build-host.mjs first).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const host = await import('../../dist/index.js');

function makeHarness(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-graph-tools-'));
  const tools = [];
  const seats = {
    workbenchMailbox: options.workbenchMailbox,
    assetLibrary: options.assetLibrary,
    modelCatalog: options.modelCatalog,
  };
  const ctx = {
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      },
    },
    systemPrompt: { section() { return () => {}; } },
    get(name) {
      return seats[name];
    },
  };
  const libraryRoot = join(dir, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  const dispose = host.mountWorkflowHost(ctx, {
    paths: {
      root: dir,
      workspacesDir: join(dir, 'workspaces'),
      executionsDir: join(dir, 'executions'),
      mediaDir: join(dir, 'media'),
    },
    libraryRoot,
    gateway: host.createMockGateway({ minLatencyMs: 10, maxLatencyMs: 30 }),
  });
  const tool = (name) => {
    const found = tools.find((t) => t.name === name);
    if (!found) throw new Error(`tool ${name} not registered`);
    return found;
  };
  return {
    dir,
    libraryRoot,
    tool,
    seats,
    cleanup: () => {
      dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function bindProject(h, workspaceId) {
  const projectRoot = join(h.libraryRoot, workspaceId);
  mkdirSync(projectRoot, { recursive: true });
  host.createProjectStore({ libraryRoot: h.libraryRoot }).create('图工具测试', {
    projectRoot,
    canvasWorkspaceIds: [workspaceId],
  });
}

/** create a workspace + one text node, returning { wsId, textNode }. */
async function seed(h) {
  const created = await h.tool('workflow_create').execute({ name: '写工具测试' });
  const wsId = created.workspace.id;
  const added = await h.tool('workflow_node_add').execute({
    workspace_id: wsId,
    material_type: 'text',
  });
  assert.equal(added.error, undefined);
  return { wsId, textNode: added.node, version: added.workspace.version };
}

test('all six write tools are registered', () => {
  const h = makeHarness();
  try {
    for (const name of [
      'workflow_create',
      'workflow_node_add',
      'workflow_node_update',
      'workflow_node_remove',
      'workflow_connect',
      'workflow_disconnect',
    ]) {
      h.tool(name);
    }
  } finally {
    h.cleanup();
  }
});

test('workflow_create + node_add defaults: dedicated generative tool for image, auto position', async () => {
  const h = makeHarness();
  try {
    const { wsId } = await seed(h);
    const added = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
    });
    assert.equal(added.node.data.selectedTool, 'text-to-image');
    assert.equal(added.node.data.materialType, 'image');
    assert.ok(added.node.position.x > 0);
    assert.equal(added.workspace.nodeCount, 2);
    assert.ok(added.workspace.version > 0);
  } finally {
    h.cleanup();
  }
});

test('node_add: explicit tool + position + prompt land on the node', async () => {
  const h = makeHarness();
  try {
    const { wsId } = await seed(h);
    const added = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
      position: { x: 500, y: 300 },
      label: '海报图',
      prompt: '一只戴墨镜的猫',
    });
    assert.equal(added.node.data.selectedTool, 'text-to-image');
    assert.equal(added.node.data.prompt, '一只戴墨镜的猫');
    assert.equal(added.node.data.label, '海报图');
    assert.deepEqual(added.node.position, { x: 500, y: 300 });
  } finally {
    h.cleanup();
  }
});

test('node_add rejects a tool of the wrong material type', async () => {
  const h = makeHarness();
  try {
    const { wsId } = await seed(h);
    const bad = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'video-generation',
    });
    assert.equal(bad.error, 'invalid-args');
    const badType = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'doc',
    });
    assert.equal(badType.error, 'invalid-args');
  } finally {
    h.cleanup();
  }
});

test('node_update patches prompt/tool/params/position; rejects unknown node', async () => {
  const h = makeHarness();
  try {
    const { wsId, textNode } = await seed(h);
    const updated = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textNode.id,
      patch: {
        prompt: '写一个开头',
        tool: 'text-to-text',
        params: { temperature: 0.7 },
        position: { x: 10, y: 20 },
        label: '编剧',
      },
    });
    assert.equal(updated.error, undefined);
    assert.equal(updated.node.data.prompt, '写一个开头');
    assert.equal(updated.node.data.selectedTool, 'text-to-text');
    assert.deepEqual(updated.node.data.params, { temperature: 0.7 });
    assert.deepEqual(updated.node.position, { x: 10, y: 20 });
    assert.equal(updated.node.data.label, '编剧');

    const missing = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: 'nope',
      patch: { prompt: 'x' },
    });
    assert.equal(missing.error, 'node-not-found');

    const wrongTool = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textNode.id,
      patch: { tool: 'video-generation' },
    });
    assert.equal(wrongTool.error, 'invalid-args');

    const empty = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textNode.id,
      patch: {},
    });
    assert.equal(empty.error, 'invalid-args');

    // 业务逻辑优化演练：文本节点模型生成与手动编辑模式互斥切换
    // 1. Agent 通过手动编辑方式提交 content -> 切换为 import，status: ready，prompt 被清除
    const manualEdit = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textNode.id,
      patch: { content: '这是 Agent 手动编辑填写的文本正文' },
    });
    assert.equal(manualEdit.error, undefined);
    assert.equal(manualEdit.node.data.content, '这是 Agent 手动编辑填写的文本正文');
    assert.equal(manualEdit.node.data.status, 'ready');
    assert.equal(manualEdit.node.data.nodeKind, 'import');
    assert.equal(manualEdit.node.data.selectedTool, 'text-editor');
    assert.equal(manualEdit.node.data.prompt, undefined);

    // 2. 清空 content -> 恢复为空状态，nodeKind: generate，重新支持模型生成
    const clearContent = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textNode.id,
      patch: { content: '' },
    });
    assert.equal(clearContent.error, undefined);
    assert.equal(clearContent.node.data.content, '');
    assert.equal(clearContent.node.data.status, 'empty');
    assert.equal(clearContent.node.data.nodeKind, 'generate');

    // 3. 再次通过 Prompt 模式激活模型生成 -> nodeKind: generate, content 被清除
    const promptGen = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textNode.id,
      patch: { prompt: '根据主题生成分镜头脚本' },
    });
    assert.equal(promptGen.error, undefined);
    assert.equal(promptGen.node.data.prompt, '根据主题生成分镜头脚本');
    assert.equal(promptGen.node.data.nodeKind, 'generate');
    assert.equal(promptGen.node.data.selectedTool, 'text-to-text');
    assert.equal(promptGen.node.data.content, undefined);

    // 4. workflow_node_add 直接以手动编辑方式创建文本节点
    const manualAdd = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'text',
      content: '直接以静态文本文件输入创建的内容',
    });
    assert.equal(manualAdd.error, undefined);
    assert.equal(manualAdd.node.data.content, '直接以静态文本文件输入创建的内容');
    assert.equal(manualAdd.node.data.status, 'ready');
    assert.equal(manualAdd.node.data.nodeKind, 'import');
    assert.equal(manualAdd.node.data.selectedTool, 'text-editor');
  } finally {
    h.cleanup();
  }
});

test('connect/disconnect: valid edge, duplicate rejection, type_contract', async () => {
  const h = makeHarness();
  try {
    const { wsId, textNode } = await seed(h);
    const image = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
    });
    const linked = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: textNode.id,
      target: image.node.id,
    });
    assert.equal(linked.error, undefined);
    assert.equal(linked.workspace.edgeCount, 1);
    assert.equal(linked.edge.source, textNode.id);
    // DSH lossless JSON check: no undefined values on edge object
    assert.equal(Object.prototype.hasOwnProperty.call(linked.edge, 'sourceHandle'), false);

    const dup = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: textNode.id,
      target: image.node.id,
    });
    assert.equal(dup.error, 'mutation-rejected');
    assert.match(dup.message, /duplicate_edge/);

    // audio → image violates the type contract (image accepts text/image).
    const audio = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'audio',
    });
    const bad = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: audio.node.id,
      target: image.node.id,
    });
    assert.equal(bad.error, 'mutation-rejected');
    assert.match(bad.message, /type_contract/);

    // disconnect by endpoints, then confirm reconnect works.
    const cut = await h.tool('workflow_disconnect').execute({
      workspace_id: wsId,
      source: textNode.id,
      target: image.node.id,
    });
    assert.equal(cut.removedEdges, 1);
    assert.equal(cut.workspace.edgeCount, 0);

    const relinked = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: textNode.id,
      target: image.node.id,
    });
    assert.equal(relinked.error, undefined);

    // disconnect by edge id.
    const cut2 = await h.tool('workflow_disconnect').execute({
      workspace_id: wsId,
      edge_ids: [relinked.edge.id],
    });
    assert.equal(cut2.removedEdges, 1);

    const noEdge = await h.tool('workflow_disconnect').execute({
      workspace_id: wsId,
      edge_ids: ['e-nope'],
    });
    assert.equal(noEdge.error, 'edge-not-found');
  } finally {
    h.cleanup();
  }
});

test('node_remove cascades edges; unknown ids envelope', async () => {
  const h = makeHarness();
  try {
    const { wsId, textNode } = await seed(h);
    const image = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
    });
    await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: textNode.id,
      target: image.node.id,
    });
    const removed = await h.tool('workflow_node_remove').execute({
      workspace_id: wsId,
      node_ids: [image.node.id],
    });
    assert.equal(removed.removedNodes, 1);
    assert.equal(removed.removedEdges, 1);
    assert.equal(removed.workspace.nodeCount, 1);

    const none = await h.tool('workflow_node_remove').execute({
      workspace_id: wsId,
      node_ids: ['ghost'],
    });
    assert.equal(none.error, 'node-not-found');
  } finally {
    h.cleanup();
  }
});

test('write tools envelope unknown workspaces (never throw)', async () => {
  const h = makeHarness();
  try {
    for (const [name, args] of [
      ['workflow_node_add', { workspace_id: 'ws_000000000000', material_type: 'text' }],
      ['workflow_node_update', { workspace_id: 'ws_000000000000', node_id: 'n', patch: { prompt: 'x' } }],
      ['workflow_node_remove', { workspace_id: 'ws_000000000000', node_ids: ['n'] }],
      ['workflow_connect', { workspace_id: 'ws_000000000000', source: 'a', target: 'b' }],
      ['workflow_disconnect', { workspace_id: 'ws_000000000000', edge_ids: ['e'] }],
    ]) {
      const result = await h.tool(name).execute(args);
      assert.equal(result.error, 'workspace-not-found', name);
    }
  } finally {
    h.cleanup();
  }
});

test('edited graph runs end-to-end (create → add → connect → run wait)', async () => {
  const h = makeHarness();
  try {
    const created = await h.tool('workflow_create').execute({ name: 'e2e' });
    const wsId = created.workspace.id;
    bindProject(h, wsId);
    const text = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'text',
      prompt: '一只猫的出场',
    });
    const image = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
    });
    await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: text.node.id,
      target: image.node.id,
    });
    const run = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      wait: true,
      timeout_ms: 10_000,
    });
    assert.equal(run.status, 'completed');
    assert.equal(run.nodes.length, 2);
    assert.ok(run.nodes.every((row) => row.status === 'completed'));
  } finally {
    h.cleanup();
  }
});

test('PR4: workflow_execution_control pause → resume → cancel lifecycle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-exec-control-'));
  const tools = [];
  const ctx = {
    tools: { register(t) { tools.push(t); return () => {}; } },
    systemPrompt: { section() { return () => {}; } },
  };
  const libraryRoot = join(dir, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  const dispose = host.mountWorkflowHost(ctx, {
    paths: {
      root: dir,
      workspacesDir: join(dir, 'workspaces'),
      executionsDir: join(dir, 'executions'),
      mediaDir: join(dir, 'media'),
    },
    libraryRoot,
    // Slow mock gateway so the execution stays live long enough to pause.
    gateway: host.createMockGateway({ minLatencyMs: 1500, maxLatencyMs: 2000 }),
  });
  const tool = (name) => tools.find((t) => t.name === name);
  try {
    const { wsId } = await seed({ tool });
    bindProject({ libraryRoot }, wsId);
    // text-editor finishes instantly (no gateway call) — add a generative
    // image node so the run stays live long enough to control.
    const image = await tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
      prompt: 'a test image',
    });
    const started = await tool('workflow_run').execute({
      workspace_id: wsId,
      mode: 'subset',
      node_ids: [image.node.id],
    });
    const executionId = started.executionId;

    // Pause is only legal from RUNNING; the scheduler starts async — poll
    // the executions overview until the run leaves pending.
    const statusOf = async () => {
      const list = await tool('workflow_list').execute({ include_executions: true });
      return list.executions.find((row) => row.id === executionId)?.status ?? '';
    };
    {
      const deadline = Date.now() + 5000;
      while ((await statusOf()) === 'pending' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    const paused = await tool('workflow_execution_control').execute({
      execution_id: executionId,
      action: 'pause',
    });
    assert.equal(paused.ok, true);
    assert.equal(paused.status, 'paused');

    const resumed = await tool('workflow_execution_control').execute({
      execution_id: executionId,
      action: 'resume',
    });
    assert.equal(resumed.ok, true);

    // Cancel while paused: deterministic terminal state (no race with the
    // slow node completing after resume).
    await tool('workflow_execution_control').execute({ execution_id: executionId, action: 'pause' });
    const cancelled = await tool('workflow_execution_control').execute({
      execution_id: executionId,
      action: 'cancel',
    });
    assert.equal(cancelled.ok, true);
    // Cancel flips the status asynchronously (scheduler event) — poll the
    // executions overview until the terminal state lands.
    let terminal = '';
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const list = await tool('workflow_list').execute({ include_executions: true });
      terminal = list.executions.find((row) => row.id === executionId)?.status ?? '';
      if (terminal === 'cancelled') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(terminal, 'cancelled');

    // Terminal executions reject further control with an envelope.
    const again = await tool('workflow_execution_control').execute({
      execution_id: executionId,
      action: 'cancel',
    });
    assert.equal(again.error, 'execution-control-failed');

    const missing = await tool('workflow_execution_control').execute({
      execution_id: 'no-such-execution',
      action: 'pause',
    });
    assert.equal(missing.error, 'execution-control-failed');

    const badAction = await tool('workflow_execution_control').execute({
      execution_id: executionId,
      action: 'yolo',
    });
    assert.equal(badAction.error, 'invalid-args');
  } finally {
    dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard clauses: write tools return invalid-args immediately on missing/bad required args', async () => {
  const h = makeHarness();
  try {
    // workflow_node_add missing workspace_id / material_type / invalid material_type
    assert.equal((await h.tool('workflow_node_add').execute({})).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_add').execute({ workspace_id: 'ws_1' })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_add').execute({ workspace_id: 'ws_1', material_type: 'unknown' })).error, 'invalid-args');

    // No ui_context and no workspace_id → no-current-workspace (not invalid-args)
    assert.equal((await h.tool('workflow_node_add').execute({ material_type: 'text' })).error, 'no-current-workspace');
    assert.equal((await h.tool('workflow_node_update').execute({ node_id: 'n1', patch: { label: 'x' } })).error, 'no-current-workspace');
    assert.equal((await h.tool('workflow_node_remove').execute({ node_ids: ['n1'] })).error, 'no-current-workspace');
    assert.equal((await h.tool('workflow_connect').execute({ source: 'a', target: 'b' })).error, 'no-current-workspace');
    assert.equal((await h.tool('workflow_disconnect').execute({ edge_ids: ['e1'] })).error, 'no-current-workspace');

    // workflow_node_update missing node_id / patch (with explicit workspace)
    assert.equal((await h.tool('workflow_node_update').execute({ workspace_id: 'ws_1' })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_update').execute({ workspace_id: 'ws_1', node_id: 'n1' })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_update').execute({ workspace_id: 'ws_1', node_id: 'n1', patch: 'not-an-object' })).error, 'invalid-args');

    // workflow_node_remove missing node_ids
    assert.equal((await h.tool('workflow_node_remove').execute({ workspace_id: 'ws_1' })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_remove').execute({ workspace_id: 'ws_1', node_ids: [] })).error, 'invalid-args');

    // workflow_connect missing source / target
    assert.equal((await h.tool('workflow_connect').execute({ workspace_id: 'ws_1' })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_connect').execute({ workspace_id: 'ws_1', source: 'a' })).error, 'invalid-args');

    // workflow_disconnect missing edge_ids or source+target
    assert.equal((await h.tool('workflow_disconnect').execute({ workspace_id: 'ws_1' })).error, 'invalid-args');

    // workflow_execution_control missing execution_id / action / invalid action
    assert.equal((await h.tool('workflow_execution_control').execute({})).error, 'invalid-args');
    assert.equal((await h.tool('workflow_execution_control').execute({ execution_id: 'ex_1' })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_execution_control').execute({ execution_id: 'ex_1', action: 'bad' })).error, 'invalid-args');
  } finally {
    h.cleanup();
  }
});

test('workflow_node_add defaults workspace from ui_context without workflow_list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-graph-ui-ctx-'));
  const tools = [];
  let currentWorkspaceId = null;
  const ctx = {
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      },
    },
    systemPrompt: { section() { return () => {}; } },
    get(name) {
      if (name !== 'workbenchMailbox') return undefined;
      return {
        getActiveView() {
          if (!currentWorkspaceId) return { ok: true, uiContext: null };
          return {
            ok: true,
            stale: false,
            uiContext: {
              schemaVersion: 1,
              ok: true,
              capturedAt: Date.now(),
              view: {
                kind: 'canvas',
                extra: { workspaceId: currentWorkspaceId },
              },
            },
          };
        },
      };
    },
  };
  const libraryRoot = join(dir, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  const dispose = host.mountWorkflowHost(ctx, {
    paths: {
      root: dir,
      workspacesDir: join(dir, 'workspaces'),
      executionsDir: join(dir, 'executions'),
      mediaDir: join(dir, 'media'),
    },
    libraryRoot,
    gateway: host.createMockGateway({ minLatencyMs: 5, maxLatencyMs: 15 }),
  });
  const tool = (name) => tools.find((t) => t.name === name);

  try {
    const createdWs = await tool('workflow_create').execute({ name: '当前画布' });
    const wsId = createdWs.workspace.id;
    // Noise: another workspace exists — must NOT be chosen.
    await tool('workflow_create').execute({ name: '其他画布' });
    currentWorkspaceId = wsId;

    const added = await tool('workflow_node_add').execute({
      material_type: 'video',
      tool: 'video-generation',
      label: '视频生成',
    });
    assert.equal(added.error, undefined, JSON.stringify(added));
    assert.equal(added.workspace.id, wsId);
    assert.equal(added.workspaceSource, 'ui-context');
    assert.equal(added.node?.data?.materialType, 'video');
    assert.equal(added.node?.data?.selectedTool, 'video-generation');

    const snap = await tool('workflow_snapshot').execute({ include_nodes: true });
    assert.equal(snap.error, undefined, JSON.stringify(snap));
    assert.equal(snap.workspace.id, wsId);
    assert.equal(snap.workspace.nodes.length, 1);
  } finally {
    dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workflow_node_add (#706): source imports local/URL/project/library media, tool=import sets nodeKind=import, and non-text content fails', async () => {
  const PNG_BYTES = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const MP4_BYTES = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  ]);
  const MP3_BYTES = Buffer.from([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x21, 0x54, 0x49, 0x54, 0x32,
  ]);
  const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');

  const srcDir = mkdtempSync(join(tmpdir(), 'omnimux-node-add-src-'));
  const pngPath = join(srcDir, 'ref.png');
  const altPngPath = join(srcDir, 'alt-ref.png');
  const mp4Path = join(srcDir, 'clip.mp4');
  const mp3Path = join(srcDir, 'voice.mp3');
  const svgPath = join(srcDir, 'bad.svg');
  const disguisedHtmlPath = join(srcDir, 'disguised-html.png');
  writeFileSync(pngPath, PNG_BYTES);
  writeFileSync(altPngPath, PNG_BYTES);
  writeFileSync(mp4Path, MP4_BYTES);
  writeFileSync(mp3Path, MP3_BYTES);
  writeFileSync(svgPath, SVG_BYTES);
  writeFileSync(disguisedHtmlPath, Buffer.from('<!doctype html><script>alert(1)</script>', 'utf8'));

  const h = makeHarness({
    assetLibrary: {
      getAsset(id) {
        if (id !== 'lib_pack') return null;
        return {
          id: 'lib_pack',
          name: 'Ref Pack',
          files: [
            { id: 'f_png_1', real_path: pngPath, original_name: 'ref.png', kind: 'file', visible: true },
            { id: 'f_png_2', real_path: altPngPath, original_name: 'alt-ref.png', kind: 'file', visible: true },
            { id: 'f_mp4_1', real_path: mp4Path, original_name: 'clip.mp4', kind: 'file', visible: true },
          ],
        };
      },
      async saveTypedAsset() {
        return { asset: null };
      },
    },
  });

  try {
    const created = await h.tool('workflow_create').execute({ name: '导入测试画布' });
    const wsId = created.workspace.id;
    bindProject(h, wsId);

    // 1. Non-text content MUST error with invalid-args (never silently ignored)
    for (const badType of ['image', 'video', 'audio']) {
      const badContent = await h.tool('workflow_node_add').execute({
        workspace_id: wsId,
        material_type: badType,
        content: 'should fail',
      });
      assert.equal(badContent.error, 'invalid-args', badType);
    }
    assert.equal((await h.tool('workflow_snapshot').execute({ workspace_id: wsId })).summary.nodeCount, 0);

    // 2. tool: 'import' without source sets nodeKind: 'import' and status: 'empty'
    const emptyImport = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'import',
    });
    assert.equal(emptyImport.error, undefined);
    assert.equal(emptyImport.node.data.nodeKind, 'import');
    assert.equal(emptyImport.node.data.selectedTool, 'import');
    assert.equal(emptyImport.node.data.status, 'empty');

    // 3. Local path source (image / video / audio)
    const imgLocal = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { path: pngPath },
      label: '首帧图',
    });
    assert.equal(imgLocal.error, undefined, JSON.stringify(imgLocal));
    assert.equal(imgLocal.node.data.nodeKind, 'import');
    assert.equal(imgLocal.node.data.selectedTool, 'import');
    assert.equal(imgLocal.node.data.status, 'ready');
    assert.equal(imgLocal.node.data.label, '首帧图');
    assert.equal(imgLocal.node.data.mimeType, 'image/png');
    assert.equal(imgLocal.node.data.sizeBytes, PNG_BYTES.length);
    assert.equal(imgLocal.node.data.fileSize, PNG_BYTES.length);
    assert.match(imgLocal.node.data.mediaUrl, /^\/omnimux-workflow\/api\/local-file\?path=/);
    assert.equal(imgLocal.node.data.mediaAssets[0].type, 'image');
    assert.equal(imgLocal.node.data.mediaAssets[0].mimeType, 'image/png');
    assert.equal(imgLocal.node.data.mediaAssets[0].sizeBytes, PNG_BYTES.length);

    const vidLocal = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'video',
      source: mp4Path,
    });
    assert.equal(vidLocal.error, undefined);
    assert.equal(vidLocal.node.data.nodeKind, 'import');
    assert.equal(vidLocal.node.data.mimeType, 'video/mp4');
    assert.equal(vidLocal.node.data.sizeBytes, MP4_BYTES.length);

    const audLocal = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'audio',
      source: { path: mp3Path },
    });
    assert.equal(audLocal.error, undefined);
    assert.equal(audLocal.node.data.nodeKind, 'import');
    assert.equal(audLocal.node.data.mimeType, 'audio/mpeg');
    assert.equal(audLocal.node.data.sizeBytes, MP3_BYTES.length);

    // 4. Connect imported image to downstream image-to-image node and run end-to-end
    const genImg = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'image-to-image',
      prompt: '增强光照细节',
    });
    assert.equal(genImg.error, undefined);
    const connected = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: imgLocal.node.id,
      target: genImg.node.id,
    });
    assert.equal(connected.error, undefined, JSON.stringify(connected));
    const run = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      mode: 'subset',
      node_ids: [genImg.node.id],
      wait: true,
      timeout_ms: 10_000,
    });
    assert.equal(run.status, 'completed', JSON.stringify(run));
    assert.ok(run.nodes.every((row) => row.status === 'completed'));

    // 5. Public HTTPS URL source
    const imgUrl = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { url: 'https://cdn.example.com/scene.png' },
    });
    assert.equal(imgUrl.error, undefined);
    assert.equal(imgUrl.node.data.nodeKind, 'import');
    assert.equal(imgUrl.node.data.mediaUrl, 'https://cdn.example.com/scene.png');
    assert.equal(imgUrl.node.data.mimeType, 'image/png');
    assert.equal(imgUrl.node.data.mediaAssets[0].url, 'https://cdn.example.com/scene.png');

    // 6. Project assetId source
    const projectAssets = host.createProjectAssetsStore({
      workspacesDir: join(h.dir, 'workspaces'),
      resolveProjectRoot: (id) => host.createProjectStore({ libraryRoot: h.libraryRoot }).findByCanvasWorkspaceId(id),
    });
    const doc = await projectAssets.ingest(wsId, { paths: [pngPath] });
    const ingestedItem = doc.items.find((row) => row.name === 'ref.png');
    assert.ok(ingestedItem?.id);
    const projectAssetId = ingestedItem.id;
    const imgProject = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { assetId: projectAssetId },
    });
    assert.equal(imgProject.error, undefined, JSON.stringify(imgProject));
    assert.equal(imgProject.node.data.nodeKind, 'import');
    assert.equal(imgProject.node.data.assetId, projectAssetId);
    assert.equal(imgProject.node.data.relativePath, ingestedItem.relative_path);
    assert.equal(imgProject.node.data.mimeType, 'image/png');
    assert.equal(imgProject.node.data.sizeBytes, PNG_BYTES.length);
    assert.ok(imgProject.node.data.mediaUrl.includes(`/api/workspaces/${wsId}/file?rel=`));

    // 7. Global assetLibrary assetId + fileId (and ambiguous rejection without fileId)
    const ambiguous = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { assetId: 'lib_pack' },
    });
    assert.equal(ambiguous.error, 'ambiguous-asset');

    const imgLib = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { assetId: 'lib_pack', fileId: 'f_png_2' },
    });
    assert.equal(imgLib.error, undefined, JSON.stringify(imgLib));
    assert.equal(imgLib.node.data.nodeKind, 'import');
    assert.equal(imgLib.node.data.assetId, 'lib_pack');
    assert.equal(imgLib.node.data.fileId, 'f_png_2');
    assert.equal(imgLib.node.data.mimeType, 'image/png');

    // 8. Validation rejections
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'text',
      source: { path: pngPath },
    })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
      source: { path: pngPath },
    })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      prompt: 'conflict',
      source: { path: pngPath },
    })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { path: svgPath },
    })).error, 'unsupported-media');
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { path: disguisedHtmlPath },
    })).error, 'unsupported-media');
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { path: mp4Path },
    })).error, 'invalid-args');
    assert.equal((await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: { url: 'blob:https://example.com/1' },
    })).error, 'invalid-args');
  } finally {
    h.cleanup();
    rmSync(srcDir, { recursive: true, force: true });
  }
});
