/**
 * Real-browser E2E acceptance for Issue #812 (Canvas Style Library):
 * Mounts real omnimux-workflow host + spy GenerationGateway + real omnimux-assets
 * cloud/local style library routes, serves built lib/canvas.js + vendored DSH theme,
 * and drives real Chromium via ego-browser across dark/light/narrow viewports:
 * - Opens StyleLibraryModal from ConfigPanel toolbar "风格" chip
 * - Filters real categories ("2D 动漫"), search box, pack dropdown, and saves to "我的风格库"
 * - Opens detail preview overlay and checks LIFO Escape dismissal
 * - Selects a style into a 47x47 slot well, checks opaque hover preview + full prompt
 * - Submits generation on image & video nodes, asserts spy GenerationGateway receives
 *   concatenated user prompt + style prompt ONCE without internal metadata leakage
 * - Verifies reload persistence, "最近使用" tab, style removal + re-submit, light theme, and 640px viewport.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBundledSnapshot } from '../../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../../omnimux/src/catalog/list.js';
import { createCloudCatalog } from '../../../omnimux-assets/src/cloud-catalog.js';
import { createAssetsDispatcher, registerAssetsRoutes } from '../../../omnimux-assets/src/http-routes.js';
import { createArtifactStore } from '../../../omnimux-assets/src/artifacts.js';
import { createLibraryStore } from '../../../omnimux-assets/src/library.js';
import { createMappingStore } from '../../../omnimux-assets/src/mappings.js';
import { resolveAssetsPaths } from '../../../omnimux-assets/src/paths.js';
import { createTextVersionStore } from '../../../omnimux-assets/src/text-versions.js';

const plugin = fileURLToPath(new URL('../..', import.meta.url));
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const assetsPluginDir = fileURLToPath(new URL('../../../omnimux-assets', import.meta.url));
const EVIDENCE_DIR = join(root, 'docs/evidence/canvas-style-library');

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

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
  assert.ok(css, 'The pinned DSH theme archive must carry design-platform.css');
  return JSON.parse(css);
}

function rewriteStyleCatalogUrls(obj, coverBaseUrl) {
  if (Array.isArray(obj)) {
    return obj.map((item) => rewriteStyleCatalogUrls(item, coverBaseUrl));
  }
  if (obj && typeof obj === 'object') {
    const out = { ...obj };
    if (typeof out.cover_url === 'string' && out.cover_url.trim()) {
      out.cover_url = `${coverBaseUrl}?id=${encodeURIComponent(String(out.id ?? 'cover'))}`;
    }
    if (typeof out.media_url === 'string' && out.media_url.trim()) {
      out.media_url = `${coverBaseUrl}?id=${encodeURIComponent(String(out.id ?? 'media'))}`;
    }
    if (out.meta && typeof out.meta === 'object') {
      const meta = { ...out.meta };
      if (typeof meta.source_cover_url === 'string' && meta.source_cover_url.trim()) {
        meta.source_cover_url = `${coverBaseUrl}?id=${encodeURIComponent(String(out.id ?? 'scover'))}`;
      }
      if (typeof meta.source_media_url === 'string' && meta.source_media_url.trim()) {
        meta.source_media_url = `${coverBaseUrl}?id=${encodeURIComponent(String(out.id ?? 'smedia'))}`;
      }
      out.meta = meta;
    }
    return out;
  }
  return obj;
}

async function prepareOfflineStyleCatalog(runDir, originPlaceholder) {
  const srcCatalog = join(assetsPluginDir, 'cloud-catalog');
  const dstCatalog = join(runDir, 'cloud-catalog');
  await mkdir(dstCatalog, { recursive: true });
  await cp(join(srcCatalog, 'manifest.json'), join(dstCatalog, 'manifest.json'));
  await cp(join(srcCatalog, 'style'), join(dstCatalog, 'style'), { recursive: true });

  const fullIndex = JSON.parse(await readFile(join(srcCatalog, 'index.json'), 'utf8'));
  const styleIndex = rewriteStyleCatalogUrls(
    fullIndex.filter((row) => row?.category === 'style'),
    originPlaceholder,
  );
  await writeFile(join(dstCatalog, 'index.json'), JSON.stringify(styleIndex), 'utf8');

  async function walkJson(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walkJson(full);
      } else if (entry.name.endsWith('.json')) {
        const parsed = JSON.parse(await readFile(full, 'utf8'));
        const updated = rewriteStyleCatalogUrls(parsed, originPlaceholder);
        await writeFile(full, JSON.stringify(updated), 'utf8');
      }
    }
  }
  await walkJson(join(dstCatalog, 'style'));
  return dstCatalog;
}

async function mountFixture(run, canvasBundle, themeCss) {
  const { mountWorkflowHost, createMockGateway } = await import(pathToFileURL(join(plugin, 'dist/index.js')).href);
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });

  const capturedSubmits = [];
  const baseGateway = createMockGateway({
    catalog: () => catalog,
    minLatencyMs: 5,
    maxLatencyMs: 12,
  });
  const origOpenSubmission = baseGateway.submit.openWorkflowSubmission;
  const spyGateway = {
    ...baseGateway,
    submit: Object.assign(
      async (req) => {
        capturedSubmits.push(structuredClone(req));
        return baseGateway.submit(req);
      },
      {
        openWorkflowSubmission: async () => {
          const submission = await origOpenSubmission();
          const origSubSubmit = submission.submit;
          return {
            ...submission,
            submit: async (req) => {
              capturedSubmits.push(structuredClone(req));
              return origSubSubmit(req);
            },
          };
        },
      },
    ),
  };

  let origin = '';
  const routes = [];
  const webServer = {
    register(route) {
      routes.push(route);
      return () => {};
    },
  };
  const seams = {
    modelCatalog: { list: () => catalog },
    connection: { requestRejection: () => undefined },
  };

  // Mount real omnimux-assets routes backed by copied cloud-catalog + isolated local vault
  const offlineCatalogDir = await prepareOfflineStyleCatalog(run, 'http://local-stub.invalid/cover.png');
  const assetsPaths = resolveAssetsPaths({ homeDir: join(run, 'assets-home') });
  const mappings = createMappingStore({ paths: assetsPaths });
  const artifacts = createArtifactStore({ paths: assetsPaths });
  const textVersions = createTextVersionStore({ paths: assetsPaths });
  const library = createLibraryStore({
    paths: assetsPaths,
    onRemoveAsset: (assetId) => textVersions.recycleAssetSnapshots(assetId),
  });
  const cloud = createCloudCatalog({
    catalogDir: offlineCatalogDir,
    library,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map([
        ['content-type', 'image/png'],
        ['content-length', String(VALID_1X1_PNG.length)],
      ]),
      async arrayBuffer() {
        return VALID_1X1_PNG.buffer.slice(VALID_1X1_PNG.byteOffset, VALID_1X1_PNG.byteOffset + VALID_1X1_PNG.byteLength);
      },
    }),
  });
  const dispatcher = createAssetsDispatcher({
    mappings,
    artifacts,
    library,
    cloud,
    paths: assetsPaths,
  });
  const disposeAssets = registerAssetsRoutes(webServer, dispatcher, {
    getConnection: () => seams.connection,
  });

  const appRoot = join(run, 'workflow');
  const disposeWorkflow = mountWorkflowHost(
    { webServer, get: (name) => seams[name] },
    {
      paths: {
        root: appRoot,
        workspacesDir: join(appRoot, 'workspaces'),
        executionsDir: join(appRoot, 'executions'),
        mediaDir: join(appRoot, 'media'),
      },
      libraryRoot: join(run, 'library'),
      gateway: spyGateway,
      gatewayMode: 'mock',
      env: {},
    },
  );

  const workspaceIds = new Map();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    const pathname = url.pathname;
    const scenario = url.searchParams.get('scenario') ?? 'dark';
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
    if (pathname === '/') {
      const dark = url.searchParams.get('theme') === 'dark';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Style Library E2E</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
    }
    if (pathname === '/stub-cover.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(VALID_1X1_PNG);
    }
    if (pathname === '/__test/submits') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ submits: capturedSubmits }));
    }

    // Intercept cloud/media redirects to local stub PNG so browser renders zero broken covers offline
    if (pathname === '/omnimux/assets/cloud/media') {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(VALID_1X1_PNG);
    }

    const route = routes.find((candidate) => pathname.startsWith(candidate.path));
    if (route) return route.handler(req, res, {});
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  async function api(path, method = 'GET', body) {
    const res = await fetch(`${origin}/omnimux-workflow${path}`, {
      method,
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    assert.ok(res.ok, `${method} ${path} failed: ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  async function seedWorkspace(key, name) {
    const ws = (await api('/api/workspaces', 'POST', { name })).workspace.id;
    workspaceIds.set(key, ws);
    await api(`/api/workspaces/${ws}`, 'PUT', {
      expectedVersion: 0,
      nodes: [
        {
          id: 'target-img',
          type: 'material',
          position: { x: 140, y: 120 },
          data: {
            label: '文生图测试节点',
            materialType: 'image',
            nodeKind: 'generate',
            selectedTool: 'text-to-image',
            status: 'empty',
            prompt: '',
            inputBindingVersion: 1,
            autoOperationId: null,
            params: {
              model: 'gpt-image-2.5',
              operation: 'text_to_image',
              routing: { allowedGroups: ['standard'] },
            },
            slotBindings: {},
          },
        },
        {
          id: 'target-video',
          type: 'material',
          position: { x: 560, y: 120 },
          data: {
            label: '文生视频测试节点',
            materialType: 'video',
            nodeKind: 'generate',
            selectedTool: 'video-generation',
            status: 'empty',
            prompt: '',
            inputBindingVersion: 1,
            autoOperationId: null,
            params: {
              model: 'seedance-2-5',
              operation: 'text_to_video',
              routing: { allowedGroups: ['seedance-2-5-720p'] },
            },
            slotBindings: {},
          },
        },
      ],
      edges: [],
    });
  }

  await seedWorkspace('dark', 'Style Library Dark');
  await seedWorkspace('light', 'Style Library Light');
  await seedWorkspace('narrow', 'Style Library Narrow');

  return {
    origin,
    capturedSubmits,
    async close() {
      disposeAssets();
      disposeWorkflow();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function driveBrowser(config) {
  const fn = async (cfg) => {
    const assert = {
      ok(cond, msg) { if (!cond) throw new Error(msg || 'Assertion failed'); },
      equal(a, b, msg) { if (a !== b) throw new Error(`${msg || 'Expected equal'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); },
    };

    const task = await taskSpace(cfg.taskName);
    const page = task.page('p1');
    try {
      const fetchSubmits = async () => await page.evaluate(async () => {
        const res = await fetch('/__test/submits');
        return (await res.json()).submits;
      });
      const waitForSubmitCount = async (expected) => {
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          const list = await fetchSubmits();
          if (list.length >= expected) return list;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error(`Timed out waiting for submit count >= ${expected}`);
      };

      const ensureClearAboveDock = async (nodeSel) => {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const box = await page.evaluate((sel) => {
            const btn = document.querySelector(`${sel} .wf-generate-btn__send`);
            if (!btn) return { ok: true };
            const r = btn.getBoundingClientRect();
            const dockTop = document.querySelector('.wf-canvas-toolbar')?.getBoundingClientRect()?.top ?? window.innerHeight;
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            let paneX = 60;
            for (const x of [48, 80, 1180, 1220]) {
              if (document.elementFromPoint(x, 300)?.classList?.contains('react-flow__pane')) {
                paneX = x;
                break;
              }
            }
            const overlap = r.bottom - (dockTop - 28);
            return {
              ok: overlap <= 0 && Boolean(hit && (hit === btn || btn.contains(hit))),
              paneX,
              dy: Math.max(80, Math.min(160, Math.ceil(overlap) + 20)),
            };
          }, nodeSel);
          if (box.ok) break;
          await page.mouse.move(box.paneX, 380);
          await page.mouse.down({ button: 'middle' });
          await page.mouse.move(box.paneX, 380 - box.dy, { steps: 10 });
          await page.mouse.up({ button: 'middle' });
          await new Promise((r) => setTimeout(r, 150));
        }
      };

      const ensureHeaderClear = async (nodeSel) => {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const box = await page.evaluate((sel) => {
            const hdr = document.querySelector(`${sel} .wf-node-header`);
            if (!hdr) return { ok: true };
            const r = hdr.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            let paneX = 60;
            for (const x of [48, 80, 1180, 1220]) {
              if (document.elementFromPoint(x, 300)?.classList?.contains('react-flow__pane')) {
                paneX = x;
                break;
              }
            }
            return {
              ok: r.top >= 90 && Boolean(hit && (hit === hdr || hdr.contains(hit))),
              paneX,
            };
          }, nodeSel);
          if (box.ok) break;
          await page.mouse.move(box.paneX, 240);
          await page.mouse.down({ button: 'middle' });
          await page.mouse.move(box.paneX, 360, { steps: 10 });
          await page.mouse.up({ button: 'middle' });
          await new Promise((r) => setTimeout(r, 150));
        }
      };

      // 1. Dark theme: full Style Library + 47px slot + image submit + reload + clear + video submit
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=dark&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-img"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-img"] .wf-node-header', { label: 'Select image node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-img"].selected [data-testid="wf-style-library-btn"]');
      await ensureClearAboveDock('.react-flow__node[data-id="target-img"]');

      const initialState = await page.evaluate(() => {
        const panel = document.querySelector('.react-flow__node[data-id="target-img"].selected .wf-config-panel');
        const btn = panel.querySelector('[data-testid="wf-style-library-btn"]');
        const row = panel.querySelector('[data-testid="wf-prompt-slot-row"]');
        return {
          btnText: btn?.textContent?.trim(),
          btnHeight: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
          hasSlotRow: Boolean(row),
          styleSlotCount: panel.querySelectorAll('[data-testid="wf-style-slot"]').length,
        };
      });
      assert.equal(initialState.btnText, '风格', 'Style toolbar chip text');
      assert.equal(initialState.btnHeight, 28, 'Style toolbar chip height 28px');
      assert.equal(initialState.hasSlotRow, true, 'Image node shows optional reference slot row initially');
      assert.equal(initialState.styleSlotCount, 0, 'Image node has zero style slots initially');

      // Open StyleLibraryModal
      await page.click('loc=css:[data-testid="wf-style-library-btn"]', { label: 'Open Style Library modal' });
      await page.waitForSelector('loc=css:[data-testid="wf-style-modal"]');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="wf-style-card"]').length > 0, undefined, { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 250));

      const modalState = await page.evaluate(() => {
        const cardEl = document.querySelector('.wf-modal-card.wf-style-modal');
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(cardEl).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        const grid = document.querySelector('[data-testid="wf-style-grid"]');
        const cols = getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter(Boolean).length;
        const posterR = document.querySelector('.wf-style-card__poster').getBoundingClientRect();
        return {
          opaque: ctx.getImageData(0, 0, 1, 1).data[3] === 255,
          cols,
          officialActive: document.querySelector('[data-testid="wf-style-tab-official"]')?.getAttribute('aria-selected'),
          cardCount: document.querySelectorAll('[data-testid="wf-style-card"]').length,
          posterAspect: Number((posterR.width / posterR.height).toFixed(2)),
        };
      });
      assert.equal(modalState.opaque, true, 'StyleLibraryModal surface must be opaque');
      assert.equal(modalState.officialActive, 'true', 'Official Styles tab active by default');
      assert.equal(modalState.cols, 6, 'Desktop StyleLibraryModal uses 6-column poster grid');
      assert.ok(modalState.cardCount >= 12, `Expected real catalog cards loaded, got ${modalState.cardCount}`);
      assert.ok(Math.abs(modalState.posterAspect - 0.75) < 0.08, `Expected ~3:4 aspect ratio, got ${modalState.posterAspect}`);
      await page.screenshot({ path: `${cfg.run}/01-dark-style-modal.png` });

      // Filter by category "2D 动漫" -> verify cards belong to anime-2d
      await page.click('loc=css:[data-style-cat="anime-2d"]', { label: 'Filter 2D Anime category' });
      await new Promise((r) => setTimeout(r, 200));
      const catSubs = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="wf-style-card"]')].map((el) => el.getAttribute('data-style-sub')),
      );
      assert.ok(catSubs.length > 0 && catSubs.every((s) => s === 'anime-2d'), 'Category filter narrows to anime-2d');

      // Test search input & clear
      await page.click('loc=css:[data-testid="wf-style-search-toggle"]', { label: 'Expand style search input' });
      await page.waitForSelector('loc=css:[data-testid="wf-style-search-input"]');
      await page.click('loc=css:[data-testid="wf-style-search-input"]', { label: 'Focus search input' });
      await page.keyboard.insertText('赛博朋克');
      await new Promise((r) => setTimeout(r, 320));
      const searchTitles = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="wf-style-card"] .wf-style-card__title')].map((el) => el.textContent.trim()),
      );
      assert.ok(searchTitles.some((name) => name.includes('赛博朋克')), 'Search finds 赛博朋克 style');
      await page.click('loc=css:[data-testid="wf-style-search-clear"]', { label: 'Clear style search' });
      await new Promise((r) => setTimeout(r, 250));

      // Test pack filter dropdown & LIFO Escape
      await page.click('loc=css:[data-testid="wf-style-pack-filter"]', { label: 'Open pack filter menu' });
      await page.waitForSelector('loc=css:[data-testid="wf-style-pack-menu"]');
      const packMenuOpaque = await page.evaluate(() => {
        const menu = document.querySelector('[data-testid="wf-style-pack-menu"]');
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(menu).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3] === 255;
      });
      assert.equal(packMenuOpaque, true, 'Pack filter dropdown must be opaque');
      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));
      const packClosedModalOpen = await page.evaluate(() =>
        !document.querySelector('[data-testid="wf-style-pack-menu"]') && Boolean(document.querySelector('[data-testid="wf-style-modal"]')),
      );
      assert.equal(packClosedModalOpen, true, 'Escape closes pack menu without closing StyleLibraryModal');

      // Pick first card with a cover, star-save it to "我的风格库"
      const targetStyle = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid="wf-style-card"]')];
        const card = cards.find((el) => el.querySelector('.wf-style-card__poster-img')) || cards[0];
        return {
          id: card.getAttribute('data-style-id'),
          name: card.querySelector('.wf-style-card__title')?.textContent?.trim(),
        };
      });
      assert.ok(targetStyle?.id, 'Picked target style card');

      await page.hover(`loc=css:[data-style-id="${targetStyle.id}"] .wf-style-card__poster`, { label: 'Hover target style card' });
      await page.click(`loc=css:[data-style-id="${targetStyle.id}"] [data-testid="wf-style-save-btn"]`, { label: 'Star-save style to local library' });
      await new Promise((r) => setTimeout(r, 350));

      // Verify saved item in "我的风格库" tab
      await page.click('loc=css:[data-testid="wf-style-tab-my"]', { label: 'Switch to My Styles tab' });
      await new Promise((r) => setTimeout(r, 250));
      const myTitles = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="wf-style-card"] .wf-style-card__title')].map((el) => el.textContent.trim()),
      );
      assert.ok(myTitles.includes(targetStyle.name), `My Styles tab must show saved style ${targetStyle.name}`);

      // Switch back to "官方风格库", open detail preview, verify prompt, screenshot, and press Escape
      await page.click('loc=css:[data-testid="wf-style-tab-official"]', { label: 'Switch back to Official Styles tab' });
      await new Promise((r) => setTimeout(r, 250));
      await page.hover(`loc=css:[data-style-id="${targetStyle.id}"] .wf-style-card__poster`, { label: 'Hover target style card for expand' });
      await page.click(`loc=css:[data-style-id="${targetStyle.id}"] [data-testid="wf-style-expand-btn"]`, { label: 'Open style detail preview' });
      await page.waitForSelector('loc=css:[data-testid="wf-style-detail-preview"]');
      const detailPromptText = await page.evaluate(() =>
        document.querySelector('[data-testid="wf-style-detail-prompt"]')?.textContent?.trim() ?? '',
      );
      assert.ok(detailPromptText.length > 0, 'Detail preview shows non-empty style promptText');
      await page.screenshot({ path: `${cfg.run}/02-dark-detail-preview.png` });

      // Press Escape -> detail closes, modal stays open!
      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));
      const afterDetailEsc = await page.evaluate(() => ({
        detailOpen: Boolean(document.querySelector('[data-testid="wf-style-detail-preview"]')),
        modalOpen: Boolean(document.querySelector('[data-testid="wf-style-modal"]')),
      }));
      assert.equal(afterDetailEsc.detailOpen, false, 'Escape closes detail preview');
      assert.equal(afterDetailEsc.modalOpen, true, 'StyleLibraryModal stays open after detail Escape');

      // Select the style card -> attaches to 47x47 slot well without polluting user prompt editor
      await page.click(`loc=css:[data-style-id="${targetStyle.id}"]`, { label: 'Select style card' });
      await new Promise((r) => setTimeout(r, 200));
      const slotAfterSelect = await page.evaluate(() => {
        const slot = document.querySelector('.react-flow__node[data-id="target-img"] [data-testid="wf-style-slot"]');
        const editor = document.querySelector('.react-flow__node[data-id="target-img"] .wf-prompt-token-editor');
        const r = slot?.getBoundingClientRect();
        return {
          exists: Boolean(slot),
          w: r ? Math.round(r.width) : 0,
          h: r ? Math.round(r.height) : 0,
          badgeText: slot?.querySelector('.wf-slot-well__position')?.textContent?.trim(),
          editorText: editor?.textContent?.trim() ?? '',
        };
      });
      assert.equal(slotAfterSelect.exists, true, '47px style slot renders after selecting style');
      assert.equal(slotAfterSelect.w, 47, 'Style slot width equals 47px');
      assert.equal(slotAfterSelect.h, 47, 'Style slot height equals 47px');
      assert.equal(slotAfterSelect.badgeText, '风格', 'Style slot badge reads 风格');
      assert.equal(slotAfterSelect.editorText, '', 'Prompt editor stays clean without pasting style text into input');

      // Hover 47px style slot -> verify opaque hover preview & full prompt
      await page.hover('loc=css:.react-flow__node[data-id="target-img"] [data-testid="wf-style-slot"]', { label: 'Hover 47px style slot' });
      await page.waitForSelector('loc=css:[data-testid="wf-style-slot-preview"]');
      const hoverInfo = await page.evaluate(() => {
        const card = document.querySelector('.wf-style-slot-preview__card');
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(card).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return {
          opaque: ctx.getImageData(0, 0, 1, 1).data[3] === 255,
          prompt: document.querySelector('[data-testid="wf-style-slot-preview-prompt"]')?.textContent?.trim(),
        };
      });
      assert.equal(hoverInfo.opaque, true, 'Style slot hover preview surface must be opaque');
      assert.equal(hoverInfo.prompt, detailPromptText, 'Hover preview shows exact style prompt');
      await page.screenshot({ path: `${cfg.run}/03-dark-slot-and-hover.png` });

      // Type user prompt & submit generation -> verify concatenated prompt sent ONCE
      await ensureClearAboveDock('.react-flow__node[data-id="target-img"]');
      await page.click('loc=css:.react-flow__node[data-id="target-img"] .wf-prompt-token-editor', { label: 'Focus image prompt editor' });
      await page.keyboard.insertText('雨夜霓虹街头的黑猫');
      await new Promise((r) => setTimeout(r, 120));
      await page.click('loc=css:.react-flow__node[data-id="target-img"] .wf-generate-btn__send', { label: 'Submit image generation' });
      const submits1 = await waitForSubmitCount(1);
      assert.equal(submits1[0].capability, 'image', 'First submit is image generation');
      assert.ok(submits1[0].prompt.includes('雨夜霓虹街头的黑猫'), 'Submit prompt includes user text');
      assert.ok(submits1[0].prompt.includes(detailPromptText), 'Submit prompt includes style prompt context');
      assert.equal(submits1[0].prompt.split(detailPromptText).length - 1, 1, 'Style prompt concatenated ONCE');
      assert.equal(submits1[0].prompt.includes('云端来源：'), false, 'No internal metadata leakage in submit prompt');

      // Reload page -> verify persistence of style slot + verify "最近使用" tab
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-img"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-img"] .wf-node-header', { label: 'Reselect image node after reload' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-img"].selected [data-testid="wf-style-slot"]');
      await ensureClearAboveDock('.react-flow__node[data-id="target-img"]');
      const persistedId = await page.evaluate(() =>
        document.querySelector('.react-flow__node[data-id="target-img"] [data-testid="wf-style-slot"]')?.getAttribute('data-style-id'),
      );
      assert.equal(persistedId, targetStyle.id, 'Attached style persists across page reload');

      await page.click('loc=css:[data-testid="wf-style-library-btn"]', { label: 'Open Style Library for Recent tab' });
      await page.waitForSelector('loc=css:[data-testid="wf-style-modal"]');
      await page.click('loc=css:[data-testid="wf-style-tab-recent"]', { label: 'Switch to Recent tab' });
      await new Promise((r) => setTimeout(r, 150));
      const recentFirstId = await page.evaluate(() =>
        document.querySelector('[data-testid="wf-style-card"]')?.getAttribute('data-style-id'),
      );
      assert.equal(recentFirstId, targetStyle.id, 'Recent tab records last selected style at top');
      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));

      // Remove style slot via clear button -> re-submit -> verify style prompt is gone
      await page.click('loc=css:.react-flow__node[data-id="target-img"] [data-testid="wf-style-slot-clear"]', { label: 'Clear attached style' });
      await new Promise((r) => setTimeout(r, 150));
      const slotGone = await page.evaluate(() => !document.querySelector('.react-flow__node[data-id="target-img"] [data-testid="wf-style-slot"]'));
      assert.equal(slotGone, true, 'Clear button removes style slot');
      await page.click('loc=css:.react-flow__node[data-id="target-img"] .wf-generate-btn__send', { label: 'Re-submit without style' });
      const submits2 = await waitForSubmitCount(2);
      assert.ok(submits2[1].prompt.includes('雨夜霓虹街头的黑猫'), 'Second submit still keeps user prompt');
      assert.equal(submits2[1].prompt.includes(detailPromptText), false, 'Cleared style prompt no longer submitted');

      // 2. Video node submission with style attached
      await ensureHeaderClear('.react-flow__node[data-id="target-video"]');
      await page.click('loc=css:.react-flow__node[data-id="target-video"] .wf-node-header', { label: 'Select video node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-video"].selected [data-testid="wf-style-library-btn"]');
      await ensureClearAboveDock('.react-flow__node[data-id="target-video"]');
      const videoInitialHasSlotRow = await page.evaluate(() =>
        Boolean(document.querySelector('.react-flow__node[data-id="target-video"].selected [data-testid="wf-prompt-slot-row"]')),
      );
      assert.equal(videoInitialHasSlotRow, false, 'Empty text_to_video omits slot row before selecting style');
      await page.click('loc=css:.react-flow__node[data-id="target-video"] [data-testid="wf-style-library-btn"]', { label: 'Open Style Library on video node' });
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="wf-style-card"]').length > 0, undefined, { timeout: 10000 });
      await page.click(`loc=css:[data-style-id="${targetStyle.id}"]`, { label: 'Attach style to video node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-video"] [data-testid="wf-style-slot"]');
      await page.click('loc=css:.react-flow__node[data-id="target-video"] .wf-prompt-token-editor', { label: 'Focus video prompt editor' });
      await page.keyboard.insertText('镜头缓慢推进');
      await new Promise((r) => setTimeout(r, 120));
      await page.click('loc=css:.react-flow__node[data-id="target-video"] .wf-generate-btn__send', { label: 'Submit video generation' });
      const submits3 = await waitForSubmitCount(3);
      assert.equal(submits3[2].capability, 'video', 'Third submit is video generation');
      assert.ok(submits3[2].prompt.includes('镜头缓慢推进'), 'Video submit includes user text');
      assert.ok(submits3[2].prompt.includes(detailPromptText), 'Video submit includes attached style prompt');
      assert.equal(submits3[2].prompt.split(detailPromptText).length - 1, 1, 'Video style prompt concatenated ONCE');

      // 3. Light theme check & screenshot
      await page.goto(`${cfg.origin}/?scenario=light&theme=light`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-img"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-img"] .wf-node-header', { label: 'Select light node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-img"].selected [data-testid="wf-style-library-btn"]');
      await page.click('loc=css:[data-testid="wf-style-library-btn"]', { label: 'Open Light Style Library modal' });
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="wf-style-card"]').length > 0, undefined, { timeout: 10000 });
      await new Promise((r) => setTimeout(r, 200));
      const lightOpaque = await page.evaluate(() => {
        const cardEl = document.querySelector('.wf-modal-card.wf-style-modal');
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(cardEl).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3] === 255;
      });
      assert.equal(lightOpaque, true, 'Light theme StyleLibraryModal must be opaque');
      await page.screenshot({ path: `${cfg.run}/04-light-style-modal.png` });

      // 4. Narrow 640px responsive viewport check & screenshot
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 640, height: 820, deviceScaleFactor: 2, mobile: false });
      await new Promise((r) => setTimeout(r, 200));
      const narrowCheck = await page.evaluate(() => {
        const grid = document.querySelector('[data-testid="wf-style-grid"]');
        const cols = getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter(Boolean).length;
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          cols,
        };
      });
      assert.equal(narrowCheck.overflow, false, 'Narrow 640px viewport has zero horizontal overflow');
      assert.ok(narrowCheck.cols <= 3, `Expected responsive <=3 columns on 640px, got ${narrowCheck.cols}`);
      await page.screenshot({ path: `${cfg.run}/05-narrow-style-modal.png` });
    } finally {
      await task.finish({ keep: [] });
    }
  };

  await new Promise((resolve, reject) => {
    const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`ego-browser failed with ${signal ?? code}`));
    });
    child.stdin.end(`const drive = ${fn.toString()};\nawait drive(${JSON.stringify(config)});`);
  });
}

test('Issue #812 real-browser E2E: StyleLibraryModal, omnimux-assets save, 47px slot, and end-to-end prompt submission', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'omnimux-style-lib-e2e-'));
  for (const entry of ['scripts/build-host.mjs', 'scripts/build-canvas.mjs']) {
    execFileSync(process.execPath, [entry], { cwd: plugin, stdio: 'inherit' });
  }
  const canvasBundle = await readFile(join(plugin, 'lib/canvas.js'));
  const themeCss = await loadVendoredTheme();
  const fixture = await mountFixture(scratch, canvasBundle, themeCss);
  try {
    await driveBrowser({
      origin: fixture.origin,
      run: scratch,
      taskName: `OmniMux #812 Style Library E2E ${randomUUID().slice(0, 8)}`,
    });

    if (process.env.OMNIMUX_WRITE_EVIDENCE === '1') {
      await mkdir(EVIDENCE_DIR, { recursive: true });
      for (const file of [
        '01-dark-style-modal.png',
        '02-dark-detail-preview.png',
        '03-dark-slot-and-hover.png',
        '04-light-style-modal.png',
        '05-narrow-style-modal.png',
      ]) {
        await cp(join(scratch, file), join(EVIDENCE_DIR, file));
      }
    }
  } finally {
    await fixture.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
