import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { submitDirectMediaGeneration } from './direct-submit.js';
import { indexSessionEventEntries, resolveMediaLineage } from './session-lineage.js';
import { estimateMediaPoints } from './media-cost.js';
import { operationsOf } from './media-slot.js';
import { parseCatalogToCascade, videoParameterOptions } from './MediaViewerComposerData.js';

const HERE = dirname(fileURLToPath(import.meta.url));

const SYNTHETIC_CATALOG = {
  defaults: { image: 'studio-img', video: 'muse-vid-2' },
  image: [
    {
      id: 'studio-img',
      label: 'Studio Image',
      family: 'openai',
      familyLabel: 'OpenAI',
      parameters: {
        aspectRatio: { options: [{ value: '2:3', label: '2:3' }, { value: '3:2', label: '3:2' }, { value: 'adaptive', label: '自适应' }], defaultValue: 'adaptive' },
        resolution: { options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }], defaultValue: '1K', caseInsensitive: true },
        quality: { options: [{ value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }, { value: 'high', label: 'high' }], defaultValue: 'medium' },
        background: { options: [{ value: 'opaque', label: 'opaque' }, { value: 'transparent', label: 'transparent' }], defaultValue: 'opaque' },
        outputFormat: { options: [{ value: 'png', label: 'png' }, { value: 'webp', label: 'webp' }], defaultValue: 'png' },
      },
      operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' }, inputs: [] }],
      channelGroups: [
        {
          id: 'default',
          label: '标准版',
          default: true,
          enabled: true,
          pricing: {
            quoteKind: 'tiered',
            billingMode: 'per_task',
            tiers: [
              { when: { resolution: '1K', quality: 'medium' }, unitUsd: 0.02, points: 0.2 },
              { when: { resolution: '4K', quality: 'high' }, unitUsd: 0.16, points: 1.6 },
            ],
          },
        },
      ],
    },
  ],
  video: [
    {
      id: 'muse-vid-2',
      label: 'Muse Video 2.0',
      family: 'muse',
      familyLabel: 'Muse',
      effectiveVideoVersion: '2026-12',
      parameters: {},
      operations: [],
      channelGroups: [
        {
          id: 'pool-silent',
          label: '无声线路',
          default: true,
          enabled: true,
          effectiveVersion: '2026-12',
          effectiveOperations: [
            {
              id: 'video_multi_ref',
              label: '全能参考',
              listed: true,
              output: { type: 'video' },
              inputs: [],
              parameters: {
                aspectRatio: { options: [{ value: '1:1', label: '1:1' }, { value: '2:3', label: '2:3' }, { value: '3:2', label: '3:2' }, { value: 'adaptive', label: '自适应' }], defaultValue: 'adaptive' },
                resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p' },
                duration: { range: { min: 4, max: 30, step: 1 }, defaultValue: 4 },
              },
            },
          ],
          pricing: { quoteKind: 'linear', quoteUnit: 'second', billingMode: 'per_second', effectiveUnitPriceUsd: 0.08, pointsEstimate: 4 },
        },
      ],
    },
  ],
};

