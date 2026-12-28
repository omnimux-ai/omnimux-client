/**
 * Real-browser E2E acceptance for text node editor height & vertical scroll visibility:
 * Verifies production CanvasEditor (lib/canvas.js) with pinned vendored DSH theme
 * (design-platform.css + scrollbar.css, no global border-box reset) across dark (1280x860),
 * light (1280x860), narrow (390x844), inline editing, wheel scroll isolation,
 * empty-to-populated transition, and sibling image/table GenerationStateContainer cards.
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

const LONG_TEXT_CONTENT = [
  '原帖是十幅可以单独看的海报，不是分十步的教程。标题说不会拍剪，画面直接给出想拍的题材。第 1、4、7 页重新点题，第 10 页邀请尝试。看不到播放量，不推断投流或转化效果。',
  '',
  '第二段：画面节奏与镜头拆解',
  '1. 第 1 页用大字标题直接击中「不会拍不会剪」的新手焦虑，背景采用高对比静帧建立信任感。',
  '2. 第 2 页给出通勤与咖啡店两种低门槛拍摄场景，并标出机位高度与自然光方向。',
  '3. 第 3 页拆解三秒开场构图，强调人物视线、前景遮挡与留白比例，方便读者直接套用。',
  '4. 第 4 页重新点题，用反差示例说明「稳住画面」比复杂运镜更容易留住观众。',
  '5. 第 5 页列出一套可复制的收音清单，避免因为环境噪声导致完播率下降。',
  '6. 第 6 页展示字幕断句与停留节奏，提醒单行不超过十四个字，避免遮挡画面主体。',
  '7. 第 7 页再次点题，给出周末两小时完成一整组素材的轻量化拍摄安排。',
  '8. 第 8 页对照调色前后的亮部与暗部层次，说明手机原生工具足以完成基础校正。',
  '9. 第 9 页总结三条最容易踩的坑，包括竖屏构图过满、BGM 压过人声和片尾拖沓。',
  '10. 第 10 页发出行动邀请，鼓励读者挑出最想拍的一张海报先出门试拍。',
  '',
  '第三段：用图边界与素材复核说明',
  '当前只保留可核验的画面结构、排版节奏与标题表达，不对未披露的投流费用、播放曲线和商业转化做推测。',
  '如果需要复刻同类系列，建议先统一视觉字体、主副标题比例和边缘安全区，再逐张替换实拍照片。',
  '每一张海报都应当能独立成稿，同时在十页连读时维持一致的情绪温度与信息密度。',
  '后续扩展时，可以把每页的文案长度控制在三至四行内，留出足够的呼吸感与视觉焦点。',
  '如果用户准备导出为长图或分镜脚本，建议在结尾保留清晰的编号与备注字段方便协作核对。',
  '另外需要确认授权范围，避免在没有原始许可的情况下直接使用第三方肖像、商标或配乐素材。',
  '在多设备回看时，也要留意暗色与亮色背景下的字重对比度，确保小字注释同样清晰可读。',
  '遇到极长段落时，卡片内部应当提供完整可视高度、清晰的滚动条以及舒适的文字右缘间距。',
  '最后补充一段复核备注，以便确认滚动到底部时所有文字完整显示且不会被裁切或遮挡。',
  '',
  '参考来源：https://www.douyin.com/video/7400000000000000001',
].join('\n');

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
    if (pathname === '/assets/sample.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(pngA);
    }
    if (pathname === '/') {
      const dark = url.searchParams.get('theme') === 'dark';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><html lang="zh" data-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Text Node Scroll Height E2E</title><link rel="stylesheet" href="/theme.css"><style>html,body,#root{height:100%;margin:0}</style></head><body${dark ? ' data-ds-dark-theme="true"' : ''}><div id="root"></div><script src="/canvas.js"></script><script src="/boot.js?scenario=${encodeURIComponent(scenario)}"></script></body></html>`,
      );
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
          id: 'text-long',
          type: 'material',
          position: { x: 80, y: 120 },
          data: {
            label: '复刻逻辑与用图边界',
            materialType: 'text',
            nodeKind: 'import',
            selectedTool: 'text-editor',
            status: 'ready',
            content: LONG_TEXT_CONTENT,
            nodeWidth: 350,
            nodeHeight: 500,
            params: {},
          },
        },
        {
          id: 'text-empty',
          type: 'material',
          position: { x: 500, y: 120 },
          data: {
            label: '空白文本节点',
            materialType: 'text',
            nodeKind: 'generate',
            selectedTool: 'text-editor',
            status: 'empty',
            content: '',
            nodeWidth: 350,
            nodeHeight: 500,
            params: {},
          },
        },
        {
          id: 'img-completed',
          type: 'material',
          position: { x: 920, y: 120 },
          data: {
            label: '完成态图片',
            materialType: 'image',
            nodeKind: 'import',
            selectedTool: 'image-import',
            status: 'ready',
            mediaUrl: `${origin}/assets/sample.png`,
            mimeType: 'image/png',
            sizeBytes: pngA.length,
            nodeWidth: 260,
            nodeHeight: 260,
            mediaAssets: [{ type: 'image', url: `${origin}/assets/sample.png`, mimeType: 'image/png', sizeBytes: pngA.length }],
            params: {},
          },
        },
        {
          id: 'table-completed',
          type: 'table',
          position: { x: 920, y: 440 },
          data: {
            label: '完成态表格',
            materialType: 'table',
            origin: 'video_deconstruct',
            status: 'completed',
            executionStatus: 'completed',
            rowCount: 2,
            previewRows: ['第一行测试内容', '第二行测试内容'],
            columns: [{ id: 'c1', title: '画面描述', type: 'text' }],
            params: {},
          },
        },
      ],
      edges: [],
    });
  }

  await seedWorkspace('dark', 'Text Scroll Dark');
  await seedWorkspace('light', 'Text Scroll Light');
  await seedWorkspace('narrow', 'Text Scroll Narrow');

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
      const readMetrics = async (nodeSel) => {
        return await page.evaluate((sel) => {
          const node = document.querySelector(sel);
          const card = node?.querySelector('.wf-material-node__card');
          const shell = node?.querySelector('.wf-material-node__text-shell');
          const gsc = node?.querySelector('.wf-gsc');
          const gscContent = node?.querySelector('.wf-gsc__content');
          const gscFirstChild = gsc?.firstElementChild ?? null;
          const textarea = node?.querySelector('textarea.wf-material-node__text-editor');
          const viewport = document.querySelector('.react-flow__viewport');
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { top: r.top, left: r.left, width: r.width, height: r.height };
          };
          const cs = textarea ? getComputedStyle(textarea) : null;
          return {
            card: rect(card),
            shell: rect(shell),
            gsc: rect(gsc),
            gscContent: rect(gscContent),
            gscFirstChild: rect(gscFirstChild),
            gscFirstChildHasContentClass: Boolean(gscFirstChild?.classList.contains('wf-gsc__content')),
            textarea: rect(textarea),
            scrollHeight: textarea?.scrollHeight ?? 0,
            clientHeight: textarea?.clientHeight ?? 0,
            scrollWidth: textarea?.scrollWidth ?? 0,
            clientWidth: textarea?.clientWidth ?? 0,
            scrollTop: textarea?.scrollTop ?? 0,
            readOnly: textarea?.readOnly ?? null,
            hasNodrag: Boolean(textarea?.classList.contains('nodrag')),
            viewportTransform: viewport ? getComputedStyle(viewport).transform : null,
            style: cs
              ? {
                  cursor: cs.cursor,
                  userSelect: cs.userSelect,
                  boxSizing: cs.boxSizing,
                  overflowY: cs.overflowY,
                  overflowX: cs.overflowX,
                  overscrollBehaviorY: cs.overscrollBehaviorY,
                  paddingRight: cs.paddingRight,
                }
              : null,
          };
        }, nodeSel);
      };

      const assertFillsCard = (m, label) => {
        assert.ok(m.card && m.textarea && m.gsc, `${label}: card, gsc, and textarea must render`);
        assert.equal(m.gscFirstChildHasContentClass, true, `${label}: GSC completed wrapper must carry .wf-gsc__content`);
        assert.ok(
          m.gscContent && Math.abs(m.gscContent.height - m.gsc.height) <= 1.5,
          `${label}: .wf-gsc__content height (${m.gscContent?.height}) must match .wf-gsc height (${m.gsc?.height})`,
        );
        assert.ok(
          m.textarea.height >= m.card.height - 32,
          `${label}: textarea height (${m.textarea.height}) must fill card height (${m.card.height})`,
        );
        assert.ok(
          m.scrollHeight > m.clientHeight + 100,
          `${label}: long text must scroll (scrollHeight=${m.scrollHeight}, clientHeight=${m.clientHeight})`,
        );
        assert.ok(
          m.scrollWidth <= m.clientWidth + 1,
          `${label}: textarea must not overflow horizontally (scrollWidth=${m.scrollWidth}, clientWidth=${m.clientWidth})`,
        );
      };

      // 1. Dark desktop (1280x860)
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=dark&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="text-long"] textarea.wf-material-node__text-editor');
      await new Promise((r) => setTimeout(r, 300));
      // Center the tall text card nicely in view before clicking & taking screenshots
      await page.click('loc=css:.react-flow__node[data-id="text-long"] .wf-node-header', { label: 'Select long text node' });
      await new Promise((r) => setTimeout(r, 250));

      const darkRead = await readMetrics('.react-flow__node[data-id="text-long"]');
      assertFillsCard(darkRead, 'dark-read');
      assert.equal(darkRead.style?.boxSizing, 'border-box', 'dark-read: box-sizing border-box');
      assert.equal(darkRead.style?.overflowY, 'auto', 'dark-read: overflow-y auto');
      assert.equal(darkRead.style?.overscrollBehaviorY, 'contain', 'dark-read: overscroll-behavior-y contain');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/text-scroll-dark-1280.png` });
      }

      // Wheel scroll on lower half of card (previously dead empty area!)
      const beforeTransform = darkRead.viewportTransform;
      const wheelX = darkRead.card.left + darkRead.card.width * 0.5;
      const wheelY = darkRead.card.top + darkRead.card.height * 0.75;
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelX, y: wheelY, deltaX: 0, deltaY: 220 });
      await new Promise((r) => setTimeout(r, 200));
      const darkAfterWheelDown = await readMetrics('.react-flow__node[data-id="text-long"]');
      assert.ok(darkAfterWheelDown.scrollTop > 0, `dark-wheel-down: expected scrollTop > 0, got ${darkAfterWheelDown.scrollTop}`);
      assert.equal(darkAfterWheelDown.viewportTransform, beforeTransform, 'dark-wheel-down: canvas viewport must not zoom or pan');

      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelX, y: wheelY, deltaX: 0, deltaY: -400 });
      await new Promise((r) => setTimeout(r, 200));
      const darkAfterWheelUp = await readMetrics('.react-flow__node[data-id="text-long"]');
      assert.equal(darkAfterWheelUp.scrollTop, 0, 'dark-wheel-up: expected scrollTop back to 0');

      // Enter inline edit mode via focus (same path as clicking 「自己编写内容」)
      await page.evaluate(() => {
        const ta = document.querySelector('.react-flow__node[data-id="text-long"] textarea.wf-material-node__text-editor');
        ta?.focus();
      });
      await new Promise((r) => setTimeout(r, 200));
      const darkEditing = await readMetrics('.react-flow__node[data-id="text-long"]');
      assertFillsCard(darkEditing, 'dark-editing');
      assert.equal(darkEditing.readOnly, false, 'dark-editing: textarea must be editable');
      assert.equal(darkEditing.hasNodrag, true, 'dark-editing: textarea must carry .nodrag');
      assert.equal(darkEditing.style?.cursor, 'text', 'dark-editing: cursor must be text');
      assert.equal(darkEditing.style?.userSelect, 'text', 'dark-editing: user-select must be text');

      // Scroll to bottom in edit mode and verify bottom lines are reachable
      await page.evaluate(() => {
        const ta = document.querySelector('.react-flow__node[data-id="text-long"] textarea.wf-material-node__text-editor');
        if (ta) ta.scrollTop = ta.scrollHeight;
      });
      await new Promise((r) => setTimeout(r, 150));
      const darkEditBottom = await readMetrics('.react-flow__node[data-id="text-long"]');
      assert.ok(darkEditBottom.scrollTop > 100, `dark-editing-bottom: expected scrollTop > 100, got ${darkEditBottom.scrollTop}`);
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/text-scroll-dark-editing-scrolled-1280.png` });
      }

      // Sibling completed image & table cards under GenerationStateContainer
      const siblingCheck = await page.evaluate(() => {
        const check = (sel) => {
          const node = document.querySelector(sel);
          const gsc = node?.querySelector('.wf-gsc');
          const content = gsc?.firstElementChild ?? null;
          const card = node?.querySelector('.wf-material-node__card');
          return {
            exists: Boolean(node && gsc && content && card),
            hasContentClass: Boolean(content?.classList.contains('wf-gsc__content')),
            gscHeight: gsc?.getBoundingClientRect().height ?? 0,
            contentHeight: content?.getBoundingClientRect().height ?? 0,
            cardHeight: card?.getBoundingClientRect().height ?? 0,
          };
        };
        return {
          image: check('.react-flow__node[data-id="img-completed"]'),
          table: check('.react-flow__node[data-id="table-completed"]'),
        };
      });
      assert.equal(siblingCheck.image.exists, true, 'sibling image card must render GSC');
      assert.equal(siblingCheck.image.hasContentClass, true, 'sibling image card must carry .wf-gsc__content');
      assert.ok(
        Math.abs(siblingCheck.image.contentHeight - siblingCheck.image.gscHeight) <= 1.5 && siblingCheck.image.contentHeight > 200,
        `sibling image content height invalid: ${JSON.stringify(siblingCheck.image)}`,
      );
      assert.equal(siblingCheck.table.exists, true, 'sibling table card must render GSC');
      assert.equal(siblingCheck.table.hasContentClass, true, 'sibling table card must carry .wf-gsc__content');
      assert.ok(
        Math.abs(siblingCheck.table.contentHeight - siblingCheck.table.gscHeight) <= 1.5 && siblingCheck.table.contentHeight > 100,
        `sibling table content height invalid: ${JSON.stringify(siblingCheck.table)}`,
      );

      // Empty text node -> inline edit -> type multi-line text (generationStatus: null -> 'completed')
      await page.click('loc=css:.react-flow__node[data-id="text-empty"] .wf-node-empty__pill-btn:first-child', { label: 'Start manual text editing' });
      await page.waitForSelector('loc=css:.react-flow__node[data-id="text-empty"] textarea.wf-material-node__text-editor');
      await new Promise((r) => setTimeout(r, 150));
      const emptyEditBefore = await readMetrics('.react-flow__node[data-id="text-empty"]');
      assert.ok(
        emptyEditBefore.textarea && emptyEditBefore.card && emptyEditBefore.textarea.height >= emptyEditBefore.card.height - 32,
        `empty-edit-before: textarea (${emptyEditBefore.textarea?.height}) must fill card (${emptyEditBefore.card?.height})`,
      );
      await page.keyboard.type('第一行\n第二行\n第三行\n第四行\n第五行');
      await new Promise((r) => setTimeout(r, 200));
      const emptyEditAfter = await readMetrics('.react-flow__node[data-id="text-empty"]');
      assert.equal(emptyEditAfter.gscFirstChildHasContentClass, true, 'empty-edit-after: must mount .wf-gsc__content after typing');
      assert.ok(
        emptyEditAfter.textarea && emptyEditAfter.card && emptyEditAfter.textarea.height >= emptyEditAfter.card.height - 32,
        `empty-edit-after: textarea (${emptyEditAfter.textarea?.height}) must not collapse after transitioning to completed (${emptyEditAfter.card?.height})`,
      );

      // 2. Light desktop (1280x860)
      await page.goto(`${cfg.origin}/?scenario=light&theme=light`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="text-long"] textarea.wf-material-node__text-editor');
      await page.click('loc=css:.react-flow__node[data-id="text-long"] .wf-node-header', { label: 'Select light long text node' });
      await new Promise((r) => setTimeout(r, 250));
      const lightRead = await readMetrics('.react-flow__node[data-id="text-long"]');
      assertFillsCard(lightRead, 'light-read');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/text-scroll-light-1280.png` });
      }

      // 3. Narrow viewport (390x844)
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
      await page.goto(`${cfg.origin}/?scenario=narrow&theme=dark`);
      await page.waitForSelector('loc=css:.react-flow__node[data-id="text-long"] textarea.wf-material-node__text-editor');
      await page.evaluate(() => {
        const node = document.querySelector('.react-flow__node[data-id="text-long"]');
        node?.querySelector('.wf-node-header')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await new Promise((r) => setTimeout(r, 250));
      const narrowRead = await readMetrics('.react-flow__node[data-id="text-long"]');
      assertFillsCard(narrowRead, 'narrow-390');
      if (cfg.evidenceDir) {
        await page.screenshot({ path: `${cfg.evidenceDir}/text-scroll-dark-390.png` });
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

test('text node editor fills tall card height and scrolls cleanly with visible themed scrollbar', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'omnimux-text-scroll-e2e-'));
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
      taskName: `OmniMux Text Scroll E2E ${randomUUID().slice(0, 8)}`,
    });
  } finally {
    if (fixture) await fixture.close();
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
