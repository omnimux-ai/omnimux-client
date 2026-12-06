import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  pretendToBeVisual: true,
});
for (const key of [
  'window', 'document', 'HTMLElement', 'SVGElement', 'Element', 'Node',
  'HTMLButtonElement', 'MouseEvent', 'Event', 'CustomEvent',
]) {
  if (!(key in globalThis) && dom.window[key]) {
    Object.defineProperty(globalThis, key, {
      value: dom.window[key],
      configurable: true,
      writable: true,
    });
  }
}

// React 19 Scheduler opens a MessageChannel in browser builds; replace it with
// setImmediate dispatch so libuv MessagePort handles do not pin test exit.
Object.defineProperty(globalThis, 'MessageChannel', {
  value: class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = {
        postMessage: () => {
          setImmediate(() => { this.port1.onmessage?.(); });
        },
      };
    }
  },
  configurable: true,
  writable: true,
});

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../..');
const bundleDir = mkdtempSync(join(tmpdir(), 'wf-structured-err-dom-'));
after(() => {
  dom.window.close();
  rmSync(bundleDir, { recursive: true, force: true });
});

const bundlePath = join(bundleDir, 'dom-bundle.mjs');
buildSync({
  stdin: {
    contents: [
      `export { default as React } from 'react';`,
      `export { act } from 'react';`,
      `export { createRoot } from 'react-dom/client';`,
      `export { default as GenerationStateContainer } from ${JSON.stringify(resolve(here, 'GenerationStateContainer.tsx'))};`,
      `export { buildCanvasErrorLineSwitchPatch } from ${JSON.stringify(resolve(here, 'MaterialNode/switchLinePlan.ts'))};`,
      `export { useCanvasStore } from ${JSON.stringify(resolve(pkgRoot, 'src/canvas/store/canvasStore.ts'))};`,
      `export { useExecutionStore } from ${JSON.stringify(resolve(pkgRoot, 'src/canvas/store/executionStore.ts'))};`,
      `export { dispatchExecutionEvent, settleInFlightNodes } from ${JSON.stringify(resolve(pkgRoot, 'src/canvas/hooks/useExecutionController.ts'))};`,
      `export { setLocale, t } from ${JSON.stringify(resolve(pkgRoot, 'src/canvas/i18n/index.ts'))};`,
      `export { managedVideoLinePricingFingerprint } from ${JSON.stringify(resolve(pkgRoot, 'src/shared/validation/managedVideoExecution.ts'))};`,
    ].join('\n'),
    resolveDir: pkgRoot,
    sourcefile: 'dom-entry.ts',
  },
  bundle: true,
  jsx: 'automatic',
  format: 'esm',
  platform: 'browser',
  define: {
    'process.env.NODE_ENV': '"test"',
  },
  outfile: bundlePath,
});

const mod = await import(pathToFileURL(bundlePath).href);
const {
  React,
  act,
  createRoot,
  GenerationStateContainer,
  buildCanvasErrorLineSwitchPatch,
  useCanvasStore,
  useExecutionStore,
  dispatchExecutionEvent,
  settleInFlightNodes,
  setLocale,
  managedVideoLinePricingFingerprint,
} = mod;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeManagedCatalog() {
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

  return {
    group480,
    group720,
    catalog: {
      source: 'omnimux',
      defaults: { video: 'seedance-2-5' },
      text: [],
      image: [{
        id: 'gpt-image-2.5',
        label: 'GPT Image 2.5',
        channelGroups: [
          {
            id: 'standard',
            label: '标准版',
            wireGroup: 'default',
            enabled: true,
            default: true,
            constraints: { parameters: { resolution: { fixed: '1K' }, n: { fixed: 1 } } },
          },
          {
            id: 'economy',
            label: '经济版',
            wireGroup: 'gpt-image-2.5-economy',
            enabled: true,
          },
        ],
      }],
      video: [{
        id: 'seedance-2-5',
        label: 'Seedance 2.5',
        effectiveVideoVersion: 'v2',
        channelGroups: [group480, group720],
      }],
      audio: [],
      models: [
        {
          id: 'seedance-2-5',
          effectiveVideoVersion: 'v2',
          label: 'Seedance 2.5',
          listed: true,
          executable: true,
          selectable: true,
          operations: [t2vOp, i2vOp],
          channelGroups: [group480, group720],
        },
        {
          id: 'gpt-image-2.5',
          label: 'GPT Image 2.5',
          listed: true,
          executable: true,
          selectable: true,
          operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' }, inputs: [promptInput] }],
          channelGroups: [
            {
              id: 'standard',
              label: '标准版',
              wireGroup: 'default',
              enabled: true,
              default: true,
              constraints: { parameters: { resolution: { fixed: '1K' }, n: { fixed: 1 } } },
            },
            {
              id: 'economy',
              label: '经济版',
              wireGroup: 'gpt-image-2.5-economy',
              enabled: true,
            },
          ],
        },
      ],
    },
  };
}

