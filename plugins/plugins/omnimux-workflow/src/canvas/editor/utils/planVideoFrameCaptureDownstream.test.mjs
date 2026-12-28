import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCaptureFrameNodeLabel,
  formatCaptureTimestamp,
  MAX_CAPTURE_FRAME_LABEL_LEN,
  planVideoFrameCaptureProvisioning,
  planVideoFrameCaptureSettlement,
  sanitizeCaptureFrameLabel,
  VIDEO_FRAME_CAPTURE_ORIGIN,
  VIDEO_FRAME_CAPTURE_SOURCE_HANDLE,
  VIDEO_FRAME_CAPTURE_TARGET_HANDLE,
} from './planVideoFrameCaptureDownstream.ts';
import { planCanvasInputMutation } from '../../../shared/graph/canvasInputMutationGateway.ts';
import {
  clearDerivedTaskActivity,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from './derivedTaskActivity.ts';

test('formatCaptureTimestamp & buildCaptureFrameNodeLabel omit middots', () => {
  assert.equal(formatCaptureTimestamp(0), '00:00');
  assert.equal(formatCaptureTimestamp(75.9), '01:15');
  assert.equal(formatCaptureTimestamp(3661), '1:01:01');

  const labels = { current: '当前帧', first: '首帧', last: '尾帧' };
  assert.equal(buildCaptureFrameNodeLabel({ videoLabel: '产品片', mode: 'first', labels }), '产品片 首帧');
  assert.equal(buildCaptureFrameNodeLabel({ videoLabel: '产品片', mode: 'last', labels }), '产品片 尾帧');
  assert.equal(buildCaptureFrameNodeLabel({ videoLabel: '产品片', mode: 'current', timeSeconds: 12.4, labels }), '产品片 当前帧 00:12');
  assert.equal(buildCaptureFrameNodeLabel({ mode: 'first', labels }), '首帧');
});

test('sanitizeCaptureFrameLabel & buildCaptureFrameNodeLabel strip controls, preserve suffix, and keep UTF-16 well-formed', () => {
  const dirtyControlsRe = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
  const labels = { current: '当前帧', first: '首帧', last: '尾帧' };

  assert.equal(sanitizeCaptureFrameLabel('我在等你\n#黑长直\t#高马尾\r\n\u2028\u2029'), '我在等你 #黑长直 #高马尾');
  assert.equal(sanitizeCaptureFrameLabel('\x00\x0b\x1f\x7f\x9f'), '');

  const controlCodes = [
    ...Array.from({ length: 0x20 }, (_, i) => i),
    ...Array.from({ length: 0x21 }, (_, i) => 0x7f + i),
    0x2028,
    0x2029,
  ];
  for (const code of controlCodes) {
    const ch = String.fromCharCode(code);
    const cleaned = sanitizeCaptureFrameLabel(`A${ch}B`);
    assert.equal(dirtyControlsRe.test(cleaned), false, `control code 0x${code.toString(16)} leaked`);
    assert.equal(cleaned, 'A B');
    assert.equal(sanitizeCaptureFrameLabel(`${ch}${ch}`), '');
  }

  for (const loneSample of [`${'a'.repeat(199)}\ud83d`, `${'a'.repeat(198)}\udc00bc`, 'abc\ud800def']) {
    const normalized = sanitizeCaptureFrameLabel(loneSample);
    assert.equal(normalized.length <= MAX_CAPTURE_FRAME_LABEL_LEN, true);
    assert.equal(normalized.isWellFormed(), true);
  }

  const multiLineLabel = buildCaptureFrameNodeLabel({
    videoLabel: '我在等你\n#黑长直\t#高马尾',
    mode: 'first',
    labels,
  });
  assert.equal(multiLineLabel, '我在等你 #黑长直 #高马尾 首帧');
  assert.equal(dirtyControlsRe.test(multiLineLabel), false);

  for (const [mode, expectedSuffix, timeSeconds] of [
    ['first', '首帧', undefined],
    ['last', '尾帧', undefined],
    ['current', '当前帧 00:12', 12],
  ]) {
    const built = buildCaptureFrameNodeLabel({
      videoLabel: `${'视'.repeat(198)}🎬\n后续文本`,
      mode,
      timeSeconds,
      labels,
    });
    assert.equal(built.length <= MAX_CAPTURE_FRAME_LABEL_LEN, true);
    assert.equal(built.endsWith(` ${expectedSuffix}`), true, `expected suffix ${expectedSuffix} in ${built}`);
    assert.equal(dirtyControlsRe.test(built), false);
    assert.equal(built.isWellFormed(), true);
  }

  const prov = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    mode: 'first',
    label: '我在等你\n#黑长直 首帧',
    currentNodes: [],
    createNodeId: () => 'cap_clean',
  });
  assert.equal(prov.addNodes[0].data.label, '我在等你 #黑长直 首帧');

  // Control-only and oversized control-only labels must never bypass sanitization or MAX_CAPTURE_FRAME_LABEL_LEN.
  const controlOnlyProv = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    mode: 'first',
    label: '\x00\x07\x1f\x7f',
    currentNodes: [],
    createNodeId: () => 'cap_ctrl',
  });
  assert.equal(controlOnlyProv.addNodes[0].data.label, '');

  const oversizedCtrlProv = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    mode: 'first',
    label: '\x00'.repeat(250),
    currentNodes: [],
    createNodeId: () => 'cap_ctrl_long',
  });
  assert.equal(oversizedCtrlProv.addNodes[0].data.label, '');

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: 'cap_clean',
    label: '旧标题\n带换行',
    captureResult: {
      mediaUrl: '/omnimux-workflow/media/video-frames/ws/f.png',
      title: '回填标题\r\n带控制符\x07',
    },
  });
  assert.equal(settled.nodePatches[0].data.label, '回填标题 带控制符');

  const settledFallback = planVideoFrameCaptureSettlement({
    targetNodeId: 'cap_clean',
    label: '旧标题\n带换行',
    captureResult: {
      mediaUrl: '/omnimux-workflow/media/video-frames/ws/f.png',
    },
  });
  assert.equal(settledFallback.nodePatches[0].data.label, '旧标题 带换行');
});

