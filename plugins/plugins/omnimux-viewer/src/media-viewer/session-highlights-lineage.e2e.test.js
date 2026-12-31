import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs';
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const pluginsRoot = resolve(repoRoot, 'plugins');
const require = createRequire(join(pluginsRoot, 'plugins/omnimux-viewer/package.json'));
const esbuild = require('esbuild');

const FALLBACK_THEME_CSS = `
:root {
  --dsw-radius-xs: 4px;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
  --dsw-font-family: -apple-system, BlinkMacSystemFont, sans-serif;
}
body {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(245, 247, 250);
  --dsw-alias-bg-layer-3: rgb(235, 238, 242);
  --dsw-alias-bg-module-platform: rgb(238, 242, 247);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.24);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.08);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.14);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.22);
  --dsw-alias-border-selected: rgb(37, 99, 235);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(37, 99, 235, 0.12);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-label-primary-foreground: rgb(255, 255, 255);
  --dsw-alias-brand-primary: rgb(37, 99, 235);
  --dsw-alias-button-primary-fill: rgb(37, 99, 235);
  --dsw-alias-button-primary-hover: rgb(29, 78, 216);
  --dsw-alias-state-error-primary: rgb(236, 19, 19);
  --dsw-alias-state-warn-label: rgb(217, 119, 6);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-alias-bg-module-platform: rgb(28, 30, 36);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.56);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.22);
  --dsw-alias-border-selected: rgb(96, 165, 250);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(59, 130, 246, 0.18);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-label-primary-foreground: rgb(255, 255, 255);
  --dsw-alias-brand-primary: rgb(59, 130, 246);
  --dsw-alias-button-primary-fill: rgb(59, 130, 246);
  --dsw-alias-button-primary-hover: rgb(37, 99, 235);
  --dsw-alias-state-error-primary: rgb(242, 90, 90);
  --dsw-alias-state-warn-label: rgb(245, 158, 11);
}
`;

function loadHostThemeCss() {
  const basePath = join(repoRoot, 'app/deepseek-harness/packages/client/ui-theme/src/styles/base.css');
  const platformPath = join(repoRoot, 'app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css');
  if (existsSync(basePath) && existsSync(platformPath)) {
    return `${readFileSync(basePath, 'utf8')}\n${readFileSync(platformPath, 'utf8')}\n${FALLBACK_THEME_CSS}`;
  }
  return FALLBACK_THEME_CSS;
}

async function buildRealHarnessHtml(tmpDir) {
  const entrySource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ICON_SYMBOLS } from '@deepseek-ai/dsh-client-ui-primitives';
import { MediaViewerTab } from './plugins/omnimux-viewer/src/media-viewer/MediaViewerTab.jsx';
import { getGlobalMediaViewerStore } from './packages/client-shared/src/media-viewer-store.js';
import { scanAndEnhanceTurns } from './plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.ts';

if (!document.getElementById('e2e-dsw-icon-sprite')) {
  const sprite = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  sprite.id = 'e2e-dsw-icon-sprite';
  sprite.setAttribute('aria-hidden', 'true');
  sprite.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;';
  sprite.innerHTML = Object.entries(ICON_SYMBOLS).map(([id, markup]) => {
    const attrs = (markup.match(/^<svg\\s+([^>]*)>/)?.[1] || '').replace(/\\s*xmlns="[^"]*"/g, '');
    const inner = markup.replace(/^<svg[^>]*>/, '').replace(/<\\/svg>\\s*$/, '');
    return '<symbol id="' + id + '" ' + attrs + '>' + inner + '</symbol>';
  }).join('');
  document.body.prepend(sprite);
}

