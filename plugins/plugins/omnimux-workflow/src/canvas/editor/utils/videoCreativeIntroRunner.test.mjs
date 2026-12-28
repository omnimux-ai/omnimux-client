import assert from 'node:assert/strict';
import test from 'node:test';
import { executeVideoCreativeIntroTask } from './videoCreativeIntroRunner.ts';

const IMG_MODEL = {
  modelId: 'img-edit', label: 'Img', operationId: 'image_to_image',
  maxReferences: 2, aspectRatioOptions: [], resolutionOptions: [],
};

test('executeVideoCreativeIntroTask returns error on capture failure without mutating canvas', async () => {
  let mutated = false;
  const res = await executeVideoCreativeIntroTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'v1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    timeSeconds: 1.5, title: '片名', presetId: 'minimal_editorial', customStyle: '', includeMotionVideo: false,
    locale: 'zh', frameLabel: '帧', posterLabel: '海报', motionLabel: '动效',
    captureFailedMessage: '抽帧失败', createFailedMessage: '创建失败',
    imageModel: IMG_MODEL, videoModel: null,
    getNodes: () => [{ id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: {} }],
    getLiveWorkspaceId: () => 'ws_1',
    applyMutation: () => { mutated = true; return { status: 'allowed' }; },
    onSelectTarget: () => {},
    captureFrame: async () => ({ ok: false, body: { message: 'ffmpeg unavailable' } }),
  });
  assert.deepEqual(res, { ok: false, error: 'ffmpeg unavailable' });
  assert.equal(mutated, false);

  const missingImagePath = await executeVideoCreativeIntroTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'v1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    timeSeconds: 1.5, title: '片名', presetId: 'minimal_editorial', customStyle: '', includeMotionVideo: false,
    locale: 'zh', frameLabel: '帧', posterLabel: '海报', motionLabel: '动效',
    captureFailedMessage: '抽帧失败', createFailedMessage: '创建失败',
    imageModel: IMG_MODEL, videoModel: null,
    getNodes: () => [{ id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: {} }],
    getLiveWorkspaceId: () => 'ws_1',
    applyMutation: () => { mutated = true; return { status: 'allowed' }; },
    onSelectTarget: () => {},
    captureFrame: async () => ({ ok: true, body: { data: { mediaUrl: '/f.png', previewUrl: '/f.png' } } }),
  });
  assert.deepEqual(missingImagePath, { ok: false, error: '抽帧失败' });
  assert.equal(mutated, false);
});

test('executeVideoCreativeIntroTask guards workspace switch and commits single atomic chain', async () => {
  let liveWs = 'ws_1';
  let mutated = 0;
  const wsSwitched = await executeVideoCreativeIntroTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'v1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    timeSeconds: 2, title: '片名', presetId: 'smart_match', customStyle: '', includeMotionVideo: false,
    locale: 'zh', frameLabel: '帧', posterLabel: '海报', motionLabel: '动效',
    captureFailedMessage: '抽帧失败', createFailedMessage: '创建失败',
    imageModel: IMG_MODEL, videoModel: null,
    getNodes: () => [{ id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: {} }],
    getLiveWorkspaceId: () => liveWs,
    applyMutation: () => { mutated += 1; return { status: 'allowed' }; },
    onSelectTarget: () => {},
    captureFrame: async () => { liveWs = 'ws_2'; return { ok: true, body: { data: { imagePath: 'f.png', mediaUrl: '/f.png', previewUrl: '/f.png' } } }; },
  });
  assert.equal(wsSwitched.ok, false);
  assert.equal(mutated, 0);

  liveWs = 'ws_1';
  let selected = null;
  const ok = await executeVideoCreativeIntroTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'v1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    timeSeconds: 2, title: '片名', presetId: 'smart_match', customStyle: '', includeMotionVideo: false,
    locale: 'zh', frameLabel: '帧', posterLabel: '海报', motionLabel: '动效',
    captureFailedMessage: '抽帧失败', createFailedMessage: '创建失败',
    imageModel: IMG_MODEL, videoModel: null,
    getNodes: () => [{ id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: {} }],
    getLiveWorkspaceId: () => liveWs,
    applyMutation: () => { mutated += 1; return { status: 'allowed' }; },
    onSelectTarget: (id) => { selected = id; },
    captureFrame: async () => ({ ok: true, body: { data: { imagePath: 'f.png', mediaUrl: '/f.png', previewUrl: '/f.png' } } }),
  });
  assert.equal(ok.ok, true);
  assert.equal(mutated, 1);
  assert.equal(selected, ok.posterNodeId);
});
