import assert from 'node:assert/strict';
import test from 'node:test';
import { planCanvasInputMutation } from './canvasInputMutationGateway.ts';
import { prepareExecutionSlotGraph } from './feedSlot/prepareExecutionSlotGraph.ts';
import { resolveVisibleMediaSlotOrdinals } from './slotDisplayOrder.ts';
import { deriveSlotLayout } from './feedSlot/deriveSlotLayout.ts';
import { compileMultimodalPrompt } from '../../workflow/execution/multimodalCompiler.ts';
import { collectAssignedMediaSlotRefs } from '../validation/promptTemplate.ts';
import { orderMediaSlotItemsForDisplay } from './slotDisplayOrder.ts';

const catalog = {
  source: 'omnimux',
  defaults: { image: 'img-gen', video: 'vid-multi' },
  models: [
    {
      id: 'img-gen',
      label: 'img-gen',
      listed: true,
      operations: [
        {
          id: 'multi_reference',
          label: '多参考生图',
          listed: true,
          output: { type: 'image' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 },
            { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
          ],
        },
      ],
    },
    {
      id: 'vid-multi',
      label: 'vid-multi',
      listed: true,
      operations: [
        {
          id: 'video_multi_ref',
          label: '全能参考',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' }, min: 1, max: 1 },
            { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
            { slot: 'reference_videos', type: 'video', role: 'reference', source: 'upstream_edge', min: 0, max: 2 },
            { slot: 'reference_audios', type: 'audio', role: 'reference', source: 'upstream_edge', min: 0, max: 2 },
          ],
        },
        {
          id: 'first_last_frame',
          label: '首尾帧',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', valueSources: ['local_field'], min: 0, max: 1 },
            { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
            { slot: 'last_frame', type: 'image', role: 'last_frame', source: 'upstream_edge', min: 1, max: 1 },
          ],
        },
        {
          id: 'digital_human',
          label: '数字人',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'character', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
            { slot: 'driving_audio', type: 'audio', role: 'audio_track', source: 'upstream_edge', min: 1, max: 1 },
          ],
        },
      ],
    },
    {
      id: 'muse-ordered',
      label: 'muse-ordered',
      listed: true,
      operations: [
        {
          id: 'video_multi_ref',
          label: '多图有序',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 },
            { slot: 'reference_images', type: 'image', role: 'reference', firstItemRole: 'first_frame', source: 'upstream_edge', min: 2, max: 4 },
          ],
        },
      ],
    },
  ],
};

function makeMediaNode(id, materialType, label, extra = {}) {
  const ext = materialType === 'video' ? 'mp4' : materialType === 'audio' ? 'wav' : 'png';
  const mimeType = materialType === 'video' ? 'video/mp4' : materialType === 'audio' ? 'audio/wav' : 'image/png';
  return {
    id,
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      label,
      materialType,
      nodeKind: 'import',
      status: 'ready',
      mediaUrl: `https://example.test/${id}.${ext}`,
      mimeType,
      ...extra,
    },
  };
}

function makeTarget(id, materialType, model, operation, prompt = '') {
  return {
    id,
    type: 'material',
    position: { x: 400, y: 0 },
    data: {
      materialType,
      nodeKind: 'generate',
      selectedTool: materialType === 'image' ? 'image-to-image' : 'video-generation',
      inputBindingVersion: 1,
      autoOperationId: null,
      params: { model, operation },
      prompt,
    },
  };
}

