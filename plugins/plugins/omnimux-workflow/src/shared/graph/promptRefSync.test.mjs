import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCanvasInputMutation, planCanvasInputSelection } from './canvasInputMutationGateway.ts';
import { readNodeInputSource } from './nodeInputSource.ts';

const catalog = {
  source: 'omnimux',
  defaults: { video: 'vid-multi' },
  models: [
    {
      id: 'vid-multi',
      label: 'vid-multi',
      listed: true,
      operations: [
        {
          id: 'video_multi_ref',
          label: '多参考生视频',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 },
            { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
            { slot: 'reference_videos', type: 'video', role: 'reference', source: 'upstream_edge', min: 0, max: 2 },
          ],
        },
      ],
    },
  ],
};

function makeImgNode(id, label) {
  return {
    id,
    type: 'material',
    position: { x: 0, y: 0 },
    data: { label, materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: `https://example.test/${id}.png`, mimeType: 'image/png' },
  };
}

test('tail disconnect degrades @ref[img2:...] to @图片2; leading disconnect cleans orphan and shifts surviving slotIndex', () => {
  const img1 = makeImgNode('img-1', 'scene.png');
  const img2 = makeImgNode('img-2', 'char.png');
  const target = {
    id: 'vid-1',
    type: 'material',
    position: { x: 400, y: 0 },
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      inputBindingVersion: 1,
      params: { model: 'vid-multi', operation: 'video_multi_ref' },
      prompt: '以 @ref[img-1:0:scene.png] 为基础，融合 @ref[img-2:1:char.png]。',
    },
  };
  const connected = planCanvasInputMutation(
    { nodes: [img1, img2, target], edges: [] },
    {
      addEdges: [
        { id: 'e1', source: 'img-1', target: 'vid-1' },
        { id: 'e2', source: 'img-2', target: 'vid-1' },
      ],
    },
    { catalog },
  );
  assert.equal(connected.status, 'allowed');

  // Disconnect tail image (img-2) -> @ref[img-2:...] degrades cleanly to @图片2
  const tailRemoved = planCanvasInputMutation(
    { nodes: connected.nodes, edges: connected.edges },
    { removeEdgeIds: ['e2'] },
    { catalog },
  );
  assert.equal(tailRemoved.status, 'allowed');
  const afterTailPrompt = tailRemoved.nodes.find((n) => n.id === 'vid-1').data.prompt;
  assert.equal(afterTailPrompt, '以 @ref[img-1:0:scene.png] 为基础，融合 @图片2。');

  // Disconnect leading image (img-1) from 2-image graph -> orphan img-1 stripped, img-2 slotIndex updated to 0
  const leadRemoved = planCanvasInputMutation(
    { nodes: connected.nodes, edges: connected.edges },
    { removeEdgeIds: ['e1'] },
    { catalog },
  );
  assert.equal(leadRemoved.status, 'allowed');
  const afterLeadPrompt = leadRemoved.nodes.find((n) => n.id === 'vid-1').data.prompt;
  assert.equal(afterLeadPrompt, '以 为基础，融合 @ref[img-2:0:char.png]。');
});

test('in-place slot replace rewrites @ref[oldId:...] to @ref[newId:...] in a single graph mutation', () => {
  const img1 = makeImgNode('img-1', 'old.png');
  const imgNew = makeImgNode('img-new', 'new.png');
  const target = {
    id: 'vid-1',
    type: 'material',
    position: { x: 400, y: 0 },
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      inputBindingVersion: 1,
      params: { model: 'vid-multi', operation: 'video_multi_ref' },
      prompt: '参考 @ref[img-1:0:old.png] 的构图。',
    },
  };
  const connected = planCanvasInputMutation(
    { nodes: [img1, imgNew, target], edges: [] },
    { addEdges: [{ id: 'e1', source: 'img-1', target: 'vid-1' }] },
    { catalog },
  );
  assert.equal(connected.status, 'allowed');

  const newOutputId = readNodeInputSource(imgNew).outputId;
  const replaced = planCanvasInputSelection(
    { nodes: connected.nodes, edges: connected.edges },
    {
      targetNodeId: 'vid-1',
      chosenOperationId: 'video_multi_ref',
      replaceEdgeId: 'e1',
      replaceSlot: 'reference_images',
      selections: [{ sourceNodeId: 'img-new', outputId: newOutputId, targetSlot: 'reference_images', role: 'reference' }],
    },
    { catalog },
  );
  assert.equal(replaced.status, 'allowed', `unexpected replace rejection: ${replaced.reasonCode}`);
  assert.equal(
    replaced.nodes.find((n) => n.id === 'vid-1').data.prompt,
    '参考 @ref[img-new:0:new.png] 的构图。',
  );
});
