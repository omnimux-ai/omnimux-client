/**
 * 素材卡槽悬浮预览：卡片尺寸随素材比例（非固定宽度），操作按钮位于卡片外侧下方。
 *
 * 真机路径：画布 harness（真实 CanvasEditor + mock catalog）→ 上游图片接入
 * vision_chat 的参考素材槽位 → 悬停卡槽 → 读取卡片 / 图片 / 按钮的盒模型。
 * 证据目录：docs/evidence/slot-preview-card-fit/。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const plugin = join(root, 'plugins/omnimux-workflow');
const defaultEvidenceDir = join(root, 'docs/evidence/slot-preview-card-fit');
const PORT = 4943;
const ORIGIN = `http://localhost:${PORT}`;

/** 在 body 上分别模拟宿主暗色与亮色主题的菜单与表面语义令牌。 */
const HOST_TOKENS = [
  'body[data-ds-dark-theme]{--dsw-specific-menu:#303136f0;--dsw-alias-bg-mask-1:#00000080;--dsw-alias-border-l2:rgba(255,255,255,0.12);--dsw-alias-label-primary:#f5f5f5;--dsw-alias-label-secondary:#a1a1aa;--dsw-alias-label-tertiary:#71717a;--dsw-alias-bg-layer-2:#2c2c2e;--dsw-alias-interactive-bg-hover:rgba(255,255,255,0.08);--dsw-alias-border-l3:rgba(255,255,255,0.2);--dsw-alias-bg-secondary:#222226;--dsw-alias-label-primary-foreground:#fff}',
  'body:not([data-ds-dark-theme]){--dsw-specific-menu:#fffffff0;--dsw-alias-bg-mask-1:#00000029;--dsw-alias-border-l2:rgba(15,23,42,0.14);--dsw-alias-label-primary:#18181b;--dsw-alias-label-secondary:#52525b;--dsw-alias-label-tertiary:#71717a;--dsw-alias-bg-layer-2:#f4f4f5;--dsw-alias-interactive-bg-hover:rgba(15,23,42,0.06);--dsw-alias-border-l3:rgba(15,23,42,0.22);--dsw-alias-bg-secondary:#f8fafc;--dsw-alias-label-primary-foreground:#18181b}',
].join('\n');

/** 内联 SVG 自带固有尺寸：无需网络即可验证「卡片随图比例」。 */
function svgDataUrl(width, height, fill) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 方形小图（96×96）：卡片若仍固定宽度，会明显宽于图片。 */
const SQUARE_IMAGE = svgDataUrl(96, 96, '#3b82f6');
/** 竖图（240×480）：卡片应呈竖长比例。 */
const PORTRAIT_IMAGE = svgDataUrl(240, 480, '#f97316');
/** 横图（480×240）：卡片应呈横宽比例。 */
const LANDSCAPE_IMAGE = svgDataUrl(480, 240, '#10b981');

