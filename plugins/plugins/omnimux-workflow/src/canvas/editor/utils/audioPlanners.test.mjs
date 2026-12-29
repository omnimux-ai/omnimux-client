import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUDIO_SEPARATE_STEMS_ORIGIN,
  planAudioStemSettlement,
  planAudioStemsProvisioning,
} from './planAudioStemsDownstream.ts';
import {
  AUDIO_TRANSLATE_ORIGIN,
  planAudioTranslateProvisioning,
  planAudioTranslateSettlement,
} from './planAudioTranslateDownstream.ts';
import {
  VOICE_CLONE_SHORTCUT_ORIGIN,
  planVoiceCloneDownstreamNode,
} from './planVoiceCloneDownstream.ts';

test('planAudioStemsProvisioning creates 2 non-overlapping nodes for both mode and retries in place', () => {
  const src = { id: 'a1', type: 'material', position: { x: 100, y: 100 }, data: { materialType: 'audio' } };
  const both = planAudioStemsProvisioning({
    audioNodeId: 'a1',
    audioPosition: src.position,
    audioNodeWidth: 350,
    sourceAudioPath: '/ws/a.mp3',
    mode: 'both',
    vocalsLabel: '人声',
    musicLabel: '伴奏',
    currentNodes: [src],
    currentEdges: [],
    createNodeId: (kind) => `stem_${kind}`,
  });
  assert.equal(both.mode, 'create');
  assert.equal(both.addNodes.length, 2);
  assert.equal(both.addEdges.length, 2);
  assert.equal(both.addNodes[0].data.origin, AUDIO_SEPARATE_STEMS_ORIGIN);
  assert.notEqual(both.addNodes[0].position.y, both.addNodes[1].position.y);

  const failedNode = {
    ...both.addNodes[0],
    data: { ...both.addNodes[0].data, status: 'failed', executionStatus: 'error' },
  };
  const retry = planAudioStemsProvisioning({
    audioNodeId: 'a1',
    audioPosition: src.position,
    audioNodeWidth: 350,
    sourceAudioPath: '/ws/a.mp3',
    mode: 'vocals',
    vocalsLabel: '人声',
    musicLabel: '伴奏',
    existingNodeId: failedNode.id,
    existingStemKind: 'vocals',
    currentNodes: [src, failedNode],
    currentEdges: [both.addEdges[0]],
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addNodes.length, 0);

  const settled = planAudioStemSettlement({
    targetNodeId: 'stem_vocals',
    asset: {
      kind: 'vocals',
      path: '/ws/vocals.wav',
      mediaUrl: '/media/vocals.wav',
      previewUrl: '/media/vocals.wav',
      mimeType: 'audio/wav',
      sizeBytes: 1200,
      duration: 3.2,
      format: 'wav',
    },
  });
  assert.equal(settled.nodePatches[0].data.status, 'ready');
});

test('planAudioTranslateProvisioning sets format metadata and settles text cleanly', () => {
  const plan = planAudioTranslateProvisioning({
    audioNodeId: 'a1',
    audioPosition: { x: 0, y: 0 },
    audioNodeWidth: 320,
    sourceAudioPath: '/ws/a.mp3',
    targetLanguage: 'en',
    format: 'srt',
    label: '英语SRT',
    currentNodes: [],
    currentEdges: [],
    createNodeId: () => 'tr_1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.addNodes[0].data.origin, AUDIO_TRANSLATE_ORIGIN);
  assert.equal(plan.addNodes[0].data.contentFormat, 'srt');

  const settled = planAudioTranslateSettlement({
    targetNodeId: 'tr_1',
    text: '1\n00:00:00,000 --> 00:00:01,000\nHello',
    detectedLanguage: 'zh',
    duration: 1,
    model: 'whisper-1',
  });
  assert.equal(settled.nodePatches[0].data.status, 'ready');
  assert.equal(settled.nodePatches[0].data.translateDetectedLanguage, 'zh');
});

test('planVoiceCloneDownstreamNode creates unsubmitted voice-clone draft with pinned audio slot', () => {
  const plan = planVoiceCloneDownstreamNode({
    audioNodeId: 'a1',
    audioPosition: { x: 20, y: 40 },
    audioNodeWidth: 300,
    label: '旁白 克隆',
    model: {
      modelId: 'indextts-2',
      label: 'Index TTS2',
      operationId: 'voice_clone',
      operationInputs: [{ slot: 'voice_sample', type: 'audio', role: 'audio_track', min: 1, max: 1 }],
      routing: { mode: 'gateway', groupId: 'default' },
    },
    currentNodes: [],
    createNodeId: () => 'vc_1',
    createEdgeId: () => 'edge_vc_1',
  });
  assert.ok(plan);
  const node = plan.addNodes[0];
  assert.equal(node.data.origin, VOICE_CLONE_SHORTCUT_ORIGIN);
  assert.equal(node.data.status, 'empty');
  assert.equal(node.data.executionStatus, 'idle');
  assert.equal(node.data.selectedTool, 'voice-clone');
  assert.equal(node.data.prompt, '');
  assert.equal(node.data.autoOperationId, null);
  assert.equal(node.data.params.model, 'indextts-2');
  assert.equal(node.data.params.operation, 'voice_clone');
  assert.deepEqual(node.data.slotBindings.voice_sample, [
    { edgeId: 'edge_vc_1', sourceNodeId: 'a1', use: 'active', role: 'audio_track', pinned: true, ordinal: 0 },
  ]);
});
