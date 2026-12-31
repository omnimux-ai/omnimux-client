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
  --dsw-specific-menu: rgba(252, 253, 254, 0.7);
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
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-card-fill: rgb(33, 33, 35);
  --dsw-alias-card-fill-hover: rgb(41, 41, 41);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-specific-menu: rgba(48, 49, 54, 0.64);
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

async function buildBundleHtml(tmpDir) {
  const entrySource = `
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { FullscreenImagePreview } from './plugins/omnimux-viewer/src/media-viewer/FullscreenImagePreview.jsx';
import { MediaViewerComposer } from './plugins/omnimux-viewer/src/media-viewer/MediaViewerComposer.jsx';
import { MediaSlotGroup } from './plugins/omnimux-viewer/src/media-viewer/MediaSlotGroup.jsx';
import { SlotPromptEditor } from './plugins/omnimux-viewer/src/media-viewer/SlotPromptEditor.jsx';
import {
  buildSlotReferenceCandidates,
  compileSlotPromptForSubmit,
  syncPromptRefsOnSlotChange,
} from './plugins/omnimux-viewer/src/media-viewer/prompt-token-compiler.js';
import { ensureAccentTokens } from './packages/dsh-ui-kit/src/theme/accent.ts';
import { injectMediaViewerStyles } from './plugins/omnimux-viewer/src/media-viewer/styles.js';

ensureAccentTokens();
injectMediaViewerStyles();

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
  if (String(url).includes('/omnimux/model-catalog')) {
    return new Response(JSON.stringify(mockCatalog), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('{}', { status: 404 });
};

function makePng(bg, accent, label) {
  const c = document.createElement('canvas');
  c.width = 240;
  c.height = 180;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 240, 180);
  g.addColorStop(0, bg);
  g.addColorStop(1, accent);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 240, 180);
  ctx.fillStyle = '#f4d5c6';
  ctx.beginPath();
  ctx.arc(120, 82, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 16px sans-serif';
  ctx.fillText(label, 14, 28);
  return c.toDataURL('image/png');
}

const PNG_1 = makePng('#6b8ca8', '#33485c', 'Scene A');
const PNG_2 = makePng('#c79680', '#704d43', 'Role B');

const IMG_SLOT = { key: 'image:ref:ref', type: 'image', role: 'reference', max: 4, durationMax: null, allowedMimes: [], label: '参考图' };
const VID_SLOT = { key: 'video:ref:ref', type: 'video', role: 'reference', max: 2, durationMax: null, allowedMimes: [], label: '参考视频' };
const AUD_SLOT = { key: 'audio:ref:ref', type: 'audio', role: 'reference', max: 2, durationMax: null, allowedMimes: [], label: '配音' };

const store = getGlobalMediaViewerStore();
store.registerFullscreenHost();
window.__viewerStore = store;
window.__submissions = [];

function App() {
  const [imgItems, setImgItems] = useState([
    { id: 'img-1', name: '氛围场景.png', type: 'image/png', url: PNG_1 },
  ]);
  const [vidItems, setVidItems] = useState([]);
  const [audItems, setAudItems] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [qaMode, setQaMode] = useState('standalone');
  const [composerNonce, setComposerNonce] = useState(0);
  const promptRef = useRef('');
  promptRef.current = prompt;

  const shownSlots = [IMG_SLOT, VID_SLOT, AUD_SLOT];
  const buckets = {
    [IMG_SLOT.key]: imgItems,
    [VID_SLOT.key]: vidItems,
    [AUD_SLOT.key]: audItems,
  };
  const bucketKey = useCallback((slot) => slot.key, []);
  const slotReferences = useMemo(
    () => buildSlotReferenceCandidates({ shownSlots, buckets, bucketKey }),
    [imgItems, vidItems, audItems],
  );
  const prevRefsRef = useRef(slotReferences);
  useEffect(() => {
    const prev = prevRefsRef.current;
    prevRefsRef.current = slotReferences;
    if (prev === slotReferences) return;
    const synced = syncPromptRefsOnSlotChange(promptRef.current, prev, slotReferences);
    if (synced !== promptRef.current) {
      promptRef.current = synced;
      setPrompt(synced);
    }
  }, [slotReferences]);

  const handleSubmit = useCallback(() => {
    const compiled = compileSlotPromptForSubmit(promptRef.current.trim(), slotReferences);
    window.__submissions.push({ raw: promptRef.current.trim(), prompt: compiled });
  }, [slotReferences]);

  useEffect(() => {
    window.__qaApi = {
      addImg2: () => setImgItems((prev) => prev.length >= 2 ? prev : [...prev, { id: 'img-2', name: '角色三视图.png', type: 'image/png', url: PNG_2 }]),
      removeImg2: () => setImgItems((prev) => prev.filter((item) => item.id !== 'img-2')),
      setMixed: () => {
        setImgItems([{ id: 'img-1', name: '氛围场景.png', type: 'image/png', url: PNG_1 }]);
        setVidItems([{ id: 'vid-1', name: '运镜参考.mp4', type: 'video/mp4', url: 'https://example.test/cam.mp4', posterUrl: PNG_2 }]);
        setAudItems([{ id: 'aud-1', name: '口播配音.wav', type: 'audio/wav', url: 'https://example.test/voice.wav' }]);
      },
      setHashPair: () => {
        setImgItems([
          { id: 'hash-1', name: 'ce98c9ff18bd269dbb91f19e0081447c.png', type: 'image/png', url: PNG_1 },
          { id: 'img-2', name: 'image.png', type: 'image/png', url: PNG_2 },
        ]);
        setVidItems([]);
        setAudItems([]);
      },
      setPrompt: (text) => {
        promptRef.current = text;
        setPrompt(text);
      },
      getPrompt: () => promptRef.current,
      submit: handleSubmit,
      openFullscreen: () => {
        store.openFullscreenPreview({
          item: { id: 'fp-1', url: PNG_1, type: 'image', mime: 'image/png', title: '全屏底图.png' },
          source: 'viewer',
          sessionId: 'sess-at',
        });
      },
      closeFullscreen: () => {
        store.closeFullscreenPreview();
      },
      showComposer: () => {
        store.closeFullscreenPreview();
        setQaMode('composer');
        setComposerNonce((n) => n + 1);
      },
      seedComposerTwoImages: () => {
        const root = document.querySelector('.qa-real-composer .omx-mv-composer-root');
        if (!root) return false;
        const bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes.set([bin.charCodeAt(i)], i);
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'ce98c9ff18bd269dbb91f19e0081447c.png', { type: 'image/png' }));
        dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
        const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        root.dispatchEvent(ev);
        return true;
      },
    };
    window.__qaReady = true;
  }, [handleSubmit]);

  return (
    <div className="qa-wrap">
      <div className="qa-label">图像生成输入框 @ 引用自动适配</div>
      {qaMode === 'composer' ? (
        <div className="qa-real-composer">
          <MediaViewerComposer
            key={composerNonce}
            initialMode="image"
            onDirectSubmit={(payload) => window.__submissions.push(payload)}
            t={(k) => k}
          />
        </div>
      ) : (
        <div className="omx-mv-composer-root qa-composer">
          <div className="omx-mv-prompt-row">
            <div className="omx-slot-row">
              <MediaSlotGroup slot={IMG_SLOT} items={imgItems} onChange={setImgItems} />
              <MediaSlotGroup slot={VID_SLOT} items={vidItems} onChange={setVidItems} />
              <MediaSlotGroup slot={AUD_SLOT} items={audItems} onChange={setAudItems} />
            </div>
            <div className="omx-mv-prompt-box">
              <SlotPromptEditor
                className="omx-mv-prompt-textarea"
                value={prompt}
                onChange={(val) => { promptRef.current = val; setPrompt(val); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder="描述要生成或修改的画面内容"
                slotReferences={slotReferences}
              />
            </div>
          </div>
          <div className="omx-mv-toolbar-bar">
            <div className="omx-mv-toolbar-left" />
            <div className="omx-mv-toolbar-right">
              <button type="button" className="omx-send-cta-btn" aria-label="生成" onClick={handleSubmit} disabled={!prompt.trim()}>↑</button>
            </div>
          </div>
        </div>
      )}
      <FullscreenImagePreview t={(k) => k} />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
`;

  const bundleOut = join(tmpDir, 'prompt-at-ref-qa.js');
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
  <title>Prompt @ Ref QA</title>
  <style>
${theme.css}
    /* Hostile cross-plugin collision simulation matching omnimux-bots global rule */
    .omx-mention-popover {
      position: fixed;
      z-index: 980;
      top: 320px;
      left: 24px;
      width: 280px;
      display: grid;
      gap: 2px;
      overflow-x: hidden;
      padding: 6px;
    }
    html, body {
      margin: 0; padding: 0; box-sizing: border-box;
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
      font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    }
    .qa-wrap, .qa-wrap * { box-sizing: border-box; }
    .qa-wrap {
      padding: 260px 16px 36px;
      max-width: 720px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .qa-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
    .qa-composer {
      position: relative !important;
      inset: auto !important;
      left: auto !important;
      bottom: auto !important;
      transform: none !important;
      width: 100% !important;
      max-width: 100% !important;
      padding: 14px;
      border-radius: 20px;
      border: 1px solid var(--dsw-alias-border-l2);
      background: var(--dsw-alias-bg-layer-1);
      display: flex;
      flex-direction: column;
      gap: 10px;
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
        console.warn?.('[prompt-at-ref-qa] read DevToolsActivePort:', err?.message || err);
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
  await wait(100);
}

async function capturePng(send, dir, filename) {
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const target = join(dir, filename);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(target, Buffer.from(data, 'base64'));
  return filename;
}

async function snapshotTokens(evaluate, selector = '.qa-composer .omx-mv-prompt-textarea') {
  return evaluate(`(() => {
    const ed = document.querySelector(${JSON.stringify(selector)});
    const tokens = Array.from(ed.querySelectorAll('.omx-prompt-token')).map((el) => ({
      kind: el.getAttribute('data-token-kind'),
      label: el.querySelector('.omx-prompt-token__label')?.textContent || '',
      materialType: el.getAttribute('data-material-type'),
      hasImgThumb: Boolean(el.querySelector('img.omx-prompt-token__thumb')),
      hasIcon: Boolean(el.querySelector('svg.omx-prompt-token__icon')),
    }));
    return {
      text: ed.textContent || '',
      tokenCount: tokens.length,
      tokens,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  })()`);
}

export async function runPromptAtRefBrowserQa({ screenshotDir = null, evidencePath = null } = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omx-prompt-at-ref-qa-'));
  let server;
  let browser;
  try {
    const built = await buildBundleHtml(tmpDir);
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(built.html);
    });
    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const url = `http://127.0.0.1:${server.address().port}/`;

    browser = await launchChrome(join(tmpDir, 'profile'), 960, 620);
    const { send, evaluate } = browser;
    await send('Emulation.setDeviceMetricsOverride', { width: 960, height: 620, deviceScaleFactor: 2, mobile: false });
    await send('Page.navigate', { url });
    await waitFor(evaluate, 'window.__qaReady === true', 'QA ready', 15000);

    // 1. Paste auto-adaptation with 1 image filled
    await evaluate(`(() => {
      const ed = document.querySelector('.qa-composer .omx-mv-prompt-textarea');
      ed.focus();
      const range = document.createRange();
      range.selectNodeContents(ed);
      range.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const ev = new Event('paste', { bubbles: true, cancelable: true });
      ev.clipboardData = { files: [], getData: (type) => type === 'text/plain' ? '以 @Image1 为底，融合 @Image2，保留【构图】' : '' };
      ed.dispatchEvent(ev);
    })()`);
    await wait(160);
    const pasteOneImage = await snapshotTokens(evaluate);

    // 2. Add 2nd image -> @Image2 dynamically promotes to 图片 2
    await evaluate('window.__qaApi.addImg2()');
    await wait(160);
    const afterAddImg2 = await snapshotTokens(evaluate);

    // 3. Remove 2nd image -> @Image2 demotes back to plain text
    await evaluate('window.__qaApi.removeImg2()');
    await wait(160);
    const afterRemoveImg2 = await snapshotTokens(evaluate);

    // 4. Multi-modality (@素材1 / @Video1 / @音频1 + unmatched @Image9)
    await evaluate(`window.__qaApi.setMixed(); window.__qaApi.setPrompt('参考 @素材1，动作 @Video1，配音 @音频1，保留【分节标题】与 @Image9。');`);
    await wait(200);
    const mixedPills = await snapshotTokens(evaluate);
    const pillsDarkMentionOpen = await evaluate('Boolean(document.querySelector(".omx-mv-mention-popover"))');
    const pillsDarkShot = await capturePng(send, screenshotDir, 'prompt-at-ref-qa-pills-dark.png');

    // Submit compilation check
    await evaluate('window.__qaApi.submit()');
    const submittedMixed = await evaluate('window.__submissions.at(-1)');

    // 5. Email non-trigger check
    await evaluate(`(() => {
      window.__qaApi.setPrompt('');
      const ed = document.querySelector('.qa-composer .omx-mv-prompt-textarea');
      ed.focus();
    })()`);
    await wait(80);
    await send('Input.insertText', { text: 'user@image1.com ' });
    await wait(120);
    const emailPopoverOpen = await evaluate('Boolean(document.querySelector(".omx-mv-mention-popover"))');

    const measurePopover = () => evaluate(`(async () => {
      const pop = document.querySelector('.omx-mv-mention-popover');
      if (pop && typeof pop.getAnimations === 'function') {
        const anims = pop.getAnimations();
        if (anims.length > 0) {
          await Promise.race([
            Promise.allSettled(anims.map((a) => a.finished)),
            new Promise((r) => setTimeout(r, 400)),
          ]);
        }
      }
      const ed = document.querySelector('.qa-composer .omx-mv-prompt-textarea');
      const cs = getComputedStyle(pop);
      const parseAlpha = (bg) => {
        const s = String(bg || '').trim().toLowerCase();
        if (!s || s === 'transparent') return 0;
        const legacy = s.match(/^rgba?\\([^,]+,[^,]+,[^,]+,\\s*([^)]+)\\)$/);
        if (legacy) return Number.parseFloat(legacy[1]);
        const modern = s.match(/\\/\\s*([^\\s)]+)\\)$/);
        if (modern) return modern[1].endsWith('%') ? Number.parseFloat(modern[1]) / 100 : Number.parseFloat(modern[1]);
        return /^rgb\\(/.test(s) ? 1 : 0;
      };
      const popRect = pop.getBoundingClientRect();
      const edRect = ed.getBoundingClientRect();
      const sel = window.getSelection();
      let anchorTop = edRect.top;
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0);
        const cr = (typeof r.getClientRects === 'function' ? r.getClientRects()[0] : null) || r.getBoundingClientRect();
        if (cr && (cr.width > 0 || cr.height > 0)) anchorTop = cr.top;
      }
      const options = Array.from(pop.querySelectorAll('[role="option"]'));
      const optionHeights = options.map((el) => Math.round(el.getBoundingClientRect().height));
      const metaTexts = options.map((el) => el.querySelector('.omx-mv-mention-item__meta')?.textContent || '');
      const roleLabels = options.map((el) => el.querySelector('.omx-mv-mention-item__role')?.textContent || '');
      const thumbEl = pop.querySelector('img.omx-mv-mention-item__thumb');
      const thumbRect = thumbEl ? thumbEl.getBoundingClientRect() : null;
      const activeDesc = ed.getAttribute('aria-activedescendant') || '';
      return {
        zIndex: Number(cs.zIndex),
        backdropFilter: cs.backdropFilter,
        backgroundColor: cs.backgroundColor,
        backgroundAlpha: parseAlpha(cs.backgroundColor),
        opacity: Number.parseFloat(cs.opacity),
        display: cs.display,
        placement: pop.getAttribute('data-placement') || '',
        gapPx: Math.round(anchorTop - popRect.bottom),
        optionCount: options.length,
        optionHeights,
        metaTexts,
        roleLabels,
        thumbWidth: thumbRect ? Math.round(thumbRect.width) : 0,
        thumbHeight: thumbRect ? Math.round(thumbRect.height) : 0,
        hasMiddleDot: (pop.textContent || '').includes('·'),
        ariaLinked: Boolean(
          ed.getAttribute('aria-controls') === pop.id
          && ed.getAttribute('aria-expanded') === 'true'
          && activeDesc
          && document.getElementById(activeDesc)?.getAttribute('aria-selected') === 'true'
        ),
        activeOptionId: activeDesc,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    })()`);

    // 6. @ Mention popover open, filter, Home/End navigation, keyboard select (no submit), atomic Backspace
    await send('Input.insertText', { text: '@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover")', '@ mention popover open');
    const popoverDark = await measurePopover();
    const popoverDarkShot = await capturePng(send, screenshotDir, 'prompt-at-ref-qa-popover-dark.png');

    // Home / End keyboard navigation check
    await pressKey(send, 'End', 'End', 35);
    const activeAfterEnd = await evaluate('document.querySelector(".qa-composer .omx-mv-prompt-textarea").getAttribute("aria-activedescendant") || ""');
    await pressKey(send, 'Home', 'Home', 36);
    const activeAfterHome = await evaluate('document.querySelector(".qa-composer .omx-mv-prompt-textarea").getAttribute("aria-activedescendant") || ""');

    // Filter with alias 'video1'
    await send('Input.insertText', { text: 'video1' });
    await wait(120);
    const filteredCount = await evaluate('document.querySelectorAll(".omx-mv-mention-popover [role=\\"option\\"]").length');
    const submissionsBeforeSelect = await evaluate('window.__submissions.length');
    await pressKey(send, 'Enter', 'Enter', 13, '\r');
    await wait(140);
    const afterMentionSelect = await evaluate(`(() => ({
      popoverOpen: Boolean(document.querySelector('.omx-mv-mention-popover')),
      submissionsLen: window.__submissions.length,
      tokenCount: document.querySelectorAll('.qa-composer .omx-prompt-token').length,
      lastTokenLabel: Array.from(document.querySelectorAll('.qa-composer .omx-prompt-token__label')).at(-1)?.textContent || '',
      rawPrompt: window.__qaApi.getPrompt(),
    }))()`);

    // Delete trailing space + atomic Backspace removes entire pill
    await pressKey(send, 'Backspace', 'Backspace', 8);
    await pressKey(send, 'Backspace', 'Backspace', 8);
    await wait(120);
    const afterAtomicBackspace = await evaluate('document.querySelectorAll(".qa-composer .omx-prompt-token").length');

    // 7. Light theme popover screenshot + opacity check
    await evaluate('document.body.removeAttribute("data-ds-dark-theme")');
    await wait(100);
    await evaluate('document.querySelector(".qa-composer .omx-mv-prompt-textarea").focus()');
    await send('Input.insertText', { text: ' @' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover")', 'light popover open');
    const popoverLight = await measurePopover();
    const popoverLightShot = await capturePng(send, screenshotDir, 'prompt-at-ref-qa-popover-light.png');
    await pressKey(send, 'Escape', 'Escape', 27);
    await evaluate('document.body.setAttribute("data-ds-dark-theme", "true")');

    // 7b. Hash filename suppression at rest & reveal on matching query
    await evaluate(`window.__qaApi.setHashPair(); window.__qaApi.setPrompt('');`);
    await wait(120);
    await evaluate('document.querySelector(".qa-composer .omx-mv-prompt-textarea").focus()');
    await send('Input.insertText', { text: '@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover")', 'hash pair popover open');
    const hashAtRest = await measurePopover();
    const hashDarkShot = await capturePng(send, screenshotDir, 'prompt-at-ref-qa-hash-dark.png');
    await send('Input.insertText', { text: 'ce98' });
    await wait(120);
    const hashOnSearch = await measurePopover();
    await pressKey(send, 'Escape', 'Escape', 27);

    // 8. Narrow 390px viewport screenshot (mixed pills + open popover)
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 640, deviceScaleFactor: 2, mobile: true });
    await evaluate(`window.__qaApi.setMixed(); window.__qaApi.setPrompt('参考 @素材1，动作 @Video1，配音 @音频1。');`);
    await wait(160);
    const narrowState = await snapshotTokens(evaluate);
    const narrowShot = await capturePng(send, screenshotDir, 'prompt-at-ref-qa-narrow.png');
    await evaluate(`(() => {
      const ed = document.querySelector('.qa-composer .omx-mv-prompt-textarea');
      ed.focus();
      const range = document.createRange();
      range.selectNodeContents(ed);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    })()`);
    await send('Input.insertText', { text: ' @' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover")', 'narrow popover open');
    const narrowPopover = await measurePopover();
    const narrowPopoverShot = await capturePng(send, screenshotDir, 'prompt-at-ref-qa-narrow-popover.png');
    await pressKey(send, 'Escape', 'Escape', 27);

    // 9. Fullscreen preview Escape isolation: Escape closes ONLY mention popover, keeping fullscreen open
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
    await wait(120);
    await evaluate('window.__qaApi.openFullscreen()');
    await waitFor(evaluate, 'document.querySelector(".omx-fp-overlay .omx-fp-composer-dock .omx-mv-prompt-textarea")', 'fullscreen composer ready');
    await wait(200);
    await evaluate('document.querySelector(".omx-fp-overlay .omx-fp-composer-dock .omx-mv-prompt-textarea").focus()');
    await wait(80);
    await send('Input.insertText', { text: '@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover")', 'fullscreen mention popover open');
    const fpPopZ = await evaluate('Number(getComputedStyle(document.querySelector(".omx-mv-mention-popover")).zIndex)');
    const fpOverlayZ = await evaluate('Number(getComputedStyle(document.querySelector(".omx-fp-overlay")).zIndex)');
    await pressKey(send, 'Escape', 'Escape', 27);
    await wait(160);
    const afterFpMentionEscape = await evaluate(`({
      mentionOpen: Boolean(document.querySelector('.omx-mv-mention-popover')),
      fullscreenOpen: Boolean(document.querySelector('.omx-fp-overlay')),
    })`);

    const inspectCaret = (selector) => evaluate(`(() => {
      const ed = document.querySelector(${JSON.stringify(selector)});
      if (!ed) return null;
      const sel = window.getSelection();
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const clientRects = range ? Array.from(range.getClientRects()).map((r) => ({
        left: Math.round(r.left),
        top: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      })) : [];
      const firstRect = clientRects.at(0) || null;
      const tokens = Array.from(ed.querySelectorAll('.omx-prompt-token')).map((t) => {
        const b = t.getBoundingClientRect();
        return {
          raw: t.getAttribute('data-raw') || '',
          label: t.querySelector('.omx-prompt-token__label')?.textContent || '',
          left: Math.round(b.left),
          right: Math.round(b.right),
        };
      });
      const children = Array.from(ed.childNodes).map((n) => (
        n.nodeType === 3 ? '#text(' + JSON.stringify(n.nodeValue) + ')' : '<' + n.tagName + '>'
      ));
      let rawText = '';
      for (const n of Array.from(ed.childNodes)) {
        if (n.nodeType === 3) rawText += n.nodeValue || '';
        else if (n.nodeType === 1 && n.classList.contains('omx-prompt-token')) rawText += n.getAttribute('data-raw') || '';
        else if (n.nodeType === 1 && n.tagName === 'BR') rawText += '\\n';
      }
      const lastToken = tokens.at(-1) || null;
      return {
        focused: document.activeElement === ed,
        inEditor: Boolean(range && ed.contains(range.startContainer)),
        startNode: range
          ? (range.startContainer.nodeType === 3
            ? '#text(' + JSON.stringify(range.startContainer.nodeValue) + ')'
            : range.startContainer.tagName)
          : null,
        startOffset: range ? range.startOffset : null,
        collapsed: range ? range.collapsed : null,
        clientRectsCount: clientRects.length,
        caretLeft: firstRect ? firstRect.left : null,
        lastTokenRight: lastToken ? lastToken.right : null,
        tokenCount: tokens.length,
        hasEmptyTextChild: Array.from(ed.childNodes).some((n) => n.nodeType === 3 && !(n.nodeValue || '').length),
        children,
        textContent: ed.textContent || '',
        rawText,
        popoverOpen: Boolean(document.querySelector('.omx-mv-mention-popover')),
      };
    })()`);

    const clickElement = async (selector) => {
      const point = await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!point) throw new Error(`Element not found for click: ${selector}`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await wait(120);
    };

    // 9b. Fullscreen preview composer caret check (pinnedPreviewAsset active)
    const fpEditorSel = '.omx-fp-overlay .omx-fp-composer-dock .omx-mv-prompt-textarea';
    await waitFor(evaluate, 'document.querySelectorAll(".omx-fp-overlay .omx-slot-card").length >= 1', 'fullscreen pinned slot ready');
    await clickElement(fpEditorSel);
    // Clear the literal '@' left behind by Step 9's Escape check before selecting a candidate.
    await pressKey(send, 'Backspace', 'Backspace', 8);
    await wait(80);
    await send('Input.insertText', { text: '@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover [role=\\"option\\"]")', 'fullscreen mention option ready');
    await clickElement('.omx-mv-mention-popover [role="option"]');
    await wait(180);
    const fullscreenAfterSelect = await inspectCaret(fpEditorSel);
    await send('Input.insertText', { text: '加柔光' });
    await wait(140);
    const fullscreenAfterType = await inspectCaret(fpEditorSel);

    // 10. Real MediaViewerComposer (no saved annotations, 2 seeded images) caret regression
    const resetRealComposer = async () => {
      await evaluate('window.__qaApi.showComposer()');
      await waitFor(evaluate, 'document.querySelector(".qa-real-composer .omx-mv-prompt-textarea")', 'real composer ready');
      await wait(240);
      await evaluate('window.__qaApi.seedComposerTwoImages()');
      await waitFor(evaluate, 'document.querySelectorAll(".qa-real-composer .omx-slot-card").length >= 2', 'real composer two slots ready');
      await wait(160);
    };
    const composerEdSel = '.qa-real-composer .omx-mv-prompt-textarea';

    // 10a. Empty -> @ -> click option 0 -> type 穿着白裙子
    await resetRealComposer();
    await clickElement(composerEdSel);
    await send('Input.insertText', { text: '@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover [role=\\"option\\"]")', 'composer mention option ready');
    await clickElement('.omx-mv-mention-popover [role="option"]');
    await wait(200);
    const clickAfterSelect = await inspectCaret(composerEdSel);
    const caretAfterClickShot = await capturePng(send, screenshotDir, 'viewer-mention-caret-after-click.png');
    await send('Input.insertText', { text: '穿着白裙子' });
    await wait(160);
    const clickAfterType = await inspectCaret(composerEdSel);
    const caretAfterTypeShot = await capturePng(send, screenshotDir, 'viewer-mention-caret-after-type.png');

    // 10b. Existing text "请把@" -> Enter -> type 换成红色
    await resetRealComposer();
    await clickElement(composerEdSel);
    await send('Input.insertText', { text: '请把@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover [role=\\"option\\"]")', 'composer text+@ option ready');
    await pressKey(send, 'Enter', 'Enter', 13, '\r');
    await wait(200);
    const textAtAfterSelect = await inspectCaret(composerEdSel);
    await send('Input.insertText', { text: '换成红色' });
    await wait(160);
    const textAtAfterType = await inspectCaret(composerEdSel);

    // 10c. Plain text trailing space -> type next word
    await resetRealComposer();
    await clickElement(composerEdSel);
    await send('Input.insertText', { text: 'hello' });
    await pressKey(send, ' ', 'Space', 32, ' ');
    await wait(160);
    const trailingAfterSpace = await inspectCaret(composerEdSel);
    await send('Input.insertText', { text: 'world' });
    await wait(160);
    const trailingAfterWorld = await inspectCaret(composerEdSel);

    // 10d. Atomic Backspace after @ selection in real MediaViewerComposer
    await resetRealComposer();
    await clickElement(composerEdSel);
    await send('Input.insertText', { text: '@' });
    await waitFor(evaluate, 'document.querySelector(".omx-mv-mention-popover [role=\\"option\\"]")', 'composer backspace option ready');
    await clickElement('.omx-mv-mention-popover [role="option"]');
    await wait(160);
    await pressKey(send, 'Backspace', 'Backspace', 8);
    await wait(140);
    const afterFirstBackspace = await inspectCaret(composerEdSel);
    await pressKey(send, 'Backspace', 'Backspace', 8);
    await wait(140);
    const afterSecondBackspace = await inspectCaret(composerEdSel);

    const report = {
      task: 'viewer-mention-caret-fix',
      issue: '#1740',
      verifiedAt: new Date().toISOString(),
      environment: 'headless-chromium',
      themeSource: built.themeSource,
      themeFiles: built.themeFiles,
      themesTested: ['dark', 'light'],
      narrowViewportTested: '390x640',
      screenshots: [
        pillsDarkShot,
        popoverDarkShot,
        popoverLightShot,
        hashDarkShot,
        narrowShot,
        narrowPopoverShot,
        caretAfterClickShot,
        caretAfterTypeShot,
      ].filter(Boolean),
      scenarios: {
        pasteOneImage,
        afterAddImg2,
        afterRemoveImg2,
        mixedPills,
        pillsDarkMentionOpen,
        submittedMixed,
        emailPopoverOpen,
        popoverDark,
        popoverLight,
        homeEndNavigation: {
          initial: popoverDark.activeOptionId,
          afterEnd: activeAfterEnd,
          afterHome: activeAfterHome,
        },
        hashFilenameSuppression: {
          atRest: hashAtRest,
          onSearch: hashOnSearch,
        },
        filteredCount,
        submissionsBeforeSelect,
        afterMentionSelect,
        afterAtomicBackspace,
        narrowState,
        narrowPopover,
        fullscreenEscapeIsolation: {
          fpPopZ,
          fpOverlayZ,
          afterFpMentionEscape,
        },
        composerCaret: {
          clickSelectAndType: {
            afterSelect: clickAfterSelect,
            afterType: clickAfterType,
          },
          textThenAtEnter: {
            afterSelect: textAtAfterSelect,
            afterType: textAtAfterType,
          },
          trailingSpace: {
            afterSpace: trailingAfterSpace,
            afterWorld: trailingAfterWorld,
          },
          atomicBackspace: {
            afterFirstBackspace,
            afterSecondBackspace,
          },
          fullscreenPreview: {
            afterSelect: fullscreenAfterSelect,
            afterType: fullscreenAfterType,
          },
        },
      },
      untestedItems: ['Electron live desktop Dev window manual typing after merge sync'],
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
          try { browser.proc.kill('SIGKILL'); } catch (err) { console.warn?.('[prompt-at-ref-qa] sigkill:', err?.message || err); }
          resolveExit();
        }, 3000);
        browser.proc.once('exit', () => { clearTimeout(timer); resolveExit(); });
        try { browser.proc.kill('SIGTERM'); } catch (err) { console.warn?.('[prompt-at-ref-qa] sigterm:', err?.message || err); clearTimeout(timer); resolveExit(); }
      });
    }
    server?.close();
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (err) {
      console.warn?.('[prompt-at-ref-qa] cleanup tmpDir:', err?.message || err);
    }
  }
}

const isCli = Boolean(process.argv.at(1)) && import.meta.url === pathToFileURL(resolve(process.argv.at(1))).href;
if (isCli) {
  const screenshotDir = process.env.OMX_QA_SHOT_DIR || null;
  const evidencePath = process.env.OMX_QA_EVIDENCE_PATH || join(repoRoot, 'docs/evidence/viewer-prompt-at-ref-qa.json');
  runPromptAtRefBrowserQa({ screenshotDir, evidencePath })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
