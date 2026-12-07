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
    assert.equal(t2v.effective.blocked?.[0]?.field, 'duration');
    assert.equal(t2v.effective.blocked?.[0]?.message, '请设置参数「时长」');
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
  const routing = {
    channelGroupId: 'seedance-2-5-720p',
    allowedGroups: ['seedance-2-5-720p'],
    sourceType: 'official',
    effectiveVideoVersion: seedance.effectiveVideoVersion,
  };
  const missingDurationNode = {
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
  const readinessFailure = ui.findExecutionReadinessFailure(
    [missingDurationNode],
    catalog,
    { nodes: [missingDurationNode], edges: [] },
  );
  assert.equal(readinessFailure?.reasonCode, 'parameter_required');
  assert.equal(readinessFailure?.message, '请设置参数「时长」');

  assert.throws(
    () => ui.resolveCanvasSubmission(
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
    ),
    { code: 'parameter_required', message: /请设置参数「时长」/ },
  );
});
