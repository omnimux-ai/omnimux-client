import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_REMOVE_SUBTITLE_ORIGIN,
  buildCleanSubtitleNodeLabel,
  planVideoCleanRegionProvisioning,
  planVideoCleanRegionSettlement,
} from './planVideoCleanRegionDownstream.ts';

test('buildCleanSubtitleNodeLabel sanitizes without duplicate prefix', () => {
  assert.equal(buildCleanSubtitleNodeLabel('  原视频\nA ', '去字幕'), '原视频 A 去字幕');
  assert.equal(buildCleanSubtitleNodeLabel('', '去字幕'), '去字幕');
});

test('planVideoCleanRegionProvisioning creates standalone node without mutating source', () => {
  const source = {
    id: 'v1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '视频' },
  };
  const snap = JSON.stringify(source);
  const plan = planVideoCleanRegionProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    mode: 'box',
    regions: [{ x: 0.1, y: 0.8, w: 0.8, h: 0.14 }],
    keepAudio: true,
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'clean_1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.addNodes[0].data.origin, VIDEO_REMOVE_SUBTITLE_ORIGIN);
  assert.equal(plan.addNodes[0].data.subtitleRemoveMode, 'box');
  assert.equal(plan.nodePatches.length, 0);
  assert.equal(JSON.stringify(source), snap);
});

test('planVideoCleanRegionProvisioning supports retry and active debounce', () => {
  const failed = {
    id: 'clean_1',
    type: 'material',
    position: { x: 570, y: 100 },
    data: { origin: VIDEO_REMOVE_SUBTITLE_ORIGIN, executionStatus: 'error', status: 'failed' },
  };
  const retry = planVideoCleanRegionProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    mode: 'auto',
    keepAudio: true,
    existingNodeId: 'clean_1',
    currentNodes: [failed],
    currentEdges: [],
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addEdges.length, 1);
  assert.equal(retry.nodePatches[0].data.mediaAssets, undefined);
  assert.equal(retry.nodePatches[0].data.relativePath, undefined);
  assert.equal(retry.nodePatches[0].data.relPath, undefined);
  assert.equal(retry.nodePatches[0].data.sha256, undefined);
  assert.equal(retry.nodePatches[0].data.assetId, undefined);
  assert.equal('mediaAssets' in retry.nodePatches[0].data, true);
  assert.equal('relativePath' in retry.nodePatches[0].data, true);

  const running = {
    ...failed,
    data: { origin: VIDEO_REMOVE_SUBTITLE_ORIGIN, executionStatus: 'running', status: 'generating' },
  };
  const noop = planVideoCleanRegionProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    mode: 'auto',
    keepAudio: true,
    existingNodeId: 'clean_1',
    currentNodes: [running],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(noop.mode, 'noop');
});

test('planVideoCleanRegionSettlement handles success and error', () => {
  const ok = planVideoCleanRegionSettlement({
    targetNodeId: 'clean_1',
    durationSeconds: 3,
    cleanResult: {
      videoPath: '/tmp/c.mp4',
      mediaUrl: '/omnimux-workflow/media/video-clean/ws/c.mp4',
      mode: 'box',
      regionCount: 2,
      keepAudio: true,
      title: '去字幕',
    },
  });
  assert.equal(ok.nodePatches[0].data.status, 'ready');
  assert.equal(ok.nodePatches[0].data.previewUrl, '/omnimux-workflow/media/video-clean/ws/c.mp4');

  const fail = planVideoCleanRegionSettlement({ targetNodeId: 'clean_1', error: '未检测到字幕' });
  assert.equal(fail.nodePatches[0].data.status, 'failed');
  assert.equal(fail.nodePatches[0].data.executionError, '未检测到字幕');
  assert.equal(fail.nodePatches[0].data.mediaAssets, undefined);
  assert.equal(fail.nodePatches[0].data.relativePath, undefined);
  assert.equal(fail.nodePatches[0].data.relPath, undefined);
  assert.equal(fail.nodePatches[0].data.sha256, undefined);
  assert.equal(fail.nodePatches[0].data.assetId, undefined);
  assert.equal('mediaAssets' in fail.nodePatches[0].data, true);
});
