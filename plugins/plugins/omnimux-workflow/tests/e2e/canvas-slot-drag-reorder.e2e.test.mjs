/**
 * Real-browser E2E acceptance for Issue #1214:
 * Production bundle (`dist/index.js` + `lib/canvas.js`) + vendored DSH theme + ego-browser.
 * Covers image multi-ref drag swap, mixed video multi-ref cross-modality drag swap,
 * first/last frame pair drag swap, @ref + @Image1/@Image2 chip sync, dark/light themes,
 * and 390px narrow viewport layout. Screenshots saved strictly outside the repository.
 */
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBundledSnapshot } from '../../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../../omnimux/src/catalog/list.js';

const plugin = fileURLToPath(new URL('../..', import.meta.url));
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const screenshotDir = process.env.SLOT_DRAG_QA_DIR || '';

async function loadVendoredTheme() {
  const pin = JSON.parse(await readFile(join(root, 'dsh-version.json'), 'utf8')).dsh;
  const archive = join(
    root,
    'app',
    dirname(pin.runtimeSource),
    `deepseek-ai-dsh-client-ui-theme-${pin.runtimePackageVersion}.tgz`,
  );
  let css = null;
  try {
    const direct = execFileSync('tar', ['-xOzf', archive, 'package/src/styles/design-platform.css'], {
      encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024,
    });
    if (direct.includes('--dsw-')) css = JSON.stringify(direct);
  } catch {
    const bundle = execFileSync('tar', ['-xOzf', archive, 'package/lib/client.js'], {
      encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024,
    });
    css = bundle.match(/var design_platform_css_default\s*=\s*("(?:[^"\\]|\\.)*")/)?.[1] ?? null;
  }
  assert.ok(css, 'Pinned DSH theme archive must provide design-platform.css');
  return JSON.parse(css);
}

function makeSilentWav() {
  const wav = Buffer.alloc(44);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(0, 40);
  return wav;
}

