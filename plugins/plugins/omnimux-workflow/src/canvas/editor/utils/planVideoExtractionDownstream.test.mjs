import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  planVideoExtractionDownstream,
  planVideoExtractionProvisioning,
  planVideoExtractionSettlement,
  VIDEO_EXTRACTION_ORIGIN,
  VIDEO_EXTRACTION_SOURCE_HANDLE,
  VIDEO_EXTRACTION_TARGET_HANDLE,
  VIDEO_EXTRACTION_DOWNSTREAM_GAP,
} from './planVideoExtractionDownstream.ts';

const textPosition = { x: 100, y: 200 };
const textWidth = 350;
const videoResult = {
  videoPath: '/path/to/extracted/video.mp4',
  mediaUrl: '/omnimux-workflow/media/videos/video_123.mp4',
  previewUrl: '/omnimux-workflow/media/videos/video_123.mp4',
  title: '测试提取视频',
  duration: 15,
  coverUrl: 'https://example.com/cover.jpg',
};

test('planVideoExtractionDownstream: 首次提取创建下游视频节点与连线', () => {
  const plan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    videoResult,
    label: '自定义标签',
    currentNodes: [
      { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } },
    ],
    currentEdges: [],
    createNodeId: () => 'node_video_target_1',
  });

  assert.ok(plan);
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'node_video_target_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.nodePatches.length, 0);

  const newNode = plan.addNodes[0];
  assert.equal(newNode.id, 'node_video_target_1');
  assert.equal(newNode.type, 'material');
  assert.equal(newNode.selected, true);
  assert.equal(newNode.position.x, textPosition.x + textWidth + VIDEO_EXTRACTION_DOWNSTREAM_GAP);
  assert.equal(newNode.position.y, textPosition.y);
  assert.equal(newNode.data.materialType, 'video');
  assert.equal(newNode.data.nodeKind, 'generate');
  assert.equal(newNode.data.selectedTool, 'video-extraction');
  assert.equal(newNode.data.outputCapabilityId, 'video-extraction');
  assert.equal(newNode.data.origin, VIDEO_EXTRACTION_ORIGIN);
  assert.equal(newNode.data.sourceTextNodeId, 'node_text_1');
  assert.equal(newNode.data.label, '测试提取视频');
  assert.equal(newNode.data.mediaUrl, videoResult.mediaUrl);
  assert.equal(newNode.data.previewUrl, videoResult.previewUrl);
  assert.equal(newNode.data.duration, 15);

  const newEdge = plan.addEdges[0];
  assert.equal(newEdge.source, 'node_text_1');
  assert.equal(newEdge.target, 'node_video_target_1');
  assert.equal(newEdge.sourceHandle, VIDEO_EXTRACTION_SOURCE_HANDLE);
  assert.equal(newEdge.targetHandle, VIDEO_EXTRACTION_TARGET_HANDLE);
});

test('planVideoExtractionDownstream: 再次提取时就地更新已有关联视频节点，不创建冗余节点', () => {
  const existingVideoNode = {
    id: 'node_video_target_1',
    type: 'material',
    position: { x: 570, y: 200 },
    data: {
      materialType: 'video',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: 'node_text_1',
      label: '旧视频',
      status: 'ready',
    },
  };
  const existingEdge = {
    id: 'edge_node_text_1_node_video_target_1',
    source: 'node_text_1',
    target: 'node_video_target_1',
    sourceHandle: VIDEO_EXTRACTION_SOURCE_HANDLE,
    targetHandle: VIDEO_EXTRACTION_TARGET_HANDLE,
  };

  const updatedVideoResult = {
    ...videoResult,
    videoPath: '/path/to/extracted/new_video.mp4',
    mediaUrl: '/omnimux-workflow/media/videos/video_456.mp4',
    previewUrl: '/omnimux-workflow/media/videos/video_456.mp4',
    title: '最新提取视频',
  };

  const plan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    videoResult: updatedVideoResult,
    currentNodes: [
      { id: 'node_text_1', type: 'material', position: textPosition },
      existingVideoNode,
    ],
    currentEdges: [existingEdge],
  });

  assert.ok(plan);
  assert.equal(plan.mode, 'update');
  assert.equal(plan.targetNodeId, 'node_video_target_1');
  assert.equal(plan.addNodes.length, 0);
  assert.equal(plan.addEdges.length, 0); // 连线已有，无需重复添加
  assert.equal(plan.nodePatches.length, 1);

  const patch = plan.nodePatches[0];
  assert.equal(patch.nodeId, 'node_video_target_1');
  assert.equal(patch.data.label, '最新提取视频');
  assert.equal(patch.data.mediaUrl, updatedVideoResult.mediaUrl);
  assert.equal(patch.data.outputCapabilityId, 'video-extraction');
});

