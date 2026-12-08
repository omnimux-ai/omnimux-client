/**
 * Real-browser E2E acceptance for Issue #705:
 * Covers caret stability under async controlled updates, multimodal @ mentions,
 * canvas asset discovery & single-undo wiring, disabled capacity/cycle annotations,
 * blank-canvas empty state, email/multiline/paste/delete hygiene, light/dark token
 * contrast, narrow-viewport & bottom-flip non-overlap geometry using production bundles
 * + vendored DSH theme + ego-browser.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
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
const hash = (value) => createHash('sha256').update(value).digest('hex');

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
  const pngB = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4w8BAEmIY1TCqYfhqAAA08wH/fS0+ggAAAABJRU5ErkJggg==', 'base64');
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
    const scenario = url.searchParams.get('scenario') ?? 'rich';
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
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Canvas Mention QA</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
    }
    if (pathname === '/assets/hero.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(pngA);
    }
    if (pathname === '/assets/beach.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(pngB);
    }
    if (pathname === '/assets/bgm.wav') {
      res.writeHead(200, { 'content-type': 'audio/wav' });
      return res.end(wav);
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

  // Scenario 1: rich graph with connected multimodal node, pending bound upstream, unconnected assets, cycle node, and empty image node.
  // Seed isolated copies per theme/stage so debounced canvas autosaves in one loop cannot bleed into the next.
  async function seedRichWorkspace(scenarioKey, name) {
    const richWs = (await api('/api/workspaces', 'POST', { name })).workspace.id;
    workspaceIds.set(scenarioKey, richWs);
    await api(`/api/workspaces/${richWs}`, 'PUT', {
      expectedVersion: 0,
      nodes: [
        { id: 'img-hero', type: 'material', position: { x: 20, y: 20 }, data: { label: '主角特写.png', materialType: 'image', nodeKind: 'import', selectedTool: 'import', status: 'ready', mediaUrl: `${origin}/assets/hero.png`, mimeType: 'image/png', sizeBytes: pngA.length, mediaAssets: [{ type: 'image', url: `${origin}/assets/hero.png`, mimeType: 'image/png', sizeBytes: pngA.length }], params: {} } },
        { id: 'aud-bgm', type: 'material', position: { x: 20, y: 210 }, data: { label: '雨夜背景音.wav', materialType: 'audio', nodeKind: 'import', selectedTool: 'import', status: 'ready', mediaUrl: `${origin}/assets/bgm.wav`, mimeType: 'audio/wav', sizeBytes: wav.length, mediaAssets: [{ type: 'audio', url: `${origin}/assets/bgm.wav`, mimeType: 'audio/wav', sizeBytes: wav.length }], params: {} } },
        { id: 'txt-script', type: 'material', position: { x: 20, y: 390 }, data: { label: '镜头文案', materialType: 'text', nodeKind: 'import', selectedTool: 'text-editor', status: 'ready', content: '雨后的霓虹街角，主角回眸微笑。', params: {} } },
        { id: 'img-wait', type: 'material', position: { x: 20, y: 560 }, data: { label: '待生成分镜', materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'empty', params: { model: 'gpt-image-2.5', operation: 'text_to_image' } } },
        { id: 'img-beach', type: 'material', position: { x: 860, y: 20 }, data: { label: '海滩夜景.png', materialType: 'image', nodeKind: 'import', selectedTool: 'import', status: 'ready', mediaUrl: `${origin}/assets/beach.png`, mimeType: 'image/png', sizeBytes: pngB.length, mediaAssets: [{ type: 'image', url: `${origin}/assets/beach.png`, mimeType: 'image/png', sizeBytes: pngB.length }], params: {} } },
        { id: 'txt-canvas', type: 'material', position: { x: 860, y: 210 }, data: { label: '画布未连线文案', materialType: 'text', nodeKind: 'import', selectedTool: 'text-editor', status: 'ready', content: '补充镜头运动与逆光氛围。', params: {} } },
        { id: 'img-downstream', type: 'material', position: { x: 860, y: 420 }, data: { label: '下游成环图', materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'empty', params: { model: 'gpt-image-2.5', operation: 'text_to_image' } } },
        {
          id: 'chat-target',
          type: 'material',
          position: { x: 390, y: 120 },
          data: {
            label: '多模态目标',
            materialType: 'text',
            nodeKind: 'generate',
            selectedTool: 'text-to-text',
            status: 'empty',
            prompt: '',
            inputBindingVersion: 1,
            params: { model: 'gemini-3.8-flash', operation: 'chat' },
            slotBindings: {
              image: [
                { edgeId: 'e-hero', sourceNodeId: 'img-hero', role: 'reference', pinned: true, ordinal: 0 },
                { edgeId: 'e-wait', sourceNodeId: 'img-wait', role: 'reference', pinned: true, ordinal: 1 },
              ],
              audio: [{ edgeId: 'e-bgm', sourceNodeId: 'aud-bgm', role: 'reference', pinned: true, ordinal: 0 }],
              prompt: [{ edgeId: 'e-script', sourceNodeId: 'txt-script', role: 'prompt', pinned: true, use: 'active' }],
            },
          },
        },
        {
          id: 'empty-img',
          type: 'material',
          position: { x: 390, y: 470 },
          data: {
            label: '空生图节点',
            materialType: 'image',
            nodeKind: 'generate',
            selectedTool: 'text-to-image',
            status: 'empty',
            prompt: '',
            inputBindingVersion: 1,
            params: { model: 'gpt-image-2.5', operation: 'text_to_image' },
            slotBindings: {},
          },
        },
      ],
      edges: [
        { id: 'e-hero', source: 'img-hero', target: 'chat-target', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
        { id: 'e-wait', source: 'img-wait', target: 'chat-target', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
        { id: 'e-bgm', source: 'aud-bgm', target: 'chat-target', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
        { id: 'e-script', source: 'txt-script', target: 'chat-target', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
        { id: 'e-cycle', source: 'chat-target', target: 'img-downstream', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
      ],
    });
  }
  await seedRichWorkspace('rich-light', 'Mention UX Rich Light');
  await seedRichWorkspace('rich-dark', 'Mention UX Rich Dark');
  await seedRichWorkspace('rich', 'Mention UX Rich Wire');

  // Scenario 2: single-node blank canvas
  const blankWs = (await api('/api/workspaces', 'POST', { name: 'Mention Blank' })).workspace.id;
  workspaceIds.set('blank', blankWs);
  await api(`/api/workspaces/${blankWs}`, 'PUT', {
    expectedVersion: 0,
    nodes: [
      {
        id: 'solo-img',
        type: 'material',
        position: { x: 380, y: 60 },
        data: {
          label: '独立生图',
          materialType: 'image',
          nodeKind: 'generate',
          selectedTool: 'text-to-image',
          status: 'empty',
          prompt: '',
          inputBindingVersion: 1,
          params: { model: 'gpt-image-2.5', operation: 'text_to_image' },
          slotBindings: {},
        },
      },
    ],
    edges: [],
  });

  // Scenario 3: full first-frame video node (capacity disabled check) + top-edge flip check
  const fullWs = (await api('/api/workspaces', 'POST', { name: 'Mention Capacity & Flip' })).workspace.id;
  workspaceIds.set('full', fullWs);
  await api(`/api/workspaces/${fullWs}`, 'PUT', {
    expectedVersion: 0,
    nodes: [
      { id: 'img-hero', type: 'material', position: { x: 20, y: 20 }, data: { label: '主角特写.png', materialType: 'image', nodeKind: 'import', selectedTool: 'import', status: 'ready', mediaUrl: `${origin}/assets/hero.png`, mimeType: 'image/png', sizeBytes: pngA.length, mediaAssets: [{ type: 'image', url: `${origin}/assets/hero.png`, mimeType: 'image/png', sizeBytes: pngA.length }], params: {} } },
      { id: 'img-beach', type: 'material', position: { x: 860, y: 20 }, data: { label: '海滩夜景.png', materialType: 'image', nodeKind: 'import', selectedTool: 'import', status: 'ready', mediaUrl: `${origin}/assets/beach.png`, mimeType: 'image/png', sizeBytes: pngB.length, mediaAssets: [{ type: 'image', url: `${origin}/assets/beach.png`, mimeType: 'image/png', sizeBytes: pngB.length }], params: {} } },
      {
        id: 'ff-video',
        type: 'material',
        position: { x: 380, y: 20 },
        data: {
          label: '首帧视频',
          materialType: 'video',
          nodeKind: 'generate',
          selectedTool: 'video-generation',
          status: 'empty',
          prompt: '',
          inputBindingVersion: 1,
          autoOperationId: null,
          params: { model: 'seedance-2-5', operation: 'first_frame' },
          slotBindings: {
            first_frame: [{ edgeId: 'e-ff', sourceNodeId: 'img-hero', role: 'first_frame', pinned: true, ordinal: 0 }],
          },
        },
      },
    ],
    edges: [
      { id: 'e-ff', source: 'img-hero', target: 'ff-video', sourceHandle: 'out', targetHandle: 'in', type: 'animated' },
    ],
  });

  return {
    origin,
    catalogSha256: hash(JSON.stringify(catalog)),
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
      match(str, re, msg) { if (!re.test(String(str))) throw new Error(`${msg || 'Regex mismatch'}: ${str}`); },
    };

    const task = await taskSpace(cfg.taskName);
    const page = task.page('p1');
    const summary = {};
    try {
      // === 1. Light & Dark theme multimodal mention flow + contrast + caret preservation ===
      for (const theme of ['light', 'dark']) {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
        await page.goto(`${cfg.origin}/?scenario=rich-${theme}&theme=${theme}`);
        const node = '.react-flow__node[data-id="chat-target"]';
        const editor = `${node} .wf-prompt-token-editor`;
        await page.waitForSelector(`loc=css:${node}`);
        await page.click(`loc=css:${node} .wf-node-header`, { label: `Select multimodal ${theme}` });
        await page.waitForSelector(`loc=css:${editor}`);
        await page.click(`loc=css:${editor}`, { label: `Focus editor ${theme}` });

        await page.keyboard.insertText('结合');
        await new Promise((r) => setTimeout(r, 120));
        await page.keyboard.insertText('@');
        await page.waitForSelector('loc=css:.wf-mention-popover');

        const openState = await page.evaluate((edSel) => {
          const ed = document.querySelector(edSel);
          const pop = document.querySelector('.wf-mention-popover');
          const sel = getSelection();
          const curItems = [...pop.querySelectorAll('.wf-mention-item:not([aria-haspopup])')].map((el) => el.textContent);
          const cats = [...pop.querySelectorAll('.wf-mention-item[aria-haspopup="listbox"]')].map((el) => el.textContent);
          return {
            caretOffset: sel?.rangeCount ? sel.getRangeAt(0).startOffset : -1,
            textLen: ed.textContent.length,
            curItems,
            cats,
          };
        }, editor);
        assert.equal(openState.caretOffset, 3, `${theme}: caret must remain at offset 3 after typing @`);
        assert.ok(openState.curItems.some((txt) => txt.includes('待生成分镜')), `${theme}: pending bound upstream must appear in current references`);
        assert.ok(openState.cats.some((txt) => txt.includes('图片') && !txt.includes('0')), `${theme}: canvas image category must list live count`);

        // Verify disabled cycle node inside 图片 submenu
        await page.hover('loc=css:.wf-mention-popover [aria-haspopup="listbox"]:has-text("图片")', { label: 'Hover image category' });
        await page.waitForSelector('loc=css:.wf-mention-submenu');
        const subCheck = await page.evaluate(() => {
          const sub = document.querySelector('.wf-mention-submenu');
          const disabledItem = sub.querySelector('[aria-disabled="true"]');
          const style = getComputedStyle(sub);
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.fillStyle = style.backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          return {
            alpha: ctx.getImageData(0, 0, 1, 1).data[3] / 255,
            zIndex: Number(style.zIndex),
            hasBeach: sub.textContent.includes('海滩夜景.png'),
            disabledText: disabledItem?.textContent ?? '',
          };
        });
        assert.equal(subCheck.alpha, 1, `${theme}: submenu surface must be opaque`);
        assert.equal(subCheck.zIndex, 10001);
        assert.equal(subCheck.hasBeach, true, `${theme}: unconnected image must appear in submenu`);
        assert.match(subCheck.disabledText, /循环/, `${theme}: cycle node must explain rejection`);
        await page.screenshot({ path: `${cfg.run}/${theme}-01-submenu.png` });

        // Filter @雨夜 and insert audio chip in-place
        await page.keyboard.insertText('雨夜');
        await new Promise((r) => setTimeout(r, 150));
        await page.keyboard.press('Enter');
        await new Promise((r) => setTimeout(r, 150));

        // Insert text reference via @镜头 and check no #N badge
        await page.keyboard.insertText('配文案 @镜头');
        await new Promise((r) => setTimeout(r, 150));
        await page.keyboard.press('Enter');
        await new Promise((r) => setTimeout(r, 150));

        // Check email does NOT open popover, and Enter preserves newline
        await page.keyboard.insertText('联系 dev@example.com');
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(await page.evaluate(() => Boolean(document.querySelector('.wf-mention-popover'))), false, `${theme}: email must not open popover`);
        await page.keyboard.press('Enter');
        await page.keyboard.insertText('第二行');
        await new Promise((r) => setTimeout(r, 150));

        const editorSnapshot = await page.evaluate((edSel) => {
          const ed = document.querySelector(edSel);
          const hidden = document.querySelector('.wf-config-panel__prompt-textarea-hidden');
          const chips = [...ed.querySelectorAll('.wf-prompt-token')];
          const ctx = document.createElement('canvas').getContext('2d');
          function channels(color) {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            return ctx.getImageData(0, 0, 1, 1).data;
          }
          function lum([r, g, b]) {
            const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
          }
          const cardBg = channels(getComputedStyle(ed.closest('.wf-panel-shell__card')).backgroundColor);
          const chipInfo = chips.map((chip) => {
            const st = getComputedStyle(chip);
            const bg = channels(st.backgroundColor);
            const fg = channels(st.color);
            const bd = channels(st.borderColor);
            const blendedBg = [0, 1, 2].map((i) => bg[i] * (bg[3] / 255) + cardBg[i] * (1 - bg[3] / 255));
            const l1 = lum(fg);
            const l2 = lum(blendedBg);
            return {
              type: chip.getAttribute('data-material-type'),
              slotIndex: chip.getAttribute('data-slot-index'),
              label: chip.querySelector('.wf-prompt-token__label')?.textContent,
              title: chip.getAttribute('title'),
              hasBadge: Boolean(chip.querySelector('.wf-prompt-token__slot-tag')),
              hasDelete: Boolean(chip.querySelector('.wf-prompt-token__delete')),
              borderRadius: parseFloat(st.borderRadius),
              contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
              borderAlpha: bd[3] / 255,
            };
          });
          const slotOrdinals = [...ed.closest('.wf-config-panel').querySelectorAll('.wf-slot-well__ordinal')].map((el) => el.textContent);
          const panelWidth = Math.round(ed.closest('.wf-panel-shell').getBoundingClientRect().width);
          const countText = ed.closest('.wf-prompt-editor-container')?.querySelector('.wf-prompt-token-meta-count')?.textContent;
          return { hiddenVal: hidden?.value, chipInfo, slotOrdinals, panelWidth, countText };
        }, editor);

        assert.equal(editorSnapshot.panelWidth, 600, `${theme}: default config panel width must be 600px`);
        assert.equal(JSON.stringify(editorSnapshot.slotOrdinals), JSON.stringify(['1', '2', '3']), `${theme}: slot wells must render 1..3 badges left-to-right`);
        assert.match(editorSnapshot.hiddenVal, /^结合@ref\[aud-bgm:2:雨夜背景音\.wav\] 配文案 @ref\[txt-script:-1:镜头文案\] 联系 dev@example\.com\n第二行$/);
        assert.equal(editorSnapshot.chipInfo[0].type, 'audio');
        assert.equal(editorSnapshot.chipInfo[0].label, '音频 3', `${theme}: audio chip must match left-to-right slot ordinal 音频 3`);
        assert.equal(editorSnapshot.chipInfo[0].title, '音频 3 (雨夜背景音.wav)');
        assert.equal(editorSnapshot.chipInfo[0].hasBadge, false, `${theme}: audio chip must omit #N badge`);
        assert.equal(editorSnapshot.chipInfo[1].type, 'text');
        assert.equal(editorSnapshot.chipInfo[1].label, '镜头文案');
        assert.equal(editorSnapshot.chipInfo[1].hasBadge, false, `${theme}: text chip must omit #N badge`);
        assert.equal(
          editorSnapshot.countText,
          `${Array.from('结合音频 3 配文案 镜头文案 联系 dev@example.com\n第二行').length}/7000`,
          `${theme}: counter must equal visible display length`,
        );
        for (const chip of editorSnapshot.chipInfo) {
          assert.equal(chip.hasDelete, false, `${theme} ${chip.type} chip must omit inline delete button`);
          assert.ok(chip.borderRadius >= 10, `${theme} ${chip.type} chip borderRadius ${chip.borderRadius} < 10px`);
          assert.ok(chip.contrast >= 4.5, `${theme} ${chip.type} chip contrast ${chip.contrast.toFixed(2)} < 4.5`);
          assert.ok(chip.borderAlpha > 0, `${theme} ${chip.type} chip must have visible border`);
        }
        await page.screenshot({ path: `${cfg.run}/${theme}-02-chips-multiline.png` });

        // Verify keyboard Backspace atomically deletes the token after removing trailing text
        await page.evaluate((edSel) => {
          const ed = document.querySelector(edSel);
          const secondToken = ed.querySelectorAll('.wf-prompt-token')[1];
          const range = document.createRange();
          range.setStartAfter(secondToken);
          range.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }, editor);
        await page.keyboard.press('Backspace');
        await new Promise((r) => setTimeout(r, 120));
        const remainingCount = await page.evaluate((edSel) => document.querySelectorAll(`${edSel} .wf-prompt-token`).length, editor);
        assert.equal(remainingCount, 1, `${theme}: Backspace must atomically delete the preceding token`);
        summary[theme] = { chipInfo: editorSnapshot.chipInfo, slotOrdinals: editorSnapshot.slotOrdinals };
      }

      // === 2. Unconnected empty image node -> wire + consume via @ -> single Undo ===
      await page.goto(`${cfg.origin}/?scenario=rich&theme=light`);
      const emptyNode = '.react-flow__node[data-id="empty-img"]';
      const emptyEditor = `${emptyNode} .wf-prompt-token-editor`;
      await page.waitForSelector(`loc=css:${emptyNode}`);
      await page.click(`loc=css:${emptyNode} .wf-node-header`, { label: 'Select empty image node' });
      await page.waitForSelector(`loc=css:${emptyEditor}`);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const box = await page.evaluate((sel) => {
          const ed = document.querySelector(sel);
          const r = ed.getBoundingClientRect();
          const dockTop = document.querySelector('.wf-canvas-toolbar')?.getBoundingClientRect()?.top ?? innerHeight;
          const cx = (r.left + r.right) / 2;
          const cy = (r.top + r.bottom) / 2;
          const hit = document.elementFromPoint(cx, cy);
          let paneX = 40;
          for (const x of [36, 80, 120, 1160, 1220]) {
            if (document.elementFromPoint(x, 460)?.classList?.contains('react-flow__pane')) {
              paneX = x;
              break;
            }
          }
          return {
            bottom: r.bottom,
            clearance: Math.min(innerHeight, dockTop) - 24,
            hittable: Boolean(hit && (hit === ed || ed.contains(hit))),
            paneX,
          };
        }, emptyEditor);
        if (box.bottom <= box.clearance && box.hittable) break;
        await page.mouse.move(box.paneX, 460);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(box.paneX, 220, { steps: 10 });
        await page.mouse.up({ button: 'middle' });
        await new Promise((r) => setTimeout(r, 120));
      }
      await page.click(`loc=css:${emptyEditor}`, { label: 'Focus empty editor' });
      await page.keyboard.insertText('@');
      await page.waitForSelector('loc=css:.wf-mention-popover');
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector('loc=css:.wf-mention-submenu');
      await page.click('loc=css:.wf-mention-submenu [role="option"]:not([aria-disabled="true"]):has-text("海滩夜景.png")', { label: 'Pick unconnected canvas image' });
      await new Promise((r) => setTimeout(r, 250));
      const afterCanvasWire = await page.evaluate((sel) => ({
        tokens: document.querySelectorAll(`${sel} .wf-prompt-token`).length,
        wiredLabel: document.querySelector(`${sel} .wf-prompt-token__label`)?.textContent,
        slotFilled: document.querySelectorAll('.react-flow__node[data-id="empty-img"] .wf-slot-well--filled').length,
        edgesToEmpty: [...document.querySelectorAll('.react-flow__edge')].length,
        toastErrors: document.querySelectorAll('.wf-toast--error, [role="alert"].error').length,
      }), emptyEditor);
      assert.equal(afterCanvasWire.tokens, 1, 'canvas @ pick must insert token');
      assert.equal(afterCanvasWire.wiredLabel, '图片 1', 'canvas @ pick must resolve chip label to 图片 1');
      assert.equal(afterCanvasWire.slotFilled, 1, 'canvas @ pick must fill slot well');
      assert.equal(afterCanvasWire.edgesToEmpty, 6, 'canvas @ pick must add supply edge to empty node');
      assert.equal(afterCanvasWire.toastErrors, 0, 'canvas @ pick must not raise toast errors');
      await page.screenshot({ path: `${cfg.run}/light-03-empty-node-wired.png` });

      // Single Meta+Z / Control+Z undoes edge + token together
      await page.keyboard.press('Control+z');
      await new Promise((r) => setTimeout(r, 250));
      const afterUndo = await page.evaluate((sel) => ({
        tokens: document.querySelectorAll(`${sel} .wf-prompt-token`).length,
        slotFilled: document.querySelectorAll('.react-flow__node[data-id="empty-img"] .wf-slot-well--filled').length,
        edgesToEmpty: [...document.querySelectorAll('.react-flow__edge')].length,
      }), emptyEditor);
      assert.equal(afterUndo.tokens, 0, 'single undo must revert inserted token');
      assert.equal(afterUndo.slotFilled, 0, 'single undo must revert added slot binding & edge');
      assert.equal(afterUndo.edgesToEmpty, 5, 'single undo must remove the created supply edge');
      summary.unconnectedWireAndUndo = true;

      // === 3. Single-node blank canvas ===
      await page.goto(`${cfg.origin}/?scenario=blank&theme=light`);
      const soloNode = '.react-flow__node[data-id="solo-img"]';
      const soloEditor = `${soloNode} .wf-prompt-token-editor`;
      await page.waitForSelector(`loc=css:${soloNode}`);
      await page.click(`loc=css:${soloNode} .wf-node-header`, { label: 'Select solo node' });
      await page.waitForSelector(`loc=css:${soloEditor}`);
      await page.click(`loc=css:${soloEditor}`, { label: 'Focus solo editor' });
      await page.keyboard.insertText('@');
      await page.waitForSelector('loc=css:.wf-mention-popover');
      const blankInfo = await page.evaluate(() => {
        const pop = document.querySelector('.wf-mention-popover');
        return {
          catCount: pop.querySelectorAll('[aria-haspopup="listbox"]').length,
          text: pop.textContent,
        };
      });
      assert.equal(blankInfo.catCount, 0, 'blank canvas must not render dead 0-count categories');
      assert.match(blankInfo.text, /画布暂无可引用的素材/);
      await page.screenshot({ path: `${cfg.run}/light-04-blank-canvas.png` });
      summary.blankCanvas = true;

      // === 4. Full capacity disabled reason + narrow viewport + top-edge bottom-flip ===
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 540, height: 760, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=full&theme=dark`);
      const ffNode = '.react-flow__node[data-id="ff-video"]';
      const ffEditor = `${ffNode} .wf-prompt-token-editor`;
      await page.waitForSelector(`loc=css:${ffNode}`);
      await page.click(`loc=css:${ffNode} .wf-node-header`, { label: 'Select first-frame node' });
      await page.waitForSelector(`loc=css:${ffEditor}`);
      // Pan node near top edge so popover must flip below and clear active line
      await page.evaluate(() => {
        document.querySelector('.react-flow__node[data-id="ff-video"]')?.scrollIntoView?.();
      });
      await page.click(`loc=css:${ffEditor}`, { label: 'Focus narrow editor' });
      await page.keyboard.insertText('@');
      await page.waitForSelector('loc=css:.wf-mention-popover');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector('loc=css:.wf-mention-submenu');
      const narrowCheck = await page.evaluate((edSel) => {
        const main = document.querySelector('.wf-mention-popover:not(.wf-mention-submenu)');
        const sub = document.querySelector('.wf-mention-submenu');
        const mainRect = main.getBoundingClientRect();
        const subRect = sub.getBoundingClientRect();
        const edRect = document.querySelector(edSel).getBoundingClientRect();
        const shellWidth = Math.round(document.querySelector('.react-flow__node[data-id="ff-video"] .wf-panel-shell').getBoundingClientRect().width);
        const disabledReason = sub.querySelector('[aria-disabled="true"] small')?.textContent ?? '';
        const fits = [mainRect, subRect].every((r) => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight);
        return { fits, disabledReason, mainTop: mainRect.top, mainBottom: mainRect.bottom, edTop: edRect.top, shellWidth };
      }, ffEditor);
      assert.equal(narrowCheck.fits, true, 'narrow viewport menus must fit inside screen');
      assert.ok(narrowCheck.shellWidth <= 516, `narrow panel width ${narrowCheck.shellWidth} must clamp within 540px viewport`);
      assert.match(narrowCheck.disabledReason, /超过上限|数量/, 'full first_frame slot must explain capacity limit');
      await page.screenshot({ path: `${cfg.run}/dark-05-narrow-capacity.png` });
      summary.narrowCapacity = narrowCheck;

      // === 5. Top-edge bottom-flip clears active typing line (never covers current text) ===
      await page.keyboard.press('Escape');
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 640, deviceScaleFactor: 2, mobile: false });
      await new Promise((r) => setTimeout(r, 150));
      let topEditorBox = null;
      let prevTop = null;
      let useMiddleDrag = false;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        topEditorBox = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          const r = el.getBoundingClientRect();
          let paneX = 40;
          let paneY = 360;
          for (const x of [36, 80, 120, 880, 920]) {
            for (const y of [360, 240, 460, 140]) {
              const hit = document.elementFromPoint(x, y);
              if (hit?.classList?.contains('react-flow__pane')) {
                paneX = x;
                paneY = y;
                break;
              }
            }
          }
          return { x: r.left + 20, y: r.top, bottom: r.bottom, paneX, paneY };
        }, ffEditor);
        if (topEditorBox.y >= 60 && topEditorBox.y <= 150) break;
        if (attempt >= 2 && prevTop !== null && Math.abs(topEditorBox.y - prevTop) < 3) {
          useMiddleDrag = true;
        }
        prevTop = topEditorBox.y;
        if (!useMiddleDrag) {
          await page.mouse.move(topEditorBox.paneX, topEditorBox.paneY);
          await page.mouse.wheel(0, Math.round((topEditorBox.y - 105) * 1.5));
        } else {
          const delta = Math.max(-240, Math.min(240, topEditorBox.y - 105));
          const startY = delta > 0 ? 480 : 120;
          const endY = startY - delta;
          await page.mouse.move(topEditorBox.paneX, startY);
          await page.mouse.down({ button: 'middle' });
          await page.mouse.move(topEditorBox.paneX, endY, { steps: 12 });
          await page.mouse.up({ button: 'middle' });
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(
        topEditorBox && topEditorBox.y >= 40 && topEditorBox.y <= 165,
        `expected editor near top edge to exercise bottom flip, got y=${topEditorBox?.y}`,
      );
      await page.click(`loc=css:${ffEditor}`, { label: 'Focus top-zone editor' });
      await page.keyboard.insertText('上方测试@');
      await page.waitForSelector('loc=css:.wf-mention-popover');
      const flipCheck = await page.evaluate((edSel) => {
        const main = document.querySelector('.wf-mention-popover:not(.wf-mention-submenu)');
        const ed = document.querySelector(edSel);
        const sel = getSelection();
        let queryBottom = ed.getBoundingClientRect().top + 22;
        if (sel && sel.rangeCount > 0) {
          const r = sel.getRangeAt(0).cloneRange();
          if (r.startContainer.nodeType === Node.TEXT_NODE && r.startOffset > 0) {
            r.setStart(r.startContainer, 0);
            queryBottom = r.getBoundingClientRect().bottom;
          }
        }
        const mRect = main.getBoundingClientRect();
        return { mainTop: mRect.top, queryBottom, fits: mRect.bottom <= innerHeight, editorTop: ed.getBoundingClientRect().top };
      }, ffEditor);
      assert.equal(flipCheck.fits, true, 'bottom-flipped menu must fit viewport');
      assert.ok(flipCheck.mainTop >= flipCheck.queryBottom - 1, `bottom-flipped menu top (${flipCheck.mainTop}) must clear active line bottom (${flipCheck.queryBottom})`);
      await page.screenshot({ path: `${cfg.run}/dark-06-bottom-flip.png` });
      summary.bottomFlip = flipCheck;

      console.log('E2E_SUMMARY=' + JSON.stringify(summary));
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

test('Issue #705 real-browser E2E: canvas @-mention flows across light/dark, multimodal, wiring, undo, and narrow viewports', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'omnimux-mention-e2e-'));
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
      taskName: `OmniMux #705 Mention E2E ${randomUUID().slice(0, 8)}`,
    });
  } finally {
    await fixture.close();
    if (process.env.KEEP_E2E_SHOTS !== '1') {
      await rm(scratch, { recursive: true, force: true });
    } else {
      console.log('Saved E2E shots in:', scratch);
    }
  }
});