function runEgo(code) {
  return new Promise((resolveRun, reject) => {
    const delimiter = `EGO_SLOT_CARDFIT_${randomUUID().replaceAll('-', '')}`;
    const child = spawn('/bin/bash', ['-c', `ego-browser nodejs <<'${delimiter}'\n${code}\n${delimiter}`], {
      cwd: root,
      env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (exitCode, signal) => resolveRun({ exitCode, signal, stdout, stderr }));
  });
}

async function browserJourney(config) {
  const fs = await import('node:fs/promises');
  const task = await taskSpace(config.taskName);
  try {
    const page = task.page('p1');
    await page.goto(config.origin, { timeout: 20000 });
    await page.waitForSelector('.wf-canvas-root .react-flow', { state: 'visible', timeout: 20000 });
    await page.evaluate((css) => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.appendChild(style);
      document.body.setAttribute('data-ds-dark-theme', '');
    }, config.tokens);

    /** 把两张上游图片接到 vision_chat 的参考素材槽位，并悬停指定索引的槽位。 */
    const mountTwoAndHover = async (image1Url, image2Url, hoverIndex = 1, nodePosition = null) => {
      await page.evaluate(({ url1, url2, pos }) => {
        const store = window.__canvasStore;
        const base = store.getState().nodes.filter((n) => n.id !== 'n-vsrc' && n.id !== 'n-vsrc-2');
        const nodes = base.map((n) => (n.id === 'n-text'
          ? {
              ...n,
              ...(pos ? { position: pos } : {}),
              data: {
                ...n.data,
                inputBindingVersion: 1,
                params: { ...n.data.params, operation: 'vision_chat' },
                slotBindings: {
                  reference_images: [
                    { edgeId: 'e-vsrc-text', sourceNodeId: 'n-vsrc', role: 'reference', pinned: true, ordinal: 0 },
                    { edgeId: 'e-vsrc-2-text', sourceNodeId: 'n-vsrc-2', role: 'reference', pinned: true, ordinal: 1 },
                  ],
                },
              },
            }
          : n));
        nodes.push({
          id: 'n-vsrc', type: 'material', position: { x: -600, y: 200 },
          data: {
            materialType: 'image', label: '参考图片 1', nodeWidth: 320, selectedTool: 'image-generation',
            inputBindingVersion: 1, params: { model: 'mock-image-1k' }, executionStatus: 'completed',
            mediaAssets: [{ type: 'image', url: url1 }],
          },
        });
        nodes.push({
          id: 'n-vsrc-2', type: 'material', position: { x: -600, y: 520 },
          data: {
            materialType: 'image', label: '参考图片 2', nodeWidth: 320, selectedTool: 'image-generation',
            inputBindingVersion: 1, params: { model: 'mock-image-1k' }, executionStatus: 'completed',
            mediaAssets: [{ type: 'image', url: url2 }],
          },
        });
        const edges = store.getState().edges.filter((e) => e.id !== 'e-vsrc-text' && e.id !== 'e-vsrc-2-text');
        store.getState().hydrateGraph(nodes, [
          ...edges,
          { id: 'e-vsrc-text', source: 'n-vsrc', target: 'n-text', type: 'animated' },
          { id: 'e-vsrc-2-text', source: 'n-vsrc-2', target: 'n-text', type: 'animated' },
        ]);
      }, { url1: image1Url, url2: image2Url, pos: nodePosition });
      const isSelected = await page.evaluate(() => Boolean(document.querySelector('.react-flow__node[data-id="n-text"].selected')));
      if (!isSelected) {
        await page.click('.react-flow__node[data-id="n-text"]', { label: '选中目标素材节点', timeout: 8000 });
      }
      await page.waitForFunction(() => document.querySelectorAll('.wf-slot-well--filled').length >= 2, undefined, { timeout: 8000 });
      const slotSelector = `.wf-slot-well--filled[data-slot-edge="${hoverIndex === 0 ? 'e-vsrc-text' : 'e-vsrc-2-text'}"]`;
      // 先移开指针再悬停目标槽位，确保触发最新锚点切换。
      await page.hover('.wf-config-panel__prompt-header', { label: '重置悬停状态', timeout: 8000 });
      await new Promise((r) => setTimeout(r, 260));
      await page.hover(slotSelector, { label: `悬停第 ${hoverIndex + 1} 个已填充卡槽`, timeout: 8000 });
      await page.waitForSelector('.wf-slot-hover-preview', { state: 'visible', timeout: 8000 });
      await page.waitForFunction(() => {
        const card = document.querySelector('.wf-slot-hover-preview__card');
        const image = document.querySelector('.wf-slot-hover-preview__media img');
        return Boolean(card && image && image.naturalWidth > 0);
      }, undefined, { timeout: 8000 });
      return slotSelector;
    };

    const readGeometry = (slotSelector) => page.evaluate((selector) => {
      const anchor = document.querySelector(selector);
      const popover = document.querySelector('.wf-slot-hover-preview');
      const card = document.querySelector('.wf-slot-hover-preview__card');
      const image = document.querySelector('.wf-slot-hover-preview__media img');
      const actions = document.querySelector('.wf-slot-hover-preview__actions');
      const anchorBox = anchor.getBoundingClientRect();
      const cardBox = card.getBoundingClientRect();
      const imageBox = image.getBoundingClientRect();
      const actionsBox = actions ? actions.getBoundingClientRect() : null;
      const popoverBox = popover.getBoundingClientRect();
      const cardStyle = getComputedStyle(card);
      const popoverStyle = getComputedStyle(popover);
      const actionsStyle = actions ? getComputedStyle(actions) : null;
      const buttons = [...document.querySelectorAll('.wf-slot-hover-preview__actions button')].map((b) => {
        const r = b.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, label: b.textContent.trim() };
      });
      // 检测透明侧翼穿透：取操作行高度内、紧贴容器左边缘的点（若按钮组居中且宽度明显小于容器宽）。
      const flankX = Math.round(popoverBox.left + 4);
      const flankY = actionsBox ? Math.round(actionsBox.top + actionsBox.height / 2) : Math.round(cardBox.top + 4);
      const flankHit = document.elementFromPoint(flankX, flankY);
      return {
        hasCard: Boolean(card),
        hasActionsOutsideCard: Boolean(actions) && !card.contains(actions),
        natural: { width: image.naturalWidth, height: image.naturalHeight },
        anchor: { top: anchorBox.top, bottom: anchorBox.bottom, left: anchorBox.left, right: anchorBox.right, width: anchorBox.width, height: anchorBox.height },
        card: { top: cardBox.top, bottom: cardBox.bottom, left: cardBox.left, right: cardBox.right, width: cardBox.width, height: cardBox.height },
        image: { width: imageBox.width, height: imageBox.height },
        popover: { width: popoverBox.width, left: popoverBox.left, right: popoverBox.right, pointerEvents: popoverStyle.pointerEvents },
        actions: actionsBox ? { top: actionsBox.top, bottom: actionsBox.bottom, left: actionsBox.left, right: actionsBox.right, width: actionsBox.width, pointerEvents: actionsStyle?.pointerEvents ?? null } : null,
        cardPointerEvents: cardStyle.pointerEvents,
        cardBackground: cardStyle.backgroundColor,
        cardBorderWidth: cardStyle.borderTopWidth,
        cardRadius: cardStyle.borderTopLeftRadius,
        flankHitIsPopover: flankHit === popover,
        flankHitTag: flankHit?.tagName ?? null,
        flankHitClass: typeof flankHit?.className === 'string' ? flankHit.className : null,
        buttons,
        buttonsSameRow: buttons.length === 2 && Math.abs(buttons[0].top - buttons[1].top) <= 2,
        labels: buttons.map((b) => b.label),
      };
    }, slotSelector);

    await fs.mkdir(config.evidenceDir, { recursive: true });
    // 桌面暗色主题：先在视口中下部触发「正中上方」弹出，分别验证第 1 个与第 2 个缩略图（方形 / 竖图 / 横图）
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 150));
    const slot1Selector = await mountTwoAndHover(config.squareImage, config.portraitImage, 0, { x: 80, y: 1550 });
    const square = await readGeometry(slot1Selector);
    await page.screenshot({ path: `${config.evidenceDir}/e2e-square-card.png`, scale: 'css' });

    const slot2Selector = await mountTwoAndHover(config.squareImage, config.portraitImage, 1, { x: 80, y: 1550 });
    const portrait = await readGeometry(slot2Selector);
    await page.screenshot({ path: `${config.evidenceDir}/e2e-portrait-card.png`, scale: 'css' });

    const slot2LandscapeSelector = await mountTwoAndHover(config.squareImage, config.landscapeImage, 1, { x: 80, y: 1550 });
    const landscape = await readGeometry(slot2LandscapeSelector);
    await page.screenshot({ path: `${config.evidenceDir}/e2e-landscape-dark.png`, scale: 'css' });

    // 亮色主题复核（缩略图 2 竖图，正中上方弹出）
    await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme'); });
    const lightSlot2Selector = await mountTwoAndHover(config.squareImage, config.portraitImage, 1, { x: 80, y: 1550 });
    const lightPortrait = await readGeometry(lightSlot2Selector);
    await page.screenshot({ path: `${config.evidenceDir}/e2e-portrait-light.png`, scale: 'css' });

    // 压力场景：恢复节点至顶部默认位置，确保下方有充足高度把媒体拉到 >= 500px，操作按钮仍须留在视口内。
    await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', ''); });
    const stressedSelector = await mountTwoAndHover(config.squareImage, config.landscapeImage, 1, { x: 80, y: 60 });
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'stress-img-style';
      style.textContent = '.wf-slot-hover-preview__media img{height:520px !important;max-height:none !important}';
      document.head.appendChild(style);
    });
    await page.waitForFunction(() => {
      const card = document.querySelector('.wf-slot-hover-preview__card');
      return Boolean(card) && card.getBoundingClientRect().height >= 500;
    }, undefined, { timeout: 8000 });
    const stressed = await readGeometry(stressedSelector);
    await page.screenshot({ path: `${config.evidenceDir}/e2e-stressed.png`, scale: 'css' });
    await page.evaluate(() => { document.getElementById('stress-img-style')?.remove(); });

    // 窄屏 390×844 边界钳位复核：先设窄视口并重载，让画布 fitView 完成适配，再将节点居中避免裁切。
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await page.goto(config.origin, { timeout: 20000 });
    await page.waitForSelector('.wf-canvas-root .react-flow', { state: 'visible', timeout: 20000 });
    await page.evaluate((css) => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.appendChild(style);
      document.body.setAttribute('data-ds-dark-theme', '');
    }, config.tokens);
    await new Promise((r) => setTimeout(r, 200));
    const narrowSlot2Selector = await mountTwoAndHover(config.squareImage, config.portraitImage, 1, { x: 480, y: 220 });
    const narrowPortrait = await readGeometry(narrowSlot2Selector);
    const narrowViewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await page.screenshot({ path: `${config.evidenceDir}/e2e-narrow-390.png`, scale: 'css' });

    // 桌面暗色交互验证（A11）：悬停缩略图 2 点击「移除」后取消上游连线并保留上游节点，单步 store.undo() 还原。
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await page.goto(config.origin, { timeout: 20000 });
    await page.waitForSelector('.wf-canvas-root .react-flow', { state: 'visible', timeout: 20000 });
    await page.evaluate((css) => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.appendChild(style);
      document.body.setAttribute('data-ds-dark-theme', '');
    }, config.tokens);
    await new Promise((r) => setTimeout(r, 150));
    const removeSlot2Selector = await mountTwoAndHover(config.squareImage, config.portraitImage, 1, { x: 80, y: 1550 });
    await page.click('.wf-slot-hover-preview button[aria-label="移除"]', { label: '点击移除并取消上游连线', timeout: 8000 });
    await page.waitForSelector('.wf-slot-hover-preview', { state: 'hidden', timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector('.wf-slot-well--filled[data-slot-edge="e-vsrc-2-text"]'), undefined, { timeout: 8000 });
    const afterRemove = await page.evaluate(() => {
      const st = window.__canvasStore.getState();
      return {
        edgeIds: st.edges.filter((e) => e.target === 'n-text').map((e) => e.id).sort(),
        hasEdge2Dom: Boolean(document.querySelector('.react-flow__edge[data-id="e-vsrc-2-text"]')),
        hasNode2: st.nodes.some((n) => n.id === 'n-vsrc-2'),
        hasSlot1: Boolean(document.querySelector('.wf-slot-well--filled[data-slot-edge="e-vsrc-text"]')),
        hasSlot2: Boolean(document.querySelector('.wf-slot-well--filled[data-slot-edge="e-vsrc-2-text"]')),
      };
    });
    await page.screenshot({ path: `${config.evidenceDir}/e2e-after-remove.png`, scale: 'css' });
    // 单步撤销恢复连线与缩略图 2（undo 恢复快照中若未选中 n-text，则重选节点核对缩略图 DOM）
    await page.evaluate(() => { window.__canvasStore.getState().undo(); });
    await page.waitForFunction(() => window.__canvasStore.getState().edges.filter((e) => e.target === 'n-text').length === 2, undefined, { timeout: 8000 });
    const selectedAfterUndo = await page.evaluate(() => Boolean(document.querySelector('.react-flow__node[data-id="n-text"].selected')));
    if (!selectedAfterUndo) {
      await page.click('.react-flow__node[data-id="n-text"]', { label: '撤销后重新选中目标节点', timeout: 8000 });
    }
    await page.waitForFunction(() => Boolean(document.querySelector('.wf-slot-well--filled[data-slot-edge="e-vsrc-2-text"]')), undefined, { timeout: 8000 });
    const afterUndo = await page.evaluate(() => ({
      edgeIds: window.__canvasStore.getState().edges.filter((e) => e.target === 'n-text').map((e) => e.id).sort(),
      hasSlot2: Boolean(document.querySelector('.wf-slot-well--filled[data-slot-edge="e-vsrc-2-text"]')),
    }));

    const viewport = { width: 1280, height: 820 };
    const geometry = { square, portrait, landscape, stressed, lightPortrait, narrowPortrait, viewport, narrowViewport, afterRemove, afterUndo, removeSlot2Selector };
    await fs.writeFile(`${config.evidenceDir}/e2e-geometry.json`, `${JSON.stringify(geometry, null, 2)}\n`);
    return geometry;
  } finally {
    if (typeof task.finish === 'function') await task.finish({ keep: [] });
  }
}

