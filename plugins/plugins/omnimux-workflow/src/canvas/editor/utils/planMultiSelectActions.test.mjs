import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planBatchConversationPayloads,
  planMultiSelectFanInMutation,
  planQuickConnectEdges,
  planQuickLipSync,
  planQuickMergeVideos,
  planQuickCompareVideos,
  planQuickSlideshow,
  listCanvasLocalAudioCandidates,
  planQuickSendToClip,
  resolveMultiSelectFanInOptions,
} from './planMultiSelectActions.ts';

function materialNode(id, materialType, x, y, extraData = {}) {
  return {
    id,
    type: 'material',
    position: { x, y },
    data: {
      materialType,
      nodeKind: 'generate',
      label: id,
      ...extraData,
    },
  };
}

test('resolveMultiSelectFanInOptions: disables audio clone when selection includes images', () => {
  const textNode = materialNode('t1', 'text', 0, 0, { content: 'brief' });
  const imgNode = materialNode('i1', 'image', 0, 300, { mediaUrl: 'https://example.com/a.png' });

  const options = resolveMultiSelectFanInOptions([textNode, imgNode]);
  const byKind = new Map(options.map((o) => [o.kind, o]));

  assert.equal(byKind.get('text').disabled, false);
  assert.equal(byKind.get('image').disabled, false);
  assert.equal(byKind.get('video').disabled, false);
  assert.equal(byKind.get('video_composition').disabled, false);
  assert.equal(byKind.get('audio').disabled, true, 'image cannot feed into audio generation');
});

test('planMultiSelectFanInMutation: creates downstream node and wires all selected nodes out->in', () => {
  const n1 = materialNode('t1', 'text', 100, 100, { content: 'script' });
  const n2 = materialNode('i1', 'image', 100, 460, { mediaUrl: 'https://example.com/a.png' });

  const plan = planMultiSelectFanInMutation({ selectedNodes: [n2, n1], targetKind: 'video' });
  assert.ok(plan);
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].type, 'material');
  assert.equal(plan.addNodes[0].data.materialType, 'video');
  assert.deepEqual(
    plan.addEdges.map((e) => `${e.source}->${e.target}`),
    [`t1->${plan.newNodeId}`, `i1->${plan.newNodeId}`],
  );
});

test('planQuickSendToClip: rejects text-only selection and wires compatible media selection', () => {
  const t1 = materialNode('t1', 'text', 0, 0, { content: 'a' });
  const t2 = materialNode('t2', 'text', 0, 200, { content: 'b' });
  const denied = planQuickSendToClip([t1, t2]);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'need-media');

  const v1 = materialNode('v1', 'video', 0, 400, { mediaUrl: 'https://example.com/v.mp4' });
  const okPlan = planQuickSendToClip([t1, v1]);
  assert.equal(okPlan.ok, true);
  assert.equal(okPlan.addNodes[0].type, 'video_composition');
  assert.equal(okPlan.wiredCount, 2);
});

test('planBatchConversationPayloads: filters out empty unready nodes and emits valid payloads', () => {
  const readyText = materialNode('t1', 'text', 0, 0, { content: 'ready copy' });
  const emptyImg = materialNode('i-empty', 'image', 0, 200);
  const readyImg = materialNode('i-ok', 'image', 0, 400, {
    nodeKind: 'import',
    previewUrl: 'https://example.com/img.png',
    relativePath: 'assets/images/img.png',
  });

  const { payloads, skippedCount } = planBatchConversationPayloads([readyText, emptyImg, readyImg]);
  assert.equal(skippedCount, 1);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].entityId, 't1');
  assert.equal(payloads[0].metadata?.textPreview, 'ready copy');
  assert.equal(payloads[0].metadata?.summary, undefined);
  assert.equal(payloads[1].entityId, 'i-ok');

  const multiMedia = planBatchConversationPayloads([
    materialNode('v-rel', 'video', 0, 600, {
      realPath: '/tmp/shot.mp4',
      previewUrl: '/api/local-file?path=%2Ftmp%2Fshot.mp4',
      duration: 12,
      prompt: '推近特写',
    }),
  ]);
  assert.equal(multiMedia.payloads[0].relativePath, '/tmp/shot.mp4');
  assert.equal(multiMedia.payloads[0].previewUrl, '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fshot.mp4');
  assert.equal(multiMedia.payloads[0].duration, '0:12');
  assert.equal(multiMedia.payloads[0].metadata?.prompt, '推近特写');
});

