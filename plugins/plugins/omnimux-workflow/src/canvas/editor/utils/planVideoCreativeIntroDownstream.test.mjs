import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_CREATIVE_INTRO_FRAME_ORIGIN,
  VIDEO_CREATIVE_INTRO_MOTION_ORIGIN,
  VIDEO_CREATIVE_INTRO_POSTER_ORIGIN,
  planCreativeIntroChain,
} from './planVideoCreativeIntroDownstream.ts';
import {
  planCanvasInputMutation,
  validateCanvasInputSelection,
} from '../../../shared/graph/canvasInputMutationGateway.ts';

const IMG_MODEL = {
  modelId: 'img-edit-live',
  label: 'Img Edit',
  operationId: 'image_to_image',
  maxReferences: 2,
  aspectRatioOptions: [{ value: '16:9', label: '16:9' }, { value: '1:1', label: '1:1' }],
  resolutionOptions: [],
};

const VID_MODEL = {
  modelId: 'vid-i2v-live',
  label: 'Vid I2V',
  operationId: 'first_frame',
  routing: { mode: 'gateway', groupId: 'line-v' },
  maxImageRefs: 1,
  maxVideoRefs: 0,
  aspectRatioOptions: [],
  durationOptions: [],
  resolutionOptions: [],
  defaultParams: { duration: 5 },
};

test('planCreativeIntroChain builds 2-node and 3-node unsubmitted chains with group expansion', () => {
  const nodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
    { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
  ];

  const two = planCreativeIntroChain({
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    frame: { imagePath: 'f.png', mediaUrl: '/f.png', previewUrl: '/f.png', width: 1920, height: 1080 },
    frameLabel: '帧',
    posterLabel: '海报',
    motionLabel: '动效',
    imagePrompt: '标题海报',
    motionPrompt: '片头动效',
    imageModel: IMG_MODEL,
    videoModel: VID_MODEL,
    includeMotionVideo: false,
    currentNodes: nodes,
    createIds: () => ({ frameId: 'f1', posterId: 'p1', motionId: 'm1' }),
  });

  assert.equal(two.addNodes.length, 2);
  assert.equal(two.addEdges.length, 2);
  assert.equal(two.addNodes[0].data.origin, VIDEO_CREATIVE_INTRO_FRAME_ORIGIN);
  assert.equal(two.addNodes[0].data.status, 'ready');
  assert.equal(two.addNodes[1].data.origin, VIDEO_CREATIVE_INTRO_POSTER_ORIGIN);
  assert.equal(two.addNodes[1].data.status, 'empty');
  assert.equal(two.addNodes[1].selected, true);
  assert.equal(two.addNodes[1].data.params.aspectRatio, '16:9');
  assert.equal(two.motionNodeId, undefined);
  assert.ok(two.nodePatches.length >= 1);

  const three = planCreativeIntroChain({
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    frame: { imagePath: 'f.png', mediaUrl: '/f.png', previewUrl: '/f.png' },
    frameLabel: '帧',
    posterLabel: '海报',
    motionLabel: '动效',
    imagePrompt: '标题海报',
    motionPrompt: '片头动效',
    imageModel: { ...IMG_MODEL, aspectRatioOptions: [] },
    videoModel: VID_MODEL,
    includeMotionVideo: true,
    currentNodes: nodes,
    createIds: () => ({ frameId: 'f2', posterId: 'p2', motionId: 'm2' }),
  });

  assert.equal(three.addNodes.length, 3);
  assert.equal(three.addEdges.length, 3);
  assert.deepEqual(three.addEdges.map((e) => [e.source, e.target]), [['vid_1', 'f2'], ['f2', 'p2'], ['p2', 'm2']]);
  assert.equal(three.addNodes[0].data.realPath, undefined);
  assert.equal(three.addNodes[0].data.selectedTool, 'import');
  assert.equal(three.addNodes[0].data.tool, 'import');
  assert.equal(three.addNodes[1].data.inputBindingVersion, 1);
  assert.equal(three.addNodes[1].data.params.aspectRatio, undefined);
  assert.equal(three.addNodes[2].data.inputBindingVersion, 1);
  assert.equal(three.addNodes[2].data.origin, VIDEO_CREATIVE_INTRO_MOTION_ORIGIN);
  assert.equal(three.addNodes[2].data.status, 'empty');
  assert.equal(three.addNodes[2].data.params.operation, 'first_frame');

  const noVideoModel = planCreativeIntroChain({
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    frame: {
      mediaUrl: '/f.png',
      previewUrl: '/f.png',
      relativePath: 'assets/derived/f.png',
      sha256: 'abc123',
      assetId: 'asset_1',
      mimeType: 'image/png',
      sizeBytes: 2048,
    },
    frameLabel: '帧',
    posterLabel: '海报',
    motionLabel: '动效',
    imagePrompt: '标题海报',
    motionPrompt: '片头动效',
    imageModel: IMG_MODEL,
    videoModel: null,
    includeMotionVideo: true,
    currentNodes: nodes,
    createIds: () => ({ frameId: 'f3', posterId: 'p3', motionId: 'm3' }),
  });
  assert.equal(noVideoModel.addNodes.length, 2);
  assert.equal(noVideoModel.motionNodeId, undefined);
  assert.equal(noVideoModel.addNodes[0].data.realPath, undefined);
  assert.equal(noVideoModel.addNodes[0].data.relativePath, 'assets/derived/f.png');
  assert.equal(noVideoModel.addNodes[0].data.relPath, 'assets/derived/f.png');
  assert.equal(noVideoModel.addNodes[0].data.sha256, 'abc123');
  assert.equal(noVideoModel.addNodes[0].data.assetId, 'asset_1');
  assert.equal(noVideoModel.addNodes[0].data.mimeType, 'image/png');
  assert.equal(noVideoModel.addNodes[0].data.sizeBytes, 2048);
  assert.equal(noVideoModel.addNodes[0].data.mediaAssets[0].url, '/f.png');
  assert.equal(noVideoModel.addNodes[0].data.mediaAssets[0].sha256, 'abc123');
});

