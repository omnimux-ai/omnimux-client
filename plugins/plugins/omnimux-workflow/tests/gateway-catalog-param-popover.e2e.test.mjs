import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { normalizePricingPayload } from '../../omnimux/src/catalog/cloud/snapshot.js';
import { readBundledSnapshot } from '../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../omnimux/src/catalog/list.js';

const here = dirname(fileURLToPath(import.meta.url));
const workflowRoot = resolve(here, '..');
const pluginsRoot = resolve(workflowRoot, '..', '..');
const hubRoot = resolve(workflowRoot, '..', 'omnimux');
const requireWorkflow = createRequire(join(workflowRoot, 'package.json'));
const fastCheckPath = createRequire(join(pluginsRoot, 'package.json')).resolve('fast-check');
const fc = requireWorkflow(fastCheckPath);

const bundleResult = await build({
  stdin: {
    contents: `
      export { renderToStaticMarkup } from 'react-dom/server';
      export { createElement } from 'react';
      export { VideoParamPopover } from './src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.tsx';
      export { ImageParamPopover } from './src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/ImageParamPopover.tsx';
      export { resolveEffectiveVideoParams } from './src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.ts';
      export { formatVideoSummary } from './src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/summaryFormatter.ts';
      export { resolveEffectiveImageParams } from './src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamAdapter.ts';
      export {
        resolveEffectiveVideoGroup,
        transitionEffectiveVideoParams,
        narrowCatalogByRouting,
        narrowModelByLineConstraints,
        formatRequiredParameterLabel,
      } from './src/shared/validation/lineConstraints.ts';
      export { findExecutionReadinessFailure } from './src/shared/validation/executionReadiness.ts';
      export { resolveCanvasSubmission } from './src/workflow/seam/submitGuard.ts';
    `,
    resolveDir: workflowRoot,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  nodePaths: [join(workflowRoot, 'node_modules'), join(pluginsRoot, 'node_modules')],
  define: { 'process.env.NODE_ENV': '"test"' },
  plugins: [
    {
      name: 'real-child-controls-shell-only',
      setup(builder) {
        builder.onResolve({ filter: /\/cfg\/CfgPopoverShell\.tsx$/ }, (args) => ({
          path: args.path,
          namespace: 'shell-passthrough',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'shell-passthrough' }, () => ({
          contents: `
            import { createElement } from 'react';
            export function CfgPopoverShell({ isOpen, children, ariaLabel, className }) {
              if (!isOpen) return null;
              return createElement('div', { role: 'dialog', 'aria-label': ariaLabel, className }, children);
            }
          `,
          resolveDir: workflowRoot,
        }));

        builder.onResolve({ filter: /\/ui\/index\.ts$/ }, (args) => ({
          path: args.path,
          namespace: 'minimal-ui-primitives',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'minimal-ui-primitives' }, () => ({
          contents: `
            import { createElement } from 'react';
            export function CustomSelect({ options = [], value, onChange }) {
              return createElement(
                'select',
                { value: value ?? '', onChange: (e) => onChange?.(e.target.value) },
                options.map((opt) => createElement('option', { key: String(opt.value), value: opt.value }, opt.label)),
              );
            }
            export function CustomSlider({ min, max, step, value, onChange }) {
              return createElement('input', { type: 'range', min, max, step, value: value ?? min, onChange: () => {} });
            }
          `,
          resolveDir: workflowRoot,
        }));

        builder.onResolve({ filter: /^lucide-react$/ }, (args) => ({
          path: args.path,
          namespace: 'svg-icons',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'svg-icons' }, () => ({
          contents: `
            import { createElement } from 'react';
            const icon = (name) => () => createElement('svg', { 'data-icon': name });
            export const FileText = icon('FileText');
            export const X = icon('X');
            export const Check = icon('Check');
            export const Volume2 = icon('Volume2');
            export const VolumeX = icon('VolumeX');
          `,
          resolveDir: workflowRoot,
        }));
      },
    },
  ],
});

const uiModule = { exports: {} };
new Function('require', 'module', 'exports', bundleResult.outputFiles[0].text)(
  requireWorkflow,
  uiModule,
  uiModule.exports,
);
const ui = uiModule.exports;

function parseHtml(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
  const document = dom.window.document;
  const radios = [...document.querySelectorAll('[role="radio"]')];
  return {
    document,
    radios,
    radioTexts: radios.map((el) => el.textContent?.trim() ?? ''),
    cleanup: () => dom.window.close(),
  };
}

function renderVideoPopover(catalog, modelId, routing, operationId, paramOverrides = {}) {
  const selection = ui.resolveEffectiveVideoGroup(catalog, modelId, routing);
  const effectiveCatalog = selection
    ? ui.narrowCatalogByRouting(catalog, modelId, routing, { model: modelId, routing, operation: operationId })
    : catalog;
  const modelItem = (effectiveCatalog.video ?? []).find((m) => m.id === modelId)
    ?? (effectiveCatalog.models ?? []).find((m) => m.id === modelId);
  const rawParams = {
    model: modelId,
    ...(routing ? { routing } : {}),
    operation: operationId,
    ...paramOverrides,
  };
  const effective = ui.resolveEffectiveVideoParams({
    params: rawParams,
    schema: modelItem?.parameters ?? {},
    modelItem,
    catalog: effectiveCatalog,
    effectiveVideoGroup: selection ? selection.group ?? null : undefined,
  });
  const schema = effective.choiceSchema ?? effective.schema;
  const html = ui.renderToStaticMarkup(
    ui.createElement(ui.VideoParamPopover, {
      triggerRef: { current: null },
      params: effective,
      schema,
      modelItem,
      isOpen: true,
      onClose: () => {},
      onParamChange: () => {},
    }),
  );
  return { effective, schema, html };
}

function renderImagePopover(catalog, modelId, operationId) {
  const modelItem = (catalog.image ?? []).find((m) => m.id === modelId)
    ?? (catalog.models ?? []).find((m) => m.id === modelId);
  const effective = ui.resolveEffectiveImageParams({
    params: { model: modelId, operation: operationId },
    schema: modelItem?.parameters ?? {},
    modelItem,
    catalog,
  });
  const html = ui.renderToStaticMarkup(
    ui.createElement(ui.ImageParamPopover, {
      triggerRef: { current: null },
      params: effective,
      isOpen: true,
      onClose: () => {},
      onParamChange: () => {},
    }),
  );
  return { effective, html };
}

test('seedance-2-5 gateway effective_video fixture renders real aspect ratio cards, resolution segments, and localized missing-param alerts across all groups', () => {
  const fixturePath = join(hubRoot, 'src/catalog/testdata/gateway-grouped-video/seedance-openai-catalog.json');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const pricing = fixture['/api/pricing'];
  const { snapshot } = normalizePricingPayload(pricing);
  const catalog = buildModelCatalog({ snapshot, env: {} });

  const seedance = catalog.video.find((m) => m.id === 'seedance-2-5');
  assert.ok(seedance?.channelGroups?.length > 0, 'seedance-2-5 must expose gateway channelGroups');

  for (const group of seedance.channelGroups) {
    const routing = { channelGroupId: group.id, allowedGroups: [group.id], sourceType: 'official' };
    const opIds = [...new Set((group.effectiveOperations ?? []).map((op) => op.id))];
    assert.ok(opIds.length > 0, `group ${group.id} must expose effective operations`);
    for (const opId of opIds) {
      const { effective, html } = renderVideoPopover(catalog, 'seedance-2-5', routing, opId);
      const parsed = parseHtml(html);
      try {
        assert.ok(parsed.radios.length > 0, `${group.id}/${opId} must render radio controls`);
        for (const text of parsed.radioTexts) {
          assert.ok(text.length > 0, `blank radio button rendered for ${group.id}/${opId}: ${html}`);
        }
        for (const blocked of effective.blocked ?? []) {
          assert.doesNotMatch(blocked.message, /「[a-zA-Z_]+」/, `raw key leaked in blocked alert: ${blocked.message}`);
        }
      } finally {
        parsed.cleanup();
      }
    }
  }

  // Exact regression probe for seedance-2-5-720p text_to_video:
  // 6 aspect ratio cards with real labels + 720p resolution label + localized duration alert.
  const t2v = renderVideoPopover(
    catalog,
    'seedance-2-5',
    { channelGroupId: 'seedance-2-5-720p', allowedGroups: ['seedance-2-5-720p'], sourceType: 'official' },
    'text_to_video',
  );
  const t2vDom = parseHtml(t2v.html);
  try {
    const ratioLabels = [...t2vDom.document.querySelectorAll('.wf-cfg-aspect-card__label')].map((el) => el.textContent?.trim());
    assert.deepEqual(ratioLabels, ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9']);
    const segLabels = [...t2vDom.document.querySelectorAll('.wf-cfg-seg__label')].map((el) => el.textContent?.trim());
    assert.ok(segLabels.includes('720p'), `expected 720p in resolution segment labels, got ${JSON.stringify(segLabels)}`);
    assert.equal(t2v.effective.duration, 5);
    assert.equal(t2v.effective.blocked?.[0]?.field, 'aspectRatio');
    assert.equal(t2v.effective.blocked?.[0]?.message, '请设置参数「比例」');
    const slider = t2vDom.document.querySelector('input[type="range"][min="5"][max="30"]');
    assert.ok(slider, 'duration range slider must render immediately at default minimum');
    assert.equal(slider.getAttribute('value'), '5');
    assert.equal([...t2vDom.document.querySelectorAll('button')].some((btn) => btn.textContent?.includes('设为')), false);
    const resBtn = [...t2vDom.document.querySelectorAll('button[role="radio"]')].find((btn) => btn.textContent?.trim() === '720p');
    assert.ok(resBtn?.classList.contains('wf-cfg-seg__item--readonly'));
    assert.equal(resBtn.hasAttribute('disabled'), false);
  } finally {
    t2vDom.cleanup();
  }
});

test('grouped example fixture and bundled catalog render non-blank labels across all listed video & image models and operations', () => {
  const examplePath = join(hubRoot, 'src/catalog/testdata/gateway-grouped-video/catalog.json');
  const examplePayload = JSON.parse(readFileSync(examplePath, 'utf8'))['/api/pricing'];
  const exampleCatalog = buildModelCatalog({ snapshot: normalizePricingPayload(examplePayload).snapshot, env: {} });
  const exModel = exampleCatalog.video.find((m) => m.id === 'example-group-video');
  assert.ok(exModel?.channelGroups?.length > 0);
  for (const group of exModel.channelGroups) {
    const routing = { channelGroupId: group.id, allowedGroups: [group.id], sourceType: 'official' };
    for (const opId of [...new Set((group.effectiveOperations ?? []).map((op) => op.id))]) {
      const { html } = renderVideoPopover(exampleCatalog, exModel.id, routing, opId);
      const dom = parseHtml(html);
      try {
        for (const text of dom.radioTexts) {
          assert.ok(text.length > 0, `blank radio button for ${exModel.id}@${group.id}/${opId}`);
        }
      } finally {
        dom.cleanup();
      }
    }
  }

  const bundledCatalog = buildModelCatalog({ snapshot: readBundledSnapshot().snapshot, env: {} });
  for (const videoModel of bundledCatalog.video) {
    for (const op of (videoModel.operations ?? []).filter((o) => o.listed !== false)) {
      const { effective, html } = renderVideoPopover(bundledCatalog, videoModel.id, undefined, op.id);
      const dom = parseHtml(html);
      try {
        for (const text of dom.radioTexts) {
          assert.ok(text.length > 0, `blank radio button for bundled video ${videoModel.id}/${op.id}`);
        }
        for (const blocked of effective.blocked ?? []) {
          assert.doesNotMatch(blocked.message, /「[a-zA-Z_]+」/);
        }
      } finally {
        dom.cleanup();
      }
    }
  }
  for (const imageModel of bundledCatalog.image) {
    for (const op of (imageModel.operations ?? []).filter((o) => o.listed !== false)) {
      const { html } = renderImagePopover(bundledCatalog, imageModel.id, op.id);
      const dom = parseHtml(html);
      try {
        for (const text of dom.radioTexts) {
          assert.ok(text.length > 0, `blank radio button for bundled image ${imageModel.id}/${op.id}`);
        }
      } finally {
        dom.cleanup();
      }
    }
  }
});

test('property: arbitrary valid gateway video parameter shapes projected end-to-end never render blank controls', () => {
  const aspectSubset = fc.uniqueArray(fc.constantFrom('16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'), { minLength: 1, maxLength: 6 });
  const resolutionSubset = fc.uniqueArray(fc.constantFrom('480p', '720p', '1080p', '4K'), { minLength: 1, maxLength: 4 });
  const durationChoice = fc.oneof(
    fc.uniqueArray(fc.constantFrom(4, 5, 8, 10, 15), { minLength: 1, maxLength: 5 }).map((vals) => ({
      name: 'duration',
      type: 'integer',
      enum: vals,
      required: true,
    })),
    fc.record({ min: fc.constantFrom(4, 5), max: fc.constantFrom(10, 30) }).map(({ min, max }) => ({
      name: 'duration',
      type: 'integer',
      minimum: min,
      maximum: max,
      step: 1,
      required: true,
    })),
  );

  fc.assert(
    fc.property(aspectSubset, resolutionSubset, durationChoice, fc.boolean(), (aspects, resolutions, durationParam, fixedRes) => {
      const variantOp = {
        id: 'text_to_video',
        modeKind: 'text_to_video',
        executable: true,
        gateway_protocol: 'openai_video',
        inputs: [{ slot: 'prompt', type: 'text', required: true }],
        parameters: [
          { name: 'aspect_ratio', type: 'enum', enum: aspects, ...(aspects.length === 1 ? { fixed: aspects[0] } : {}) },
          fixedRes
            ? { name: 'resolution', type: 'enum', enum: [resolutions[0]], fixed: resolutions[0], default: resolutions[0] }
            : { name: 'resolution', type: 'enum', enum: resolutions },
          durationParam,
          { name: 'generate_audio', type: 'boolean', enum: [true, false], default: false },
        ],
        output: { type: 'video', formats: ['mp4'] },
      };
      const payload = {
        data: [{
          model_name: 'prop-synthetic-video',
          enable_groups: ['prop-group'],
          model_price: 0.2,
          billing_mode: 'per_second',
          contract: {
            model_id: 'prop-synthetic-video',
            schemaVersion: '2.0',
            contractVersion: 'prop-contract-v1',
            family: 'video',
            gateway_protocol: 'openai_video',
            operations: [variantOp],
          },
          effective_video: {
            version: 'prop-eff-v1',
            groups: {
              'prop-group': [variantOp],
            },
          },
        }],
        usable_group: { 'prop-group': 'Prop Group' },
        group_ratio: { 'prop-group': 1 },
      };
      const { snapshot } = normalizePricingPayload(payload);
      const catalog = buildModelCatalog({ snapshot, env: {} });
      const routing = { channelGroupId: 'prop-group', allowedGroups: ['prop-group'], sourceType: 'official' };
      const { html } = renderVideoPopover(catalog, 'prop-synthetic-video', routing, 'text_to_video');
      const dom = parseHtml(html);
      try {
        assert.ok(dom.radios.length > 0);
        for (const text of dom.radioTexts) {
          assert.ok(text.length > 0, `blank radio rendered for inputs: ${JSON.stringify({ aspects, resolutions, fixedRes })}`);
        }
      } finally {
        dom.cleanup();
      }
    }),
    { numRuns: 30, seed: 20261207 },
  );
});

test('sibling constraints and guards preserve fixed-range labels and localize missing required parameters', () => {
  const fixturePath = join(hubRoot, 'src/catalog/testdata/gateway-grouped-video/seedance-openai-catalog.json');
  const pricing = JSON.parse(readFileSync(fixturePath, 'utf8'))['/api/pricing'];
  const { snapshot } = normalizePricingPayload(pricing);
  const catalog = buildModelCatalog({ snapshot, env: {} });
  const seedance = catalog.video.find((m) => m.id === 'seedance-2-5');
  assert.ok(seedance);

  // 1. Narrowing a range-only parameter with `fixed` must still carry a non-empty option label.
  const narrowed = ui.narrowModelByLineConstraints(
    {
      id: 'range-model',
      parameters: {
        duration: { type: 'integer', range: { min: 4, max: 12, step: 1 } },
        aspectRatio: { type: 'string' },
      },
      operations: [{
        id: 'text_to_video',
        listed: true,
        output: { type: 'video' },
        inputs: [],
        parameters: { duration: { type: 'integer', range: { min: 4, max: 12, step: 1 } } },
      }],
    },
    'range-model',
    { parameters: { duration: { fixed: 5 }, aspectRatio: { fixed: 'adaptive' } } },
  );
  assert.deepEqual(narrowed.parameters.duration.options, [{ value: 5, label: '5s' }]);
  assert.deepEqual(narrowed.parameters.aspectRatio.options, [{ value: 'adaptive', label: '自适应' }]);
  assert.deepEqual(narrowed.operations[0].parameters.duration.options, [{ value: 5, label: '5s' }]);

  // 2. Both executionReadiness and seam submitGuard must emit localized parameter names.
  assert.equal(ui.formatRequiredParameterLabel('duration'), '时长');
  assert.equal(ui.formatRequiredParameterLabel('aspectRatio'), '比例');
  const routing = {
    channelGroupId: 'seedance-2-5-720p',
    allowedGroups: ['seedance-2-5-720p'],
    sourceType: 'official',
    effectiveVideoVersion: seedance.effectiveVideoVersion,
  };
  const defaultedDurationNode = {
    id: 'video-node-1',
    type: 'material',
    data: {
      materialType: 'video',
      selectedTool: 'video-generation',
      prompt: 'A quiet harbor at sunrise',
      params: {
        model: 'seedance-2-5',
        routing,
        operation: 'text_to_video',
        aspectRatio: '16:9',
        resolution: '720p',
      },
    },
  };
  assert.equal(
    ui.findExecutionReadinessFailure([defaultedDurationNode], catalog, { nodes: [defaultedDurationNode], edges: [] }),
    null,
    'omitted range duration defaults to minimum 5 and passes readiness',
  );
  const submittedWithMinDuration = ui.resolveCanvasSubmission(
    {
      model: 'seedance-2-5',
      capability: 'video',
      operation: 'text_to_video',
      routing,
      allowedGroups: ['seedance-2-5-720p'],
      aspectRatio: '16:9',
      resolution: '720p',
      prompt: 'A quiet harbor at sunrise',
    },
    catalog,
  );
  assert.equal(submittedWithMinDuration.duration, 5);

  const missingAspectRatioNode = {
    ...defaultedDurationNode,
    data: {
      ...defaultedDurationNode.data,
      params: {
        model: 'seedance-2-5',
        routing,
        operation: 'text_to_video',
        resolution: '720p',
      },
    },
  };
  const readinessFailure = ui.findExecutionReadinessFailure(
    [missingAspectRatioNode],
    catalog,
    { nodes: [missingAspectRatioNode], edges: [] },
  );
  assert.equal(readinessFailure?.reasonCode, 'parameter_required');
  assert.equal(readinessFailure?.message, '请设置参数「比例」');

  assert.throws(
    () => ui.resolveCanvasSubmission(
      {
        model: 'seedance-2-5',
        capability: 'video',
        operation: 'text_to_video',
        routing,
        allowedGroups: ['seedance-2-5-720p'],
        resolution: '720p',
        prompt: 'A quiet harbor at sunrise',
      },
      catalog,
    ),
    { code: 'parameter_required', message: /请设置参数「比例」/ },
  );
});

test('unset multi-mode group avoids fake mode summary/controls and preserves valid mode across model switch', () => {
  const fixturePath = join(hubRoot, 'src/catalog/testdata/gateway-grouped-video/seedance-openai-catalog.json');
  const pricing = JSON.parse(readFileSync(fixturePath, 'utf8'))['/api/pricing'];
  const { snapshot } = normalizePricingPayload(pricing);
  const catalog = buildModelCatalog({ snapshot, env: {} });
  const routing = { channelGroupId: 'seedance-2-5-720p', allowedGroups: ['seedance-2-5-720p'], sourceType: 'official' };

  const unset = renderVideoPopover(catalog, 'seedance-2-5', routing, '');
  assert.equal(unset.effective.operation, '');
  assert.equal(unset.effective.operationLabel, '');
  assert.equal(ui.formatVideoSummary(unset.effective, 'zh').modeText, '选择模式');
  assert.equal(ui.formatVideoSummary(unset.effective, 'en').modeText, 'Choose mode');

  const unsetDom = parseHtml(unset.html);
  try {
    assert.deepEqual([...unsetDom.radioTexts].sort(), ['文生视频', '首帧', '首尾帧', '全能参考'].sort(), 'unset mode must render only mode buttons');
    assert.equal(unsetDom.document.querySelector('[data-testid="wf-video-quality-section"]'), null);
    assert.equal(unsetDom.document.querySelector('[data-testid="wf-video-duration-section"]'), null);
  } finally {
    unsetDom.cleanup();
  }

  const seedanceGroup = ui.resolveEffectiveVideoGroup(catalog, 'seedance-2-5', routing);
  const previousFromMuse = {
    model: 'muse-video',
    operation: 'text_to_video',
    duration: 10,
    aspectRatio: '16:9',
    routing: { allowedGroups: ['pool'] },
  };
  const switched = ui.transitionEffectiveVideoParams(catalog, seedanceGroup, previousFromMuse, routing);
  assert.equal(switched.operation, 'text_to_video', 'valid operation must survive cross-model switch');
  assert.equal(switched.resolution, '720p');
  assert.equal(switched.duration, 5, 'cross-model switch resets old duration (10) and initializes target minimum (5)');
  assert.equal(switched.aspectRatio, undefined, 'unadvertised aspectRatio default must reset');
});

test('wan-3.0 document_to_video, webpage_to_video, generate_audio, minimax-h3 digital_human, inputGroups readiness, and flash fixed-auto render cleanly', () => {
  const wanOps = [
    {
      id: 'document_to_video',
      modeKind: 'document_to_video',
      gateway_protocol: 'video_generations',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'file', type: 'file', required: true }],
      parameters: [
        { name: 'duration', type: 'integer', minimum: 4, maximum: 30, step: 1 },
        { name: 'resolution', type: 'enum', enum: ['480P', '720P', '1080P'] },
        { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', 'adaptive'] },
        { name: 'generate_audio', type: 'boolean', default: false },
      ],
      output: { type: 'video', formats: ['mp4'] },
    },
    {
      id: 'webpage_to_video',
      modeKind: 'webpage_to_video',
      gateway_protocol: 'video_generations',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'url', type: 'url', required: true }],
      parameters: [
        { name: 'duration', type: 'integer', minimum: 4, maximum: 30, step: 1 },
        { name: 'resolution', type: 'enum', enum: ['480P', '720P', '1080P'] },
        { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', 'adaptive'] },
        { name: 'generate_audio', type: 'boolean', default: false },
      ],
      output: { type: 'video', formats: ['mp4'] },
    },
  ];
  const h3DhOp = {
    id: 'digital_human',
    modeKind: 'digital_human',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { slot: 'reference_image', type: 'image', min: 1, max: 1, required: true },
      { slot: 'reference_audio', type: 'audio', min: 1, max: 1, required: true },
    ],
    parameters: [
      { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
      { name: 'resolution', type: 'enum', enum: ['480p', '768p'], default: '768p' },
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16'], default: '9:16' },
    ],
    output: { type: 'video', formats: ['mp4'] },
  };
  const h3DramaSd = {
    id: 'video_multi_ref',
    modeKind: 'multimodal_reference',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { slot: 'prompt', type: 'text', required: true },
      { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 9, required: false },
      { slot: 'reference_audios', type: 'audio', role: 'reference', min: 0, max: 3, required: false },
    ],
    inputGroups: [{ slots: ['reference_images', 'reference_audios'], minTotal: 1 }],
    parameters: [
      { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
      { name: 'resolution', type: 'enum', enum: ['480p', '768p'], default: '768p' },
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', '1:1'] },
    ],
    output: { type: 'video', formats: ['mp4'] },
  };
  const h3DramaHd = {
    ...h3DramaSd,
    parameters: [
      { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
      { name: 'resolution', type: 'enum', enum: ['1088p', '1440p'], default: '768p' },
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16'], default: '9:16' },
    ],
  };
  const flashEditOp = {
    id: 'video_edit',
    modeKind: 'video_edit',
    gateway_protocol: 'video_generations',
    executable: true,
    inputs: [
      { slot: 'prompt', type: 'text', required: true },
      { slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1, required: true },
    ],
    parameters: [
      { name: 'duration', type: 'integer', fixed: -1 },
      { name: 'resolution', type: 'enum', enum: ['480p', '720p'] },
      { name: 'aspect_ratio', type: 'enum', enum: ['adaptive'], fixed: 'adaptive', default: 'adaptive' },
    ],
    output: { type: 'video', formats: ['mp4'] },
  };
  const payload = {
    data: [
      {
        model_name: 'wan-3.0',
        billing_mode: 'per_second',
        model_price: 0.1,
        enable_groups: ['wan-3.0-standard'],
        contract: {
          family: 'video',
          schemaVersion: '2.0',
          operations: wanOps,
        },
        effective_video: {
          version: 'e2e-wan-v1',
          groups: {
            'wan-3.0-standard': wanOps,
          },
        },
      },
      {
        model_name: 'minimax-h3-video',
        billing_mode: 'per_second',
        model_price: 0.05,
        enable_groups: ['minimax-h3-video-digital-human', 'minimax-h3-video-short-drama'],
        contract: { family: 'video', schemaVersion: '2.0', operations: [h3DhOp, h3DramaSd] },
        effective_video: {
          version: 'e2e-h3-v1',
          groups: {
            'minimax-h3-video-digital-human': [h3DhOp],
            'minimax-h3-video-short-drama': [h3DramaSd, h3DramaHd],
          },
        },
      },
      {
        model_name: 'seedance-2-5-flash',
        billing_mode: 'per_second',
        model_price: 0.04,
        enable_groups: ['default'],
        contract: { family: 'video', schemaVersion: '2.0', operations: [flashEditOp] },
        effective_video: {
          version: 'e2e-flash-v1',
          groups: {
            default: [flashEditOp],
          },
        },
      },
    ],
    usable_group: {
      'wan-3.0-standard': 'Wan 3.0 标准档',
      'minimax-h3-video-digital-human': 'H3 数字人口播',
      'minimax-h3-video-short-drama': 'H3 短剧分镜',
      default: '标准版',
    },
    group_ratio: {
      'wan-3.0-standard': 1,
      'minimax-h3-video-digital-human': 1,
      'minimax-h3-video-short-drama': 1,
      default: 1,
    },
  };
  const { snapshot } = normalizePricingPayload(payload);
  const catalog = buildModelCatalog({ snapshot, env: {} });

  // 1. Wan 3.0 document_to_video, webpage_to_video, generate_audio toggle
  const wanRouting = { channelGroupId: 'wan-3.0-standard', allowedGroups: ['wan-3.0-standard'], sourceType: 'official' };
  const wanDoc = renderVideoPopover(catalog, 'wan-3.0', wanRouting, 'document_to_video', { duration: 5, resolution: '720P', aspectRatio: '16:9' });
  const wanDocDom = parseHtml(wanDoc.html);
  try {
    assert.ok(wanDocDom.document.querySelector('[data-testid="wf-video-file-url-section"] input[type="url"]'));
    assert.ok(wanDocDom.document.querySelector('[aria-label="音效"]'));
  } finally {
    wanDocDom.cleanup();
  }
  const wanWeb = renderVideoPopover(catalog, 'wan-3.0', wanRouting, 'webpage_to_video', { duration: 5, resolution: '720P', aspectRatio: '16:9' });
  const wanWebDom = parseHtml(wanWeb.html);
  try {
    const headings = [...wanWebDom.document.querySelectorAll('h4')].map((el) => el.textContent?.trim());
    assert.ok(headings.includes('网页地址'));
  } finally {
    wanWebDom.cleanup();
  }

  // 2. MiniMax H3 digital_human + multi-variant switching + inputGroups readiness
  const dhRouting = { channelGroupId: 'minimax-h3-video-digital-human', allowedGroups: ['minimax-h3-video-digital-human'], sourceType: 'official' };
  const dhView = renderVideoPopover(catalog, 'minimax-h3-video', dhRouting, 'digital_human', { duration: 5, resolution: '768p', aspectRatio: '9:16' });
  assert.equal(dhView.effective.showModeUi, false);
  const dhDom = parseHtml(dhView.html);
  try {
    assert.deepEqual(dhDom.radioTexts, ['16:9', '9:16', '480p', '768p']);
  } finally {
    dhDom.cleanup();
  }

  const dramaRouting = {
    channelGroupId: 'minimax-h3-video-short-drama',
    allowedGroups: ['minimax-h3-video-short-drama'],
    sourceType: 'official',
    effectiveVideoVersion: 'e2e-h3-v1',
  };
  const dramaSel = ui.resolveEffectiveVideoGroup(catalog, 'minimax-h3-video', dramaRouting);
  const dramaStart = ui.transitionEffectiveVideoParams(catalog, dramaSel, { model: 'minimax-h3-video', routing: dramaRouting }, dramaRouting, { operationId: 'video_multi_ref' });
  const drama1088 = ui.transitionEffectiveVideoParams(catalog, dramaSel, dramaStart, dramaRouting, { parameter: { key: 'resolution', value: '1088p' } });
  assert.equal(drama1088.resolution, '1088p');
  assert.equal(drama1088.aspectRatio, '9:16');

  const noMediaNode = {
    id: 'h3-node-1',
    type: 'material',
    data: {
      materialType: 'video',
      selectedTool: 'video-generation',
      prompt: 'Animate with reference audio',
      params: drama1088,
    },
  };
  const zeroRefFailure = ui.findExecutionReadinessFailure([noMediaNode], catalog, { nodes: [noMediaNode], edges: [] });
  assert.equal(zeroRefFailure?.reasonCode, 'min_unsatisfied');

  const audioSource = {
    id: 'audio-in-1',
    type: 'material',
    data: { materialType: 'audio', nodeKind: 'import', selectedTool: 'import', mediaUrl: 'https://fixture.test/voice.mp3', mimeType: 'audio/mpeg' },
  };
  const withAudioReady = ui.findExecutionReadinessFailure(
    [noMediaNode],
    catalog,
    { nodes: [audioSource, noMediaNode], edges: [{ id: 'e-audio', source: 'audio-in-1', target: 'h3-node-1' }] },
  );
  assert.equal(withAudioReady, null, 'audio-only reference must satisfy inputGroups OR-minimum');

  // 3. Seedance 2.5 Flash video_edit fixed duration (-1) omits redundant [自定义 | 自动] toggle
  const flashRouting = { channelGroupId: 'default', allowedGroups: ['default'], sourceType: 'official' };
  const flashEdit = renderVideoPopover(catalog, 'seedance-2-5-flash', flashRouting, 'video_edit', { duration: -1, resolution: '720p', aspectRatio: 'adaptive' });
  assert.equal(ui.formatVideoSummary(flashEdit.effective).durationText, '自动');
  const flashDom = parseHtml(flashEdit.html);
  try {
    assert.equal(flashDom.document.querySelector('[aria-label="时长模式"]'), null);
    assert.ok(flashDom.radioTexts.includes('自动'));
  } finally {
    flashDom.cleanup();
  }
});

test('single-option resolution is read-only without disabled greying and seed never receives numeric min default', () => {
  const payload = {
    data: [
      {
        model_name: 'min-default-seed-check',
        billing_mode: 'per_second',
        model_price: 0.1,
        enable_groups: ['default'],
        contract: {
          family: 'video',
          schemaVersion: '2.0',
          operations: [{
            id: 'text_to_video',
            modeKind: 'text_to_video',
            gateway_protocol: 'openai_video',
            executable: true,
            inputs: [{ slot: 'prompt', type: 'text', required: true }],
            parameters: [
              { name: 'duration', type: 'integer', required: true, minimum: 4, maximum: 20, step: 1 },
              { name: 'resolution', type: 'enum', enum: ['720p'], fixed: '720p' },
              { name: 'seed', type: 'integer', minimum: 0, maximum: 2147483647, step: 1 },
            ],
            output: { type: 'video', formats: ['mp4'] },
          }],
        },
        effective_video: {
          version: 'v1',
          groups: {
            default: [{
              id: 'text_to_video',
              modeKind: 'text_to_video',
              gateway_protocol: 'openai_video',
              executable: true,
              inputs: [{ slot: 'prompt', type: 'text', required: true }],
              parameters: [
                { name: 'duration', type: 'integer', required: true, minimum: 4, maximum: 20, step: 1 },
                { name: 'resolution', type: 'enum', enum: ['720p'], fixed: '720p' },
                { name: 'seed', type: 'integer', minimum: 0, maximum: 2147483647, step: 1 },
              ],
              output: { type: 'video', formats: ['mp4'] },
            }],
          },
        },
      },
    ],
    usable_group: { default: '标准档' },
    group_ratio: { default: 1 },
  };
  const { snapshot } = normalizePricingPayload(payload);
  const catalog = buildModelCatalog({ snapshot, env: {} });
  const routing = { channelGroupId: 'default', allowedGroups: ['default'], sourceType: 'official' };
  const rendered = renderVideoPopover(catalog, 'min-default-seed-check', routing, 'text_to_video');
  assert.equal(rendered.effective.duration, 4);
  assert.equal(rendered.effective.seed, undefined);
  assert.equal(ui.formatVideoSummary(rendered.effective).durationText, '4s');
  const dom = parseHtml(rendered.html);
  try {
    const resBtn = [...dom.document.querySelectorAll('button[role="radio"]')].find((btn) => btn.textContent?.trim() === '720p');
    assert.ok(resBtn, '720p radio must render');
    assert.equal(resBtn.hasAttribute('disabled'), false, 'single-option resolution must not use disabled grey state');
    assert.equal(resBtn.getAttribute('aria-readonly'), 'true');
    assert.ok(resBtn.classList.contains('wf-cfg-seg__item--readonly'));
    const slider = dom.document.querySelector('input[type="range"][min="4"][max="20"]');
    assert.ok(slider && slider.getAttribute('value') === '4');
    assert.equal([...dom.document.querySelectorAll('button')].some((b) => b.textContent?.includes('设为')), false);
  } finally {
    dom.cleanup();
  }
});

test('minimax-h3-video default video_multi_ref merges 1-12s and 1-15s variants into slider and transitions smoothly across 12s boundary', () => {
  const payload = {
    data: [
      {
        model_name: 'minimax-h3-video',
        billing_mode: 'per_second',
        model_price: 0.025,
        enable_groups: ['default'],
        contract: {
          family: 'video',
          schemaVersion: '2.0',
          operations: [{
            id: 'video_multi_ref',
            modeKind: 'multimodal_reference',
            gateway_protocol: 'openai_video',
            executable: true,
            inputs: [
              { slot: 'prompt', type: 'text', required: true },
              { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 9 },
              { slot: 'reference_audios', type: 'audio', role: 'reference', min: 0, max: 3 },
            ],
            parameters: [
              { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
              { name: 'resolution', type: 'enum', enum: ['480p', '736p', '768p', '1088p', '1440p'] },
              { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', '1:1'] },
            ],
            output: { type: 'video', formats: ['mp4'] },
          }],
        },
        effective_video: {
          version: 'e2e-h3-merge-v1',
          groups: {
            default: [
              {
                id: 'video_multi_ref',
                modeKind: 'image_reference',
                gateway_protocol: 'openai_video',
                executable: true,
                inputs: [
                  { slot: 'prompt', type: 'text', required: true },
                  { slot: 'reference_images', type: 'image', role: 'reference', required: true, min: 1, max: 9 },
                ],
                parameters: [
                  { name: 'duration', type: 'integer', required: true, minimum: 1, maximum: 12, step: 1 },
                  { name: 'resolution', type: 'enum', enum: ['736p'], default: '736p' },
                  { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', '1:1'] },
                ],
                output: { type: 'video' },
              },
              {
                id: 'video_multi_ref',
                modeKind: 'multimodal_reference',
                gateway_protocol: 'openai_video',
                executable: true,
                inputs: [
                  { slot: 'prompt', type: 'text', required: true },
                  { slot: 'reference_images', type: 'image', role: 'reference', required: false, min: 0, max: 9 },
                  { slot: 'reference_audios', type: 'audio', role: 'reference', required: false, min: 0, max: 3 },
                ],
                inputGroups: [{ slots: ['reference_images', 'reference_audios'], minTotal: 1 }],
                parameters: [
                  { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
                  { name: 'resolution', type: 'enum', enum: ['480p', '768p', '1088p', '1440p'], default: '768p' },
                  { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', '1:1'] },
                ],
                output: { type: 'video' },
              },
            ],
          },
        },
      },
    ],
    usable_group: { default: '标准版' },
    group_ratio: { default: 1 },
  };
  const { snapshot } = normalizePricingPayload(payload);
  const catalog = buildModelCatalog({ snapshot, env: {} });
  const routing = { channelGroupId: 'default', allowedGroups: ['default'], sourceType: 'official', effectiveVideoVersion: 'e2e-h3-merge-v1' };

  const initial = renderVideoPopover(catalog, 'minimax-h3-video', routing, 'video_multi_ref', { resolution: '736p', duration: 1 });
  assert.deepEqual(initial.schema.duration?.range, { min: 1, max: 15, step: 1 });
  assert.equal(initial.schema.duration?.options, undefined);
  const initialDom = parseHtml(initial.html);
  try {
    const durationSection = initialDom.document.querySelector('[data-testid="wf-video-duration-section"]');
    assert.ok(durationSection, 'duration section must render');
    const slider = durationSection.querySelector('input[type="range"][min="1"][max="15"][step="1"]');
    assert.ok(slider, 'merged contiguous 1-12s + 1-15s variants must render a 1..15 slider');
    assert.equal(slider.getAttribute('value'), '1');
    assert.equal(durationSection.querySelectorAll('.wf-cfg-duration-pill').length, 0, 'must not flatten contiguous ranges into pill buttons');
  } finally {
    initialDom.cleanup();
  }

  const selection = ui.resolveEffectiveVideoGroup(catalog, 'minimax-h3-video', routing);
  const movedAcrossVariant = ui.transitionEffectiveVideoParams(
    catalog,
    selection,
    { model: 'minimax-h3-video', routing, operation: 'video_multi_ref', resolution: '736p', duration: 1 },
    routing,
    { parameter: { key: 'duration', value: 13 } },
  );
  assert.equal(movedAcrossVariant.duration, 13);
  assert.equal(movedAcrossVariant.resolution, '768p');

  const movedRender = renderVideoPopover(catalog, 'minimax-h3-video', routing, 'video_multi_ref', movedAcrossVariant);
  const movedDom = parseHtml(movedRender.html);
  try {
    const durationSection = movedDom.document.querySelector('[data-testid="wf-video-duration-section"]');
    const slider = durationSection?.querySelector('input[type="range"][min="1"][max="15"][step="1"]');
    assert.ok(slider && slider.getAttribute('value') === '13', 'slider value 13s must remain active after crossing 12s variant boundary');
    assert.equal(durationSection.querySelectorAll('.wf-cfg-duration-pill').length, 0);
  } finally {
    movedDom.cleanup();
  }
});

test('property: multi-variant duration pairs render slider iff exact value union is a uniform progression without step coarsening', () => {
  const buildTwoVariantCatalog = (r1, r2) => {
    const makeVariant = (range, res) => ({
      id: 'video_multi_ref',
      modeKind: 'image_reference',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }],
      parameters: [
        { name: 'duration', type: 'integer', minimum: range.min, maximum: range.max, step: range.step },
        { name: 'resolution', type: 'enum', enum: [res], default: res },
        { name: 'aspect_ratio', type: 'enum', enum: ['16:9'], default: '16:9' },
      ],
      output: { type: 'video' },
    });
    const payload = {
      data: [{
        model_name: 'prop-duration-merge',
        billing_mode: 'per_second',
        model_price: 0.05,
        enable_groups: ['default'],
        contract: {
          family: 'video',
          schemaVersion: '2.0',
          operations: [makeVariant(r1, '480p')],
        },
        effective_video: {
          version: 'prop-v1',
          groups: {
            default: [makeVariant(r1, '480p'), makeVariant(r2, '768p')],
          },
        },
      }],
      usable_group: { default: '标准版' },
      group_ratio: { default: 1 },
    };
    const { snapshot } = normalizePricingPayload(payload);
    return buildModelCatalog({ snapshot, env: {} });
  };

  const rangeArb = fc.record({
    min: fc.integer({ min: 1, max: 12 }),
    steps: fc.integer({ min: 0, max: 15 }),
    step: fc.constantFrom(1, 2, 3),
  }).map(({ min, steps, step }) => ({
    min,
    max: min + steps * step,
    step,
  }));

  fc.assert(
    fc.property(rangeArb, rangeArb, (r1, r2) => {
      const valueSet = new Set();
      for (let v = r1.min; v <= r1.max; v += r1.step) valueSet.add(v);
      for (let v = r2.min; v <= r2.max; v += r2.step) valueSet.add(v);
      const union = [...valueSet].sort((a, b) => a - b);
      const minDeclaredStep = Math.min(r1.step, r2.step);
      let expectedRange = null;
      if (union.length >= 2) {
        const diff = union[1] - union[0];
        let uniform = diff > 0 && diff <= minDeclaredStep;
        let prev = union[0];
        for (const val of union.slice(1)) {
          if ((val - prev) !== diff) {
            uniform = false;
            break;
          }
          prev = val;
        }
        const maxVal = union.at(-1);
        if (uniform && maxVal !== undefined) expectedRange = { min: union[0], max: maxVal, step: diff };
      }

      const catalog = buildTwoVariantCatalog(r1, r2);
      const routing = { channelGroupId: 'default', allowedGroups: ['default'], sourceType: 'official', effectiveVideoVersion: 'prop-v1' };
      const rendered = renderVideoPopover(catalog, 'prop-duration-merge', routing, 'video_multi_ref');
      const dom = parseHtml(rendered.html);
      try {
        const section = dom.document.querySelector('[data-testid="wf-video-duration-section"]');
        assert.ok(section, 'duration section must render');
        const slider = section.querySelector('input[type="range"]');
        const pills = [...section.querySelectorAll('.wf-cfg-duration-pill')];
        if (expectedRange) {
          assert.ok(slider, `expected slider for (${JSON.stringify(r1)}, ${JSON.stringify(r2)})`);
          assert.equal(Number(slider.getAttribute('min')), expectedRange.min);
          assert.equal(Number(slider.getAttribute('max')), expectedRange.max);
          assert.equal(Number(slider.getAttribute('step')), expectedRange.step);
          assert.equal(pills.length, 0);
        } else {
          assert.equal(slider, null, `expected discrete grid for (${JSON.stringify(r1)}, ${JSON.stringify(r2)})`);
          assert.deepEqual(pills.map(el => el.textContent?.trim()), union.map(v => `${v}s`));
        }
      } finally {
        dom.cleanup();
      }
    }),
    { seed: 20261213, numRuns: 60 },
  );
});
