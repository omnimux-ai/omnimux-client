import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildExecutionReadinessErrorDetail, findExecutionReadinessFailure } from './executionReadiness.ts';

const slotCatalog = {
  source: 'omnimux',
  defaults: { image: 'img-gen', video: 'vid-gen', text: 'txt-gen' },
  models: [
    {
      id: 'txt-gen',
      label: 'txt-gen',
      listed: true,
      operations: [
        {
          id: 'chat',
          label: 'chat',
          listed: true,
          output: { type: 'text' },
          inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 }],
        },
      ],
    },
    {
      id: 'img-gen',
      label: 'img-gen',
      listed: true,
      operations: [
        {
          id: 'text_to_image',
          label: '文生图',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 }],
        },
      ],
    },
    {
      id: 'vid-gen',
      label: 'vid-gen',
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

test('findExecutionReadinessFailure blocks unfilled 【】 placeholders and missing @视频1/@图片2 slots', () => {
  const imgNode = {
    id: 'img_1',
    type: 'material',
    data: {
      label: '参考主图',
      materialType: 'image',
      nodeKind: 'import',
      status: 'ready',
      mediaUrl: 'https://example.test/hero.png',
    },
  };
  const edge = { id: 'e_img_1', source: 'img_1', target: 'vid_target' };

  const unfilledVideo = {
    id: 'vid_target',
    type: 'material',
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      prompt: '让 @图片1 完成【核心动作】',
      params: { model: 'vid-gen', operation: 'video_multi_ref' },
    },
  };
  const placeholderFailure = findExecutionReadinessFailure([imgNode, unfilledVideo], slotCatalog, {
    nodes: [imgNode, unfilledVideo],
    edges: [edge],
  });
  assert.equal(placeholderFailure?.nodeId, 'vid_target');
  assert.equal(placeholderFailure?.reasonCode, 'prompt_placeholder_unfilled');
  assert.equal(buildExecutionReadinessErrorDetail(placeholderFailure, [imgNode, unfilledVideo], slotCatalog), undefined);

  const missingVideoSlot = {
    id: 'vid_target',
    type: 'material',
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      prompt: '让 @图片1 融合 @视频1',
      params: { model: 'vid-gen', operation: 'video_multi_ref' },
    },
  };
  const rangeFailure = findExecutionReadinessFailure([imgNode, missingVideoSlot], slotCatalog, {
    nodes: [imgNode, missingVideoSlot],
    edges: [edge],
  });
  assert.equal(rangeFailure?.nodeId, 'vid_target');
  assert.equal(rangeFailure?.reasonCode, 'prompt_slot_out_of_range');
  assert.equal(rangeFailure?.slot, 'reference_videos');

  // Out-of-order warning when all slots are valid must NOT block execution readiness
  const imgNode2 = {
    id: 'img_2',
    type: 'material',
    data: {
      label: '辅图',
      materialType: 'image',
      nodeKind: 'import',
      status: 'ready',
      mediaUrl: 'https://example.test/sub.png',
    },
  };
  const edge2 = { id: 'e_img_2', source: 'img_2', target: 'vid_target' };
  const validOrderedOrInverted = {
    id: 'vid_target',
    type: 'material',
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      prompt: '先拍 @图片2 再切到 @图片1',
      params: { model: 'vid-gen', operation: 'video_multi_ref' },
    },
  };
  const warningAllowed = findExecutionReadinessFailure([imgNode, imgNode2, validOrderedOrInverted], slotCatalog, {
    nodes: [imgNode, imgNode2, validOrderedOrInverted],
    edges: [edge, edge2],
  });
  assert.equal(warningAllowed, null);
});

test('findExecutionReadinessFailure counts pending scheduled upstream media and ignores upstream 【mock 生成结果】 sentinel', () => {
  const scheduledImg = {
    id: 'img_gen_upstream',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'text-to-image',
      status: 'empty',
      prompt: '画一只白猫',
      params: { model: 'img-gen', operation: 'text_to_image' },
    },
  };
  const mockTextUpstream = {
    id: 'txt_mock',
    type: 'material',
    data: {
      materialType: 'text',
      nodeKind: 'import',
      status: 'ready',
      content: '【mock 生成结果】这是模拟文案输出',
    },
  };
  const downstreamVideo = {
    id: 'vid_downstream',
    type: 'material',
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      prompt: '围绕 @图片1 生成推进镜头',
      params: { model: 'vid-gen', operation: 'video_multi_ref' },
    },
  };
  const edges = [
    { id: 'e1', source: 'img_gen_upstream', target: 'vid_downstream' },
    { id: 'e2', source: 'txt_mock', target: 'vid_downstream' },
  ];
  const scheduledNodeIds = new Set(['img_gen_upstream', 'vid_downstream']);

  const failure = findExecutionReadinessFailure(
    [scheduledImg, mockTextUpstream, downstreamVideo],
    slotCatalog,
    {
      nodes: [scheduledImg, mockTextUpstream, downstreamVideo],
      edges,
      scheduledNodeIds,
    },
  );
  assert.equal(failure, null);
});
