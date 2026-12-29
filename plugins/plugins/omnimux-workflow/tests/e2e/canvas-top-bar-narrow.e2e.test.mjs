/**
 * Real-browser E2E acceptance for top canvas toolbar responsive layout:
 * Verifies production CanvasEditor (lib/canvas.js) with pinned vendored DSH theme
 * (design-platform.css + scrollbar.css, no global border-box reset) across
 * 1280x860 (dark & light), 560x800 (long page title), 390x844 (dark & light,
 * open zoom popover + 200% zoom, page dropdown layering, minimap offset),
 * and 320x700 (ultra-narrow capsule wrapping).
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBundledSnapshot } from '../../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../../omnimux/src/catalog/list.js';

const plugin = fileURLToPath(new URL('../..', import.meta.url));
const root = fileURLToPath(new URL('../../../../../', import.meta.url));

function extractTarText(archive, entryPath) {
  return execFileSync('tar', ['-xOzf', archive, entryPath], {
    encoding: 'utf8',
    maxBuffer: 12 * 1024 * 1024,
  });
}

async function loadVendoredTheme() {
  const pin = JSON.parse(await readFile(join(root, 'dsh-version.json'), 'utf8')).dsh;
  const archive = join(
    root,
    'app',
    dirname(pin.runtimeSource),
    `deepseek-ai-dsh-client-ui-theme-${pin.runtimePackageVersion}.tgz`,
  );

  let designCss = null;
  try {
    const direct = extractTarText(archive, 'package/src/styles/design-platform.css');
    if (direct.includes('--dsw-')) designCss = direct;
  } catch {
    const bundle = extractTarText(archive, 'package/lib/client.js');
    const matched = bundle.match(/var design_platform_css_default\s*=\s*("(?:[^"\\]|\\.)*")/)?.[1] ?? null;
    if (matched) designCss = JSON.parse(matched);
  }
  assert.ok(designCss, 'The pinned DSH theme archive must carry design-platform.css');

  let scrollbarCss = '';
  try {
    const direct = extractTarText(archive, 'package/src/styles/scrollbar.css');
    if (direct.includes('::-webkit-scrollbar')) scrollbarCss = direct;
  } catch {
    const bundle = extractTarText(archive, 'package/lib/client.js');
    const matched = bundle.match(/var scrollbar_css_default\s*=\s*("(?:[^"\\]|\\.)*")/)?.[1] ?? null;
    if (matched) scrollbarCss = JSON.parse(matched);
  }
  assert.ok(scrollbarCss, 'The pinned DSH theme archive must carry scrollbar.css');

  return `${designCss}\n${scrollbarCss}`;
}

async function mountFixture(run, canvasBundle, themeCss) {
  const { mountWorkflowHost } = await import(pathToFileURL(join(plugin, 'dist/index.js')).href);
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });

  const routes = [];
  const appRoot = join(run, 'workflow');
  const seams = {
    modelCatalog: { list: () => catalog },
    connection: { requestRejection: () => undefined },
  };
  const dispose = mountWorkflowHost(
    { webServer: { register(route) { routes.push(route); return () => {}; } }, get: (name) => seams[name] },
    {
      paths: {
        root: appRoot,
        workspacesDir: join(appRoot, 'workspaces'),
        executionsDir: join(appRoot, 'executions'),
        mediaDir: join(appRoot, 'media'),
      },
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
    const scenario = url.searchParams.get('scenario') ?? 'default';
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
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Canvas Top Bar Narrow E2E</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
    }

    const longWsId = workspaceIds.get('long-title');
    if (longWsId && req.method === 'GET' && pathname === `/omnimux-workflow/api/workspaces/${encodeURIComponent(longWsId)}/project-pages`) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({
        activePageId: 'page-long',
        pages: [
          {
            id: 'page-long',
            title: '超长创作页标题用于验证分栏与窄屏自动截断不重叠示例',
            canvasWorkspaceId: longWsId,
            createdAt: '2026-12-29T00:00:00.000Z',
          },
          {
            id: 'page-2',
            title: '备用创作页 2',
            canvasWorkspaceId: `${longWsId}-2`,
            createdAt: '2026-12-29T00:01:00.000Z',
          },
        ],
      }));
    }

    const route = routes.find((candidate) => pathname.startsWith(candidate.path));
    if (route) return route.handler(req, res);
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
          id: 'text-sample',
          type: 'material',
          position: { x: 100, y: 180 },
          data: {
            label: '复刻逻辑与用图边界',
            materialType: 'text',
            nodeKind: 'import',
            selectedTool: 'text-editor',
            status: 'ready',
            content: '原帖是十幅可以单独看的海报，不是分十步的教程。标题说不会拍剪，画面直接给出想拍的题材。',
            nodeWidth: 350,
            nodeHeight: 420,
            params: {},
          },
        },
      ],
      edges: [],
    });
  }

  await seedWorkspace('default', 'Top Bar Default');
  await seedWorkspace('long-title', 'Top Bar Long Title');

  return {
    origin,
    async close() {
      dispose();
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

    const rectsOverlap = (a, b, tol = 1) =>
      !(a.right <= b.left + tol || b.right <= a.left + tol || a.bottom <= b.top + tol || b.bottom <= a.top + tol);

    const task = await taskSpace(cfg.taskName);
    const page = task.page('p1');
    try {
      const readLayout = async () => {
        return await page.evaluate(() => {
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const bar = document.querySelector('.wf-canvas-top-bar');
          const pageHeader = document.querySelector('.wf-page-header-controls');
          const controls = document.querySelector('.wf-header-controls');
          const capsules = [...document.querySelectorAll('.wf-header-controls > .wf-header-capsule')];
          const buttons = [...document.querySelectorAll('.wf-header-controls .wf-header-capsule__btn, .wf-header-controls .wf-header-capsule__zoom-text')];
          const zoomPopover = document.querySelector('.wf-zoom-popover');
          const pageDropdown = document.querySelector('.wf-page-dropdown-popover');
          const minimap = document.querySelector('.wf-minimap-popover');

          let gapHitInPane = null;
          let gapHitClass = null;
          const pRect = pageHeader?.getBoundingClientRect();
          const cRect = controls?.getBoundingClientRect();
          if (pRect && cRect && cRect.left > pRect.right + 16) {
            const gx = (pRect.right + cRect.left) / 2;
            const gy = (Math.max(pRect.top, cRect.top) + Math.min(pRect.bottom, cRect.bottom)) / 2;
            const hit = document.elementFromPoint(gx, gy);
            gapHitInPane = Boolean(hit && hit !== bar && hit.closest('.react-flow__pane'));
            gapHitClass = hit?.className ?? hit?.tagName ?? null;
          }

          return {
            viewportWidth: window.innerWidth,
            bar: rect(bar),
            pageHeader: rect(pageHeader),
            controls: rect(controls),
            capsules: capsules.map((el) => rect(el)),
            buttons: buttons.map((el) => ({
              label: el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent?.trim() || '',
              rect: rect(el),
              capsuleIndex: capsules.indexOf(el.closest('.wf-header-capsule')),
            })),
            zoomText: document.querySelector('.wf-header-capsule__zoom-text')?.textContent?.trim() ?? '',
            zoomPopover: rect(zoomPopover),
            pageDropdown: rect(pageDropdown),
            pageDropdownTopHit: (() => {
              if (!pageDropdown) return null;
              const r = pageDropdown.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(20, r.height / 2));
              return Boolean(hit && pageDropdown.contains(hit));
            })(),
            minimap: rect(minimap),
            gapHitInPane,
            gapHitClass,
          };
        });
      };

      const waitReady = async () => {
        await page.waitForSelector('loc=css:.wf-page-header-controls');
        await page.waitForSelector('loc=css:.wf-header-controls');
        await new Promise((r) => setTimeout(r, 250));
      };

      const setViewport = async (width, height) => {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
        await new Promise((r) => setTimeout(r, 200));
      };

      // 1. Wide desktop 1280x860 (dark & light)
      await setViewport(1280, 860);
      await page.goto(`${cfg.origin}/?scenario=default&theme=dark`);
      await waitReady();
      const dark1280 = await readLayout();
      assert.ok(dark1280.pageHeader && dark1280.controls, 'dark-1280: top bar controls must render');
      const pMidY = (dark1280.pageHeader.top + dark1280.pageHeader.bottom) / 2;
      const cMidY = (dark1280.controls.top + dark1280.controls.bottom) / 2;
      assert.ok(Math.abs(pMidY - cMidY) <= 2, `dark-1280: expected single row alignment (${pMidY} vs ${cMidY})`);
      assert.ok(dark1280.pageHeader.right + 8 <= dark1280.controls.left, `dark-1280: expected >= 8px gap`);
      assert.ok(dark1280.pageHeader.left >= 0 && dark1280.controls.right <= 1280, 'dark-1280: must stay within [0, 1280]');
      assert.equal(dark1280.gapHitInPane, true, `dark-1280: empty gap must pass clicks through to canvas pane (hit=${dark1280.gapHitClass})`);
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/top-bar-dark-1280.png` });
      }

      await page.goto(`${cfg.origin}/?scenario=default&theme=light`);
      await waitReady();
      const light1280 = await readLayout();
      const lpMidY = (light1280.pageHeader.top + light1280.pageHeader.bottom) / 2;
      const lcMidY = (light1280.controls.top + light1280.controls.bottom) / 2;
      assert.ok(Math.abs(lpMidY - lcMidY) <= 2, `light-1280: expected single row alignment`);
      assert.ok(light1280.pageHeader.right + 8 <= light1280.controls.left, 'light-1280: expected >= 8px gap');
      assert.equal(light1280.gapHitInPane, true, `light-1280: empty gap must pass clicks through to canvas pane (hit=${light1280.gapHitClass})`);

      // 2. Medium split-pane 560x800 (dark) with long page title
      await setViewport(560, 800);
      await page.goto(`${cfg.origin}/?scenario=long-title&theme=dark`);
      await waitReady();
      const dark560 = await readLayout();
      assert.equal(rectsOverlap(dark560.pageHeader, dark560.controls), false, `dark-560: top bars must not overlap (${JSON.stringify({ p: dark560.pageHeader, c: dark560.controls })})`);
      assert.ok(dark560.pageHeader.left >= 0 && dark560.pageHeader.right <= 560, `dark-560: page header out of bounds (${JSON.stringify(dark560.pageHeader)})`);
      assert.ok(dark560.controls.left >= 0 && dark560.controls.right <= 560, `dark-560: controls out of bounds (${JSON.stringify(dark560.controls)})`);
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/top-bar-dark-560.png` });
      }

      // 3. Narrow 390x844 (dark) + open zoom popover + 200% zoom + page dropdown + minimap
      const assert390Bars = (m, label) => {
        assert.ok(m.pageHeader && m.controls, `${label}: both top bars must render`);
        assert.ok(m.pageHeader.bottom + 4 <= m.controls.top, `${label}: expected clean 2-row stack (page.bottom=${m.pageHeader.bottom}, ctrl.top=${m.controls.top})`);
        assert.equal(rectsOverlap(m.pageHeader, m.controls), false, `${label}: bars must not overlap`);
        assert.ok(m.pageHeader.left >= 8 && m.pageHeader.right <= 382, `${label}: page header must fit [8, 382] (${JSON.stringify(m.pageHeader)})`);
        assert.ok(m.controls.left >= 8 && m.controls.right <= 382, `${label}: controls must fit [8, 382] (${JSON.stringify(m.controls)})`);
        for (let i = 0; i < m.buttons.length; i++) {
          const btn = m.buttons[i];
          assert.ok(btn.rect.width > 0 && btn.rect.height > 0, `${label}: button ${btn.label} must be visible`);
          assert.ok(btn.rect.left >= 0 && btn.rect.right <= 390, `${label}: button ${btn.label} overflows viewport (${JSON.stringify(btn.rect)})`);
          if (i > 0 && m.buttons[i - 1].capsuleIndex === btn.capsuleIndex) {
            assert.equal(rectsOverlap(m.buttons[i - 1].rect, btn.rect, 0.5), false, `${label}: adjacent buttons overlap (${m.buttons[i - 1].label} vs ${btn.label})`);
          }
        }
      };

      await setViewport(390, 844);
      await page.goto(`${cfg.origin}/?scenario=default&theme=dark`);
      await waitReady();
      const dark390 = await readLayout();
      assert390Bars(dark390, 'dark-390');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/top-bar-dark-390.png` });
      }

      // Open zoom popover & switch to 200%
      await page.click('loc=css:[data-testid="wf-zoom-trigger"]', { label: 'Open zoom popover at 390px' });
      await page.waitForSelector('loc=css:.wf-zoom-popover');
      await new Promise((r) => setTimeout(r, 150));
      const dark390ZoomOpen = await readLayout();
      assert.ok(dark390ZoomOpen.zoomPopover, 'dark-390: zoom popover must render');
      assert.ok(
        dark390ZoomOpen.zoomPopover.left >= 0 && dark390ZoomOpen.zoomPopover.right <= 390,
        `dark-390: zoom popover clipped (${JSON.stringify(dark390ZoomOpen.zoomPopover)})`,
      );
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/top-bar-dark-390-popover.png` });
      }

      await page.click('loc=css:[data-testid="wf-zoom-preset-200"]', { label: 'Set zoom to 200%' });
      await new Promise((r) => setTimeout(r, 250));
      const dark390Zoom200 = await readLayout();
      assert.equal(dark390Zoom200.zoomText, '200%', 'dark-390: zoom preset 200% must apply');
      assert390Bars(dark390Zoom200, 'dark-390-zoom-200');

      // Open page dropdown popover and verify it renders above controls without clipping
      await page.click('loc=css:.wf-page-header-capsule', { label: 'Open page dropdown at 390px' });
      await page.waitForSelector('loc=css:.wf-page-dropdown-popover');
      await new Promise((r) => setTimeout(r, 150));
      const dark390Dropdown = await readLayout();
      assert.ok(dark390Dropdown.pageDropdown, 'dark-390: page dropdown must render');
      assert.ok(
        dark390Dropdown.pageDropdown.left >= 0 && dark390Dropdown.pageDropdown.right <= 390,
        `dark-390: page dropdown clipped (${JSON.stringify(dark390Dropdown.pageDropdown)})`,
      );
      assert.equal(dark390Dropdown.pageDropdownTopHit, true, 'dark-390: page dropdown must stack above .wf-header-controls');
      await page.click('loc=css:.wf-page-header-capsule', { label: 'Close page dropdown' });
      await new Promise((r) => setTimeout(r, 100));

      // Open minimap popover and verify it sits cleanly below controls
      await page.click('loc=css:.wf-header-controls button[title="小地图"]', { label: 'Open minimap at 390px' });
      await page.waitForSelector('loc=css:.wf-minimap-popover');
      await new Promise((r) => setTimeout(r, 150));
      const dark390Minimap = await readLayout();
      assert.ok(dark390Minimap.minimap, 'dark-390: minimap popover must render');
      assert.ok(
        dark390Minimap.minimap.top >= dark390Minimap.controls.bottom - 1,
        `dark-390: minimap must sit below controls (minimap.top=${dark390Minimap.minimap.top}, ctrl.bottom=${dark390Minimap.controls.bottom})`,
      );
      assert.ok(
        dark390Minimap.minimap.left >= 0 && dark390Minimap.minimap.right <= 390,
        `dark-390: minimap clipped (${JSON.stringify(dark390Minimap.minimap)})`,
      );

      // 3b. Narrow 390x844 (light)
      await page.goto(`${cfg.origin}/?scenario=default&theme=light`);
      await waitReady();
      const light390 = await readLayout();
      assert390Bars(light390, 'light-390');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/top-bar-light-390.png` });
      }

      // 4. Ultra-narrow 320x700 (dark)
      await setViewport(320, 700);
      await page.goto(`${cfg.origin}/?scenario=default&theme=dark`);
      await waitReady();
      const dark320 = await readLayout();
      assert.equal(rectsOverlap(dark320.pageHeader, dark320.controls), false, 'dark-320: top bars must not overlap');
      assert.ok(dark320.pageHeader.left >= 0 && dark320.pageHeader.right <= 320, `dark-320: page header out of bounds (${JSON.stringify(dark320.pageHeader)})`);
      assert.ok(dark320.controls.left >= 0 && dark320.controls.right <= 320, `dark-320: controls out of bounds (${JSON.stringify(dark320.controls)})`);
      assert.equal(dark320.capsules.length, 2, 'dark-320: expected two header capsules');
      assert.ok(
        dark320.capsules[1].top >= dark320.capsules[0].bottom - 1,
        `dark-320: expected header capsules to wrap vertically (cap1=${JSON.stringify(dark320.capsules[0])}, cap2=${JSON.stringify(dark320.capsules[1])})`,
      );
      for (const cap of dark320.capsules) {
        assert.ok(cap.right <= dark320.controls.right + 0.5, `dark-320: capsule overflows controls right edge (${JSON.stringify({ cap, ctrl: dark320.controls })})`);
      }
      for (let i = 0; i < dark320.buttons.length; i++) {
        const btn = dark320.buttons[i];
        assert.ok(btn.rect.width > 0 && btn.rect.height > 0, `dark-320: button ${btn.label} must be visible`);
        assert.ok(btn.rect.left >= 0 && btn.rect.right <= 320, `dark-320: button ${btn.label} overflows viewport (${JSON.stringify(btn.rect)})`);
        if (i > 0 && dark320.buttons[i - 1].capsuleIndex === btn.capsuleIndex) {
          assert.equal(rectsOverlap(dark320.buttons[i - 1].rect, btn.rect, 0.5), false, `dark-320: adjacent buttons overlap (${dark320.buttons[i - 1].label} vs ${btn.label})`);
        }
      }
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/top-bar-dark-320.png` });
      }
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

test('top canvas toolbar adapts cleanly without overlap across desktop, split-pane, 390px, and 320px viewports', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'omnimux-topbar-narrow-e2e-'));
  let fixture = null;
  try {
    const evidenceDir = process.env.OMNIMUX_EVIDENCE_DIR || null;
    if (evidenceDir) {
      await mkdir(evidenceDir, { recursive: true });
    }
    const canvasBundle = await readFile(join(plugin, 'lib/canvas.js'));
    const themeCss = await loadVendoredTheme();
    fixture = await mountFixture(scratch, canvasBundle, themeCss);
    await driveBrowser({
      origin: fixture.origin,
      evidenceDir,
      taskName: `OmniMux Top Bar Narrow E2E ${randomUUID().slice(0, 8)}`,
    });
  } finally {
    if (fixture) await fixture.close();
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