test('planQuickConnectEdges: supports smart fan-in and left-to-right chain without duplicates', () => {
  const s1 = materialNode('t1', 'text', 100, 100, { content: 'a' });
  const s2 = materialNode('i1', 'image', 100, 400, { mediaUrl: 'x.png' });
  const sink = materialNode('v1', 'video', 600, 250);

  const fanIn = planQuickConnectEdges([sink, s2, s1], [s1, s2, sink], []);
  assert.deepEqual(
    fanIn.addEdges.map((e) => `${e.source}->${e.target}`),
    ['t1->v1', 'i1->v1'],
  );

  // Already connected edge should be rejected cleanly
  const dup = planQuickConnectEdges(
    [s1, sink],
    [s1, sink],
    [{ id: 'e1', source: 't1', target: 'v1' }],
  );
  assert.equal(dup.addEdges.length, 0);
  assert.equal(dup.rejectedCount, 1);
});

test('planQuickMergeVideos: filters ready local videos, sorts deterministically, and tracks common group', () => {
  const v1 = materialNode('v1', 'video', 0, 0, { realPath: '/ws/a.mp4', status: 'ready', duration: 2 });
  const v2 = materialNode('v2', 'video', 0, 300, { relativePath: 'b.mp4', status: 'completed', duration: 3 });
  const vRemote = materialNode('v3', 'video', 0, 600, { mediaUrl: 'https://cdn.example.com/c.mp4', status: 'ready' });
  const vGenerating = materialNode('v4', 'video', 0, 900, { realPath: '/ws/d.mp4', status: 'generating' });
  const vMissing = materialNode('v5', 'video', 0, 1200, { realPath: '/ws/e.mp4', status: 'ready', isMissing: true });
  const img = materialNode('i1', 'image', 0, 0, { realPath: '/ws/i.png', status: 'ready' });

  const notEnough = planQuickMergeVideos([v1, img]);
  assert.equal(notEnough.ok, false);
  assert.equal(notEnough.reason, 'need-two-videos');

  const notReady = planQuickMergeVideos([v1, vRemote, vGenerating, vMissing]);
  assert.equal(notReady.ok, false);
  assert.equal(notReady.reason, 'need-two-ready-local-videos');
  assert.equal(notReady.videoCount, 4);
  assert.equal(notReady.readyCount, 1);

  const groupedA = { ...v1, parentId: 'grp_1' };
  const groupedB = { ...v2, parentId: 'grp_1' };
  const ok = planQuickMergeVideos([groupedB, groupedA, vRemote]);
  assert.equal(ok.ok, true);
  assert.equal(ok.videoCount, 3);
  assert.equal(ok.skippedCount, 1);
  assert.equal(ok.commonParentGroupId, 'grp_1');
  assert.deepEqual(ok.readyClips.map((c) => c.nodeId), ['v1', 'v2']);
});