async function waitForServer(origin, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(origin);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

test('素材卡槽悬浮预览：卡片随素材比例，操作按钮在卡片外侧下方', async (t) => {
  const customEvidenceDir = process.env.OMNIMUX_EVIDENCE_DIR?.trim() || '';
  const writeEvidence = process.env.OMNIMUX_WRITE_EVIDENCE === '1';
  const evidenceDir = customEvidenceDir
    ? resolve(customEvidenceDir)
    : writeEvidence
      ? defaultEvidenceDir
      : await mkdtemp(join(tmpdir(), 'omnimux-slot-preview-card-fit-'));
  await mkdir(evidenceDir, { recursive: true });
  if (!customEvidenceDir && !writeEvidence) {
    t.after(() => rm(evidenceDir, { recursive: true, force: true }));
  }
  const harness = spawn(process.execPath, [join('scripts', 'canvas-harness.mjs'), '--port', String(PORT)], {
    cwd: plugin,
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let harnessLog = '';
  harness.stdout.on('data', (chunk) => { harnessLog += chunk; });
  harness.stderr.on('data', (chunk) => { harnessLog += chunk; });
  t.after(() => { harness.kill('SIGTERM'); });

  const ready = await waitForServer(ORIGIN);
  await writeFile(join(evidenceDir, 'e2e-harness.log'), harnessLog);
  assert.ok(ready, `ENVIRONMENT: canvas harness 未就绪（${ORIGIN}）\n${harnessLog.slice(-2000)}`);

  const config = {
    origin: ORIGIN,
    evidenceDir,
    tokens: HOST_TOKENS,
    squareImage: SQUARE_IMAGE,
    portraitImage: PORTRAIT_IMAGE,
    landscapeImage: LANDSCAPE_IMAGE,
    taskName: `slot-preview-card-fit-${randomUUID().slice(0, 8)}`,
  };
  // 旅程自身落盘几何结果；删除旧文件，只有本次运行写出的才算数。
  const geometryFile = join(evidenceDir, 'e2e-geometry.json');
  await rm(geometryFile, { force: true });
  const ego = await runEgo(`const drive = ${browserJourney.toString()};\nawait drive(${JSON.stringify(config)});`);
  await writeFile(join(evidenceDir, 'e2e-ego.stdout.log'), ego.stdout);
  await writeFile(join(evidenceDir, 'e2e-ego.stderr.log'), ego.stderr);
  // ego 关闭任务空间时以非零码退出；旅程完成与否由几何文件是否产出决定。
  assert.ok([0, 8].includes(ego.exitCode), `ENVIRONMENT: ego-browser 异常退出码 ${ego.exitCode}\n${ego.stderr.slice(-2000)}`);
  const geometry = JSON.parse(await readFile(geometryFile, 'utf8'));
  await writeFile(join(evidenceDir, 'e2e-report.json'), `${JSON.stringify({ origin: ORIGIN, geometry }, null, 2)}\n`);

  const { square, portrait, landscape, stressed, lightPortrait, narrowPortrait, narrowViewport } = geometry;

  // A1 卡片尺寸跟随素材：小方图不得把卡片撑到定位轨道满宽（240）。
  assert.ok(square.card.width < 240, `A1: 96×96 方图下卡片仍占满轨道宽度 ${square.card.width}`);
  assert.ok(Math.abs(square.card.width - (square.image.width + 12)) <= 2, `A1: 卡片宽度应≈图片宽+内边距，card=${square.card.width} image=${square.image.width}`);
  assert.ok(portrait.card.height > portrait.card.width, 'A1: 竖图卡片未呈竖长');
  assert.ok(landscape.card.width > landscape.card.height, 'A1: 横图卡片未呈横宽');
  // A2 卡片比例跟随素材：方图 → 方卡；竖图 → 竖卡。
  assert.ok(Math.abs(square.card.width / square.card.height - 1) <= 0.05, `A2: 方图卡片比例 ${(square.card.width / square.card.height).toFixed(3)}`);
  assert.ok(Math.abs(portrait.card.width / portrait.card.height - 0.5) <= 0.05, `A2: 竖图卡片比例 ${(portrait.card.width / portrait.card.height).toFixed(3)} 应≈0.5`);
  // A3 按钮组在卡片外侧下方。
  assert.ok(square.hasActionsOutsideCard, 'A3: 按钮组仍在卡片内部');
  assert.ok(square.actions.top >= square.card.bottom, `A3: 按钮组未在卡片下方 actions.top=${square.actions.top} card.bottom=${square.card.bottom}`);
  assert.ok(portrait.actions.top >= portrait.card.bottom, `A3: 竖图下按钮组未在卡片下方 actions.top=${portrait.actions.top} card.bottom=${portrait.card.bottom}`);
  assert.ok(landscape.actions.top >= landscape.card.bottom, `A3: 横图下按钮组未在卡片下方 actions.top=${landscape.actions.top} card.bottom=${landscape.card.bottom}`);
  // A4 卡片自身仍是可见的卡片。
  assert.notEqual(square.cardBackground, 'rgba(0, 0, 0, 0)', 'A4: 卡片背景透明');
  assert.notEqual(square.cardBorderWidth, '0px', 'A4: 卡片无边框');
  assert.notEqual(square.cardRadius, '0px', 'A4: 卡片无圆角');
  // A5 两个按钮仍是横向单行且文案已更新为「替换」「移除」。
  assert.equal(square.buttonsSameRow, true, `A5: 两个按钮不在同一行 ${JSON.stringify(square.buttons)}`);
  assert.deepEqual(square.labels, ['替换', '移除'], `A5: 按钮文案 ${JSON.stringify(square.labels)}`);
  // A6 压力场景：媒体超高时按钮组仍留在视口内且仍在卡片下方。
  assert.ok(stressed.actions.bottom <= geometry.viewport.height, `A6: 按钮组被挤出视口 actions.bottom=${stressed.actions.bottom} viewport=${geometry.viewport.height}`);
  assert.ok(stressed.actions.top >= stressed.card.bottom, 'A6: 压力场景下按钮组未在卡片下方');
  // A7 卡片与按钮组共用同一定位容器（悬停判定区域未被破坏）。
  assert.ok(square.popover.width >= square.card.width, 'A7: 定位容器窄于卡片');
  assert.ok(square.actions.left >= square.popover.left - 1 && square.actions.right <= square.popover.right + 1, 'A7: 按钮组超出定位容器横向范围');
  // A8 预览容器、卡片、操作行均在被悬停缩略图正中上方。
  for (const [label, sample] of [['square-slot1', square], ['portrait-slot2', portrait], ['landscape-slot2', landscape], ['light-portrait-slot2', lightPortrait]]) {
    const anchorCx = sample.anchor.left + sample.anchor.width / 2;
    const popoverCx = sample.popover.left + sample.popover.width / 2;
    const cardCx = sample.card.left + sample.card.width / 2;
    const actionsCx = sample.actions.left + sample.actions.width / 2;
    assert.ok(Math.abs(popoverCx - anchorCx) <= 1.5, `A8(${label}): popover center ${popoverCx.toFixed(2)} != anchor center ${anchorCx.toFixed(2)}`);
    assert.ok(Math.abs(cardCx - anchorCx) <= 1.5, `A8(${label}): card center ${cardCx.toFixed(2)} != anchor center ${anchorCx.toFixed(2)}`);
    assert.ok(Math.abs(actionsCx - anchorCx) <= 1.5, `A8(${label}): actions center ${actionsCx.toFixed(2)} != anchor center ${anchorCx.toFixed(2)}`);
    assert.ok(sample.actions.bottom <= sample.anchor.top, `A8(${label}): actions.bottom=${sample.actions.bottom} > anchor.top=${sample.anchor.top}`);
  }
  // A9 透明两侧指针穿透，卡片与操作行保持可交互。
  assert.equal(square.popover.pointerEvents, 'none', 'A9: .wf-slot-hover-preview 必须 pointer-events: none');
  assert.equal(square.cardPointerEvents, 'auto', 'A9: .wf-slot-hover-preview__card 必须 pointer-events: auto');
  assert.equal(square.actions.pointerEvents, 'auto', 'A9: .wf-slot-hover-preview__actions 必须 pointer-events: auto');
  assert.equal(square.flankHitIsPopover, false, `A9: 侧翼空白不应拦截 pointer 事件 (hit=${square.flankHitTag}.${square.flankHitClass})`);
  // A10 窄屏 390px 钳位在视口安全边距 [12, width - 12] 内。
  assert.ok(narrowPortrait.popover.left >= 11.5, `A10: narrow left=${narrowPortrait.popover.left} < 12`);
  assert.ok(narrowPortrait.popover.right <= narrowViewport.width - 11.5, `A10: narrow right=${narrowPortrait.popover.right} > ${narrowViewport.width - 12}`);
  // A11 点击「移除」后上游连线取消、上游节点保留、缩略图 1 保留、单步撤销完整恢复。
  assert.deepEqual(geometry.afterRemove.edgeIds, ['e-vsrc-text'], `A11: 移除后残留连线 ${JSON.stringify(geometry.afterRemove)}`);
  assert.equal(geometry.afterRemove.hasEdge2Dom, false, 'A11: React Flow DOM 中仍保留已移除连线');
  assert.equal(geometry.afterRemove.hasNode2, true, 'A11: 上游素材节点不应被删除');
  assert.equal(geometry.afterRemove.hasSlot1, true, 'A11: 未移除的缩略图 1 不应受影响');
  assert.equal(geometry.afterRemove.hasSlot2, false, 'A11: 被移除的缩略图 2 应消失');
  assert.deepEqual(geometry.afterUndo.edgeIds, ['e-vsrc-2-text', 'e-vsrc-text'], 'A11: 撤销后连线未恢复');
  assert.equal(geometry.afterUndo.hasSlot2, true, 'A11: 撤销后缩略图 2 未恢复');
});
