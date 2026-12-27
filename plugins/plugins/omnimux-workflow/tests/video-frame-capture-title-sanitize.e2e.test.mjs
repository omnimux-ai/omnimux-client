/**
 * 视频节点「片段截图」标题控制字符清洗端到端回归（Issue #1206）。
 *
 * 纳入 plugins/plugins/omnimux-workflow/tests/*.test.mjs 自动门禁（使用桩 videoProcess
 * 写入最小 PNG 头以保证无 FFmpeg 的 CI 环境稳定运行；真实 FFmpeg 像素校验见
 * tests/e2e/video-frame-capture.e2e.test.mjs），覆盖：
 * 1. MaterialNode 重试入口与前端规划器接线；
 * 2. 带换行/制表符/C0-C1 控制字符的社媒视频标题从 buildCaptureFrameNodeLabel
 *    → 预建节点 → POST /omnimux-workflow/api/workspaces/:id/capture-frame
 *    → 结算节点的完整端到端链路；
 * 3. 旧失败节点（status: 'failed'、executionStatus: 'error'、脏 label）重试清洗并回填原节点。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCaptureFrameNodeLabel,
  planVideoFrameCaptureProvisioning,
  planVideoFrameCaptureSettlement,
  sanitizeCaptureFrameLabel,
  VIDEO_FRAME_CAPTURE_ORIGIN,
  VIDEO_FRAME_CAPTURE_SOURCE_HANDLE,
  VIDEO_FRAME_CAPTURE_TARGET_HANDLE,
} from '../src/canvas/editor/utils/planVideoFrameCaptureDownstream.ts';
import { planCanvasInputMutation } from '../src/shared/graph/canvasInputMutationGateway.ts';
import { createVideoFrameCaptureRoutes } from '../src/workflow/routes/videoFrameCaptureRoutes.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const materialNodeSrc = readFileSync(
  join(pluginRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'),
  'utf8',
);
const animatedEdgeSrc = readFileSync(
  join(pluginRoot, 'src/canvas/editor/components/AnimatedEdge.tsx'),
  'utf8',
);

const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function makeRouteFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wf-frame-title-e2e-'));
  const mediaDir = join(root, 'media');
  const wsDir = join(root, 'workspaces');
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(join(wsDir, 'ws_e2e'), { recursive: true });
  const videoPath = join(root, 'social-video.mp4');
  writeFileSync(videoPath, Buffer.from('fake-mp4'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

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
    getSeam: (name) => (name === 'videoProcess' ? {
      async execute(args) {
        writeFileSync(args.dest, FAKE_PNG);
        return { files: [{ path: args.dest, kind: 'image', meta: { width: 720, height: 1280, timeSeconds: 0 } }] };
      },
    } : undefined),
  });
  return { routes, videoPath };
}

test('E2E 接线：MaterialNode 重试入口使用 sanitizeCaptureFrameLabel 清洗标题', () => {
  const retryStart = materialNodeSrc.indexOf('const handleRetryFrameCapture = useCallback');
  assert.ok(retryStart >= 0, 'missing handleRetryFrameCapture');
  const retryEnd = materialNodeSrc.indexOf('shouldSelfHealDerivedTaskNode', retryStart);
  assert.ok(retryEnd > retryStart, 'missing shouldSelfHealDerivedTaskNode after handleRetryFrameCapture');
  assert.match(
    materialNodeSrc.slice(retryStart, retryEnd),
    /const title = sanitizeCaptureFrameLabel\(label\) \|\| t\('pill\.captureFrame'\)/,
  );
});

test('E2E 链路：多行社媒标题视频截图从构建标签到路由与结算全链路返回 200 并清洗标题', async (t) => {
  const { routes, videoPath } = makeRouteFixture(t);
  const dirtyControlsRe = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
  const dirtyVideoLabel = '我在等你\n#黑长直 #高马尾\r\n\t日常';

  const frameLabel = buildCaptureFrameNodeLabel({
    videoLabel: dirtyVideoLabel,
    mode: 'first',
    labels: { current: '当前帧', first: '首帧', last: '尾帧' },
  });
  assert.equal(frameLabel, '我在等你 #黑长直 #高马尾 日常 首帧');
  assert.equal(dirtyControlsRe.test(frameLabel), false);

  const sourceVideo = {
    id: 'vid_social',
    type: 'material',
    position: { x: 100, y: 120 },
    data: { materialType: 'video', executionStatus: 'completed', label: dirtyVideoLabel },
  };
  const prov = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_social',
    videoPosition: sourceVideo.position,
    videoNodeWidth: 350,
    mode: 'first',
    label: frameLabel,
    runningMessage: '正在截取画面…',
    currentNodes: [sourceVideo],
    createNodeId: () => 'cap_social_1',
  });
  assert.deepEqual(prov.addEdges, [
    {
      id: 'edge_vid_social_cap_social_1',
      source: 'vid_social',
      target: 'cap_social_1',
      sourceHandle: VIDEO_FRAME_CAPTURE_SOURCE_HANDLE,
      targetHandle: VIDEO_FRAME_CAPTURE_TARGET_HANDLE,
    },
  ]);
  const committed = planCanvasInputMutation(
    { nodes: [sourceVideo], edges: [] },
    { addNodes: prov.addNodes, addEdges: prov.addEdges, nodePatches: prov.nodePatches },
  );
  assert.equal(committed.status, 'allowed');
  assert.equal(committed.edges.length, 1);
  assert.equal(prov.addNodes[0].data.origin, VIDEO_FRAME_CAPTURE_ORIGIN);
  assert.equal(prov.addNodes[0].data.label, '我在等你 #黑长直 #高马尾 日常 首帧');
  assert.equal(prov.addNodes[0].data.executionProgressMessage, '正在截取画面…');

  const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_social', videoPath, mode: 'first', title: frameLabel },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.title, '我在等你 #黑长直 #高马尾 日常 首帧');
  assert.equal(dirtyControlsRe.test(res.body.data.title), false);

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: prov.targetNodeId,
    label: frameLabel,
    captureResult: res.body.data,
  });
  assert.equal(settled.nodePatches[0].nodeId, 'cap_social_1');
  assert.equal(settled.nodePatches[0].data.status, 'ready');
  assert.equal(settled.nodePatches[0].data.executionStatus, 'completed');
  assert.equal(settled.nodePatches[0].data.executionProgress, undefined);
  assert.equal(settled.nodePatches[0].data.executionProgressMessage, undefined);
  assert.equal(settled.nodePatches[0].data.label, '我在等你 #黑长直 #高马尾 日常 首帧');
});

test('E2E 接线：片段截图原子连线、处理态文案、自适应骨架与运行态连线流光', () => {
  const captureStart = materialNodeSrc.indexOf('const handleCaptureFrame = useCallback');
  assert.ok(captureStart >= 0, 'missing handleCaptureFrame');
  const captureEnd = materialNodeSrc.indexOf('const handleAddToConversation = useCallback', captureStart);
  assert.ok(captureEnd > captureStart, 'missing handleAddToConversation after handleCaptureFrame');
  const captureBody = materialNodeSrc.slice(captureStart, captureEnd);
  assert.match(captureBody, /runningMessage:\s*t\('captureFrame\.running'\)/);
  assert.match(captureBody, /addEdges:\s*provision\.addEdges/);
  assert.match(captureBody, /applied\.status !== 'allowed'/);

  assert.match(
    materialNodeSrc,
    /materialType === 'text' \|\| \(materialType === 'image' && nodeData\.origin === VIDEO_FRAME_CAPTURE_ORIGIN\)\s*\?\s*'auto'/,
  );
  assert.match(animatedEdgeSrc, /runningNodeIdsCache\s*=\s*new WeakMap/);
  assert.match(animatedEdgeSrc, /function getRunningNodeIds\(/);
  assert.match(animatedEdgeSrc, /node\?\.data\?\.executionStatus === 'running'/);
  assert.match(animatedEdgeSrc, /getRunningNodeIds\(state\.nodes\)\.has\(target\)/);
  assert.doesNotMatch(animatedEdgeSrc, /status === 'generating'/);

  const retryStart = materialNodeSrc.indexOf('const handleRetryFrameCapture = useCallback');
  const selfHealStart = materialNodeSrc.indexOf('shouldSelfHealDerivedTaskNode', retryStart);
  assert.ok(retryStart >= 0 && selfHealStart > retryStart, 'missing retry/self-heal handlers');
  const retryBody = materialNodeSrc.slice(retryStart, selfHealStart);
  assert.match(retryBody, /executionProgress:\s*undefined,\s*executionProgressMessage:\s*t\('captureFrame\.running'\)/);
  const retrySettlementCalls = retryBody.match(/planVideoFrameCaptureSettlement\(\{\s*targetNodeId:\s*id,\s*error:\s*message\s*\}\)/g) ?? [];
  assert.equal(retrySettlementCalls.length, 2, 'retry error and catch branches must both delegate to planVideoFrameCaptureSettlement');
  const errSettlement = planVideoFrameCaptureSettlement({ targetNodeId: 'cap_err', error: 'boom' });
  assert.equal(errSettlement.nodePatches[0].data.executionProgress, undefined);
  assert.equal(errSettlement.nodePatches[0].data.executionProgressMessage, undefined);

  const selfHealEnd = materialNodeSrc.indexOf('const handleMediaRetry = useCallback', selfHealStart);
  assert.ok(selfHealEnd > selfHealStart, 'missing handleMediaRetry after self-heal effect');
  assert.match(
    materialNodeSrc.slice(selfHealStart, selfHealEnd),
    /executionProgress:\s*undefined,\s*executionProgressMessage:\s*undefined/,
  );
});

test('E2E 重试自愈：既有失败截图节点携带脏 label 重试后原地收敛并清洗标题', async (t) => {
  const { routes, videoPath } = makeRouteFixture(t);
  const dirtyControlsRe = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
  const legacyNode = {
    id: 'cap_legacy_failed',
    data: {
      origin: VIDEO_FRAME_CAPTURE_ORIGIN,
      sourceVideoNodeId: 'vid_social',
      sourceVideoPath: videoPath,
      captureMode: 'current',
      captureTimeSeconds: 1.5,
      status: 'failed',
      executionStatus: 'error',
      executionError: 'title 必须是无控制字符的字符串',
      label: '旧失败节点\n#多行标题\x07\ud83d',
    },
  };

  const retryTitle = sanitizeCaptureFrameLabel(legacyNode.data.label) || '片段截图';
  assert.equal(dirtyControlsRe.test(retryTitle), false);
  assert.equal(retryTitle.isWellFormed(), true);

  const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: {
      nodeId: legacyNode.data.sourceVideoNodeId,
      videoPath,
      mode: legacyNode.data.captureMode,
      timeSeconds: legacyNode.data.captureTimeSeconds,
      title: retryTitle,
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(dirtyControlsRe.test(res.body.data.title), false);
  assert.equal(res.body.data.title.isWellFormed(), true);

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: legacyNode.id,
    label: legacyNode.data.label,
    captureResult: res.body.data,
  });
  assert.equal(settled.nodePatches[0].nodeId, 'cap_legacy_failed');
  assert.equal(settled.nodePatches[0].data.status, 'ready');
  assert.equal(settled.nodePatches[0].data.executionStatus, 'completed');
  assert.equal(settled.nodePatches[0].data.executionError, undefined);
  assert.equal(settled.nodePatches[0].data.label, '旧失败节点 #多行标题 \ufffd');
});
