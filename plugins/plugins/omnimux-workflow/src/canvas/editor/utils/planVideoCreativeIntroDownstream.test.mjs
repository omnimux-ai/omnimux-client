import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_CREATIVE_INTRO_FRAME_ORIGIN,
  VIDEO_CREATIVE_INTRO_MOTION_ORIGIN,
  VIDEO_CREATIVE_INTRO_POSTER_ORIGIN,
  planCreativeIntroChain,
} from './planVideoCreativeIntroDownstream.ts';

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
  assert.equal(three.addNodes[1].data.params.aspectRatio, undefined);
  assert.equal(three.addNodes[2].data.origin, VIDEO_CREATIVE_INTRO_MOTION_ORIGIN);
  assert.equal(three.addNodes[2].data.status, 'empty');
  assert.equal(three.addNodes[2].data.params.operation, 'first_frame');
});