test('same-slot strip swap reorders bindings, updates @ref ordinals, and matches execution snapshot + compiler', () => {
  const img1 = makeMediaNode('img-1', 'image', 'a.png');
  const img2 = makeMediaNode('img-2', 'image', 'b.png');
  const img3 = makeMediaNode('img-3', 'image', 'c.png');
  const target = makeTarget(
    'gen-1',
    'image',
    'img-gen',
    'multi_reference',
    '以 @ref[img-1:0:a.png] 为底，融合 @ref[img-2:1:b.png] 和 @ref[img-3:2:c.png]',
  );

  const connected = planCanvasInputMutation(
    { nodes: [img1, img2, img3, target], edges: [] },
    {
      addEdges: [
        { id: 'e1', source: 'img-1', target: 'gen-1' },
        { id: 'e2', source: 'img-2', target: 'gen-1' },
        { id: 'e3', source: 'img-3', target: 'gen-1' },
      ],
    },
    { catalog },
  );
  assert.equal(connected.status, 'allowed');

  const swapped = planCanvasInputMutation(
    { nodes: connected.nodes, edges: connected.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-1',
        sourceSlot: 'reference_images',
        sourceEdgeId: 'e1',
        targetSlot: 'reference_images',
        targetEdgeId: 'e3',
      },
    },
    { catalog },
  );
  assert.equal(swapped.status, 'allowed', swapped.reasonCode);

  const reloaded = JSON.parse(JSON.stringify({ nodes: swapped.nodes, edges: swapped.edges }));
  const nodeAfter = reloaded.nodes.find((n) => n.id === 'gen-1');
  assert.equal(
    nodeAfter.data.prompt,
    '以 @ref[img-1:2:a.png] 为底，融合 @ref[img-2:1:b.png] 和 @ref[img-3:0:c.png]',
  );
  assert.deepEqual(
    nodeAfter.data.slotBindings.reference_images.map((o) => o.edgeId),
    ['e3', 'e2', 'e1'],
  );

  const prepared = prepareExecutionSlotGraph(reloaded.nodes, reloaded.edges, catalog);
  const snapshot = prepared.runSnapshots.get('gen-1');
  assert.ok(snapshot);
  assert.deepEqual(
    snapshot.assigned.map((item) => item.edgeId),
    ['e3', 'e2', 'e1'],
  );

  const layout = deriveSlotLayout(catalog, 'img-gen', 'multi_reference');
  const assignedRefs = collectAssignedMediaSlotRefs(
    orderMediaSlotItemsForDisplay(
      layout,
      snapshot.assigned.map((item) => ({
        type: item.type,
        targetSlot: item.targetSlot,
        edgeId: item.edgeId,
        sourceNodeId: item.sourceNodeId,
        pathOrUrl: item.url,
      })),
      (ref) => ({ slot: ref.targetSlot, edgeId: ref.edgeId, sourceNodeId: ref.sourceNodeId, mediaType: ref.type }),
      { explicitEdgeOrder: nodeAfter.data.slotDisplayOrder },
    ),
  );
  const compiled = compileMultimodalPrompt({
    rawPrompt: nodeAfter.data.prompt,
    assignedReferences: assignedRefs,
    upstreamOutputs: new Map([
      ['img-1', { mediaUrl: img1.data.mediaUrl }],
      ['img-2', { mediaUrl: img2.data.mediaUrl }],
      ['img-3', { mediaUrl: img3.data.mediaUrl }],
    ]),
    modelContract: { supportsInterleaved: true },
  });
  assert.equal(compiled.cleanedPrompt, '以 图片 3 为底，融合 图片 2 和 图片 1');
});

