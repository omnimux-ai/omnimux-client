import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIDEO_DUBBING_ORIGIN,
  planVideoDubbingProvisioning,
  planVideoDubbingSettlement,
} from './planVideoDubbingDownstream.ts';

const SAMPLE_PARAMS = {
  targetLang: 'en',
  translatedText: 'Hello world',
  voiceMode: 'clone',
  modelId: 'clone-1',
  requiresReferenceAudio: true,
  preserveBgm: true,
  bgmVolume: 0.35,
  speechStartSeconds: 0.4,
  fitDuration: true,
};

test('planVideoDubbingProvisioning creates non-overlapping downstream nodes and supports in-place retry', () => {
  const first = planVideoDubbingProvisioning({
    videoNodeId: 'src-1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    parentGroupId: 'grp-1',
    label: 'Intro EN',
    params: SAMPLE_PARAMS,
    currentNodes: [{ id: 'src-1', position: { x: 0, y: 0 }, parentId: 'grp-1' }],
    currentEdges: [],
    createNodeId: () => 'dub-en',
  });
  assert.equal(first.mode, 'create');
  assert.equal(first.addNodes[0].parentId, 'grp-1');
  assert.equal(first.addNodes[0].extent, 'parent');
  assert.equal(first.addNodes[0].data.origin, VIDEO_DUBBING_ORIGIN);
  assert.equal(first.addNodes[0].data.nodeKind, 'import');
  assert.equal(first.addEdges[0].source, 'src-1');
  assert.equal(first.addEdges[0].target, 'dub-en');

  const second = planVideoDubbingProvisioning({
    videoNodeId: 'src-1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    parentGroupId: 'grp-1',
    label: 'Intro JA',
    params: { ...SAMPLE_PARAMS, targetLang: 'ja' },
    currentNodes: [
      { id: 'src-1', position: { x: 0, y: 0 }, parentId: 'grp-1' },
      first.addNodes[0],
    ],
    currentEdges: first.addEdges,
    createNodeId: () => 'dub-ja',
  });
  assert.notEqual(second.addNodes[0].position.y, first.addNodes[0].position.y);

  const retry = planVideoDubbingProvisioning({
    videoNodeId: 'src-1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    existingNodeId: 'dub-en',
    label: 'Intro EN',
    params: SAMPLE_PARAMS,
    currentNodes: [
      { id: 'src-1', position: { x: 0, y: 0 } },
      { id: 'dub-en', position: { x: 470, y: 0 }, data: { executionStatus: 'error', mediaUrl: '/stale.mp4', dubbingHasBgm: true } },
    ],
    currentEdges: first.addEdges,
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.nodePatches[0].data.mediaUrl, undefined);
  assert.equal(retry.nodePatches[0].data.real_path, undefined);
  assert.equal(retry.nodePatches[0].data.dubbingHasBgm, undefined);
  assert.equal(retry.nodePatches[0].data.status, 'generating');

  const sourceSnapshot = { id: 'src-1', position: { x: 0, y: 0 }, data: { status: 'completed', mediaUrl: '/src.mp4' } };
  const activeNoop = planVideoDubbingProvisioning({
    videoNodeId: 'src-1',
    videoPosition: sourceSnapshot.position,
    videoNodeWidth: 350,
    existingNodeId: 'dub-en',
    label: 'Intro EN',
    params: SAMPLE_PARAMS,
    currentNodes: [
      sourceSnapshot,
      { id: 'dub-en', position: { x: 470, y: 0 }, data: { executionStatus: 'running', status: 'generating' } },
    ],
    currentEdges: first.addEdges,
    isNodeActive: () => true,
  });
  assert.equal(activeNoop.mode, 'noop');
  assert.equal(activeNoop.nodePatches.length, 0);
  assert.deepEqual(sourceSnapshot.data, { status: 'completed', mediaUrl: '/src.mp4' });
});

test('planVideoDubbingSettlement clears stale media on error and populates outputs on done', () => {
  const errPlan = planVideoDubbingSettlement({ targetNodeId: 'dub-1', error: 'boom' });
  assert.equal(errPlan.nodePatches[0].data.executionStatus, 'error');
  assert.equal(errPlan.nodePatches[0].data.status, 'failed');
  assert.equal(errPlan.nodePatches[0].data.executionError, 'boom');
  assert.equal(errPlan.nodePatches[0].data.mediaUrl, undefined);
  assert.equal(errPlan.nodePatches[0].data.real_path, undefined);
  assert.equal(errPlan.nodePatches[0].data.dubbingSpeechTempo, undefined);

  const okPlan = planVideoDubbingSettlement({
    targetNodeId: 'dub-1',
    dubbingResult: {
      videoPath: '/out.mp4',
      mediaUrl: '/omnimux-workflow/media/dub.mp4',
      previewUrl: '/omnimux-workflow/media/dub.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 12345,
      hasBgm: true,
      voiceMode: 'tts',
      modelId: 'tts-1',
      targetLang: 'en',
      speechTempo: 1.12,
    },
  });
  assert.equal(okPlan.nodePatches[0].data.executionStatus, 'done');
  assert.equal(okPlan.nodePatches[0].data.status, 'completed');
  assert.equal(okPlan.nodePatches[0].data.dubbingHasBgm, true);
  assert.equal(okPlan.nodePatches[0].data.dubbingSpeechTempo, 1.12);
  assert.deepEqual(okPlan.nodePatches[0].data.mediaAssets, [
    { type: 'video', url: '/omnimux-workflow/media/dub.mp4', mimeType: 'video/mp4' },
  ]);
});
