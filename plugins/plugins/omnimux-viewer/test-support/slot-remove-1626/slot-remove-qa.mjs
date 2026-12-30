import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  --dsw-font-family: -apple-system, BlinkMacSystemFont, sans-serif;
}
body {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(255, 255, 255);
  --dsw-alias-bg-layer-3: rgb(255, 255, 255);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.24);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-border-l4: rgba(0, 0, 0, 0.16);
  --dsw-alias-brand-primary: rgb(15, 17, 21);
  --dsw-alias-button-contrast-fill: rgb(97, 102, 107);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-primary-inverted: rgb(255, 255, 255);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-state-error-primary: rgb(236, 19, 19);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.5);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.2);
  --dsw-alias-brand-primary: rgb(249, 250, 251);
  --dsw-alias-button-contrast-fill: rgb(249, 250, 251);
  --dsw-alias-label-on-color: rgb(255, 255, 255);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-primary-inverted: rgb(53, 54, 56);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-state-error-primary: rgb(242, 90, 90);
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
    if (!existsSync(filePath)) return { css: FALLBACK_HOST_THEME_CSS, source: 'fallback-exact-tokens', files: ['FALLBACK_HOST_THEME_CSS'] };
    loaded.push(readFileSync(filePath, 'utf8'));
    usedFiles.push(name);
  }
  return { css: loaded.join('\n'), source: 'host-submodule', files: usedFiles };
}

function makePortraitDataUrl(bg, accent, hair) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 112"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${bg}"/><stop offset="100%" stop-color="${accent}"/></linearGradient></defs><rect width="80" height="112" fill="url(#g)"/><path d="M16 112 C18 72, 62 72, 64 112 Z" fill="#f8f9fb"/><ellipse cx="40" cy="46" rx="19" ry="23" fill="${hair}"/><ellipse cx="40" cy="48" rx="13" ry="16" fill="#f4d5c6"/><circle cx="35" cy="45" r="1.8" fill="#1f1b1d"/><circle cx="45" cy="45" r="1.8" fill="#1f1b1d"/><path d="M36 54 Q40 57 44 54" stroke="#c86b6b" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function buildBundleHtml(tmpDir) {
  const img1 = makePortraitDataUrl('#e2d2a8', '#7e5a4c', '#1f1b1d');
  const img2 = makePortraitDataUrl('#68747c', '#2e3338', '#222224');
  const img3 = makePortraitDataUrl('#9db7d5', '#4c6381', '#2a2220');
  const img4 = makePortraitDataUrl('#d4a7ad', '#7c4c53', '#1c1819');

  const entrySource = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MediaSlotGroup } from './plugins/omnimux-viewer/src/media-viewer/MediaSlotGroup.jsx';
import { injectMediaViewerStyles } from './plugins/omnimux-viewer/src/media-viewer/styles.js';

injectMediaViewerStyles();

const IMG_SLOT = { key: 'image:ref', slot: 'ref', type: 'image', role: 'reference', max: 4, durationMax: null, allowedMimes: [], label: '' };
const VID_SLOT = { key: 'video:ref', slot: 'vref', type: 'video', role: 'reference', max: 2, durationMax: null, allowedMimes: [], label: '' };
const AUD_SLOT = { key: 'audio:ref', slot: 'aref', type: 'audio', role: 'reference', max: 1, durationMax: null, allowedMimes: [], label: '' };
const SINGLE_SLOT = { key: 'image:single', slot: 'single', type: 'image', role: 'reference', max: 1, durationMax: null, allowedMimes: [], label: '' };