test('cross-modality strip swap persists slotDisplayOrder, updates ordinals/@ref, appends new edges, and prunes removed edges', () => {
  const img1 = makeMediaNode('img-1', 'image', 'hero.png');
  const vid1 = makeMediaNode('vid-1', 'video', 'cam.mp4');
  const aud1 = makeMediaNode('aud-1', 'audio', 'bgm.wav');
  const vid2 = makeMediaNode('vid-2', 'video', 'cut.mp4');
  const target = makeTarget(
    'gen-v',
    'video',
    'vid-multi',
    'video_multi_ref',
    '图 @ref[img-1:0:hero.png]，镜 @ref[vid-1:1:cam.mp4]，音 @ref[aud-1:2:bgm.wav]',
  );

  const connected = planCanvasInputMutation(
    { nodes: [img1, vid1, aud1, vid2, target], edges: [] },
    {
      addEdges: [
        { id: 'e-img1', source: 'img-1', target: 'gen-v' },
        { id: 'e-vid1', source: 'vid-1', target: 'gen-v' },
        { id: 'e-aud1', source: 'aud-1', target: 'gen-v' },
      ],
    },
    { catalog },
  );
  assert.equal(connected.status, 'allowed');

  const swapped = planCanvasInputMutation(
    { nodes: connected.nodes, edges: connected.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-v',
        sourceSlot: 'reference_videos',
        sourceEdgeId: 'e-vid1',
        targetSlot: 'reference_images',
        targetEdgeId: 'e-img1',
      },
    },
    { catalog },
  );
  assert.equal(swapped.status, 'allowed', swapped.reasonCode);
  const nodeSwapped = swapped.nodes.find((n) => n.id === 'gen-v');
  assert.deepEqual(nodeSwapped.data.slotDisplayOrder, ['e-vid1', 'e-img1', 'e-aud1']);
  assert.equal(
    nodeSwapped.data.prompt,
    '图 @ref[img-1:1:hero.png]，镜 @ref[vid-1:0:cam.mp4]，音 @ref[aud-1:2:bgm.wav]',
  );

  const layout = deriveSlotLayout(catalog, 'vid-multi', 'video_multi_ref');
  const ordinals = resolveVisibleMediaSlotOrdinals({
    layout,
    bindings: nodeSwapped.data.slotBindings,
    explicitEdgeOrder: nodeSwapped.data.slotDisplayOrder,
    upstreams: [
      { edgeId: 'e-img1', nodeId: 'img-1', materialType: 'image' },
      { edgeId: 'e-vid1', nodeId: 'vid-1', materialType: 'video' },
      { edgeId: 'e-aud1', nodeId: 'aud-1', materialType: 'audio' },
    ],
  }).entries;
  assert.deepEqual(
    ordinals.map((e) => [e.sourceNodeId, e.mediaType, e.displayNumber]),
    [['vid-1', 'video', 1], ['img-1', 'image', 2], ['aud-1', 'audio', 3]],
  );

  // Connecting a new edge appends it after the explicit display order.
  const added = planCanvasInputMutation(
    { nodes: swapped.nodes, edges: swapped.edges },
    { addEdges: [{ id: 'e-vid2', source: 'vid-2', target: 'gen-v' }] },
    { catalog },
  );
  assert.equal(added.status, 'allowed');
  const nodeAdded = added.nodes.find((n) => n.id === 'gen-v');
  assert.deepEqual(nodeAdded.data.slotDisplayOrder, ['e-vid1', 'e-img1', 'e-aud1']);
  const preparedAdded = prepareExecutionSlotGraph(added.nodes, added.edges, catalog);
  assert.deepEqual(
    preparedAdded.runSnapshots.get('gen-v').assigned.map((a) => a.edgeId),
    ['e-vid1', 'e-img1', 'e-aud1', 'e-vid2'],
  );

  // Same-slot swap within videos also swaps their positions inside slotDisplayOrder.
  const swappedSameSlot = planCanvasInputMutation(
    { nodes: added.nodes, edges: added.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-v',
        sourceSlot: 'reference_videos',
        sourceEdgeId: 'e-vid1',
        targetSlot: 'reference_videos',
        targetEdgeId: 'e-vid2',
      },
    },
    { catalog },
  );
  assert.equal(swappedSameSlot.status, 'allowed', swappedSameSlot.reasonCode);
  assert.deepEqual(
    swappedSameSlot.nodes.find((n) => n.id === 'gen-v').data.slotDisplayOrder,
    ['e-vid2', 'e-img1', 'e-aud1', 'e-vid1'],
  );

  // Disconnecting an edge prunes it from slotDisplayOrder cleanly.
  const disconnected = planCanvasInputMutation(
    { nodes: swappedSameSlot.nodes, edges: swappedSameSlot.edges },
    { removeEdgeIds: ['e-vid2'] },
    { catalog },
  );
  assert.equal(disconnected.status, 'allowed');
  assert.deepEqual(
    disconnected.nodes.find((n) => n.id === 'gen-v').data.slotDisplayOrder,
    ['e-img1', 'e-aud1', 'e-vid1'],
  );
});