test('planVideoExtractionDownstream: 缺少 textNodeId 或 videoResult 时返回 null', () => {
  assert.equal(
    planVideoExtractionDownstream({
      textNodeId: '',
      textPosition,
      textNodeWidth: textWidth,
      videoResult,
      currentNodes: [],
      currentEdges: [],
    }),
    null,
  );
  assert.equal(
    planVideoExtractionDownstream({
      textNodeId: 'node_1',
      textPosition,
      textNodeWidth: textWidth,
      videoResult: { ...videoResult, mediaUrl: '' },
      currentNodes: [],
      currentEdges: [],
    }),
    null,
  );
});

function carouselPayload(count = 6, withAudio = true) {
  return {
    mediaKind: 'carousel',
    videoPath: '',
    mediaUrl: '/omnimux-workflow/media/images/img_0.jpg',
    previewUrl: '/omnimux-workflow/media/images/img_0.jpg',
    title: 'TikTok Carousel',
    images: Array.from({ length: count }, (_, index) => ({
      imagePath: `/tmp/media/images/img_${index}.jpg`,
      mediaUrl: `/omnimux-workflow/media/images/img_${index}.jpg`,
      previewUrl: `/omnimux-workflow/media/images/img_${index}.jpg`,
      mimeType: 'image/jpeg',
      index,
    })),
    ...(withAudio
      ? {
          audio: {
            audioPath: '/tmp/media/audio/audio_1.m4a',
            mediaUrl: '/omnimux-workflow/media/audio/audio_1.m4a',
            previewUrl: '/omnimux-workflow/media/audio/audio_1.m4a',
            title: 'Original BGM',
            duration: 18,
            format: 'm4a',
            mimeType: 'audio/mp4',
          },
        }
      : {}),
  };
}

test('planVideoExtractionDownstream: 轮播图文+音频创建 GroupNode + 6 个独立图片节点 + 1 个独立音频节点并连线', () => {
  let seq = 0;
  const plan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    videoResult: carouselPayload(6, true),
    imageLabelPrefix: '图',
    audioLabel: '背景音频',
    groupLabel: '提取素材',
    currentNodes: [
      { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } },
    ],
    currentEdges: [],
    createNodeId: () => `child_${++seq}`,
    createGroupId: () => 'group_extract_1',
  });

  assert.ok(plan);
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'group_extract_1');
  assert.equal(plan.addNodes.length, 8); // 1 group + 6 images + 1 audio
  assert.equal(plan.addNodes[0].type, 'group');
  assert.equal(plan.addNodes[0].id, 'group_extract_1');
  assert.deepEqual(plan.addNodes[0].data.nodeIds, ['child_1', 'child_2', 'child_3', 'child_4', 'child_5', 'child_6', 'child_7']);

  const imageNodes = plan.addNodes.slice(1, 7);
  const audioNode = plan.addNodes[7];
  assert.equal(imageNodes.length, 6);
  for (const [i, imgNode] of imageNodes.entries()) {
    assert.equal(imgNode.parentId, 'group_extract_1');
    assert.equal(imgNode.extent, 'parent');
    assert.equal(imgNode.data.materialType, 'image');
    assert.equal(imgNode.data.nodeKind, 'import');
    assert.equal(imgNode.data.label, `图 ${i + 1}`);
    assert.equal(imgNode.data.mediaUrl, `/omnimux-workflow/media/images/img_${i}.jpg`);
  }
  // Row 0 (images 0..2) vs Row 1 (images 3..5) vs Row 2 (audio)
  assert.equal(imageNodes[0].position.y, imageNodes[1].position.y);
  assert.ok(imageNodes[3].position.y > imageNodes[0].position.y);
  assert.equal(audioNode.parentId, 'group_extract_1');
  assert.equal(audioNode.data.materialType, 'audio');
  assert.equal(audioNode.data.label, 'Original BGM');
  assert.equal(audioNode.data.format, 'm4a');
  assert.ok(audioNode.position.y > imageNodes[3].position.y);
  assert.equal(plan.addEdges.length, 7);
});

