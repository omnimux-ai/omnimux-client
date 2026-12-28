import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompatTestCatalog } from '../../shared/validation/compatTestCatalog.ts';
import { projectParamsForOperation, resolveInputAssignment } from '../../shared/validation/inputAssignment.ts';
import { buildContractView, buildUpstreamFingerprint, resolveModelView } from '../../shared/validation/compatKernel.ts';
import { createOmnimuxSeamClient } from './omnimuxGateway.ts';
import { createMaterialGatewayExecutor } from '../execution/materialGatewayExecutor.ts';
import { collectMaterialSlotInputs } from '../execution/materialSlotInputs.ts';

function makeImageCatalogWithBackground() {
  const catalog = createCompatTestCatalog();
  const model = catalog.models.find((m) => m.id === 'img-prompt-only');
  model.operations = [
    {
      id: 'text_to_image',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
      parameters: {
        background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
      },
    },
    {
      id: 'image_to_image',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'image', type: 'image', role: 'source', source: 'upstream_edge', min: 1, max: 1 }],
      parameters: {
        resolution: { options: [{ value: '1K' }, { value: '2K' }], defaultValue: '1K' },
      },
    },
    {
      id: 'image_upscale',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'image', type: 'image', role: 'source', source: 'upstream_edge', min: 1, max: 1 }],
      parameters: {
        resolution: { options: [{ value: '2K' }, { value: '4K' }], defaultValue: '2K' },
      },
    },
  ];
  model.listedOperations = model.operations.map((op) => `${model.id}#${op.id}`);
  return catalog;
}

test('projectParamsForOperation retains background when declared and drops it when undeclared', () => {
  const catalog = makeImageCatalogWithBackground();
  const model = resolveModelView(buildContractView(catalog), 'img-prompt-only');
  const t2i = model.operations.find((op) => op.id === 'text_to_image');
  const upscale = model.operations.find((op) => op.id === 'image_upscale');

  const kept = projectParamsForOperation(model, t2i, { background: 'transparent' });
  assert.equal(kept.params.background, 'transparent');
  assert.ok(!kept.dropped.includes('background'));

  const stripped = projectParamsForOperation(model, upscale, { background: 'transparent', resolution: '2K' });
  assert.equal(stripped.params.background, undefined);
  assert.equal(stripped.params.resolution, '2K');
  assert.ok(stripped.dropped.includes('background'));
});

test('omnimuxGateway.submit forwards background to imageGenerate.execute', async () => {
  const catalog = makeImageCatalogWithBackground();
  let captured;
  const client = createOmnimuxSeamClient({
    getSeam(name) {
      if (name === 'modelCatalog') return { list: () => catalog };
      if (name === 'imageGenerate') {
        return {
          execute: async (request) => {
            captured = request;
            return { type: 'image', taskId: 'task-bg', mode: 'submitted' };
          },
        };
      }
      return undefined;
    },
  });

  await client.submit({
    capability: 'image',
    model: 'img-prompt-only',
    operation: 'text_to_image',
    prompt: 'minimalist lamp',
    background: 'transparent',
    dest: '/tmp/unused-bg.png',
  });
  assert.equal(captured.background, 'transparent');
});