test('pair preset supports filled↔filled swap and filled→empty move while syncing @ref ordinals', () => {
  const img1 = makeMediaNode('img-1', 'image', 'start.png');
  const img2 = makeMediaNode('img-2', 'image', 'end.png');
  const target = makeTarget(
    'gen-pair',
    'video',
    'vid-multi',
    'first_last_frame',
    '从 @ref[img-1:0:start.png] 过渡到 @ref[img-2:1:end.png]',
  );

  const connectedBoth = planCanvasInputMutation(
    { nodes: [img1, img2, target], edges: [] },
    {
      addEdges: [
        { id: 'e-1', source: 'img-1', target: 'gen-pair' },
        { id: 'e-2', source: 'img-2', target: 'gen-pair' },
      ],
    },
    { catalog },
  );
  assert.equal(connectedBoth.status, 'allowed');

  const swappedPair = planCanvasInputMutation(
    { nodes: connectedBoth.nodes, edges: connectedBoth.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-pair',
        sourceSlot: 'first_frame',
        sourceEdgeId: 'e-1',
        targetSlot: 'last_frame',
        targetEdgeId: 'e-2',
      },
    },
    { catalog },
  );
  assert.equal(swappedPair.status, 'allowed', swappedPair.reasonCode);
  const pairNode = swappedPair.nodes.find((n) => n.id === 'gen-pair');
  assert.equal(pairNode.data.slotBindings.first_frame[0].edgeId, 'e-2');
  assert.equal(pairNode.data.slotBindings.first_frame[0].role, 'first_frame');
  assert.equal(pairNode.data.slotBindings.last_frame[0].edgeId, 'e-1');
  assert.equal(pairNode.data.slotBindings.last_frame[0].role, 'last_frame');
  assert.equal(pairNode.data.prompt, '从 @ref[img-1:1:start.png] 过渡到 @ref[img-2:0:end.png]');

  // Move from filled first_frame into empty last_frame.
  const oneConnected = planCanvasInputMutation(
    { nodes: [img1, target], edges: [] },
    { addEdges: [{ id: 'e-only', source: 'img-1', target: 'gen-pair' }] },
    { catalog },
  );
  const movedToEmpty = planCanvasInputMutation(
    { nodes: oneConnected.nodes, edges: oneConnected.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-pair',
        sourceSlot: 'first_frame',
        sourceEdgeId: 'e-only',
        targetSlot: 'last_frame',
      },
    },
    { catalog },
  );
  assert.equal(movedToEmpty.status, 'allowed', movedToEmpty.reasonCode);
  const movedNode = movedToEmpty.nodes.find((n) => n.id === 'gen-pair');
  assert.deepEqual(movedNode.data.slotBindings.first_frame, []);
  assert.equal(movedNode.data.slotBindings.last_frame[0].edgeId, 'e-only');
  assert.equal(movedNode.data.slotBindings.last_frame[0].role, 'last_frame');
});

