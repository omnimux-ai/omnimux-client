import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs';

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
import { MediaViewerTab } from './plugins/omnimux-viewer/src/media-viewer/MediaViewerTab.jsx';
import { getGlobalMediaViewerStore } from './plugins/omnimux/src/client/media-viewer/media-viewer-store.js';
import { scanAndEnhanceTurns } from './plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.ts';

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
store.setActiveId('e2e_portrait');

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
    format: 'iife',
    outfile: bundleOut,
    alias: {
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
    * { box-sizing: border-box; }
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

test('E2E (Real Chromium): Highlights gallery, lineage drawer, View in chat, reuse prompt & sanitized share export', async (t) => {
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

  chrome = await launchChrome(join(workDir, 'profile'));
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

  // 2. Switch to Highlights Gallery -> canvas identity drops, portrait 9:16 renders uncropped object-fit:contain inside 16:10
  const galleryMetrics = await chrome.evalPage(`(async () => {
    const tabs = document.querySelectorAll('.omx-mv-toolbar__left [role="tab"]');
    tabs[1].click();
    await new Promise((r) => setTimeout(r, 80));
    const root = document.querySelector('.omx-media-viewer');
    const allCards = document.querySelectorAll('[data-omx-gallery-card]').length;
    // Filter to Videos
    const filterTabs = document.querySelectorAll('.omx-mv-gallery__header [role="tab"]');
    filterTabs[2].click();
    await new Promise((r) => setTimeout(r, 60));
    const videoCards = document.querySelectorAll('[data-omx-gallery-card]').length;
    filterTabs[0].click();
    await new Promise((r) => setTimeout(r, 60));
    // Re-query the freshly mounted card after switching back from 视频 -> 全部
    const cardImg = document.querySelector('[data-omx-gallery-card="e2e_portrait"] img');
    const stage = document.querySelector('[data-omx-gallery-card="e2e_portrait"] .omx-mv-gallery-card__stage');
    const stageRect = stage.getBoundingClientRect();
    const imgRect = cardImg.getBoundingClientRect();
    return {
      canvasAttrInGallery: root?.getAttribute('data-omnimux-image-canvas'),
      objectFit: getComputedStyle(cardImg).objectFit,
      stageRatio: Number((stageRect.width / stageRect.height).toFixed(2)),
      portraitInsideStage: imgRect.top >= stageRect.top - 1 && imgRect.bottom <= stageRect.bottom + 1,
      allCards,
      videoCards,
    };
  })()`);
  assert.equal(galleryMetrics.canvasAttrInGallery, null);
  assert.equal(galleryMetrics.objectFit, 'contain');
  assert.ok(Math.abs(galleryMetrics.stageRatio - 1.6) < 0.08);
  assert.equal(galleryMetrics.portraitInsideStage, true);
  assert.equal(galleryMetrics.allCards, 4);
  assert.equal(galleryMetrics.videoCards, 1);

  // 3. Open Lineage Drawer in Dark & Light + Narrow 420px (verify opaque surface & real lineage & zero backdrop-filter)
  const drawerDark = await chrome.evalPage(`(async () => {
    document.querySelector('[data-omx-lineage-toggle="true"]').click();
    await new Promise((r) => setTimeout(r, 80));
    const drawer = document.querySelector('[data-omx-lineage-drawer="true"]');
    const cs = getComputedStyle(drawer);
    return {
      bg: cs.backgroundColor,
      backdrop: cs.backdropFilter,
      prompt: document.querySelector('[data-omx-lineage-prompt="true"]')?.textContent || '',
      chips: [...document.querySelectorAll('.omx-mv-chip')].map((c) => c.textContent),
      refCount: document.querySelectorAll('.omx-mv-ref-card').length,
      drawerText: drawer.textContent || '',
    };
  })()`);
  assert.match(drawerDark.bg, /^rgb\(\d+,\s*\d+,\s*\d+\)$/, `Dark drawer bg must be solid opaque rgb(): ${drawerDark.bg}`);
  assert.equal(drawerDark.backdrop, 'none');
  assert.match(drawerDark.prompt, /Vertical 9:16 cafe morning light/);
  assert.equal(drawerDark.chips.includes('seedream-5-0-pro'), true);
  assert.equal(drawerDark.refCount, 1);
  assert.equal(drawerDark.drawerText.includes('·'), false, 'Lineage drawer must never contain middle dots');

  // Light theme + Narrow 420px right pane
  await chrome.send('Emulation.setDeviceMetricsOverride', { width: 780, height: 820, deviceScaleFactor: 1, mobile: false });
  const drawerLightNarrow = await chrome.evalPage(`(async () => {
    document.body.removeAttribute('data-ds-dark-theme');
    await new Promise((r) => setTimeout(r, 120));
    const drawer = document.querySelector('[data-omx-lineage-drawer="true"]');
    const cs = getComputedStyle(drawer);
    const bg = cs.backgroundColor;
    const backdrop = cs.backdropFilter;
    const rootCompact = document.querySelector('.omx-media-viewer')?.getAttribute('data-layout-compact');
    // Select local bare item and verify honest degradation + disabled locate button
    document.querySelector('[data-omx-gallery-card="e2e_local_bare"] button')?.click();
    await new Promise((r) => setTimeout(r, 60));
    const emptyPrompt = document.querySelector('[data-omx-lineage-prompt="true"]')?.textContent || '';
    const emptyRefs = document.querySelector('[data-omx-lineage-refs-empty="true"]')?.textContent || '';
    const locateDisabled = document.querySelector('[data-omx-action="view-in-chat"]')?.hasAttribute('disabled');
    // Escape closes drawer
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    const closedAfterEsc = !document.querySelector('[data-omx-lineage-drawer="true"]');
    return { bg, backdrop, rootCompact, emptyPrompt, emptyRefs, locateDisabled, closedAfterEsc };
  })()`);
  assert.match(drawerLightNarrow.bg, /^rgb\(\d+,\s*\d+,\s*\d+\)$/);
  assert.equal(drawerLightNarrow.backdrop, 'none');
  assert.equal(drawerLightNarrow.rootCompact, 'true');
  assert.equal(drawerLightNarrow.emptyPrompt, '未记录生成提示词');
  assert.equal(drawerLightNarrow.emptyRefs, '无输入参考');
  assert.equal(drawerLightNarrow.locateDisabled, true);
  assert.equal(drawerLightNarrow.closedAfterEsc, true);

  await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });

  // 4. View in Chat success (no toast) vs missing turn failure notice
  const locateCheck = await chrome.evalPage(`(async () => {
    document.body.setAttribute('data-ds-dark-theme', 'true');
    // Locate portrait (Turn 4) directly from card button
    const cardBtn = [...document.querySelectorAll('[data-omx-gallery-card="e2e_portrait"] button')].find((b) => b.textContent.includes('定位到对话'));
    cardBtn.click();
    await new Promise((r) => setTimeout(r, 120));
    const highlighted = document.querySelector('.omx-chat-locate-highlight');
    const errorAfterSuccess = document.querySelector('[data-omx-locate-error="true"]');
    // Now try video whose Turn 6 does not exist in chat DOM
    const vidLocateBtn = [...document.querySelectorAll('[data-omx-gallery-card="e2e_video"] button')].find((b) => b.textContent.includes('定位到对话'));
    vidLocateBtn.click();
    await new Promise((r) => setTimeout(r, 80));
    const errorNotice = document.querySelector('[data-omx-locate-error="true"]')?.textContent || '';
    return {
      ensureCount: window.__e2eEnsureVisibleCount,
      highlightedTurn: highlighted?.getAttribute('data-omx-media-turn') || highlighted?.getAttribute('data-chat-turn') || '',
      hasErrorOnSuccess: Boolean(errorAfterSuccess),
      errorNotice,
    };
  })()`);
  assert.equal(locateCheck.ensureCount >= 1, true);
  assert.equal(locateCheck.highlightedTurn, '4');
  assert.equal(locateCheck.hasErrorOnSuccess, false);
  assert.equal(locateCheck.errorNotice, '未在当前对话视图中找到对应消息');

  // 5. Reuse Prompt switches back to Canvas & fills Composer + Export Share HTML redacts secrets & deduplicates OG
  const reuseAndShare = await chrome.evalPage(`(async () => {
    document.querySelector('[data-omx-export-share="true"]').click();
    await new Promise((r) => setTimeout(r, 120));
    document.querySelector('[data-omx-gallery-card="e2e_portrait"] button').click();
    await new Promise((r) => setTimeout(r, 60));
    document.querySelector('[data-omx-action="reuse-prompt"]').click();
    await new Promise((r) => setTimeout(r, 120));
    const textarea = document.querySelector('textarea.omx-mv-prompt-textarea');
    const stage = document.querySelector('.omx-mv-single-stage');
    return {
      inCanvasMode: Boolean(stage),
      maxH: stage?.style?.getPropertyValue('--omnimux-mv-stage-max-h') || '',
      promptValue: textarea?.value || '',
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
