import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIDEO_TRIM_ORIGIN,
  buildTrimNodeLabel,
  formatTrimSeconds,
  planVideoTrimProvisioning,
  planVideoTrimSettlement,
} from './planVideoTrimDownstream.ts';

test('formatTrimSeconds and buildTrimNodeLabel sanitize and format cleanly', () => {
  assert.equal(formatTrimSeconds(0), '0:00.0');
  assert.equal(formatTrimSeconds(7.3), '0:07.3');
  assert.equal(formatTrimSeconds(65.4), '1:05.4');
  assert.equal(buildTrimNodeLabel('  demo\nclip  ', 1, 2.5, '截取片段'), 'demo clip 0:01.0-0:02.5');
});

test('planVideoTrimProvisioning creates standalone node without mutating source node', () => {
  const source = {
    id: 'vid-1',
    type: 'material',
    position: { x: 100, y: 120 },
    data: { materialType: 'video', executionStatus: 'completed' },
  };
  const before = JSON.stringify(source.data);
  const plan = planVideoTrimProvisioning({
    videoNodeId: 'vid-1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    startSeconds: 1.0,
    endSeconds: 2.5,
    keepAudio: true,
    label: 'demo 0:01.0-0:02.5',
    runningMessage: '正在截取片段…',
    sourceVideoPath: '/tmp/source.mp4',
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'trim-1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'trim-1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].data.origin, VIDEO_TRIM_ORIGIN);
  assert.equal(plan.addNodes[0].data.trimStartSeconds, 1.0);
  assert.equal(plan.addNodes[0].data.trimEndSeconds, 2.5);
  assert.equal(plan.addNodes[0].data.trimKeepAudio, true);
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.nodePatches.length, 0);
  assert.equal(JSON.stringify(source.data), before);
});

test('planVideoTrimProvisioning supports in-place retry and active debounce', () => {
  const failed = {
    id: 'trim-1',
    type: 'material',
    position: { x: 570, y: 120 },
    data: {
      materialType: 'video',
      origin: VIDEO_TRIM_ORIGIN,
      executionStatus: 'error',
      status: 'failed',
    },
  };
  const retry = planVideoTrimProvisioning({
    videoNodeId: 'vid-1',
    videoPosition: { x: 100, y: 120 },
    videoNodeWidth: 350,
    startSeconds: 1.0,
    endSeconds: 2.5,
    keepAudio: false,
    existingNodeId: 'trim-1',
    currentNodes: [failed],
    currentEdges: [{ id: 'e1', source: 'vid-1', target: 'trim-1', sourceHandle: 'out', targetHandle: 'in' }],
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addNodes.length, 0);
  assert.equal(retry.nodePatches[0].data.executionStatus, 'running');
  assert.equal(retry.nodePatches[0].data.trimKeepAudio, false);

  const running = {
    ...failed,
    data: { ...failed.data, executionStatus: 'running', status: 'generating' },
  };
  const debounced = planVideoTrimProvisioning({
    videoNodeId: 'vid-1',
    videoPosition: { x: 100, y: 120 },
    videoNodeWidth: 350,
    startSeconds: 1.0,
    endSeconds: 2.5,
    keepAudio: true,
    existingNodeId: 'trim-1',
    currentNodes: [running],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(debounced.mode, 'noop');
});

test('planVideoTrimSettlement handles success and failure cleanly', () => {
  const ok = planVideoTrimSettlement({
    targetNodeId: 'trim-1',
    label: 'clip',
    trimResult: {
      videoPath: '/tmp/out.mp4',
      mediaUrl: '/omnimux-workflow/media/video-trim/ws/out.mp4',
      previewUrl: '/omnimux-workflow/media/video-trim/ws/out.mp4',
      relativePath: 'artifacts/out.mp4',
      startSeconds: 1.0,
      endSeconds: 2.5,
      durationSeconds: 1.5,
      keepAudio: true,
      mimeType: 'video/mp4',
      sizeBytes: 12345,
      title: 'clip',
    },
  });
  assert.equal(ok.nodePatches[0].data.executionStatus, 'completed');
  assert.equal(ok.nodePatches[0].data.status, 'ready');
  assert.equal(ok.nodePatches[0].data.duration, 1.5);
  assert.equal(ok.nodePatches[0].data.realPath, undefined);
  assert.equal(ok.nodePatches[0].data.relativePath, 'artifacts/out.mp4');

  const fail = planVideoTrimSettlement({ targetNodeId: 'trim-1', error: 'FFmpeg failed' });
  assert.equal(fail.nodePatches[0].data.executionStatus, 'error');
  assert.equal(fail.nodePatches[0].data.status, 'failed');
  assert.equal(fail.nodePatches[0].data.mediaUrl, undefined);
});
