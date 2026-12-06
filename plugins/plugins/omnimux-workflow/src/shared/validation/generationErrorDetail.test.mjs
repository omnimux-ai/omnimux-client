import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../..');
const bundleDir = mkdtempSync(join(tmpdir(), 'wf-err-detail-test-'));
after(() => rmSync(bundleDir, { recursive: true, force: true }));

const outFile = join(bundleDir, 'bundle.mjs');
buildSync({
  stdin: {
    contents: [
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/shared/validation/generationErrorDetail.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/seam/SeamGatewayError.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/seam/omnimuxGateway.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/execution/materialGatewayExecutor.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/execution/ExecutionContext.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/execution/ExecutionScheduler.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/execution/ExecutionManager.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/execution/executionIdentity.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/routes/executionRoutes.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/agent/agentReadTools.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/agent/agentToolShared.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/workspace/WorkspaceStore.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/canvas/bridge/persistSanitize.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/shared/graph/feedSlot/prepareExecutionSlotGraph.ts'))};`,
      `export * from ${JSON.stringify(resolve(pkgRoot, 'src/shared/validation/managedVideoExecution.ts'))};`,
    ].join('\n'),
    resolveDir: pkgRoot,
    sourcefile: 'entry.ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  banner: {
    js: "import { createRequire as __createTestRequire } from 'node:module'; const require = __createTestRequire(import.meta.url);",
  },
  outfile: outFile,
});

const mod = await import(pathToFileURL(outFile).href);
const {
  normalizeGenerationErrorDetail,
  extractGenerationErrorDetail,
  buildGenerationErrorDetailFromCatalog,
  SeamGatewayError,
  createOmnimuxSeamClient,
  createMaterialGatewayExecutor,
  ExecutionContext,
  NodeExecutionError,
  createExecutionManager,
  executionInputSignatures,
  createExecutionRoutes,
  createWorkflowRunTool,
  summarizeNodes,
  createWorkspaceStore,
  sanitizeNodes,
  prepareExecutionSlotGraph,
  managedVideoLinePricingFingerprint,
} = mod;

function managedVideoCatalog() {
  const promptInput = { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 };
  const imageInput = { slot: 'reference_images', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 };
  const t2vOp = {
    id: 'text_to_video',
    label: '文生视频',
    labelEn: 'Text to video',
    listed: true,
    output: { type: 'video' },
    inputs: [promptInput],
    parameters: {
      resolution: { defaultValue: '480p', options: [{ value: '480p', label: '480p' }] },
      duration: { defaultValue: 5, options: [{ value: 5, label: '5s' }] },
    },
  };
  const i2vOp = {
    id: 'first_frame',
    label: '首帧',
    labelEn: 'First frame',
    listed: true,
    output: { type: 'video' },
    inputs: [promptInput, imageInput],
    parameters: {
      resolution: { defaultValue: '720p', options: [{ value: '720p', label: '720p' }] },
      duration: { defaultValue: 5, options: [{ value: 5, label: '5s' }] },
    },
  };
  const i2vProOp = {
    id: 'first_frame',
    label: '首帧',
    labelEn: 'First frame',
    listed: true,
    output: { type: 'video' },
    inputs: [promptInput, imageInput],
    parameters: {
      resolution: { defaultValue: '720p', options: [{ value: '720p', label: '720p' }] },
      duration: { defaultValue: 10, options: [{ value: 10, label: '10s' }] },
    },
  };

  const group480 = {
    id: 'seedance-2-5-480p',
    label: '经济版 480p',
    wireGroup: 'seedance-2-5-480p',
    enabled: true,
    pricing: { billingMode: 'per_second', pointsEstimate: 2.4, groupRatio: 0.5 },
    effectiveOperations: [t2vOp],
  };
  const group720 = {
    id: 'seedance-2-5-720p',
    label: '标准版 720p',
    wireGroup: 'seedance-2-5-720p',
    enabled: true,
    default: true,
    pricing: { billingMode: 'per_second', pointsEstimate: 4.9, groupRatio: 1 },
    effectiveOperations: [{ ...t2vOp, parameters: i2vOp.parameters }, i2vOp],
  };
  const group720Unpriced = {
    id: 'seedance-2-5-720p-expr',
    label: '按量版 720p',
    wireGroup: 'seedance-2-5-720p-expr',
    enabled: true,
    pricing: { billingMode: 'per_token', pointsEstimate: null, pointsNote: '按 token 计价', groupRatio: 1.2 },
    effectiveOperations: [i2vProOp],
  };

  const model = {
    id: 'seedance-2-5',
    effectiveVideoVersion: 'v2',
    label: 'Seedance 2.5',
    listed: true,
    executable: true,
    selectable: true,
    operations: [t2vOp, i2vOp],
    channelGroups: [group480, group720, group720Unpriced],
  };

  return {
    catalog: {
      source: 'omnimux',
      defaults: { video: 'seedance-2-5' },
      text: [],
      image: [],
      video: [{ id: 'seedance-2-5', label: 'Seedance 2.5', effectiveVideoVersion: 'v2', channelGroups: model.channelGroups }],
      audio: [],
      models: [model],
    },
    group480,
    group720,
    group720Unpriced,
  };
}