test('planVideoExtractionDownstream: 源文本已在组内时不嵌套 GroupNode，平铺放入同一父组并计入非原点偏移扩展父组边界', () => {
  let seq = 0;
  const nonOriginPos = { x: 200, y: 200 };
  const plan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition: nonOriginPos,
    textNodeWidth: textWidth,
    parentGroupId: 'existing_group',
    videoResult: carouselPayload(6, true),
    currentNodes: [
      {
        id: 'existing_group',
        type: 'group',
        position: { x: 40, y: 40 },
        width: 600,
        height: 500,
        data: { nodeIds: ['sibling_keep', 'stale_child', 'node_text_1'] },
      },
      { id: 'sibling_keep', type: 'material', parentId: 'existing_group', position: { x: 48, y: 48 }, data: { materialType: 'image' } },
      {
        id: 'stale_child',
        type: 'material',
        parentId: 'existing_group',
        position: { x: 670, y: 200 },
        data: { materialType: 'image', origin: VIDEO_EXTRACTION_ORIGIN, sourceTextNodeId: 'node_text_1' },
      },
      { id: 'node_text_1', type: 'material', parentId: 'existing_group', position: nonOriginPos, data: { materialType: 'text' } },
    ],
    currentEdges: [
      { id: 'edge_stale', source: 'node_text_1', target: 'stale_child' },
    ],
    createNodeId: () => `flat_${++seq}`,
  });

  assert.ok(plan);
  assert.equal(plan.addNodes.some((n) => n.type === 'group'), false);
  assert.equal(plan.addNodes.length, 7);
  assert.equal(plan.targetNodeId, 'flat_1');
  assert.deepEqual(plan.removeNodeIds, ['stale_child']);
  assert.deepEqual(plan.removeEdgeIds, ['edge_stale']);
  for (const child of plan.addNodes) {
    assert.equal(child.parentId, 'existing_group');
    assert.equal(child.extent, 'parent');
  }

  assert.equal(plan.nodePatches.length, 1);
  const groupPatch = plan.nodePatches[0];
  assert.equal(groupPatch.nodeId, 'existing_group');
  assert.equal(groupPatch.data.nodeIds.includes('sibling_keep'), true);
  assert.equal(groupPatch.data.nodeIds.includes('stale_child'), false);
  assert.equal(groupPatch.data.nodeIds.includes('flat_7'), true);

  // Child nodes occupy up to maxX = 1800 and maxY = 1178 in group-local coordinates (0, 0).
  // Expanded group width/height must cover maxX + 32 (= 1832) and maxY + 32 (= 1210), not (max - min) + 64.
  assert.ok(groupPatch.node.width >= 1832, `expected group width >= 1832, got ${groupPatch.node.width}`);
  assert.ok(groupPatch.node.height >= 1210, `expected group height >= 1210, got ${groupPatch.node.height}`);
  assert.equal(groupPatch.data.expandedBounds.width, groupPatch.node.width);
  assert.equal(groupPatch.data.expandedBounds.height, groupPatch.node.height);
});

test('planVideoExtractionDownstream: 单张图片且无音频时不包 GroupNode，再次提取原子替换旧产物', () => {
  let seq = 0;
  const firstPlan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    videoResult: carouselPayload(1, false),
    currentNodes: [
      { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } },
    ],
    currentEdges: [],
    createNodeId: () => `single_${++seq}`,
  });
  assert.ok(firstPlan);
  assert.equal(firstPlan.addNodes.length, 1);
  assert.equal(firstPlan.addNodes[0].type, 'material');
  assert.equal(firstPlan.addNodes[0].parentId, undefined);

  const secondPlan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    videoResult: carouselPayload(2, false),
    currentNodes: [
      { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } },
      ...firstPlan.addNodes,
    ],
    currentEdges: firstPlan.addEdges,
    createNodeId: () => `next_${++seq}`,
    createGroupId: () => 'group_next',
  });
  assert.ok(secondPlan);
  assert.deepEqual(secondPlan.removeNodeIds, ['single_1']);
  assert.deepEqual(secondPlan.removeEdgeIds, ['edge_node_text_1_single_1']);
  assert.equal(secondPlan.addNodes.length, 3);
});