test('planCreativeIntroChain passes real planCanvasInputMutation and validateCanvasInputSelection', () => {
  const catalog = {
    source: 'omnimux',
    fingerprint: 'fp-intro-test',
    defaults: { image: 'img-edit-live', video: 'vid-i2v-live' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'img-edit-live',
        label: 'Img Edit',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [
              { slot: 'ref', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 2 },
            ],
            parameters: {
              aspectRatio: { options: [{ value: '16:9', label: '16:9' }] },
            },
          },
        ],
      },
      {
        id: 'vid-i2v-live',
        label: 'Vid I2V',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'first_frame',
            listed: true,
            output: { type: 'video' },
            inputs: [
              { slot: 'first', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
            ],
            parameters: {},
          },
        ],
      },
    ],
  };

  const baseNodes = [
    {
      id: 'vid_1',
      type: 'material',
      position: { x: 20, y: 20 },
      width: 350,
      data: { materialType: 'video', nodeKind: 'import', selectedTool: 'import', status: 'ready', mediaUrl: '/v.mp4' },
    },
  ];
  const plan = planCreativeIntroChain({
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    frame: {
      mediaUrl: '/omnimux-workflow/api/workspaces/ws_1/project-file?path=assets/derived/f.png',
      previewUrl: '/omnimux-workflow/api/workspaces/ws_1/project-file?path=assets/derived/f.png',
      relativePath: 'assets/derived/f.png',
      mimeType: 'image/png',
      width: 1920,
      height: 1080,
    },
    frameLabel: '帧',
    posterLabel: '海报',
    motionLabel: '动效',
    imagePrompt: '标题海报',
    motionPrompt: '片头动效',
    imageModel: IMG_MODEL,
    videoModel: { ...VID_MODEL, routing: undefined },
    includeMotionVideo: true,
    currentNodes: baseNodes,
    createIds: () => ({ frameId: 'f_live', posterId: 'p_live', motionId: 'm_live' }),
  });

  const mutated = planCanvasInputMutation(
    { nodes: baseNodes, edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
    { catalog },
  );
  assert.equal(mutated.status, 'allowed', `expected allowed, got ${JSON.stringify(mutated)}`);

  const posterVerdict = validateCanvasInputSelection(
    { nodes: mutated.nodes, edges: mutated.edges },
    { targetNodeId: 'p_live', chosenOperationId: 'image_to_image' },
    { catalog },
  );
  assert.equal(posterVerdict.accepts, true, `poster verdict: ${JSON.stringify(posterVerdict)}`);
  assert.equal(posterVerdict.ready, true, `poster verdict: ${JSON.stringify(posterVerdict)}`);
});
