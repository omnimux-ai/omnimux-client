import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs';
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const pluginsRoot = resolve(repoRoot, 'plugins');
const require = createRequire(join(pluginsRoot, 'plugins/omnimux-viewer/package.json'));
const esbuild = require('esbuild');

const FALLBACK_HOST_THEME_CSS = `
@supports (corner-shape: superellipse(1.5)) {
  :root { --dsw-corner-shape: superellipse(1.5); }
  *, *::before, *::after { corner-shape: var(--dsw-corner-shape); }
}
:root {
  --dsw-radius-xs: 4px;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
  --dsw-shadow-lv1: 0 2px 4px 0 rgba(0, 0, 0, 0.05);
  --dsw-shadow-lv2: 0 8px 24px rgba(0, 0, 0, 0.12);
  --dsw-shadow-lv3: 0 20px 48px rgba(0, 0, 0, 0.18);
  --dsw-font-family: -apple-system, BlinkMacSystemFont, sans-serif;
}
body {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-card-fill: rgb(250, 250, 250);
  --dsw-alias-card-fill-hover: rgb(245, 245, 245);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(245, 247, 250);
  --dsw-alias-bg-layer-3: rgb(235, 238, 242);
  --dsw-specific-menu: rgb(255, 255, 255);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.45);
  --dsw-alias-bg-mask-3: rgba(0, 0, 0, 0.48);
  --dsw-alias-bg-mask-photo: rgba(0, 0, 0, 0.88);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.12);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.18);
  --dsw-alias-border-l4: rgba(0, 0, 0, 0.22);
  --dsw-alias-brand-primary: rgb(15, 17, 21);
  --dsw-alias-button-contrast-fill: rgb(97, 102, 107);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-primary-inverted: rgb(255, 255, 255);
  --dsw-alias-label-secondary: rgb(78, 84, 95);
  --dsw-alias-label-tertiary: rgb(96, 103, 114);
  --dsw-alias-state-error-primary: rgb(210, 32, 32);
  --dsw-alias-state-business-primary: rgb(79, 70, 229);
  --dsw-alias-state-warn-primary: rgb(217, 119, 6);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
  --dsw-alias-interactive-bg-hover-danger: rgba(236, 19, 19, 0.1);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-card-fill: rgb(33, 33, 35);
  --dsw-alias-card-fill-hover: rgb(41, 41, 41);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-specific-menu: rgb(46, 47, 51);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.72);
  --dsw-alias-bg-mask-3: rgba(0, 0, 0, 0.48);
  --dsw-alias-bg-mask-photo: rgba(0, 0, 0, 0.88);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.2);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.24);
  --dsw-alias-brand-primary: rgb(249, 250, 251);
  --dsw-alias-button-contrast-fill: rgb(249, 250, 251);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-primary-inverted: rgb(53, 54, 56);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-state-error-primary: rgb(242, 90, 90);
  --dsw-alias-state-business-primary: rgb(129, 140, 248);
  --dsw-alias-state-warn-primary: rgb(251, 191, 36);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-interactive-bg-hover-danger: rgba(242, 90, 90, 0.16);
}
`;

function loadHostThemeCss() {
  const stylesDir = join(repoRoot, 'app/deepseek-harness/packages/client/ui-theme/src/styles');
  const names = ['base.css', 'design-platform.css', 'gradient-shadow-text.css', 'corner-shape.css'];
  const loaded = [];
  const usedFiles = [];
  for (const name of names) {
    const filePath = join(stylesDir, name);
    if (!existsSync(filePath)) {
      return { css: FALLBACK_HOST_THEME_CSS, source: 'fallback-exact-tokens', files: ['FALLBACK_HOST_THEME_CSS'] };
    }
    loaded.push(readFileSync(filePath, 'utf8'));
    usedFiles.push(name);
  }
  return { css: loaded.join('\n'), source: 'host-submodule', files: usedFiles };
}

function makeSampleWavBuffer(durationSec = 0.8, sampleRate = 8000) {
  const sampleCount = Math.floor(durationSec * sampleRate);
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.2;
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return buf;
}

