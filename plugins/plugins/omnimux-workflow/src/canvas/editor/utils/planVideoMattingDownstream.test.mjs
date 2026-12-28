import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_VIDEO_MATTING_DRAFT } from '../../../shared/videoTools/videoMattingContract.ts';
import {
  VIDEO_MATTING_ORIGIN,
  planVideoMattingProvisioning,
  planVideoMattingSettlement,
} from './planVideoMattingDownstream.ts';

test('planVideoMattingProvisioning creates standalone downstream node and lineage edge', () => {
  const plan = planVideoMattingProvisioning({
    videoNodeId: 'src-1',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 320,
    draft: DEFAULT_VIDEO_MATTING_DRAFT,
    label: '测试抠像',
    runningMessage: '正在抠像...',
    sourceVideoPath: '/tmp/a.mp4',
    currentNodes: [{ id: 'src-1', position: { x: 100, y: 100 }, data: {} }],
    currentEdges: [],
    createNodeId: () => 'mat-1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'mat-1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].data.origin, VIDEO_MATTING_ORIGIN);
  assert.equal(plan.addNodes[0].data.materialType, 'video');
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.addEdges[0].source, 'src-1');
  assert.equal(plan.addEdges[0].target, 'mat-1');
});

test('planVideoMattingProvisioning noops when existing node is still active', () => {
  const plan = planVideoMattingProvisioning({
    videoNodeId: 'src-1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 320,
    draft: DEFAULT_VIDEO_MATTING_DRAFT,
    existingNodeId: 'mat-1',
    currentNodes: [
      { id: 'mat-1', position: { x: 400, y: 0 }, data: { executionStatus: 'running', status: 'generating' } },
    ],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(plan.mode, 'noop');
});

test('planVideoMattingSettlement writes media assets on success and clears on error', () => {
  const ok = planVideoMattingSettlement({
    targetNodeId: 'mat-1',
    label: '透明抠像',
    mattingResult: {
      videoPath: '/abs/out.webm',
      mediaUrl: '/omnimux-workflow/media/video-matting/ws1/out.webm',
      previewUrl: '/omnimux-workflow/media/video-matting/ws1/out.webm',
      mimeType: 'video/webm',
      engine: 'chroma',
      background: 'transparent',
      format: 'webm',
      audioPreserved: true,
      title: '透明抠像',
    },
  });
  assert.equal(ok.nodePatches[0].data.executionStatus, 'done');
  assert.equal(ok.nodePatches[0].data.mimeType, 'video/webm');
  assert.equal(ok.nodePatches[0].data.mattingFormat, 'webm');

  const err = planVideoMattingSettlement({ targetNodeId: 'mat-1', error: '失败' });
  assert.equal(err.nodePatches[0].data.executionStatus, 'error');
  assert.equal(err.nodePatches[0].data.mediaUrl, undefined);
});