test('planQuickSlideshow: shows for 2+ images without videos, requires 2 ready local, and preselects audio', () => {
  const i1 = materialNode('i1', 'image', 0, 0, { realPath: '/ws/1.png', status: 'ready', parentId: undefined });
  const i2 = materialNode('i2', 'image', 0, 200, { relativePath: '2.png', status: 'completed' });
  const iRemote = materialNode('i3', 'image', 0, 400, { mediaUrl: 'https://cdn.example.com/3.png', status: 'ready' });
  const v1 = materialNode('v1', 'video', 0, 0, { realPath: '/ws/v.mp4', status: 'ready' });
  const a1 = materialNode('a1', 'audio', 0, 500, { audioPath: '/ws/bgm.wav', status: 'ready', duration: 9 });
  const aRemote = materialNode('a2', 'audio', 0, 700, { mediaUrl: 'https://cdn.example.com/bgm.mp3', status: 'ready' });

  assert.equal(planQuickSlideshow([i1, a1]).show, false);
  assert.equal(planQuickSlideshow([i1, i2, v1]).show, false);

  const notReady = planQuickSlideshow([i1, iRemote]);
  assert.equal(notReady.show, true);
  assert.equal(notReady.ok, false);
  assert.equal(notReady.reason, 'need-two-ready-local-images');

  const ok = planQuickSlideshow([{ ...i2, parentId: 'g1' }, { ...i1, parentId: 'g1' }, a1]);
  assert.equal(ok.show, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.commonParentGroupId, 'g1');
  assert.deepEqual(ok.readyImages.map((x) => x.nodeId), ['i1', 'i2']);
  assert.equal(ok.preselectedAudio?.nodeId, 'a1');

  assert.deepEqual(listCanvasLocalAudioCandidates([a1, aRemote]).map((a) => a.nodeId), ['a1']);
});

test('planQuickLipSync: matches exact ready 1 image + 1 audio pair', () => {
  const img = materialNode('i1', 'image', 0, 0, { previewUrl: '/p.png', status: 'ready' });
  const aud = materialNode('a1', 'audio', 0, 200, { audioPath: '/a.wav', status: 'ready', duration: 6.2 });
  const emptyAud = materialNode('a2', 'audio', 0, 200, { status: 'empty' });
  const vid = materialNode('v1', 'video', 0, 300, { mediaUrl: '/v.mp4', status: 'ready' });

  assert.equal(planQuickLipSync([img, vid]).isPair, false);
  assert.equal(planQuickLipSync([img, aud, vid]).isPair, false);
  const notReady = planQuickLipSync([img, emptyAud]);
  assert.equal(notReady.isPair, true);
  assert.equal(notReady.ok, false);
  const ready = planQuickLipSync([img, aud]);
  assert.equal(ready.ok, true);
  assert.equal(ready.image.nodeId, 'i1');
  assert.equal(ready.audio.nodeId, 'a1');
  assert.equal(ready.audio.durationSeconds, 6.2);
});

test('planQuickCompareVideos: matches exact 2 video nodes and requires both ready local', () => {
  const v1 = materialNode('v1', 'video', 0, 0, { realPath: '/ws/a.mp4', status: 'ready', duration: 3 });
  const v2 = materialNode('v2', 'video', 0, 300, { relativePath: 'b.mp4', status: 'completed', duration: 4 });
  const v3 = materialNode('v3', 'video', 0, 600, { realPath: '/ws/c.mp4', status: 'ready' });
  const vRemote = materialNode('v4', 'video', 0, 600, { mediaUrl: 'https://cdn.example.com/d.mp4', status: 'ready' });
  const img = materialNode('i1', 'image', 0, 0, { realPath: '/ws/i.png', status: 'ready' });

  assert.equal(planQuickCompareVideos([v1, img]).isPair, false);
  assert.equal(planQuickCompareVideos([v1, v2, v3]).isPair, false);

  const remotePair = planQuickCompareVideos([v1, vRemote]);
  assert.equal(remotePair.isPair, true);
  assert.equal(remotePair.ok, false);
  assert.equal(remotePair.reason, 'need-two-ready-local-videos');

  const ok = planQuickCompareVideos([{ ...v2, parentId: 'grp_x' }, { ...v1, parentId: 'grp_x' }]);
  assert.equal(ok.isPair, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.commonParentGroupId, 'grp_x');
  assert.deepEqual(ok.readyClips.map((c) => c.nodeId), ['v1', 'v2']);
});
