/**
 * M5 agent tool tests: fake ctx.tools / ctx.systemPrompt seats collect the
 * registrations from mountWorkflowHost, then list, run and snapshot are exercised
 * in-process (no HTTP from the tools themselves — workspaces are seeded
 * through the HTTP handler like the other suites).
 *
 * Success paths: workflow_list (empty + non-empty + executions overview),
 * workflow_run (wait=false / wait=true completed / by name / subset),
 * workflow_snapshot (summary + include_nodes).
 * Error paths: missing/unknown workspace, bad mode, subset without nodeIds,
 * unknown nodeIds, snapshot of a missing workspace, wait timeout.
 *
 * Runs against the built dist/index.js (npm run build first) over a temp
 * $DSH_HOME with the mock gateway (10-30ms latency — no real model calls).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

const host = await import('../../dist/index.js');
import { prepareExecutionSlotGraph } from '../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { findExecutionReadinessFailure } from '../shared/validation/executionReadiness.ts';

class FakeRes extends Writable {
  constructor() {
    super();
    this.state = { status: 0, headers: {}, body: '' };
  }

  writeHead(status, headers) {
    this.state.status = status;
    this.state.headers = headers ?? {};
    return this;
  }

  _write(chunk, _encoding, callback) {
    this.state.body += chunk.toString();
    callback();
  }

  end(text) {
    if (typeof text === 'string') this.state.body += text;
    super.end();
    return this;
  }
}

function fakeReq({ method = 'GET', url = '/', body = undefined }) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  return {
    method,
    url,
    headers: { origin: 'http://localhost:3000' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

const PREFIX = '/omnimux-workflow';
const LEGACY_AGENT_TOOL_NAMES = [
  'canvas_get_table_node', 'canvas_write_table_node',
  'workflow_connect', 'workflow_create', 'workflow_disconnect', 'workflow_execution_control',
  'workflow_list', 'workflow_node_add', 'workflow_node_remove', 'workflow_node_update',
  'workflow_page', 'workflow_run', 'workflow_snapshot', 'workflow_templates',
];
const LEGACY_WORKFLOW_TOOL_NAMES = [
  'workflow_connect', 'workflow_create', 'workflow_disconnect', 'workflow_execution_control',
  'workflow_list', 'workflow_node_add', 'workflow_node_remove', 'workflow_node_update',
  'workflow_page', 'workflow_run', 'workflow_snapshot', 'workflow_templates',
];

function makeHarness({ gatewayLatency = { minLatencyMs: 10, maxLatencyMs: 30 }, catalog = null, gateway } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-agent-tools-'));
  const captured = { handler: null };
  const webServer = {
    register(route) {
      captured.handler = route.handler;
      return () => {};
    },
  };
  const tools = [];
  const promptSections = [];
  const ctx = {
    webServer,
    get(name) {
      if (name === 'connection') return { requestRejection: () => undefined };
      return name === 'modelCatalog' && catalog ? { list: () => catalog } : undefined;
    },
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      },
    },
    systemPrompt: {
      section(spec) {
        promptSections.push(spec);
        return () => {};
      },
    },
  };
  const libraryRoot = join(dir, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  const executionGateway = gateway ?? host.createMockGateway(gatewayLatency);
  if (catalog) executionGateway.capabilities = async () => catalog;
  const dispose = host.mountWorkflowHost(ctx, {
    paths: {
      root: dir,
      workspacesDir: join(dir, 'workspaces'),
      executionsDir: join(dir, 'executions'),
      mediaDir: join(dir, 'media'),
    },
    libraryRoot,
    gateway: executionGateway,
  });

  const call = async ({ method = 'GET', url, body }) => {
    const res = new FakeRes();
    await captured.handler(fakeReq({ method, url, body }), res);
    if (!res.writableEnded) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        res.once('finish', () => { clearTimeout(timer); resolve(); });
        res.once('close', () => { clearTimeout(timer); resolve(); });
      });
    }
    return { status: res.state.status, body: JSON.parse(res.state.body || 'null') };
  };

  const tool = (name) => {
    const found = tools.find((t) => t.name === name);
    if (!found) throw new Error(`tool ${name} not registered`);
    return found;
  };

  /** Seed a workspace with a 2-node chain (text -> image). */
  const seedWorkspace = async (name = '工具测试工作区') => {
    const created = await call({
      method: 'POST',
      url: `${PREFIX}/api/workspaces`,
      body: { name },
    });
    const ws = created.body.workspace;
    await call({
      method: 'PUT',
      url: `${PREFIX}/api/workspaces/${ws.id}`,
      body: {
        expectedVersion: 0,
        nodes: [
          {
            id: 'txt1',
            type: 'material',
            position: { x: 0, y: 0 },
            data: { label: '文本节点', materialType: 'text', selectedTool: 'text-to-text', prompt: '写一句测试', status: 'ready' },
          },
          {
            id: 'img1',
            type: 'material',
            position: { x: 400, y: 0 },
            data: { label: '图片节点', materialType: 'image', selectedTool: 'text-to-image', prompt: '画一张测试图', status: 'ready' },
          },
        ],
        edges: [{ id: 'e1', source: 'txt1', target: 'img1' }],
      },
    });
    const projectRoot = join(libraryRoot, ws.id);
    mkdirSync(projectRoot, { recursive: true });
    host.createProjectStore({ libraryRoot }).create('工具测试项目', {
      projectRoot,
      canvasWorkspaceIds: [ws.id],
    });
    return ws.id;
  };

  return { dir, libraryRoot, tools, promptSections, dispose, call, request: call, tool, seedWorkspace };
}