test('three captures create three distinct non-overlapping standalone image nodes with zero edges', () => {
  const sourceVideo = {
    id: 'vid_1',
    type: 'material',
    position: { x: 100, y: 200 },
    data: { materialType: 'video', executionStatus: 'completed' },
  };
  let seq = 0;
  const nodes = [sourceVideo];
  const created = [];

  for (const mode of ['first', 'current', 'last']) {
    const plan = planVideoFrameCaptureProvisioning({
      videoNodeId: 'vid_1',
      videoPosition: sourceVideo.position,
      videoNodeWidth: 350,
      mode,
      timeSeconds: mode === 'current' ? 1.5 : undefined,
      label: `片子 ${mode}`,
      runningMessage: '正在截取画面…',
      aspectWidth: 640,
      aspectHeight: 360,
      currentNodes: nodes,
      createNodeId: () => `frame_${++seq}`,
    });
    assert.equal(plan.mode, 'create');
    assert.deepEqual(plan.addEdges, [
      {
        id: `edge_vid_1_frame_${seq}`,
        source: 'vid_1',
        target: `frame_${seq}`,
        sourceHandle: VIDEO_FRAME_CAPTURE_SOURCE_HANDLE,
        targetHandle: VIDEO_FRAME_CAPTURE_TARGET_HANDLE,
      },
    ]);
    assert.equal(plan.nodePatches.length, 0);
    assert.equal(plan.addNodes[0].data.origin, VIDEO_FRAME_CAPTURE_ORIGIN);
    assert.equal(plan.addNodes[0].data.materialType, 'image');
    assert.equal(plan.addNodes[0].data.nodeKind, 'import');
    assert.equal(plan.addNodes[0].data.executionStatus, 'running');
    assert.equal(plan.addNodes[0].data.executionProgressMessage, '正在截取画面…');
    assert.equal('executionProgress' in plan.addNodes[0].data && plan.addNodes[0].data.executionProgress, undefined);
    nodes.push(plan.addNodes[0]);
    created.push(plan.addNodes[0]);
  }

  assert.equal(new Set(created.map((n) => n.id)).size, 3);
  assert.equal(created[0].position.x, 570);
  assert.equal(created[1].position.x, 570);
  assert.equal(created[2].position.x, 570);
  assert.ok(created[1].position.y > created[0].position.y);
  assert.ok(created[2].position.y > created[1].position.y);

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: created[0].id,
    captureResult: {
      mediaUrl: '/omnimux-workflow/media/video-frames/ws/f.png',
      mimeType: 'image/png',
      sizeBytes: 12345,
      width: 640,
      height: 360,
    },
  });
  assert.equal(settled.nodePatches[0].data.status, 'ready');
  assert.equal(settled.nodePatches[0].data.executionStatus, 'completed');
  assert.equal(settled.nodePatches[0].data.executionProgress, undefined);
  assert.equal(settled.nodePatches[0].data.executionProgressMessage, undefined);
  assert.deepEqual(settled.nodePatches[0].data.dimensions, { width: 640, height: 360 });
  assert.equal(settled.nodePatches[0].data.nodeHeight, 197);

  const failed = planVideoFrameCaptureSettlement({
    targetNodeId: created[1].id,
    error: 'ffmpeg missing',
  });
  assert.equal(failed.nodePatches[0].data.status, 'failed');
  assert.equal(failed.nodePatches[0].data.executionStatus, 'error');
  assert.equal(failed.nodePatches[0].data.executionError, 'ffmpeg missing');
  assert.equal(failed.nodePatches[0].data.executionProgress, undefined);
  assert.equal(failed.nodePatches[0].data.executionProgressMessage, undefined);
});