test('materialGatewayExecutor forwards background for text_to_image and strips it for image_to_image/image_upscale when undeclared', async () => {
  const catalog = makeImageCatalogWithBackground();
  const dir = mkdtempSync(join(tmpdir(), 'wf-bg-exec-'));
  const srcImg = join(dir, 'src.png');
  writeFileSync(srcImg, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const captured = [];
  const gateway = {
    async capabilities() { return catalog; },
    async submit(req) {
      captured.push(req);
      return { taskId: `t_${captured.length}`, mode: 'submitted' };
    },
    async awaitTask(_id, dest) {
      writeFileSync(dest, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      return { url: dest, type: 'image', mimeType: 'image/png', sizeBytes: 8 };
    },
    async reconcileTask() { throw new Error('unused'); },
  };
  const executor = createMaterialGatewayExecutor({ gateway, resolveProjectFile: () => srcImg });

  try {
    await executor.execute(
      {
        id: 'n_t2i',
        type: 'material',
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: 'ceramic mug',
          params: { model: 'img-prompt-only', operation: 'text_to_image', background: 'transparent' },
        },
      },
      { mediaDir: dir, catalog, upstreamOutputs: new Map(), upstreamBindings: [] },
    );

    await executor.execute(
      {
        id: 'n_upscale',
        type: 'material',
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: '',
          inputBindingVersion: 1,
          params: { model: 'img-prompt-only', operation: 'image_upscale', resolution: '2K', background: 'transparent' },
        },
      },
      {
        mediaDir: dir,
        catalog,
        upstreamOutputs: new Map([
          ['src_1', { mediaAssets: [{ type: 'image', url: srcImg, mimeType: 'image/png', sizeBytes: 8 }] }],
        ]),
        upstreamBindings: [
          {
            sourceNodeId: 'src_1',
            edgeId: 'e_1',
            output: { mediaAssets: [{ type: 'image', url: srcImg, path: srcImg, mimeType: 'image/png', sizeBytes: 8 }] },
          },
        ],
      },
    );

    await executor.execute(
      {
        id: 'n_i2i',
        type: 'material',
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: 'relight',
          inputBindingVersion: 1,
          params: { model: 'img-prompt-only', operation: 'image_to_image', resolution: '1K', background: 'transparent' },
        },
      },
      {
        mediaDir: dir,
        catalog,
        upstreamOutputs: new Map([
          ['src_1', { mediaAssets: [{ type: 'image', url: srcImg, mimeType: 'image/png', sizeBytes: 8 }] }],
        ]),
        upstreamBindings: [
          {
            sourceNodeId: 'src_1',
            edgeId: 'e_2',
            output: { mediaAssets: [{ type: 'image', url: srcImg, path: srcImg, mimeType: 'image/png', sizeBytes: 8 }] },
          },
        ],
      },
    );

    assert.equal(captured[0].background, 'transparent');
    assert.equal('background' in captured[1], false);
    assert.equal(captured[1].resolution, '2K');
    assert.equal('background' in captured[2], false);
    assert.equal(captured[2].resolution, '1K');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('projectParamsForOperation and executor isolate model-level background and line/flag disables', async () => {
  const catalog = createCompatTestCatalog();
  const model = catalog.models.find((m) => m.id === 'img-prompt-only');
  model.parameters = {
    background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
  };
  model.channelGroups = [
    {
      id: 'std-no-bg',
      label: 'Standard',
      enabled: true,
      default: true,
      constraints: { parameters: { background: { supported: false } } },
    },
    { id: 'pro-bg', label: 'Pro', enabled: true },
  ];
  model.operations = [
    {
      id: 'text_to_image',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
      parameters: {
        background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
      },
    },
    {
      id: 'image_to_image',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'image', type: 'image', role: 'source', source: 'upstream_edge', min: 1, max: 1 }],
      parameters: {
        resolution: { options: [{ value: '1K' }], defaultValue: '1K' },
      },
    },
  ];
  model.listedOperations = model.operations.map((op) => `${model.id}#${op.id}`);

  const viewModel = resolveModelView(buildContractView(catalog), 'img-prompt-only');
  const i2iOp = viewModel.operations.find((op) => op.id === 'image_to_image');
  const projected = projectParamsForOperation(viewModel, i2iOp, { background: 'transparent', resolution: '1K' });
  assert.equal(projected.params.background, undefined);
  assert.ok(projected.dropped.includes('background'));

  const dir = mkdtempSync(join(tmpdir(), 'wf-bg-line-'));
  const captured = [];
  const gateway = {
    async capabilities() { return catalog; },
    async submit(req) {
      captured.push(req);
      return { taskId: `t_${captured.length}`, mode: 'submitted' };
    },
    async awaitTask(_id, dest) {
      writeFileSync(dest, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      return { url: dest, type: 'image', mimeType: 'image/png', sizeBytes: 8 };
    },
    async reconcileTask() { throw new Error('unused'); },
  };
  const executor = createMaterialGatewayExecutor({ gateway });
  try {
    await executor.execute(
      {
        id: 'n_line_blocked',
        type: 'material',
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: 'glass vase',
          params: { model: 'img-prompt-only', operation: 'text_to_image', background: 'transparent', routing: { allowedGroups: ['std-no-bg'] } },
        },
      },
      { mediaDir: dir, catalog, upstreamOutputs: new Map(), upstreamBindings: [] },
    );
    assert.equal('background' in captured[0], false);

    // Also verify opDef.parameters.background.supported === false strips background
    model.operations[0].parameters.background.supported = false;
    await executor.execute(
      {
        id: 'n_op_disabled',
        type: 'material',
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: 'glass vase',
          params: { model: 'img-prompt-only', operation: 'text_to_image', background: 'transparent', routing: { allowedGroups: ['pro-bg'] } },
        },
      },
      { mediaDir: dir, catalog, upstreamOutputs: new Map(), upstreamBindings: [] },
    );
    assert.equal('background' in captured[1], false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('multi_reference cutout node retains multi_reference and background=transparent through assignment, slot collection, and execution', async () => {
  const catalog = createCompatTestCatalog();
  const model = catalog.models.find((m) => m.id === 'img-ref');
  model.operations = [
    {
      id: 'image_to_image',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'image', type: 'image', role: 'source', source: 'upstream_edge', min: 1, max: 1 }],
      parameters: {
        resolution: { options: [{ value: '1K' }], defaultValue: '1K' },
      },
    },
    {
      id: 'multi_reference',
      listed: true,
      output: { type: 'image' },
      inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 4 }],
      parameters: {
        background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
        outputFormat: { options: [{ value: 'png' }, { value: 'jpeg' }], defaultValue: 'png' },
      },
    },
  ];
  model.listedOperations = model.operations.map((op) => `${model.id}#${op.id}`);

  const dir = mkdtempSync(join(tmpdir(), 'wf-bg-multiref-'));
  const srcImg = join(dir, 'src.png');
  writeFileSync(srcImg, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const assignment = resolveInputAssignment({
    catalog,
    modelId: 'img-ref',
    outputType: 'image',
    preferredOperationId: 'multi_reference',
    autoOperationId: null,
    fingerprint: buildUpstreamFingerprint({
      prompt: 'cutout subject',
      assets: [{ sourceNodeId: 'src_1', edgeId: 'e_1', type: 'image', url: srcImg, mimeType: 'image/png', sizeBytes: 8, availability: 'ready' }],
    }),
  });
  assert.equal(assignment.operationId, 'multi_reference');

  const slotInputs = collectMaterialSlotInputs(
    {
      materialType: 'image',
      nodeKind: 'generate',
      prompt: 'cutout subject',
      inputBindingVersion: 1,
      autoOperationId: null,
      params: { model: 'img-ref', operation: 'multi_reference', background: 'transparent', outputFormat: 'png' },
    },
    {
      mediaDir: dir,
      upstreamOutputs: new Map([['src_1', { mediaAssets: [{ type: 'image', url: srcImg, mimeType: 'image/png', sizeBytes: 8 }] }]]),
      upstreamBindings: [{ sourceNodeId: 'src_1', edgeId: 'e_1', output: { mediaAssets: [{ type: 'image', url: srcImg, path: srcImg, mimeType: 'image/png', sizeBytes: 8 }] } }],
    },
    catalog,
    () => srcImg,
  );
  assert.equal(slotInputs.operationId, 'multi_reference');

  const captured = [];
  const gateway = {
    async capabilities() { return catalog; },
    async submit(req) {
      captured.push(req);
      return { taskId: 't_multiref', mode: 'submitted' };
    },
    async awaitTask(_id, dest) {
      writeFileSync(dest, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      return { url: dest, type: 'image', mimeType: 'image/png', sizeBytes: 8 };
    },
    async reconcileTask() { throw new Error('unused'); },
  };
  const executor = createMaterialGatewayExecutor({ gateway, resolveProjectFile: () => srcImg });
  try {
    await executor.execute(
      {
        id: 'n_cutout_multiref',
        type: 'material',
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: 'cutout subject',
          inputBindingVersion: 1,
          autoOperationId: null,
          params: { model: 'img-ref', operation: 'multi_reference', background: 'transparent', outputFormat: 'png' },
        },
      },
      {
        mediaDir: dir,
        catalog,
        upstreamOutputs: new Map([['src_1', { mediaAssets: [{ type: 'image', url: srcImg, mimeType: 'image/png', sizeBytes: 8 }] }]]),
        upstreamBindings: [{ sourceNodeId: 'src_1', edgeId: 'e_1', output: { mediaAssets: [{ type: 'image', url: srcImg, path: srcImg, mimeType: 'image/png', sizeBytes: 8 }] } }],
      },
    );
    assert.equal(captured[0].operation, 'multi_reference');
    assert.equal(captured[0].background, 'transparent');
    assert.equal(captured[0].outputFormat, 'png');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