test('normalizeGenerationErrorDetail & buildGenerationErrorDetailFromCatalog preserve real pricing and filter groups', () => {
  const snake = normalizeGenerationErrorDetail({
    code: 'ADAPTER_FAILED',
    model_id: 'seedance-2-5',
    channel_group: 'seedance-2-5-480p',
    operation_id: 'i2v',
    pricing: { billing_mode: 'per_second', points_estimate: 2.4, group_ratio: 0.5 },
  });
  assert.ok(snake);
  assert.equal(snake.code, undefined, 'ADAPTER_FAILED wrapper code must not leak');
  assert.equal(snake.model, 'seedance-2-5');
  assert.equal(snake.group, 'seedance-2-5-480p');
  assert.equal(snake.operation, 'first_frame');
  assert.equal(snake.pricing?.pointsEstimate, 2.4);

  const tiered = normalizeGenerationErrorDetail({
    model_id: 'seedance-2-0',
    pricing: {
      quote_kind: 'tiered',
      quote_unit: 'second',
      points_estimate: null,
      points_range: { min: 2.4, max: 4.9 },
      points_note: '阶梯定价',
    },
  });
  assert.equal(tiered?.pricing?.quoteKind, 'tiered');
  assert.equal(tiered?.pricing?.quoteUnit, 'second');
  assert.equal(tiered?.pricing?.pointsEstimate, null);
  assert.deepEqual(tiered?.pricing?.pointsRange, { min: 2.4, max: 4.9 });

  const { catalog } = managedVideoCatalog();
  const detail = buildGenerationErrorDetailFromCatalog({
    catalog,
    outputType: 'video',
    modelId: 'seedance-2-5',
    groupId: 'seedance-2-5-480p',
    operationId: 'first_frame',
    code: 'operation_incompatible',
  });
  assert.ok(detail);
  assert.equal(detail.groupLabel, '经济版 480p');
  assert.equal(detail.operation, 'first_frame');
  assert.deepEqual(detail.supportedOperations?.map((op) => op.id), ['text_to_video']);
  assert.deepEqual(detail.suggestedGroups?.map((g) => g.id), ['seedance-2-5-720p', 'seedance-2-5-720p-expr']);
  assert.equal(detail.suggestedGroups?.[0]?.pricing?.pointsEstimate, 4.9);
  assert.equal(detail.suggestedGroups?.[1]?.pricing?.pointsEstimate, null);
  assert.equal(detail.suggestedGroups?.[1]?.pricing?.pointsNote, '按 token 计价');

  // Empty pricing stays omitted rather than fabricated
  const noPrice = buildGenerationErrorDetailFromCatalog({
    catalog: {
      source: 'omnimux',
      text: [],
      image: [{ id: 'm', label: 'M' }],
      video: [],
      audio: [],
      models: [{
        id: 'm',
        label: 'M',
        operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' }, inputs: [] }],
        channelGroups: [{ id: 'g1', label: 'G1', enabled: true }],
      }],
    },
    outputType: 'image',
    modelId: 'm',
    groupId: 'g1',
    operationId: 'text_to_image',
  });
  assert.equal(noPrice?.pricing, undefined);
});

