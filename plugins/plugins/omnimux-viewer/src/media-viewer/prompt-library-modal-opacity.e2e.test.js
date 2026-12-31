/**
 * 提示词库分栏预览弹窗非 darwin 不透明背景回归测试 (Issue #1736)
 * 对应规格：specs/fix-viewer-popover-and-influencer-ui08.spec.md
 * 实测证据：docs/evidence/fix-viewer-popover-influencer-ui08-qa.json
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs';
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs';
import { PROMPT_LIBRARY_CSS } from './prompt-library-styles.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const pluginsRoot = resolve(repoRoot, 'plugins');
const require = createRequire(join(pluginsRoot, 'plugins/omnimux-viewer/package.json'));
const esbuild = require('esbuild');

const SHOTS_DIR = process.env.OMX_PL_SHOTS_DIR || '';

const NON_DARWIN_THEME_CSS = `
:root {
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
  --dsw-elevation-panel: 0 20px 48px rgba(0, 0, 0, 0.28);
  --dsw-font-family: -apple-system, BlinkMacSystemFont, sans-serif;
}
body {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-module-platform: rgb(240, 242, 245);
  --dsw-alias-bg-layer-2: rgb(245, 247, 250);
  --dsw-specific-menu: rgba(252, 253, 254, 0.7);
  --dsw-menu-surface-fill: rgba(252, 253, 254, 0.7);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.45);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.12);
  --dsw-alias-brand-primary: rgb(79, 70, 229);
  --dsw-alias-button-primary-fill: rgb(79, 70, 229);
  --dsw-alias-button-primary-hover: rgb(67, 56, 202);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(78, 84, 95);
  --dsw-alias-label-tertiary: rgb(96, 103, 114);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-module-platform: rgb(28, 29, 32);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-specific-menu: rgba(48, 49, 54, 0.64);
  --dsw-menu-surface-fill: rgba(48, 49, 54, 0.64);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.72);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-brand-primary: rgb(99, 102, 241);
  --dsw-alias-button-primary-fill: rgb(99, 102, 241);
  --dsw-alias-button-primary-hover: rgb(129, 140, 248);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
}
html, body, #root {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  font-family: var(--dsw-font-family);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
`;

function parseAlpha(color) {
  const s = String(color || '').trim();
  const m = s.match(/^rgba?\(([^)]+)\)$/i);
  if (!m) return null;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  if (parts.length === 3) return 1;
  if (parts.length === 4 && Number.isFinite(parts[3])) return parts[3];
  return null;
}

async function buildBundleHtml(tmpDir) {
  const sampleSvg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#2563eb"/></svg>',
  ).toString('base64');
  const sampleUrl = `data:image/svg+xml;base64,${sampleSvg}`;
  const entrySource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { PromptPreviewModal } from './plugins/omnimux-viewer/src/media-viewer/PromptPreviewModal.jsx';
import { injectPromptLibraryStyles } from './plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.js';

injectPromptLibraryStyles();
const items = [{
  id: 'sample-1',
  modelLabel: 'Nano Banana Pro',
  title: '晨光玻璃瓶产品静物',
  description: '用于社媒主图与短视频首帧参考',
  prompt: 'Minimalist glass bottle on warm stone table, soft morning sunlight.',
  coverUrl: ${JSON.stringify(sampleUrl)},
  mediaType: 'image',
}];
createRoot(document.getElementById('root')).render(
  React.createElement(PromptPreviewModal, {
    items,
    index: 0,
    onIndexChange: () => {},
    onClose: () => {},
    onUsePrompt: () => {},
    t: () => '',
  }),
);
window.__plReady = true;
`;
  const bundleOut = join(tmpDir, 'pl-modal.js');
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
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PromptPreviewModal Opacity Regression</title>
  <style>${NON_DARWIN_THEME_CSS}</style>
</head>
<body>
  <div id="root"></div>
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
    '--window-size=1280,800',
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

test('static contract: .omx-pl-modal-dialog uses opaque layer-2 background token without translucent menu tokens', () => {
  const match = PROMPT_LIBRARY_CSS.match(/\.omx-pl-modal-dialog\s*\{([^}]*)\}/);
  assert.ok(match, 'PROMPT_LIBRARY_CSS 必须包含 .omx-pl-modal-dialog 规则');
  const body = match[1];
  assert.doesNotMatch(body, /--dsw-specific-menu/, '.omx-pl-modal-dialog 严禁裸用 --dsw-specific-menu');
  assert.doesNotMatch(body, /--dsw-menu-surface-fill/, '.omx-pl-modal-dialog 严禁裸用 --dsw-menu-surface-fill');
  assert.match(body, /background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/);
});

test('E2E: PromptPreviewModal stays 100% opaque with zero overflow across dark, light, and narrow 390px under non-darwin tokens (#1736)', { timeout: 120000 }, async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omx-pl-opacity-e2e-'));
  let server;
  let chrome;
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
    await send('Page.enable');
    await send('Runtime.enable');
    const pageErrors = [];
    chrome.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params?.exceptionDetails;
          pageErrors.push(d?.exception?.description || d?.text || 'exceptionThrown');
        } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
          pageErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
        }
      } catch {}
    });

    const scenarios = [
      { label: 'dark-1280x800', dark: true, width: 1280, height: 800, expectedBg: 'rgb(44, 44, 46)', shot: 'pl-modal-dark.png' },
      { label: 'light-1280x800', dark: false, width: 1280, height: 800, expectedBg: 'rgb(245, 247, 250)', shot: 'pl-modal-light.png' },
      { label: 'narrow-390x844', dark: true, width: 390, height: 844, expectedBg: 'rgb(44, 44, 46)', shot: 'pl-modal-narrow.png' },
    ];

    for (const sc of scenarios) {
      pageErrors.length = 0;
      await send('Emulation.setDeviceMetricsOverride', {
        width: sc.width,
        height: sc.height,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await send('Page.navigate', { url: `${url}?sc=${encodeURIComponent(sc.label)}` });
      const deadline = Date.now() + 10000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          const check = await send('Runtime.evaluate', {
            expression: `Boolean(location.search === '?sc=${encodeURIComponent(sc.label)}' && window.__plReady && document.querySelector('.omx-pl-modal-dialog'))`,
            returnByValue: true,
          });
          if (check.result?.value) {
            ready = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(
        ready,
        `${sc.label}: 等待 .omx-pl-modal-dialog 渲染超时${pageErrors.length ? ` (page errors: ${pageErrors.join(' | ')})` : ''}`,
      );
      const res = await send('Runtime.evaluate', {
        expression: `(() => {
          document.documentElement.removeAttribute('data-platform');
          if (${sc.dark}) document.body.setAttribute('data-ds-dark-theme', 'true');
          else document.body.removeAttribute('data-ds-dark-theme');
          const dlg = document.querySelector('.omx-pl-modal-dialog');
          if (!dlg) return null;
          const cs = getComputedStyle(dlg);
          return {
            backgroundColor: cs.backgroundColor,
            backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          };
        })()`,
        returnByValue: true,
      });
      const metrics = res.result?.value;
      assert.ok(metrics, `${sc.label}: 必须渲染 .omx-pl-modal-dialog`);
      assert.equal(parseAlpha(metrics.backgroundColor), 1, `${sc.label}: 背景必须完全不透明，实际 ${metrics.backgroundColor}`);
      assert.equal(metrics.backgroundColor, sc.expectedBg, `${sc.label}: 背景色应解析为 layer-2 实色`);
      assert.equal(metrics.backdropFilter, 'none', `${sc.label}: L2 弹窗不得使用 backdrop-filter`);
      assert.equal(metrics.overflowX, false, `${sc.label}: 不得横向溢出 (${metrics.scrollWidth}/${metrics.innerWidth})`);

      if (SHOTS_DIR) {
        mkdirSync(SHOTS_DIR, { recursive: true });
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(SHOTS_DIR, sc.shot), Buffer.from(data, 'base64'));
      }
    }
  } finally {
    try { chrome?.ws?.close(); } catch {}
    if (chrome?.proc && chrome.proc.exitCode === null) {
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          try { chrome.proc.kill('SIGKILL'); } catch {}
          resolveExit();
        }, 3000);
        chrome.proc.once('exit', () => { clearTimeout(timer); resolveExit(); });
        try { chrome.proc.kill('SIGTERM'); } catch { clearTimeout(timer); resolveExit(); }
      });
    }
    try { server?.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