test('GenerationStateContainer renders structured error metadata in zh/en and stops click propagation on switch', async () => {
  const host = dom.window.document.createElement('div');
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);

  let parentClicks = 0;
  const switched = [];

  const detail = {
    model: 'seedance-2-5',
    group: 'seedance-2-5-480p',
    groupLabel: '经济版 480p',
    operation: 'first_frame',
    operationLabel: '首帧',
    pricing: { billingMode: 'per_second', pointsEstimate: 2.4, groupRatio: 0.5 },
    supportedOperations: [{ id: 'text_to_video', label: '文生视频', labelEn: 'Text to video' }],
    suggestedGroups: [
      { id: 'seedance-2-5-720p', label: '标准版 720p', pricing: { pointsEstimate: 4.9 } },
    ],
  };

  setLocale('zh');
  await act(async () => {
    root.render(
      React.createElement(
        'div',
        { onClick: () => { parentClicks += 1; } },
        React.createElement(GenerationStateContainer, {
          status: 'failed',
          errorMessage: '当前线路不支持',
          errorDetail: detail,
          onSwitchGroup: (groupId) => switched.push(groupId),
          onRetry: () => {},
          children: React.createElement('span', null, 'child'),
        }),
      ),
    );
  });

  const meta = host.querySelector('[data-testid="wf-error-meta"]');
  const ops = host.querySelector('[data-testid="wf-error-supported-ops"]');
  const suggestions = host.querySelector('[data-testid="wf-error-suggested-groups"]');
  const btn = host.querySelector('[data-testid="wf-error-switch-group"]');
  assert.ok(meta && meta.textContent.includes('seedance-2-5'));
  assert.ok(meta.textContent.includes('经济版 480p (≈2.4 积分)'));
  assert.ok(ops && ops.textContent.includes('当前线路支持') && ops.textContent.includes('文生视频'));
  assert.ok(suggestions && btn);
  assert.equal(btn.getAttribute('data-group-id'), 'seedance-2-5-720p');
  assert.ok(btn.textContent.includes('标准版 720p') && btn.textContent.includes('≈4.9 积分') && btn.textContent.includes('切换'));
  assert.equal(host.textContent.includes('·'), false, 'must not contain middle dots');

  await act(async () => {
    btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  });
  assert.deepEqual(switched, ['seedance-2-5-720p']);
  assert.equal(parentClicks, 0, 'switch button must stop propagation');

  // English locale + empty suggestedGroups omitted
  setLocale('en');
  await act(async () => {
    root.render(
      React.createElement(GenerationStateContainer, {
        status: 'failed',
        errorMessage: 'failed',
        errorDetail: { ...detail, suggestedGroups: [] },
        onSwitchGroup: () => {},
        onRetry: () => {},
        children: React.createElement('span', null, 'child'),
      }),
    );
  });
  assert.ok(host.textContent.includes('Supported on this line'));
  assert.ok(host.textContent.includes('Text to video'));
  assert.equal(host.querySelector('[data-testid="wf-error-suggested-groups"]'), null);

  // Tiered pointsRange renders cleanly in both en and zh
  await act(async () => {
    root.render(
      React.createElement(GenerationStateContainer, {
        status: 'failed',
        errorMessage: 'failed',
        errorDetail: {
          ...detail,
          pricing: undefined,
          suggestedGroups: [{
            id: 'seedance-2-0-tiered',
            label: 'Tiered Line',
            pricing: { quoteKind: 'tiered', pointsEstimate: null, pointsRange: { min: 2.4, max: 4.9 } },
          }],
        },
        onSwitchGroup: () => {},
        onRetry: () => {},
        children: React.createElement('span', null, 'child'),
      }),
    );
  });
  assert.ok(host.textContent.includes('~2.4–4.9 pts'));

  setLocale('zh');
  await act(async () => {
    root.render(
      React.createElement(GenerationStateContainer, {
        status: 'failed',
        errorMessage: 'failed',
        errorDetail: {
          ...detail,
          pricing: undefined,
          suggestedGroups: [{
            id: 'seedance-2-0-tiered',
            label: '阶梯线路',
            pricing: { quoteKind: 'tiered', pointsEstimate: null, pointsRange: { min: 2.4, max: 4.9 } },
          }],
        },
        onSwitchGroup: () => {},
        onRetry: () => {},
        children: React.createElement('span', null, 'child'),
      }),
    );
  });
  assert.ok(host.textContent.includes('≈2.4–4.9 积分'));

  await act(async () => { root.unmount(); });
  host.remove();
});