const CATALOG = {
  image: [{
    id: 'seedream-5-0-pro',
    label: 'Seedream 5.0 Pro',
    family: 'bytedance',
    parameters: {
      aspectRatio: { defaultValue: '1:1', options: ['1:1', '3:4', '16:9', '9:16'] },
      resolution: { defaultValue: '2k', options: ['1k', '2k'] },
    },
    channelGroups: [{ id: 'standard', label: '标准版', default: true, pricing: { pointsEstimate: 1, billingMode: 'per_task', discountRate: 1 } }],
    operations: [{ id: 'text_to_image', output: { type: 'image' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
  }],
};

window.fetch = async (url) => {
  const path = String(url);
  if (path === '/omnimux/model-catalog') {
    return new Response(JSON.stringify(CATALOG), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (path === '/omnimux/assets/state') {
    return new Response(JSON.stringify({ assets: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};

function makeSvgUrl(title, w, h, fill) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><rect width="' + w + '" height="' + h + '" fill="' + fill + '"/><text x="50%" y="50%" fill="#ffffff" text-anchor="middle">' + title + '</text></svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

window.__e2eExportedHtml = '';
window.__e2eDownloadFilename = '';
window.__e2eEnsureVisibleCount = 0;
window.__omnimuxWorkbench = {
  ensureConversationVisible: () => {
    window.__e2eEnsureVisibleCount += 1;
    return { collapseCleared: true };
  },
};

const origCreateObjectURL = URL.createObjectURL.bind(URL);
URL.createObjectURL = (blob) => {
  if (blob && typeof blob.text === 'function' && blob.type.includes('text/html')) {
    blob.text().then((txt) => { window.__e2eExportedHtml = txt; });
  }
  return origCreateObjectURL(blob);
};
const origAnchorClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function interceptedClick() {
  if (this.download) {
    window.__e2eDownloadFilename = this.download;
    return;
  }
  return origAnchorClick.call(this);
};

try { window.localStorage.clear(); } catch {}

const portraitUrl = 'https://cdn.example.com/sessions/e2e/portrait-shot-4.png';
const chatDom = document.getElementById('chat');
chatDom.innerHTML = \`
  <div class="flowItem" data-chat-turn="2" data-chat-flow-kind="assistant-step" style="margin-bottom: 420px;">
    <div class="bubble">Earlier Turn 2</div>
  </div>
  <div class="flowItem" data-chat-turn="4" data-chat-flow-kind="tool" data-turn-process-hidden hidden>
    <img src="\${portraitUrl}" />
  </div>
  <div class="flowItem" data-chat-turn="4" data-chat-flow-kind="assistant-step" style="margin-bottom: 420px;">
    <div class="bubble">Portrait Keyframe Shot 4 Ready</div>
  </div>
\`;
// Stub img dimensions cleanly while letting real chat media enhancer register turn 4 item
const chatImg = chatDom.querySelector('img');
chatImg.setAttribute('alt', '竖版咖啡首帧');
scanAndEnhanceTurns(chatDom);

const store = getGlobalMediaViewerStore();
// Replace portrait URL only for visible local raster while keeping public URL for share export check via second item
store.addMedia({
  id: 'e2e_portrait',
  sessionId: 's1',
  timestamp: Date.now() + 2000,
  type: 'image',
  status: 'completed',
  url: makeSvgUrl('9:16 Portrait', 270, 480, '#059669'),
  turn: 4,
  source: 'chat',
  title: '9:16 竖版咖啡桌首帧',
  canonicalKey: 'file:portrait-shot-4.png',
});
store.addMedia({
  id: 'e2e_public_share',
  sessionId: 's1',
  timestamp: Date.now() + 1500,
  type: 'image',
  status: 'completed',
  url: 'https://cdn.example.com/sessions/e2e/public-og-cover.png',
  turn: 2,
  source: 'chat',
  title: '公开分享封面图',
  canonicalKey: 'file:public-og-cover.png',
});
store.addMedia({
  id: 'e2e_video',
  sessionId: 's1',
  timestamp: Date.now() + 1000,
  type: 'video',
  status: 'completed',
  url: 'https://cdn.example.com/sessions/e2e/clip.mp4',
  duration: '00:08',
  turn: 6, // Missing turn in chat DOM -> should trigger locate failure notice
  source: 'chat',
  title: '数字人口播视频',
  lineage: {
    model: 'seedance-2.0-fast',
    operation: 'first_frame',
    aspectRatio: '9:16',
    duration: 8,
    prompt: 'UGC host speaking to camera in soft daylight',
    references: [{ role: 'first_frame', label: '首帧参考', type: 'image', url: makeSvgUrl('Ref', 160, 100, '#2563eb') }],
  },
});
store.addMedia({
  id: 'e2e_local_bare',
  sessionId: 's1',
  timestamp: Date.now(),
  type: 'image',
  status: 'completed',
  url: makeSvgUrl('Local Import', 320, 320, '#475569'),
  title: '本地导入素材',
});
store.addMedia({
  id: 'e2e_broken_img',
  sessionId: 's1',
  timestamp: Date.now() - 500,
  type: 'image',
  status: 'completed',
  url: 'data:image/png;base64,broken_payload',
  title: '破图降级素材',
});
store.setActiveId('e2e_portrait');

window.__e2eSetPreviewCase = ({ kind, caseId, lineLength }) => {
  const brokenMedia = {
    type: kind,
    title: 'Unavailable preview',
    url: 'data:' + (kind === 'image' ? 'image/png' : 'video/mp4') + ';base64,broken_payload' + caseId,
    lineage: { prompt: 'W'.repeat(lineLength) + '\\n第二行素材说明' },
  };
  const existing = store.getSnapshot().mediaList.find((item) => item.id === 'e2e_property_preview');
  if (existing) {
    store.updateMedia(existing.id, brokenMedia);
  } else {
    store.addMedia({ ...brokenMedia, id: 'e2e_property_preview', sessionId: 's1', timestamp: Date.now() + 3000, status: 'completed' });
  }
};

const sessions = {
  list: {
    getSnapshot: () => ({ current: 's1' }),
    subscribe: () => () => {},
  },
  binding: (sid) => {
    if (sid !== 's1') return null;
    return {
      eventSource: {
        subscribe: () => () => {},
        getSnapshot: () => ({
          entries: [
            {
              type: 'event',
              event: {
                type: 'tool/call',
                data: {
                  callId: 'call_p4',
                  name: 'omnimux_image_submit',
                  turn: 4,
                  arguments: JSON.stringify({
                    prompt: 'Vertical 9:16 cafe morning light with token sk-testsecret9999 at /Users/local/dev/out.png',
                    model: 'seedream-5-0-pro',
                    operation: 'image_edit',
                    aspectRatio: '9:16',
                    resolution: '2k',
                    image: makeSvgUrl('CharSheet', 160, 120, '#1d4ed8'),
                  }),
                },
              },
            },
            {
              type: 'event',
              event: {
                type: 'tool/result',
                data: {
                  turn: 4,
                  message: {
                    id: 'msg_4',
                    source: { callId: 'call_p4' },
                    content: [{ type: 'text', text: JSON.stringify({ mode: 'live', url: portraitUrl }) }],
                  },
                },
              },
            },
          ],
        }),
      },
    };
  },
};

createRoot(document.getElementById('rightPane')).render(React.createElement(MediaViewerTab, { sessions }));
window.__e2eReady = true;
`;

  const bundleOut = join(tmpDir, 'highlights-e2e.js');
  await esbuild.build({
    stdin: { contents: entrySource, resolveDir: pluginsRoot, loader: 'jsx' },
    bundle: true,
    plugins: [dshPrimitivesForTest()],
    format: 'iife',
    outfile: bundleOut,
    alias: {
      'dsh-ui-kit/duration-control': join(pluginsRoot, 'packages/dsh-ui-kit/lib/duration-control.js'),
      'dsh-ui-kit/model-brands': join(pluginsRoot, 'packages/dsh-ui-kit/src/model-brands.js'),
      'dsh-ui-kit': join(pluginsRoot, 'packages/dsh-ui-kit/lib/index.js'),
    },
    nodePaths: [
      join(repoRoot, 'node_modules'),
      join(pluginsRoot, 'node_modules'),
      join(pluginsRoot, 'plugins/omnimux-viewer/node_modules'),
      join(pluginsRoot, 'packages/dsh-ui-kit/node_modules'),
    ],
    loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });

  const bundleCode = readFileSync(bundleOut, 'utf8');
  const themeCss = loadHostThemeCss();
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Session Highlights E2E</title>
  <style>
${themeCss}
    html, body { width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family); }
    #shell { display: flex; width: 100%; height: 100%; }
    #chat { width: 340px; height: 100%; overflow-y: auto; padding: 16px; border-right: 1px solid var(--dsw-alias-border-l1); }
    #rightPane { flex: 1; min-width: 0; height: 100%; }
  </style>
</head>
<body data-ds-dark-theme="true">
  <div id="shell">
    <div id="chat"></div>
    <div id="rightPane"></div>
  </div>
  <script>${bundleCode}</script>
</body>
</html>`;
}

async function launchChrome(profileDir) {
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
    '--window-size=1280,820',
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
        const port = Number(readFileSync(portFile, 'utf8').split('\n')[0].trim());
        if (Number.isInteger(port) && port > 0) finish(resolvePort, port);
      } catch {}
    }, 80);
    const deadline = setTimeout(() => finish(rejectPort, new Error(`Chrome startup timeout: ${stderrTail.join('')}`)), 25000);
    proc.stderr.on('data', (chunk) => {
      const s = chunk.toString();
      stderrTail.push(s);
      const m = s.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) finish(resolvePort, Number(m[1]));
    });
    proc.on('error', (err) => finish(rejectPort, err));
  });

  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((item) => item.type === 'page');
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected Chrome page CDP target');
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  let seq = 0;
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== id) return;
      ws.removeEventListener('message', onMsg);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  await send('Runtime.enable');
  await send('Log.enable');
  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
      }
    } catch {}
  });
  const evalPage = async (expression) => {
    const out = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) {
      throw new Error(`Page eval error: ${out.exceptionDetails.text} ${out.exceptionDetails.exception?.description || ''}`);
    }
    return out.result?.value;
  };
  return {
    proc,
    ws,
    pageErrors,
    send,
    evalPage,
  };
}

async function stopChrome(chrome) {
  if (!chrome) return;
  try { chrome.ws?.close(); } catch {}
  const proc = chrome.proc;
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolveExit) => proc.once('exit', resolveExit));
  try { proc.kill('SIGTERM'); } catch {}
  const timer = setTimeout(() => {
    try { proc.kill('SIGKILL'); } catch {}
  }, 3000);
  await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
  clearTimeout(timer);
}

async function startHighlightsHarness(t, launch) {
  const workDir = mkdtempSync(join(tmpdir(), 'omnimux-highlights-e2e-'));
  const html = await buildRealHarnessHtml(workDir);
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  let chrome = null;
  t.after(async () => {
    await stopChrome(chrome);
    try { server.close(); } catch {}
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  chrome = await launch(workDir);
  await chrome.send('Browser.grantPermissions', {
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    origin: `http://127.0.0.1:${port}`,
  });
  await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await chrome.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });

  // Wait for React initial commit and layout effect
  const ready = await chrome.evalPage(`new Promise((res, rej) => {
    const deadline = Date.now() + 10000;
    const tick = () => {
      if (window.__e2eReady === true && document.querySelector('.omx-media-viewer[data-omnimux-image-canvas="true"]')) {
        requestAnimationFrame(() => requestAnimationFrame(() => res(true)));
      } else if (Date.now() > deadline) {
        rej(new Error('Viewer render timeout (10s)'));
      } else {
        setTimeout(tick, 40);
      }
    };
    tick();
  })`).catch((err) => {
    throw new Error(`${err.message}; pageErrors=${JSON.stringify(chrome.pageErrors)}`);
  });
  return { chrome, ready };
}

test('E2E (Real Chromium): Highlights gallery, lineage drawer, View in chat, reuse prompt & sanitized share export', async (t) => {
  const { chrome, ready } = await startHighlightsHarness(t, (workDir) => launchChrome(join(workDir, 'profile')));
  assert.equal(ready, true);
  // 1. Default Canvas mode invariants
  const canvasInit = await chrome.evalPage(`(() => {
    const root = document.querySelector('.omx-media-viewer');
    const stage = document.querySelector('.omx-mv-single-stage');
    return {
      canvasAttr: root?.getAttribute('data-omnimux-image-canvas'),
      hasStage: Boolean(stage),
      maxH: stage?.style?.getPropertyValue('--omnimux-mv-stage-max-h') || '',
      tabButtons: [...document.querySelectorAll('.omx-mv-toolbar__left [role="tab"]')].map((b) => b.textContent),
    };
  })()`);
  assert.equal(canvasInit.canvasAttr, 'true');
  assert.equal(canvasInit.hasStage, true);
  assert.ok(canvasInit.maxH.endsWith('px'));
  assert.equal(canvasInit.tabButtons[0]?.includes('画布'), true);
  assert.equal(canvasInit.tabButtons[1]?.includes('画廊'), true);

  const maybeCaptureShot = async (filename) => {
    const shotsDir = process.env.OMX_E2E_SHOTS_DIR;
    if (!shotsDir) return;
    mkdirSync(shotsDir, { recursive: true });
    const { data } = await chrome.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shotsDir, filename), Buffer.from(data, 'base64'));
  };

  // 2. Switch to Highlights Gallery -> single toolbar, cover framing without button wall or image badge, broken-image fallback
  const galleryMetrics = await chrome.evalPage(`(async () => {
    const tabs = document.querySelectorAll('.omx-mv-toolbar__left [role="tab"]');
    tabs[1].click();
    await new Promise((r) => setTimeout(r, 150));
    const root = document.querySelector('.omx-media-viewer');
    const allCards = document.querySelectorAll('[data-omx-gallery-card]').length;
    const legacyHeader = document.querySelector('.omx-mv-gallery__header');
    const legacyMiniButtons = document.querySelectorAll('.omx-mv-mini-btn').length;
    const exportInToolbar = Boolean(document.querySelector('.omx-mv-toolbar__right [data-omx-export-share="true"]'));
    // Filter to Videos via unified toolbar
    const filterTabs = document.querySelectorAll('.omx-mv-toolbar [data-omx-gallery-filter="true"] [role="tab"]');
    filterTabs[2].click();
    await new Promise((r) => setTimeout(r, 80));
    const videoCards = document.querySelectorAll('[data-omx-gallery-card]').length;
    filterTabs[0].click();
    await new Promise((r) => setTimeout(r, 150));
    const cardImg = document.querySelector('[data-omx-gallery-card="e2e_portrait"] img');
    const stage = document.querySelector('[data-omx-gallery-card="e2e_portrait"] .omx-mv-gallery-card__stage');
    const stageRect = stage.getBoundingClientRect();
    const stageStyle = getComputedStyle(stage);
    const portraitBadge = document.querySelector('[data-omx-gallery-card="e2e_portrait"] .omx-mv-gallery-card__badge');
    const videoOverlayBadge = document.querySelector('[data-omx-gallery-card="e2e_video"] .omx-mv-gallery-card__badge');
    const videoDurationText = document.querySelector('[data-omx-gallery-card="e2e_video"] .omx-mv-gallery-card__meta .omx-mv-gallery-card__duration');
    const brokenFallback = document.querySelector('[data-omx-gallery-card="e2e_broken_img"] [data-omx-gallery-broken="true"]');
    const brokenRawImg = document.querySelector('[data-omx-gallery-card="e2e_broken_img"] img');
    return {
      canvasAttrInGallery: root?.getAttribute('data-omnimux-image-canvas'),
      hasLegacyHeader: Boolean(legacyHeader),
      legacyMiniButtons,
      exportInToolbar,
      filterTabCount: filterTabs.length,
      objectFit: getComputedStyle(cardImg).objectFit,
      stagePadding: stageStyle.paddingTop,
      stageRatio: Number((stageRect.width / stageRect.height).toFixed(2)),
      hasPortraitBadge: Boolean(portraitBadge),
      hasVideoOverlayBadge: Boolean(videoOverlayBadge),
      videoDurationText: videoDurationText?.textContent?.trim() || '',
      hasBrokenFallback: Boolean(brokenFallback),
      hasBrokenRawImg: Boolean(brokenRawImg),
      allCards,
      videoCards,
    };
  })()`);
  assert.equal(galleryMetrics.canvasAttrInGallery, null);
  assert.equal(galleryMetrics.hasLegacyHeader, false);
  assert.equal(galleryMetrics.legacyMiniButtons, 0);
  assert.equal(galleryMetrics.exportInToolbar, true);
  assert.equal(galleryMetrics.filterTabCount, 3);
  assert.equal(galleryMetrics.objectFit, 'cover');
  assert.equal(galleryMetrics.stagePadding, '0px');
  assert.ok(Math.abs(galleryMetrics.stageRatio - 1.6) < 0.08);
  assert.equal(galleryMetrics.hasPortraitBadge, false);
  assert.equal(galleryMetrics.hasVideoOverlayBadge, false);
  assert.equal(galleryMetrics.videoDurationText, '00:08');
  assert.equal(galleryMetrics.hasBrokenFallback, true);
  assert.equal(galleryMetrics.hasBrokenRawImg, false);
  assert.equal(galleryMetrics.allCards, 5);
  assert.equal(galleryMetrics.videoCards, 1);

  // 3. Open Asset Detail Drawer in Dark Wide (verify opaque surface, contain preview, metadata, inline copy & real lineage)
  const drawerOpenMetrics = await chrome.evalPage(`(async () => {
    document.querySelector('[data-omx-lineage-toggle="true"]').click();
    await new Promise((r) => setTimeout(r, 120));
    const copyBtn = document.querySelector('[data-omx-action="copy-prompt"]');
    copyBtn.scrollIntoView({ block: 'center' });
    const rect = copyBtn.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await chrome.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: drawerOpenMetrics.x,
    y: drawerOpenMetrics.y,
  });
  await chrome.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: drawerOpenMetrics.x,
    y: drawerOpenMetrics.y,
    button: 'left',
    clickCount: 1,
  });
  await chrome.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: drawerOpenMetrics.x,
    y: drawerOpenMetrics.y,
    button: 'left',
    clickCount: 1,
  });
  const drawerDark = await chrome.evalPage(`(async () => {
    await new Promise((r) => setTimeout(r, 80));
    const drawer = document.querySelector('[data-omx-lineage-drawer="true"]');
    const cs = getComputedStyle(drawer);
    const previewImg = drawer.querySelector('.omx-mv-lineage-preview > img');
    const copyBtn = drawer.querySelector('[data-omx-action="copy-prompt"]');
    return {
      bg: cs.backgroundColor,
      backdrop: cs.backdropFilter,
      previewObjectFit: previewImg ? getComputedStyle(previewImg).objectFit : '',
      metaValues: [...drawer.querySelectorAll('[data-omx-lineage-meta="true"] dd')].map((d) => d.textContent),
      prompt: drawer.querySelector('[data-omx-lineage-prompt="true"]')?.textContent || '',
      copyLabelAfterClick: copyBtn.textContent?.trim() || '',
      hasReuseBtn: Boolean(drawer.querySelector('[data-omx-action="reuse-prompt"]')),
      hasViewInChatBtn: Boolean(drawer.querySelector('[data-omx-action="view-in-chat"]')),
      hasOpenCanvasBtn: Boolean(drawer.querySelector('[data-omx-action="open-canvas"]')),
      chips: [...drawer.querySelectorAll('.omx-mv-chip')].map((c) => c.textContent),
      refCount: drawer.querySelectorAll('.omx-mv-ref-card').length,
      drawerText: drawer.textContent || '',
    };
  })()`);
  assert.match(drawerDark.bg, /^rgb\(\d+,\s*\d+,\s*\d+\)$/, `Dark drawer bg must be solid opaque rgb(): ${drawerDark.bg}`);
  assert.equal(drawerDark.backdrop, 'none');
  assert.equal(drawerDark.previewObjectFit, 'contain');
  assert.equal(drawerDark.metaValues.includes('270 × 480'), true);
  assert.equal(drawerDark.metaValues.includes('4'), true);
  assert.match(drawerDark.prompt, /Vertical 9:16 cafe morning light/);
  assert.equal(drawerDark.copyLabelAfterClick, '已复制');
  assert.equal(drawerDark.hasReuseBtn, true);
  assert.equal(drawerDark.hasViewInChatBtn, true);
  assert.equal(drawerDark.hasOpenCanvasBtn, true);
  assert.equal(drawerDark.chips.includes('seedream-5-0-pro'), true);
  assert.equal(drawerDark.chips.some((c) => c.startsWith('轮次')), false);
  assert.equal(drawerDark.refCount, 1);
  assert.equal(drawerDark.drawerText.includes('·'), false, 'Lineage drawer must never contain middle dots');
  await maybeCaptureShot('e2e-dark-wide-lineage.png');

  // Verify broken image preview degrades cleanly inside open drawer
  const brokenDrawerCheck = await chrome.evalPage(`(async () => {
    document.querySelector('[data-omx-gallery-card="e2e_broken_img"]').click();
    await new Promise((r) => setTimeout(r, 120));
    const drawer = document.querySelector('[data-omx-lineage-drawer="true"]');
    return {
      hasDrawerBrokenPlaceholder: Boolean(drawer.querySelector('[data-omx-lineage-preview-broken="true"]')),
      hasDrawerRawPreviewImg: Boolean(drawer.querySelector('.omx-mv-lineage-preview > img')),
    };
  })()`);
  assert.equal(brokenDrawerCheck.hasDrawerBrokenPlaceholder, true);
  assert.equal(brokenDrawerCheck.hasDrawerRawPreviewImg, false);
  await maybeCaptureShot('e2e-dark-wide-broken.png');

  // Light theme + Narrow 440px right pane
  await chrome.send('Emulation.setDeviceMetricsOverride', { width: 780, height: 820, deviceScaleFactor: 1, mobile: false });
  const drawerLightNarrow = await chrome.evalPage(`(async () => {
    document.body.removeAttribute('data-ds-dark-theme');
    document.querySelector('[data-omx-gallery-card="e2e_local_bare"]').click();
    await new Promise((r) => setTimeout(r, 120));
    const drawer = document.querySelector('[data-omx-lineage-drawer="true"]');
    const cs = getComputedStyle(drawer);
    const drawerBody = drawer.querySelector('.omx-mv-lineage-drawer__body');
    const grid = document.querySelector('.omx-mv-gallery__grid');
    return {
      bg: cs.backgroundColor,
      backdrop: cs.backdropFilter,
      rootCompact: document.querySelector('.omx-media-viewer')?.getAttribute('data-layout-compact'),
      drawerOverflowX: drawerBody ? drawerBody.scrollWidth > drawerBody.clientWidth : true,
      gridOverflowX: grid ? grid.scrollWidth > grid.clientWidth : true,
      emptyNote: drawer.querySelector('[data-omx-lineage-empty="true"]')?.textContent || '',
      hasMetaList: Boolean(drawer.querySelector('[data-omx-lineage-meta="true"]')),
      hasReuseBtn: Boolean(drawer.querySelector('[data-omx-action="reuse-prompt"]')),
      hasViewInChatBtn: Boolean(drawer.querySelector('[data-omx-action="view-in-chat"]')),
      hasLegacyEmptyPromptBox: Boolean(drawer.querySelector('[data-omx-lineage-prompt="true"]')),
      hasLegacyEmptyRefsBox: Boolean(drawer.querySelector('[data-omx-lineage-refs-empty="true"]')),
    };
  })()`);
  assert.match(drawerLightNarrow.bg, /^rgb\(\d+,\s*\d+,\s*\d+\)$/);
  assert.equal(drawerLightNarrow.backdrop, 'none');
  assert.equal(drawerLightNarrow.rootCompact, 'true');
  assert.equal(drawerLightNarrow.drawerOverflowX, false);
  assert.equal(drawerLightNarrow.gridOverflowX, false);
  assert.equal(drawerLightNarrow.hasMetaList, true);
  assert.equal(drawerLightNarrow.emptyNote, '未记录生成提示词与参数');
  assert.equal(drawerLightNarrow.hasReuseBtn, false);
  assert.equal(drawerLightNarrow.hasViewInChatBtn, false);
  assert.equal(drawerLightNarrow.hasLegacyEmptyPromptBox, false);
  assert.equal(drawerLightNarrow.hasLegacyEmptyRefsBox, false);
  await maybeCaptureShot('e2e-light-narrow-empty.png');

  const escClosed = await chrome.evalPage(`(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    return !document.querySelector('[data-omx-lineage-drawer="true"]');
  })()`);
  assert.equal(escClosed, true);

  await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });

  // 4. Overlay View in Chat success (no toast) vs missing turn failure notice, plus double-click to Canvas
  const locateCheck = await chrome.evalPage(`(async () => {
    document.body.setAttribute('data-ds-dark-theme', 'true');
    const portraitLocateBtn = document.querySelector('[data-omx-gallery-card="e2e_portrait"] [data-omx-card-action="view-in-chat"]');
    portraitLocateBtn.click();
    await new Promise((r) => setTimeout(r, 120));
    const highlighted = document.querySelector('.omx-chat-locate-highlight');
    const errorAfterSuccess = document.querySelector('[data-omx-locate-error="true"]');
    const vidLocateBtn = document.querySelector('[data-omx-gallery-card="e2e_video"] [data-omx-card-action="view-in-chat"]');
    vidLocateBtn.click();
    await new Promise((r) => setTimeout(r, 80));
    const errorNotice = document.querySelector('[data-omx-locate-error="true"]')?.textContent || '';
    const card = document.querySelector('[data-omx-gallery-card="e2e_local_bare"]');
    card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    const openedCanvasOnDblClick = document.querySelector('.omx-media-viewer')?.getAttribute('data-omnimux-image-canvas') === 'true';
    document.querySelectorAll('.omx-mv-toolbar__left [role="tab"]')[1].click();
    await new Promise((r) => setTimeout(r, 80));
    return {
      ensureCount: window.__e2eEnsureVisibleCount,
      highlightedTurn: highlighted?.getAttribute('data-omx-media-turn') || highlighted?.getAttribute('data-chat-turn') || '',
      hasErrorOnSuccess: Boolean(errorAfterSuccess),
      errorNotice,
      openedCanvasOnDblClick,
    };
  })()`);
  assert.equal(locateCheck.ensureCount >= 1, true);
  assert.equal(locateCheck.highlightedTurn, '4');
  assert.equal(locateCheck.hasErrorOnSuccess, false);
  assert.equal(locateCheck.errorNotice, '未在当前对话视图中找到对应消息');
  assert.equal(locateCheck.openedCanvasOnDblClick, true);

  // 5. Reuse Prompt switches back to Canvas & fills Composer + Export Share HTML redacts secrets & deduplicates OG
  const reuseAndShare = await chrome.evalPage(`(async () => {
    document.querySelector('[data-omx-export-share="true"]').click();
    await new Promise((r) => setTimeout(r, 120));
    document.querySelector('[data-omx-gallery-card="e2e_portrait"] [data-omx-card-action="open-lineage"]').click();
    await new Promise((r) => setTimeout(r, 80));
    document.querySelector('[data-omx-action="reuse-prompt"]').click();
    await new Promise((r) => setTimeout(r, 120));
    const textarea = document.querySelector('.omx-mv-prompt-textarea');
    const stage = document.querySelector('.omx-mv-single-stage');
    return {
      inCanvasMode: Boolean(stage),
      maxH: stage?.style?.getPropertyValue('--omnimux-mv-stage-max-h') || '',
      promptValue: textarea?.textContent || '',
      downloadFilename: window.__e2eDownloadFilename,
      exportedHtml: window.__e2eExportedHtml,
    };
  })()`);
  assert.equal(reuseAndShare.inCanvasMode, true);
  assert.ok(reuseAndShare.maxH.endsWith('px'), 'Switching back to canvas must re-attach stage budget CSS vars');
  assert.match(reuseAndShare.promptValue, /Vertical 9:16 cafe morning light/);
  assert.match(reuseAndShare.downloadFilename, /^omnimux-highlights-\d{4}-\d{2}-\d{2}\.html$/);
  assert.equal(reuseAndShare.exportedHtml.includes('sk-testsecret9999'), false);
  assert.equal(reuseAndShare.exportedHtml.includes('/Users/local/dev/out.png'), false);
  assert.equal((reuseAndShare.exportedHtml.match(/property="og:image"/g) || []).length, 1);
  assert.equal(reuseAndShare.exportedHtml.includes('https://cdn.example.com/sessions/e2e/public-og-cover.png'), true);
  assert.equal(reuseAndShare.exportedHtml.includes('<script'), false);
});

test('generated preview errors stay with the affected asset and long prompts fit their drawer (#635, #587)', async (t) => {
  const { chrome, ready } = await startHighlightsHarness(t, (workDir) => launchChrome(join(workDir, 'profile')));
  assert.equal(ready, true);
  // For unavailable image or video URLs over both themes and narrow or wide viewports, the gallery and drawer show a per-asset fallback and the drawer's unbroken prompt stays within its content box.
  const previewCase = fc.record({
    kind: fc.constantFrom('image', 'video'),
    dark: fc.boolean(),
    width: fc.constantFrom(760, 780, 820, 1280),
    lineLength: fc.integer({ min: 80, max: 280 }),
  });
  let caseId = 0;
  await chrome.evalPage(`document.querySelectorAll('.omx-mv-toolbar__left [role="tab"]')[1].click()`);
  await fc.assert(fc.asyncProperty(previewCase, async (scenario) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: scenario.width, height: 820, deviceScaleFactor: 1, mobile: false });
    const metrics = await chrome.evalPage(`(async () => {
      const scenario = ${JSON.stringify({ ...scenario, caseId: ++caseId })};
      const paint = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      const waitForPreview = async (query) => {
        for (let frame = 0; frame < 16; frame++) {
          const area = document.querySelector(query);
          if (area?.querySelector('[data-omx-gallery-broken], [data-omx-lineage-preview-broken]')) return area;
          const media = area?.querySelector('img, video');
          if (media?.error || (media instanceof HTMLImageElement && media.complete)) {
            await paint();
            return document.querySelector(query);
          }
          await paint();
        }
        return document.querySelector(query);
      };
      document.body.toggleAttribute('data-ds-dark-theme', scenario.dark);
      window.__e2eSetPreviewCase(scenario);
      await paint();
      const cardSelector = '[data-omx-gallery-card="e2e_property_preview"]';
      const drawerSelector = '[data-omx-lineage-drawer="true"]';
      document.querySelector(cardSelector).scrollIntoView({ block: 'nearest' });
      const card = await waitForPreview(cardSelector);
      const overlayBadge = card.querySelector('.omx-mv-gallery-card__badge');
      const durationEl = card.querySelector('.omx-mv-gallery-card__meta .omx-mv-gallery-card__duration');
      const cardBroken = Boolean(card.querySelector('[data-omx-gallery-broken="true"]'));
      card.querySelector('[data-omx-card-action="open-lineage"]').click();
      await paint();
      const drawer = await waitForPreview(drawerSelector);
      const drawerBroken = Boolean(drawer.querySelector('[data-omx-lineage-preview-broken="true"]'));
      const prompt = drawer.querySelector('[data-omx-lineage-prompt="true"]');
      const body = drawer.querySelector('.omx-mv-lineage-drawer__body');
      const bodyStyle = getComputedStyle(body);
      const promptRect = prompt.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      const promptFits = promptRect.left >= bodyRect.left + parseFloat(bodyStyle.paddingLeft) - 1
        && promptRect.right <= bodyRect.right - parseFloat(bodyStyle.paddingRight) + 1
        && prompt.scrollWidth <= prompt.clientWidth + 1;
      const other = document.querySelector('[data-omx-gallery-card="e2e_local_bare"]');
      other.click();
      await paint();
      return {
        hasOverlayBadge: Boolean(overlayBadge),
        durationColor: durationEl ? getComputedStyle(durationEl).color : null,
        cardBroken,
        drawerBroken,
        promptFits,
        healthyStillRenders: Boolean(document.querySelector(drawerSelector + ' .omx-mv-lineage-preview > img'))
          && !other.querySelector('[data-omx-gallery-broken="true"]'),
      };
    })()`);
    assert.equal(metrics.cardBroken, true, 'The failed gallery item should show a fallback');
    assert.equal(metrics.drawerBroken, true, 'The failed drawer preview should show a fallback');
    assert.equal(metrics.healthyStillRenders, true, 'Preview failure should leave the next asset intact');
    assert.equal(metrics.promptFits, true, 'Long prompts should fit the drawer content box');
    assert.equal(metrics.hasOverlayBadge, false, 'Video card cover should not carry overlay sticker badges');
    if (scenario.kind === 'video') {
      assert.match(metrics.durationColor, /^rgb\(\d+,\s*\d+,\s*\d+\)$/);
    } else {
      assert.equal(metrics.durationColor, null);
    }
  }), {
    seed: 635,
    numRuns: 8,
    examples: [
      [{ kind: 'image', dark: true, width: 1280, lineLength: 80 }],
      [{ kind: 'video', dark: true, width: 780, lineLength: 280 }],
      [{ kind: 'image', dark: false, width: 760, lineLength: 280 }],
    ],
  });
});