function App() {
  const [stripImgs, setStripImgs] = useState([
    { id: 'c0', name: 'portrait-a.png', type: 'image/png', url: ${JSON.stringify(img1)} },
    { id: 'c1', name: 'portrait-b.png', type: 'image/png', url: ${JSON.stringify(img2)} },
  ]);
  const [badgeImgs, setBadgeImgs] = useState([
    { id: 'b0', name: 'annotated.png', type: 'image/png', url: ${JSON.stringify(img3)}, markBadge: '标记 1' },
  ]);
  const [singleImgs, setSingleImgs] = useState([
    { id: 's0', name: 'single.png', type: 'image/png', url: ${JSON.stringify(img4)} },
  ]);
  const [piledImgs, setPiledImgs] = useState([
    { id: 'p0', name: 'p0.png', type: 'image/png', url: ${JSON.stringify(img1)} },
    { id: 'p1', name: 'p1.png', type: 'image/png', url: ${JSON.stringify(img2)} },
    { id: 'p2', name: 'p2.png', type: 'image/png', url: ${JSON.stringify(img3)} },
  ]);

  return (
    <div className="qa-wrap">
      <section className="qa-case" data-case="strip">
        <div className="qa-label">多卡并排与视频音频空槽</div>
        <div className="omx-mv-composer-root qa-composer">
          <div className="omx-mv-prompt-row">
            <div className="omx-slot-row">
              <MediaSlotGroup slot={IMG_SLOT} items={stripImgs} onChange={setStripImgs} />
              <MediaSlotGroup slot={VID_SLOT} items={[]} onChange={() => {}} />
              <MediaSlotGroup slot={AUD_SLOT} items={[]} onChange={() => {}} />
            </div>
            <div className="omx-mv-prompt-box">
              <textarea className="omx-mv-prompt-textarea" rows={2} readOnly value="描述要生成的视频画面与动作节奏" />
            </div>
          </div>
        </div>
      </section>

      <section className="qa-case" data-case="badge-and-max1">
        <div className="qa-label">角标卡片与最右单卡</div>
        <div className="omx-mv-composer-root qa-composer">
          <div className="omx-mv-prompt-row">
            <div className="omx-slot-row">
              <MediaSlotGroup slot={SINGLE_SLOT} items={badgeImgs} onChange={setBadgeImgs} />
              <MediaSlotGroup slot={SINGLE_SLOT} items={singleImgs} onChange={setSingleImgs} />
            </div>
            <div className="omx-mv-prompt-box">
              <textarea className="omx-mv-prompt-textarea" rows={2} readOnly value="描述想对当前图片做的修改" />
            </div>
          </div>
        </div>
      </section>

      <section className="qa-case" data-case="piled">
        <div className="qa-label">满 3 张叠卡摊开</div>
        <div className="omx-mv-composer-root qa-composer">
          <div className="omx-mv-prompt-row">
            <div className="omx-slot-row">
              <MediaSlotGroup slot={IMG_SLOT} items={piledImgs} onChange={setPiledImgs} />
            </div>
            <div className="omx-mv-prompt-box">
              <textarea className="omx-mv-prompt-textarea" rows={2} readOnly value="参考这组人物与光线风格" />
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
`;

  const bundleOut = join(tmpDir, 'slot-remove-qa.js');
  await esbuild.build({
    stdin: { contents: entrySource, resolveDir: pluginsRoot, loader: 'jsx' },
    bundle: true,
    format: 'iife',
    outfile: bundleOut,
    nodePaths: [join(repoRoot, 'node_modules'), join(pluginsRoot, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
  });

  const bundleCode = readFileSync(bundleOut, 'utf8');
  const theme = loadHostThemeCss();
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Slot Remove Anchor QA</title>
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
    .qa-wrap, .qa-wrap * {
      box-sizing: border-box;
    }
    .qa-wrap {
      padding: 20px 16px;
      display: flex;
      flex-direction: column;
      gap: 20px;
      max-width: 720px;
      margin: 0 auto;
    }
    .qa-case {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .qa-label {
      font-size: 12px;
      color: var(--dsw-alias-label-secondary);
    }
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
        const port = Number(readFileSync(portFile, 'utf8').split('\n')[0].trim());
        if (Number.isInteger(port) && port > 0) finish(resolvePort, port);
      } catch (err) {
        console.warn?.('[slot-remove-qa] read DevToolsActivePort:', err?.message || err);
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

async function hoverPoint(send, x, y, delayMs = 240) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await wait(delayMs);
}

async function inspectCard(evaluate, caseSelector, cardIndex = 0) {
  return evaluate(`(() => {
    const sec = document.querySelector(${JSON.stringify(caseSelector)});
    const row = sec.querySelector('.omx-slot-row');
    const cards = Array.from(sec.querySelectorAll('.omx-slot-card'));
    const card = cards.at(${cardIndex});
    const nextCard = cards.at(${cardIndex + 1}) || null;
    const addBtn = sec.querySelector('.omx-slot-btn');
    const btn = card.querySelector('.omx-slot-remove');
    const media = card.querySelector('.omx-slot-card-media');
    const badge = card.querySelector('.omx-slot-badge-mark');
    const rowRect = row.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const nextRect = nextCard ? nextCard.getBoundingClientRect() : null;
    const badgeRect = badge ? badge.getBoundingClientRect() : null;
    const cs = getComputedStyle(btn);
    const cardCs = getComputedStyle(card);
    const mediaCs = media ? getComputedStyle(media) : null;
    const addCs = addBtn ? getComputedStyle(addBtn) : null;
    const toBox = (r) => r ? ({
      left: Number(r.left.toFixed(2)),
      top: Number(r.top.toFixed(2)),
      right: Number(r.right.toFixed(2)),
      bottom: Number(r.bottom.toFixed(2)),
      width: Number(r.width.toFixed(2)),
      height: Number(r.height.toFixed(2)),
    }) : null;
    return {
      cardCount: cards.length,
      rowRect: toBox(rowRect),
      cardRect: toBox(cardRect),
      btnRect: toBox(btnRect),
      nextRect: toBox(nextRect),
      badgeRect: toBox(badgeRect),
      btnStyle: {
        width: cs.width,
        height: cs.height,
        borderRadius: cs.borderRadius,
        cornerShape: cs.cornerShape || null,
        supportsCornerShape: CSS.supports('corner-shape', 'round'),
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        borderColor: cs.borderColor,
        opacity: cs.opacity,
        pointerEvents: cs.pointerEvents,
        backdropFilter: cs.backdropFilter,
        transform: cs.transform,
      },
      cardStyle: {
        overflow: cardCs.overflow,
        zIndex: Number(cardCs.zIndex),
      },
      mediaStyle: mediaCs ? {
        overflow: mediaCs.overflow,
        borderRadius: mediaCs.borderRadius,
      } : null,
      addZIndex: addCs ? Number(addCs.zIndex) : null,
      checks: {
        straddlesTopRight: btnRect.top < cardRect.top && btnRect.right > cardRect.right,
        horizontalOverlapPx: Number((cardRect.right - btnRect.left).toFixed(2)),
        notClippedByRow: btnRect.top >= rowRect.top && btnRect.right <= rowRect.right,
        noOverlapNextCard: nextRect ? btnRect.right <= nextRect.left : true,
        badgeOverlapPx: badgeRect ? {
          x: Number(Math.max(0, Math.min(badgeRect.right, btnRect.right) - Math.max(badgeRect.left, btnRect.left)).toFixed(2)),
          y: Number(Math.max(0, Math.min(badgeRect.bottom, btnRect.bottom) - Math.max(badgeRect.top, btnRect.top)).toFixed(2)),
        } : null,
      },
    };
  })()`);
}

async function getCenter(evaluate, selector, index = 0) {
  const pt = await evaluate(`(() => {
    const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).at(${index});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(pt, `Expected element ${selector} at index ${index}`);
  return pt;
}

async function capturePng(send, dir, filename) {
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const target = join(dir, filename);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(target, Buffer.from(data, 'base64'));
  return filename;
}

export async function runSlotRemoveBrowserQa({ screenshotDir = null, evidencePath = null } = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omx-slot-remove-qa-'));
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

    browser = await launchChrome(join(tmpDir, 'profile'), 920, 680);
    const { send, evaluate } = browser;
    await send('Emulation.setDeviceMetricsOverride', { width: 920, height: 680, deviceScaleFactor: 2, mobile: false });
    await send('Page.navigate', { url });
    await wait(300);

    // 1. Dark theme strip hover card 0
    const stripCard0Pt = await getCenter(evaluate, '[data-case="strip"] .omx-slot-card', 0);
    await hoverPoint(send, stripCard0Pt.x, stripCard0Pt.y);
    const darkStrip = await inspectCard(evaluate, '[data-case="strip"]', 0);
    const darkBadgeRest = await inspectCard(evaluate, '[data-case="badge-and-max1"]', 0);
    const darkMax1Rest = await inspectCard(evaluate, '[data-case="badge-and-max1"]', 1);
    const darkShot = await capturePng(send, screenshotDir, 'slot-remove-qa-dark.png');

    // Hover directly on remove button (danger red state)
    const stripRemove0Pt = await getCenter(evaluate, '[data-case="strip"] .omx-slot-card .omx-slot-remove', 0);
    await hoverPoint(send, stripRemove0Pt.x, stripRemove0Pt.y);
    const darkRemoveHover = await inspectCard(evaluate, '[data-case="strip"]', 0);

    // Reduced motion hover scale check
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await wait(120);
    const reducedMotionHover = await inspectCard(evaluate, '[data-case="strip"]', 0);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await wait(80);

    // Badge card hover
    const badgeCardPt = await getCenter(evaluate, '[data-case="badge-and-max1"] .omx-slot-card', 0);
    await hoverPoint(send, badgeCardPt.x, badgeCardPt.y);
    const darkBadgeHover = await inspectCard(evaluate, '[data-case="badge-and-max1"]', 0);

    // Piled 3 cards fanned open
    const piledGroupPt = await getCenter(evaluate, '[data-case="piled"] .omx-slot-group', 0);
    await hoverPoint(send, piledGroupPt.x, piledGroupPt.y, 260);
    const piledCard1Pt = await getCenter(evaluate, '[data-case="piled"] .omx-slot-card', 1);
    await hoverPoint(send, piledCard1Pt.x, piledCard1Pt.y, 240);
    const darkPiled = await inspectCard(evaluate, '[data-case="piled"]', 1);

    // Real click on card 0 remove button in strip removes card 0 and keeps card 1
    const expectedRemainingSrc = await evaluate(`Array.from(document.querySelectorAll('[data-case="strip"] .omx-slot-card img')).at(1)?.getAttribute('src') ?? null`);
    await hoverPoint(send, stripCard0Pt.x, stripCard0Pt.y, 200);
    const clickPt = await getCenter(evaluate, '[data-case="strip"] .omx-slot-card .omx-slot-remove', 0);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clickPt.x, y: clickPt.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clickPt.x, y: clickPt.y, button: 'left', clickCount: 1 });
    await wait(180);
    const stripAfterClick = await evaluate(`(() => {
      const imgs = Array.from(document.querySelectorAll('[data-case="strip"] .omx-slot-card img'));
      return { count: imgs.length, firstSrc: imgs.at(0)?.getAttribute('src') ?? null };
    })()`);
    const remainingMatchesCard1 = Boolean(expectedRemainingSrc) && stripAfterClick.firstSrc === expectedRemainingSrc;

    // 2. Light theme
    await send('Page.navigate', { url });
    await wait(300);
    await evaluate('document.body.removeAttribute("data-ds-dark-theme")');
    await wait(120);
    const lightCard0Pt = await getCenter(evaluate, '[data-case="strip"] .omx-slot-card', 0);
    await hoverPoint(send, lightCard0Pt.x, lightCard0Pt.y);
    const lightStrip = await inspectCard(evaluate, '[data-case="strip"]', 0);
    const lightShot = await capturePng(send, screenshotDir, 'slot-remove-qa-light.png');

    const lightRemove0Pt = await getCenter(evaluate, '[data-case="strip"] .omx-slot-card .omx-slot-remove', 0);
    await hoverPoint(send, lightRemove0Pt.x, lightRemove0Pt.y);
    const lightRemoveHover = await inspectCard(evaluate, '[data-case="strip"]', 0);

    // 3. Narrow 390px viewport (dark theme), rightmost max=1 card hovered
    await send('Page.navigate', { url });
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 2, mobile: true });
    await wait(300);
    const narrowMax1Pt = await getCenter(evaluate, '[data-case="badge-and-max1"] .omx-slot-card', 1);
    await hoverPoint(send, narrowMax1Pt.x, narrowMax1Pt.y);
    const narrowMax1 = await inspectCard(evaluate, '[data-case="badge-and-max1"]', 1);
    const narrowShot = await capturePng(send, screenshotDir, 'slot-remove-qa-narrow.png');

    const report = {
      task: 'viewer-slot-remove-anchor',
      issue: '#1626',
      verifiedAt: new Date().toISOString(),
      environment: 'headless-chromium',
      themeSource: built.themeSource,
      themeFiles: built.themeFiles,
      themesTested: ['dark', 'light'],
      narrowViewportTested: '390x700',
      screenshots: [darkShot, lightShot, narrowShot].filter(Boolean),
      scenarios: {
        darkStrip,
        darkRemoveHover: {
          backgroundColor: darkRemoveHover.btnStyle.backgroundColor,
          color: darkRemoveHover.btnStyle.color,
          transform: darkRemoveHover.btnStyle.transform,
          btnRect: darkRemoveHover.btnRect,
        },
        reducedMotionHoverTransform: reducedMotionHover.btnStyle.transform,
        darkBadgeRest: darkBadgeRest.checks,
        darkBadgeHover,
        darkMax1Rest: darkMax1Rest.checks,
        darkPiled,
        stripAfterClickCount: stripAfterClick.count,
        stripAfterClick: {
          count: stripAfterClick.count,
          remainingMatchesCard1,
          firstSrcDigestLen: stripAfterClick.firstSrc ? stripAfterClick.firstSrc.length : 0,
          expectedRemainingSrcDigestLen: expectedRemainingSrc ? expectedRemainingSrc.length : 0,
        },
        lightStrip,
        lightRemoveHover: {
          backgroundColor: lightRemoveHover.btnStyle.backgroundColor,
          color: lightRemoveHover.btnStyle.color,
          transform: lightRemoveHover.btnStyle.transform,
          btnRect: lightRemoveHover.btnRect,
        },
        narrowMax1,
      },
      untestedItems: ['Electron live desktop Dev window post-merge sync pending'],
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
          try { browser.proc.kill('SIGKILL'); } catch (err) { console.warn?.('[slot-remove-qa] sigkill:', err?.message || err); }
          resolveExit();
        }, 3000);
        browser.proc.once('exit', () => { clearTimeout(timer); resolveExit(); });
        try { browser.proc.kill('SIGTERM'); } catch (err) { console.warn?.('[slot-remove-qa] sigterm:', err?.message || err); clearTimeout(timer); resolveExit(); }
      });
    }
    server?.close();
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (err) {
      console.warn?.('[slot-remove-qa] cleanup tmpDir:', err?.message || err);
    }
  }
}

const isCli = Boolean(process.argv.at(1)) && import.meta.url === pathToFileURL(resolve(process.argv.at(1))).href;
if (isCli) {
  const screenshotDir = process.env.OMX_QA_SHOT_DIR || null;
  const evidencePath = process.env.OMX_QA_EVIDENCE_PATH || join(repoRoot, 'docs/evidence/viewer-slot-remove-anchor-qa.json');
  runSlotRemoveBrowserQa({ screenshotDir, evidencePath })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