test('agent seats register the fourteen tools + workflow:ops prompt section', () => {
  const h = makeHarness();
  try {
    assert.deepEqual(
      h.tools.map((t) => t.name).sort(),
      [
        'canvas_get_table_node',
        'canvas_write_table_node',
        'workflow_connect',
        'workflow_create',
        'workflow_director',
        'workflow_disconnect',
        'workflow_execution_control',
        'workflow_graph_mutate',
        'workflow_list',
        'workflow_node_add',
        'workflow_node_remove',
        'workflow_node_update',
        'workflow_page',
        'workflow_run',
        'workflow_snapshot',
        'workflow_templates',
      ],
    );
    const manifest = JSON.parse(readFileSync(new URL('../../dsh.manifest.json', import.meta.url), 'utf8'));
    assert.deepEqual(
      manifest.capabilities.tools.map(({ name }) => name).sort(),
      h.tools.map(({ name }) => name).sort(),
      'manifest tool names must match the actual Host registrations',
    );
    assert.equal(h.tools.length, 16);
    assert.deepEqual(
      h.tools.map((t) => t.name).filter((name) => name !== 'workflow_director' && name !== 'workflow_graph_mutate').sort(),
      LEGACY_AGENT_TOOL_NAMES,
    );
    for (const tool of h.tools) {
      assert.equal(tool.parameters.type, 'object');
      assert.equal(typeof tool.execute, 'function');
      assert.equal(typeof tool.description, 'string');
    }
    const section = h.promptSections.find((s) => s.name === 'workflow:ops');
    assert.ok(section, 'workflow:ops section registered');
    assert.equal(section.order, 60);
    const sectionText = typeof section.text === 'function' ? section.text() : section.text;
    assert.match(sectionText, /workflow_run/);
    assert.match(sectionText, /workflow_page/);
    assert.match(sectionText, /Do NOT call workflow_list merely/);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_list on an empty store returns an empty array', async () => {
  const h = makeHarness();
  try {
    const result = await h.tool('workflow_list').execute({});
    assert.deepEqual(result, { workspaces: [] });
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_list returns workspace summaries + optional executions overview', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace('列表工作区');
    const result = await h.tool('workflow_list').execute({ include_executions: true });
    assert.equal(result.workspaces.length, 1);
    assert.equal(result.workspaces[0].id, wsId);
    assert.equal(result.workspaces[0].nodeCount, 2);
    assert.equal(typeof result.workspaces[0].updatedAt, 'string');
    assert.ok(Array.isArray(result.executions));

    // Run something so the executions overview is non-empty.
    await h.tool('workflow_run').execute({ workspace_id: wsId, wait: true });
    const after = await h.tool('workflow_list').execute({ include_executions: true });
    assert.equal(after.executions.length, 1);
    assert.equal(after.executions[0].workspaceId, wsId);
    assert.equal(after.executions[0].status, 'completed');
    assert.equal(after.executions[0].progress.total, 2);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_snapshot default returns a compact summary', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace();
    const result = await h.tool('workflow_snapshot').execute({ workspace_id: wsId });
    const summary = result.summary;
    assert.equal(summary.id, wsId);
    assert.equal(summary.name, '工具测试工作区');
    assert.equal(summary.nodeCount, 2);
    assert.equal(summary.edgeCount, 1);
    assert.equal(summary.nodeTypeCounts.material, 2);
    assert.equal(summary.materialCounts.text, 1);
    assert.equal(summary.materialCounts.image, 1);
    assert.equal(summary.settings.maxParallel, 4);
    assert.equal(typeof summary.metadata.updatedAt, 'string');
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_snapshot include_nodes=true returns the full graph', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace();
    const result = await h.tool('workflow_snapshot').execute({ workspace_id: wsId, include_nodes: true });
    assert.equal(result.workspace.id, wsId);
    assert.equal(result.workspace.nodes.length, 2);
    assert.equal(result.workspace.edges.length, 1);
    assert.equal(result.workspace.nodes[0].data.prompt, '写一句测试');
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_snapshot errors carry the {error, message} envelope', async () => {
  const h = makeHarness();
  try {
    const missing = await h.tool('workflow_snapshot').execute({ workspace_id: 'ws_000000000000' });
    assert.equal(missing.error, 'workspace-not-found');
    assert.equal(typeof missing.message, 'string');

    const noArgs = await h.tool('workflow_snapshot').execute({});
    assert.equal(noArgs.error, 'no-current-workspace');
    assert.equal(typeof noArgs.message, 'string');
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_snapshot node_id exposes only published usable videos and group contracts', async () => {
  const operation = { id: 'text_to_video', modeKind: 'text_to_video', inputs: [], output: { type: 'video' }, listed: true };
  const row = {
    id: 'atlas-fixture', label: 'Atlas Fixture', effectiveVideoVersion: 'scope-v1', selectable: true,
    channelGroups: [
      { id: 'priced', label: 'Available', effectiveVersion: 'scope-v1', defaultOperationId: operation.id,
        effectiveOperations: [operation], pricing: { groupRatio: 0.5 } },
      { id: 'empty', label: 'No routes', effectiveOperations: [] },
      { id: 'disabled', label: 'Disabled', enabled: false, effectiveOperations: [operation] },
      { id: 'stale', label: 'Stale snapshot', effectiveVersion: 'scope-v0', effectiveOperations: [operation] },
    ],
  };
  const h = makeHarness({ catalog: { source: 'omnimux', schemaVersion: '1.1', fingerprint: 'fixture-snapshot',
    text: [], image: [], audio: [], video: [row], models: [row, { ...row, id: 'not-selectable', selectable: false }] } });
  try {
    const { body } = await h.request({ method: 'POST', url: `${PREFIX}/api/workspaces`, body: { name: 'Managed choices' } });
    const workspaceId = body.workspace.id;
    await h.request({ method: 'PUT', url: `${PREFIX}/api/workspaces/${workspaceId}`, body: {
      expectedVersion: 0,
      nodes: [{ id: 'video', type: 'material', position: { x: 0, y: 0 }, data: {
        nodeKind: 'generate', materialType: 'video', selectedTool: 'video-generation',
        params: { model: row.id, operation: operation.id, routing: { channelGroupId: 'priced' } },
      } }],
      edges: [],
    } });
    const result = await h.tool('workflow_snapshot').execute({ workspace_id: workspaceId, node_id: 'video' });
    assert.equal(result.catalogFingerprint, 'fixture-snapshot');
    assert.equal(result.selected.groupId, 'priced');
    assert.deepEqual(result.models.map(model => model.id), [row.id]);
    const [group] = result.models[0].groups;
    assert.equal(result.models[0].groups.length, 1);
    assert.equal(group.id, 'priced');
    assert.equal(group.version, 'scope-v1');
    assert.equal(group.pricing.groupRatio, 0.5);
    assert.equal(typeof group.videoLineQuote, 'string');
    assert.deepEqual(group.operations, [operation]);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_node_update applies managed group defaults and rejects incoherent overrides before saving', async () => {
  const options = (defaultValue, ...extra) => ({ defaultValue, options: [defaultValue, ...extra].map(value => ({ value })) });
  const videoMode = (id, resolution, duration, extraDuration, extraParameter = {}) => ({
    id, modeKind: 'text_to_video', inputs: [], output: { type: 'video' }, listed: true,
    parameters: { resolution: options(resolution), duration: options(duration, extraDuration), seed: options(1, 2), ...extraParameter },
  });
  const studio = { ...videoMode('text_to_video', '1080P', 10, 12), gatewayProtocol: 'fixture-default' };
  const alternateStudio = {
    ...videoMode('text_to_video', '1440P', 14, 16, { watermark: { supported: true, defaultValue: false } }),
    gatewayProtocol: 'fixture-alternate',
  };
  const economy = videoMode('text_to_video', '720P', 5, 6, { sound: { type: 'boolean', defaultValue: true } });
  const extraMode = videoMode('extra_video_mode', '480P', 8, 9);
  const line = (id, effectiveOperations, ratio, defaultOperationId) => ({
    id, label: id, effectiveOperations, enabled: true, effectiveVersion: 'scope-v1',
    pricing: { groupRatio: ratio }, ...(defaultOperationId ? { defaultOperationId } : {}),
  });
  const row = {
    id: 'atlas-fixture', label: 'Atlas Fixture', effectiveVideoVersion: 'scope-v1',
    operations: [studio, extraMode],
    channelGroups: [
      line('studio', [studio, alternateStudio, extraMode], 1, studio.id),
      line('economy', [economy], 0.5),
      line('choose-mode', [economy, extraMode], 0.7),
    ],
  };
  const catalog = { source: 'omnimux', schemaVersion: '1.1', fingerprint: 'fixture-agent-write',
    text: [], image: [], audio: [], video: [row], models: [row] };
  const gateway = host.createMockGateway({ catalog: () => catalog, minLatencyMs: 10, maxLatencyMs: 10 });
  const openSubmission = gateway.submit.openWorkflowSubmission;
  const requests = [];
  gateway.submit.openWorkflowSubmission = async () => {
    const submission = await openSubmission();
    return {
      ...submission,
      submit(request) {
        requests.push(request);
        return submission.submit(request);
      },
    };
  };
  const h = makeHarness({ catalog, gateway });
  try {
    const created = await h.tool('workflow_create').execute({ name: 'Managed line edits' });
    const workspace_id = created.workspace.id;
    const added = await h.tool('workflow_node_add').execute({ workspace_id, material_type: 'video', prompt: 'A moving cloud' });
    const node_id = added.node.id;
    const args = { workspace_id, node_id };
    const snapshot = await h.tool('workflow_snapshot').execute(args);
    const [studioLine, economyLine, noDefaultLine] = snapshot.models[0].groups;
    const update = params => h.tool('workflow_node_update').execute({ ...args, patch: { params } });
    const route = group => ({ channelGroupId: group.id, videoLineQuote: group.videoLineQuote });
    const choose = (group, overrides = {}) => update({ model: row.id, routing: route(group), ...overrides });

    const ambiguous = await choose(noDefaultLine);
    assert.equal(ambiguous.error, undefined);
    assert.equal(ambiguous.node.data.params.operation, undefined);
    const first = await choose(studioLine);
    assert.equal(first.error, undefined);
    assert.match(first.node.data.params.routing.videoLineQuote, /studio/);
    assert.equal(first.node.data.params.operation, studio.id);
    assert.equal(first.node.data.params.resolution, '1080P');
    assert.equal(first.node.data.params.duration, 10);

    const override = await update({ duration: 16, watermark: true });
    assert.equal(override.error, undefined);
    assert.equal(override.node.data.params.resolution, '1440P');
    assert.equal(override.node.data.params.duration, 16);
    assert.equal(override.node.data.params.watermark, true);
    assert.equal(override.node.data.params.routing.videoLineQuote, studioLine.videoLineQuote);
    const compatibleEdit = await update({ seed: 2 });
    assert.equal(compatibleEdit.error, undefined);
    assert.equal(compatibleEdit.node.data.params.resolution, '1440P');
    assert.equal(compatibleEdit.node.data.params.duration, 16);
    assert.equal(compatibleEdit.node.data.params.seed, 2);

    for (const [invalid, reason] of [
      [{ model: row.id, routing: route(studioLine), duration: 12, watermark: true }, 'parameter_unsupported'],
      [{ model: row.id, routing: route(studioLine), resolution: '720P' }, 'parameter_unsupported'],
      [{ model: row.id, routing: route(studioLine), operation: 'missing' }, 'parameter_unsupported'],
      [{ model: row.id, routing: route(studioLine), unlistedField: true }, 'parameter_unsupported'],
      [{ model: row.id, routing: { channelGroupId: studioLine.id, allowedGroups: [economyLine.id] } }, 'route_plan_required'],
      [{ model: row.id, routing: { ...route(studioLine), videoLineQuote: 'stale' } }, 'line_capability_changed'],
    ]) {
      const result = await update(invalid);
      assert.equal(result.reasonCode, reason);
    }
    const savedBefore = await h.tool('workflow_snapshot').execute({ workspace_id, include_nodes: true });
    assert.equal(savedBefore.workspace.version, compatibleEdit.workspace.version);
    const switched = await choose(economyLine);
    assert.equal(switched.error, undefined);
    assert.equal(switched.node.data.params.operation, studio.id);
    assert.equal(switched.node.data.params.resolution, '720P');
    assert.equal(switched.node.data.params.duration, 5);
    assert.equal(switched.node.data.params.watermark, undefined);
    assert.equal(switched.node.data.params.sound, true);
    assert.equal(switched.node.data.params.routing.videoLineQuote, economyLine.videoLineQuote);
    const withoutSound = await update({ sound: false });
    assert.equal(withoutSound.error, undefined);
    assert.equal(withoutSound.node.data.params.sound, false);
    const coercedSound = await update({ sound: 'false', duration: 6 });
    assert.equal(coercedSound.reasonCode, 'parameter_unsupported');
    const saved = await h.tool('workflow_snapshot').execute({ workspace_id, include_nodes: true });
    assert.equal(saved.workspace.version, withoutSound.workspace.version);
    assert.deepEqual(saved.workspace.nodes[0].data.params, withoutSound.node.data.params);

    const generated = await h.tool('workflow_run').execute({ workspace_id, wait: true });
    assert.equal(generated.status, 'completed');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].sound, false);

    row.channelGroups[1].pricing = { groupRatio: 0.6 };
    const changedPrice = await update({ duration: 6 });
    assert.equal(changedPrice.reasonCode, 'line_capability_changed');
    const unreviewedReselection = await update({ model: row.id, routing: { channelGroupId: economyLine.id } });
    assert.equal(unreviewedReselection.reasonCode, 'line_capability_changed');
    const refreshed = await h.tool('workflow_snapshot').execute(args);
    const refreshedLine = refreshed.models[0].groups.find(group => group.id === economyLine.id);
    const reselected = await choose(refreshedLine, { duration: 6 });
    assert.equal(reselected.error, undefined);
    assert.equal(reselected.node.data.params.duration, 6);
    assert.equal(reselected.node.data.params.routing.videoLineQuote, refreshedLine.videoLineQuote);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run wait=false returns immediately with an executionId + hint', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace();
    const result = await h.tool('workflow_run').execute({ workspace_id: wsId });
    assert.match(result.executionId, /^[0-9a-f-]{36}$/);
    assert.equal(result.workspaceId, wsId);
    assert.equal(result.mode, 'full');
    assert.equal(result.totalNodes, 2);
    assert.equal(typeof result.hint, 'string');
    // The run really happens in the background: poll via HTTP status.
    const deadline = Date.now() + 5000;
    let status = '';
    while (Date.now() < deadline) {
      const snap = await h.call({ url: `${PREFIX}/api/workspaces/${wsId}/executions/${result.executionId}` });
      status = snap.body.execution.status;
      if (status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(status, 'completed');
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run wait=true returns the terminal summary with per-node results', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace();
    const result = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      wait: true,
      timeout_ms: 10000,
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.timedOut, false);
    assert.equal(result.progress.total, 2);
    assert.equal(result.progress.completed, 2);
    assert.equal(typeof result.durationMs, 'number');

    const txt = result.nodes.find((n) => n.nodeId === 'txt1');
    const img = result.nodes.find((n) => n.nodeId === 'img1');
    assert.equal(txt.status, 'completed');
    assert.equal(typeof txt.textExcerpt, 'string');
    assert.match(txt.textExcerpt, /mock/);
    assert.equal(img.status, 'completed');
    assert.ok(img.mediaAssets.length > 0, 'image node carries a media asset');
    assert.match(img.mediaAssets[0].url, /\/omnimux-workflow\/api\/workspaces\/.+\/file\?rel=/);
    assert.equal(typeof img.mediaAssets[0].path, 'string');
    assert.match(String(img.mediaAssets[0].path), /^artifacts\//);
    assert.equal(String(img.mediaAssets[0].path).includes('/Users'), false);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run resolves by unique name and supports subset mode', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace('按名执行');
    const byName = await h.tool('workflow_run').execute({
      workspace_name: '按名执行',
      wait: true,
      timeout_ms: 10000,
    });
    assert.equal(byName.status, 'completed');
    assert.equal(byName.workspaceName, '按名执行');
    // subset: only img1 + its upstream closure (txt1) — still both nodes.
    const subset = await h.tool('workflow_run').execute({
      workspace_name: '按名执行',
      mode: 'subset',
      node_ids: ['img1'],
      wait: true,
      timeout_ms: 10000,
    });
    assert.equal(subset.mode, 'subset');
    assert.equal(subset.status, 'completed');
    assert.equal(subset.totalNodes, 2);

    // Persist the displayed current result before a single-node execution.
    const current = (await h.call({ method: 'GET', url: `${PREFIX}/api/workspaces/${wsId}` })).body.workspace;
    current.nodes.find((node) => node.id === 'txt1').data.generatedContent = 'current selected result';
    await h.call({ method: 'PUT', url: `${PREFIX}/api/workspaces/${wsId}`, body: { expectedVersion: current.version, nodes: current.nodes, edges: current.edges } });
    // single: only img1 (direct target only) — 1 node.
    const single = await h.tool('workflow_run').execute({
      workspace_name: '按名执行',
      mode: 'single',
      node_ids: ['img1'],
      wait: true,
      timeout_ms: 10000,
    });
    assert.equal(single.mode, 'single');
    assert.equal(single.status, 'completed');
    assert.equal(single.totalNodes, 1);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run wait=true reports timedOut when the budget is exhausted', async () => {
  const h = makeHarness({ gatewayLatency: { minLatencyMs: 800, maxLatencyMs: 1200 } });
  try {
    const wsId = await h.seedWorkspace();
    const result = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      mode: 'single',
      node_ids: ['txt1'],
      wait: true,
      timeout_ms: 60, // far below the 800ms+ node latency
    });
    assert.equal(result.timedOut, true);
    assert.notEqual(result.status, 'completed');
    assert.equal(typeof result.hint, 'string');
    const checked = await h.tool('workflow_run').execute({
      execution_id: result.executionId, wait: true, timeout_ms: 10000,
    });
    assert.equal(checked.executionId, result.executionId);
    assert.equal(checked.status, 'completed');
    assert.equal(checked.nodes.length, 1);
    const history = await h.tool('workflow_list').execute({ include_executions: true });
    assert.equal(history.executions.filter(execution => execution.workspaceId === wsId).length, 1);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run error paths: args / workspace / mode / subgraph', async () => {
  const h = makeHarness();
  try {
    const wsId = await h.seedWorkspace();

    const noRef = await h.tool('workflow_run').execute({});
    assert.equal(noRef.error, 'no-current-workspace');

    const unknownId = await h.tool('workflow_run').execute({ workspace_id: 'ws_000000000000' });
    assert.equal(unknownId.error, 'workspace-not-found');

    const unknownName = await h.tool('workflow_run').execute({ workspace_name: '不存在的工作区' });
    assert.equal(unknownName.error, 'workspace-not-found');

    const badMode = await h.tool('workflow_run').execute({ workspace_id: wsId, mode: 'yolo' });
    assert.equal(badMode.error, 'invalid-args');

    const subsetNoIds = await h.tool('workflow_run').execute({ workspace_id: wsId, mode: 'subset' });
    assert.equal(subsetNoIds.error, 'invalid-subgraph');

    const badNode = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      mode: 'subset',
      node_ids: ['ghost'],
    });
    assert.equal(badNode.error, 'invalid-subgraph');
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run unbound media generate 落用户级 free root 且幂等', async () => {
  const h = makeHarness();
  try {
    const created = await h.call({
      method: 'POST',
      url: `${PREFIX}/api/workspaces`,
      body: { name: '未绑定生视频' },
    });
    const wsId = created.body.workspace.id;
    await h.call({
      method: 'PUT',
      url: `${PREFIX}/api/workspaces/${wsId}`,
      body: {
        expectedVersion: 0,
        nodes: [{
          id: 'vid',
          type: 'material',
          position: { x: 0, y: 0 },
          data: {
            label: '视频',
            materialType: 'video',
            selectedTool: 'video-generation',
            prompt: '1dog',
            params: { operation: 'text_to_video' },
            status: 'ready',
          },
        }],
        edges: [],
      },
    });

    const first = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      wait: true,
      timeout_ms: 10000,
    });
    assert.ok(!first.error, first.error ?? first.message);
    assert.ok(first.executionId);
    assert.equal(first.status, 'completed');

    const dirs = readdirSync(h.libraryRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
    const seeded = dirs.filter((e) => existsSync(join(h.libraryRoot, e.name, '.omnimux', 'project.json')));
    assert.equal(seeded.length, 0, '未绑定画布不得创建项目');
    assert.ok(existsSync(join(h.dir, 'workspaces', wsId, 'artifacts')), '生成产物必须落在用户级 free root');

    const second = await h.tool('workflow_run').execute({
      workspace_id: wsId,
      wait: true,
      timeout_ms: 10000,
    });
    assert.ok(!second.error, second.error ?? second.message);
    assert.equal(second.status, 'completed');
    const after = readdirSync(h.libraryRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .filter((e) => existsSync(join(h.libraryRoot, e.name, '.omnimux', 'project.json')));
    assert.equal(after.length, 0);
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_run on an empty workspace returns empty-graph', async () => {
  const h = makeHarness();
  try {
    const created = await h.call({
      method: 'POST',
      url: `${PREFIX}/api/workspaces`,
      body: { name: '空工作区' },
    });
    const result = await h.tool('workflow_run').execute({ workspace_id: created.body.workspace.id });
    assert.equal(result.error, 'empty-graph');
    assert.equal(typeof result.message, 'string');
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('pinned schemas: workflow_* tool names and parameter contracts remain equal', () => {
  const h = makeHarness();
  try {
    const workflowTools = h.tools
      .filter((t) => t.name.startsWith('workflow_'))
      .sort((a, b) => a.name.localeCompare(b.name));

    const names = workflowTools.map((t) => t.name);
    assert.deepEqual(names, [
      'workflow_connect',
      'workflow_create',
      'workflow_director',
      'workflow_disconnect',
      'workflow_execution_control',
      'workflow_graph_mutate',
      'workflow_list',
      'workflow_node_add',
      'workflow_node_remove',
      'workflow_node_update',
      'workflow_page',
      'workflow_run',
      'workflow_snapshot',
      'workflow_templates',
    ]);

    assert.equal(names.length, 14);
    assert.deepEqual(
      names.filter((name) => name !== 'workflow_director' && name !== 'workflow_graph_mutate'),
      LEGACY_WORKFLOW_TOOL_NAMES,
    );

    const toolMap = new Map(workflowTools.map((t) => [t.name, t]));

    // Critical parameter checks
    assert.deepEqual(toolMap.get('workflow_list').parameters.required, undefined);

    assert.deepEqual(toolMap.get('workflow_run').parameters.properties.mode.enum, ['full', 'subset', 'single']);

    // workspace_id is optional: tools default from ui_context current canvas.
    assert.equal(toolMap.get('workflow_snapshot').parameters.required, undefined);
    assert.ok(toolMap.get('workflow_snapshot').parameters.properties.workspace_id);

    assert.deepEqual(toolMap.get('workflow_create').parameters.required, undefined);

    assert.deepEqual(toolMap.get('workflow_node_add').parameters.required, ['material_type']);
    assert.ok(toolMap.get('workflow_node_add').parameters.properties.workspace_id);
    assert.deepEqual(toolMap.get('workflow_node_add').parameters.properties.material_type.enum, ['text', 'image', 'video', 'audio']);
    assert.deepEqual(toolMap.get('workflow_node_add').parameters.properties.position.required, ['x', 'y']);

    assert.deepEqual(toolMap.get('workflow_node_update').parameters.required, ['node_id', 'patch']);
    assert.ok(toolMap.get('workflow_node_update').parameters.properties.workspace_id);
    assert.deepEqual(toolMap.get('workflow_node_update').parameters.properties.patch.properties.position.required, ['x', 'y']);

    assert.deepEqual(toolMap.get('workflow_node_remove').parameters.required, ['node_ids']);
    assert.ok(toolMap.get('workflow_node_remove').parameters.properties.workspace_id);

    assert.deepEqual(toolMap.get('workflow_connect').parameters.required, ['source', 'target']);
    assert.ok(toolMap.get('workflow_connect').parameters.properties.workspace_id);

    assert.deepEqual(toolMap.get('workflow_disconnect').parameters.required, undefined);
    assert.ok(toolMap.get('workflow_disconnect').parameters.properties.workspace_id);

    assert.deepEqual(toolMap.get('workflow_execution_control').parameters.required, ['execution_id', 'action']);
    assert.deepEqual(toolMap.get('workflow_execution_control').parameters.properties.action.enum, ['pause', 'resume', 'cancel']);

    assert.ok(toolMap.get('workflow_graph_mutate').parameters.properties.workspace_id);
    assert.ok(toolMap.get('workflow_graph_mutate').parameters.properties.operation_id);
    assert.ok(toolMap.get('workflow_graph_mutate').parameters.properties.expected_node_hashes);

    // Check that descriptions are non-empty strings and untouched
    for (const tool of workflowTools) {
      assert.ok(tool.description && tool.description.length > 20);
    }
  } finally {
    h.dispose();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('execution preparation normalizes invalid model parameters before readiness', () => {
  const catalog = {
    source: 'omnimux', text: [], image: [], audio: [], video: [],
    models: [{
      id: 'minimax-h3', label: 'MiniMax H3', listed: true,
      parameters: {
        aspectRatio: { options: [{ value: '16:9' }], defaultValue: '16:9' },
        resolution: { options: [{ value: '720p' }], defaultValue: '720p' },
      },
      operations: [{ id: 'video_edit', label: '编辑', listed: true, output: { type: 'video' }, inputs: [] }],
    }],
  };
  const node = { id: 'video-invalid', type: 'material', data: {
    label: '非法视频', materialType: 'video', selectedTool: 'video-generation', status: 'ready',
    params: { model: 'minimax-h3', aspectRatio: 'auto', resolution: '480p' },
  } };
  const prepared = prepareExecutionSlotGraph([node], [], catalog);
  assert.equal(prepared.nodes[0].data.params.aspectRatio, '16:9');
  assert.equal(prepared.nodes[0].data.params.resolution, '720p');
  assert.equal(findExecutionReadinessFailure(prepared.nodes, catalog, prepared), null);
});

const operationOverrideCatalog = {
  source: 'omnimux', text: [], image: [], audio: [], video: [],
  models: [{
    id: 'operation-model', label: 'Operation model', listed: true,
    operations: [{
      id: 'video_edit', label: 'Edit', listed: true, output: { type: 'video' }, inputs: [],
      parameters: { duration: { options: [{ value: -1 }], defaultValue: -1 } },
    }],
  }],
};

test('execution preparation normalizes stale explicit and invalid implicit operations', () => {
  const catalog = operationOverrideCatalog;
  const stale = { id: 'stale-operation', type: 'material', data: {
    label: 'stale', materialType: 'video', selectedTool: 'video-generation', status: 'ready',
    params: { model: 'operation-model', operation: 'old_op' },
  } };
  const preparedStale = prepareExecutionSlotGraph([stale], [], catalog);
  assert.equal(preparedStale.nodes[0].data.params.operation, 'video_edit');
  assert.equal(findExecutionReadinessFailure(preparedStale.nodes, catalog, preparedStale), null);

  const implicit = { id: 'implicit-operation', type: 'material', data: {
    label: 'implicit', materialType: 'video', selectedTool: 'video-generation', status: 'ready',
    params: { model: 'operation-model', duration: 5 },
  } };
  const preparedImplicit = prepareExecutionSlotGraph([implicit], [], catalog);
  assert.equal(preparedImplicit.nodes[0].data.params.operation, 'video_edit');
  assert.equal(preparedImplicit.nodes[0].data.params.duration, -1);
  assert.equal(findExecutionReadinessFailure(preparedImplicit.nodes, catalog, preparedImplicit), null);
});

const multiOperationCatalog = {
  source: 'omnimux', text: [], image: [], audio: [], video: [],
  models: [{
    id: 'multi-video', label: 'Multi video', listed: true,
    operations: [
      { id: 'text_to_video', label: 'Text', listed: true, output: { type: 'video' }, inputs: [] },
      { id: 'video_edit', label: 'Edit', listed: true, output: { type: 'video' }, inputs: [] },
    ],
  }],
};

test('execution preparation falls back to text_to_video for an unset multi-operation mode', () => {
  const catalog = multiOperationCatalog;
  const node = { id: 'multi-operation', type: 'material', data: {
    label: 'multi operation', materialType: 'video', selectedTool: 'video-generation', status: 'ready',
    params: { model: 'multi-video' },
  } };
  const prepared = prepareExecutionSlotGraph([node], [], catalog);
  assert.equal(prepared.nodes[0].data.params.operation, 'text_to_video');
  assert.equal(findExecutionReadinessFailure(prepared.nodes, catalog, prepared), null);
});
