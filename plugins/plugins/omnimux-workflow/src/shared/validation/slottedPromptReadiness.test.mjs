import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findExecutionReadinessFailure } from './executionReadiness.ts';

const slotCatalog = {
  source: 'omnimux',
  defaults: { image: 'img-gen', video: 'vid-gen', text: 'txt-gen' },
  models: [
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

test('findExecutionReadinessFailure never blocks on unmatched @Image2, @视频1, out-of-order refs, or 【】 text', () => {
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

  for (const prompt of [
    '让 @Image1 完成【核心动作】',
    '请以 @Image1 为基础，用 @Image2 替换人物面部',
    '让 @图片1 融合 @视频1',
    '先拍 @图片2 再切到 @图片1',
  ]) {
    const target = {
      id: 'vid_target',
      type: 'material',
      data: {
        materialType: 'video',
        nodeKind: 'generate',
        selectedTool: 'video-generation',
        prompt,
        params: { model: 'vid-gen', operation: 'video_multi_ref' },
      },
    };
    const failure = findExecutionReadinessFailure([imgNode, target], slotCatalog, {
      nodes: [imgNode, target],
      edges: [edge],
    });
    assert.equal(failure, null, `prompt must not block readiness: ${prompt}`);
  }
});