test('one-click line switch updates managed video routing, videoLineQuote, variant params, and rolls back in 1 atomic undo step', () => {
  const { catalog, group480, group720 } = makeManagedCatalog();
  useCanvasStore.setState({
    nodes: [
      {
        id: 'img1',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          label: '参考图',
          materialType: 'image',
          nodeKind: 'import',
          status: 'completed',
          mediaUrl: '/omnimux-workflow/media/ref.png',
          mediaAssets: [{ type: 'image', url: '/omnimux-workflow/media/ref.png', mimeType: 'image/png', sizeBytes: 1200 }],
          mimeType: 'image/png',
          sizeBytes: 1200,
        },
      },
      {
        id: 'vid1',
        type: 'material',
        position: { x: 300, y: 0 },
        data: {
          label: '视频节点',
          materialType: 'video',
          nodeKind: 'generate',
          selectedTool: 'text-to-video',
          status: 'failed',
          executionStatus: 'error',
          executionError: '当前线路不支持首帧',
          executionErrorDetail: {
            model: 'seedance-2-5',
            group: 'seedance-2-5-480p',
            operation: 'first_frame',
            suggestedGroups: [{ id: 'seedance-2-5-720p', label: '标准版 720p' }],
          },
          prompt: 'camera push',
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
          inputBindingVersion: 1,
        },
      },
    ],
    edges: [{ id: 'e1', source: 'img1', target: 'vid1', targetHandle: 'in' }],
    catalogRuntime: catalog,
    past: [],
    future: [],
  });

  const beforeNode = useCanvasStore.getState().nodes.find((n) => n.id === 'vid1');
  const patch = buildCanvasErrorLineSwitchPatch({
    nodeData: beforeNode.data,
    catalog,
    targetGroupId: 'seedance-2-5-720p',
    targetModelId: 'seedance-2-5',
  });
  assert.ok(patch);

  useCanvasStore.getState().applyCanvasInputMutation(
    { nodePatches: [{ nodeId: 'vid1', data: patch }] },
    { undoStep: true },
  );

  const afterNode = useCanvasStore.getState().nodes.find((n) => n.id === 'vid1');
  assert.deepEqual(afterNode.data.params.routing.allowedGroups, ['seedance-2-5-720p']);
  assert.equal(afterNode.data.params.routing.channelGroupId, 'seedance-2-5-720p');
  assert.equal(
    afterNode.data.params.routing.videoLineQuote,
    managedVideoLinePricingFingerprint(group720),
    'videoLineQuote must refresh for switched line',
  );
  assert.equal(afterNode.data.params.resolution, '720p', 'variant parameter resolution must update');
  assert.equal(afterNode.data.executionStatus, undefined);
  assert.equal(afterNode.data.executionError, undefined);
  assert.equal(afterNode.data.executionErrorDetail, undefined);
  assert.equal(afterNode.data.compat?.readyToSubmit, true);

  // Single atomic undo rolls everything back cleanly
  useCanvasStore.getState().undo();
  const undone = useCanvasStore.getState().nodes.find((n) => n.id === 'vid1');
  assert.deepEqual(undone.data.params.routing.allowedGroups, ['seedance-2-5-480p']);
  assert.equal(undone.data.params.resolution, '480p');
  assert.equal(undone.data.executionStatus, 'error');
  assert.equal(undone.data.executionErrorDetail?.group, 'seedance-2-5-480p');
  assert.equal(
    undone.data.params.routing.videoLineQuote,
    managedVideoLinePricingFingerprint(group480),
  );
});