test('SeamGatewayError, omnimuxGateway, ExecutionContext, SSE, toJSON/fromJSON propagate errorDetail cleanly', async () => {
  const seamErr = new SeamGatewayError('operation-not-allowed', '当前线路不支持', {
    model: 'seedance-2-5',
    group: 'seedance-2-5-480p',
  }).withDetails({
    model: 'seedance-2-5',
    group: 'seedance-2-5-480p',
    operation: 'first_frame',
    suggestedGroups: [{ id: 'seedance-2-5-720p', label: '标准版 720p', pricing: { pointsEstimate: 4.9 } }],
  });
  assert.equal(seamErr.message, '[omnimux:operation-not-allowed] 当前线路不支持');
  assert.equal(seamErr.details?.operation, 'first_frame');

  const { catalog } = managedVideoCatalog();
  const gateway = createOmnimuxSeamClient({
    getSeam: (name) => {
      if (name === 'modelCatalog') return { list: () => catalog };
      if (name === 'videoGenerate') {
        return {
          execute: async () => {
            const err = Object.assign(new Error('分组 default 下模型 seedance-2-5 无可用渠道'), {
              code: 'CHANNEL_UNAVAILABLE',
              details: {
                model: 'seedance-2-5',
                group: 'seedance-2-5-480p',
                operation: 'text_to_video',
                suggested_groups: [{ id: 'seedance-2-5-720p', label: '标准版 720p' }],
              },
            });
            throw err;
          },
        };
      }
      return undefined;
    },
  });

  const mediaDir = mkdtempSync(join(bundleDir, 'exec-media-'));
  const executor = createMaterialGatewayExecutor({ gateway });
  let caughtErr;
  try {
    await executor.execute(
      {
        id: 'n1',
        type: 'material',
        data: {
          materialType: 'video',
          prompt: 'orbit shot',
          params: {
            model: 'seedance-2-5',
            operation: 'text_to_video',
            routing: {
              allowedGroups: ['seedance-2-5-480p'],
              channelGroupId: 'seedance-2-5-480p',
              sourceType: 'official',
              videoLineQuote: managedVideoLinePricingFingerprint(managedVideoCatalog().group480),
            },
            resolution: '480p',
            duration: 5,
          },
        },
      },
      {
        mediaDir,
        upstreamOutputs: [],
        upstreamBindings: [],
        catalog,
      },
    );
  } catch (err) {
    caughtErr = err;
  }
  assert.ok(caughtErr instanceof SeamGatewayError, `expected SeamGatewayError, got: ${caughtErr?.constructor?.name}: ${caughtErr?.message}`);
  const extracted = extractGenerationErrorDetail(caughtErr);
  assert.equal(extracted?.model, 'seedance-2-5');
  assert.equal(extracted?.suggestedGroups?.[0]?.id, 'seedance-2-5-720p');
  assert.equal(extracted?.suggestedGroups?.[0]?.pricing?.pointsEstimate, 4.9);

  // Propagate through ExecutionContext + NodeExecutionError + toJSON/fromJSON
  const ctx = new ExecutionContext({ workflowId: 'ws_1' });
  const events = [];
  ctx.events.on('node_error', (p) => events.push({ event: 'node_error', payload: p }));
  ctx.events.on('execution_error', (p) => events.push({ event: 'execution_error', payload: p }));

  ctx.startNode('n1', { label: '视频节点', type: 'material' });
  const wrappedNodeErr = new NodeExecutionError(caughtErr, 'n1');
  ctx.failNode('n1', wrappedNodeErr);
  ctx.fail(wrappedNodeErr, 'n1');

  const nodeErrEvt = events.find((e) => e.event === 'node_error');
  const execErrEvt = events.find((e) => e.event === 'execution_error');
  assert.equal(nodeErrEvt?.payload?.errorDetail?.model, 'seedance-2-5');
  assert.equal(execErrEvt?.payload?.errorDetail?.model, 'seedance-2-5');

  const restored = ExecutionContext.fromJSON(structuredClone(ctx.toJSON()));
  assert.equal(restored.nodeStates.get('n1')?.errorDetail?.suggestedGroups?.[0]?.id, 'seedance-2-5-720p');
  assert.equal(restored.errorDetail?.model, 'seedance-2-5');

  // Re-running clears stale errorDetail
  restored.startNode('n1', { label: '视频节点', type: 'material' });
  assert.equal(restored.nodeStates.get('n1')?.errorDetail, undefined);
});

