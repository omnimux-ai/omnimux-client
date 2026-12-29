import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DERIVED_TASK_ORIGINS,
  clearDerivedTaskActivity,
  isDerivedTargetStillActive,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from './derivedTaskActivity.ts';
import {
  TOOLBAR_DERIVED_ACTION_REGISTRY,
  findDerivedDownstreamPosition,
} from './toolbarDerivedTaskContract.ts';
import { planVideoExtractionProvisioning } from './planVideoExtractionDownstream.ts';
import { planSpeechToTextProvisioning } from './planSpeechToTextDownstream.ts';
import { planAudioExtractProvisioning } from './planAudioExtractDownstream.ts';
import { planVideoDepthProvisioning } from './planVideoDepthDownstream.ts';
import { planVideoDeconstructProvisioning } from './planVideoDeconstructDownstream.ts';
import { planVideoStoryboardProvisioning } from './planVideoStoryboardDownstream.ts';
import { planVideoFrameCaptureProvisioning } from './planVideoFrameCaptureDownstream.ts';
import { planVideoTrimProvisioning } from './planVideoTrimDownstream.ts';
import { planVideoCropProvisioning } from './planVideoCropDownstream.ts';
import { planVideoCleanRegionProvisioning } from './planVideoCleanRegionDownstream.ts';
import { planVideoSeparateAvProvisioning } from './planVideoSeparateAvDownstream.ts';
import { planVideoReversePromptProvisioning } from './planVideoReversePromptDownstream.ts';
import { planVideoBreakdownProvisioning } from './planVideoBreakdownDownstream.ts';
import { planVideoRetimeProvisioning } from './planVideoRetimeDownstream.ts';
import { planVideoMergeProvisioning } from './planVideoMergeDownstream.ts';
import { planVideoSceneSplitProvisioning } from './planVideoSceneSplitDownstream.ts';
import { planVideoTranscribeProvisioning } from './planVideoTranscribeDownstream.ts';
import { planVideoCompareProvisioning } from './planVideoCompareDownstream.ts';
import { planImageSlideshowProvisioning } from './planImageSlideshowDownstream.ts';

test('TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 29 个工具栏派生操作并满足统一契约', () => {
  assert.equal(TOOLBAR_DERIVED_ACTION_REGISTRY.length, 29);
  const origins = TOOLBAR_DERIVED_ACTION_REGISTRY.map((spec) => spec.origin);
  assert.deepEqual(origins, [...DERIVED_TASK_ORIGINS]);
  const ids = new Set(TOOLBAR_DERIVED_ACTION_REGISTRY.map((spec) => spec.id));
  assert.equal(ids.size, 29);

  for (const spec of TOOLBAR_DERIVED_ACTION_REGISTRY) {
    assert.equal(spec.spawnPolicy, 'always-create');
    assert.equal(spec.buttonShowsTaskStatus, false);
    assert.equal(spec.sourceNodeMutation, 'none');
    assert.equal(spec.executionMode, 'immediate');
  }
});

test('findDerivedDownstreamPosition: 同分组纵向避让，且跨分组节点互不干扰', () => {
  const source = { id: 'src', parentId: 'grp_1', position: { x: 100, y: 120 } };
  const sameGroupBlocker = { id: 'b1', parentId: 'grp_1', position: { x: 570, y: 120 } };
  const otherGroupBlocker = { id: 'b2', parentId: 'grp_2', position: { x: 570, y: 480 } };

  const pos = findDerivedDownstreamPosition({
    sourceNodeId: source.id,
    sourcePosition: source.position,
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    currentNodes: [source, sameGroupBlocker, otherGroupBlocker],
    horizontalGap: 120,
    rowStep: 360,
    overlapY: 260,
  });

  assert.deepEqual(pos, { x: 570, y: 480 });
});

test('findDerivedDownstreamPosition: 根画布忽略分组内节点，异常源宽度回退 350', () => {
  const grouped = { id: 'g_child', parentId: 'grp_1', position: { x: 470, y: 0 } };
  const pos = findDerivedDownstreamPosition({
    sourceNodeId: 'src_root',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 0,
    currentNodes: [grouped],
    horizontalGap: 120,
  });
  assert.deepEqual(pos, { x: 470, y: 0 });
});