async function mountFixture(run, canvasBundle, themeCss) {
  const { mountWorkflowHost } = await import(pathToFileURL(join(plugin, 'dist/index.js')).href);
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });
  const pngA = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGP4z8BAEmIY1TCqYfhqAACZ6A/+cR6S9wAAAABJRU5ErkJggg==', 'base64');
  // Distinct blue 16x16 PNG (created via zlib deflate of RGB 37,99,235) for clear visual contrast in screenshots
  const pngB = (() => {
    const crcTable = new Uint32Array(256).map((_, n) => {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      return c >>> 0;
    });
    const crc32 = (buf) => {
      let c = 0xffffffff;
      for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
      const t = Buffer.from(type, 'ascii');
      const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
      return Buffer.concat([len, t, data, crc]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc(16 * (1 + 16 * 3));
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const i = y * (1 + 16 * 3) + 1 + x * 3;
        raw[i] = 37; raw[i + 1] = 99; raw[i + 2] = 235;
      }
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  })();
  const wav = makeSilentWav();

  const routes = [];
  const appRoot = join(run, 'workflow');
  const seams = {
    modelCatalog: { list: () => catalog },
    connection: { requestRejection: () => undefined },
  };
  const dispose = mountWorkflowHost(
    { webServer: { register(route) { routes.push(route); return () => {}; } }, get: (name) => seams[name] },
    {
      paths: { root: appRoot, workspacesDir: join(appRoot, 'workspaces'), executionsDir: join(appRoot, 'executions'), mediaDir: join(appRoot, 'media') },
      libraryRoot: join(run, 'library'),
      gatewayMode: 'omnimux',
      env: {},
    },
  );

  const workspaceIds = new Map();
  let origin = '';
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    const pathname = url.pathname;
    const scenario = url.searchParams.get('scenario') ?? 'mixed';
    res.setHeader('cache-control', 'no-store');
    if (pathname === '/canvas.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(canvasBundle);
    }
    if (pathname === '/boot.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(
        `globalThis.__omnimuxWorkflowCanvas.mountCanvas(document.getElementById('root'), ${JSON.stringify({
          workspaceId: workspaceIds.get(scenario),
          locale: 'zh',
        })});`,
      );
    }
    if (pathname === '/theme.css') {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
      return res.end(themeCss);
    }
    if (pathname === '/fixture/a.png' || pathname === '/fixture/b.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(pathname.endsWith('a.png') ? pngA : pngB);
    }
    if (pathname === '/fixture/audio.wav') {
      res.writeHead(200, { 'content-type': 'audio/wav' });
      return res.end(wav);
    }
    if (pathname === '/') {
      const dark = url.searchParams.get('theme') === 'dark';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Slot Drag Reorder QA</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
    }
    const route = routes.find((r) => pathname.startsWith(r.path));
    if (route) return route.handler(req, res);
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  async function api(path, method = 'GET', body) {
    const res = await fetch(`${origin}/omnimux-workflow${path}`, {
      method,
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    assert.ok(res.ok, `${method} ${path} failed ${res.status}: ${text}`);
    return text ? JSON.parse(text) : null;
  }

  // Pick a real listed video model supporting video_multi_ref with image + audio slots, or fallback to multi_reference image model.
  const multiModel = catalog.models.find((m) =>
    m.operations?.some((op) => op.id === 'video_multi_ref' && op.listed && op.inputs?.some((i) => i.type === 'image') && op.inputs?.some((i) => i.type === 'audio')),
  );
  const pairModel = catalog.models.find((m) =>
    m.operations?.some((op) => op.id === 'first_last_frame' && op.listed),
  );
  const fallbackImgModel = catalog.models.find((m) =>
    m.operations?.some((op) => op.id === 'multi_reference' && op.listed),
  );
  const isVideo = Boolean(multiModel);
  const modelId = multiModel?.id ?? fallbackImgModel?.id ?? catalog.defaults?.image ?? catalog.models[0].id;
  const multiOp = multiModel ? 'video_multi_ref' : 'multi_reference';
  const routingGroup = multiModel?.channelGroups?.find((g) => g.default)?.id ?? multiModel?.channelGroups?.[0]?.id;

  const created = await api('/api/workspaces', 'POST', { name: 'slot-drag-mixed' });
  const wsId = created.workspace?.id ?? created.id;
  assert.ok(wsId, 'workspace id returned');
  workspaceIds.set('mixed', wsId);

  const mediaA = `${origin}/fixture/a.png`;
  const mediaB = `${origin}/fixture/b.png`;
  const mediaAud = `${origin}/fixture/audio.wav`;

  const nodes = [
    {
      id: 'img-a',
      type: 'material',
      position: { x: 40, y: 80 },
      data: {
        label: '场景图.png',
        materialType: 'image',
        nodeKind: 'import',
        selectedTool: 'import',
        status: 'ready',
        mediaUrl: mediaA,
        mimeType: 'image/png',
        sizeBytes: pngA.length,
        mediaAssets: [{ type: 'image', url: mediaA, mimeType: 'image/png', sizeBytes: pngA.length }],
        params: {},
      },
    },
    {
      id: 'img-b',
      type: 'material',
      position: { x: 40, y: 270 },
      data: {
        label: '人物图.png',
        materialType: 'image',
        nodeKind: 'import',
        selectedTool: 'import',
        status: 'ready',
        mediaUrl: mediaB,
        mimeType: 'image/png',
        sizeBytes: pngB.length,
        mediaAssets: [{ type: 'image', url: mediaB, mimeType: 'image/png', sizeBytes: pngB.length }],
        params: {},
      },
    },
    ...(isVideo ? [{
      id: 'aud-1',
      type: 'material',
      position: { x: 40, y: 460 },
      data: {
        label: '配音.wav',
        materialType: 'audio',
        nodeKind: 'import',
        selectedTool: 'import',
        status: 'ready',
        mediaUrl: mediaAud,
        mimeType: 'audio/wav',
        sizeBytes: wav.length,
        mediaAssets: [{ type: 'audio', url: mediaAud, mimeType: 'audio/wav', sizeBytes: wav.length }],
        params: {},
      },
    }] : []),
    {
      id: 'gen-1',
      type: 'material',
      position: { x: 420, y: 120 },
      selected: true,
      data: {
        label: '生成节点',
        materialType: isVideo ? 'video' : 'image',
        nodeKind: 'generate',
        selectedTool: isVideo ? 'video-generation' : 'image-to-image',
        status: 'empty',
        inputBindingVersion: 1,
        autoOperationId: null,
        params: {
          model: modelId,
          operation: multiOp,
          ...(routingGroup ? { routing: { strategy: 'auto', allowedGroups: [routingGroup] } } : {}),
        },
        prompt: isVideo
          ? '以 @ref[img-a:0:场景图.png] 为底，融合 @Image2，配音 @ref[aud-1:2:配音.wav]'
          : '以 @ref[img-a:0:场景图.png] 为底，融合 @Image2',
      },
    },
  ];
  const edges = [
    { id: 'e-img-a', source: 'img-a', target: 'gen-1', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
    { id: 'e-img-b', source: 'img-b', target: 'gen-1', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
    ...(isVideo ? [{ id: 'e-aud-1', source: 'aud-1', target: 'gen-1', sourceHandle: 'out', targetHandle: 'in', type: 'animated' }] : []),
  ];

  await api(`/api/workspaces/${encodeURIComponent(wsId)}`, 'PUT', {
    expectedVersion: 0,
    nodes,
    edges,
  });

  if (pairModel) {
    const pairCreated = await api('/api/workspaces', 'POST', { name: 'slot-drag-pair' });
    const pairWsId = pairCreated.workspace?.id ?? pairCreated.id;
    workspaceIds.set('pair', pairWsId);
    const pairRouting = pairModel.channelGroups?.find((g) => g.default)?.id ?? pairModel.channelGroups?.[0]?.id;
    await api(`/api/workspaces/${encodeURIComponent(pairWsId)}`, 'PUT', {
      expectedVersion: 0,
      nodes: [
        nodes[0],
        nodes[1],
        {
          id: 'gen-pair',
          type: 'material',
          position: { x: 420, y: 120 },
          selected: true,
          data: {
            label: '首尾帧节点',
            materialType: 'video',
            nodeKind: 'generate',
            selectedTool: 'video-generation',
            status: 'empty',
            inputBindingVersion: 1,
            autoOperationId: null,
            params: {
              model: pairModel.id,
              operation: 'first_last_frame',
              ...(pairRouting ? { routing: { strategy: 'auto', allowedGroups: [pairRouting] } } : {}),
            },
            prompt: '从 @ref[img-a:0:场景图.png] 过渡到 @ref[img-b:1:人物图.png]',
          },
        },
      ],
      edges: [
        { id: 'ep-1', source: 'img-a', target: 'gen-pair', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
        { id: 'ep-2', source: 'img-b', target: 'gen-pair', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
      ],
    });
  }

  return {
    origin,
    wsId,
    hasAudio: isVideo,
    hasPair: Boolean(pairModel),
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      dispose?.();
    },
  };
}

test('real-browser slot drag reorder updates badges, ghost, @ref/@Image chips, dark/light themes, and 390px layout', async () => {
  const run = await mkdtemp(join(tmpdir(), 'omnimux-slot-drag-e2e-'));
  const canvasBundle = await readFile(join(plugin, 'lib/canvas.js'), 'utf8');
  const themeCss = await loadVendoredTheme();
  const fixture = await mountFixture(run, canvasBundle, themeCss);
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  const script = `
const task = await createTaskSpace(${JSON.stringify(`slot-drag-e2e-${Date.now()}`)});
const page = task.page('p1');
const results = {};
try {
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
  await page.goto(${JSON.stringify(`${fixture.origin}/?scenario=mixed&theme=dark`)});
  await page.waitForSelector('[data-slot-drop-id]', { timeout: 15000 });
  await page.waitForTimeout(300);

  const before = await page.evaluate(() => ({
    edges: [...document.querySelectorAll('[data-slot-drop-id]')].map((el) => el.getAttribute('data-slot-edge')),
    badges: [...document.querySelectorAll('.wf-slot-well__ordinal')].map((el) => el.textContent),
    tokens: [...document.querySelectorAll('.wf-prompt-token')].map((el) => ({
      kind: el.getAttribute('data-token-kind'),
      nodeId: el.getAttribute('data-node-id'),
      slotIndex: el.getAttribute('data-slot-index'),
      label: el.querySelector('.wf-prompt-token__label')?.textContent,
    })),
  }));
  results.before = before;

  const rects = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-slot-drop-id]')];
    const r0 = els[0].getBoundingClientRect();
    const r1 = els[1].getBoundingClientRect();
    return {
      ax: r0.left + r0.width / 2, ay: r0.top + r0.height / 2,
      bx: r1.left + r1.width / 2, by: r1.top + r1.height / 2,
    };
  });

  await page.mouse.move(rects.ax, rects.ay);
  await page.mouse.down();
  await page.mouse.move((rects.ax + rects.bx) / 2, (rects.ay + rects.by) / 2, { steps: 6 });
  await page.mouse.move(rects.bx, rects.by, { steps: 6 });
  results.midDrag = await page.evaluate(() => ({
    hasGhost: Boolean(document.querySelector('.wf-slot-well-ghost')),
    hasDragging: Boolean(document.querySelector('[data-slot-dragging="true"]')),
    hasTarget: Boolean(document.querySelector('[data-slot-drop-target="true"]')),
  }));
  ${screenshotDir ? `await page.screenshot({ path: ${JSON.stringify(join(screenshotDir, '01-dark-mid-drag.png'))} });` : ''}
  await page.mouse.up();
  await page.waitForTimeout(300);

  results.afterDark = await page.evaluate(() => ({
    edges: [...document.querySelectorAll('[data-slot-drop-id]')].map((el) => el.getAttribute('data-slot-edge')),
    badges: [...document.querySelectorAll('.wf-slot-well__ordinal')].map((el) => el.textContent),
    tokens: [...document.querySelectorAll('.wf-prompt-token')].map((el) => ({
      kind: el.getAttribute('data-token-kind'),
      nodeId: el.getAttribute('data-node-id'),
      slotIndex: el.getAttribute('data-slot-index'),
      label: el.querySelector('.wf-prompt-token__label')?.textContent,
    })),
  }));
  ${screenshotDir ? `await page.screenshot({ path: ${JSON.stringify(join(screenshotDir, '02-dark-after-swap.png'))} });` : ''}
  results.hoverAfterDrop = await page.evaluate(() => Boolean(document.querySelector('.wf-slot-hover-preview')));

  ${fixture.hasAudio ? `
  const crossRects = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-slot-drop-id]')];
    const r0 = els[0].getBoundingClientRect();
    const r2 = els[2].getBoundingClientRect();
    return {
      ax: r2.left + r2.width / 2, ay: r2.top + r2.height / 2,
      bx: r0.left + r0.width / 2, by: r0.top + r0.height / 2,
    };
  });
  await page.mouse.move(crossRects.ax, crossRects.ay);
  await page.mouse.down();
  await page.mouse.move((crossRects.ax + crossRects.bx) / 2, (crossRects.ay + crossRects.by) / 2, { steps: 6 });
  await page.mouse.move(crossRects.bx, crossRects.by, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  results.afterCrossSwap = await page.evaluate(() => ({
    edges: [...document.querySelectorAll('[data-slot-drop-id]')].map((el) => el.getAttribute('data-slot-edge')),
    badges: [...document.querySelectorAll('.wf-slot-well__ordinal')].map((el) => el.textContent),
    tokens: [...document.querySelectorAll('.wf-prompt-token')].map((el) => ({
      nodeId: el.getAttribute('data-node-id'),
      slotIndex: el.getAttribute('data-slot-index'),
      label: el.querySelector('.wf-prompt-token__label')?.textContent,
    })),
  }));
  ${screenshotDir ? `await page.screenshot({ path: ${JSON.stringify(join(screenshotDir, '02a-dark-cross-modality.png'))} });` : ''}
  ` : ''}

  // Wait briefly for debounced workspace autosave before light-theme reload.
  await page.waitForTimeout(1600);

  ${fixture.hasPair ? `
  await page.goto(${JSON.stringify(`${fixture.origin}/?scenario=pair&theme=dark`)});
  await page.waitForSelector('[data-slot-drop-id]', { timeout: 15000 });
  await page.waitForTimeout(300);
  const pairRects = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-slot-drop-id]')];
    const r0 = els[0].getBoundingClientRect();
    const r1 = els[1].getBoundingClientRect();
    return {
      before: els.map((el) => el.getAttribute('data-slot-edge')),
      ax: r0.left + r0.width / 2, ay: r0.top + r0.height / 2,
      bx: r1.left + r1.width / 2, by: r1.top + r1.height / 2,
    };
  });
  await page.mouse.move(pairRects.ax, pairRects.ay);
  await page.mouse.down();
  await page.mouse.move((pairRects.ax + pairRects.bx) / 2, (pairRects.ay + pairRects.by) / 2, { steps: 6 });
  await page.mouse.move(pairRects.bx, pairRects.by, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  results.pair = {
    before: pairRects.before,
    after: await page.evaluate(() => [...document.querySelectorAll('[data-slot-drop-id]')].map((el) => el.getAttribute('data-slot-edge'))),
    afterTokens: await page.evaluate(() => [...document.querySelectorAll('.wf-prompt-token')].map((el) => ({
      nodeId: el.getAttribute('data-node-id'),
      slotIndex: el.getAttribute('data-slot-index'),
      label: el.querySelector('.wf-prompt-token__label')?.textContent,
    }))),
  };
  ${screenshotDir ? `await page.screenshot({ path: ${JSON.stringify(join(screenshotDir, '02b-pair-after-swap.png'))} });` : ''}
  ` : ''}

  await page.goto(${JSON.stringify(`${fixture.origin}/?scenario=mixed&theme=light`)});
  await page.waitForSelector('.react-flow__node[data-id="gen-1"]', { timeout: 15000 });
  await page.waitForTimeout(300);
  // Workspace autosave does not persist selected: true; click gen-1 if ConfigPanel is closed.
  const hasSlotWellBeforeClick = await page.evaluate(() => Boolean(document.querySelector('[data-slot-drop-id]')));
  if (!hasSlotWellBeforeClick) {
    const nodeCenter = await page.evaluate(() => {
      const el = document.querySelector('.react-flow__node[data-id="gen-1"]');
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    assert.ok(nodeCenter, 'gen-1 node must be present after reload');
    await page.mouse.click(nodeCenter.x, nodeCenter.y);
  }
  await page.waitForSelector('[data-slot-drop-id]', { timeout: 15000 });
  await page.waitForTimeout(300);
  results.reloadedLight = await page.evaluate(() => ({
    edges: [...document.querySelectorAll('[data-slot-drop-id]')].map((el) => el.getAttribute('data-slot-edge')),
    badges: [...document.querySelectorAll('.wf-slot-well__ordinal')].map((el) => el.textContent),
    tokens: [...document.querySelectorAll('.wf-prompt-token')].map((el) => ({
      nodeId: el.getAttribute('data-node-id'),
      slotIndex: el.getAttribute('data-slot-index'),
      label: el.querySelector('.wf-prompt-token__label')?.textContent,
    })),
  }));
  ${screenshotDir ? `await page.screenshot({ path: ${JSON.stringify(join(screenshotDir, '03-light-reloaded.png'))} });` : ''}

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('[aria-label="自适应视图"]')?.click());
  await page.waitForTimeout(250);
  const hasSlotWellNarrow = await page.evaluate(() => Boolean(document.querySelector('[data-slot-drop-id]')));
  if (!hasSlotWellNarrow) {
    const nodeCenter = await page.evaluate(() => {
      const el = document.querySelector('.react-flow__node[data-id="gen-1"]');
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    if (nodeCenter) {
      await page.mouse.click(nodeCenter.x, nodeCenter.y);
      await page.waitForSelector('[data-slot-drop-id]', { timeout: 15000 });
      await page.waitForTimeout(200);
    }
  }
  results.narrowOverflow = await page.evaluate(() => {
    const panel = document.querySelector('.wf-panel-shell');
    const r = panel?.getBoundingClientRect();
    return {
      panelWidth: r ? Math.round(r.width) : 0,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  ${screenshotDir ? `await page.screenshot({ path: ${JSON.stringify(join(screenshotDir, '04-narrow-390.png'))} });` : ''}
  await page.cdp('Emulation.clearDeviceMetricsOverride');
  console.log(JSON.stringify(results));
} finally {
  await task.finish({ keep: [] });
}
`;

  try {
    const raw = await new Promise((resolve, reject) => {
      const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`ego-browser timed out\nstdout: ${stdout}\nstderr: ${stderr}`));
      }, 60000);
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`ego-browser exited ${code}\nstdout: ${stdout}\nstderr: ${stderr}`));
        else resolve(stdout);
      });
      child.stdin.end(script);
    });
    const jsonLine = raw.trim().split('\n').reverse().find((line) => line.startsWith('{'));
    assert.ok(jsonLine, `Missing JSON result from ego-browser: ${raw}`);
    const results = JSON.parse(jsonLine);

    assert.equal(results.midDrag.hasGhost, true, 'ghost must appear mid-drag');
    assert.equal(results.midDrag.hasDragging, true, 'source well must show dragging state');
    assert.equal(results.midDrag.hasTarget, true, 'target well must highlight mid-drag');
    assert.equal(results.afterDark.edges[0], results.before.edges[1], 'first two wells swapped');
    assert.equal(results.afterDark.edges[1], results.before.edges[0], 'first two wells swapped');
    assert.equal(results.afterDark.tokens[0].label, '图片 2', '@ref chip updated to 图片 2');
    assert.equal(results.afterDark.tokens[0].slotIndex, '1', '@ref stored slotIndex updated to 1');
    assert.equal(results.afterDark.tokens[1].nodeId, 'img-a', '@Image2 live-rebound to img-a');
    assert.equal(results.hoverAfterDrop, false, 'hover preview must not flash open immediately after drop');
    if (results.afterCrossSwap) {
      assert.deepEqual(results.afterCrossSwap.edges, ['e-aud-1', 'e-img-a', 'e-img-b'], 'audio dragged to first cross-modality slot');
      assert.equal(results.afterCrossSwap.tokens[2].label, '音频 1', '@ref audio token updated to 音频 1');
      assert.equal(results.afterCrossSwap.tokens[2].slotIndex, '0', '@ref audio stored slotIndex updated to 0');
    }
    if (results.pair) {
      assert.deepEqual(results.pair.after, [results.pair.before[1], results.pair.before[0]], 'pair wells swapped');
      assert.equal(results.pair.afterTokens[0].slotIndex, '1', 'pair first @ref slotIndex swapped to 1');
      assert.equal(results.pair.afterTokens[1].slotIndex, '0', 'pair second @ref slotIndex swapped to 0');
    }
    assert.deepEqual(
      results.reloadedLight.edges,
      results.afterCrossSwap?.edges ?? results.afterDark.edges,
      'reordered slot order must persist across light-theme reload',
    );
    assert.equal(results.narrowOverflow.docOverflow, false, 'zero horizontal overflow at 390px');
    if (screenshotDir) {
      await writeFile(join(screenshotDir, 'qa-report.json'), JSON.stringify(results, null, 2));
    }
  } finally {
    await fixture.close();
    await rm(run, { recursive: true, force: true });
  }
});
