import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import ReactDOMTestUtils from 'react-dom/test-utils';
import ReactDOMClient from 'react-dom/client';
import { MEDIA_VIEWER_CSS } from './styles.js';

const { act } = ReactDOMTestUtils;
const { createRoot } = ReactDOMClient;

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '../../../..');
let scratch;
let bundle;

before(async () => {
  mkdirSync(join(rootDir, '.tmp'), { recursive: true });
  scratch = mkdtempSync(join(rootDir, '.tmp', 'video-ref-duration-e2e-'));
  const outfile = join(scratch, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export { MediaSlotGroup } from './MediaSlotGroup.jsx';
        export { MediaConfigControls, useMediaGenerationConfig } from './MediaConfigControls.jsx';
        export { estimateMediaPoints } from './media-cost.js';
        export { resolveReferenceDurationAlignment } from '@omnimux/client-shared/model-contracts';
      `,
      resolveDir: here,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    plugins: [{
      name: 'external-react',
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
        builder.onResolve({ filter: /^react-dom\// }, (args) => ({ path: args.path, external: true }));
      },
    }],
  });
  bundle = await import(pathToFileURL(outfile).href);
});

after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function withDom(fn, catalogPayload) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = async () => new Response(JSON.stringify(catalogPayload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

  function Harness({ videos, combinedMax }) {
    const config = bundle.useMediaGenerationConfig({ initialMode: 'video' });
    const [items, setItems] = React.useState(videos);
    const refDurations = items.map((it) => it.durationSec).filter((d) => typeof d === 'number' && Number.isFinite(d) && d > 0);
    const dur = config.videoOptions?.duration;
    const align = dur ? bundle.resolveReferenceDurationAlignment({
      referenceDurations: refDurations,
      durationSchema: {
        range: Array.isArray(dur.options) ? undefined : { min: dur.min, max: dur.max, step: dur.step },
        options: Array.isArray(dur.options) ? dur.options : undefined,
        allowAuto: dur.allowAuto,
      },
      combinedOutputMaxDurationSec: combinedMax,
      operationId: 'video_multi_ref',
      currentDuration: config.duration,
    }) : null;
    const cost = bundle.estimateMediaPoints({
      pricing: config.catalogLive?.video ? config.channel?.pricing : null,
      points: config.catalogLive?.video ? config.channel?.points : null,
      kind: 'video',
      count: 1,
      duration: config.params?.duration,
      dimensions: {
        ...(config.params?.resolution ? { resolution: config.params.resolution } : {}),
        ...(config.params?.aspectRatio ? { aspectRatio: config.params.aspectRatio } : {}),
        ...(typeof config.params?.hasSound === 'boolean' ? { sound: String(config.params.hasSound) } : {}),
      },
    });
    const costText = cost
      ? (cost.mode === 'note' ? cost.text : `预估消耗 ≈${cost.text} 积分${cost.suffix || ''}`)
      : '';
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(bundle.MediaSlotGroup, {
        slot: { slot: 'reference_videos', type: 'video', role: 'reference', max: 3, allowedMimes: ['video/mp4'] },
        items,
        onChange: setItems,
      }),
      React.createElement(bundle.MediaConfigControls, {
        config,
        showModeSwitch: false,
        showOpMode: false,
        referenceDurationAlignment: align,
      }),
      cost ? React.createElement('span', { className: 'omx-mv-cost' }, costText) : null,
      React.createElement('output', { id: 'duration-out' }, String(config.duration ?? '')),
    );
  }

  const root = createRoot(document.getElementById('root'));
  try {
    await fn({ root, Harness });
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
}

const flush = () => new Promise((r) => setTimeout(r, 20));

const TIERED_CATALOG = {
  image: [],
  video: [{
    id: 'qa-tiered-video',
    label: 'QA Tiered Video',
    family: 'qa',
    parameters: {
      aspectRatio: { defaultValue: '16:9', options: ['16:9', 'adaptive'] },
      resolution: { defaultValue: '720p', options: ['480p', '720p', '1080p'] },
      duration: { range: { min: 4, max: 30, step: 1 }, defaultValue: 4, allowAuto: true },
    },
    channelGroups: [{
      id: 'standard',
      label: '标准版',
      default: true,
      pricing: {
        billingMode: 'per_second',
        quoteKind: 'tiered',
        quoteUnit: 'second',
        tiers: [
          { tier: '480p', when: { resolution: '480p' }, unitUsd: 0.05, points: 2.5 },
          { tier: '720p', when: { resolution: '720p' }, unitUsd: 0.08, points: 4 },
          { tier: '1080p', when: { resolution: '1080p' }, unitUsd: 0.14, points: 7 },
        ],
      },
    }],
    operations: [{
      id: 'video_multi_ref',
      output: { type: 'video' },
      inputs: [
        { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 },
        { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 3 },
      ],
    }],
  }],
};

describe('video reference duration badge, alignment, and live cost e2e', () => {
  it('displays durations without placeholders, aligns explicitly on click, scales cost across duration/resolution/auto, and respects combined limit', async () => {
    await withDom(async ({ root, Harness }) => {
      await act(async () => {
        root.render(React.createElement(Harness, {
          videos: [
            { id: 'v1', name: 'a.mp4', type: 'video/mp4', url: 'https://example.test/a.mp4', durationSec: 8.4 },
            { id: 'v2', name: 'b.mp4', type: 'video/mp4', url: 'https://example.test/b.mp4', durationSec: 14.2 },
            { id: 'v3', name: 'c.mp4', type: 'video/mp4', url: 'https://example.test/c.mp4' },
          ],
        }));
      });
      await act(flush);

      const badges = [...document.querySelectorAll('.omx-slot-duration')].map((el) => el.textContent);
      assert.deepEqual(badges, ['8.4s', '14.2s']);
      assert.equal(document.getElementById('duration-out').textContent, '4');
      assert.equal(document.querySelector('.omx-mv-cost').textContent, '预估消耗 ≈3.2 积分');

      await act(async () => { document.getElementById('paramSummaryTriggerBtn').click(); });
      const alignBtn = document.querySelector('.omx-duration-align-btn');
      assert.ok(alignBtn);
      assert.equal(alignBtn.textContent, '自动 (15s)');
      assert.equal(alignBtn.getAttribute('aria-pressed'), 'false');

      await act(async () => { alignBtn.click(); });
      assert.equal(document.getElementById('duration-out').textContent, '15');
      assert.equal(alignBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(document.querySelector('.omx-mv-cost').textContent, '预估消耗 ≈12 积分');

      const res1080 = [...document.querySelectorAll('.omx-mode-pill')].find((el) => el.textContent === '1080p');
      assert.ok(res1080);
      await act(async () => { res1080.click(); });
      assert.equal(document.querySelector('.omx-mv-cost').textContent, '预估消耗 ≈21 积分');

      const autoBtn = [...document.querySelectorAll('.omx-mode-pill')].find((el) => el.textContent === '自动');
      assert.ok(autoBtn);
      await act(async () => { autoBtn.click(); });
      assert.equal(document.getElementById('duration-out').textContent, '-1');
      assert.equal(document.querySelector('.omx-mv-cost').textContent, '预估消耗 ≈7 积分/5秒');
    }, TIERED_CATALOG);
  });

  it('disables alignment when combined duration ceiling is exceeded and preserves active hover specificity in CSS', async () => {
    await withDom(async ({ root, Harness }) => {
      await act(async () => {
        root.render(React.createElement(Harness, {
          combinedMax: 20,
          videos: [
            { id: 'v1', name: 'a.mp4', type: 'video/mp4', url: 'https://example.test/a.mp4', durationSec: 12 },
            { id: 'v2', name: 'b.mp4', type: 'video/mp4', url: 'https://example.test/b.mp4', durationSec: 14 },
          ],
        }));
      });
      await act(flush);
      await act(async () => { document.getElementById('paramSummaryTriggerBtn').click(); });
      const alignBtn = document.querySelector('.omx-duration-align-btn');
      assert.ok(alignBtn);
      assert.equal(alignBtn.disabled, true);
      assert.match(alignBtn.getAttribute('title') || '', /联合/);
    }, TIERED_CATALOG);

    assert.match(MEDIA_VIEWER_CSS, /\.omx-duration-align-btn:hover:not\(\.is-active\):not\(:disabled\)/);
    const workflowCss = readFileSync(
      resolve(here, '../../../omnimux-workflow/src/canvas/theme/components.css'),
      'utf8',
    );
    assert.match(
      workflowCss,
      /\.wf-video-param-popover__duration-align-btn:hover:not\(\.wf-video-param-popover__duration-align-btn--active\):not\(:disabled\)/,
    );
  });

  it('aligns 14.02s within rounding tolerance, keeps align button non-stretching, and enforces URL-keyed fallback parity', async () => {
    await withDom(async ({ root, Harness }) => {
      await act(async () => {
        root.render(React.createElement(Harness, {
          videos: [
            { id: 'v1', name: 'a.mp4', type: 'video/mp4', url: 'https://example.test/a.mp4', durationSec: 14.02 },
          ],
        }));
      });
      await act(flush);

      const badges = [...document.querySelectorAll('.omx-slot-duration')].map((el) => el.textContent);
      assert.deepEqual(badges, ['14s']);

      await act(async () => { document.getElementById('paramSummaryTriggerBtn').click(); });
      const alignBtn = document.querySelector('.omx-duration-align-btn');
      assert.ok(alignBtn);
      assert.equal(alignBtn.textContent, '自动 (14s)');
      assert.equal(alignBtn.classList.contains('omx-mode-pill'), false);

      await act(async () => { alignBtn.click(); });
      assert.equal(document.getElementById('duration-out').textContent, '14');
      assert.equal(alignBtn.getAttribute('aria-pressed'), 'true');
    }, TIERED_CATALOG);

    assert.match(MEDIA_VIEWER_CSS, /\.omx-duration-align-btn\s*\{[^}]*flex:\s*0 0 auto;/);

    const slotGroupSrc = readFileSync(resolve(here, 'MediaSlotGroup.jsx'), 'utf8');
    const composerSrc = readFileSync(resolve(here, 'MediaViewerComposer.jsx'), 'utf8');
    const slotWellsSrc = readFileSync(
      resolve(here, '../../../omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/SlotWells.tsx'),
      'utf8',
    );
    const resolverStart = composerSrc.indexOf('const handleVideoDurationResolved =');
    const resolverEnd = composerSrc.indexOf('const unmountCleanupRef =', resolverStart);
    assert.ok(resolverStart >= 0 && resolverEnd > resolverStart);
    const resolverBody = composerSrc.slice(resolverStart, resolverEnd);
    assert.match(resolverBody, /const durationKey = `\$\{itemId\}\\0\$\{itemUrl \|\| ''\}`;/);
    assert.match(resolverBody, /!itemUrl \|\| entry\.url === itemUrl/);
    assert.equal(resolverBody.includes('bucketsRef.current'), false);
    assert.match(slotGroupSrc, /function videoDurationKey\(item\)/);
    assert.match(slotGroupSrc, /measuredDurations\[videoDurationKey\(item\)\]/);
    assert.match(slotGroupSrc, /onVideoDurationResolved\?\.\(item\.id,\s*rawDur,\s*item\.url\)/);
    assert.equal(slotWellsSrc.includes('function formatSlotVideoDuration'), false);
    assert.match(slotWellsSrc, /formatCompactVideoDuration\(effectiveDuration\)/);
  });
});
