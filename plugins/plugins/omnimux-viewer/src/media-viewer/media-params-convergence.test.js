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
import {
  formatModelCapabilityDesc,
  parseCatalogToCascade,
  sanitizeCascadeCopy,
  videoParameterOptions,
} from './MediaViewerComposerData.js';
import { MEDIA_VIEWER_CSS } from './styles.js';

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

test('模型卡片文案对齐当前线路能力且剔除中点分隔符与无效有声标记', async () => {
  assert.equal(sanitizeCascadeCopy('官方原生专线 · 按秒计费'), '官方原生专线 / 按秒计费');
  assert.equal(sanitizeCascadeCopy('标准版 1K · 高分档依渠道'), '标准版 1K / 高分档依渠道');
  assert.equal(sanitizeCascadeCopy('  ·  480p  ·  '), '480p');
  assert.equal(sanitizeCascadeCopy('A · · B'), 'A / B');
  assert.equal(sanitizeCascadeCopy('A / · / B'), 'A / B');
  assert.equal(sanitizeCascadeCopy(''), '');
  assert.equal(sanitizeCascadeCopy(null), '');

  const catalog = {
    image: [
      {
        id: 'legacy-img',
        label: 'Legacy Image',
        family: 'openai',
        subtitle: '标准版 1K · 高分档依渠道',
        operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' }, inputs: [] }],
        channelGroups: [{ id: 'default', label: '标准版', badge: '基础清晰度 · 异步出图', default: true, enabled: true }],
      },
    ],
    video: [
      {
        id: 'seedance-2-5',
        label: 'Seedance 2.5',
        family: 'bytedance',
        subtitle: '480p–1080p · 4–30s/自动 · 有声',
        parameters: {
          resolution: { options: [{ value: '480p', label: '480p' }, { value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }], defaultValue: '720p' },
          duration: { range: { min: 5, max: 30, step: 1 }, defaultValue: 5 },
        },
        operations: [{ id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' }, inputs: [] }],
        channelGroups: [
          {
            id: 'std-720',
            label: '标准版',
            badge: '官方原生专线 · 按秒计费',
            default: true,
            enabled: true,
            constraints: { parameters: { resolution: { fixed: '720p' } } },
          },
          {
            id: 'sound-1080',
            label: '有声档',
            badge: '按秒计费',
            enabled: true,
            effectiveOperations: [
              {
                id: 'text_to_video',
                parameters: {
                  resolution: { options: [{ value: '1080p', label: '1080p' }], defaultValue: '1080p' },
                  duration: { range: { min: 4, max: 15, step: 1 }, defaultValue: 5 },
                  sound: { supported: true, defaultValue: true },
                },
              },
            ],
          },
        ],
      },
      {
        id: 'seedance-auto',
        label: 'Seedance Auto',
        family: 'bytedance',
        operations: [{ id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' }, inputs: [] }],
        channelGroups: [
          {
            id: 'range-auto',
            label: '区间自动档',
            default: true,
            enabled: true,
            effectiveOperations: [
              {
                id: 'text_to_video',
                parameters: {
                  resolution: { options: [{ value: '480p', label: '480p' }, { value: '1080p', label: '1080p' }], defaultValue: '720p' },
                  duration: { range: { min: 4, max: 30, step: 1 }, allowAuto: true, options: [{ value: -1 }], defaultValue: 5 },
                  sound: { supported: true, defaultValue: true },
                },
              },
            ],
          },
          {
            id: 'auto-only',
            label: '纯自动档',
            enabled: true,
            effectiveOperations: [
              {
                id: 'text_to_video',
                parameters: {
                  resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p' },
                  duration: { allowAuto: true, options: [{ value: -1 }], defaultValue: -1 },
                },
              },
            ],
          },
        ],
      },
      {
        id: 'muse-vid-2',
        label: 'Muse Video 2.0',
        family: 'muse',
        operations: [{ id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' }, inputs: [] }],
        channelGroups: [
          {
            id: 'default',
            label: '标准版',
            default: true,
            enabled: true,
            effectiveOperations: [
              {
                id: 'text_to_video',
                parameters: {
                  resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p' },
                  duration: { range: { min: 4, max: 30, step: 1 }, defaultValue: 5 },
                },
              },
              {
                id: 'first_frame',
                parameters: {
                  resolution: { options: [{ value: '1080p', label: '1080p' }], defaultValue: '1080p' },
                  duration: { range: { min: 5, max: 15, step: 1 }, defaultValue: 5 },
                  sound: { supported: true, defaultValue: false },
                },
              },
            ],
          },
        ],
      },
    ],
  };

  const imgCascade = parseCatalogToCascade(catalog.image, 'image');
  assert.equal(imgCascade.at(0).models.at(0).desc, '标准版 1K / 高分档依渠道');
  assert.equal(imgCascade.at(0).models.at(0).channels.at(0).tag, '基础清晰度 / 异步出图');

  const vidCascade = parseCatalogToCascade(catalog.video, 'video');
  const seedance = vidCascade.flatMap((b) => b.models).find((m) => m.id === 'seedance-2-5');
  assert.ok(seedance);
  assert.equal(seedance.desc, '720p / 5–30s');
  assert.equal(seedance.desc.includes('·'), false);
  assert.equal(seedance.desc.includes('有声'), false);
  assert.equal(seedance.channels.at(0).tag, '官方原生专线 / 按秒计费');
  // 省略 kind 时仍能根据非分组视频模型 operations 正确投影
  assert.equal(
    formatModelCapabilityDesc({ model: seedance, channel: seedance.channels.at(0) }),
    '720p / 5–30s',
  );
  assert.equal(
    formatModelCapabilityDesc({ kind: 'video', model: seedance, channel: seedance.channels.at(1) }),
    '1080p / 4–15s / 有声',
  );

  const seedanceAuto = vidCascade.flatMap((b) => b.models).find((m) => m.id === 'seedance-auto');
  assert.ok(seedanceAuto);
  assert.equal(seedanceAuto.desc, '480p–1080p / 4–30s 自动 / 有声');
  assert.equal(
    formatModelCapabilityDesc({ kind: 'video', model: seedanceAuto, channel: seedanceAuto.channels.at(1) }),
    '720p / 自动',
  );

  const muse = vidCascade.flatMap((b) => b.models).find((m) => m.id === 'muse-vid-2');
  assert.ok(muse);
  assert.equal(muse.desc, '720p / 4–30s');
  assert.equal(
    formatModelCapabilityDesc({ kind: 'video', model: muse, channel: muse.channels.at(0), operationId: 'first_frame' }),
    '1080p / 5–15s / 有声',
  );

  // 验证 MediaModelCascade 在切换通道后实时刷新卡片能力文案
  const require = createRequire(import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), 'media-cascade-desc-'));
  const output = join(dir, 'entry.mjs');
  await build({
    stdin: {
      contents: `export { MediaModelCascade } from './MediaConfigControls.jsx';`,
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
  let root;
  try {
    const React = require('react');
    const { act } = require('react-dom/test-utils');
    const { createRoot } = require('react-dom/client');
    const { MediaModelCascade } = await import(pathToFileURL(output).href);
    const seedanceBrand = vidCascade.find((b) => b.brandId === 'seedance');
    const makeConfig = (ch) => ({
      mode: 'video',
      currentCascadeList: [seedanceBrand],
      brand: seedanceBrand,
      setBrand() {},
      model: seedance,
      setModel() {},
      channel: ch,
      setChannel() {},
      hoveredBrand: seedanceBrand,
      setHoveredBrand() {},
      hoveredModel: seedance,
      setHoveredModel() {},
      videoOptions: { operationId: 'text_to_video' },
    });
    root = createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(MediaModelCascade, { config: makeConfig(seedance.channels.at(0)), open: true, onToggle() {} })));
    const readDesc = () => [...document.querySelectorAll('.omx-model-card-tile')]
      .find((el) => el.textContent.includes('Seedance 2.5'))
      ?.querySelector('.omx-model-card-desc')?.textContent;
    assert.equal(readDesc(), '720p / 5–30s');
    await act(async () => root.render(React.createElement(MediaModelCascade, { config: makeConfig(seedance.channels.at(1)), open: true, onToggle() {} })));
    assert.equal(readDesc(), '1080p / 4–15s / 有声');
  } finally {
    if (root) {
      const { act } = require('react-dom/test-utils');
      await act(async () => root.unmount());
    }
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    dom.window.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('参数面板分段胶囊与选择磁贴选中态边框对比度统一，单值只读保留柔和灰框', () => {
  const ruleBody = (selector) => {
    const start = MEDIA_VIEWER_CSS.indexOf(selector);
    assert.notEqual(start, -1, `缺少选择器 ${selector}`);
    const open = MEDIA_VIEWER_CSS.indexOf('{', start);
    const close = MEDIA_VIEWER_CSS.indexOf('}', open);
    return MEDIA_VIEWER_CSS.slice(open + 1, close);
  };

  assert.match(ruleBody('.omx-mode-track {'), /background:\s*var\(--dsw-alias-card-fill\);/);
  const pillActiveIdx = MEDIA_VIEWER_CSS.indexOf('.omx-mode-pill.is-active {');
  const tileActiveIdx = MEDIA_VIEWER_CSS.indexOf('.omx-choice-tile.is-active {');
  const readonlyActiveIdx = MEDIA_VIEWER_CSS.indexOf('.omx-mode-pill.is-active.is-readonly,');
  assert.ok(pillActiveIdx !== -1 && tileActiveIdx !== -1 && readonlyActiveIdx !== -1);
  assert.ok(readonlyActiveIdx > pillActiveIdx && readonlyActiveIdx > tileActiveIdx, '只读边框规则必须置于激活态规则之后');

  const pillActive = ruleBody('.omx-mode-pill.is-active {');
  assert.match(pillActive, /background:\s*var\(--dsw-alias-bg-layer-2\);/);
  assert.match(pillActive, /border-color:\s*var\(--dsw-alias-label-primary\);/);

  const tileActive = ruleBody('.omx-choice-tile.is-active {');
  assert.match(tileActive, /border-color:\s*var\(--dsw-alias-label-primary\);/);

  const readonlyActive = ruleBody('.omx-mode-pill.is-active.is-readonly,');
  assert.match(readonlyActive, /border-color:\s*var\(--dsw-alias-border-l3\);/);

  assert.match(MEDIA_VIEWER_CSS, /\.omx-mode-pill:not\(\.is-active\):not\(:disabled\):hover\s*\{/);
  assert.match(MEDIA_VIEWER_CSS, /\.omx-choice-tile:not\(\.is-active\):not\(:disabled\):hover\s*\{/);
  const reducedMotionBlocks = [...MEDIA_VIEWER_CSS.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/g)].map((m) => m[0]);
  const transitionBlock = reducedMotionBlocks.find((block) => block.includes('.omx-mode-pill,'));
  assert.ok(transitionBlock, '缺少包含 .omx-mode-pill 的 prefers-reduced-motion 规则');
  assert.match(transitionBlock, /\.omx-choice-tile,/);
});
