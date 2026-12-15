import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const pkgRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const bundleDir = mkdtempSync(join(tmpdir(), 'wf-cost-estimate-test-'));
after(() => rmSync(bundleDir, { recursive: true, force: true }));
const outFile = join(bundleDir, 'bundle.mjs');
buildSync({
  stdin: {
    contents: [
      `export { createWorkflowRunTool } from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/agent/agentReadTools.ts'))};`,
      `export { estimateSubgraphCost } from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/agent/costEstimate.ts'))};`,
      `export { createWorkspaceStore } from ${JSON.stringify(resolve(pkgRoot, 'src/workflow/workspace/WorkspaceStore.ts'))};`,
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

const { createWorkflowRunTool, estimateSubgraphCost, createWorkspaceStore } = await import(outFile);

const pricingCatalog = {
  models: [
    {
      id: 'gpt-image-2.5',
      listed: true,
      operations: [{
        id: 'text_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [{ slot: 'prompt', role: 'prompt', type: 'text', source: 'node_field', min: 1, max: 1 }],
        parameters: { n: { type: 'integer', minimum: 1, maximum: 4 } },
      }],
      channelGroups: [
        {
          id: 'standard',
          label: 'Standard',
          enabled: true,
          default: true,
          pricing: { billingMode: 'per_task', pointsEstimate: 2.5, quoteKind: 'fixed' },
        },
        {
          id: 'hq',
          label: 'HQ',
          enabled: true,
          pricing: { billingMode: 'per_task', pointsEstimate: 6, quoteKind: 'fixed' },
        },
      ],
    },
    {
      id: 'seedance-2-5',
      listed: true,
      effectiveVideoVersion: 'v1',
      operations: [{
        id: 'text_to_video',
        listed: true,
        output: { type: 'video' },
        inputs: [{ slot: 'prompt', role: 'prompt', type: 'text', source: 'node_field', min: 1, max: 1 }],
      }],
      channelGroups: [
        {
          id: 'std-480p',
          label: '480p',
          enabled: true,
          default: true,
          effectiveVersion: 'v1',
          effectiveOperations: [{
            id: 'text_to_video',
            listed: true,
            output: { type: 'video' },
            inputs: [{ slot: 'prompt', role: 'prompt', type: 'text', source: 'node_field', min: 1, max: 1 }],
          }],
          pricing: { billingMode: 'per_second', pointsEstimate: 10, quoteKind: 'linear' },
        },
      ],
    },
    {
      id: 'unknown-cost-model',
      listed: true,
      operations: [{
        id: 'text_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [{ slot: 'prompt', role: 'prompt', type: 'text', source: 'node_field', min: 1, max: 1 }],
      }],
      channelGroups: [
        {
          id: 'dynamic-line',
          label: 'Dynamic',
          enabled: true,
          default: true,
          pricing: { billingMode: 'per_token', pointsEstimate: null, pointsNote: 'per-token-unavailable' },
        },
      ],
    },
  ],
};

function setupWorkflowRunHarness(t, nodes) {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cost-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projectRoot = join(dir, 'project');
  mkdirSync(projectRoot, { recursive: true });
  writeFileSync(join(projectRoot, 'seed.txt'), 'ok');

  const store = createWorkspaceStore({
    workspacesDir: join(dir, 'workspaces'),
    resolveProjectRoot: () => ({ id: 'proj_1', name: 'Demo Project', path: projectRoot }),
  });
  const ws = store.create('Cost Guard Demo');
  store.save(ws.id, { expectedVersion: ws.version, nodes, edges: [] });

  let executionsCreated = 0;
  const executionManager = {
    findRecoverableTasks: () => ({}),
    createExecution: (opts) => {
      executionsCreated += 1;
      return {
        context: { id: 'exec_real_1', workspaceId: opts.workspaceId, status: 'running', totalNodes: opts.nodes.length },
      };
    },
    getSnapshot: () => ({
      id: 'exec_real_1',
      workspaceId: ws.id,
      status: 'completed',
      totalNodes: nodes.length,
      startedAt: 1,
      completedAt: 2,
      progress: { total: nodes.length, completed: nodes.length, failed: 0, running: 0, pending: 0 },
      nodeStates: {},
    }),
  };

  const tool = createWorkflowRunTool({
    store,
    executionManager,
    mediaDir: join(dir, 'media'),
    getExecutionCatalog: () => pricingCatalog,
  });

  return { ws, tool, getExecutionsCreated: () => executionsCreated };
}

test('estimateSubgraphCost computes material generate nodes, skips import/local tool nodes, handles video duration scaling, byok, and unknown nodes', () => {
  const nodes = [
    {
      id: 'img-1',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'gpt-image-2.5', routing: { allowedGroups: ['hq'] }, n: 2, prompt: 'chair' },
      },
    },
    {
      id: 'vid-1',
      type: 'material',
      data: {
        materialType: 'video',
        nodeKind: 'generate',
        params: { model: 'seedance-2-5', routing: { allowedGroups: ['std-480p'] }, duration: 10, prompt: 'pan' },
      },
    },
    {
      id: 'byok-1',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'custom-flux', routing: { sourceType: 'byok', provider: 'custom' }, prompt: 'custom' },
      },
    },
    {
      id: 'unk-1',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'unknown-cost-model', routing: { allowedGroups: ['dynamic-line'] }, prompt: 'unk' },
      },
    },
    {
      id: 'imp-1',
      type: 'material',
      data: { materialType: 'image', nodeKind: 'import', mediaUrl: 'https://example.test/ref.png' },
    },
  ];
  const est = estimateSubgraphCost(nodes, pricingCatalog);
  assert.equal(est.items.length, 4);
  assert.equal(est.items[0].pointsEstimate, 12); // 6 * 2
  assert.equal(est.items[0].group, 'hq');
  assert.equal(est.items[1].pointsEstimate, 20); // 10 * (10 / 5)
  assert.equal(est.items[2].priceStatus, 'byok');
  assert.equal(est.items[3].priceStatus, 'unknown');
  assert.deepEqual(est.unknownCostNodes, ['unk-1']);
  assert.equal(est.totalKnownPoints, 32);
});