test('planVideoExtractionDownstream: 持久化字段写入并清空旧 realPath 与离线标记', () => {
  const sha = 'a'.repeat(64);
  const plan = planVideoExtractionDownstream({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    videoResult: {
      ...videoResult,
      mediaUrl: `/omnimux-workflow/api/workspaces/ws_1/file?rel=assets%2Fimported%2Fv.mp4&rev=sha256%3A${sha}`,
      previewUrl: `/omnimux-workflow/api/workspaces/ws_1/file?rel=assets%2Fimported%2Fv.mp4&rev=sha256%3A${sha}`,
      relativePath: 'assets/imported/v.mp4',
      relPath: 'assets/imported/v.mp4',
      sha256: sha,
      assetId: 'ast_vid_1',
      sizeBytes: 1234,
      mimeType: 'video/mp4',
    },
    currentNodes: [
      { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } },
      {
        id: 'node_video_existing',
        type: 'material',
        position: { x: 570, y: 200 },
        data: {
          materialType: 'video',
          origin: VIDEO_EXTRACTION_ORIGIN,
          sourceTextNodeId: 'node_text_1',
          realPath: '/old/missing.mp4',
          isMissing: true,
          isOffline: true,
          status: 'offline',
        },
      },
    ],
    currentEdges: [],
  });
  assert.ok(plan);
  const patch = plan.nodePatches[0].data;
  assert.equal(patch.relativePath, 'assets/imported/v.mp4');
  assert.equal(patch.relPath, 'assets/imported/v.mp4');
  assert.equal(patch.sha256, sha);
  assert.equal(patch.assetId, 'ast_vid_1');
  assert.equal(patch.sizeBytes, 1234);
  assert.equal(patch.mimeType, 'video/mp4');
  assert.equal(patch.realPath, undefined);
  assert.equal(patch.isMissing, false);
  assert.equal(patch.isOffline, undefined);
  assert.equal(patch.mediaAssets[0].relativePath, 'assets/imported/v.mp4');
});

test('planVideoExtractionProvisioning: 工具栏连续点击始终新建独立占位视频节点且互不重叠', () => {
  const source = { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } };
  const first = planVideoExtractionProvisioning({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    sourceUrl: 'https://example.com/a',
    label: '提取素材',
    runningMessage: '正在提取素材…',
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'ext_1',
  });
  assert.equal(first.mode, 'create');
  assert.equal(first.targetNodeId, 'ext_1');
  assert.equal(first.addNodes[0].data.status, 'generating');
  assert.equal(first.addNodes[0].data.executionStatus, 'running');
  assert.equal(first.addNodes[0].data.executionProgressMessage, '正在提取素材…');
  assert.equal(first.addNodes[0].data.sourceUrl, 'https://example.com/a');
  assert.equal(first.addNodes[0].selected, true);

  const second = planVideoExtractionProvisioning({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    sourceUrl: 'https://example.com/a',
    label: '提取素材',
    runningMessage: '正在提取素材…',
    currentNodes: [source, first.addNodes[0]],
    currentEdges: first.addEdges,
    createNodeId: () => 'ext_2',
  });
  assert.equal(second.mode, 'create');
  assert.equal(second.targetNodeId, 'ext_2');
  assert.notEqual(second.addNodes[0].position.y, first.addNodes[0].position.y);
  assert.equal(second.nodePatches.length, 0);
});