test('planCanvasInputMutation commits linked frame capture node and clears progress on settlement', () => {
  const sourceVideo = {
    id: 'vid_mut',
    type: 'material',
    position: { x: 40, y: 80 },
    data: { materialType: 'video', executionStatus: 'completed' },
  };
  const plan = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_mut',
    videoPosition: sourceVideo.position,
    videoNodeWidth: 350,
    mode: 'current',
    timeSeconds: 2.3,
    label: '演示视频 当前帧 00:02',
    runningMessage: '正在截取画面…',
    aspectWidth: 720,
    aspectHeight: 1280,
    currentNodes: [sourceVideo],
    createNodeId: () => 'cap_mut_1',
  });

  const committed = planCanvasInputMutation(
    { nodes: [sourceVideo], edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
  );
  assert.equal(committed.status, 'allowed');
  assert.equal(committed.edges.length, 1);
  assert.equal(committed.edges[0].source, 'vid_mut');
  assert.equal(committed.edges[0].target, 'cap_mut_1');
  assert.equal(committed.edges[0].sourceHandle, VIDEO_FRAME_CAPTURE_SOURCE_HANDLE);
  assert.equal(committed.edges[0].targetHandle, VIDEO_FRAME_CAPTURE_TARGET_HANDLE);
  const created = committed.nodes.find((n) => n.id === 'cap_mut_1');
  assert.equal(created?.data.status, 'generating');
  assert.equal(created?.data.executionStatus, 'running');
  assert.equal(created?.data.executionProgressMessage, '正在截取画面…');

  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: 'cap_mut_1',
    captureResult: {
      mediaUrl: '/omnimux-workflow/media/video-frames/ws/cap_mut_1.png',
      mimeType: 'image/png',
      sizeBytes: 4096,
      width: 720,
      height: 1280,
    },
  });
  const afterSettle = planCanvasInputMutation(committed, { nodePatches: settled.nodePatches });
  assert.equal(afterSettle.status, 'allowed');
  const settledNode = afterSettle.nodes.find((n) => n.id === 'cap_mut_1');
  assert.equal(settledNode?.data.status, 'ready');
  assert.equal(settledNode?.data.executionStatus, 'completed');
  assert.equal(settledNode?.data.executionProgress, undefined);
  assert.equal(settledNode?.data.executionProgressMessage, undefined);
  assert.equal(afterSettle.edges.length, 1);
});

