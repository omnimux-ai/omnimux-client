import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VIDEO_TRANSCRIBE_ORIGIN,
  planVideoTranscribeProvisioning,
  planVideoTranscribeSettlement,
} from './planVideoTranscribeDownstream.ts';

test('planVideoTranscribeProvisioning creates distinct SRT and plain-text nodes with zero source mutation', () => {
  const source = {
    id: 'vid_1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '口播.mp4' },
  };
  const snap = JSON.stringify(source);

  const srtPlan = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    format: 'srt',
    label: '口播.mp4 字幕',
    runningMessage: '运行中',
    sourceVideoPath: '/ws/video.mp4',
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'tx_srt',
  });
  assert.equal(srtPlan.mode, 'create');
  assert.equal(srtPlan.nodePatches.length, 0);
  assert.equal(srtPlan.addNodes[0].data.origin, VIDEO_TRANSCRIBE_ORIGIN);
  assert.equal(srtPlan.addNodes[0].data.contentFormat, 'srt');
  assert.equal(srtPlan.addNodes[0].data.transcribeFormat, 'srt');
  assert.equal(srtPlan.addEdges[0].source, 'vid_1');
  assert.equal(srtPlan.addEdges[0].target, 'tx_srt');

  const textPlan = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    format: 'text',
    label: '口播.mp4 转写文本',
    sourceVideoPath: '/ws/video.mp4',
    currentNodes: [source, srtPlan.addNodes[0]],
    currentEdges: srtPlan.addEdges,
    createNodeId: () => 'tx_txt',
  });
  assert.equal(textPlan.mode, 'create');
  assert.equal(textPlan.addNodes[0].data.contentFormat, undefined);
  assert.equal(textPlan.addNodes[0].data.transcribeFormat, 'text');
  assert.notEqual(textPlan.addNodes[0].position.y, srtPlan.addNodes[0].position.y);
  assert.equal(JSON.stringify(source), snap);
});

test('planVideoTranscribeProvisioning handles group expansion, active noop, in-place retry without dangling edge, and settlement', () => {
  const grp = { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 300, data: {} };
  const vid = { id: 'vid_g', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, data: {} };
  const grouped = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_g',
    videoPosition: vid.position,
    videoNodeWidth: 350,
    parentGroupId: 'grp_1',
    format: 'srt',
    currentNodes: [grp, vid],
    currentEdges: [],
    createNodeId: () => 'tx_g',
  });
  assert.equal(grouped.addNodes[0].parentId, 'grp_1');
  assert.equal(grouped.nodePatches.length, 1);

  const runningNode = {
    id: 'tx_g',
    type: 'material',
    position: { x: 490, y: 20 },
    data: { origin: VIDEO_TRANSCRIBE_ORIGIN, status: 'generating', executionStatus: 'running', transcribeFormat: 'srt' },
  };
  assert.equal(
    planVideoTranscribeProvisioning({
      videoNodeId: 'vid_g',
      videoPosition: vid.position,
      videoNodeWidth: 350,
      format: 'srt',
      existingNodeId: 'tx_g',
      currentNodes: [vid, runningNode],
      currentEdges: [],
      isNodeActive: () => true,
    }).mode,
    'noop',
  );

  // Source deleted: retry must run in place with NO dangling edge.
  const failedNode = {
    id: 'tx_g',
    type: 'material',
    position: { x: 490, y: 20 },
    data: { origin: VIDEO_TRANSCRIBE_ORIGIN, status: 'failed', executionStatus: 'error', transcribeFormat: 'text' },
  };
  const retryOrphan = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_deleted',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'text',
    sourceVideoPath: '/ws/video.mp4',
    existingNodeId: 'tx_g',
    currentNodes: [failedNode],
    currentEdges: [],
  });
  assert.equal(retryOrphan.mode, 'update');
  assert.equal(retryOrphan.addEdges.length, 0);
  assert.equal(retryOrphan.nodePatches[0].data.transcribeFormat, 'text');
  assert.equal(retryOrphan.nodePatches[0].data.contentFormat, undefined);

  const settledOk = planVideoTranscribeSettlement({
    targetNodeId: 'tx_g',
    format: 'srt',
    label: '字幕',
    text: '1\n00:00:00,000 --> 00:00:02,000\n你好',
    model: 'whisper-1',
    language: 'zh',
    duration: 2,
  });
  assert.equal(settledOk.nodePatches[0].data.status, 'ready');
  assert.equal(settledOk.nodePatches[0].data.contentFormat, 'srt');
  assert.equal(settledOk.nodePatches[0].data.transcribeModel, 'whisper-1');

  const settledErr = planVideoTranscribeSettlement({
    targetNodeId: 'tx_g',
    format: 'srt',
    error: '无音轨',
  });
  assert.equal(settledErr.nodePatches[0].data.status, 'failed');
  assert.equal(settledErr.nodePatches[0].data.content, '');
  assert.equal(settledErr.nodePatches[0].data.transcribeModel, undefined);
});
