/**
 * End-to-end automated acceptance tests for all built-in AI apps (FEATURED_APPS_CARDS):
 * - Mounts the real `omnimux-workflow` Host wired to the real `omnimux` `modelCatalog` seam
 * - Executes all 7 built-in AI apps over real local HTTP (`POST /omnimux-workflow/api/apps/executions`)
 * - Polls execution status (`GET /omnimux-workflow/api/workspaces/:wsId/executions/:execId`) to completion
 * - Fetches the persisted artifact bytes (`GET /omnimux-workflow/api/workspaces/:wsId/file?...`)
 * - Verifies zero fake project pollution (`GET /omnimux-workflow/api/projects` remains empty)
 * - Verifies form overrides (`aspect_ratio`, `copywriting`, JSON picker `product_image`, `__model__`)
 * - Verifies managed video line catalog compatibility and Fail-Closed validation boundaries
 * - Verifies 「编辑应用」 fork creation (`createProjectForkFromManifest`) roundtrip against real Host
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

import { FEATURED_APPS_CARDS } from '../../omnimux/src/templates/featured-apps-data.js';
import { readBundledSnapshot } from '../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../omnimux/src/catalog/list.js';
import { PRESET_WORKFLOW_MAP } from '../src/client/projects/presetWorkflows.js';
import { createProjectForkFromManifest } from '../src/client/projects/appLibrary.js';
import { compactManifestForExecution } from '../src/shared/publish/publishSnapshot.ts';
import { mockCatalog } from '../src/workflow/seam/mockCatalog.ts';

const SRC_WORKFLOW_DIR = fileURLToPath(new URL('../src/workflow/', import.meta.url));
const TEST_TEMP_ROOT = mkdtempSync(join(tmpdir(), 'omnimux-builtin-apps-e2e-'));
const HOST_BUNDLE_PATH = join(TEST_TEMP_ROOT, 'workflow-host.mjs');

buildSync({
  stdin: {
    contents: [
      "export { mountWorkflowHost } from './index.ts';",
      "export { createHeadlessExecutionSeam, HeadlessExecutionError } from './execution/HeadlessExecutionSeam.ts';",
    ].join('\n'),
    resolveDir: SRC_WORKFLOW_DIR,
    sourcefile: 'builtin-apps-host-entry.ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: HOST_BUNDLE_PATH,
});

const { mountWorkflowHost, createHeadlessExecutionSeam, HeadlessExecutionError } = await import(
  pathToFileURL(HOST_BUNDLE_PATH).href
);

function removeDirWithRetry(targetDir, maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rmSync(targetDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * attempt);
    }
  }
}

test.after(() => {
  removeDirWithRetry(TEST_TEMP_ROOT);
});

async function startRealHostServer({ catalogOverride } = {}) {
  const runRoot = mkdtempSync(join(TEST_TEMP_ROOT, 'host-run-'));
  const appRoot = join(runRoot, 'workflow');
  const libraryRoot = join(runRoot, 'library');
  const catalog = catalogOverride ?? buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });

  const routes = [];
  const dispose = mountWorkflowHost(
    {
      webServer: {
        register(route) {
          routes.push(route);
          return () => {};
        },
      },
      get: (name) => {
        if (name === 'modelCatalog') return { list: () => catalog };
        if (name === 'connection') return { requestRejection: () => undefined };
        return undefined;
      },
    },
    {
      paths: {
        root: appRoot,
        workspacesDir: join(appRoot, 'workspaces'),
        executionsDir: join(appRoot, 'executions'),
        mediaDir: join(appRoot, 'media'),
      },
      libraryRoot,
      gatewayMode: 'mock',
      env: {},
    },
  );

  // Longest prefix first mirrors DSH webServer longest-prefix dispatch.
  routes.sort((a, b) => b.path.length - a.path.length);

  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/omnimux/model-catalog') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(catalog));
      return;
    }
    const route = routes.find((candidate) => pathname === candidate.path || pathname.startsWith(`${candidate.path}/`));
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not-found', pathname }));
      return;
    }
    void route.handler(req, res, { id: 'e2e-peer' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    catalog,
    appRoot,
    libraryRoot,
    async request(path, options = {}) {
      const resp = await fetch(`${baseUrl}${path}`, {
        method: options.method || 'GET',
        headers: options.body !== undefined ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : options.headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
      const text = await resp.text();
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      return { ok: resp.ok, status: resp.status, body: parsed, text };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      dispose();
      // Allow any in-flight mock timers or fs flushes to settle before cleanup.
      await new Promise((resolve) => setTimeout(resolve, 40));
      removeDirWithRetry(runRoot);
    },
  };
}

function buildDefaultInputs(manifest) {
  const inputs = {};
  const properties = manifest?.formSchema?.properties || {};
  for (const [key, prop] of Object.entries(properties)) {
    if (prop?.default !== undefined) {
      inputs[key] = prop.default;
    } else if (manifest?.fieldMappings?.[key]?.defaultValue !== undefined) {
      inputs[key] = manifest.fieldMappings[key].defaultValue;
    }
  }
  return inputs;
}

async function pollExecutionToCompletion(host, workspaceId, executionId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await host.request(
      `/omnimux-workflow/api/workspaces/${encodeURIComponent(workspaceId)}/executions/${encodeURIComponent(executionId)}`,
    );
    assert.equal(res.status, 200, `polling execution ${executionId} returned HTTP ${res.status}`);
    const exec = res.body?.execution;
    assert.ok(exec, 'polling response must include execution object');
    const st = String(exec.status || '').toLowerCase();
    if (st === 'completed') return exec;
    if (st === 'error' || st === 'failed' || st === 'cancelled') {
      assert.fail(`execution ${executionId} ended unexpectedly in status=${st}: ${exec.error || JSON.stringify(exec)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  assert.fail(`timed out polling execution ${executionId} after ${timeoutMs}ms`);
}

test('Built-in AI apps SSOT contract: all 7 FEATURED_APPS_CARDS align cleanly with PRESET_WORKFLOW_MAP', () => {
  assert.equal(FEATURED_APPS_CARDS.length, 7, '官方内置精选 AI 应用必须恰好为 7 款');

  for (const card of FEATURED_APPS_CARDS) {
    assert.ok(card.appId, '卡片必须包含 appId');
    assert.match(card.coverUrl, /^https:\/\/files\.omnimux\.ai\//, `${card.appId} coverUrl 必须指向官方 R2 资源`);
    assert.match(card.previewVideoUrl, /^https:\/\/files\.omnimux\.ai\//, `${card.appId} previewVideoUrl 必须指向官方 R2 资源`);
    assert.ok(card.manifest, `${card.appId} 必须自包含 manifest`);
    assert.equal(card.manifest.appId, card.appId);
    assert.ok(card.manifest.workflowBinding?.workspaceId, `${card.appId} 必须包含 workflowBinding.workspaceId`);
    assert.ok(card.manifest.formSchema?.properties, `${card.appId} 必须包含 formSchema.properties`);
    assert.ok(card.manifest.showcase?.items?.[0]?.posterUrl, `${card.appId} showcase 必须包含 posterUrl 兜底封面`);

    const preset = PRESET_WORKFLOW_MAP[card.appId];
    assert.ok(preset, `PRESET_WORKFLOW_MAP 缺少 ${card.appId} 的预置拓扑`);
    const nodeIds = new Set(preset.nodes.map((n) => n.id));
    for (const [fieldKey, mapping] of Object.entries(card.manifest.fieldMappings || {})) {
      assert.ok(nodeIds.has(mapping.nodeId), `${card.appId} fieldMappings.${fieldKey}.nodeId (${mapping.nodeId}) 必须在预置节点中存在`);
    }
  }
});

test('E2E: all 7 built-in AI apps execute cleanly over HTTP against real Workflow Host + omnimux modelCatalog without polluting projects', async () => {
  const host = await startRealHostServer();
  try {
    // 1. Verify /omnimux/model-catalog exposes Seedance 2.0 contract lines cleanly
    assert.ok(Array.isArray(host.catalog.video) && host.catalog.video.some((m) => m.id === 'seedance-2-0' || m.id === 'seedance-2.0'));

    // 2. Execute all 7 built-in apps through POST /omnimux-workflow/api/apps/executions (exact AppTab payload)
    const started = await Promise.all(
      FEATURED_APPS_CARDS.map(async (card) => {
        const inputs = buildDefaultInputs(card.manifest);
        const startRes = await host.request('/omnimux-workflow/api/apps/executions', {
          method: 'POST',
          body: {
            version: card.manifest.version,
            inputs,
            manifest: compactManifestForExecution(card.manifest),
          },
        });
        assert.equal(startRes.status, 200, `${card.appId} start failed (${startRes.status}): ${JSON.stringify(startRes.body)}`);
        assert.ok(startRes.body?.executionId, `${card.appId} 必须返回 executionId`);
        assert.equal(startRes.body?.workspaceId, `ws_${card.manifest.workflowBinding.workspaceId.slice(3)}`);
        assert.deepEqual(startRes.body?.outputNodeIds, ['node-video-generation-core']);
        return {
          appId: card.appId,
          executionId: startRes.body.executionId,
          workspaceId: startRes.body.workspaceId,
          outputNodeId: startRes.body.outputNodeIds[0],
        };
      }),
    );

    // 3. Poll every execution to completion & verify persisted artifact URL streams HTTP 200
    await Promise.all(
      started.map(async (run) => {
        const completed = await pollExecutionToCompletion(host, run.workspaceId, run.executionId);
        const assetUrl =
          completed.nodeOutputs?.[run.outputNodeId]?.mediaAssets?.[0]?.url ||
          completed.mediaAssets?.[run.outputNodeId]?.[0]?.url ||
          '';
        assert.ok(assetUrl, `${run.appId} 完成态必须产出 mediaAssets[0].url`);
        assert.ok(
          assetUrl.startsWith(`/omnimux-workflow/api/workspaces/${encodeURIComponent(run.workspaceId)}/file?`),
          `${run.appId} 产物 URL 必须落于独立应用工作区静态服务路由: ${assetUrl}`,
        );

        const artifactRes = await fetch(`${host.baseUrl}${assetUrl}`);
        assert.equal(artifactRes.status, 200, `${run.appId} 产物文件路由应返回 200`);
        const bytes = Buffer.from(await artifactRes.arrayBuffer());
        assert.ok(bytes.length > 0, `${run.appId} 产物文件流不得为空`);
      }),
    );

    // 4. Built-in app executions MUST NOT create fake entries in ProjectStore
    const projectsRes = await host.request('/omnimux-workflow/api/projects');
    assert.equal(projectsRes.status, 200);
    assert.deepEqual(projectsRes.body?.projects, [], '运行官方内置 AI 应用绝不得在项目库中生成伪项目');
  } finally {
    await host.close();
  }
});

test('E2E: form fieldMappings overrides (aspect_ratio, copywriting, JSON product_image picker, __model__) apply to executed nodes', async () => {
  const host = await startRealHostServer();
  try {
    const appDemo = FEATURED_APPS_CARDS.find((c) => c.appId === 'app-creatify-app-demo');
    assert.ok(appDemo);

    const customCopy = '定制卖点文案：16:9 横屏极限评测验证 E2E 参数注入';
    const customProductUrl = 'https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp';
    const pickerPayload = JSON.stringify({
      id: 'prod-custom-e2e',
      name: 'E2E 评测商品',
      sub: '商品库',
      url: customProductUrl,
      preview: customProductUrl,
      source: 'product',
    });

    const startRes = await host.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        version: appDemo.manifest.version,
        manifest: compactManifestForExecution(appDemo.manifest),
        inputs: {
          product_image: pickerPayload,
          copywriting: customCopy,
          aspect_ratio: '16:9',
          __model__: 'seedance-2-5',
        },
      },
    });
    assert.equal(startRes.status, 200, JSON.stringify(startRes.body));

    const completed = await pollExecutionToCompletion(host, startRes.body.workspaceId, startRes.body.executionId);
    assert.equal(completed.nodeOutputs?.['node-slot-product-image']?.mediaAssets?.[0]?.url, customProductUrl, 'JSON 商品选择器载荷必须作为输入节点输出传入');
    assert.equal(completed.nodeOutputs?.['node-slot-copywriting']?.text, customCopy, 'copywriting 必须作为文本节点输出传入');

    const persistedRecord = JSON.parse(
      readFileSync(join(host.appRoot, 'executions', startRes.body.executionId, 'execution.json'), 'utf8'),
    );
    const imgNode = persistedRecord.nodes.find((n) => n.id === 'node-slot-product-image');
    const copyNode = persistedRecord.nodes.find((n) => n.id === 'node-slot-copywriting');
    const genNode = persistedRecord.nodes.find((n) => n.id === 'node-video-generation-core');

    assert.equal(imgNode?.data?.mediaUrl, customProductUrl, 'JSON 商品选择器载荷必须被解包为 mediaUrl');
    assert.equal(copyNode?.data?.content, customCopy, 'copywriting 必须覆写文本槽位 content');
    assert.equal(copyNode?.data?.prompt, customCopy, 'copywriting 必须同步覆写文本槽位 prompt');
    assert.equal(genNode?.data?.params?.aspectRatio, 'adaptive', 'first_frame 操作下目录只声明 adaptive 时由准入规范收敛为 adaptive');
    assert.equal(genNode?.data?.model, 'seedance-2-5', '__model__ 必须覆写生成节点 model');
    assert.equal(genNode?.data?.params?.model, 'seedance-2-5', '__model__ 必须同步覆写 params.model');

    // 验证当目标操作（如 video_multi_ref）显式声明支持 16:9 时，aspect_ratio 覆写原样透传到执行节点
    const viralManifest = {
      appId: 'app-builtin-viral-replication',
      version: '1.0.0',
      workflowBinding: { workspaceId: 'ws-app-builtin-viral-replication', workflowVersion: 1 },
      fieldMappings: {
        reference_video: { nodeId: 'node-slot-reference-video', targetField: 'mediaUrl', mappingType: 'media', widget: 'media-uploader', required: true },
        rewrite_intent: { nodeId: 'node-slot-rewrite-intent', targetField: 'content', mappingType: 'text', widget: 'textarea', required: true },
        aspect_ratio: { nodeId: 'node-video-generation-core', targetField: 'params.aspectRatio', mappingType: 'param', widget: 'ratio-cards', required: false },
      },
    };
    const viralRes = await host.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        manifest: viralManifest,
        inputs: {
          reference_video: 'https://files.omnimux.ai/templates/explore-v1/sha256/7a/7adca79d2d106411accf915a79a1b4a40868533f41272864a0ed37cdf20730af.mp4',
          rewrite_intent: '保留节奏改为 16:9 横屏输出',
          aspect_ratio: '16:9',
        },
      },
    });
    assert.equal(viralRes.status, 200, JSON.stringify(viralRes.body));
    const viralCompleted = await pollExecutionToCompletion(host, viralRes.body.workspaceId, viralRes.body.executionId);
    assert.equal(viralCompleted.status, 'completed');
    const viralRecord = JSON.parse(
      readFileSync(join(host.appRoot, 'executions', viralRes.body.executionId, 'execution.json'), 'utf8'),
    );
    const viralGenNode = viralRecord.nodes.find((n) => n.id === 'node-video-generation-core');
    assert.equal(viralGenNode?.data?.params?.aspectRatio, '16:9', 'video_multi_ref 操作下 aspect_ratio=16:9 必须透传生效');
  } finally {
    await host.close();
  }
});

test('E2E: Fail-Closed security guards reject blob URLs, traversal workspaceId, and unknown apps', async () => {
  const host = await startRealHostServer();
  try {
    const appDemo = FEATURED_APPS_CARDS[0];

    const blobRes = await host.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        manifest: compactManifestForExecution(appDemo.manifest),
        inputs: {
          product_image: JSON.stringify({ name: 'local.png', url: 'blob:http://localhost/1234', source: 'upload' }),
          copywriting: 'test',
        },
      },
    });
    assert.equal(blobRes.status, 400);

    const traversalRes = await host.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        manifest: {
          appId: appDemo.appId,
          workflowBinding: { workspaceId: '../outside-root' },
        },
        inputs: buildDefaultInputs(appDemo.manifest),
      },
    });
    assert.equal(traversalRes.status, 400);
    assert.equal(traversalRes.body?.error, 'invalid-workspace-id');

    const unknownAppRes = await host.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        manifest: {
          appId: 'app-unknown-removed-999',
          workflowBinding: { workspaceId: 'ws-app-unknown-999' },
        },
        inputs: {},
      },
    });
    assert.equal(unknownAppRes.status, 400);
    assert.equal(unknownAppRes.body?.error, 'invalid-manifest');

    for (const badWorkspaceId of ['ws_', 'ws-']) {
      const badWsRes = await host.request('/omnimux-workflow/api/apps/executions', {
        method: 'POST',
        body: {
          manifest: {
            appId: appDemo.appId,
            workflowBinding: { workspaceId: badWorkspaceId },
          },
          inputs: buildDefaultInputs(appDemo.manifest),
        },
      });
      assert.equal(badWsRes.status, 400, `Expected 400 for workspaceId=${badWorkspaceId}`);
      assert.equal(badWsRes.body?.error, 'invalid-workspace-id');
    }

    for (const unsafeUrl of [
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      '/%2e%2e/secret.png',
      'https://user:pass@files.omnimux.ai/a.png',
    ]) {
      const unsafeMediaRes = await host.request('/omnimux-workflow/api/apps/executions', {
        method: 'POST',
        body: {
          manifest: compactManifestForExecution(appDemo.manifest),
          inputs: { product_image: unsafeUrl, copywriting: 'test' },
        },
      });
      assert.equal(unsafeMediaRes.status, 400, `Expected 400 for unsafe media URL ${unsafeUrl}`);
    }
  } finally {
    await host.close();
  }
});

test('E2E: Managed video line catalog (channelGroups + effectiveVideoVersion) admits built-in app execution cleanly', async () => {
  const managedCatalog = {
    source: 'omnimux',
    schemaVersion: '1.1',
    defaults: { video: 'seedance-2-0' },
    defaultsByOperation: { first_frame: 'seedance-2-0' },
    video: [
      {
        id: 'seedance-2-0',
        label: 'Seedance 2.0',
        executionStatus: 'ready',
        visible: true,
        selectable: true,
        effectiveVideoVersion: 'ev-2026-12',
        channelGroups: [
          {
            id: 'official-line',
            label: '官方直连线路',
            wireGroup: 'official-line',
            enabled: true,
            default: true,
            effectiveVersion: 'ev-2026-12',
            defaultOperationId: 'first_frame',
            pricing: { unit: 'second', points: 10 },
            constraints: { parameters: { aspectRatio: { only: ['9:16', '16:9', '1:1'] } } },
            effectiveOperations: [
              {
                id: 'first_frame',
                label: '首帧',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 },
                  { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
                ],
                parameters: {
                  aspectRatio: { options: [{ value: '9:16', label: '9:16' }, { value: '16:9', label: '16:9' }, { value: '1:1', label: '1:1' }], defaultValue: '9:16' },
                  duration: { range: { min: 4, max: 15, step: 1 }, defaultValue: 5 },
                },
              },
            ],
          },
        ],
      },
    ],
    models: [
      {
        id: 'seedance-2-0',
        aliases: ['seedance-2.0'],
        label: 'Seedance 2.0',
        listed: true,
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        effectiveVideoVersion: 'ev-2026-12',
        channelGroups: [
          {
            id: 'official-line',
            label: '官方直连线路',
            wireGroup: 'official-line',
            enabled: true,
            default: true,
            effectiveVersion: 'ev-2026-12',
            defaultOperationId: 'first_frame',
            pricing: { unit: 'second', points: 10 },
            constraints: { parameters: { aspectRatio: { only: ['9:16', '16:9', '1:1'] } } },
            effectiveOperations: [
              {
                id: 'first_frame',
                label: '首帧',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 },
                  { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
                ],
                parameters: {
                  aspectRatio: { options: [{ value: '9:16', label: '9:16' }, { value: '16:9', label: '16:9' }, { value: '1:1', label: '1:1' }], defaultValue: '9:16' },
                  duration: { range: { min: 4, max: 15, step: 1 }, defaultValue: 5 },
                },
              },
            ],
          },
        ],
        operations: [
          {
            id: 'first_frame',
            label: '首帧',
            listed: true,
            output: { type: 'video' },
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 },
              { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
            ],
          },
        ],
        parameters: {
          aspectRatio: { options: [{ value: '9:16', label: '9:16' }, { value: '16:9', label: '16:9' }, { value: '1:1', label: '1:1' }], defaultValue: '9:16' },
          duration: { range: { min: 4, max: 15, step: 1 }, defaultValue: 5 },
        },
      },
    ],
  };

  const host = await startRealHostServer({ catalogOverride: managedCatalog });
  try {
    const card = FEATURED_APPS_CARDS[0];
    const startRes = await host.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        manifest: compactManifestForExecution(card.manifest),
        inputs: buildDefaultInputs(card.manifest),
      },
    });
    assert.equal(startRes.status, 200, `managed line catalog rejected built-in app: ${JSON.stringify(startRes.body)}`);
    const completed = await pollExecutionToCompletion(host, startRes.body.workspaceId, startRes.body.executionId);
    assert.equal(completed.status, 'completed');
    const persistedRecord = JSON.parse(
      readFileSync(join(host.appRoot, 'executions', startRes.body.executionId, 'execution.json'), 'utf8'),
    );
    const genNode = persistedRecord.nodes.find((n) => n.id === 'node-video-generation-core');
    assert.equal(genNode?.data?.params?.routing?.channelGroupId, 'official-line');
  } finally {
    await host.close();
  }

  // Negative check: when the managed catalog has NO unique `default: true` line, it MUST fail closed.
  const noDefaultCatalog = structuredClone(managedCatalog);
  noDefaultCatalog.video[0].channelGroups[0].default = false;
  noDefaultCatalog.models[0].channelGroups[0].default = false;
  const hostNoDefault = await startRealHostServer({ catalogOverride: noDefaultCatalog });
  try {
    const card = FEATURED_APPS_CARDS[0];
    const rejected = await hostNoDefault.request('/omnimux-workflow/api/apps/executions', {
      method: 'POST',
      body: {
        manifest: compactManifestForExecution(card.manifest),
        inputs: buildDefaultInputs(card.manifest),
      },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.body?.message || '', /line_selection_required/);
  } finally {
    await hostNoDefault.close();
  }
});

test('E2E: non-app unbound workspace without project continues to fail-closed with project_required', async () => {
  const created = [];
  const seam = createHeadlessExecutionSeam({
    executionManager: {
      createExecution(opts) {
        created.push(opts);
        return { context: { id: 'e1', workflowId: opts.workspaceId, status: 'running' }, createdAt: new Date().toISOString() };
      },
    },
    workspaceStore: {
      resolveProjectRoot: () => null,
    },
    getCatalog: async () => mockCatalog(),
    ensureAppWorkspaceRoot: () => ({ path: '/tmp/should-not-bypass-for-non-app' }),
  });

  await assert.rejects(
    async () => {
      await seam.executeHeadless({
        workspaceId: 'ws_unbound_canvas',
        snapshot: {
          nodes: [
            { id: 'img-gen', type: 'material', data: { materialType: 'image', nodeKind: 'generate', model: 'mock-image-1', prompt: 'hello' } },
          ],
          edges: [],
        },
      });
    },
    (err) => err instanceof HeadlessExecutionError && err.code === 'project_required',
  );
  assert.equal(created.length, 0);
});

test('E2E: Built-in app 「编辑应用」 fork creates project copy and normalized GroupNode canvas on real Host', async () => {
  const host = await startRealHostServer();
  try {
    const card = FEATURED_APPS_CARDS[1];
    const fork = await createProjectForkFromManifest(card.manifest, {
      createProjectFn: async (title, _desc, projectRoot) => {
        return host.request('/omnimux-workflow/api/projects', {
          method: 'POST',
          body: { title, ...(projectRoot ? { path: projectRoot } : {}) },
        });
      },
      requestFn: async (url, opts = {}) => {
        return host.request(url, { method: opts.method || 'GET', body: opts.body });
      },
    });

    assert.ok(fork.project?.id, '副本工程必须返回 project.id');
    assert.ok(fork.workspaceId, '副本工程必须返回 workspaceId');
    assert.ok(fork.groupId, '副本画布必须生成 groupId');

    const canvasRes = await host.request(`/omnimux-workflow/api/workspaces/${encodeURIComponent(fork.workspaceId)}`);
    assert.equal(canvasRes.status, 200);
    const savedNodes = canvasRes.body?.workspace?.nodes || canvasRes.body?.nodes || [];
    const savedEdges = canvasRes.body?.workspace?.edges || canvasRes.body?.edges || [];
    const groupNode = savedNodes.find((n) => n.type === 'group' && n.id === fork.groupId);
    assert.ok(groupNode, '保存后的副本画布必须包含打组容器 GroupNode');
    const childNodes = savedNodes.filter((n) => n.parentId === fork.groupId);
    assert.equal(childNodes.length, 3, '副本组内必须完整包含 3 个业务节点');
    assert.equal(savedEdges.length, 2, '副本画布必须完整包含 2 条规范化连线');
    assert.ok(savedEdges.every((e) => e.sourceHandle === 'out' && e.targetHandle === 'in'));
  } finally {
    await host.close();
  }
});
