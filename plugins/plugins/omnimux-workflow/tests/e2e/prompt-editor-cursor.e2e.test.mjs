/**
 * Real-browser E2E acceptance for prompt editor cursor & selection isolation:
 * Verifies computed cursor and user-select inside production CanvasEditor (lib/canvas.js)
 * with the pinned vendored DSH theme across dark (1280x860), light (1280x860),
 * narrow (390x844), expanded, disabled-while-running, sibling header input,
 * and floating top pill states using ego-browser.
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
    const scenario = url.searchParams.get('scenario') ?? 'active-dark';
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
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prompt Cursor E2E</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
    }
    if (pathname === '/assets/ref.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(pngA);
    }

    const disabledWs = workspaceIds.get('disabled-dark');
    if (disabledWs && req.method === 'GET') {
      const encodedWs = encodeURIComponent(disabledWs);
      const listPath = `/omnimux-workflow/api/workspaces/${encodedWs}/executions`;
      const detailPath = `/omnimux-workflow/api/workspaces/${encodedWs}/executions/exec-cursor-running`;
      if (pathname === listPath) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
          executions: [{ id: 'exec-cursor-running', workspaceId: disabledWs, status: 'running', createdAt: Date.now() }],
        }));
      }
      if (pathname === detailPath) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
          execution: {
            id: 'exec-cursor-running',
            workspaceId: disabledWs,
            mode: 'single',
            status: 'running',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            progress: { total: 1, completed: 0, running: 0, pending: 1, percentage: 0 },
            nodeStates: {
              'target-multi': { status: 'pending', startedAt: Date.now() },
            },
          },
        }));
      }
      if (pathname.startsWith(`${detailPath}/events`)) {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          connection: 'keep-alive',
        });
        res.write(': keep-alive\n\n');
        return;
      }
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
    const imgNodes = [
      {
        id: 'img-1',
        type: 'material',
        position: { x: 40, y: 80 },
        data: {
          label: '参考图1.png',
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
      },
      {
        id: 'img-2',
        type: 'material',
        position: { x: 40, y: 320 },
        data: {
          label: '参考图2.png',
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
      },
    ];
    await api(`/api/workspaces/${ws}`, 'PUT', {
      expectedVersion: 0,
      nodes: [
        ...imgNodes,
        {
          id: 'target-multi',
          type: 'material',
          position: { x: 380, y: 120 },
          data: {
            label: '图像生成节点',
            materialType: 'video',
            nodeKind: 'generate',
            selectedTool: 'video-generation',
            status: 'empty',
            prompt: '请以 @ref[img-1:0:参考图1.png] 为基础，融合 @ref[img-2:1:参考图2.png] 的角色特征。',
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
          position: { x: 860, y: 120 },
          data: {
            label: '空提示词节点',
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

  await seedWorkspace('active-dark', 'Prompt Cursor Dark');
  await seedWorkspace('active-light', 'Prompt Cursor Light');
  await seedWorkspace('active-narrow', 'Prompt Cursor Narrow');
  await seedWorkspace('disabled-dark', 'Prompt Cursor Disabled');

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
      const readCursorState = async (nodeSel) => {
        return await page.evaluate((sel) => {
          const cs = (el) => (el ? getComputedStyle(el) : null);
          const pick = (el) => {
            const s = cs(el);
            return s ? { cursor: s.cursor, userSelect: s.userSelect } : null;
          };
          const node = document.querySelector(sel);
          const panel = node?.querySelector('.wf-panel-shell');
          const card = panel?.querySelector('.wf-panel-shell__card');
          const toolbar = panel?.querySelector('[data-testid="wf-prompt-toolbar"]');
          const editor = panel?.querySelector('.wf-prompt-token-editor');
          const token = editor?.querySelector('.wf-prompt-token');
          const metaBar = panel?.querySelector('[data-testid="wf-prompt-token-meta-bar"]');
          const chip = panel?.querySelector('.wf-config-panel__header-chip');
          const expandBtn = panel?.querySelector('.wf-config-panel__expand-btn');
          const appendWell = panel?.querySelector('.wf-slot-well--append');
          const draggableWell = panel?.querySelector('.wf-slot-well[data-slot-draggable="true"]');
          return {
            nodeDraggable: Boolean(node?.classList.contains('draggable')),
            node: pick(node),
            panel: pick(panel),
            card: pick(card),
            toolbar: pick(toolbar),
            editor: pick(editor),
            editorExpanded: Boolean(editor?.classList.contains('wf-prompt-token-editor--expanded')),
            editorAriaDisabled: editor?.getAttribute('aria-disabled') ?? null,
            editorContentEditable: editor?.getAttribute('contenteditable') ?? null,
            token: pick(token),
            metaBar: pick(metaBar),
            chip: pick(chip),
            expandBtn: pick(expandBtn),
            appendWell: pick(appendWell),
            draggableWell: pick(draggableWell),
          };
        }, nodeSel);
      };

      const assertPopulatedComposer = (state, label, expectDraggableWell = true) => {
        assert.equal(state.nodeDraggable, true, `${label}: node must be draggable`);
        assert.equal(state.node?.cursor, 'grab', `${label}: xyflow node cursor must stay grab`);
        assert.equal(state.panel?.cursor, 'default', `${label}: panel shell cursor`);
        assert.equal(state.card?.cursor, 'default', `${label}: panel card cursor`);
        assert.equal(state.toolbar?.cursor, 'default', `${label}: toolbar cursor`);
        assert.equal(state.metaBar?.cursor, 'default', `${label}: meta bar cursor`);
        assert.equal(state.editor?.cursor, 'text', `${label}: prompt editor cursor`);
        assert.equal(state.editor?.userSelect, 'text', `${label}: prompt editor userSelect`);
        assert.ok(state.token, `${label}: inline @ref token must render`);
        assert.equal(state.token?.cursor, 'default', `${label}: inline token cursor`);
        assert.equal(state.token?.userSelect, 'none', `${label}: inline token userSelect`);
        assert.equal(state.chip?.cursor, 'pointer', `${label}: header chip cursor`);
        assert.equal(state.expandBtn?.cursor, 'pointer', `${label}: expand btn cursor`);
        if (expectDraggableWell) {
          assert.equal(state.appendWell?.cursor, 'pointer', `${label}: append slot cursor`);
          assert.equal(state.draggableWell?.cursor, 'grab', `${label}: draggable slot well cursor`);
        }
      };

      // 1. Dark desktop (1280x860): populated composer + expanded state + floating pill + header input
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=active-dark&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select dark populated node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected .wf-prompt-token-editor');
      await new Promise((r) => setTimeout(r, 250));
      const darkPopulated = await readCursorState('.react-flow__node[data-id="target-multi"]');
      assertPopulatedComposer(darkPopulated, 'dark-populated');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/prompt-cursor-dark-1280.png` });
      }

      // Expanded editor state
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-config-panel__expand-btn', { label: 'Expand prompt editor' });
      await new Promise((r) => setTimeout(r, 200));
      const darkExpanded = await readCursorState('.react-flow__node[data-id="target-multi"]');
      assert.equal(darkExpanded.editorExpanded, true, 'dark-expanded: editor expanded class applied');
      assert.equal(darkExpanded.editor?.cursor, 'text', 'dark-expanded: cursor stays text');
      assert.equal(darkExpanded.editor?.userSelect, 'text', 'dark-expanded: userSelect stays text');

      // Sibling node header inline rename input
      await page.dblclick('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header__label', { label: 'Open node header rename input' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header__input');
      const headerInput = await page.evaluate(() => {
        const el = document.querySelector('.react-flow__node[data-id="target-multi"] .wf-node-header__input');
        const s = el ? getComputedStyle(el) : null;
        return s ? { cursor: s.cursor, userSelect: s.userSelect } : null;
      });
      assert.equal(headerInput?.cursor, 'text', 'node header input cursor');
      assert.equal(headerInput?.userSelect, 'text', 'node header input userSelect');
      await page.keyboard.press('Escape');

      // Collapse expanded editor and select empty prompt node
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-config-panel__expand-btn', { label: 'Collapse prompt editor' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-empty"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-empty"] .wf-node-header', { label: 'Select empty prompt node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-empty"].selected .wf-prompt-token-editor');
      await new Promise((r) => setTimeout(r, 200));
      const darkEmpty = await readCursorState('.react-flow__node[data-id="target-empty"]');
      assert.equal(darkEmpty.panel?.cursor, 'default', 'dark-empty: panel shell cursor');
      assert.equal(darkEmpty.editor?.cursor, 'text', 'dark-empty: empty editor cursor');
      assert.equal(darkEmpty.editor?.userSelect, 'text', 'dark-empty: empty editor userSelect');

      // Sibling FloatingTopPill on media node with asset
      await page.click('loc=css:.react-flow__node[data-id="img-1"] .wf-material-node__card', { label: 'Select media node for floating top pill' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="img-1"].selected .wf-floating-top-pill');
      const pillCursor = await page.evaluate(() => {
        const el = document.querySelector('.react-flow__node[data-id="img-1"] .wf-floating-top-pill');
        return el ? getComputedStyle(el).cursor : null;
      });
      assert.equal(pillCursor, 'default', 'floating top pill cursor');

      // 2. Light desktop (1280x860)
      await page.goto(`${cfg.origin}/?scenario=active-light&theme=light`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select light populated node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected .wf-prompt-token-editor');
      await new Promise((r) => setTimeout(r, 250));
      const lightPopulated = await readCursorState('.react-flow__node[data-id="target-multi"]');
      assertPopulatedComposer(lightPopulated, 'light-populated');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/prompt-cursor-light-1280.png` });
      }

      // 3. Narrow viewport (390x844)
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=active-narrow&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select narrow populated node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected .wf-prompt-token-editor');
      await new Promise((r) => setTimeout(r, 250));
      const narrowPopulated = await readCursorState('.react-flow__node[data-id="target-multi"]');
      assertPopulatedComposer(narrowPopulated, 'narrow-390');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/prompt-cursor-dark-390.png` });
      }

      // 4. Disabled state while node execution is running
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=disabled-dark&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header');
      await page.click('loc=css:.react-flow__node[data-id="target-multi"] .wf-node-header', { label: 'Select disabled running node' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="target-multi"].selected .wf-prompt-token-editor[aria-disabled="true"]');
      await new Promise((r) => setTimeout(r, 200));
      const disabledState = await readCursorState('.react-flow__node[data-id="target-multi"]');
      assert.equal(disabledState.editorAriaDisabled, 'true', 'disabled: aria-disabled=true');
      assert.equal(disabledState.editorContentEditable, 'false', 'disabled: contenteditable=false');
      assert.equal(disabledState.editor?.cursor, 'not-allowed', 'disabled: editor cursor not-allowed');
      assert.equal(disabledState.token?.cursor, 'not-allowed', 'disabled: inline token cursor not-allowed');
      assert.equal(disabledState.panel?.cursor, 'default', 'disabled: panel shell stays default');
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

test('prompt editor and sibling node inputs isolate cursor and selection from xyflow grab', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'omnimux-prompt-cursor-e2e-'));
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
      taskName: `OmniMux Prompt Cursor E2E ${randomUUID().slice(0, 8)}`,
    });
  } finally {
    if (fixture) await fixture.close();
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