test('derivedTaskActivity: 7 类派生来源登记/释放/失联自愈隔离工作', () => {
  clearDerivedTaskActivity();
  for (const origin of DERIVED_TASK_ORIGINS) {
    const nodeId = `node_${origin}`;
    assert.equal(isDerivedTaskActive(origin, nodeId), false);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, executionStatus: 'running' }, nodeId), origin);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, status: 'generating' }, nodeId), origin);

    registerDerivedTask(origin, nodeId);
    assert.equal(isDerivedTaskActive(origin, nodeId), true);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, executionStatus: 'running' }, nodeId), null);

    // 另一来源的同名节点不受污染
    const otherOrigin = origin === 'video_depth' ? 'video_extraction' : 'video_depth';
    assert.equal(isDerivedTaskActive(otherOrigin, nodeId), false);

    releaseDerivedTask(origin, nodeId);
    assert.equal(isDerivedTaskActive(origin, nodeId), false);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, executionStatus: 'running' }, nodeId), origin);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, executionStatus: 'completed', status: 'ready' }, nodeId), null);
  }
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: 'unknown_origin', executionStatus: 'running' }, 'n1'), null);
});

test('全部 7 个下游规划器连续调用两次均新建独立非重叠节点，且源节点零写入', () => {
  const source = {
    id: 'source_1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '源节点' },
  };
  const sourceSnapshot = JSON.stringify(source);

  const cases = [
    {
      name: 'extract-video',
      run: (nodes, edges, id) =>
        planVideoExtractionProvisioning({
          textNodeId: source.id,
          textPosition: source.position,
          textNodeWidth: 350,
          sourceUrl: 'https://example.com/v',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'speech-to-text',
      run: (nodes, edges, id) =>
        planSpeechToTextProvisioning({
          audioNodeId: source.id,
          audioPosition: source.position,
          audioNodeWidth: 350,
          sourceAudioPath: '/tmp/a.mp3',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'extract-audio',
      run: (nodes, edges, id) =>
        planAudioExtractProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'depth-video',
      run: (nodes, edges, id) =>
        planVideoDepthProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'deconstruct-video',
      run: (nodes, edges, id) =>
        planVideoDeconstructProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'storyboard-video',
      run: (nodes, edges, id) =>
        planVideoStoryboardProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'capture-frame',
      run: (nodes, _edges, id) =>
        planVideoFrameCaptureProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          mode: 'current',
          label: '当前帧',
          currentNodes: nodes,
          createNodeId: () => id,
        }),
    },
    {
      name: 'clip-trim',
      run: (nodes, edges, id) =>
        planVideoTrimProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          startSeconds: 0,
          endSeconds: 1.5,
          keepAudio: true,
          label: '截取片段',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'video-crop',
      run: (nodes, edges, id) =>
        planVideoCropProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          keepAudio: true,
          label: '裁切视频',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'remove-subtitle',
      run: (nodes, edges, id) =>
        planVideoCleanRegionProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          mode: 'box',
          regions: [{ x: 0.1, y: 0.8, w: 0.8, h: 0.14 }],
          keepAudio: true,
          label: '框选去字幕',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'separate-av-audio',
      run: (nodes, edges, id) =>
        planVideoSeparateAvProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          mode: 'vocals',
          audioLabel: '提取人声',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'reverse-prompt',
      run: (nodes, edges, id) =>
        planVideoReversePromptProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          label: '反推提示词',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'frame-breakdown',
      run: (nodes, edges, id) =>
        planVideoBreakdownProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          dimensions: ['shots', 'motion'],
          label: '逐帧拉片',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'video-retime',
      run: (nodes, edges, id) =>
        planVideoRetimeProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          draft: { speed: 0.5, mode: 'smooth', keepAudio: true },
          label: '0.5x 变速',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'video-merge',
      run: (nodes, edges, id) =>
        planVideoMergeProvisioning({
          sourceVideoNodeIds: [source.id],
          sourceVideoPaths: ['/ws/source.mp4'],
          draft: { mode: 'auto', keepAudio: true },
          label: '拼接视频',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'video-scene-split',
      run: (nodes, edges, id) =>
        planVideoSceneSplitProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          segments: [{ index: 1, startSeconds: 0, endSeconds: 2 }],
          keepAudio: true,
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'video-transcribe',
      run: (nodes, edges, id) =>
        planVideoTranscribeProvisioning({
          videoNodeId: source.id,
          videoPosition: source.position,
          videoNodeWidth: 350,
          format: 'srt',
          sourceVideoPath: '/ws/source.mp4',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'video-compare',
      run: (nodes, edges, id) =>
        planVideoCompareProvisioning({
          sourceVideoNodeIds: [source.id],
          sourceVideoPaths: ['/ws/source.mp4'],
          draft: {
            mode: 'reveal_slowmo',
            revealStartSeconds: 1,
            revealEndSeconds: 3,
            leadInSeconds: 1,
            reactionSeconds: 1,
            frameHoldSeconds: 0.2,
            freezeSeconds: 0.8,
            zoomFactor: 1.25,
            focusX: 0.5,
            focusY: 0.5,
          },
          label: '慢放对比',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
    {
      name: 'image-slideshow',
      run: (nodes, edges, id) =>
        planImageSlideshowProvisioning({
          sourceImageNodeIds: [source.id],
          sourceImagePaths: ['/ws/a.png'],
          draft: {
            durationPerImage: 2,
            resolution: '720p',
            aspectRatio: 'auto',
            transitionType: 'fade',
            audioVolume: 1,
            frameRate: 30,
          },
          label: '多图合视频',
          currentNodes: nodes,
          currentEdges: edges,
          createNodeId: () => id,
        }),
    },
  ];

  for (const item of cases) {
    const first = item.run([source], [], `${item.name}_1`);
    assert.equal(first.mode, 'create', `${item.name} first click must create`);
    assert.equal(first.addNodes.length, 1, `${item.name} first click must add 1 node`);
    assert.equal(first.nodePatches.length, 0, `${item.name} first click must not patch source`);
    assert.equal(first.addNodes[0].data.executionStatus, 'running');
    assert.equal(first.addNodes[0].data.status, 'generating');

    const second = item.run([source, first.addNodes[0]], first.addEdges, `${item.name}_2`);
    assert.equal(second.mode, 'create', `${item.name} second click must also create`);
    assert.equal(second.addNodes.length, 1, `${item.name} second click must add 1 node`);
    assert.notEqual(second.addNodes[0].id, first.addNodes[0].id);
    assert.notEqual(second.addNodes[0].position.y, first.addNodes[0].position.y);
    assert.equal(JSON.stringify(source), sourceSnapshot, `${item.name} must leave source node untouched`);
  }
});

test('isDerivedTargetStillActive: 卸载、切工作区、删占位卡或归属不匹配均 fail-closed', () => {
  const nodes = [
    { id: 'target_1', data: { __workspaceId: 'ws_a' } },
    { id: 'target_no_ws', data: {} },
  ];
  assert.equal(
    isDerivedTargetStillActive({ workspaceId: 'ws_a', targetNodeId: 'target_1', currentWorkspaceId: 'ws_a', currentNodes: nodes }),
    true,
  );
  assert.equal(
    isDerivedTargetStillActive({ workspaceId: 'ws_a', targetNodeId: 'target_no_ws', currentWorkspaceId: 'ws_a', currentNodes: nodes }),
    true,
  );
  assert.equal(
    isDerivedTargetStillActive({ workspaceId: 'ws_a', targetNodeId: 'target_1', currentWorkspaceId: null, currentNodes: nodes }),
    false,
    '组件卸载或 live workspace 为 null 时必须 fail-closed',
  );
  assert.equal(
    isDerivedTargetStillActive({ workspaceId: 'ws_a', targetNodeId: 'target_1', currentWorkspaceId: 'ws_b', currentNodes: nodes }),
    false,
  );
  assert.equal(
    isDerivedTargetStillActive({ workspaceId: 'ws_a', targetNodeId: 'deleted_placeholder', currentWorkspaceId: 'ws_a', currentNodes: nodes }),
    false,
    '占位卡被删除后结算不得复活节点',
  );
  assert.equal(
    isDerivedTargetStillActive({ workspaceId: 'ws_b', targetNodeId: 'target_1', currentWorkspaceId: 'ws_b', currentNodes: nodes }),
    false,
  );
});