test('viewer renders image quality/background/outputFormat, readonly 720p grouped video, zero fake sound, and crisp ratio boxes', async () => {
  const require = createRequire(import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), 'media-params-convergence-'));
  const output = join(dir, 'entry.mjs');
  await build({
    stdin: {
      contents: `export { useMediaGenerationConfig, MediaConfigControls } from './MediaConfigControls.jsx';`,
      resolveDir: HERE,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: output,
    plugins: [
      {
        name: 'shared-react',
        setup(b) {
          b.onResolve({ filter: /^react$/ }, () => ({ path: require.resolve('react'), external: true }));
        },
      },
    ],
  });

  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const prior = new Map();
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(SYNTHETIC_CATALOG), { status: 200, headers: { 'Content-Type': 'application/json' } });

  let root;
  try {
    const React = require('react');
    const { act } = require('react-dom/test-utils');
    const { createRoot } = require('react-dom/client');
    const { useMediaGenerationConfig, MediaConfigControls } = await import(pathToFileURL(output).href);
    function Probe({ initialMode }) {
      const config = useMediaGenerationConfig({ initialMode });
      const cost = estimateMediaPoints({
        pricing: config.channel?.pricing,
        kind: config.mode,
        count: config.mode === 'image' ? config.params?.batch : 1,
        duration: config.mode === 'video' ? config.params?.duration : undefined,
        dimensions: {
          ...(config.params?.resolution ? { resolution: config.params.resolution } : {}),
          ...(config.params?.quality ? { quality: config.params.quality } : {}),
        },
      });
      return React.createElement(
        React.Fragment,
        null,
        React.createElement(MediaConfigControls, { config, showModeSwitch: true, showOpMode: false }),
        React.createElement('output', { id: 'state' }, JSON.stringify({ mode: config.mode, params: config.params, cost })),
      );
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { initialMode: 'image' })));
    const click = async (selector) => {
      const el = document.querySelector(selector);
      assert.ok(el, selector);
      await act(async () => el.click());
    };
    const clickText = async (scope, label) => {
      const btn = [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent.trim() === label);
      assert.ok(btn, `${scope}:${label}`);
      await act(async () => btn.click());
    };
    const state = () => JSON.parse(document.getElementById('state').textContent);

    await click('#paramSummaryTriggerBtn');
    assert.ok(document.querySelector('.omx-subcol-quality'), '图像质量区块必须渲染');
    assert.ok(document.querySelector('.omx-subcol-background'), '图像背景区块必须渲染');
    assert.ok(document.querySelector('.omx-subcol-format'), '图像输出格式区块必须渲染');
    assert.equal(state().cost.points, 0.2);

    await clickText('.omx-subcol-clarity', '4K');
    await clickText('.omx-subcol-quality', '高');
    await clickText('.omx-subcol-background', '透明');
    await clickText('.omx-subcol-format', 'WEBP');
    await clickText('.omx-subcol-sound', '2');
    assert.deepEqual(state().params, {
      aspectRatio: 'adaptive',
      resolution: '4K',
      quality: 'high',
      background: 'transparent',
      outputFormat: 'webp',
      batch: '2',
      operation: '文生图',
    });
    assert.equal(state().cost.points, 3.2, '切换 4K/高/2张后积分必须实时联动');

    // Switch to video mode -> grouped Muse Video 2.0 with fixed 720p readonly & no sound switch
    await click('#paramSummaryTriggerBtn');
    await click('#opModeTriggerBtn');
    await clickText('.omx-op-mode-popover', '视频生成');
    await click('#paramSummaryTriggerBtn');

    const resBtn = document.querySelector('.omx-subcol-clarity button');
    assert.ok(resBtn, '分组视频单档 720p 必须只读可见');
    assert.equal(resBtn.textContent.trim(), '720p');
    assert.equal(resBtn.disabled, true);
    assert.equal(resBtn.classList.contains('is-readonly'), true);
    assert.equal(document.querySelector('.omx-subcol-sound'), null, '无声模型不得渲染声音开关');
    assert.equal('hasSound' in state().params, false, '无声模型不得携带 hasSound 参数');
    assert.equal(state().cost.points, 3.2, '4s * $0.08 * 10 = 3.2 积分');

    // Verify dynamic ratio wireframes never collapse (2:3, 3:2, adaptive)
    const wires = [...document.querySelectorAll('.omx-ratio-card')].map((card) => {
      const wire = card.querySelector('.omx-ratio-wire');
      return { label: card.querySelector('.omx-ratio-label').textContent.trim(), width: wire.style.width, height: wire.style.height, borderStyle: wire.style.borderStyle };
    });
    const r23 = wires.find((w) => w.label === '2:3');
    const r32 = wires.find((w) => w.label === '3:2');
    const rAuto = wires.find((w) => w.label === '自适应');
    assert.ok(r23 && parseInt(r23.height, 10) > parseInt(r23.width, 10), JSON.stringify(r23));
    assert.ok(r32 && parseInt(r32.width, 10) > parseInt(r32.height, 10), JSON.stringify(r32));
    assert.equal(rAuto?.borderStyle, 'dashed');
  } finally {
    if (root) {
      const { act } = require('react-dom/test-utils');
      await act(async () => root.unmount());
    }
    globalThis.fetch = previousFetch;
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    dom.window.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('direct-submit forwards quality/background/outputFormat and omits undeclared sound', async () => {
  const captured = [];
  const store = createMediaViewerStore();
  const fetchImpl = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, mode: 'live', url: 'https://example.com/out.png' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  await submitDirectMediaGeneration({
    store,
    sessionId: 's1',
    fetchImpl,
    payload: {
      prompt: 'test',
      kind: 'image',
      operation: 'text_to_image',
      model: 'studio-img',
      channel: 'default',
      params: { aspectRatio: 'adaptive', resolution: '4K', quality: 'high', background: 'transparent', outputFormat: 'webp', batch: '1' },
      assets: [],
      annotations: [],
    },
  });
  assert.equal(captured[0].quality, 'high');
  assert.equal(captured[0].background, 'transparent');
  assert.equal(captured[0].outputFormat, 'webp');
  assert.equal(captured[0].aspectRatio, 'adaptive');
  assert.equal('sound' in captured[0], false);
});

test('lineage records and resolves quality/background/outputFormat while legacy items remain safe', () => {
  const index = indexSessionEventEntries([
    {
      type: 'tool/call',
      data: {
        callId: 'c1',
        name: 'omnimux_image_submit',
        arguments: { prompt: 'p1', model: 'studio-img', quality: 'high', background: 'transparent', outputFormat: 'webp' },
      },
    },
  ]);
  const enriched = resolveMediaLineage({ callId: 'c1' }, index);
  assert.equal(enriched.quality, 'high');
  assert.equal(enriched.background, 'transparent');
  assert.equal(enriched.outputFormat, 'webp');

  const legacy = resolveMediaLineage({ request: { prompt: 'old', model: 'm1' } }, null);
  assert.equal(legacy.quality, '');
  assert.equal(legacy.background, '');
  assert.equal(legacy.outputFormat, '');
});

test('media-slot operationsOf prefers grouped effectiveOperations over empty model.operations', () => {
  const cascade = parseCatalogToCascade(SYNTHETIC_CATALOG.video);
  const model = cascade[0].models[0];
  const channel = model.channels[0];
  assert.deepEqual(operationsOf(model, 'video', channel).map((o) => o.id), ['video_multi_ref']);
  const vOpts = videoParameterOptions(model, channel);
  assert.equal(vOpts.isGrouped, true);
  assert.equal(vOpts.resolution.readOnly, true);
  assert.equal(vOpts.sound.supported, false);
});

test('sound-tiered video pricing survives parseCatalogToCascade -> estimateMediaPoints and multi-variant switching never snaps back', async () => {
  const SOUND_TIERED_CATALOG = {
    defaults: { image: '', video: 'multi-var-vid' },
    image: [],
    video: [
      {
        id: 'multi-var-vid',
        label: 'Multi Variant Video',
        family: 'muse',
        familyLabel: 'Muse',
        effectiveVideoVersion: '2026-12',
        parameters: {},
        operations: [],
        channelGroups: [
          {
            id: 'pool-multi',
            label: '多变体线路',
            default: true,
            enabled: true,
            effectiveVersion: '2026-12',
            effectiveOperations: [
              {
                id: 'video_multi_ref',
                label: '全能参考',
                listed: true,
                output: { type: 'video' },
                inputs: [],
                parameters: {
                  resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p' },
                  sound: { supported: true, defaultValue: true },
                  outputFormat: { options: [{ value: 'mp4', label: 'mp4' }], defaultValue: 'mp4' },
                  duration: { range: { min: 4, max: 10, step: 1 }, defaultValue: 5 },
                },
              },
              {
                id: 'video_multi_ref',
                label: '全能参考',
                listed: true,
                output: { type: 'video' },
                inputs: [],
                parameters: {
                  resolution: { options: [{ value: '1080p', label: '1080p' }], defaultValue: '1080p' },
                  duration: { range: { min: 4, max: 10, step: 1 }, defaultValue: 4 },
                },
              },
            ],
            pricing: {
              quoteKind: 'tiered',
              quoteUnit: 'second',
              billingMode: 'per_second',
              tiers: [
                { when: { resolution: '720p', sound: false }, unitUsd: 0.08, points: 4 },
                { when: { resolution: '720p', sound: true }, unitUsd: 0.12, points: 6 },
              ],
            },
          },
        ],
      },
    ],
  };

  const cascade = parseCatalogToCascade(SOUND_TIERED_CATALOG.video);
  const channel = cascade[0].models[0].channels[0];
  assert.deepEqual(
    estimateMediaPoints({ pricing: channel.pricing, kind: 'video', duration: 10, dimensions: { resolution: '720p', sound: 'true' } }),
    { mode: 'exact', points: 12, text: '12' },
  );
  assert.deepEqual(
    estimateMediaPoints({ pricing: channel.pricing, kind: 'video', duration: 10, dimensions: { resolution: '720p', sound: 'false' } }),
    { mode: 'exact', points: 8, text: '8' },
  );

  const require = createRequire(import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), 'media-params-multivar-'));
  const output = join(dir, 'entry.mjs');
  await build({
    stdin: {
      contents: `export { useMediaGenerationConfig, MediaConfigControls } from './MediaConfigControls.jsx';`,
      resolveDir: HERE,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: output,
    plugins: [
      {
        name: 'shared-react',
        setup(b) {
          b.onResolve({ filter: /^react$/ }, () => ({ path: require.resolve('react'), external: true }));
        },
      },
    ],
  });

  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const prior = new Map();
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(SOUND_TIERED_CATALOG), { status: 200, headers: { 'Content-Type': 'application/json' } });

  let root;
  try {
    const React = require('react');
    const { act } = require('react-dom/test-utils');
    const { createRoot } = require('react-dom/client');
    const { useMediaGenerationConfig, MediaConfigControls } = await import(pathToFileURL(output).href);
    function Probe() {
      const config = useMediaGenerationConfig({ initialMode: 'video' });
      return React.createElement(
        React.Fragment,
        null,
        React.createElement(MediaConfigControls, { config, showModeSwitch: false, showOpMode: false }),
        React.createElement('output', { id: 'mv-state' }, JSON.stringify({ params: config.params })),
      );
    }
    root = createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => document.querySelector('#paramSummaryTriggerBtn').click());
    const readState = () => JSON.parse(document.getElementById('mv-state').textContent).params;
    assert.equal(readState().resolution, '720p');
    assert.equal(readState().hasSound, true);
    assert.equal(readState().outputFormat, 'mp4');

    const btn1080 = [...document.querySelectorAll('.omx-subcol-clarity button')].find((b) => b.textContent.trim() === '1080p');
    assert.ok(btn1080);
    await act(async () => btn1080.click());
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    assert.equal(readState().resolution, '1080p', '切换至无 sound/outputFormat 的 1080p 变体后不得回弹至 720p');
    assert.equal('hasSound' in readState(), false, '1080p 变体不得重新注入 hasSound');
    assert.equal('outputFormat' in readState(), false, '1080p 变体不得重新注入 outputFormat');
  } finally {
    if (root) {
      const { act } = require('react-dom/test-utils');
      await act(async () => root.unmount());
    }
    globalThis.fetch = previousFetch;
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    dom.window.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