test('named preset rejects incompatible cross-type swap, orderedSlotSwap syncs @ref, and pending upstream remains draggable', () => {
  const charImg = makeMediaNode('char-1', 'image', 'char.png');
  const drvAud = makeMediaNode('aud-1', 'audio', 'voice.wav');
  const dhTarget = makeTarget('gen-dh', 'video', 'vid-multi', 'digital_human', '');
  const dhConnected = planCanvasInputMutation(
    { nodes: [charImg, drvAud, dhTarget], edges: [] },
    {
      addEdges: [
        { id: 'e-char', source: 'char-1', target: 'gen-dh' },
        { id: 'e-aud', source: 'aud-1', target: 'gen-dh' },
      ],
    },
    { catalog },
  );
  const badSwap = planCanvasInputMutation(
    { nodes: dhConnected.nodes, edges: dhConnected.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-dh',
        sourceSlot: 'character',
        sourceEdgeId: 'e-char',
        targetSlot: 'driving_audio',
        targetEdgeId: 'e-aud',
      },
    },
    { catalog },
  );
  assert.equal(badSwap.status, 'rejected');
  assert.equal(badSwap.reasonCode, 'role_conflict');

  // Legacy orderedSlotSwap button/agent path also updates @ref ordinals.
  const imgA = makeMediaNode('img-a', 'image', 'first.png');
  const imgB = makeMediaNode('img-b', 'image', 'second.png');
  const museTarget = makeTarget(
    'gen-muse',
    'video',
    'muse-ordered',
    'video_multi_ref',
    '首 @ref[img-a:0:first.png] 尾 @ref[img-b:1:second.png]',
  );
  const museConnected = planCanvasInputMutation(
    { nodes: [imgA, imgB, museTarget], edges: [] },
    {
      addEdges: [
        { id: 'ea', source: 'img-a', target: 'gen-muse' },
        { id: 'eb', source: 'img-b', target: 'gen-muse' },
      ],
    },
    { catalog },
  );
  const museSwapped = planCanvasInputMutation(
    { nodes: museConnected.nodes, edges: museConnected.edges },
    { orderedSlotSwap: { targetNodeId: 'gen-muse', slot: 'reference_images', firstEdgeId: 'ea', secondEdgeId: 'eb' } },
    { catalog },
  );
  assert.equal(museSwapped.status, 'allowed', museSwapped.reasonCode);
  assert.equal(
    museSwapped.nodes.find((n) => n.id === 'gen-muse').data.prompt,
    '首 @ref[img-a:1:first.png] 尾 @ref[img-b:0:second.png]',
  );

  // Pending (waiting) upstream stays swappable and updates @ref ordinals.
  const waitingImg = {
    id: 'img-wait',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { label: 'pending.png', materialType: 'image', nodeKind: 'generate', status: 'generating' },
  };
  const readyImg = makeMediaNode('img-ready', 'image', 'ready.png');
  const waitTarget = makeTarget(
    'gen-wait',
    'image',
    'img-gen',
    'multi_reference',
    'A @ref[img-ready:0:ready.png] B @ref[img-wait:1:pending.png]',
  );
  const waitConnected = planCanvasInputMutation(
    { nodes: [readyImg, waitingImg, waitTarget], edges: [] },
    {
      addEdges: [
        { id: 'e-ready', source: 'img-ready', target: 'gen-wait' },
        { id: 'e-wait', source: 'img-wait', target: 'gen-wait', data: { targetSlot: 'reference_images', role: 'reference' } },
      ],
    },
    { catalog },
  );
  const waitSwapped = planCanvasInputMutation(
    { nodes: waitConnected.nodes, edges: waitConnected.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-wait',
        sourceSlot: 'reference_images',
        sourceEdgeId: 'e-ready',
        targetSlot: 'reference_images',
        targetEdgeId: 'e-wait',
      },
    },
    { catalog },
  );
  assert.equal(waitSwapped.status, 'allowed', waitSwapped.reasonCode);
  assert.equal(
    waitSwapped.nodes.find((n) => n.id === 'gen-wait').data.prompt,
    'A @ref[img-ready:1:ready.png] B @ref[img-wait:0:pending.png]',
  );
});

