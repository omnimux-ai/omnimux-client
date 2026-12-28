import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IMAGE_CUTOUT_ORIGIN, planImageCutoutNode } from './planImageCutoutDownstream.ts';

test('planImageCutoutNode creates unsubmitted downstream node with transparent background and provenance edge', () => {
  const sourceNode = {
    id: 'src_img_1',
    type: 'material',
    position: { x: 100, y: 120 },
    data: { nodeWidth: 350, nodeHeight: 350 },
  };
  const plan = planImageCutoutNode({
    sourceImageNodeId: 'src_img_1',
    sourcePosition: { x: 100, y: 120 },
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    label: '商品主图 抠图',
    model: {
      modelId: 'model-cutout-ok',
      label: 'Cutout Model A',
      operationId: 'image_to_image',
      routing: {
        strategy: 'auto',
        channelGroupId: 'official-transparent',
        allowedGroups: ['official-transparent'],
        sourceType: 'official',
      },
      resolutionOptions: [{ value: '2K', label: '2K' }],
      outputFormatOptions: [{ value: 'png', label: 'png' }],
      defaultOutputFormat: 'png',
    },
    validatedParams: { resolution: '2K', outputFormat: 'png' },
    subjectHint: '香水瓶',
    aspectWidth: 1024,
    aspectHeight: 1024,
    currentNodes: [sourceNode],
    createNodeId: () => 'node_icut_test',
  });

  assert.equal(plan.targetNodeId, 'node_icut_test');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addEdges.length, 1);

  const node = plan.addNodes[0];
  assert.equal(node.parentId, 'grp_1');
  assert.equal(node.extent, 'parent');
  assert.ok(node.position.x > sourceNode.position.x + 350);
  assert.equal(node.data.status, 'empty');
  assert.equal(node.data.executionStatus, 'idle');
  assert.equal(node.data.inputBindingVersion, 1);
  assert.deepEqual(node.data.slotBindings, {});
  assert.equal(node.data.autoOperationId, null);
  assert.equal(node.data.origin, IMAGE_CUTOUT_ORIGIN);
  assert.equal(node.data.sourceImageNodeId, 'src_img_1');
  assert.match(node.data.prompt, /香水瓶/);
  assert.deepEqual(node.data.params, {
    resolution: '2K',
    outputFormat: 'png',
    model: 'model-cutout-ok',
    operation: 'image_to_image',
    background: 'transparent',
    routing: {
      strategy: 'auto',
      channelGroupId: 'official-transparent',
      allowedGroups: ['official-transparent'],
      sourceType: 'official',
    },
  });

  const edge = plan.addEdges[0];
  assert.equal(edge.source, 'src_img_1');
  assert.equal(edge.target, 'node_icut_test');
});
