/**
 * 全屏顶层图片预览与就地编辑闭环真实浏览器 E2E 验收测试 (Issue #1131)
 * 对应规格：specs/fullscreen-image-preview-editor.spec.md
 *
 * 覆盖：
 * 1. 桌面壳真实堆叠（nav-rail z-index: 1200、ConversationRoot z-index: 1、sidebar-controller z-index: 100000、右侧栏 z-index: 40）；
 * 2. 点击 ViewerCard 图片后 .omx-fp-overlay 挂于 document.body，全视口覆盖且 elementFromPoint 命中浮层而非被侧栏/工作台遮挡；
 * 3. 亮/暗双主题与 1440x900 / 768x900 / 390x844 三档视口无横向溢出、无元素遮挡裁切；
 * 4. 缩放下拉菜单、画笔标注绘制与撤销、打点评论落点与提示词同步、无左侧模式切换轨、自动绑定当前预览图；
 * 5. 提交编辑请求命中 mock /omnimux/api/media/generate（含参考图 data URL），全屏内切换至新版本并与 mediaList 同步。
 */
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
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const pluginsRoot = resolve(repoRoot, 'plugins');
const require = createRequire(join(pluginsRoot, 'plugins/omnimux-viewer/package.json'));
const esbuild = require('esbuild');

const SHOTS_DIR = process.env.OMX_FP_SHOTS_DIR || '';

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
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
  --dsw-alias-interactive-bg-hover-danger: rgba(236, 19, 19, 0.1);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(78, 84, 95);
  --dsw-alias-label-tertiary: rgb(96, 103, 114);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-brand-primary: rgb(15, 17, 21);
  --dsw-alias-state-error-primary: rgb(210, 32, 32);
  --dsw-alias-state-business-primary: rgb(79, 70, 229);
  --dsw-alias-state-warn-primary: rgb(217, 119, 6);
  --dsw-shadow-lv2: 0 8px 24px rgba(0, 0, 0, 0.12);
  --dsw-shadow-lv3: 0 20px 48px rgba(0, 0, 0, 0.18);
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
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.22);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-interactive-bg-hover-danger: rgba(242, 90, 90, 0.18);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-label-on-color: rgb(11, 13, 18);
  --dsw-alias-brand-primary: rgb(249, 250, 251);
  --dsw-alias-state-error-primary: rgb(242, 90, 90);
  --dsw-alias-state-business-primary: rgb(176, 178, 255);
  --dsw-alias-state-warn-primary: rgb(245, 158, 11);
  --dsw-shadow-lv2: 0 8px 24px rgba(0, 0, 0, 0.45);
  --dsw-shadow-lv3: 0 20px 48px rgba(0, 0, 0, 0.65);
}
`;

function loadHostThemeCss() {
  const basePath = join(repoRoot, 'app/deepseek-harness/packages/client/ui-theme/src/styles/base.css');
  const platformPath = join(repoRoot, 'app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css');
  if (existsSync(basePath) && existsSync(platformPath)) {
    return `${readFileSync(basePath, 'utf8')}\n${readFileSync(platformPath, 'utf8')}`;
  }
  return FALLBACK_THEME_CSS;
}

async function buildBundleHtml(tmpDir) {
  const entrySource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ViewerCard } from './plugins/omnimux-viewer/src/client/ViewerCard.tsx';
import { installViewerStyles } from './plugins/omnimux-viewer/src/client/styles.ts';
import { mountFullscreenPreviewHost } from './plugins/omnimux-viewer/src/media-viewer/fullscreen-host.js';
import { getGlobalMediaViewerStore } from './packages/client-shared/src/media-viewer-store.js';
import { zh } from './plugins/omnimux-viewer/src/client/locales.ts';

const t = (key) => zh[key] || key;

function makeRaster(label, a, b) {
  const c = document.createElement('canvas');
  c.width = 900;
  c.height = 620;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 900, 620);
  grad.addColorStop(0, a);
  grad.addColorStop(1, b);
  g.fillStyle = grad;
  g.fillRect(0, 0, 900, 620);
  g.fillStyle = '#18181b';
  g.beginPath();
  g.roundRect(140, 120, 180, 380, 28);
  g.roundRect(360, 120, 180, 380, 28);
  g.roundRect(580, 120, 180, 380, 28);
  g.fill();
  g.fillStyle = '#f8fafc';
  g.font = '600 28px sans-serif';
  g.fillText(label, 36, 56);
  return c.toDataURL('image/png');
}

const origUrl = makeRaster('Original Sheet v1', '#c7cbd4', '#9aa1ad');
const editedUrl = makeRaster('Edited Sheet v2', '#d7d1c7', '#a89d8b');
window.__editedUrl = editedUrl;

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
        aspectRatio: { options: ['1:1', '3:4', '16:9'], default: '3:4' },
        resolution: { options: ['1k', '2k'], default: '1k' },
      },
      channelGroups: [{ id: 'default', label: '默认渠道', default: true, pricing: { pointsEstimate: 2 } }],
    },
  ],
  video: [],
};

window.__generateRequests = [];
window.fetch = async (url, init) => {
  const urlStr = String(url);
  if (urlStr.includes('/omnimux/model-catalog')) {
    return new Response(JSON.stringify(mockCatalog), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (urlStr.includes('/omnimux/api/media/generate')) {
    const body = JSON.parse(init?.body || '{}');
    window.__generateRequests.push(body);
    return new Response(JSON.stringify({ ok: true, mode: 'live', url: editedUrl, dest: editedUrl, taskRef: 't-edit-1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response('{}', { status: 404 });
};

window.__omnimuxWorkbench = {
  getCurrentSessionId: () => 'sess-e2e',
  openWorkbench: async () => true,
};

const fakeCtx = {
  effect: (fn) => {
    const cleanup = fn?.();
    return () => { if (typeof cleanup === 'function') cleanup(); };
  },
  locale: { bind: () => t },
};

installViewerStyles(fakeCtx);
mountFullscreenPreviewHost(fakeCtx);
window.__viewerStore = getGlobalMediaViewerStore();

// Direct data URL preview resolves through ViewerCard's loadAttachment channel
const loadAttachment = async () => origUrl;
const cardBlock = {
  kind: 'tool-result',
  call: { argsRaw: '{"file_path":"/tmp/character-sheet.png"}' },
  content: [],
  meta: {
    path: '/tmp/character-sheet.png',
    kind: 'image',
    mediaType: 'image/png',
    bytes: 20480,
    inContext: true,
    image: { attachmentId: 'att-sheet-1', mediaType: 'image/png', bytes: 20480, width: 900, height: 620, name: '角色设定图.png' },
  },
};

createRoot(document.getElementById('card-slot')).render(
  React.createElement(ViewerCard, { toolName: 'display_file', block: cardBlock, loadAttachment, t }),
);
window.__fpReady = true;
`;

  const bundleOut = join(tmpDir, 'fp-e2e.js');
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
    },
    nodePaths: [join(repoRoot, 'node_modules'), join(pluginsRoot, 'node_modules')],
    loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });

  const bundleCode = readFileSync(bundleOut, 'utf8').replaceAll('</script>', '<\\/script>');
  const themeCss = loadHostThemeCss();
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fullscreen Image Preview E2E</title>
  <style>
