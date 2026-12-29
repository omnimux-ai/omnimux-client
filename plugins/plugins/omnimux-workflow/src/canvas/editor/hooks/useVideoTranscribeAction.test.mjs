import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en } from '../../i18n/domains/videoTools.ts';
import { clearDerivedTaskActivity, isDerivedTaskActive } from '../utils/derivedTaskActivity.ts';
import { VIDEO_TRANSCRIBE_ORIGIN, planVideoTranscribeProvisioning } from '../utils/planVideoTranscribeDownstream.ts';
import { executeVideoTranscribeTask } from '../utils/videoTranscribeRunner.ts';

const enT = (key) => en[key] ?? key;

test('executeVideoTranscribeTask supports SRT/text success, localized English errors, and abort cleanup', async () => {
  clearDerivedTaskActivity();
  const nodes = [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', status: 'ready' } }];
  const edges = [];
  const errors = [];
  const apply = (mutation) => {
    for (const n of mutation.addNodes ?? []) nodes.push(n);
    for (const e of mutation.addEdges ?? []) edges.push(e);
    for (const p of mutation.nodePatches ?? []) {
      const target = nodes.find((n) => n.id === p.nodeId);
      if (target) target.data = { ...target.data, ...p.data };
    }
    return { status: 'allowed' };
  };

  // 1. Success SRT
  const p1 = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'srt',
    label: 'Clip Subtitles',
    currentNodes: nodes,
    currentEdges: edges,
    createNodeId: () => 'tx_1',
  });
  const ok1 = await executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_1',
    videoPath: '/ws/a.mp4',
    format: 'srt',
    nodeLabel: 'Clip Subtitles',
    provision: p1,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === 'ws_1' && nodes.some((n) => n.id === id),
    requestTranscribe: async () => ({
      ok: true,
      body: { data: { text: '1\n00:00:00,000 --> 00:00:01,000\nHello', model: 'whisper-1', language: 'en', duration: 1 } },
    }),
    onError: (m) => errors.push(m),
    undoStep: true,
  });
  assert.equal(ok1, true);
  assert.equal(isDerivedTaskActive(VIDEO_TRANSCRIBE_ORIGIN, 'tx_1'), false);
  const n1 = nodes.find((n) => n.id === 'tx_1');
  assert.equal(n1.data.status, 'ready');
  assert.equal(n1.data.contentFormat, 'srt');
  assert.equal(n1.data.transcribeLanguage, 'en');

  // 2. Error code localized in English (never leaks Chinese backend message)
  const p2 = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'text',
    label: 'Clip Transcript',
    currentNodes: nodes,
    currentEdges: edges,
    createNodeId: () => 'tx_2',
  });
  const ok2 = await executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_1',
    videoPath: '/ws/silent.mp4',
    format: 'text',
    nodeLabel: 'Clip Transcript',
    provision: p2,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === 'ws_1' && nodes.some((n) => n.id === id),
    requestTranscribe: async () => ({
      ok: false,
      body: { error: 'no-audio-stream', code: 'no-audio-stream', message: '源视频不含音轨，无法转为文字' },
    }),
    onError: (m) => errors.push(m),
  });
  assert.equal(ok2, false);
  assert.equal(errors.at(-1), en['videoTranscribe.err.noAudioStream']);
  assert.equal(/[\u4e00-\u9fff]/.test(errors.at(-1)), false);
  const n2 = nodes.find((n) => n.id === 'tx_2');
  assert.equal(n2.data.status, 'failed');
  assert.equal(n2.data.contentFormat, undefined);

  // 3. In-place retry on tx_2 succeeds without duplicating node
  const countBeforeRetry = nodes.length;
  const pRetry = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'text',
    existingNodeId: 'tx_2',
    currentNodes: nodes,
    currentEdges: edges,
  });
  const okRetry = await executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_1',
    videoPath: '/ws/a.mp4',
    format: 'text',
    nodeLabel: 'Clip Transcript',
    provision: pRetry,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === 'ws_1' && nodes.some((n) => n.id === id),
    requestTranscribe: async () => ({
      ok: true,
      body: { data: { text: 'Recovered transcript', model: 'whisper-1' } },
    }),
    onError: (m) => errors.push(m),
  });
  assert.equal(okRetry, true);
  assert.equal(nodes.length, countBeforeRetry);
  assert.equal(nodes.find((n) => n.id === 'tx_2').data.content, 'Recovered transcript');

  // 4. Target deleted mid-flight triggers AbortSignal and does not resurrect card
  let aborted = false;
  let listener = null;
  const p3 = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'srt',
    currentNodes: nodes,
    currentEdges: edges,
    createNodeId: () => 'tx_3',
  });
  const run3 = executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_1',
    videoPath: '/ws/a.mp4',
    format: 'srt',
    nodeLabel: 'Sub',
    provision: p3,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === 'ws_1' && nodes.some((n) => n.id === id),
    subscribeNodes: (fn) => { listener = fn; return () => { listener = null; }; },
    requestTranscribe: async (_ws, _payload, opts) => {
      opts.signal.addEventListener('abort', () => { aborted = true; });
      const idx = nodes.findIndex((n) => n.id === 'tx_3');
      if (idx >= 0) nodes.splice(idx, 1);
      listener?.();
      return { ok: true, body: { data: { text: 'Should not land' } } };
    },
    onError: (m) => errors.push(m),
  });
  const ok3 = await run3;
  assert.equal(ok3, false);
  assert.equal(aborted, true);
  assert.equal(nodes.some((n) => n.id === 'tx_3'), false);
  assert.equal(isDerivedTaskActive(VIDEO_TRANSCRIBE_ORIGIN, 'tx_3'), false);

  // 5. Source video deleted mid-flight still settles derived target cleanly
  const p4 = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'text',
    currentNodes: nodes,
    currentEdges: edges,
    createNodeId: () => 'tx_4',
  });
  const ok4 = await executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_1',
    videoPath: '/ws/a.mp4',
    format: 'text',
    nodeLabel: 'Transcript',
    provision: p4,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === 'ws_1' && nodes.some((n) => n.id === id),
    requestTranscribe: async () => {
      const idx = nodes.findIndex((n) => n.id === 'vid_1');
      if (idx >= 0) nodes.splice(idx, 1);
      return { ok: true, body: { data: { text: 'Still settled' } } };
    },
    onError: (m) => errors.push(m),
  });
  assert.equal(ok4, true);
  assert.equal(nodes.find((n) => n.id === 'tx_4').data.content, 'Still settled');

  // 6. Empty string body.code falls back cleanly to body.error
  const p5 = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_deleted',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'text',
    currentNodes: nodes,
    currentEdges: edges,
    createNodeId: () => 'tx_5',
  });
  const ok5 = await executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_deleted',
    videoPath: '/ws/a.mp4',
    format: 'text',
    nodeLabel: 'Fallback',
    provision: p5,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === 'ws_1' && nodes.some((n) => n.id === id),
    requestTranscribe: async () => ({
      ok: false,
      body: { code: '  ', error: 'quota-exceeded', message: '配额耗尽' },
    }),
    onError: (m) => errors.push(m),
  });
  assert.equal(ok5, false);
  assert.equal(errors.at(-1), en['videoTranscribe.err.quotaExceeded']);

  // 7. Workspace switch mid-flight triggers AbortSignal and skips settlement
  let currentWs = 'ws_1';
  let wsAborted = false;
  let wsListener = null;
  const p6 = planVideoTranscribeProvisioning({
    videoNodeId: 'vid_deleted',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    format: 'srt',
    currentNodes: nodes,
    currentEdges: edges,
    createNodeId: () => 'tx_6',
  });
  const ok6 = await executeVideoTranscribeTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'vid_deleted',
    videoPath: '/ws/a.mp4',
    format: 'srt',
    nodeLabel: 'Switched',
    provision: p6,
    t: enT,
    fallbackError: enT('videoTranscribe.toast.failed'),
    applyCanvasInputMutation: apply,
    isTargetActive: (ws, id) => ws === currentWs && nodes.some((n) => n.id === id),
    subscribeNodes: (fn) => { wsListener = fn; return () => { wsListener = null; }; },
    requestTranscribe: async (_ws, _payload, opts) => {
      opts.signal.addEventListener('abort', () => { wsAborted = true; });
      currentWs = 'ws_2';
      wsListener?.();
      return { ok: true, body: { data: { text: 'Stale ws result' } } };
    },
    onError: (m) => errors.push(m),
  });
  assert.equal(ok6, false);
  assert.equal(wsAborted, true);
  assert.equal(nodes.find((n) => n.id === 'tx_6').data.content, '');
});