test('non-managed image line switch reconciles contract params and SSE controller writes/clears executionErrorDetail', () => {
  const { catalog } = makeManagedCatalog();
  useExecutionStore.getState().resetExecution();
  useCanvasStore.setState({
    nodes: [{
      id: 'imgGen',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        label: '生图',
        materialType: 'image',
        nodeKind: 'generate',
        selectedTool: 'text-to-image',
        status: 'empty',
        prompt: 'sunset',
        params: {
          model: 'gpt-image-2.5',
          operation: 'text_to_image',
          resolution: '2K',
          n: 2,
          routing: { strategy: 'auto', allowedGroups: ['economy'], channelGroupId: 'economy', sourceType: 'official' },
        },
      },
    }],
    edges: [],
    catalogRuntime: catalog,
    past: [],
    future: [],
  });
  useExecutionStore.getState().ensureRun('exec_err_1');
  useExecutionStore.getState().setRunNodeStatus('exec_err_1', 'imgGen', 'running');

  dispatchExecutionEvent(
    'node_error',
    JSON.stringify({
      executionId: 'exec_err_1',
      nodeId: 'imgGen',
      error: 'CHANNEL_UNAVAILABLE',
      errorDetail: {
        model: 'gpt-image-2.5',
        group: 'economy',
        suggestedGroups: [{ id: 'standard', label: '标准版' }],
      },
      duration: 120,
    }),
    () => {},
  );

  let node = useCanvasStore.getState().nodes.find((n) => n.id === 'imgGen');
  assert.equal(node.data.executionStatus, 'error');
  assert.equal(node.data.executionErrorDetail?.suggestedGroups?.[0]?.id, 'standard');

  const patch = buildCanvasErrorLineSwitchPatch({
    nodeData: node.data,
    catalog,
    targetGroupId: 'standard',
  });
  assert.ok(patch);
  assert.equal(patch.params.resolution, '1K', 'non-managed fixed resolution reconciled on line switch');
  assert.equal(patch.params.n, 1);

  // Subsequent node_start / settleInFlightNodes clears executionErrorDetail
  dispatchExecutionEvent(
    'node_start',
    JSON.stringify({ executionId: 'exec_err_1', nodeId: 'imgGen', startedAt: Date.now() }),
    () => {},
  );
  node = useCanvasStore.getState().nodes.find((n) => n.id === 'imgGen');
  assert.equal(node.data.executionErrorDetail, undefined);

  useExecutionStore.getState().setRunNodeStatus('exec_err_1', 'imgGen', 'running');
  settleInFlightNodes('skipped', undefined, 'exec_err_1');
  node = useCanvasStore.getState().nodes.find((n) => n.id === 'imgGen');
  assert.equal(node.data.executionErrorDetail, undefined);
});