test('strip cross-modality reorder preserves prompt/composition card across consecutive swaps and keeps sentinel refs intact', () => {
  const txtNode = {
    id: 'txt-1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { label: '说明.txt', materialType: 'text', nodeKind: 'import', selectedTool: 'import', status: 'ready', content: '风格说明' },
  };
  const imgA = makeMediaNode('img-a', 'image', 'a.png');
  const vid1 = makeMediaNode('vid-1', 'video', 'v.mp4');
  const target = makeTarget(
    'gen-txt',
    'video',
    'vid-multi',
    'video_multi_ref',
    '文 @ref[txt-1:-1:说明.txt] 节点 @ref[img-a:-2:a.png] 图 @ref[img-a:0:a.png] 视 @ref[vid-1:1:v.mp4]',
  );
  const connected = planCanvasInputMutation(
    { nodes: [txtNode, imgA, vid1, target], edges: [] },
    {
      addEdges: [
        { id: 'e-img', source: 'img-a', target: 'gen-txt' },
        { id: 'e-vid', source: 'vid-1', target: 'gen-txt' },
        { id: 'e-txt', source: 'txt-1', target: 'gen-txt' },
      ],
    },
    { catalog },
  );
  assert.equal(connected.status, 'allowed', connected.reasonCode);

  // First swap: drag prompt/composition text edge onto image edge (slot 0).
  const swap1 = planCanvasInputMutation(
    { nodes: connected.nodes, edges: connected.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-txt',
        sourceSlot: 'prompt',
        sourceEdgeId: 'e-txt',
        targetSlot: 'reference_images',
        targetEdgeId: 'e-img',
      },
    },
    { catalog },
  );
  assert.equal(swap1.status, 'allowed', swap1.reasonCode);
  const after1 = swap1.nodes.find((n) => n.id === 'gen-txt').data;
  assert.deepEqual(after1.slotDisplayOrder, ['e-txt', 'e-vid', 'e-img']);
  // Sentinel -1 and -2 refs stay untouched while numbered refs update to live media ordinals.
  assert.match(after1.prompt, /@ref\[txt-1:-1:说明\.txt\]/);
  assert.match(after1.prompt, /@ref\[img-a:-2:a\.png\]/);

  // Second swap: swap e-vid (index 1) and e-img (index 2); e-txt must stay pinned at index 0.
  const swap2 = planCanvasInputMutation(
    { nodes: swap1.nodes, edges: swap1.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-txt',
        sourceSlot: 'reference_videos',
        sourceEdgeId: 'e-vid',
        targetSlot: 'reference_images',
        targetEdgeId: 'e-img',
      },
    },
    { catalog },
  );
  assert.equal(swap2.status, 'allowed', swap2.reasonCode);
  const after2 = swap2.nodes.find((n) => n.id === 'gen-txt').data;
  assert.deepEqual(after2.slotDisplayOrder, ['e-txt', 'e-img', 'e-vid']);
  assert.match(after2.prompt, /@ref\[txt-1:-1:说明\.txt\]/);
  assert.match(after2.prompt, /@ref\[img-a:-2:a\.png\]/);
  assert.notEqual(after2.compat?.fingerprint, after1.compat?.fingerprint, 'compat fingerprint must update after reorder/prompt sync');

  // Third swap: drag e-txt from index 0 to index 1 (swap with e-img).
  const swap3 = planCanvasInputMutation(
    { nodes: swap2.nodes, edges: swap2.edges },
    {
      slotSwap: {
        targetNodeId: 'gen-txt',
        sourceSlot: 'prompt',
        sourceEdgeId: 'e-txt',
        targetSlot: 'reference_images',
        targetEdgeId: 'e-img',
      },
    },
    { catalog },
  );
  assert.equal(swap3.status, 'allowed', swap3.reasonCode);
  assert.deepEqual(swap3.nodes.find((n) => n.id === 'gen-txt').data.slotDisplayOrder, ['e-img', 'e-txt', 'e-vid']);
});