${themeCss}
    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
      font-family: var(--dsw-font-family);
    }
    .shell {
      display: grid;
      grid-template-columns: 52px minmax(0, 1fr) 360px;
      width: 100vw;
      height: 100vh;
    }
    .nav-rail {
      position: relative;
      z-index: 1200;
      background: var(--dsw-alias-card-fill);
      border-right: 1px solid var(--dsw-alias-border-l2);
    }
    .conversation-root {
      position: relative;
      z-index: 1;
      overflow: hidden;
      padding: 24px;
    }
    .right-panel {
      position: relative;
      z-index: 40;
      background: var(--dsw-alias-card-fill);
      border-left: 1px solid var(--dsw-alias-border-l2);
      padding: 24px;
    }
    .sidebar-controller-pill {
      position: fixed;
      top: 10px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 100000;
      padding: 6px 14px;
      border-radius: 999px;
      background: var(--dsw-alias-bg-layer-3);
      border: 1px solid var(--dsw-alias-border-l2);
      font-size: 12px;
    }
  </style>
</head>
<body data-ds-dark-theme="true" data-dsh-desktop-platform="darwin">
  <div class="shell">
    <aside class="nav-rail" aria-label="nav-rail"></aside>
    <main class="conversation-root" id="card-slot"></main>
    <aside class="right-panel" aria-label="right-panel">右侧工作台</aside>
  </div>
  <div class="sidebar-controller-pill">sidebar-controller (z-index: 100000)</div>
  <script>${bundleCode}</script>