test('group containment inherits parentId and expands group bounds', () => {
  const plan = planVideoFrameCaptureProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 40, y: 40 },
    videoNodeWidth: 350,
    parentGroupId: 'grp_1',
    mode: 'first',
    label: '首帧',
    currentNodes: [
      { id: 'grp_1', type: 'group', width: 420, height: 320, position: { x: 0, y: 0 }, data: { nodeIds: ['vid_1'] } },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 40 }, data: { materialType: 'video' } },
    ],
    createNodeId: () => 'frame_g1',
  });
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.equal(plan.addNodes[0].extent, 'parent');
  assert.equal(plan.nodePatches.length, 1);
  assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  assert.ok(plan.nodePatches[0].data.nodeIds.includes('frame_g1'));
});

test('frameCaptureActivity self-heals only orphaned running frame nodes', () => {
  clearDerivedTaskActivity(VIDEO_FRAME_CAPTURE_ORIGIN);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: VIDEO_FRAME_CAPTURE_ORIGIN, executionStatus: 'running' }, 'f1') === VIDEO_FRAME_CAPTURE_ORIGIN, true);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: 'video_depth', executionStatus: 'running' }, 'f1') === VIDEO_FRAME_CAPTURE_ORIGIN, false);
  registerDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, 'f1');
  assert.equal(isDerivedTaskActive(VIDEO_FRAME_CAPTURE_ORIGIN, 'f1'), true);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: VIDEO_FRAME_CAPTURE_ORIGIN, executionStatus: 'running' }, 'f1') === VIDEO_FRAME_CAPTURE_ORIGIN, false);
  releaseDerivedTask(VIDEO_FRAME_CAPTURE_ORIGIN, 'f1');
  assert.equal(isDerivedTaskActive(VIDEO_FRAME_CAPTURE_ORIGIN, 'f1'), false);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: VIDEO_FRAME_CAPTURE_ORIGIN, executionStatus: 'running' }, 'f1') === VIDEO_FRAME_CAPTURE_ORIGIN, true);
});

test('settlement persists durable project fields and clears stale realPath/offline flags', () => {
  const sha = 'b'.repeat(64);
  const settled = planVideoFrameCaptureSettlement({
    targetNodeId: 'cap_durable_1',
    captureResult: {
      mediaUrl: `/omnimux-workflow/api/workspaces/ws_1/file?rel=artifacts%2Fframe.png&rev=sha256%3A${sha}`,
      previewUrl: `/omnimux-workflow/api/workspaces/ws_1/file?rel=artifacts%2Fframe.png&rev=sha256%3A${sha}`,
      relativePath: 'artifacts/frame.png',
      relPath: 'artifacts/frame.png',
      sha256: sha,
      assetId: 'ast_frame_1',
      mimeType: 'image/png',
      sizeBytes: 2048,
      width: 640,
      height: 360,
    },
  });
  const data = settled.nodePatches[0].data;
  assert.equal(data.relativePath, 'artifacts/frame.png');
  assert.equal(data.relPath, 'artifacts/frame.png');
  assert.equal(data.sha256, sha);
  assert.equal(data.assetId, 'ast_frame_1');
  assert.equal(data.realPath, undefined);
  assert.equal(data.isMissing, false);
  assert.equal(data.isOffline, undefined);
});
