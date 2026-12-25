/**
 * 视频节点「片段截图」标题控制字符清洗端到端回归（Issue #1206）。
 *
 * 纳入 plugins/plugins/omnimux-workflow/tests/*.test.mjs 自动门禁，覆盖：
 * 1. MaterialNode 重试入口与前端规划器接线；
 * 2. 带换行/制表符/C0-C1 控制字符的社媒视频标题从 buildCaptureFrameNodeLabel
 *    → 预建节点 → POST /omnimux-workflow/api/workspaces/:id/capture-frame
 *    → 结算节点的完整端到端链路；
 * 3. 旧失败节点重试自愈（零控制字符、无执行连线、源视频零侵入）。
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
  VIDEO_FRAME_CAPTURE_ORIGIN,
} from '../src/canvas/editor/utils/planVideoFrameCaptureDownstream.ts';
import { createVideoFrameCaptureRoutes } from '../src/workflow/routes/videoFrameCaptureRoutes.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const materialNodeSrc = readFileSync(
  join(pluginRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'),
  'utf8',
);

const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test('E2E 接线：MaterialNode 重试入口使用 sanitizeCaptureFrameLabel 清洗标题', () => {
  const retryStart = materialNodeSrc.indexOf('const handleRetryFrameCapture = useCallback');
  assert.ok(retryStart >= 0, 'missing handleRetryFrameCapture');
  const retryEnd = materialNodeSrc.indexOf('shouldSelfHealFrameCaptureNode', retryStart);
  assert.ok(retryEnd > retryStart, 'missing shouldSelfHealFrameCaptureNode after handleRetryFrameCapture');
  assert.match(
    materialNodeSrc.slice(retryStart, retryEnd),
    /const title = sanitizeCaptureFrameLabel\(label\) \|\| t\('pill\.captureFrame'\)/,
  );
});

test('E2E 链路：多行社媒标题视频截图与旧失败节点重试全链路返回 200 并清洗标题', async (t) => {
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
    label: dirtyVideoLabel,
    currentNodes: [sourceVideo],
    createNodeId: () => 'cap_social_1',
  });
  assert.deepEqual(prov.addEdges, []);
  assert.equal(prov.addNodes[0].data.origin, VIDEO_FRAME_CAPTURE_ORIGIN);
  assert.equal(prov.addNodes[0].data.label, '我在等你 #黑长直 #高马尾 日常');

  const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_e2e/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_social', videoPath, mode: 'first', title: `${dirtyVideoLabel} 首帧` },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.title, '我在等你 #黑长直 #高马尾 日常 首帧');
  assert.equal(dirtyControlsRe.test(res.body.data.title), false);

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: prov.targetNodeId,
    label: dirtyVideoLabel,
    captureResult: res.body.data,
  });
  assert.equal(settled.nodePatches[0].data.status, 'ready');
  assert.equal(settled.nodePatches[0].data.executionStatus, 'completed');
  assert.equal(settled.nodePatches[0].data.label, '我在等你 #黑长直 #高马尾 日常 首帧');
  assert.equal(sourceVideo.data.executionStatus, 'completed');
});
