import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearDerivedTaskActivity,
  isDerivedTargetStillActive,
  isDerivedTaskActive,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_REVERSE_PROMPT_ORIGIN,
  planVideoReversePromptProvisioning,
} from '../utils/planVideoReversePromptDownstream.ts';
import { executeVideoReversePromptTask } from '../utils/videoReversePromptRunner.ts';

test('executeVideoReversePromptTask settles when source node is deleted mid-flight and handles malformed styleTags', async () => {
  clearDerivedTaskActivity();
  let currentWorkspace = 'ws_1';
  let nodes = [
    { id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', __workspaceId: 'ws_1' } },
  ];
  const patches = [];
  const errors = [];
  let resolveReq;
  const reqPromise = new Promise((resolve) => { resolveReq = resolve; });

  const provision = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    label: '反推提示词',
    currentNodes: nodes,
    currentEdges: [],
    createNodeId: () => 'rev_1',
  });

  const runPromise = executeVideoReversePromptTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'v1',
    videoPath: 'clip.mp4',
    nodeLabel: '反推提示词',
    locale: 'zh',
    provision,
    fallbackError: '反推失败',
    applyCanvasInputMutation: (m) => {
      if (Array.isArray(m.addNodes)) nodes = [...nodes, ...m.addNodes];
      if (Array.isArray(m.nodePatches)) patches.push(...m.nodePatches);
      return { status: 'allowed' };
    },
    isTargetActive: (wsId, targetId) =>
      isDerivedTargetStillActive({
        workspaceId: wsId,
        targetNodeId: targetId,
        currentWorkspaceId: currentWorkspace,
        currentNodes: nodes,
      }),
    requestReversePrompt: () => reqPromise,
    onError: (msg) => errors.push(msg),
    undoStep: true,
  });

  // Delete source video node mid-flight; derived node stays in ws_1.
  nodes = nodes.filter((n) => n.id !== 'v1');
  resolveReq({
    ok: true,
    body: {
      data: {
        prompt: '海边日落慢推镜头',
        subject: '行人',
        cameraMotion: '缓慢前推',
        lighting: '暖光',
        styleTags: 'not-an-array',
        negativeHints: '',
        model: '  video-m1  ',
      },
    },
  });

  const ok = await runPromise;
  assert.equal(ok, true);
  assert.equal(errors.length, 0);
  assert.equal(patches.at(-1).nodeId, 'rev_1');
  assert.equal(patches.at(-1).data.status, 'ready');
  assert.equal(patches.at(-1).data.reversePromptModel, 'video-m1');
  assert.equal(isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, 'rev_1'), false);
});

test('executeVideoReversePromptTask aborts and skips settlement on workspace switch or derived deletion', async () => {
  for (const scenario of ['workspace-switch', 'target-deleted']) {
    clearDerivedTaskActivity();
    let currentWorkspace = 'ws_1';
    let nodes = [
      { id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', __workspaceId: 'ws_1' } },
    ];
    let listener = null;
    let aborted = false;
    const patches = [];
    let resolveReq;
    const reqPromise = new Promise((resolve) => { resolveReq = resolve; });

    const provision = planVideoReversePromptProvisioning({
      videoNodeId: 'v1',
      videoPosition: { x: 0, y: 0 },
      videoNodeWidth: 350,
      currentNodes: nodes,
      currentEdges: [],
      createNodeId: () => 'rev_abort',
    });

    const runPromise = executeVideoReversePromptTask({
      workspaceId: 'ws_1',
      sourceNodeId: 'v1',
      videoPath: 'clip.mp4',
      nodeLabel: '反推提示词',
      locale: 'zh',
      provision,
      fallbackError: '反推失败',
      applyCanvasInputMutation: (m) => {
        if (Array.isArray(m.addNodes)) nodes = [...nodes, ...m.addNodes];
        if (Array.isArray(m.nodePatches)) patches.push(...m.nodePatches);
        return { status: 'allowed' };
      },
      isTargetActive: (wsId, targetId) =>
        isDerivedTargetStillActive({
          workspaceId: wsId,
          targetNodeId: targetId,
          currentWorkspaceId: currentWorkspace,
          currentNodes: nodes,
        }),
      subscribeNodes: (fn) => {
        listener = fn;
        return () => { listener = null; };
      },
      requestReversePrompt: (_ws, _payload, opts) => {
        opts.signal.addEventListener('abort', () => { aborted = true; });
        return reqPromise;
      },
      onError: () => {},
    });

    if (scenario === 'workspace-switch') currentWorkspace = 'ws_2';
    else nodes = nodes.filter((n) => n.id !== 'rev_abort');
    listener?.();
    assert.equal(aborted, true, `expected abort for ${scenario}`);

    resolveReq({ ok: true, body: { data: { prompt: 'late result' } } });
    const ok = await runPromise;
    assert.equal(ok, false);
    assert.equal(patches.length, 0);
    assert.equal(isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, 'rev_abort'), false);
  }
});

test('executeVideoReversePromptTask rejects cleanly when provision mutation is blocked or throws', async () => {
  clearDerivedTaskActivity();
  let apiCalled = false;
  const errors = [];
  const baseProvision = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    currentNodes: [],
    currentEdges: [],
    createNodeId: () => 'rev_blocked',
  });

  const blocked = await executeVideoReversePromptTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'v1',
    videoPath: 'clip.mp4',
    nodeLabel: '反推提示词',
    locale: 'zh',
    provision: baseProvision,
    fallbackError: '反推失败',
    applyCanvasInputMutation: () => ({ status: 'rejected' }),
    isTargetActive: () => true,
    requestReversePrompt: async () => {
      apiCalled = true;
      return { ok: true, body: { data: { prompt: 'x' } } };
    },
    onError: (msg) => errors.push(msg),
  });
  assert.equal(blocked, false);
  assert.equal(apiCalled, false);
  assert.deepEqual(errors, ['反推失败']);
  assert.equal(isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, 'rev_blocked'), false);

  const patches = [];
  const thrown = await executeVideoReversePromptTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'v1',
    videoPath: 'clip.mp4',
    nodeLabel: '反推提示词',
    locale: 'zh',
    provision: baseProvision,
    fallbackError: '反推失败',
    applyCanvasInputMutation: (m) => {
      if (m.nodePatches) patches.push(...m.nodePatches);
      throw new Error('boom');
    },
    isTargetActive: () => true,
    requestReversePrompt: async () => ({ ok: true, body: { data: { prompt: 'x' } } }),
    onError: (msg) => errors.push(msg),
  });
  assert.equal(thrown, false);
  assert.equal(patches.length, 0);
  assert.equal(isDerivedTaskActive(VIDEO_REVERSE_PROMPT_ORIGIN, 'rev_blocked'), false);
});