test('workflow_run dry_run returns itemized quote with charged=false and never starts execution', async (t) => {
  const { ws, tool, getExecutionsCreated } = setupWorkflowRunHarness(t, [
    {
      id: 'n1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'gpt-image-2.5', operation: 'text_to_image', routing: { allowedGroups: ['standard'] }, prompt: 'lamp', n: 3 },
      },
    },
  ]);

  const dry = await tool.execute({ workspace_id: ws.id, dry_run: true, max_points: 5 });
  assert.equal(dry.mode, 'dry_run');
  assert.equal(dry.charged, false);
  assert.equal(dry.costEstimate.totalKnownPoints, 7.5);
  assert.equal(dry.withinBudget, false);
  assert.equal(getExecutionsCreated(), 0);
});

test('workflow_run enforces max_points ceiling and unknown-cost fail-closed before launching execution', async (t) => {
  const { ws, tool, getExecutionsCreated } = setupWorkflowRunHarness(t, [
    {
      id: 'n1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'gpt-image-2.5', operation: 'text_to_image', routing: { allowedGroups: ['hq'] }, prompt: 'chair' },
      },
    },
    {
      id: 'n2',
      type: 'material',
      position: { x: 200, y: 0 },
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'unknown-cost-model', operation: 'text_to_image', routing: { allowedGroups: ['dynamic-line'] }, prompt: 'table' },
      },
    },
  ]);

  const unknownBlocked = await tool.execute({ workspace_id: ws.id, max_points: 10 });
  assert.equal(unknownBlocked.error, 'budget_unknown');
  assert.equal(getExecutionsCreated(), 0);

  const overBudget = await tool.execute({ workspace_id: ws.id, max_points: 5, allow_unknown_cost: true });
  assert.equal(overBudget.error, 'budget_exceeded');
  assert.equal(getExecutionsCreated(), 0);

  const invalidCombined = await tool.execute({ workspace_id: ws.id, execution_id: 'exec_1', dry_run: true });
  assert.equal(invalidCombined.error, 'invalid-args');

  const allowed = await tool.execute({ workspace_id: ws.id, max_points: 10, allow_unknown_cost: true, wait: false });
  assert.equal(allowed.executionId, 'exec_real_1');
  assert.equal(getExecutionsCreated(), 1);
});

test('estimateSubgraphCost uses conservative max across multi-group allowedGroups pool and marks unknown if any candidate is unquoted', () => {
  const multiQuoted = estimateSubgraphCost([
    {
      id: 'pool-1',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'gpt-image-2.5', routing: { allowedGroups: ['standard', 'hq'] }, prompt: 'desk' },
      },
    },
  ], pricingCatalog);
  assert.equal(multiQuoted.items[0].priceStatus, 'quoted');
  assert.equal(multiQuoted.items[0].pointsEstimate, 6);
  assert.equal(multiQuoted.totalKnownPoints, 6);

  const mixedCatalog = {
    models: [
      {
        id: 'mixed-model',
        listed: true,
        operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' }, inputs: [] }],
        channelGroups: [
          { id: 'cheap', label: 'Cheap', enabled: true, pricing: { billingMode: 'per_task', pointsEstimate: 1 } },
          { id: 'unquoted', label: 'Dynamic', enabled: true, pricing: { billingMode: 'per_token', pointsEstimate: null } },
        ],
      },
    ],
  };
  const multiUnknown = estimateSubgraphCost([
    {
      id: 'pool-2',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        params: { model: 'mixed-model', routing: { allowedGroups: ['cheap', 'unquoted'] }, prompt: 'desk' },
      },
    },
  ], mixedCatalog);
  assert.equal(multiUnknown.items[0].priceStatus, 'unknown');
  assert.deepEqual(multiUnknown.unknownCostNodes, ['pool-2']);
});