function makePortraitSvgSpec(bg, accent, hair) {
  return { bg, accent, hair };
}

async function buildBundleHtml(tmpDir) {
  const img1 = makePortraitSvgSpec('#7e9cb8', '#3c5268', '#1d1b1e');
  const img2 = makePortraitSvgSpec('#c9a690', '#705147', '#261f1e');
  const img3 = makePortraitSvgSpec('#95a88d', '#495a45', '#1d221c');

  const entrySource = `
import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { FullscreenImagePreview } from './plugins/omnimux-viewer/src/media-viewer/FullscreenImagePreview.jsx';
import { MediaSlotGroup } from './plugins/omnimux-viewer/src/media-viewer/MediaSlotGroup.jsx';
import { buildSlotPreviewPayload } from './plugins/omnimux-viewer/src/media-viewer/slot-preview.js';
import { injectMediaViewerStyles } from './plugins/omnimux-viewer/src/media-viewer/styles.js';

injectMediaViewerStyles();

function makeRasterPortrait({ bg, accent, hair }, label) {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 440;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 640, 440);
  grad.addColorStop(0, bg);
  grad.addColorStop(1, accent);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 640, 440);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(320, 192, 88, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f4d5c6';
  ctx.beginPath();
  ctx.arc(320, 200, 64, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1f1b1d';
  ctx.beginPath();
  ctx.arc(296, 190, 7, 0, Math.PI * 2);
  ctx.arc(344, 190, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#b95c5c';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(296, 228);
  ctx.quadraticCurveTo(320, 248, 344, 228);
  ctx.stroke();
  ctx.fillStyle = '#f2f4f8';
  ctx.beginPath();
  ctx.roundRect(192, 296, 256, 144, 68);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = '600 22px sans-serif';
  ctx.fillText(label, 28, 44);
  return c.toDataURL('image/png');
}

const PNG_1 = makeRasterPortrait(${JSON.stringify(img1)}, 'Portrait A');
const PNG_2 = makeRasterPortrait(${JSON.stringify(img2)}, 'Outer Editor Original');
const PNG_3 = makeRasterPortrait(${JSON.stringify(img3)}, 'Portrait C');

const mockCatalog = {
  defaults: { image: 'mock-edit-model', video: '' },
  image: [
    {
      id: 'mock-edit-model',
      label: 'Mock Edit',
      family: 'common',
      familyLabel: 'Mock',
      operations: [
        {
          id: 'image_edit',
          label: '编辑',
          output: { type: 'image' },
          inputs: [
            { type: 'text', role: 'prompt' },
            { type: 'image', role: 'reference', slot: 'reference_images', max: 4 },
          ],
        },
        {
          id: 'text_to_image',
          label: '文生图',
          output: { type: 'image' },
          inputs: [{ type: 'text', role: 'prompt' }],
        },
      ],
      parameters: {
        aspectRatio: { options: ['1:1', '3:4'], default: '3:4' },
        resolution: { options: ['1k'], default: '1k' },
      },
      channelGroups: [{ id: 'default', label: '默认渠道', default: true, pricing: { pointsEstimate: 2 } }],
    },
  ],
  video: [],
};

window.fetch = async (url) => {
  const urlStr = String(url);
  if (urlStr.includes('/omnimux/model-catalog')) {
    return new Response(JSON.stringify(mockCatalog), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('{}', { status: 404 });
};

const IMG_SLOT = { key: 'image:ref:ref', slot: 'ref', type: 'image', role: 'reference', max: 4, durationMax: null, allowedMimes: [], label: '参考图' };
const VID_SLOT = { key: 'video:ref:ref', slot: 'vref', type: 'video', role: 'reference', max: 2, durationMax: null, allowedMimes: [], label: '参考视频' };
const AUD_SLOT = { key: 'audio:ref:ref', slot: 'aref', type: 'audio', role: 'reference', max: 2, durationMax: null, allowedMimes: [], label: '参考音频' };
const PILE_SLOT = { key: 'image:pile:pile', slot: 'pile', type: 'image', role: 'reference', max: 5, durationMax: null, allowedMimes: [], label: '叠卡图' };

const store = getGlobalMediaViewerStore();
store.registerFullscreenHost();
window.__viewerStore = store;

async function recordSampleWebmUrl() {
  if (typeof MediaRecorder === 'undefined') return '';
  const mimeCandidates = ['video/webm;codecs=vp8', 'video/webm'];
  const mimeType = mimeCandidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) || '';
  if (!mimeType) return '';
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof canvas.captureStream !== 'function') return '';
  const stream = canvas.captureStream(10);
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  const stopped = new Promise((resolveStop) => {
    recorder.addEventListener('stop', resolveStop, { once: true });
  });
  recorder.start();
  for (let frame = 0; frame < 6; frame += 1) {
    ctx.fillStyle = frame % 2 === 0 ? '#2b3a4a' : '#3a4f63';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.font = '600 24px sans-serif';
    ctx.fillText('VIDEO', canvas.width / 2, 86);
    ctx.font = '500 16px sans-serif';
    ctx.fillText('Frame ' + (frame + 1), canvas.width / 2, 114);
    await new Promise((r) => setTimeout(r, 70));
  }
  recorder.stop();
  await stopped;
  stream.getTracks().forEach((track) => track.stop());
  const blob = new Blob(chunks, { type: mimeType });
  return URL.createObjectURL(blob);
}

function App({ initialVideoUrl }) {
  const [imgItems, setImgItems] = useState([
    { id: 'img-0', name: '人物设定.png', type: 'image/png', url: PNG_1 },
  ]);
  const [vidItems, setVidItems] = useState(
    initialVideoUrl ? [{ id: 'vid-0', name: '镜头样片.webm', type: 'video/webm', url: initialVideoUrl }] : [],
  );
  const [audItems, setAudItems] = useState([
    { id: 'aud-0', name: '口播配音.wav', type: 'audio/wav', url: '/media/sample.wav', durationSec: 2.0 },
  ]);
  const [pileItems, setPileItems] = useState([
    { id: 'p0', name: '叠卡1.png', type: 'image/png', url: PNG_1 },
    { id: 'p1', name: '叠卡2.png', type: 'image/png', url: PNG_2 },
    { id: 'p2', name: '叠卡3.png', type: 'image/png', url: PNG_3 },
  ]);

  const bucketKey = useCallback((slot) => slot.key, []);
  const shownSlots = [IMG_SLOT, VID_SLOT, AUD_SLOT];
  const buckets = {
    [IMG_SLOT.key]: imgItems,
    [VID_SLOT.key]: vidItems,
    [AUD_SLOT.key]: audItems,
  };

  const handlePreviewMixed = useCallback((item, slot, index) => {
    const payload = buildSlotPreviewPayload({
      shownSlots,
      buckets,
      bucketKey,
      targetSlot: slot,
      targetItem: item,
      targetIndex: index,
    });
    if (payload) store.openFullscreenPreview(payload);
  }, [imgItems, vidItems, audItems]);

  const handlePreviewPile = useCallback((item, slot, index) => {
    const payload = buildSlotPreviewPayload({
      shownSlots: [PILE_SLOT],
      buckets: { [PILE_SLOT.key]: pileItems },
      bucketKey,
      targetSlot: slot,
      targetItem: item,
      targetIndex: index,
    });
    if (payload) store.openFullscreenPreview(payload);
  }, [pileItems]);

  useEffect(() => {
    window.__openOuterEditor = () => {
      store.openFullscreenPreview({
        item: { id: 'outer-img-1', url: PNG_2, type: 'image', mime: 'image/png', title: '外层编辑原图.png' },
        source: 'viewer',
        sessionId: 'sess-nested',
      });
    };
    window.__qaReady = true;
  }, []);

  return (
    <div className="qa-wrap">
      <section className="qa-case" data-case="mixed">
        <div className="qa-label">图片 / 视频 / 音频素材卡</div>
        <div className="omx-mv-composer-root qa-composer">
          <div className="omx-mv-prompt-row">
            <div className="omx-slot-row">
              <MediaSlotGroup slot={IMG_SLOT} items={imgItems} onChange={setImgItems} onPreviewItem={handlePreviewMixed} />
              <MediaSlotGroup slot={VID_SLOT} items={vidItems} onChange={setVidItems} onPreviewItem={handlePreviewMixed} />
              <MediaSlotGroup slot={AUD_SLOT} items={audItems} onChange={setAudItems} onPreviewItem={handlePreviewMixed} />
            </div>
            <div className="omx-mv-prompt-box">
              <textarea className="omx-mv-prompt-textarea" rows={2} readOnly value="点击左侧任意已填素材卡片预览" />
            </div>
          </div>
        </div>
      </section>

      <section className="qa-case" data-case="piled">
        <div className="qa-label">满 3 张叠卡先展开再预览</div>
        <div className="omx-mv-composer-root qa-composer">
          <div className="omx-mv-prompt-row">
            <div className="omx-slot-row">
              <MediaSlotGroup slot={PILE_SLOT} items={pileItems} onChange={setPileItems} onPreviewItem={handlePreviewPile} />
            </div>
            <div className="omx-mv-prompt-box">
              <textarea className="omx-mv-prompt-textarea" rows={2} readOnly value="收起态首次点击展开叠卡" />
            </div>
          </div>
        </div>
      </section>

      <FullscreenImagePreview t={(k) => k} />
    </div>
  );
}

recordSampleWebmUrl()
  .catch((err) => {
    window.__videoGenError = String(err?.message || err);
    return '';
  })
  .then((videoUrl) => {
    window.__sampleVideoUrlReady = Boolean(videoUrl);
    createRoot(document.getElementById('root')).render(<App initialVideoUrl={videoUrl} />);
  });
`;

  const bundleOut = join(tmpDir, 'slot-card-preview-qa.js');
  await esbuild.build({
    stdin: { contents: entrySource, resolveDir: pluginsRoot, loader: 'jsx' },
    bundle: true,
    jsx: 'automatic',
    plugins: [dshPrimitivesForTest()],
    format: 'iife',
    outfile: bundleOut,
    alias: {
      'dsh-ui-kit/duration-control': join(pluginsRoot, 'packages/dsh-ui-kit/lib/duration-control.js'),
      'dsh-ui-kit/model-brands': join(pluginsRoot, 'packages/dsh-ui-kit/src/model-brands.js'),
      'dsh-ui-kit': join(pluginsRoot, 'packages/dsh-ui-kit/lib/index.js'),
      '@omnimux/client-shared/media-viewer-store': join(pluginsRoot, 'packages/client-shared/src/media-viewer-store.js'),
      '@omnimux/client-shared/composer-prefill': join(pluginsRoot, 'packages/client-shared/src/composer-prefill.js'),
    },
    nodePaths: [
      join(repoRoot, 'node_modules'),
      join(pluginsRoot, 'node_modules'),
      join(pluginsRoot, 'plugins/omnimux-viewer/node_modules'),
    ],
    loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });

  const bundleCode = readFileSync(bundleOut, 'utf8').replaceAll('</script>', '<\\/script>');
  const theme = loadHostThemeCss();
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Slot Card Preview QA</title>
  <style>
${theme.css}
    html, body {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
      font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    }
    .qa-wrap, .qa-wrap * { box-sizing: border-box; }
    .qa-wrap {
      padding: 20px 16px;
      display: flex;
      flex-direction: column;
      gap: 20px;
      max-width: 720px;
      margin: 0 auto;
    }
    .qa-case { display: flex; flex-direction: column; gap: 8px; }
    .qa-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
    .qa-composer {
      position: relative !important;
      inset: auto !important;
      left: auto !important;
      bottom: auto !important;
      transform: none !important;
      width: 100% !important;
      max-width: 100% !important;
      box-shadow: none !important;
    }
  </style>
</head>
<body data-ds-dark-theme="true">
  <div id="root"></div>
  <script>${bundleCode}</script>
</body>
</html>`;
  return { html, themeSource: theme.source, themeFiles: theme.files };
}

async function launchChrome(profileDir, width, height) {
  mkdirSync(profileDir, { recursive: true });
  const chromeArgs = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic',
    '--disable-gpu',
    '--hide-scrollbars',
    `--window-size=${width},${height}`,
    'about:blank',
  ];
  if (process.platform === 'linux') {
    chromeArgs.push('--no-sandbox', '--disable-dev-shm-usage');
  }
  const proc = spawn(findChromePath(), chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
  const cdpPort = await new Promise((resolvePort, rejectPort) => {
    const portFile = join(profileDir, 'DevToolsActivePort');
    const stderrTail = [];
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(deadline);
      fn(val);
    };
    const poll = setInterval(() => {
      try {
        if (!existsSync(portFile)) return;
        const port = Number(readFileSync(portFile, 'utf8').split('\n').at(0).trim());
        if (Number.isInteger(port) && port > 0) finish(resolvePort, port);
      } catch (err) {
        console.warn?.('[slot-card-preview-qa] read DevToolsActivePort:', err?.message || err);
      }
    }, 80);
    const deadline = setTimeout(() => finish(rejectPort, new Error(`Chrome startup timeout: ${stderrTail.join('')}`)), 25000);
    proc.stderr.on('data', (chunk) => {
      const s = chunk.toString();
      stderrTail.push(s);
      const m = s.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) finish(resolvePort, Number(m.at(1)));
    });
    proc.on('error', (err) => finish(rejectPort, err));
  });

  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((item) => item.type === 'page');
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected page CDP target');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  let seq = 0;
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) {
        ws.removeEventListener('message', onMsg);
        if (msg.error) rej(new Error(`CDP ${method}: ${JSON.stringify(msg.error)}`));
        else res(msg.result || msg);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  await send('Page.enable');
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const out = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) throw new Error(`Browser exception: ${JSON.stringify(out.exceptionDetails)}`);
    return out.result?.value;
  };
  return { proc, ws, send, evaluate };
}

const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));

async function waitFor(evaluate, predicate, label, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await evaluate(`Boolean(${predicate})`);
    if (ok) return;
    await wait(80);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function pressKey(send, key, code = key, windowsVirtualKeyCode = 0, text = undefined) {
  const down = { type: 'keyDown', key, code, windowsVirtualKeyCode };
  if (text !== undefined) {
    down.text = text;
    down.unmodifiedText = text;
  }
  await send('Input.dispatchKeyEvent', down);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  await wait(120);
}

async function clickCenter(send, evaluate, selector, index = 0) {
  const pt = await evaluate(`(() => {
    const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).at(${index});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(pt, `Expected element ${selector} at index ${index}`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await wait(180);
}

async function capturePng(send, dir, filename) {
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const target = join(dir, filename);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(target, Buffer.from(data, 'base64'));
  return filename;
}

async function inspectOverlay(evaluate) {
  return evaluate(`(() => {
    const overlay = document.querySelector('.omx-fp-overlay');
    if (!overlay) return null;
    const ovCs = getComputedStyle(overlay);
    const img = overlay.querySelector('.omx-fp-image');
    const vid = overlay.querySelector('.omx-fp-video');
    const aud = overlay.querySelector('.omx-fp-audio');
    const audIcon = overlay.querySelector('.omx-fp-audio-icon');
    const audCs = audIcon ? getComputedStyle(audIcon) : null;
    const thumbs = Array.from(overlay.querySelectorAll('.omx-fp-thumb'));
    return {
      source: overlay.getAttribute('data-source'),
      previewOnly: overlay.getAttribute('data-preview-only'),
      mediaType: overlay.getAttribute('data-media-type'),
      ariaLabel: overlay.getAttribute('aria-label'),
      zIndex: Number(ovCs.zIndex),
      backdropFilter: ovCs.backdropFilter,
      hasZoomBtn: Boolean(overlay.querySelector('.omx-fp-zoom-wrap')),
      hasBottomDock: Boolean(overlay.querySelector('.omx-fp-bottom')),
      hasOpenInTabBtn: Boolean(overlay.querySelector('[aria-label="在图像生成面板打开"]')),
      hasCanvas: Boolean(overlay.querySelector('.omx-fp-canvas')),
      title: overlay.querySelector('.omx-fp-doc-name')?.textContent || '',
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      railCount: thumbs.length,
      railHasAudioThumb: Boolean(overlay.querySelector('.omx-fp-thumb-audio')),
      railHasVideoThumb: Boolean(overlay.querySelector('.omx-fp-thumb-video')),
      railHasImageThumb: Boolean(overlay.querySelector('.omx-fp-thumb img')),
      image: img ? {
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        rectWidth: Number(img.getBoundingClientRect().width.toFixed(1)),
        rectHeight: Number(img.getBoundingClientRect().height.toFixed(1)),
      } : null,
      video: vid ? {
        controls: vid.controls,
        readyState: vid.readyState,
        videoWidth: vid.videoWidth,
        duration: Number.isFinite(vid.duration) ? Number(vid.duration.toFixed(2)) : 0,
      } : null,
      audio: aud ? {
        controls: aud.controls,
        readyState: aud.readyState,
        duration: Number.isFinite(aud.duration) ? Number(aud.duration.toFixed(2)) : 0,
        titleText: overlay.querySelector('.omx-fp-audio-title')?.textContent || '',
        metaText: overlay.querySelector('.omx-fp-audio-meta')?.textContent || '',
        iconCornerShape: audCs ? (audCs.cornerShape || null) : null,
        iconBorderRadius: audCs ? audCs.borderRadius : null,
        supportsCornerShape: CSS.supports('corner-shape', 'round'),
      } : null,
    };
  })()`);
}

export async function runSlotCardPreviewBrowserQa({ screenshotDir = null, evidencePath = null } = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omx-slot-card-preview-qa-'));
  const wavBuf = makeSampleWavBuffer(2.0, 8000);
  let server;
  let browser;
  try {
    const built = await buildBundleHtml(tmpDir);
    server = http.createServer((req, res) => {
      if (req.url === '/media/sample.wav') {
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': String(wavBuf.length),
          'Accept-Ranges': 'bytes',
        });
        res.end(wavBuf);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(built.html);
    });
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const url = `http://127.0.0.1:${server.address().port}/`;

    browser = await launchChrome(join(tmpDir, 'profile'), 1280, 820);
    const { send, evaluate } = browser;
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
    await send('Page.navigate', { url });
    await waitFor(evaluate, 'window.__qaReady === true', 'QA page ready', 15000);
    const videoGenReady = await evaluate('window.__sampleVideoUrlReady === true');
    const videoGenError = await evaluate('window.__videoGenError || ""');
    assert.equal(videoGenReady, true, `Expected headless Chromium MediaRecorder WebM ready: ${videoGenError}`);

    // 1. Click image card -> opens pure preview
    await clickCenter(send, evaluate, '[data-case="mixed"] .omx-slot-card', 0);
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay .omx-fp-image")?.complete', 'image preview loaded');
    const imageDark = await inspectOverlay(evaluate);
    const imageDarkShot = await capturePng(send, screenshotDir, 'slot-preview-qa-image-dark.png');

    // ArrowRight switches to video preview
    await pressKey(send, 'ArrowRight', 'ArrowRight', 39);
    await waitFor(evaluate, '(document.querySelector(".omx-fp-overlay .omx-fp-video")?.readyState || 0) >= 2', 'video preview frame loaded');
    await wait(240);
    const videoDark = await inspectOverlay(evaluate);
    const videoDarkShot = await capturePng(send, screenshotDir, 'slot-preview-qa-video-dark.png');

    // ArrowRight switches to audio preview
    await pressKey(send, 'ArrowRight', 'ArrowRight', 39);
    await waitFor(evaluate, '(document.querySelector(".omx-fp-overlay .omx-fp-audio")?.readyState || 0) >= 1', 'audio preview metadata loaded');
    await wait(160);
    const audioDark = await inspectOverlay(evaluate);
    const audioDarkShot = await capturePng(send, screenshotDir, 'slot-preview-qa-audio-dark.png');

    // Escape closes preview and restores focus to image card trigger
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'Escape closes slot preview');
    const focusRestoredToCard = await evaluate('Boolean(document.activeElement?.matches?.("[data-case=\\"mixed\\"] .omx-slot-card-media.is-previewable"))');

    // 2. Click video card directly
    await clickCenter(send, evaluate, '[data-case="mixed"] .omx-slot-card-media.is-previewable', 1);
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay[data-media-type=\\"video\\"]")', 'direct video card click');
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'close direct video preview');

    // 3. Keyboard Enter on audio card opens audio preview
    await evaluate('Array.from(document.querySelectorAll("[data-case=\\"mixed\\"] .omx-slot-card-media.is-previewable")).at(2).focus()');
    await wait(80);
    await pressKey(send, 'Enter', 'Enter', 13, '\r');
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay[data-media-type=\\"audio\\"]")', 'keyboard Enter opens audio preview');
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'close keyboard audio preview');

    // 4. Light theme audio preview
    await evaluate('document.body.removeAttribute("data-ds-dark-theme")');
    await wait(120);
    await clickCenter(send, evaluate, '[data-case="mixed"] .omx-slot-card', 2);
    await waitFor(evaluate, '(document.querySelector(".omx-fp-overlay .omx-fp-audio")?.readyState || 0) >= 1', 'light audio preview ready');
    const audioLight = await inspectOverlay(evaluate);
    const audioLightShot = await capturePng(send, screenshotDir, 'slot-preview-qa-audio-light.png');
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'close light audio preview');
    await evaluate('document.body.setAttribute("data-ds-dark-theme", "true")');

    // 5. Narrow 390px viewport preview (dark theme, image + mixed rail horizontal)
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 740, deviceScaleFactor: 2, mobile: true });
    await wait(200);
    await clickCenter(send, evaluate, '[data-case="mixed"] .omx-slot-card', 0);
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay .omx-fp-image")?.complete', 'narrow preview ready');
    const narrowImage = await inspectOverlay(evaluate);
    const narrowShot = await capturePng(send, screenshotDir, 'slot-preview-qa-narrow.png');
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'close narrow preview');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
    await wait(150);

    // 6. Piled cards (3 cards): synthetic click on collapsed pile expands instead of opening preview
    await evaluate('document.querySelector("[data-case=\\"piled\\"] .omx-slot-card.is-depth-0 .omx-slot-card-media").click()');
    await wait(200);
    const piledCollapsedClick = await evaluate(`(() => ({
      expanded: Boolean(document.querySelector('[data-case="piled"] .omx-slot-group.is-open')),
      overlayOpen: Boolean(document.querySelector('.omx-fp-overlay')),
    }))()`);
    // Second click after expanded opens preview
    await evaluate('document.querySelector("[data-case=\\"piled\\"] .omx-slot-card-media.is-previewable").click()');
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay")', 'expanded piled card opens preview');
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'close piled preview');

    // 7. Nested fullscreen-preview safety: outer editor stays intact & Escape closes ONLY inner overlay
    await evaluate('window.__openOuterEditor()');
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay .omx-fp-composer-dock .omx-slot-card-media.is-previewable")', 'outer editor and pinned slot ready');
    await evaluate(`(() => {
      const ta = document.querySelector('.omx-fp-composer-dock .omx-mv-prompt-textarea');
      ta.textContent = '保留我的修改草稿';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(120);
    await evaluate('document.querySelector(".omx-fp-composer-dock .omx-slot-card-media.is-previewable").click()');
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay--nested")', 'nested slot preview opened');
    const nestedState = await evaluate(`(() => {
      const outer = document.querySelector('.omx-fp-overlay:not(.omx-fp-overlay--nested)');
      const inner = document.querySelector('.omx-fp-overlay--nested');
      return {
        overlayCount: document.querySelectorAll('.omx-fp-overlay').length,
        outerZIndex: outer ? Number(getComputedStyle(outer).zIndex) : 0,
        innerZIndex: inner ? Number(getComputedStyle(inner).zIndex) : 0,
        innerSource: inner?.getAttribute('data-source') || '',
        innerPreviewOnly: inner?.getAttribute('data-preview-only') || '',
        outerTitle: outer?.querySelector('.omx-fp-doc-name')?.textContent || '',
      };
    })()`);
    await pressKey(send, 'Escape', 'Escape', 27);
    await wait(180);
    const afterNestedEscape = await evaluate(`(() => ({
      overlayCount: document.querySelectorAll('.omx-fp-overlay').length,
      nestedOpen: Boolean(document.querySelector('.omx-fp-overlay--nested')),
      outerOpen: Boolean(document.querySelector('.omx-fp-overlay:not(.omx-fp-overlay--nested)')),
      outerTitle: document.querySelector('.omx-fp-overlay .omx-fp-doc-name')?.textContent || '',
      outerDraft: document.querySelector('.omx-fp-composer-dock .omx-mv-prompt-textarea')?.textContent || '',
    }))()`);
    await pressKey(send, 'Escape', 'Escape', 27);
    await waitFor(evaluate, '!document.querySelector(".omx-fp-overlay")', 'close outer editor');

    // 8. Remove button isolation (click + keyboard Enter) must NOT open preview
    const beforeRemoveCount = await evaluate('document.querySelectorAll("[data-case=\\"mixed\\"] .omx-slot-card").length');
    await evaluate('Array.from(document.querySelectorAll("[data-case=\\"mixed\\"] .omx-slot-remove")).at(0).click()');
    await wait(160);
    const afterRemoveClick = await evaluate(`({
      count: document.querySelectorAll('[data-case="mixed"] .omx-slot-card').length,
      overlayOpen: Boolean(document.querySelector('.omx-fp-overlay')),
    })`);
    await evaluate('Array.from(document.querySelectorAll("[data-case=\\"mixed\\"] .omx-slot-remove")).at(0).focus()');
    await wait(80);
    await pressKey(send, 'Enter', 'Enter', 13, '\r');
    await wait(160);
    const afterRemoveEnter = await evaluate(`({
      count: document.querySelectorAll('[data-case="mixed"] .omx-slot-card').length,
      overlayOpen: Boolean(document.querySelector('.omx-fp-overlay')),
    })`);

    const report = {
      task: 'viewer-slot-card-preview',
      issue: '#1650',
      verifiedAt: new Date().toISOString(),
      environment: 'headless-chromium',
      themeSource: built.themeSource,
      themeFiles: built.themeFiles,
      themesTested: ['dark', 'light'],
      narrowViewportTested: '390x740',
      screenshots: [imageDarkShot, videoDarkShot, audioDarkShot, audioLightShot, narrowShot].filter(Boolean),
      scenarios: {
        imageDark,
        videoDark,
        audioDark,
        audioLight,
        narrowImage,
        focusRestoredToCard,
        piledCollapsedClick,
        nestedState,
        afterNestedEscape,
        removeIsolation: {
          beforeRemoveCount,
          afterRemoveClick,
          afterRemoveEnter,
        },
      },
      untestedItems: ['Electron live desktop Dev window manual click after merge sync'],
    };

    if (evidencePath) {
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(report, null, 2)}\n`);
    }
    return report;
  } finally {
    browser?.ws?.close();
    if (browser?.proc && browser.proc.exitCode === null) {
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          try { browser.proc.kill('SIGKILL'); } catch (err) { console.warn?.('[slot-card-preview-qa] sigkill:', err?.message || err); }
          resolveExit();
        }, 3000);
        browser.proc.once('exit', () => { clearTimeout(timer); resolveExit(); });
        try { browser.proc.kill('SIGTERM'); } catch (err) { console.warn?.('[slot-card-preview-qa] sigterm:', err?.message || err); clearTimeout(timer); resolveExit(); }
      });
    }
    server?.close();
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (err) {
      console.warn?.('[slot-card-preview-qa] cleanup tmpDir:', err?.message || err);
    }
  }
}

const isCli = Boolean(process.argv.at(1)) && import.meta.url === pathToFileURL(resolve(process.argv.at(1))).href;
if (isCli) {
  const screenshotDir = process.env.OMX_QA_SHOT_DIR || null;
  const evidencePath = process.env.OMX_QA_EVIDENCE_PATH || join(repoRoot, 'docs/evidence/viewer-slot-card-preview-qa.json');
  runSlotCardPreviewBrowserQa({ screenshotDir, evidencePath })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
