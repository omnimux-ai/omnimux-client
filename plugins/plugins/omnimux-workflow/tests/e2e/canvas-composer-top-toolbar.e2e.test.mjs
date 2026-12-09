/**
 * Real-browser E2E acceptance for Issue #799:
 * Verifies the two-row ConfigPanel prompt header layout (action toolbar above slot row),
 * updated Chinese button labels ("画布参考" & "预设提示词"), empty-slot omission,
 * interactive flows (Canvas Reference banner, opaque Prompt Presets modal, expand toggle),
 * and light/dark + 640px narrow viewport geometry using production bundles + vendored DSH theme + ego-browser.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBundledSnapshot } from '../../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../../omnimux/src/catalog/list.js';

const plugin = fileURLToPath(new URL('../..', import.meta.url));
const root = fileURLToPath(new URL('../../../../../', import.meta.url));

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

async function mountFixture(run, canvasBundle, themeCss) {
  const { mountWorkflowHost } = await import(pathToFileURL(join(plugin, 'dist/index.js')).href);
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });
  const pngA = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGP4z8BAEmIY1TCqYfhqAACZ6A/+cR6S9wAAAABJRU5ErkJggg==',
    'base64',
  );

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
    const scenario = url.searchParams.get('scenario') ?? 'multi-dark';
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
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Top Toolbar E2E</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
    }
    if (pathname === '/assets/ref.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(pngA);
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
    const imgNodes = Array.from({ length: 10 }, (_, idx) => ({
      id: `img-${idx + 1}`,
      type: 'material',
      position: { x: 40, y: 20 + idx * 70 },
      data: {
        label: `素材_${idx + 1}.png`,
        materialType: 'image',
        nodeKind: 'import',
        selectedTool: 'image-import',
        status: 'ready',
        mediaUrl: `${origin}/assets/ref.png`,
        mimeType: 'image/png',
        sizeBytes: pngA.length,
        mediaAssets: [{ type: 'image', url: `${origin}/assets/ref.png`, mimeType: 'image/png', sizeBytes: pngA.length }],
        params: {},
      },
    }));
    await api(`/api/workspaces/${ws}`, 'PUT', {
      expectedVersion: 0,
      nodes: [
        ...imgNodes,
        {
          id: 'target-multi',
          type: 'material',
          position: { x: 420, y: 140 },
          data: {
            label: 'Seedance 全能参考',
            materialType: 'video',
            nodeKind: 'generate',
            selectedTool: 'video-generation',
            status: 'empty',
            prompt: '测试提示词文案',
            inputBindingVersion: 1,
            autoOperationId: null,
            params: { model: 'seedance-2-5', operation: 'video_multi_ref' },
            slotBindings: {
              reference_images: imgNodes.map((n, i) => ({
                edgeId: `e-${i + 1}`,
                sourceNodeId: n.id,
                role: 'reference',
                pinned: true,
                ordinal: i,
              })),
            },
          },
        },
        {
          id: 'target-empty',
          type: 'material',
          position: { x: 420, y: 540 },
          data: {
            label: '文生视频空卡槽',
            materialType: 'video',
            nodeKind: 'generate',
            selectedTool: 'video-generation',
            status: 'empty',
            prompt: '',
            inputBindingVersion: 1,
            autoOperationId: null,
            params: { model: 'wan-3.0', operation: 'text_to_video', routing: { allowedGroups: ['wan-3.0-720p'] } },
            slotBindings: {},
          },
        },
      ],
      edges: imgNodes.map((n, i) => ({
        id: `e-${i + 1}`,
        source: n.id,
        target: 'target-multi',
        sourceHandle: 'out',
        targetHandle: 'in',
        type: 'animated',
      })),
    });
  }

  await seedWorkspace('multi-dark', 'Top Toolbar Dark');
  await seedWorkspace('multi-light', 'Top Toolbar Light');
  await seedWorkspace('multi-narrow', 'Top Toolbar Narrow');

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

    const task = await taskSpace(cfg.taskName);
    const page = task.page('p1');
    try {
      const inspectNode = async (nodeSel, expectSlots) => {
        return await page.evaluate(({ sel, wantSlots }) => {
          const panel = document.querySelector(`${sel}.selected .wf-config-panel`);
          if (!panel) return { error: 'panel not found' };
          const tb = panel.querySelector('[data-testid="wf-prompt-toolbar"]');
          const row = panel.querySelector('[data-testid="wf-prompt-slot-row"]');
          const refBtn = panel.querySelector('[data-testid="wf-pick-from-canvas-btn"]');
          const presetBtn = panel.querySelector('[data-testid="wf-prompt-preset-btn"]');
          const expandBtn = panel.querySelector('.wf-config-panel__expand-btn');
          const wells = panel.querySelectorAll('.wf-slot-well');
          const wellSizes = [...wells].map((el) => {
            const wr = el.getBoundingClientRect();
            return { w: Math.round(wr.width), h: Math.round(wr.height) };
          });
          const tbR = tb.getBoundingClientRect();
          const rowR = row ? row.getBoundingClientRect() : null;
          const refR = refBtn.getBoundingClientRect();
          const presetR = presetBtn.getBoundingClientRect();
          const expandR = expandBtn.getBoundingClientRect();
          return {
            hasToolbar: Boolean(tb),
            hasSlotRow: Boolean(row),
            slotCount: wells.length,
            allWells47: wells.length > 0 && wellSizes.every((s) => s.w === 47 && s.h === 47),
            wellSizes,
            refText: refBtn.textContent.trim(),
            presetText: presetBtn.textContent.trim(),
            chipHeight: Math.round(refR.height),
            toolbarAboveSlotRow: rowR ? tbR.bottom <= rowR.top + 0.5 : !wantSlots,
            chipsLeftToRight: refR.right <= presetR.left + 0.5,
            expandRightOfPreset: expandR.left >= presetR.right,
            sameToolbarRow: Math.abs(expandR.top - refR.top) <= 8,
            expandNearRightEdge: Math.abs(tbR.right - expandR.right) <= 2,
            refNearLeftEdge: Math.abs(refR.left - tbR.left) <= 2,
            slotWrapped: rowR ? rowR.height > 70 : false,
            horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
          };
        }, { sel: nodeSel, wantSlots: expectSlots });
      };

      // 1. Dark theme: multi-slot wrapping layout & geometry
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=multi-dark&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select dark multi-slot node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected [data-testid="wf-prompt-toolbar"]');
      await new Promise((r) => setTimeout(r, 200));
      const darkMulti = await inspectNode('.react-flow__node[data-id="target-multi"]', true);
      assert.equal(darkMulti.refText, '画布参考', 'darkMulti refPick text');
      assert.equal(darkMulti.presetText, '预设提示词', 'darkMulti preset text');
      assert.equal(darkMulti.chipHeight, 28, 'darkMulti chip height');
      assert.equal(darkMulti.slotCount, 11, 'darkMulti 10 slots + append');
      assert.equal(darkMulti.allWells47, true, 'darkMulti all slot wells measure 47x47');
      assert.equal(darkMulti.toolbarAboveSlotRow, true, 'darkMulti toolbar above slot row');
      assert.equal(darkMulti.chipsLeftToRight, true, 'darkMulti chips left-to-right');
      assert.equal(darkMulti.expandRightOfPreset, true, 'darkMulti expand button at right');
      assert.equal(darkMulti.sameToolbarRow, true, 'darkMulti expand aligned with chips');
      assert.equal(darkMulti.refNearLeftEdge, true, 'darkMulti chips anchored left');
      assert.equal(darkMulti.expandNearRightEdge, true, 'darkMulti expand anchored right');
      assert.equal(darkMulti.slotWrapped, true, 'darkMulti slot row wraps cleanly');
      await page.screenshot({ path: `${cfg.run}/01-dark-multi-slots.png` });

      // 2. Light theme: multi-slot wrapping layout & geometry
      await page.goto(`${cfg.origin}/?scenario=multi-light&theme=light`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select light multi-slot node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected [data-testid="wf-prompt-toolbar"]');
      await new Promise((r) => setTimeout(r, 200));
      const lightMulti = await inspectNode('.react-flow__node[data-id="target-multi"]', true);
      assert.equal(lightMulti.refText, '画布参考');
      assert.equal(lightMulti.presetText, '预设提示词');
      assert.equal(lightMulti.toolbarAboveSlotRow, true);
      assert.equal(lightMulti.allWells47, true, 'lightMulti all slot wells measure 47x47');
      assert.equal(lightMulti.slotWrapped, true);
      await page.screenshot({ path: `${cfg.run}/02-light-multi-slots.png` });

      // 3. Empty-slot text_to_video node: omits slot row while preserving toolbar alignment
      await page.goto(`${cfg.origin}/?scenario=multi-dark&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-empty"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-empty"] .wf-node-header', { label: 'Select empty-slot node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-empty"].selected [data-testid="wf-prompt-toolbar"]');
      await new Promise((r) => setTimeout(r, 200));
      const darkEmpty = await inspectNode('.react-flow__node[data-id="target-empty"]', false);
      assert.equal(darkEmpty.hasSlotRow, false, 'empty node omits wf-prompt-slot-row');
      assert.equal(darkEmpty.refNearLeftEdge, true, 'empty node chips remain left-aligned');
      assert.equal(darkEmpty.expandNearRightEdge, true, 'empty node expand remains right-aligned');
      await page.screenshot({ path: `${cfg.run}/03-dark-empty-slots.png` });

      // 4. Narrow 640px viewport + interactive checks
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 640, height: 820, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=multi-narrow&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select narrow multi-slot node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected [data-testid="wf-prompt-toolbar"]');
      await new Promise((r) => setTimeout(r, 200));
      const narrowMulti = await inspectNode('.react-flow__node[data-id="target-multi"]', true);
      assert.equal(narrowMulti.horizontalOverflow, false, '640px narrow viewport has no horizontal overflow');
      assert.equal(narrowMulti.toolbarAboveSlotRow, true, 'narrow viewport keeps toolbar above slots');
      assert.equal(narrowMulti.allWells47, true, 'narrowMulti all slot wells measure 47x47');
      await page.screenshot({ path: `${cfg.run}/04-dark-narrow-slots.png` });

      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
      await page.click('loc=css:[data-testid="wf-pick-from-canvas-btn"]', { label: 'Activate Canvas Reference mode' });
      await page.waitForSelector('loc=css:[data-testid="wf-ref-pick-banner"]');
      const refPressed = await page.evaluate(
        () => document.querySelector('[data-testid="wf-pick-from-canvas-btn"]')?.getAttribute('aria-pressed'),
      );
      assert.equal(refPressed, 'true', 'Canvas Reference button sets aria-pressed=true');

      await page.click('loc=css:[data-testid="wf-prompt-preset-btn"]', { label: 'Open Prompt Presets modal' });
      await page.waitForSelector('loc=css:[data-testid="wf-prompt-preset-popover"]');
      await new Promise((r) => setTimeout(r, 150));
      const modalOpaque = await page.evaluate(() => {
        const modal = document.querySelector('[data-testid="wf-prompt-preset-popover"]');
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(modal).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3] === 255;
      });
      assert.equal(modalOpaque, true, 'Prompt Presets modal surface must be opaque');

      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));
      const modalClosed = await page.evaluate(() => !document.querySelector('[data-testid="wf-prompt-preset-popover"]'));
      assert.equal(modalClosed, true, 'Escape closes Prompt Presets modal');

      await page.keyboard.press('Escape');
      await new Promise((r) => setTimeout(r, 150));
      await page.click('loc=css:.wf-config-panel__expand-btn', { label: 'Toggle expand prompt editor' });
      const expanded = await page.evaluate(() => Boolean(document.querySelector('.wf-prompt-token-editor--expanded')));
      assert.equal(expanded, true, 'Expand button toggles expanded editor');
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

test('Issue #799 real-browser E2E: top toolbar sits above wrapped/empty slot rows across dark/light/narrow viewports', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'omnimux-top-toolbar-e2e-'));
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
      taskName: `OmniMux #799 Top Toolbar E2E ${randomUUID().slice(0, 8)}`,
    });
  } finally {
    await fixture.close();
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
