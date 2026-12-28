import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_SEPARATE_AUDIO_ORIGIN,
  VIDEO_SEPARATE_VIDEO_ORIGIN,
  buildSeparateAvNodeLabel,
  planVideoSeparateAvProvisioning,
  planVideoSeparateAvSettlement,
} from './planVideoSeparateAvDownstream.ts';

test('buildSeparateAvNodeLabel sanitizes text cleanly', () => {
  assert.equal(buildSeparateAvNodeLabel('  原视频\nA ', '无声视频'), '原视频 A 无声视频');
  assert.equal(buildSeparateAvNodeLabel('', '提取人声'), '提取人声');
});

test('planVideoSeparateAvProvisioning creates 2 non-overlapping nodes in av mode without mutating source', () => {
  const source = {
    id: 'v1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '视频' },
  };
  const snap = JSON.stringify(source);
  let seq = 0;
  const plan = planVideoSeparateAvProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    mode: 'av',
    currentNodes: [source],
    currentEdges: [],
    createNodeId: (kind) => `${kind}_${++seq}`,
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.addNodes.length, 2);
  assert.equal(plan.addEdges.length, 2);
  assert.equal(plan.nodePatches.length, 0);
  const videoNode = plan.addNodes.find((n) => n.data.origin === VIDEO_SEPARATE_VIDEO_ORIGIN);
  const audioNode = plan.addNodes.find((n) => n.data.origin === VIDEO_SEPARATE_AUDIO_ORIGIN);
  assert.ok(videoNode && audioNode);
  assert.equal(videoNode.position.x, audioNode.position.x);
  assert.notEqual(videoNode.position.y, audioNode.position.y);
  assert.equal(JSON.stringify(source), snap);

  // Verify zero vertical overlap across 16:9, 1:1, and 9:16 portrait videos.
  for (const [aspectWidth, aspectHeight, estVideoHeight] of [
    [1920, 1080, 197],
    [1080, 1080, 350],
    [1080, 1920, 622],
  ]) {
    let localSeq = 0;
    const aspectPlan = planVideoSeparateAvProvisioning({
      videoNodeId: 'v1',
      videoPosition: source.position,
      videoNodeWidth: 350,
      mode: 'av',
      aspectWidth,
      aspectHeight,
      currentNodes: [source],
      currentEdges: [],
      createNodeId: (kind) => `${kind}_${aspectWidth}x${aspectHeight}_${++localSeq}`,
    });
    const vNode = aspectPlan.addNodes.find((n) => n.data.origin === VIDEO_SEPARATE_VIDEO_ORIGIN);
    const aNode = aspectPlan.addNodes.find((n) => n.data.origin === VIDEO_SEPARATE_AUDIO_ORIGIN);
    assert.ok(vNode && aNode);
    assert.ok(
      aNode.position.y >= vNode.position.y + estVideoHeight,
      `${aspectWidth}x${aspectHeight} overlap: videoY=${vNode.position.y} estH=${estVideoHeight} audioY=${aNode.position.y}`,
    );
  }
});

test('planVideoSeparateAvProvisioning creates 1 audio node for vocals/music and supports retry + stale clear', () => {
  const source = {
    id: 'v1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready' },
  };
  const vocals = planVideoSeparateAvProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    mode: 'vocals',
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'voc_1',
  });
  assert.equal(vocals.addNodes.length, 1);
  assert.equal(vocals.addNodes[0].data.origin, VIDEO_SEPARATE_AUDIO_ORIGIN);
  assert.equal(vocals.addNodes[0].data.separateAvMode, 'vocals');

  const failed = {
    id: 'voc_1',
    type: 'material',
    position: { x: 570, y: 100 },
    data: { origin: VIDEO_SEPARATE_AUDIO_ORIGIN, executionStatus: 'error', status: 'failed', separateAvMode: 'vocals' },
  };
  const retry = planVideoSeparateAvProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    mode: 'vocals',
    existingNodeId: 'voc_1',
    existingOrigin: VIDEO_SEPARATE_AUDIO_ORIGIN,
    currentNodes: [source, failed],
    currentEdges: [],
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.nodePatches[0].data.mediaAssets, undefined);
  assert.equal(retry.nodePatches[0].data.relativePath, undefined);
  assert.equal(retry.nodePatches[0].data.sha256, undefined);
  assert.equal('mediaAssets' in retry.nodePatches[0].data, true);

  const running = {
    ...failed,
    data: { ...failed.data, executionStatus: 'running', status: 'generating' },
  };
  const noop = planVideoSeparateAvProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    mode: 'vocals',
    existingNodeId: 'voc_1',
    existingOrigin: VIDEO_SEPARATE_AUDIO_ORIGIN,
    currentNodes: [source, running],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(noop.mode, 'noop');
});

test('planVideoSeparateAvSettlement settles success and clears stale fields on error', () => {
  const ok = planVideoSeparateAvSettlement({
    targetNodeId: 'a1',
    materialType: 'audio',
    label: '提取人声',
    asset: {
      path: '/tmp/v.wav',
      mediaUrl: '/omnimux-workflow/media/video-separate/ws/v.wav',
      previewUrl: '/omnimux-workflow/media/video-separate/ws/v.wav',
      mimeType: 'audio/wav',
      sizeBytes: 1234,
      duration: 2.5,
      format: 'wav',
    },
  });
  assert.equal(ok.nodePatches[0].data.status, 'ready');
  assert.equal(ok.nodePatches[0].data.format, 'wav');

  const fail = planVideoSeparateAvSettlement({
    targetNodeId: 'a1',
    materialType: 'audio',
    error: '该视频未检测到音轨',
  });
  assert.equal(fail.nodePatches[0].data.status, 'failed');
  assert.equal(fail.nodePatches[0].data.mediaAssets, undefined);
  assert.equal(fail.nodePatches[0].data.relativePath, undefined);
  assert.equal(fail.nodePatches[0].data.assetId, undefined);
  assert.equal('mediaAssets' in fail.nodePatches[0].data, true);
});
