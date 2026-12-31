import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs';
import { buildModelCatalog } from '../../../omnimux/src/catalog/list.js';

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
  --dsw-alias-bg-elevated: rgb(255, 255, 255);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.24);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-border-l4: rgba(0, 0, 0, 0.26);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-brand-primary: rgb(15, 17, 21);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-alias-bg-elevated: rgb(28, 28, 31);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.5);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.36);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-brand-primary: rgb(249, 250, 251);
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
  const realCatalog = buildModelCatalog();
  const catalogPayload = {
    image: realCatalog.image.filter((m) => ['gpt-image-2.5', 'muse-image', 'nano-banana-2-lite'].includes(m.id)),
    video: realCatalog.video.filter((m) => ['seedance-2-5', 'wan-3.0', 'minimax-h3-video', 'seedance-2-0'].includes(m.id)),
    defaults: { image: 'muse-image', video: 'seedance-2-5' },
  };

  const entrySource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MediaViewerComposer } from './plugins/omnimux-viewer/src/media-viewer/MediaViewerComposer.jsx';
import { injectMediaViewerStyles } from './plugins/omnimux-viewer/src/media-viewer/styles.js';
import { injectFlowAlignmentStyles } from './plugins/omnimux-viewer/src/media-viewer/flow-alignment-styles.js';
import { getGlobalMediaViewerStore } from './packages/client-shared/src/media-viewer-store.js';

const CATALOG = ${JSON.stringify(catalogPayload)};
const ORIG_FETCH = window.fetch.bind(window);
const ASSETS_STATE = {
  assets: [
    { id: 'img-1', name: '人像A', type: 'character', files: [{ id: 'f1', kind: 'image', original_name: 'a1.png', size: 10240 }] },
    { id: 'img-2', name: '人像B', type: 'character', files: [{ id: 'f2', kind: 'image', original_name: 'a2.png', size: 10240 }] },
    { id: 'img-3', name: '风景C', type: 'scene', files: [{ id: 'f3', kind: 'image', original_name: 'a3.png', size: 10240 }] },
    { id: 'img-4', name: '材质D', type: 'prop', files: [{ id: 'f4', kind: 'image', original_name: 'a4.png', size: 10240 }] },
    { id: 'vid-1', name: '镜头1 MP4', type: 'scene', files: [{ id: 'vf1', kind: 'video', original_name: 'clip1.mp4', size: 4194304, durationSec: 4 }] },
    { id: 'vid-2', name: '镜头2 MOV', type: 'scene', files: [{ id: 'vf2', kind: 'video', original_name: 'clip2.mov', size: 8388608, durationSec: 5 }] },
    { id: 'vid-3', name: '镜头3 MP4', type: 'scene', files: [{ id: 'vf3', kind: 'video', original_name: 'clip3.mp4', size: 6291456, durationSec: 4 }] },
  ],
};

