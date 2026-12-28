import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearDerivedTaskActivity,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from './derivedTaskActivity.ts';
import { VIDEO_DEPTH_ORIGIN } from './planVideoDepthDownstream.ts';

test('活跃登记：register / release / isActive 成对生效', () => {
  clearDerivedTaskActivity(VIDEO_DEPTH_ORIGIN);
  assert.equal(isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, 'depth_1'), false);
  registerDerivedTask(VIDEO_DEPTH_ORIGIN, 'depth_1');
  assert.equal(isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, 'depth_1'), true);
  releaseDerivedTask(VIDEO_DEPTH_ORIGIN, 'depth_1');
  assert.equal(isDerivedTaskActive(VIDEO_DEPTH_ORIGIN, 'depth_1'), false);
});

test('自愈判定：只命中失联的深度派生 running 节点', () => {
  clearDerivedTaskActivity(VIDEO_DEPTH_ORIGIN);
  const running = { origin: VIDEO_DEPTH_ORIGIN, executionStatus: 'running' };
  assert.equal(shouldSelfHealDerivedTaskNode(running, 'depth_1'), VIDEO_DEPTH_ORIGIN, 'running 且无活跃请求 → 失联');

  registerDerivedTask(VIDEO_DEPTH_ORIGIN, 'depth_1');
  assert.equal(shouldSelfHealDerivedTaskNode(running, 'depth_1'), null, '本渲染器在跑 → 不得误判中断');
  releaseDerivedTask(VIDEO_DEPTH_ORIGIN, 'depth_1');

  assert.equal(
    shouldSelfHealDerivedTaskNode({ origin: VIDEO_DEPTH_ORIGIN, executionStatus: 'completed' }, 'depth_1'),
    null,
  );
  assert.equal(
    shouldSelfHealDerivedTaskNode({ origin: 'audio_extract', executionStatus: 'running' }, 'audio_1') === VIDEO_DEPTH_ORIGIN,
    false,
    '不得命中其他派生节点',
  );
  assert.equal(shouldSelfHealDerivedTaskNode({ materialType: 'video', executionStatus: 'running' }, 'v1'), null);
  assert.equal(shouldSelfHealDerivedTaskNode(undefined, 'depth_1'), null);
});
