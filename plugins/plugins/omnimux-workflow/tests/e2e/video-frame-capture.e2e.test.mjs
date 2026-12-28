/**
 * 视频节点「片段截图」端到端契约（Issue #1193）。
 *
 * 覆盖四层真实契约：
 * 1. 工具栏下拉菜单、保活、隐藏测量副本隔离、API/路由接线与双语词典齐备；
 * 2. 350px 标准视频节点 5 主胶囊宽度预算 & 200px 窄节点折叠；
 * 3. 连续截取首帧/当前帧/尾帧创建 3 个独立无重叠图片节点（建立非执行溯源连线，零侵入源视频）；
 * 4. 真实 FFmpeg + 真实 videoFrameCaptureRoutes 在 3 色合成 MP4 上的像素级端到端校验。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PILL_MAX_WIDTH,
  partitionToolbarActions,
  pillMaxWidthForNode,
  VIDEO_PILL_MAX_WIDTH,
} from '../../src/canvas/editor/utils/nodeToolbarLogic.ts';
import {
  planVideoFrameCaptureProvisioning,
  planVideoFrameCaptureSettlement,
  VIDEO_FRAME_CAPTURE_ORIGIN,
} from '../../src/canvas/editor/utils/planVideoFrameCaptureDownstream.ts';
import { pathToFileURL } from 'node:url';
import { createVideoFrameCaptureRoutes } from '../../src/workflow/routes/videoFrameCaptureRoutes.ts';
import { getVideoToolDef } from '../../src/shared/videoTools/registry.ts';
import zhDict from '../../src/canvas/i18n/dict.zh.ts';
import enDict from '../../src/canvas/i18n/dict.en.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '../..');
const read = (rel) => readFileSync(join(pluginRoot, rel), 'utf8');

const require = createRequire(join(pluginRoot, '../../package.json'));
const { PNG } = require('pngjs');

const pillSrc = read('src/canvas/editor/components/FloatingTopPill.tsx');
const materialNodeSrc = read('src/canvas/editor/components/MaterialNode/index.tsx');
const videoToolsHookSrc = read('src/canvas/editor/hooks/useVideoNodeTools.tsx');
const apiClientSrc = read('src/canvas/bridge/apiClient.ts');
const sharedApiSrc = read('src/shared/api.ts');
const canvasRoutesSrc = read('src/workflow/routes/canvasRoutes.ts');
const videoToolRouteGroupSrc = read('src/workflow/routes/groups/videoToolRoutes.ts');

test('E2E 接线：片段截图胶囊、Portal 菜单保活、隐藏测量副本隔离与路由注册', () => {
  assert.match(pillSrc, /menuItems\?: FloatingPillMenuItem\[\]/);
  assert.match(pillSrc, /onMenuOpenChange\?: \(open: boolean\) => void/);
  assert.match(pillSrc, /const MeasurePillButton/);
  assert.match(pillSrc, /tabIndex=\{-1\}/);
  assert.match(pillSrc, /<MeasurePillButton key=\{action\.key\} action=\{action\} \/>/);
  assert.match(pillSrc, /data-pill-action-key=\{measureKey \? undefined : action\.key\}/);
  assert.match(pillSrc, /wf-floating-top-pill__more-group-label/);

  const captureDef = getVideoToolDef('capture-frame');
  assert.ok(captureDef);
  const subItemIds = new Set((captureDef.subItems ?? []).map((item) => item.id));
  assert.ok(subItemIds.has('capture-frame-current'));
  assert.ok(subItemIds.has('capture-frame-first'));
  assert.ok(subItemIds.has('capture-frame-last'));
  assert.match(videoToolsHookSrc, /def\.id === 'capture-frame'/);
  assert.match(materialNodeSrc, /useVideoNodeTools/);
  assert.match(materialNodeSrc, /onMenuOpenChange=\{setPillMenuOpen\}/);
  assert.match(materialNodeSrc, /hovered: isHovered \|\| pillMenuOpen/);
  assert.match(materialNodeSrc, /videoRef=\{materialType === 'video' \? videoElRef : undefined\}/);
  assert.match(materialNodeSrc, /captureVideoFrame/);
  assert.match(materialNodeSrc, /shouldSelfHealDerivedTaskNode/);
  assert.match(materialNodeSrc, /handleRetryFrameCapture/);

  assert.doesNotMatch(
    materialNodeSrc.slice(materialNodeSrc.indexOf('handleCaptureFrame'), materialNodeSrc.indexOf('handleAddToConversation')),
    /toast\.success/,
  );

  assert.match(apiClientSrc, /WORKFLOW_API_ROUTES\.captureVideoFrame/);
  assert.match(sharedApiSrc, /workspaces\/\$\{workspaceId\}\/capture-frame/);
  assert.match(canvasRoutesSrc, /createVideoToolRouteGroup/);
  assert.match(videoToolRouteGroupSrc, /createVideoFrameCaptureRoutes/);
});

test('E2E 文案：中英词典键齐备且无中点分隔符', () => {
  const keys = [
    'pill.captureFrame',
    'captureFrame.currentFrame',
    'captureFrame.firstFrame',
    'captureFrame.lastFrame',
    'captureFrame.nodeLabel.current',
    'captureFrame.nodeLabel.first',
    'captureFrame.nodeLabel.last',
    'captureFrame.running',
    'captureFrame.toast.failed',
    'captureFrame.toast.interrupted',
    'captureFrame.noWorkspace',
    'captureFrame.noVideo',
  ];
  const zhMap = new Map(Object.entries(zhDict));
  const enMap = new Map(Object.entries(enDict));
  for (const key of keys) {
    assert.ok(zhMap.has(key), `missing zh key ${key}`);
    assert.ok(enMap.has(key), `missing en key ${key}`);
    assert.equal(zhMap.get(key).includes('·'), false, `zh key ${key} contains middot`);
    assert.equal(enMap.get(key).includes('·'), false, `en key ${key} contains middot`);
  }
  assert.equal(zhDict['pill.captureFrame'], '片段截图');
  assert.equal(zhDict['captureFrame.currentFrame'], '截取当前帧');
  assert.equal(zhDict['captureFrame.firstFrame'], '截取首帧');
  assert.equal(zhDict['captureFrame.lastFrame'], '截取尾帧');
});

test('E2E 宽度预算：350px 视频节点容纳 5 主胶囊 + 保存 + 会话，200px 窄节点折入更多', () => {
  const VIDEO_ACTIONS_5 = [
    { id: 'deconstruct-video', section: 'primary', width: 82 },
    { id: 'storyboard-video', section: 'primary', width: 70 },
    { id: 'extract-audio', section: 'primary', width: 82 },
    { id: 'depth-video', section: 'primary', width: 82 },
    { id: 'capture-frame', section: 'primary', width: 102 },
    { id: 'save-file', section: 'secondary', width: 29 },
    { id: 'chat', section: 'secondary', width: 29 },
  ];

  assert.equal(DEFAULT_PILL_MAX_WIDTH, 424);
  const fullBudget = pillMaxWidthForNode(350, VIDEO_PILL_MAX_WIDTH);
  assert.equal(fullBudget, VIDEO_PILL_MAX_WIDTH);
  const fullPlan = partitionToolbarActions(VIDEO_ACTIONS_5, {
    maxWidth: fullBudget,
    moreWidth: 58,
    dividerWidth: 1,
    gap: 0,
  });
  assert.deepEqual(
    fullPlan.visible.map((item) => item.id),
    ['deconstruct-video', 'storyboard-video', 'extract-audio', 'depth-video', 'capture-frame', 'save-file', 'chat'],
  );
  assert.deepEqual(fullPlan.overflow, []);

  const narrowBudget = pillMaxWidthForNode(200, VIDEO_PILL_MAX_WIDTH);
  const narrowPlan = partitionToolbarActions(VIDEO_ACTIONS_5, {
    maxWidth: narrowBudget,
    moreWidth: 58,
    dividerWidth: 1,
    gap: 0,
  });
  assert.ok(narrowPlan.overflow.some((item) => item.id === 'capture-frame'));
});

test('E2E 旅程：连续截取首帧/当前帧/尾帧产生 3 个独立无连线图片节点，源视频零侵入', () => {
  const sourceVideo = {
    id: 'vid_1',
    type: 'material',
    position: { x: 100, y: 120 },
    data: { materialType: 'video', executionStatus: 'completed' },
  };
  const nodes = [sourceVideo];
  let seq = 0;

  for (const mode of ['first', 'current', 'last']) {
    const prov = planVideoFrameCaptureProvisioning({
      videoNodeId: 'vid_1',
      videoPosition: sourceVideo.position,
      videoNodeWidth: 350,
      mode,
      timeSeconds: mode === 'current' ? 1.5 : undefined,
      label: `示例 ${mode}`,
      aspectWidth: 640,
      aspectHeight: 360,
      currentNodes: nodes,
      createNodeId: () => `cap_${++seq}`,
    });
    assert.deepEqual(prov.addEdges, [
      {
        id: `edge_vid_1_cap_${seq}`,
        source: 'vid_1',
        target: `cap_${seq}`,
        sourceHandle: 'out',
        targetHandle: 'in',
      },
    ]);
    assert.equal(prov.nodePatches.length, 0);
    assert.equal(prov.addNodes[0].data.origin, VIDEO_FRAME_CAPTURE_ORIGIN);
    assert.equal(prov.addNodes[0].data.materialType, 'image');
    assert.equal(prov.addNodes[0].data.nodeKind, 'import');
    const settle = planVideoFrameCaptureSettlement({
      targetNodeId: prov.targetNodeId,
      captureResult: {
        mediaUrl: `/omnimux-workflow/media/video-frames/ws_1/${prov.targetNodeId}.png`,
        mimeType: 'image/png',
        sizeBytes: 2048,
        width: 640,
        height: 360,
      },
    });
    assert.equal(settle.nodePatches[0].data.status, 'ready');
    assert.equal(settle.nodePatches[0].data.executionStatus, 'completed');
    nodes.push({ ...prov.addNodes[0], data: { ...prov.addNodes[0].data, ...settle.nodePatches[0].data } });
  }

  const created = nodes.filter((n) => n.data.origin === VIDEO_FRAME_CAPTURE_ORIGIN);
  assert.equal(created.length, 3);
  assert.equal(new Set(created.map((n) => n.position.y)).size, 3);
  assert.equal(sourceVideo.data.executionStatus, 'completed');
});

function resolveToolBin(name) {
  try {
    return execFileSync('which', [name], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

const ffmpegBin = resolveToolBin('ffmpeg');
const ffprobeBin = resolveToolBin('ffprobe');

test(
  'E2E 真实 FFmpeg 像素校验：红/绿/蓝 3 秒合成视频精准截取首帧、1.5s 当前帧、尾帧与 EOF',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-frame-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const videoPath = join(root, 'rgb-3s.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0xff0000:s=640x360:r=25:d=1',
      '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=640x360:r=25:d=1',
      '-f', 'lavfi', '-i', 'color=c=0x0000ff:s=640x360:r=25:d=1',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      videoPath,
    ]);

    const videoPluginPkg = join(pluginRoot, '..', 'omnimux-video', 'src', 'index.js');
    const videoPlugin = await import(pathToFileURL(videoPluginPkg).href);
    const provided = new Map();
    const disposers = [];
    videoPlugin.apply(
      {
        provide(name, service) { provided.set(name, service); },
        get(name) { return provided.get(name); },
        effect(factory) { disposers.push(factory()); },
        tools: { register() { return () => {}; } },
      },
      { video: { ffmpegPath: ffmpegBin, maxConcurrent: 2 } },
    );
    t.after(() => { for (const d of disposers) d?.(); });
    const videoProcess = provided.get('videoProcess');
    assert.equal(typeof videoProcess?.execute, 'function');

    const store = {
      workspacesDir: wsDir,
      get(id) {
        if (id !== 'ws_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot() {
        return { path: join(wsDir, 'ws_e2e') };
      },
    };
    const routes = createVideoFrameCaptureRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    async function captureAndSample(mode, timeSeconds) {
      const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame', {
        url: '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame',
        method: 'POST',
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        body: { nodeId: 'vid_rgb', videoPath, mode, ...(timeSeconds !== undefined ? { timeSeconds } : {}) },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.width, 640);
      assert.equal(res.body.data.height, 360);
      assert.equal(res.body.data.mimeType, 'image/png');
      const png = PNG.sync.read(readFileSync(res.body.data.imagePath));
      assert.equal(png.width, 640);
      assert.equal(png.height, 360);
      const idx = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * 4;
      return [png.data[idx], png.data[idx + 1], png.data[idx + 2]];
    }

    const firstRgb = await captureAndSample('first');
    const midRgb = await captureAndSample('current', 1.5);
    const lastRgb = await captureAndSample('last');
    const eofRgb = await captureAndSample('current', 3.0);

    assert.equal(firstRgb[0] > 200 && firstRgb[1] < 40 && firstRgb[2] < 40, true, `first expected red, got ${firstRgb}`);
    assert.equal(midRgb[1] > 200 && midRgb[0] < 40 && midRgb[2] < 40, true, `1.5s expected green, got ${midRgb}`);
    assert.equal(lastRgb[2] > 200 && lastRgb[0] < 40 && lastRgb[1] < 40, true, `last expected blue, got ${lastRgb}`);
    assert.equal(eofRgb[2] > 200 && eofRgb[0] < 40 && eofRgb[1] < 40, true, `EOF expected blue, got ${eofRgb}`);
  },
);