window.fetch = async (url, init) => {
  const path = String(url);
  if (path === '/omnimux/model-catalog') {
    return new Response(JSON.stringify(CATALOG), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (path === '/omnimux/assets/state') {
    return new Response(JSON.stringify(ASSETS_STATE), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return ORIG_FETCH(url, init);
};

injectMediaViewerStyles();
injectFlowAlignmentStyles();
const store = getGlobalMediaViewerStore();
window.__viewerStore = store;
const rootEl = document.getElementById('root');
window.__composerReady = true;
createRoot(rootEl).render(React.createElement('div', { className: 'qa-stage' },
  React.createElement(MediaViewerComposer, { initialMode: 'image', onDirectSubmit: () => {} }),
));
`;

  const bundleOut = join(tmpDir, 'composer-e2e.js');
  await esbuild.build({
    stdin: { contents: entrySource, resolveDir: pluginsRoot, loader: 'jsx' },
    bundle: true,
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

  const bundleCode = readFileSync(bundleOut, 'utf8');
  const themeCss = loadHostThemeCss();
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Slot Multi-select Contract QA</title>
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
      font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    }
    #root, .qa-stage {
      position: relative;
      width: 100%;
      height: 100%;
      background: var(--dsw-alias-bg-base);
    }
  </style>
</head>
<body data-ds-dark-theme="true">
  <div id="root"></div>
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
    '--window-size=920,820',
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
      } catch (err) {
        console.warn?.('[slot-multiselect-qa] read DevToolsActivePort:', err?.message || err);
      }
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
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected page CDP target');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  let seq = 0;
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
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
  await send('DOM.enable');

  const evaluate = async (expression) => {
    const out = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) {
      throw new Error(`Browser exception: ${JSON.stringify(out.exceptionDetails)}`);
    }
    return out.result?.value;
  };

  return { proc, ws, send, evaluate };
}

export async function runSlotMultiselectBrowserQa({ evidenceDir = null } = {}) {
  const scratchDir = mkdtempSync(join(tmpdir(), 'omnimux-slot-qa-'));
  const targetEvidenceDir = evidenceDir || join(scratchDir, 'evidence');
  mkdirSync(targetEvidenceDir, { recursive: true });

  const pngBytes = readFileSync(join(repoRoot, 'plugins/plugins/omnimux-viewer/assets/screenshot-1-media.png'));
  const mp4Bytes = readFileSync(join(repoRoot, 'plugins/plugins/omnimux/test-support/generation-feedback/fixture-video.mp4'));
  const html = await buildBundleHtml(scratchDir);

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/omnimux/assets/library/preview') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const fileId = u.searchParams.get('file') || '';
      if (fileId.startsWith('vf')) {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': String(mp4Bytes.length),
          'accept-ranges': 'bytes',
        });
        res.end(mp4Bytes);
        return;
      }
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(pngBytes.length) });
      res.end(pngBytes);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const { port } = server.address();
  const chrome = await launchChrome(join(scratchDir, 'profile'));

  try {
    await chrome.send('Emulation.setDeviceMetricsOverride', {
      width: 920,
      height: 820,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await chrome.send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
    await chrome.evaluate(`
      new Promise((resolve) => {
        const tick = () => {
          if (window.__composerReady && document.querySelector('.omx-slot-btn')) resolve(true);
          else setTimeout(tick, 40);
        };
        tick();
      })
    `);

    const capturePng = async (name) => {
      const { data } = await chrome.send('Page.captureScreenshot', { format: 'png' });
      const filePath = join(targetEvidenceDir, name);
      writeFileSync(filePath, Buffer.from(data, 'base64'));
      return name;
    };

    // 1. Dark Wide: Muse Image multi-select 4 images -> pile + hover expand + delete reflow
    await chrome.evaluate(`document.querySelector('.omx-slot-btn').click()`);
    await chrome.evaluate(`
      new Promise((resolve) => {
        const tick = () => {
          if (document.querySelectorAll('.omx-ref-picker-check-btn').length >= 4) resolve(true);
          else setTimeout(tick, 40);
        };
        tick();
      })
    `);
    const musePickerCheck = await chrome.evaluate(`(async () => {
      const waitFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
      const btns = [...document.querySelectorAll('.omx-ref-picker-check-btn')].slice(0, 4);
      for (const b of btns) {
        b.click();
        await waitFrame();
      }
      const input = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      const chips = [...document.querySelectorAll('.omx-ref-picker-contract-chip')].map((el) => el.textContent);
      const pop = document.querySelector('.omx-ref-picker-popover').getBoundingClientRect();
      const root = document.querySelector('.omx-mv-composer-root').getBoundingClientRect();
      return {
        multiple: input.multiple,
        acceptHasHeic: input.accept.includes('.heic'),
        confirmText: document.querySelector('.omx-ref-picker-confirm-btn')?.textContent,
        noticeText: document.querySelector('[role="status"]')?.textContent || '',
        chips,
        hasMidDot: document.querySelector('.omx-ref-picker-popover').innerText.includes('·'),
        alignedLeft: Math.abs(pop.left - root.left) < 2,
        alignedRight: Math.abs(pop.right - root.right) < 2,
      };
    })()`);
    assert.equal(musePickerCheck.multiple, true);
    assert.equal(musePickerCheck.acceptHasHeic, true);
    assert.equal(musePickerCheck.confirmText, '添加 4 项');
    assert.equal(musePickerCheck.hasMidDot, false);
    assert.equal(musePickerCheck.alignedLeft, true);
    assert.equal(musePickerCheck.alignedRight, true);

    const shot1 = await capturePng('01-dark-wide-image-multiselect.png');

    await chrome.evaluate(`document.querySelector('.omx-ref-picker-confirm-btn').click()`);
    const pileCheck = await chrome.evaluate(`(async () => {
      await new Promise((r) => setTimeout(r, 80));
      const group = document.querySelector('.omx-slot-group');
      const rect = group.getBoundingClientRect();
      return {
        countBadge: group.querySelector('.omx-slot-count')?.textContent,
        cardCount: group.querySelectorAll('.omx-slot-card').length,
        isPiled: group.classList.contains('is-piled'),
        hasStatusNotice: Boolean(document.querySelector('[role="status"]')),
        cx: Math.round(rect.left + rect.width / 2),
        cy: Math.round(rect.top + rect.height / 2),
      };
    })()`);
    assert.equal(pileCheck.countBadge, '4');
    assert.equal(pileCheck.cardCount, 4);
    assert.equal(pileCheck.isPiled, true);
    assert.equal(pileCheck.hasStatusNotice, false);

    // Hover to expand pile via real CDP mouse event
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pileCheck.cx, y: pileCheck.cy });
    const expandCheck = await chrome.evaluate(`
      new Promise((resolve) => setTimeout(() => {
        const group = document.querySelector('.omx-slot-group');
        const row = document.querySelector('.omx-slot-row');
        const root = document.querySelector('.omx-mv-composer-root');
        resolve({
          isOpen: group.classList.contains('is-open'),
          rowFitsComposer: row.getBoundingClientRect().right <= root.getBoundingClientRect().right,
        });
      }, 220))
    `);
    assert.equal(expandCheck.isOpen, true);
    assert.equal(expandCheck.rowFitsComposer, true);
    const shot2 = await capturePng('02-dark-wide-pile-expanded.png');

    // Delete 1 card while expanded -> stays 3 piled
    await chrome.evaluate(`document.querySelector('.omx-slot-remove').click()`);
    const afterRemoveCount = await chrome.evaluate(`document.querySelectorAll('.omx-slot-card').length`);
    assert.equal(afterRemoveCount, 3);

    // 2. Native file input batch upload via CDP DOM.setFileInputFiles
    await chrome.evaluate(`document.querySelector('.omx-slot-btn').click()`);
    const domDoc = await chrome.send('DOM.getDocument', { depth: -1 });
    const inputNode = await chrome.send('DOM.querySelector', {
      nodeId: domDoc.root.nodeId,
      selector: '.omx-ref-picker-popover input[type="file"]',
    });
    await chrome.send('DOM.setFileInputFiles', {
      nodeId: inputNode.nodeId,
      files: [
        join(repoRoot, 'plugins/plugins/omnimux-viewer/assets/screenshot-1-media.png'),
        join(repoRoot, 'plugins/plugins/omnimux-viewer/assets/screenshot-2-office.png'),
      ],
    });
    const afterCdpUploadCount = await chrome.evaluate(`
      new Promise((resolve) => setTimeout(() => {
        resolve(document.querySelectorAll('.omx-slot-card').length);
      }, 150))
    `);
    assert.equal(afterCdpUploadCount, 5);

    // 3. Light theme + narrow viewport + Seedance 2.5 video multi-select & decoded <video>
    await chrome.evaluate(`document.body.removeAttribute('data-ds-dark-theme')`);
    await chrome.send('Emulation.setDeviceMetricsOverride', {
      width: 440,
      height: 820,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await chrome.evaluate(`document.querySelectorAll('.omx-external-mode-btn')[1].click()`);
    await chrome.evaluate(`
      new Promise((resolve) => {
        const tick = () => {
          const btns = document.querySelectorAll('.omx-slot-btn');
          if (btns.length >= 2) resolve(true);
          else setTimeout(tick, 40);
        };
        tick();
      })
    `);
    // Click second slot button (reference_videos)
    await chrome.evaluate(`document.querySelectorAll('.omx-slot-btn')[1].click()`);
    await chrome.evaluate(`
      new Promise((resolve) => {
        const tick = () => {
          const videos = [...document.querySelectorAll('.omx-ref-picker-asset-thumb video')];
          if (videos.length >= 3 && videos.every((v) => v.readyState >= 2 && v.videoWidth > 0)) resolve(true);
          else setTimeout(tick, 60);
        };
        tick();
      })
    `);
    const videoPickerCheck = await chrome.evaluate(`(async () => {
      const waitFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
      const checks = [...document.querySelectorAll('.omx-ref-picker-check-btn')].slice(0, 3);
      for (const b of checks) {
        b.click();
        await waitFrame();
      }
      const input = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      const chips = [...document.querySelectorAll('.omx-ref-picker-contract-chip')].map((el) => el.textContent);
      const pop = document.querySelector('.omx-ref-picker-popover').getBoundingClientRect();
      return {
        multiple: input.multiple,
        accept: input.accept,
        chips,
        confirmText: document.querySelector('.omx-ref-picker-confirm-btn')?.textContent,
        noticeText: document.querySelector('[role="status"]')?.textContent || '',
        withinViewport: pop.left >= 0 && pop.right <= 440,
        hasMidDot: document.querySelector('.omx-ref-picker-popover').innerText.includes('·'),
        decodedVideoCount: [...document.querySelectorAll('.omx-ref-picker-asset-thumb video')].filter((v) => v.videoWidth > 0).length,
      };
    })()`);
    assert.equal(videoPickerCheck.multiple, true);
    assert.ok(videoPickerCheck.accept.includes('.mov'));
    assert.equal(videoPickerCheck.confirmText, '添加 3 项');
    assert.equal(videoPickerCheck.withinViewport, true);
    assert.equal(videoPickerCheck.hasMidDot, false);
    assert.ok(videoPickerCheck.decodedVideoCount >= 3);

    const shot3 = await capturePng('03-light-narrow-video-multiselect.png');

    await chrome.evaluate(`document.querySelector('.omx-ref-picker-confirm-btn').click()`);
    const videoPileCheck = await chrome.evaluate(`(async () => {
      await new Promise((r) => setTimeout(r, 80));
      const videoGroup = document.querySelectorAll('.omx-slot-group')[1];
      return {
        isPiled: videoGroup.classList.contains('is-piled'),
        countBadge: videoGroup.querySelector('.omx-slot-count')?.textContent,
        cardVideos: videoGroup.querySelectorAll('.omx-slot-card video').length,
      };
    })()`);
    assert.equal(videoPileCheck.isPiled, true);
    assert.equal(videoPileCheck.countBadge, '3');
    assert.equal(videoPileCheck.cardVideos, 3);

    const shot4 = await capturePng('04-light-narrow-video-pile.png');

    const report = {
      status: 'PASS_SCOPED',
      issue: 476,
      viewports: ['920x820-dark', '440x820-light'],
      checks: {
        musePickerCheck,
        pileCheck,
        expandCheck,
        afterRemoveCount,
        afterCdpUploadCount,
        videoPickerCheck,
        videoPileCheck,
      },
      screenshots: [shot1, shot2, shot3, shot4],
    };
    writeFileSync(join(targetEvidenceDir, 'qa-report.json'), JSON.stringify(report, null, 2));
    return report;
  } finally {
    try { chrome.ws.close(); } catch (err) { console.warn?.('[slot-multiselect-qa] close ws:', err?.message || err); }
    try { chrome.proc.kill('SIGKILL'); } catch (err) { console.warn?.('[slot-multiselect-qa] kill chrome:', err?.message || err); }
    await new Promise((res) => server.close(res));
    rmSync(scratchDir, { recursive: true, force: true });
  }
}