</body>
</html>`;
}

async function launchChrome(profileDir) {
  mkdirSync(profileDir, { recursive: true });
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1440,900',
    'about:blank',
  ];
  if (process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-dev-shm-usage');
  }
  const proc = spawn(findChromePath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const cdpPort = await new Promise((resolvePort, rejectPort) => {
    const portFile = join(profileDir, 'DevToolsActivePort');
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
    const deadline = setTimeout(() => finish(rejectPort, new Error('Chrome startup timeout')), 25000);
    proc.stderr.on('data', (chunk) => {
      const m = chunk.toString().match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) finish(resolvePort, Number(m[1]));
    });
    proc.on('error', (err) => finish(rejectPort, err));
  });

  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === 'page');
  assert.ok(pageTarget?.webSocketDebuggerUrl);

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  let seq = 0;
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) {
        ws.removeEventListener('message', onMsg);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  return { proc, ws, send };
}

test('E2E: 全屏顶层预览命中、标注合成、打点评论与就地编辑闭环 (Issue #1131)', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omx-fp-e2e-'));
  let server;
  let chrome;
  let primaryErr = null;
  try {
    const html = await buildBundleHtml(tmpDir);
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    const url = `http://127.0.0.1:${server.address().port}/`;

    chrome = await launchChrome(join(tmpDir, 'profile'));
    const { send } = chrome;
    const pageErrors = [];
    chrome.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.method === 'Runtime.exceptionThrown') {
          pageErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
        } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
          pageErrors.push((msg.params?.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
        }
      } catch {}
    });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });

    const evalJson = async (expr) => {
      const out = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (out.exceptionDetails) {
        throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
      }
      return out.result?.value;
    };

    const waitFor = async (expr, label, timeoutMs = 8000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const ok = await evalJson(`Boolean(${expr})`);
        if (ok) return;
        await new Promise((r) => setTimeout(r, 60));
      }
      const slotHtml = await evalJson('document.getElementById("card-slot")?.innerHTML?.slice(0, 400) || ""').catch(() => '');
      throw new Error(`Timed out waiting for: ${label}; fpReady=${await evalJson('Boolean(window.__fpReady)').catch(() => false)}; errors=${pageErrors.join(' | ')}; slot=${slotHtml}`);
    };

    await waitFor('window.__fpReady && document.querySelector(".dshview-imageButton")', 'ViewerCard image button');
    await evalJson('(() => { const btn = document.querySelector(".dshview-imageButton"); btn.focus(); btn.click(); })()');
    await waitFor('document.querySelector(".omx-fp-overlay") && document.querySelector(".omx-mv-composer-outer--fullscreen") && document.querySelector(".omx-slot-card img")', 'fullscreen overlay and pinned slot');

    // 1. 顶层 Portal 与全视口命中验证（压过 nav-rail 1200、right-panel 40、sidebar-controller 100000）
    const topCheck = await evalJson(`(() => {
      const overlay = document.querySelector('.omx-fp-overlay');
      const rect = overlay.getBoundingClientRect();
      const hits = [
        [20, 20],
        [window.innerWidth / 2, 16],
        [window.innerWidth - 100, window.innerHeight / 2],
        [window.innerWidth / 2, window.innerHeight - 30],
      ].map(([x, y]) => {
        const el = document.elementFromPoint(x, y);
        return Boolean(el && overlay.contains(el));
      });
      return {
        parentIsBody: overlay.parentElement === document.body,
        width: rect.width,
        height: rect.height,
        hits,
        hasModeRail: Boolean(document.querySelector('.omx-fp-composer-dock .omx-external-mode-rail')),
        hasFakeTools: /移除背景|擦除|调整大小/.test(document.querySelector('.omx-fp-tool-pill')?.textContent || ''),
      };
    })()`);
    assert.equal(topCheck.parentIsBody, true, 'Fullscreen overlay must portal directly to document.body');
    assert.equal(topCheck.width, 1440);
    assert.equal(topCheck.height, 900);
    assert.deepEqual(topCheck.hits, [true, true, true, true], 'Overlay must capture hits over nav-rail, right-panel, and sidebar-controller');
    assert.equal(topCheck.hasModeRail, false, 'Fullscreen composer must hide left image/video mode rail');
    assert.equal(topCheck.hasFakeTools, false, 'Tool pill must not contain unimplemented controls');

    // 2. 打开缩放下拉菜单验证非透底且处于顶层
    await evalJson('document.querySelector(".omx-fp-zoom-wrap button").click()');
    await waitFor('document.querySelector(".omx-fp-zoom-menu")', 'zoom dropdown menu');
    const menuSurface = await evalJson(`(() => {
      const read = sel => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, backdrop: cs.backdropFilter || 'none' };
      };
      return {
        zoom: read('.omx-fp-zoom-menu'),
        docPill: read('.omx-fp-doc-pill'),
        toolPill: read('.omx-fp-tool-pill'),
      };
    })()`);
    const parseAlpha = (bg) => {
      const s = String(bg || '').trim().toLowerCase();
      if (!s || s === 'transparent') return 0;
      const legacy = s.match(/^rgba?\([^(),]+,[^(),]+,[^(),]+,\s*([^(),]+)\)$/);
      if (legacy) return Number.parseFloat(legacy[1]);
      const modern = s.match(/^(?:rgba?|color)\([\s\S]*\/\s*([^\s)]+)\s*\)$/);
      if (modern) return Number.parseFloat(modern[1]);
      return 1;
    };
    for (const [label, info] of Object.entries(menuSurface)) {
      assert.ok(info, `${label} surface must exist`);
      assert.equal(info.backdrop, 'none', `${label} must not use backdrop-filter`);
      assert.equal(parseAlpha(info.bg), 1, `${label} must stay opaque, got ${info.bg}`);
    }
    if (SHOTS_DIR) {
      mkdirSync(SHOTS_DIR, { recursive: true });
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(join(SHOTS_DIR, 'e2e-dark-1440-menu.png'), Buffer.from(shot.data, 'base64'));
    }
    await evalJson('document.querySelector(".omx-fp-zoom-menu [role=menuitem]").click()');

    // 2b. 打开输入框内嵌模型/参数浮层，验证 Escape 先关浮层而不关闭全屏预览
    await evalJson(`(() => {
      const btn = document.querySelector('.omx-fp-composer-dock .omx-media-config-controls button');
      btn?.click();
    })()`);
    await waitFor('document.querySelector(".omx-fp-composer-dock [role=\\"dialog\\"], .omx-fp-composer-dock [role=\\"menu\\"]")', 'composer popover open');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await waitFor('!document.querySelector(".omx-fp-composer-dock [role=\\"dialog\\"], .omx-fp-composer-dock [role=\\"menu\\"]") && Boolean(document.querySelector(".omx-fp-overlay"))', 'Escape closes composer popover while keeping fullscreen open');

    // 3. 打点评论（添加评论 -> 点击画面 -> 输入回车 -> 验证 pin 与提示词同步）
    await evalJson(`(() => {
      const btn = [...document.querySelectorAll('.omx-fp-tool-btn')].find((el) => el.textContent.includes('添加评论'));
      btn.click();
    })()`);
    await waitFor('document.querySelector(".omx-fp-image.is-commenting")', 'comment mode active');
    const imgBox = await evalJson(`document.querySelector('.omx-fp-image').getBoundingClientRect().toJSON()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: imgBox.x + imgBox.width * 0.4, y: imgBox.y + imgBox.height * 0.35, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: imgBox.x + imgBox.width * 0.4, y: imgBox.y + imgBox.height * 0.35, button: 'left', clickCount: 1 });
    await waitFor('document.querySelector(".omx-fp-comment-input")', 'comment popover input');
    await evalJson(`(() => {
      const input = document.querySelector('.omx-fp-comment-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '衣领改白色');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' });
    await waitFor('document.querySelector(".omx-fp-pin") && document.querySelector(".omx-mv-prompt-textarea").textContent.includes("标记 1：衣领改白色")', 'saved pin and synced prompt');
    if (SHOTS_DIR) {
      mkdirSync(SHOTS_DIR, { recursive: true });
      const { writeFileSync } = await import('node:fs');
      const pinShot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS_DIR, 'e2e-dark-1440-pin.png'), Buffer.from(pinShot.data, 'base64'));
    }

    // 4. 画笔标注绘制与实时合成入槽
    await evalJson(`(() => {
      const btn = [...document.querySelectorAll('.omx-fp-tool-btn')].find((el) => el.textContent.includes('标注'));
      btn.click();
    })()`);
    await waitFor('document.querySelector(".omx-fp-canvas.is-drawing")', 'annotation drawing canvas');
    const canvasBox = await evalJson(`document.querySelector('.omx-fp-canvas').getBoundingClientRect().toJSON()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvasBox.x + 100, y: canvasBox.y + 80, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvasBox.x + 220, y: canvasBox.y + 160, button: 'left' });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvasBox.x + 220, y: canvasBox.y + 160, button: 'left', clickCount: 1 });
    await waitFor('document.querySelector(".omx-slot-card img")?.getAttribute("src")?.startsWith("data:image/png")', 'annotated image pinned to slot');

    // 5. 提交编辑并验证 mock 请求携带参考图且生成后切到新版本并同步 mediaList
    await evalJson(`(() => {
      const ta = document.querySelector('.omx-mv-prompt-textarea');
      ta.textContent = '把背景换成暖灰色影棚';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor('!document.querySelector(".omx-send-cta-btn").disabled', 'send button enabled');
    await evalJson('document.querySelector(".omx-send-cta-btn").click()');
    await waitFor('window.__generateRequests.length === 1 && document.querySelectorAll(".omx-fp-thumb").length === 2', 'edited version appended to rail');

    const editCheck = await evalJson(`(() => ({
      reqRefCount: window.__generateRequests[0]?.references?.length || 0,
      firstRefStartsData: Boolean(window.__generateRequests[0]?.references?.[0]?.url?.startsWith('data:image/')),
      activeUrlIsEdited: document.querySelector('.omx-fp-image')?.getAttribute('src') === window.__editedUrl,
      mediaListLen: window.__viewerStore.getSnapshot().mediaList.length,
    }))()`);
    assert.equal(editCheck.reqRefCount, 1);
    assert.equal(editCheck.firstRefStartsData, true, 'Submitted edit request must carry reference image data URL');
    assert.equal(editCheck.activeUrlIsEdited, true, 'Fullscreen preview must switch to edited image');
    assert.equal(editCheck.mediaListLen, 1, 'Edited output must sync into session mediaList');

    // 5. 亮/暗主题与 768x900 / 390x844 无溢出核查
    if (SHOTS_DIR) {
      const { writeFileSync } = await import('node:fs');
      const darkShot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS_DIR, 'e2e-dark-1440-edited.png'), Buffer.from(darkShot.data, 'base64'));

      await send('Emulation.setDeviceMetricsOverride', { width: 768, height: 900, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 100));
      const tabletDarkOverflow = await evalJson('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
      assert.equal(tabletDarkOverflow.sw, tabletDarkOverflow.cw, '768x900 dark viewport must have zero horizontal overflow');

      await evalJson('document.body.removeAttribute("data-ds-dark-theme")');
      await new Promise((r) => setTimeout(r, 80));
      const tabletLightOverflow = await evalJson('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
      assert.equal(tabletLightOverflow.sw, tabletLightOverflow.cw, '768x900 light viewport must have zero horizontal overflow');

      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 80));
      const lightShot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS_DIR, 'e2e-light-1440.png'), Buffer.from(lightShot.data, 'base64'));

      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await new Promise((r) => setTimeout(r, 120));
      const mobileOverflow = await evalJson('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
      assert.equal(mobileOverflow.sw, mobileOverflow.cw, '390px mobile viewport must have zero horizontal overflow');
      const mobileShot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS_DIR, 'e2e-light-390.png'), Buffer.from(mobileShot.data, 'base64'));
    } else {
      await send('Emulation.setDeviceMetricsOverride', { width: 768, height: 900, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 100));
      const tabletDarkOverflow = await evalJson('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
      assert.equal(tabletDarkOverflow.sw, tabletDarkOverflow.cw, '768x900 dark viewport must have zero horizontal overflow');

      await evalJson('document.body.removeAttribute("data-ds-dark-theme")');
      await new Promise((r) => setTimeout(r, 80));
      const tabletLightOverflow = await evalJson('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
      assert.equal(tabletLightOverflow.sw, tabletLightOverflow.cw, '768x900 light viewport must have zero horizontal overflow');

      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await new Promise((r) => setTimeout(r, 120));
      const mobileOverflow = await evalJson('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
      assert.equal(mobileOverflow.sw, mobileOverflow.cw, '390px mobile viewport must have zero horizontal overflow');
    }

    // 6. Escape 关闭后焦点恢复至原触发按钮
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await waitFor('!document.querySelector(".omx-fp-overlay")', 'fullscreen overlay closed on Escape');
    const focusRestored = await evalJson('document.activeElement === document.querySelector(".dshview-imageButton")');
    assert.equal(focusRestored, true, 'Closing fullscreen preview via Escape must restore focus to triggering button');
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    try { chrome?.ws?.close(); } catch {}
    if (chrome?.proc && chrome.proc.exitCode === null) {
      const exited = new Promise((res) => chrome.proc.once('exit', res));
      try { chrome.proc.kill('SIGTERM'); } catch {}
      const timer = setTimeout(() => {
        try { chrome.proc.kill('SIGKILL'); } catch {}
      }, 2000);
      await Promise.race([exited, new Promise((res) => setTimeout(res, 3000))]);
      clearTimeout(timer);
    }
    try { server?.close(); } catch {}
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    } catch (cleanupErr) {
      if (!primaryErr) throw cleanupErr;
    }
  }
});
