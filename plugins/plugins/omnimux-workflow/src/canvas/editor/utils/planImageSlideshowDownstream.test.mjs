import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IMAGE_SLIDESHOW_ORIGIN,
  planImageSlideshowDraft,
  planImageSlideshowProvisioning,
  planImageSlideshowSettlement,
  resolveSlideshowRetrySourcePath,
} from './planImageSlideshowDownstream.ts';
import { DEFAULT_IMAGE_SLIDESHOW_DRAFT } from '../../../shared/videoTools/imageSlideshowContract.ts';

test('planImageSlideshowProvisioning creates downstream video node with image + audio lineage edges and inherits group', () => {
  const i1 = { id: 'i1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 80 }, data: { materialType: 'image' } };
  const i2 = { id: 'i2', type: 'material', parentId: 'grp_1', position: { x: 40, y: 360 }, data: { materialType: 'image' } };
  const au = { id: 'a1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 640 }, data: { materialType: 'audio' } };
  const grp = { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 800, data: {} };

  const plan = planImageSlideshowProvisioning({
    sourceImageNodeIds: ['i1', 'i2'],
    sourceImagePaths: ['/ws/1.png', '/ws/2.png'],
    sourceAudioNodeId: 'a1',
    sourceAudioPath: '/ws/bgm.wav',
    parentGroupId: 'grp_1',
    draft: DEFAULT_IMAGE_SLIDESHOW_DRAFT,
    label: '多图合视频 2图',
    runningMessage: '正在合成…',
    currentNodes: [grp, i1, i2, au],
    currentEdges: [],
    createNodeId: () => 'ss_1',
  });

  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'ss_1');
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.equal(plan.addNodes[0].data.origin, IMAGE_SLIDESHOW_ORIGIN);
  assert.equal(plan.addNodes[0].data.executionStatus, 'running');
  assert.deepEqual(plan.addEdges.map((e) => e.source), ['i1', 'i2', 'a1']);
});

test('planImageSlideshowProvisioning blocks duplicate running retry and updates failed node in place', () => {
  const i1 = { id: 'i1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image' } };
  const i2 = { id: 'i2', type: 'material', position: { x: 0, y: 260 }, data: { materialType: 'image' } };
  const running = {
    id: 'ss_1',
    type: 'material',
    position: { x: 470, y: 0 },
    data: { origin: IMAGE_SLIDESHOW_ORIGIN, executionStatus: 'running', status: 'generating' },
  };
  assert.equal(
    planImageSlideshowProvisioning({
      sourceImageNodeIds: ['i1', 'i2'],
      sourceImagePaths: ['/ws/1.png', '/ws/2.png'],
      draft: DEFAULT_IMAGE_SLIDESHOW_DRAFT,
      existingNodeId: 'ss_1',
      currentNodes: [i1, i2, running],
      currentEdges: [],
      isNodeActive: () => true,
    }).mode,
    'noop',
  );

  const failed = { ...running, data: { ...running.data, executionStatus: 'error', status: 'failed' } };
  const retry = planImageSlideshowProvisioning({
    sourceImageNodeIds: ['i1', 'i2'],
    sourceImagePaths: ['/ws/1.png', '/ws/2.png'],
    draft: DEFAULT_IMAGE_SLIDESHOW_DRAFT,
    existingNodeId: 'ss_1',
    currentNodes: [i1, i2, failed],
    currentEdges: [],
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addNodes.length, 0);
  assert.equal(retry.addEdges.length, 2);
  assert.equal(retry.nodePatches[0].data.executionStatus, 'running');
});

test('planImageSlideshowSettlement sets completed/done and failed/error states cleanly', () => {
  const ok = planImageSlideshowSettlement({
    targetNodeId: 'ss_1',
    label: '多图合视频 2图',
    slideshowResult: {
      videoPath: '/ws/out.mp4',
      mediaUrl: '/omnimux-workflow/media/out.mp4',
      mimeType: 'video/mp4',
      width: 1280,
      height: 720,
      durationSeconds: 3.5,
      hasAudio: true,
      imageCount: 2,
      transitionType: 'fade',
      resolution: '720p',
      aspectRatio: '16:9',
      degraded: ['xfade-missing'],
    },
  });
  assert.equal(ok.nodePatches[0].data.status, 'completed');
  assert.equal(ok.nodePatches[0].data.executionStatus, 'done');
  assert.deepEqual(ok.nodePatches[0].data.slideshowDegraded, ['xfade-missing']);

  const fail = planImageSlideshowSettlement({ targetNodeId: 'ss_1', error: '合成失败' });
  assert.equal(fail.nodePatches[0].data.status, 'failed');
  assert.equal(fail.nodePatches[0].data.executionStatus, 'error');
  assert.equal(fail.nodePatches[0].data.realPath, undefined);
});

test('resolveSlideshowRetrySourcePath enforces live readiness, priority remote check, and no stale fallback', () => {
  const keys = ['realPath', 'relativePath', 'mediaUrl', 'previewUrl'];
  // Live unready states reject even when stale local path exists
  for (const data of [
    { isMissing: true, realPath: '/ws/a.png' },
    { status: 'offline', realPath: '/ws/a.png' },
    { status: 'generating', realPath: '/ws/a.png' },
    { status: 'failed', realPath: '/ws/a.png' },
    { executionStatus: 'running', realPath: '/ws/a.png' },
    { executionStatus: 'error', realPath: '/ws/a.png' },
  ]) {
    assert.deepEqual(
      resolveSlideshowRetrySourcePath({ liveNodeData: data, pathKeys: keys, savedFallbackPath: '/ws/saved.png' }),
      { ok: false, reason: 'source_not_ready' },
    );
  }
  // Cleared live node path never falls through to saved fallback
  assert.deepEqual(
    resolveSlideshowRetrySourcePath({ liveNodeData: { status: 'completed', realPath: '  ' }, pathKeys: keys, savedFallbackPath: '/ws/saved.png' }),
    { ok: false, reason: 'source_missing' },
  );
  // Higher-priority remote URL blocks stale lower-priority local previewUrl
  assert.deepEqual(
    resolveSlideshowRetrySourcePath({
      liveNodeData: { status: 'completed', realPath: 'https://cdn.example.com/a.png', previewUrl: '/ws/old.png' },
      pathKeys: keys,
      savedFallbackPath: '/ws/saved.png',
    }),
    { ok: false, reason: 'remote_source' },
  );
  // Ready live node resolves highest-priority local path
  assert.deepEqual(
    resolveSlideshowRetrySourcePath({
      liveNodeData: { status: 'completed', realPath: '/ws/live.png', previewUrl: '/ws/old.png' },
      pathKeys: keys,
      savedFallbackPath: '/ws/saved.png',
    }),
    { ok: true, path: '/ws/live.png' },
  );
  // Deleted node falls back only if saved path is local
  assert.deepEqual(
    resolveSlideshowRetrySourcePath({ pathKeys: keys, savedFallbackPath: '/ws/saved.png' }),
    { ok: true, path: '/ws/saved.png' },
  );
  assert.deepEqual(
    resolveSlideshowRetrySourcePath({ pathKeys: keys, savedFallbackPath: 'https://cdn.example.com/saved.png' }),
    { ok: false, reason: 'remote_source' },
  );
});

test('planImageSlideshowDraft creates empty idle draft node with workspaceId and guarded lineage edges', () => {
  const i1 = { id: 'i1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 80 }, data: { materialType: 'image' } };
  const i2 = { id: 'i2', type: 'material', parentId: 'grp_1', position: { x: 40, y: 360 }, data: { materialType: 'image' } };
  const au = { id: 'a1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 640 }, data: { materialType: 'audio' } };
  const grp = { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 800, data: {} };

  const plan = planImageSlideshowDraft({
    sourceImageNodeIds: ['i1', 'i2', 'ghost'],
    sourceImagePaths: ['/ws/1.png', '/ws/2.png', '/ws/g.png'],
    sourceAudioNodeId: 'a1',
    sourceAudioPath: '/ws/bgm.wav',
    workspaceId: 'ws_demo',
    parentGroupId: 'grp_1',
    label: '多图合视频 3图',
    currentNodes: [grp, i1, i2, au],
    createNodeId: () => 'ss_draft_1',
  });

  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'ss_draft_1');
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.equal(plan.addNodes[0].data.status, 'empty');
  assert.equal(plan.addNodes[0].data.executionStatus, 'idle');
  assert.equal(plan.addNodes[0].data.origin, IMAGE_SLIDESHOW_ORIGIN);
  assert.equal(plan.addNodes[0].data.__workspaceId, 'ws_demo');
  assert.deepEqual(plan.addEdges.map((e) => e.source), ['i1', 'i2', 'a1']);
});
