import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  resolveAllowedRefTypes,
  classifyCanvasRefPickCandidates,
  planCanvasRefPickCommit,
} from './canvasRefPickPolicy.ts';

function node(id, materialType, overrides = {}) {
  return {
    id,
    type: overrides.type ?? 'material',
    position: { x: 0, y: 0 },
    data: {
      materialType,
      nodeKind: overrides.nodeKind ?? 'import',
      status: overrides.status ?? 'ready',
      mediaUrl: materialType === 'image' ? 'https://example.com/a.png' : undefined,
      content: materialType === 'text' ? '卖点文案' : undefined,
      ...(overrides.data ?? {}),
    },
  };
}

test('resolveAllowedRefTypes derives structurally compatible upstream types from target node', () => {
  const imageTarget = node('img-gen', 'image', { nodeKind: 'generate', status: 'empty' });
  const allowedForImage = resolveAllowedRefTypes(imageTarget);
  assert.ok(allowedForImage.includes('image'));
  assert.ok(allowedForImage.includes('text'));
  assert.equal(allowedForImage.includes('audio'), false, 'audio cannot wire into image generation');

  const videoTarget = node('vid-gen', 'video', { nodeKind: 'generate', status: 'empty' });
  const allowedForVideo = resolveAllowedRefTypes(videoTarget);
  assert.ok(allowedForVideo.includes('image'));
  assert.ok(allowedForVideo.includes('video'));
  assert.ok(allowedForVideo.includes('text'));
});

test('classifyCanvasRefPickCandidates separates connected, eligible, and cycle/self/type/group ineligible nodes', () => {
  const target = node('target', 'image', { nodeKind: 'generate', status: 'empty' });
  const imgConnected = node('src-connected', 'image');
  const imgEligible = node('src-img', 'image');
  const txtEligible = node('src-txt', 'text');
  const downstream = node('downstream', 'image'); // target -> downstream, connecting downstream -> target creates cycle
  const audioIncompatible = node('src-audio', 'audio');
  const groupNode = { id: 'grp-1', type: 'group', position: { x: 0, y: 0 }, data: { label: '组' } };

  const nodes = [target, imgConnected, imgEligible, txtEligible, downstream, audioIncompatible, groupNode];
  const edges = [
    { id: 'e1', source: 'src-connected', target: 'target' },
    { id: 'e2', source: 'target', target: 'downstream' },
  ];

  const allowedTypes = resolveAllowedRefTypes(target);
  const result = classifyCanvasRefPickCandidates({
    targetNodeId: 'target',
    nodes,
    edges,
    allowedTypes,
  });

  assert.equal(result.connectedIds.has('src-connected'), true);
  assert.equal(result.eligibleIds.has('src-img'), true);
  assert.equal(result.eligibleIds.has('src-txt'), true);
  assert.equal(result.ineligibleIds.has('downstream'), true, 'cycle candidate is dimmed/ineligible');
  assert.equal(result.ineligibleIds.has('src-audio'), true, 'incompatible audio type is ineligible');
  assert.equal(result.ineligibleIds.has('grp-1'), true, 'group containers are ineligible');
  assert.equal(result.eligibleIds.has('target'), false, 'target node is never self-pickable');
});

test('planCanvasRefPickCommit rejects self/duplicate/cycle and plans addEdges mutation for valid pick', () => {
  const target = node('target', 'image', { nodeKind: 'generate', status: 'empty' });
  const img = node('src-img', 'image');
  const connected = node('src-conn', 'image');
  const nodes = [target, img, connected];
  const edges = [{ id: 'e1', source: 'src-conn', target: 'target' }];

  const valid = planCanvasRefPickCommit({ targetNodeId: 'target', sourceNodeId: 'src-img', nodes, edges });
  assert.equal(valid.status, 'allowed');
  assert.deepEqual(valid.mutation, { addEdges: [{ source: 'src-img', target: 'target' }] });

  const selfPick = planCanvasRefPickCommit({ targetNodeId: 'target', sourceNodeId: 'target', nodes, edges });
  assert.equal(selfPick.status, 'rejected');
  assert.equal(selfPick.reasonCode, 'self_connection');

  const dupPick = planCanvasRefPickCommit({ targetNodeId: 'target', sourceNodeId: 'src-conn', nodes, edges });
  assert.equal(dupPick.status, 'rejected');
  assert.equal(dupPick.reasonCode, 'duplicate_edge');
});