test('executionRoutes readiness 400, workflow_run summarizeNodes, persistSanitize, executionIdentity handle errorDetail', async (t) => {
  const { catalog, group480 } = managedVideoCatalog();
  const rootDir = mkdtempSync(join(bundleDir, 'ws-store-'));
  const workspacesDir = join(rootDir, 'workspaces');
  const executionsDir = join(rootDir, 'executions');
  const mediaDir = join(rootDir, 'media');
  const projectDir = join(rootDir, 'project');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(executionsDir, { recursive: true });
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });

  const store = createWorkspaceStore({
    workspacesDir,
    resolveProjectRoot: () => ({ id: 'proj_1', name: 'P', path: projectDir }),
  });
  const created = store.create('Structured Error Test');

  const imgPath = join(projectDir, 'assets', 'img.png');
  mkdirSync(dirname(imgPath), { recursive: true });
  writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const incompatibleNodes = [
    {
      id: 'img1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        label: '参考图',
        materialType: 'image',
        nodeKind: 'import',
        selectedTool: 'import',
        status: 'completed',
        relativePath: 'assets/img.png',
        mediaUrl: `/omnimux-workflow/api/workspaces/${created.id}/file?rel=assets%2Fimg.png`,
        mediaAssets: [{ type: 'image', relativePath: 'assets/img.png', mimeType: 'image/png', sizeBytes: 8 }],
        mimeType: 'image/png',
        sizeBytes: 8,
      },
    },
    {
      id: 'vid1',
      type: 'material',
      position: { x: 300, y: 0 },
      data: {
        label: '视频生成',
        materialType: 'video',
        nodeKind: 'generate',
        selectedTool: 'text-to-video',
        status: 'empty',
        prompt: 'animate',
        params: {
          model: 'seedance-2-5',
          operation: 'first_frame',
          resolution: '480p',
          duration: 5,
          routing: {
            strategy: 'auto',
            allowedGroups: ['seedance-2-5-480p'],
            channelGroupId: 'seedance-2-5-480p',
            sourceType: 'official',
            videoLineQuote: managedVideoLinePricingFingerprint(group480),
          },
        },
        executionErrorDetail: {
          model: 'seedance-2-5',
          group: 'seedance-2-5-480p',
          operation: 'first_frame',
        },
      },
    },
  ];
  const edges = [{ id: 'e1', source: 'img1', target: 'vid1', targetHandle: 'in' }];
  const saved = store.save(created.id, {
    expectedVersion: created.version,
    nodes: incompatibleNodes,
    edges,
  }).workspace ?? store.get(created.id);

  // persistSanitize strips transient executionErrorDetail
  const sanitized = sanitizeNodes(incompatibleNodes, { workspaceId: created.id });
  assert.equal('executionErrorDetail' in sanitized[1].data, false);

  // executionInputSignatures ignores executionErrorDetail
  const sigWithDetail = executionInputSignatures({ nodes: incompatibleNodes, edges });
  const withoutDetail = structuredClone(incompatibleNodes);
  delete withoutDetail[1].data.executionErrorDetail;
  const sigWithoutDetail = executionInputSignatures({ nodes: withoutDetail, edges });
  assert.deepEqual(sigWithDetail, sigWithoutDetail);

  const executionManager = createExecutionManager({
    executionsDir,
    mediaDir,
    gateway: {
      submit: async () => ({ taskId: 't', mode: 'submitted' }),
      awaitTask: async () => ({ url: '', type: 'video' }),
      capabilities: async () => catalog,
      currentMode: () => 'omnimux',
    },
  });
  t.after(() => executionManager.disposeAll());

  // 1. HTTP executionRoutes readiness 400 returns structured errorDetail
  const routes = createExecutionRoutes({
    store,
    mediaDir,
    resolveProjectFile: (_wsId, rel) => join(projectDir, rel),
    executionManager,
    getCatalog: async () => catalog,
  });
  const httpRes = await routes.tryHandle('POST', `/omnimux-workflow/api/workspaces/${saved.id}/executions`, {
    body: { mode: 'single', nodeIds: ['vid1'] },
  });
  assert.equal(httpRes?.status, 400);
  assert.equal(httpRes?.body?.errorDetail?.model, 'seedance-2-5');
  assert.equal(httpRes?.body?.errorDetail?.group, 'seedance-2-5-480p');
  assert.deepEqual(httpRes?.body?.errorDetail?.suggestedGroups?.map((g) => g.id), ['seedance-2-5-720p', 'seedance-2-5-720p-expr']);

  // 2. workflow_run readiness rejection returns structured errorDetail
  const runTool = createWorkflowRunTool({
    store,
    executionManager,
    mediaDir,
    resolveProjectFile: (_wsId, rel) => join(projectDir, rel),
    getCatalog: () => catalog,
  });
  const toolRes = await runTool.execute({ workspace_id: saved.id, mode: 'single', node_ids: ['vid1'] });
  assert.equal(toolRes.error, 'configuration_error');
  assert.equal(toolRes.errorDetail?.model, 'seedance-2-5');
  assert.deepEqual(toolRes.errorDetail?.supportedOperations?.map((o) => o.id), ['text_to_video']);

  // 3. summarizeNodes projects nodeStates[].errorDetail
  const prepared = prepareExecutionSlotGraph(withoutDetail, edges, catalog, new Set(['vid1']));
  const summary = summarizeNodes(
    saved,
    new Set(['vid1']),
    {
      nodeStates: {
        vid1: {
          status: 'error',
          startedAt: 1,
          completedAt: 2,
          error: 'failed',
          errorDetail: toolRes.errorDetail,
        },
      },
      nodeOutputs: {},
      mediaAssets: {},
    },
    mediaDir,
  );
  assert.equal(summary[0]?.errorDetail?.model, 'seedance-2-5');
  assert.equal(summary[0]?.errorDetail?.suggestedGroups?.[0]?.pricing?.pointsEstimate, 4.9);
  assert.ok(prepared.nodes.length === 2);
});
