/**
 * 深度视频运行态自愈端到端契约（Issue #3586）。
 *
 * 真实浏览器证据见 docs/evidence/workflow-depth-running-selfheal-3586/：
 * 重新加载后遗留 running 节点自动变「中断，请重试」；再点源胶囊真正重跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearDerivedTaskActivity,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from '../../src/canvas/editor/utils/derivedTaskActivity.ts';
import {
  planVideoDepthProvisioning,
  VIDEO_DEPTH_ORIGIN,
} from '../../src/canvas/editor/utils/planVideoDepthDownstream.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '../..');
const read = (rel) => readFileSync(join(pluginRoot, rel), 'utf8');

const materialNodeSrc = read('src/canvas/editor/components/MaterialNode/index.tsx');
const zhDict = read('src/canvas/i18n/dict.zh.ts');

const sourceVideo = { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } };
const runningDepth = {
  id: 'depth_1',
  type: 'material',
  data: {
    materialType: 'video',
    executionStatus: 'running',
    origin: VIDEO_DEPTH_ORIGIN,
    sourceVideoNodeId: 'video_1',
    realPath: '/tmp/old.mp4',
  },
  position: { x: 580, y: 200 },
};

test('E2E 自愈：失联 running 节点可重试，真实进行中不误判', () => {
  clearDerivedTaskActivity(VIDEO_DEPTH_ORIGIN);
  assert.equal(shouldSelfHealDerivedTaskNode(runningDepth.data, 'depth_1'), VIDEO_DEPTH_ORIGIN);
  registerDerivedTask(VIDEO_DEPTH_ORIGIN, 'depth_1');
  assert.equal(shouldSelfHealDerivedTaskNode(runningDepth.data, 'depth_1'), null);
  releaseDerivedTask(VIDEO_DEPTH_ORIGIN, 'depth_1');
  assert.equal(isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, 'depth_1'), false);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: VIDEO_DEPTH_ORIGIN, executionStatus: 'completed' }, 'depth_1'), null);
});

test('E2E 重跑：传入 existingNodeId 时 running 且失联 → update（清旧媒体），running 且活跃 → noop', () => {
  const active = planVideoDepthProvisioning({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    existingNodeId: 'depth_1',
    label: '深度视频',
    currentNodes: [sourceVideo, runningDepth],
    currentEdges: [{ source: 'video_1', target: 'depth_1' }],
    isNodeActive: () => true,
  });
  assert.equal(active.mode, 'noop');

  const stale = planVideoDepthProvisioning({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    existingNodeId: 'depth_1',
    label: '深度视频',
    currentNodes: [sourceVideo, runningDepth],
    currentEdges: [{ source: 'video_1', target: 'depth_1' }],
    isNodeActive: () => false,
  });
  assert.equal(stale.mode, 'update');
  assert.equal(stale.targetNodeId, 'depth_1');
  assert.equal(stale.nodePatches[0].data.executionStatus, 'running');
  assert.equal(stale.nodePatches[0].data.realPath, undefined);
});

test('E2E 接线：组件挂载统一自愈、请求登记/释放、文案齐备', () => {
  assert.match(materialNodeSrc, /shouldSelfHealDerivedTaskNode/, '节点必须挂载统一自愈判定');
  assert.match(materialNodeSrc, /registerDerivedTask/, '请求开始必须登记活跃');
  assert.match(materialNodeSrc, /releaseDerivedTask/, '请求结束必须释放活跃');
  assert.match(materialNodeSrc, /isDerivedTaskActive/, '预建与重试必须传入真实活跃判定');
  assert.match(zhDict, /'depthVideo\.toast\.interrupted': '上次深度视频转换被中断，请重试'/);
});
