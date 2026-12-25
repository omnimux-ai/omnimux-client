import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCaptureFrameNodeLabel,
  formatCaptureTimestamp,
  planVideoFrameCaptureProvisioning,
  planVideoFrameCaptureSettlement,
  VIDEO_FRAME_CAPTURE_ORIGIN,
} from './planVideoFrameCaptureDownstream.ts';
import {
  clearFrameCaptureActivity,
  isFrameCaptureActive,
  registerFrameCapture,
  releaseFrameCapture,
  shouldSelfHealFrameCaptureNode,
} from './frameCaptureActivity.ts';

test('formatCaptureTimestamp & buildCaptureFrameNodeLabel omit middots', () => {
  assert.equal(formatCaptureTimestamp(0), '00:00');
  assert.equal(formatCaptureTimestamp(75.9), '01:15');
  assert.equal(formatCaptureTimestamp(3661), '1:01:01');

  const labels = { current: '当前帧', first: '首帧', last: '尾帧' };
  assert.equal(buildCaptureFrameNodeLabel({ videoLabel: '产品片', mode: 'first', labels }), '产品片 首帧');
  assert.equal(buildCaptureFrameNodeLabel({ videoLabel: '产品片', mode: 'last', labels }), '产品片 尾帧');
  assert.equal(buildCaptureFrameNodeLabel({ videoLabel: '产品片', mode: 'current', timeSeconds: 12.4, labels }), '产品片 当前帧 00:12');
  assert.equal(buildCaptureFrameNodeLabel({ mode: 'first', labels }), '首帧');
});

test('three captures create three distinct non-overlapping standalone image nodes with zero edges', () => {
  const sourceVideo = {
    id: 'vid_1',
    type: 'material',
    position: { x: 100, y: 200 },
    data: { materialType: 'video', executionStatus: 'completed' },
  };
  let seq = 0;
  const nodes = [sourceVideo];
  const created = [];

  for (const mode of ['first', 'current', 'last']) {
    const plan = planVideoFrameCaptureProvisioning({
      videoNodeId: 'vid_1',
      videoPosition: sourceVideo.position,
      videoNodeWidth: 350,
      mode,
      timeSeconds: mode === 'current' ? 1.5 : undefined,
      label: `片子 ${mode}`,
      aspectWidth: 640,
      aspectHeight: 360,
      currentNodes: nodes,
      createNodeId: () => `frame_${++seq}`,
    });
    assert.equal(plan.mode, 'create');
    assert.deepEqual(plan.addEdges, []);
    assert.equal(plan.nodePatches.length, 0);
    assert.equal(plan.addNodes[0].data.origin, VIDEO_FRAME_CAPTURE_ORIGIN);
    assert.equal(plan.addNodes[0].data.materialType, 'image');
    assert.equal(plan.addNodes[0].data.nodeKind, 'import');
    assert.equal(plan.addNodes[0].data.executionStatus, 'running');
    nodes.push(plan.addNodes[0]);
    created.push(plan.addNodes[0]);
  }

  assert.equal(new Set(created.map((n) => n.id)).size, 3);
  assert.equal(created[0].position.x, 570);
  assert.equal(created[1].position.x, 570);
  assert.equal(created[2].position.x, 570);
  assert.ok(created[1].position.y > created[0].position.y);
  assert.ok(created[2].position.y > created[1].position.y);

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: created[0].id,
    captureResult: {
      mediaUrl: '/omnimux-workflow/media/video-frames/ws/f.png',
      mimeType: 'image/png',
      sizeBytes: 12345,
      width: 640,
      height: 360,
    },
  });
  assert.equal(settled.nodePatches[0].data.status, 'ready');
  assert.equal(settled.nodePatches[0].data.executionStatus, 'completed');
  assert.deepEqual(settled.nodePatches[0].data.dimensions, { width: 640, height: 360 });
  assert.equal(settled.nodePatches[0].data.nodeHeight, 197);

  const failed = planVideoFrameCaptureSettlement({
    targetNodeId: created[1].id,
    error: 'ffmpeg missing',
  });
  assert.equal(failed.nodePatches[0].data.status, 'failed');
  assert.equal(failed.nodePatches[0].data.executionStatus, 'error');
  assert.equal(failed.nodePatches[0].data.executionError, 'ffmpeg missing');
});

test('group containment inherits parentId and expands group bounds', () => {
  const plan = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 40, y: 40 },
    videoNodeWidth: 350,
    parentGroupId: 'grp_1',
    mode: 'first',
    label: '首帧',
    currentNodes: [
      { id: 'grp_1', type: 'group', width: 420, height: 320, position: { x: 0, y: 0 }, data: { nodeIds: ['vid_1'] } },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 40 }, data: { materialType: 'video' } },
    ],
    createNodeId: () => 'frame_g1',
  });
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.equal(plan.addNodes[0].extent, 'parent');
  assert.equal(plan.nodePatches.length, 1);
  assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  assert.ok(plan.nodePatches[0].data.nodeIds.includes('frame_g1'));
});

test('frameCaptureActivity self-heals only orphaned running frame nodes', () => {
  clearFrameCaptureActivity();
  assert.equal(shouldSelfHealFrameCaptureNode({ origin: VIDEO_FRAME_CAPTURE_ORIGIN, executionStatus: 'running' }, 'f1'), true);
  assert.equal(shouldSelfHealFrameCaptureNode({ origin: 'video_depth', executionStatus: 'running' }, 'f1'), false);
  registerFrameCapture('f1');
  assert.equal(isFrameCaptureActive('f1'), true);
  assert.equal(shouldSelfHealFrameCaptureNode({ origin: VIDEO_FRAME_CAPTURE_ORIGIN, executionStatus: 'running' }, 'f1'), false);
  releaseFrameCapture('f1');
  assert.equal(isFrameCaptureActive('f1'), false);
  assert.equal(shouldSelfHealFrameCaptureNode({ origin: VIDEO_FRAME_CAPTURE_ORIGIN, executionStatus: 'running' }, 'f1'), true);
});