test('planVideoExtractionProvisioning: 传入 existingNodeId 就地重试，活跃执行中防抖返回 noop', () => {
  const source = { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } };
  const failed = {
    id: 'ext_1',
    type: 'material',
    position: { x: 570, y: 200 },
    data: {
      materialType: 'video',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: 'node_text_1',
      status: 'failed',
      executionStatus: 'error',
      executionError: '提取超时',
    },
  };
  const retry = planVideoExtractionProvisioning({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    existingNodeId: 'ext_1',
    label: '提取素材',
    runningMessage: '正在提取素材…',
    currentNodes: [source, failed],
    currentEdges: [{ id: 'e1', source: 'node_text_1', target: 'ext_1', sourceHandle: 'out', targetHandle: 'in' }],
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.targetNodeId, 'ext_1');
  assert.equal(retry.addNodes.length, 0);
  assert.equal(retry.nodePatches[0].data.executionStatus, 'running');
  assert.equal(retry.nodePatches[0].data.executionError, undefined);

  const running = {
    id: 'ext_1',
    type: 'material',
    position: { x: 570, y: 200 },
    data: {
      materialType: 'video',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: 'node_text_1',
      status: 'generating',
      executionStatus: 'running',
    },
  };
  const noop = planVideoExtractionProvisioning({
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    existingNodeId: 'ext_1',
    currentNodes: [source, running],
    currentEdges: [{ id: 'e1', source: 'node_text_1', target: 'ext_1' }],
    isNodeActive: () => true,
  });
  assert.equal(noop.mode, 'noop');
  assert.equal(noop.addNodes.length, 0);
});

test('planVideoExtractionSettlement: 图文轮播展开仅删除目标占位卡，保留同源兄弟提取节点', () => {
  const source = { id: 'node_text_1', type: 'material', position: textPosition, data: { materialType: 'text' } };
  const sibling = {
    id: 'ext_sibling',
    type: 'material',
    position: { x: 570, y: 200 },
    data: {
      materialType: 'video',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: 'node_text_1',
      status: 'ready',
      executionStatus: 'completed',
    },
  };
  const placeholder = {
    id: 'ext_placeholder',
    type: 'material',
    position: { x: 570, y: 560 },
    data: {
      materialType: 'video',
      origin: VIDEO_EXTRACTION_ORIGIN,
      sourceTextNodeId: 'node_text_1',
      status: 'generating',
      executionStatus: 'running',
    },
  };
  let seq = 0;
  const settled = planVideoExtractionSettlement({
    targetNodeId: 'ext_placeholder',
    textNodeId: 'node_text_1',
    textPosition,
    textNodeWidth: textWidth,
    sourceUrl: 'https://example.com/carousel',
    videoResult: {
      mediaKind: 'carousel',
      videoPath: '',
      mediaUrl: '',
      previewUrl: '',
      title: '图文合集',
      images: [
        { imagePath: '/tmp/1.jpg', mediaUrl: '/media/1.jpg', previewUrl: '/media/1.jpg' },
        { imagePath: '/tmp/2.jpg', mediaUrl: '/media/2.jpg', previewUrl: '/media/2.jpg' },
      ],
    },
    currentNodes: [source, sibling, placeholder],
    currentEdges: [
      { id: 'edge_sib', source: 'node_text_1', target: 'ext_sibling', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'edge_ph', source: 'node_text_1', target: 'ext_placeholder', sourceHandle: 'out', targetHandle: 'in' },
    ],
    createNodeId: () => `img_${++seq}`,
    createGroupId: () => 'grp_carousel_1',
  });
  assert.deepEqual(settled.removeNodeIds, ['ext_placeholder']);
  assert.deepEqual(settled.removeEdgeIds, ['edge_ph']);
  assert.equal(settled.addNodes[0].type, 'group');
  assert.equal(settled.addNodes[0].id, 'grp_carousel_1');
  assert.equal(settled.addNodes[0].position.y > 460, true);
  assert.equal(settled.addNodes[0].position.y + settled.addNodes[1].position.y, 560);
  assert.equal(settled.addEdges.length, 2);
});

test('planVideoExtractionSettlement: 失败只将目标占位卡置为 error 并清空进度文案', () => {
  const settled = planVideoExtractionSettlement({
    targetNodeId: 'ext_fail',
    textNodeId: 'node_text_1',
    sourceUrl: 'https://example.com/fail',
    error: '链接解析失败',
  });
  assert.equal(settled.nodePatches.length, 1);
  assert.equal(settled.nodePatches[0].nodeId, 'ext_fail');
  assert.equal(settled.nodePatches[0].data.status, 'failed');
  assert.equal(settled.nodePatches[0].data.executionStatus, 'error');
  assert.equal(settled.nodePatches[0].data.executionError, '链接解析失败');
  assert.equal(settled.nodePatches[0].data.executionProgressMessage, undefined);
  assert.equal(settled.nodePatches[0].data.sourceUrl, 'https://example.com/fail');
});
