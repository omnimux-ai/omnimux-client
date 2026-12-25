/**
 * 节点工具栏纯逻辑：素材判定、溢出分区、会话 payload。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PILL_MAX_WIDTH,
  EMPTY_AUDIO_PILL_ACTION_ID,
  EMPTY_IMAGE_PILL_ACTION_ID,
  EMPTY_VIDEO_PILL_ACTION_ID,
  PILL_NODE_OVERHANG,
  buildConversationPayloadFromMaterialNodeData,
  buildConversationPayloadFromNode,
  buildEmptyImagePillActionSpec,
  buildEmptyMediaPillActionSpec,
  buildFloatingPillSegments,
  formatMediaDuration,
  hasNodeMaterial,
  hasVisiblePillLabel,
  isEmptyImageGenerateNode,
  isEmptyMediaGenerateNode,
  normalizeWorkflowMediaUrl,
  partitionToolbarActions,
  pillMaxWidthForNode,
  shouldShowNodeToolbar,
} from './nodeToolbarLogic.ts';

test('hasNodeMaterial：文本空 / 空白 / 有内容 / generatedContent', () => {
  assert.equal(hasNodeMaterial({ nodeType: 'material', materialType: 'text', content: '' }), false);
  assert.equal(hasNodeMaterial({ nodeType: 'material', materialType: 'text', content: '  ' }), false);
  assert.equal(hasNodeMaterial({ nodeType: 'material', materialType: 'text', content: 'hello' }), true);
  assert.equal(
    hasNodeMaterial({ nodeType: 'material', materialType: 'text', generatedContent: 'from model' }),
    true,
  );
  assert.equal(hasNodeMaterial({ nodeType: 'text', content: 'hello' }), true);
});

test('hasNodeMaterial：媒体预览 URL / 缺失 / offline', () => {
  assert.equal(
    hasNodeMaterial({ nodeType: 'material', materialType: 'image', previewUrl: 'file://a.png' }),
    true,
  );
  assert.equal(hasNodeMaterial({ nodeType: 'material', materialType: 'image' }), false);
  assert.equal(
    hasNodeMaterial({ nodeType: 'material', materialType: 'video', previewUrl: 'file://a.mp4' }),
    true,
  );
  assert.equal(
    hasNodeMaterial({
      nodeType: 'material',
      materialType: 'audio',
      previewUrl: 'file://a.wav',
      isOffline: true,
    }),
    false,
  );
  assert.equal(
    hasNodeMaterial({ nodeType: 'material', nodeKind: 'import', previewUrl: 'file://a.png' }),
    true,
  );
  assert.equal(hasNodeMaterial({ nodeType: 'material', nodeKind: 'import' }), false);
});

test('hasNodeMaterial：表格行数 / 合成成片 / 未知类型', () => {
  assert.equal(hasNodeMaterial({ nodeType: 'table', tableRowCount: 0 }), false);
  assert.equal(hasNodeMaterial({ nodeType: 'table', tableRowCount: 3 }), true);
  assert.equal(hasNodeMaterial({ nodeType: 'video_composition' }), false);
  assert.equal(
    hasNodeMaterial({ nodeType: 'video_composition', outputVideoUrl: 'file://out.mp4' }),
    true,
  );
  assert.equal(
    hasNodeMaterial({ nodeType: 'video_composition', outputVideoUrl: '', tableRowCount: 9 }),
    false,
  );
  assert.equal(hasNodeMaterial({ nodeType: 'mystery' }), false);
  assert.equal(hasNodeMaterial({ nodeType: 'group' }), true);
});

test('shouldShowNodeToolbar：空素材 / 多选 / hover / selected', () => {
  assert.equal(shouldShowNodeToolbar({ hasMaterial: false, hovered: true, selected: true }), false);
  assert.equal(
    shouldShowNodeToolbar({ hasMaterial: true, hovered: true, isMultiSelected: true }),
    false,
  );
  assert.equal(shouldShowNodeToolbar({ hasMaterial: true, hovered: true }), true);
  assert.equal(shouldShowNodeToolbar({ hasMaterial: true, selected: true }), true);
  assert.equal(shouldShowNodeToolbar({ hasMaterial: true }), false);
});

test('pillMaxWidthForNode：标准视频节点可容纳 4 主胶囊（胶囊允许略宽于节点）', () => {
  assert.equal(pillMaxWidthForNode(350), DEFAULT_PILL_MAX_WIDTH);
  assert.equal(pillMaxWidthForNode(450), DEFAULT_PILL_MAX_WIDTH);
  assert.equal(pillMaxWidthForNode(200), 200 + PILL_NODE_OVERHANG * 2);
  assert.equal(pillMaxWidthForNode(0), DEFAULT_PILL_MAX_WIDTH);
});

const OPTS = { maxWidth: 200, moreWidth: 50, dividerWidth: 8, gap: 0 };

function spec(id, section, width) {
  return { id, section, width };
}

test('partitionToolbarActions：次区全放下，无 overflow', () => {
  const actions = [
    spec('chat', 'primary', 80),
    spec('edit', 'primary', 50),
    spec('copy', 'secondary', 40),
  ];
  const result = partitionToolbarActions(actions, OPTS);
  assert.deepEqual(result.visible.map((item) => item.id), ['chat', 'edit', 'copy']);
  assert.deepEqual(result.overflow, []);
});

test('partitionToolbarActions：次区溢出，主区保留', () => {
  const actions = [
    spec('chat', 'primary', 90),
    spec('a', 'secondary', 60),
    spec('b', 'secondary', 60),
    spec('c', 'secondary', 60),
  ];
  const result = partitionToolbarActions(actions, OPTS);
  assert.equal(result.visible[0].id, 'chat');
  assert.ok(result.overflow.length >= 1);
  assert.ok(result.visible.every((item) => item.section === 'primary' || !result.overflow.includes(item)));
  assert.ok(!result.overflow.some((item) => item.section === 'primary'));
});

test('partitionToolbarActions：次区只剩 1 项且已有 overflow 时并入更多', () => {
  const actions = [
    spec('chat', 'primary', 90),
    spec('a', 'secondary', 60),
    spec('b', 'secondary', 60),
  ];
  const result = partitionToolbarActions(actions, { ...OPTS, maxWidth: 90 + 8 + 60 + 50 });
  assert.deepEqual(result.visible.map((item) => item.id), ['chat']);
  assert.deepEqual(result.overflow.map((item) => item.id), ['a', 'b']);
});

test('partitionToolbarActions：仅主区时不计入 divider / more', () => {
  const actions = [spec('chat', 'primary', 180), spec('edit', 'primary', 10)];
  const result = partitionToolbarActions(actions, { ...OPTS, maxWidth: 190 });
  assert.deepEqual(result.visible.map((item) => item.id), ['chat', 'edit']);
  assert.deepEqual(result.overflow, []);
});

test('partitionToolbarActions：350px 视频节点 4 主胶囊 + 保存图标 + 聊天图标全部可见', () => {
  const actions = [
    spec('deconstruct-video', 'primary', 82),
    spec('storyboard-video', 'primary', 70),
    spec('extract-audio', 'primary', 82),
    spec('depth-video', 'primary', 82),
    spec('save-file', 'secondary', 29),
    spec('chat', 'secondary', 29),
  ];
  const result = partitionToolbarActions(actions, {
    maxWidth: pillMaxWidthForNode(350),
    moreWidth: 58,
    dividerWidth: 1,
    gap: 0,
  });
  assert.deepEqual(result.visible.map((item) => item.id), [
    'deconstruct-video',
    'storyboard-video',
    'extract-audio',
    'depth-video',
    'save-file',
    'chat',
  ]);
  assert.deepEqual(result.overflow.map((item) => item.id), []);
});

test('partitionToolbarActions：窄节点主区自身超宽时折叠尾部，不再撑破容器', () => {
  const actions = [
    spec('chat', 'primary', 150),
    spec('edit', 'primary', 150),
    spec('copy', 'secondary', 40),
  ];
  const result = partitionToolbarActions(actions, { ...OPTS, maxWidth: 100 });
  assert.deepEqual(result.visible.map((item) => item.id), ['chat']);
  assert.deepEqual(result.overflow.map((item) => item.id), ['edit', 'copy']);
});

test('partitionToolbarActions：200px 窄视频节点只保留放得下的主胶囊，其余进更多', () => {
  const actions = [
    spec('deconstruct-video', 'primary', 82),
    spec('storyboard-video', 'primary', 70),
    spec('extract-audio', 'primary', 82),
    spec('depth-video', 'primary', 82),
    spec('chat', 'secondary', 70),
  ];
  const result = partitionToolbarActions(actions, {
    maxWidth: pillMaxWidthForNode(200),
    moreWidth: 58,
    dividerWidth: 1,
    gap: 0,
  });
  assert.ok(result.visible.every((item) => item.section === 'primary'));
  assert.ok(result.overflow.length >= 1);
  assert.ok(result.overflow.some((item) => item.id === 'depth-video'));
  assert.equal(result.visible.filter((item) => item.section === 'primary').length, 2);
});

test('partitionToolbarActions：只有次区动作时先按次区排布，预算不足才整体进更多', () => {
  const only = [spec('chat', 'secondary', 40)];
  const single = partitionToolbarActions(only, OPTS);
  assert.deepEqual(single.visible.map((item) => item.id), ['chat']);
  assert.deepEqual(single.overflow, []);

  const many = [
    spec('chat', 'secondary', 60),
    spec('copy', 'secondary', 60),
    spec('more', 'secondary', 60),
    spec('share', 'secondary', 60),
  ];
  const overflowed = partitionToolbarActions(many, { ...OPTS, maxWidth: 200 });
  assert.ok(overflowed.visible.length >= 1);
  assert.ok(overflowed.overflow.length >= 1);

  // 预算紧到放不下「次区 + 更多」时，整体折入更多（入口仍是「更多」按钮）。
  const cramped = partitionToolbarActions(
    [spec('a', 'secondary', 80), spec('b', 'secondary', 80)],
    { maxWidth: 100, moreWidth: 58, dividerWidth: 1, gap: 0 },
  );
  assert.deepEqual(cramped.visible, []);
  assert.deepEqual(cramped.overflow.map((item) => item.id), ['a', 'b']);
});

test('partitionToolbarActions：visible + overflow 恰好覆盖全部动作，不丢不重', () => {
  const combos = [
    [spec('a', 'primary', 82), spec('b', 'primary', 70), spec('c', 'secondary', 40)],
    [spec('a', 'secondary', 40), spec('b', 'secondary', 40), spec('c', 'secondary', 40)],
    [spec('a', 'primary', 200), spec('b', 'secondary', 40)],
    [spec('a', 'primary', 10)],
  ];
  for (const actions of combos) {
    const result = partitionToolbarActions(actions, OPTS);
    const ids = result.visible.concat(result.overflow).map((item) => item.id).sort();
    const expected = actions.map((item) => item.id).sort();
    assert.deepEqual(ids, expected);
    assert.equal(new Set(ids).size, expected.length);
  }
});

test('buildConversationPayloadFromNode：文本 / 表格 / 合成 fallback 路径', () => {
  const text = buildConversationPayloadFromNode({
    nodeType: 'material',
    nodeId: 'n1',
    materialType: 'text',
    label: '分镜',
  });
  assert.equal(text?.kind, 'document');
  assert.equal(text?.title, '分镜.md');
  assert.equal(text?.relativePath, 'assets/texts/n1.md');

  const table = buildConversationPayloadFromNode({
    nodeType: 'table',
    nodeId: 't1',
    label: '分镜表',
    tablePath: '.hilo/tables/t1.htable',
  });
  assert.equal(table?.kind, 'table');
  assert.equal(table?.extension, 'HTABLE');
  assert.equal(table?.relativePath, '.hilo/tables/t1.htable');

  const clip = buildConversationPayloadFromNode({
    nodeType: 'video_composition',
    nodeId: 'v1',
    label: '成片',
    outputVideoUrl: 'assets/videos/out.mp4',
    duration: '0:31',
  });
  assert.equal(clip?.kind, 'video');
  assert.equal(clip?.relativePath, 'assets/videos/out.mp4');
  assert.equal(clip?.duration, '0:31');

  assert.equal(buildConversationPayloadFromNode({ nodeType: 'material', nodeId: '' }), null);
});

test('buildConversationPayloadFromNode：JSON 文档保持 document 类型与 .json 文件名', () => {
  const doc = buildConversationPayloadFromNode({
    nodeType: 'material',
    nodeId: 'd1',
    materialType: 'document',
    label: '分镜脚本',
    relativePath: 'assets/imported/storyboard.json',
  });
  assert.equal(doc?.kind, 'document');
  assert.equal(doc?.title, '分镜脚本.json');
  assert.equal(doc?.extension, 'JSON');
  assert.equal(doc?.relativePath, 'assets/imported/storyboard.json');
});

test('isEmptyImageGenerateNode：仅空状态图片生成节点返回 true', () => {
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
    }),
    true,
  );
  // 有 previewUrl 不是空状态
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
      previewUrl: 'https://example.com/img.png',
    }),
    false,
  );
  // 生成中不是空状态
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
      generationStatus: 'generating',
    }),
    false,
  );
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
      generationStatus: 'pending',
    }),
    false,
  );
  // 失败或完成态均非空状态
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
      generationStatus: 'failed',
    }),
    false,
  );
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
      generationStatus: 'completed',
    }),
    false,
  );
  // previewUrl 为空字符串或 undefined 保持为空状态
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'generate',
      previewUrl: '',
      generationStatus: null,
    }),
    true,
  );
  // materialType 或 nodeKind 缺失/异常时不应判定为空状态
  assert.equal(
    isEmptyImageGenerateNode({
      nodeKind: 'generate',
    }),
    false,
  );
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
    }),
    false,
  );
  // 导入节点不是生成节点
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'image',
      nodeKind: 'import',
    }),
    false,
  );
  // 视频/音频/文本不是图片生成节点
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'video',
      nodeKind: 'generate',
    }),
    false,
  );
  assert.equal(
    isEmptyImageGenerateNode({
      materialType: 'text',
      nodeKind: 'generate',
    }),
    false,
  );
});

test('shouldShowNodeToolbar：allowEmpty 支持空状态生图节点在 hover / selected 时显示', () => {
  // 未允许空状态时，无素材一律不显示
  assert.equal(
    shouldShowNodeToolbar({ hasMaterial: false, hovered: true }),
    false,
  );
  // 允许空状态时，hover 显示
  assert.equal(
    shouldShowNodeToolbar({ hasMaterial: false, hovered: true, allowEmpty: true }),
    true,
  );
  // 允许空状态时，selected 显示
  assert.equal(
    shouldShowNodeToolbar({ hasMaterial: false, selected: true, allowEmpty: true }),
    true,
  );
  // 允许空状态时，多选仍然不显示
  assert.equal(
    shouldShowNodeToolbar({ hasMaterial: false, hovered: true, selected: true, isMultiSelected: true, allowEmpty: true }),
    false,
  );
  // 既不 hover 也不 selected 时不显示
  assert.equal(
    shouldShowNodeToolbar({ hasMaterial: false, allowEmpty: true }),
    false,
  );
});

test('buildEmptyImagePillActionSpec：生成符合契约的【导入图片】主区 action spec', () => {
  const action = buildEmptyImagePillActionSpec();
  assert.equal(action.id, EMPTY_IMAGE_PILL_ACTION_ID);
  assert.equal(action.id, 'import-image');
  assert.equal(action.section, 'primary');
  assert.equal(action.width, 88);
});

test('isEmptyMediaGenerateNode / buildEmptyMediaPillActionSpec：图片、视频、音频空态判定与胶囊契约', () => {
  // 图片、视频、音频空态判定为 true
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'image', nodeKind: 'generate' }), true);
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'video', nodeKind: 'generate' }), true);
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'audio', nodeKind: 'generate' }), true);

  // 文本节点或非生成节点判定为 false
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'text', nodeKind: 'generate' }), false);
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'video', nodeKind: 'import' }), false);
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'video', nodeKind: 'generate', previewUrl: 'http://video.mp4' }), false);
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'audio', nodeKind: 'generate', mediaUrl: 'http://audio.mp3' }), false);
  assert.equal(isEmptyMediaGenerateNode({ materialType: 'image', nodeKind: 'generate', generationStatus: 'generating' }), false);

  // 胶囊动作 spec
  const imageAction = buildEmptyMediaPillActionSpec('image');
  assert.equal(imageAction.id, EMPTY_IMAGE_PILL_ACTION_ID);
  assert.equal(imageAction.id, 'import-image');

  const videoAction = buildEmptyMediaPillActionSpec('video');
  assert.equal(videoAction.id, EMPTY_VIDEO_PILL_ACTION_ID);
  assert.equal(videoAction.id, 'import-video');

  const audioAction = buildEmptyMediaPillActionSpec('audio');
  assert.equal(audioAction.id, EMPTY_AUDIO_PILL_ACTION_ID);
  assert.equal(audioAction.id, 'import-audio');
});

// ============================================================================
// 语音识别胶囊判定（Issue 744 T04）
// ============================================================================

test('canRunSpeechToText：仅音频 + 有来源 + 非执行中', async () => {
  const { canRunSpeechToText } = await import('./nodeToolbarLogic.ts');
  // 非音频类型一律 false
  assert.equal(canRunSpeechToText({ materialType: 'text', realPath: '/a.txt' }), false);
  assert.equal(canRunSpeechToText({ materialType: 'video', realPath: '/a.mp4' }), false);
  // 音频但无来源
  assert.equal(canRunSpeechToText({ materialType: 'audio' }), false);
  // 音频 + 任一来源
  assert.equal(canRunSpeechToText({ materialType: 'audio', realPath: '/a.mp3' }), true);
  assert.equal(canRunSpeechToText({ materialType: 'audio', relativePath: 'assets/a.mp3' }), true);
  assert.equal(canRunSpeechToText({ materialType: 'audio', mediaUrl: '/omnimux-workflow/api/local-file?path=/a.mp3' }), true);
  assert.equal(canRunSpeechToText({ materialType: 'audio', previewUrl: 'file:///a.mp3' }), true);
  // 离线 / 执行中禁用
  assert.equal(canRunSpeechToText({ materialType: 'audio', realPath: '/a.mp3', isOffline: true }), false);
  assert.equal(canRunSpeechToText({ materialType: 'audio', realPath: '/a.mp3', executionStatus: 'running' }), false);
  assert.equal(canRunSpeechToText({ materialType: 'audio', realPath: '/a.mp3', executionStatus: 'pending' }), false);
  // 失败 / 完成后可重试
  assert.equal(canRunSpeechToText({ materialType: 'audio', realPath: '/a.mp3', executionStatus: 'error' }), true);
  assert.equal(canRunSpeechToText({ materialType: 'audio', realPath: '/a.mp3', executionStatus: 'completed' }), true);
});

test('resolveSpeechToTextAudioPath：优先级 realPath > local-file URL > http URL > 项目相对路径', async () => {
  const { resolveSpeechToTextAudioPath } = await import('./nodeToolbarLogic.ts');
  // realPath 直出
  assert.equal(
    resolveSpeechToTextAudioPath({ realPath: '/home/dev/a.mp3', mediaUrl: 'https://cdn/x.mp3' }),
    '/home/dev/a.mp3',
  );
  // local-file 流 URL 还原绝对路径
  assert.equal(
    resolveSpeechToTextAudioPath({ mediaUrl: '/omnimux-workflow/api/local-file?path=%2Fhome%2Fdev%2Fb.wav' }),
    '/home/dev/b.wav',
  );
  // http(s) mediaUrl 直出
  assert.equal(
    resolveSpeechToTextAudioPath({ mediaUrl: 'https://example.com/c.mp3' }),
    'https://example.com/c.mp3',
  );
  // relativePath + workspaceId + baseUrl → 项目文件流绝对 URL
  assert.equal(
    resolveSpeechToTextAudioPath(
      { relativePath: 'assets/imported/d.mp3', workspaceId: 'ws 1' },
      { baseUrl: 'http://127.0.0.1:45120' },
    ),
    'http://127.0.0.1:45120/omnimux-workflow/api/workspaces/ws%201/file?rel=assets%2Fimported%2Fd.mp3',
  );
  // previewUrl 为 http(s) 直出（即使 mediaUrl 为空）
  assert.equal(
    resolveSpeechToTextAudioPath({ previewUrl: 'https://example.com/stream.mp3' }),
    'https://example.com/stream.mp3',
  );
  // audioPath / filePath 绝对路径直接还原
  assert.equal(
    resolveSpeechToTextAudioPath({ audioPath: '/var/data/extracted_audio.wav' }),
    '/var/data/extracted_audio.wav',
  );
  // 提取音频产生的内部媒体路径（/omnimux-workflow/media/...），结合 baseUrl 拼成绝对 HTTP URL
  assert.equal(
    resolveSpeechToTextAudioPath(
      { previewUrl: '/omnimux-workflow/media/extracted-audio/ws1/audio_123.mp3' },
      { baseUrl: 'http://127.0.0.1:45120' },
    ),
    'http://127.0.0.1:45120/omnimux-workflow/media/extracted-audio/ws1/audio_123.mp3',
  );
  // 从 previewUrl 项目文件 URL 反解 ?rel= 路径
  assert.equal(
    resolveSpeechToTextAudioPath(
      { previewUrl: '/omnimux-workflow/api/workspaces/ws1/file?rel=assets%2Fbgm.mp3' },
      { baseUrl: 'http://127.0.0.1:45120' },
    ),
    'http://127.0.0.1:45120/omnimux-workflow/api/workspaces/ws1/file?rel=assets%2Fbgm.mp3',
  );
  // 缺 baseUrl 不发明路径
  assert.equal(
    resolveSpeechToTextAudioPath({ relativePath: 'assets/d.mp3', workspaceId: 'ws1' }),
    null,
  );
  // 全空 → null
  assert.equal(resolveSpeechToTextAudioPath({}), null);
});

// ============================================================================
// 提取视频胶囊判定
// ============================================================================

test('canExtractVideoFromTextNode：仅文本 + 包含社媒视频链接 + 非离线 + 非执行中', async () => {
  const { canExtractVideoFromTextNode, buildExtractVideoPillActionSpec } = await import('./nodeToolbarLogic.ts');

  // 非文本类型返回 false
  assert.equal(canExtractVideoFromTextNode({ materialType: 'image', content: 'https://v.douyin.com/abc/' }), false);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'video', content: 'https://v.douyin.com/abc/' }), false);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'audio', content: 'https://v.douyin.com/abc/' }), false);

  // 纯普通文本（无社媒链接）返回 false
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: '普通的短视频策划案文本' }), false);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://example.com/test.html' }), false);

  // 包含支持的社媒链接（裸链接与混合文案）返回 true
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://www.tiktok.com/@user/video/71234567890' }), true);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: '来看看这个抖音作品 https://v.douyin.com/abc/ 精彩极了' }), true);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://www.bilibili.com/video/BV1xx411c7mD' }), true);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }), true);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://x.com/user/status/123456' }), true);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', generatedContent: 'https://www.instagram.com/reel/C8abc123xyz/' }), true);

  // 离线或执行中（running/pending）禁用
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://v.douyin.com/abc/', isOffline: true }), false);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://v.douyin.com/abc/', executionStatus: 'running' }), false);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://v.douyin.com/abc/', executionStatus: 'pending' }), false);

  // 错误或完成后可重新提取
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://v.douyin.com/abc/', executionStatus: 'error' }), true);
  assert.equal(canExtractVideoFromTextNode({ materialType: 'text', content: 'https://v.douyin.com/abc/', executionStatus: 'completed' }), true);

  // action spec 生成符合契约
  const action = buildExtractVideoPillActionSpec();
  assert.equal(action.id, 'extract-video');
  assert.equal(action.section, 'primary');
  assert.equal(action.width, 88);
});

// ============================================================================
// 视频拆解胶囊判定
// ============================================================================

test('canRunVideoDeconstruct：仅视频 + 有来源 + 非执行中', async () => {
  const { canRunVideoDeconstruct, buildDeconstructVideoPillActionSpec } = await import('./nodeToolbarLogic.ts');
  // 非视频类型一律 false
  assert.equal(canRunVideoDeconstruct({ materialType: 'text', realPath: '/a.mp4' }), false);
  assert.equal(canRunVideoDeconstruct({ materialType: 'image', realPath: '/a.mp4' }), false);
  assert.equal(canRunVideoDeconstruct({ materialType: 'audio', realPath: '/a.mp4' }), false);

  // 视频但无来源
  assert.equal(canRunVideoDeconstruct({ materialType: 'video' }), false);

  // 视频 + 任一来源
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', realPath: '/a.mp4' }), true);
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', relativePath: 'assets/a.mp4' }), true);
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', mediaUrl: '/omnimux-workflow/api/local-file?path=/a.mp4' }), true);
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', previewUrl: 'file:///a.mp4' }), true);

  // 离线 / 执行中禁用
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', realPath: '/a.mp4', isOffline: true }), false);
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', realPath: '/a.mp4', executionStatus: 'running' }), false);
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', realPath: '/a.mp4', executionStatus: 'pending' }), false);

  // 失败 / 完成后可重试
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', realPath: '/a.mp4', executionStatus: 'error' }), true);
  assert.equal(canRunVideoDeconstruct({ materialType: 'video', realPath: '/a.mp4', executionStatus: 'completed' }), true);

  // action spec 生成符合契约
  const spec = buildDeconstructVideoPillActionSpec();
  assert.equal(spec.id, 'deconstruct-video');
  assert.equal(spec.section, 'primary');
  assert.equal(spec.width, 88);
});

test('resolveVideoDeconstructPath：优先级 realPath > local-file URL > http URL > previewUrl > relativePath', async () => {
  const { resolveVideoDeconstructPath, canRunVideoDeconstruct } = await import('./nodeToolbarLogic.ts');
  // realPath 直出
  assert.equal(
    resolveVideoDeconstructPath({ realPath: '/home/dev/a.mp4', mediaUrl: 'https://cdn/x.mp4' }),
    '/home/dev/a.mp4',
  );
  // local-file 流 URL 还原绝对路径
  assert.equal(
    resolveVideoDeconstructPath({ mediaUrl: '/omnimux-workflow/api/local-file?path=%2Fhome%2Fdev%2Fb.mp4' }),
    '/home/dev/b.mp4',
  );
  // http(s) mediaUrl 直出
  assert.equal(
    resolveVideoDeconstructPath({ mediaUrl: 'https://example.com/c.mp4' }),
    'https://example.com/c.mp4',
  );
  // relativePath 直出
  assert.equal(
    resolveVideoDeconstructPath({ relativePath: 'assets/imported/d.mp4' }),
    'assets/imported/d.mp4',
  );
  // relativePath + workspaceId + baseUrl → 项目文件流绝对 URL
  assert.equal(
    resolveVideoDeconstructPath(
      { relativePath: 'assets/imported/d.mp4', workspaceId: 'ws 1' },
      { baseUrl: 'http://127.0.0.1:45120' },
    ),
    'assets/imported/d.mp4',
  );
  // 相对媒体 URL（/omnimux-workflow/media/... 与 /dsh-workflow/media/...）直接作为可用视频路径返回
  assert.equal(
    resolveVideoDeconstructPath({ mediaUrl: '/omnimux-workflow/media/videos/video_92570ba4.mp4' }),
    '/omnimux-workflow/media/videos/video_92570ba4.mp4',
  );
  assert.equal(
    resolveVideoDeconstructPath({ previewUrl: '/omnimux-workflow/media/videos/video_92570ba4.mp4' }),
    '/omnimux-workflow/media/videos/video_92570ba4.mp4',
  );
  assert.equal(
    resolveVideoDeconstructPath({ mediaUrl: '/omnimux-workflow/media/videos/video_92570ba4.mp4?t=1725000000' }),
    '/omnimux-workflow/media/videos/video_92570ba4.mp4?t=1725000000',
  );
  assert.equal(
    resolveVideoDeconstructPath({ mediaUrl: '/dsh-workflow/media/videos/video_abc.mp4' }),
    '/dsh-workflow/media/videos/video_abc.mp4',
  );

  // 与 canRunVideoDeconstruct 对称性验证：只要 canRunVideoDeconstruct 为 true，resolveVideoDeconstructPath 绝不返回 null
  const candidates = [
    { realPath: '/data/video.mp4' },
    { relativePath: 'assets/video.mp4' },
    { mediaUrl: '/omnimux-workflow/media/videos/video_92570ba4.mp4' },
    { previewUrl: '/omnimux-workflow/media/videos/preview.mp4' },
    { mediaUrl: 'https://example.com/video.mp4' },
  ];
  for (const c of candidates) {
    const eligibility = { materialType: 'video', ...c };
    assert.equal(canRunVideoDeconstruct(eligibility), true);
    assert.notEqual(resolveVideoDeconstructPath(c), null);
  }

  // 全空 → null
  assert.equal(resolveVideoDeconstructPath({}), null);
});

test('canRunVideoStoryboard / buildStoryboardVideoPillActionSpec：分镜表按钮契约', async () => {
  const { canRunVideoStoryboard, buildStoryboardVideoPillActionSpec, resolveVideoStoryboardPath } =
    await import('./nodeToolbarLogic.ts');

  assert.equal(canRunVideoStoryboard({ materialType: 'video', realPath: '/test.mp4' }), true);
  assert.equal(canRunVideoStoryboard({ materialType: 'image', realPath: '/test.mp4' }), false);
  assert.equal(canRunVideoStoryboard({ materialType: 'video', isOffline: true, realPath: '/test.mp4' }), false);
  assert.equal(canRunVideoStoryboard({ materialType: 'video', realPath: '/test.mp4', executionStatus: 'running' }), false);

  const spec = buildStoryboardVideoPillActionSpec();
  assert.equal(spec.id, 'storyboard-video');
  assert.equal(spec.section, 'primary');
  assert.equal(spec.width, 88);

  assert.equal(resolveVideoStoryboardPath({ realPath: '/a.mp4' }), '/a.mp4');
});

test('canExtractAudioFromVideoNode / buildExtractAudioPillActionSpec：提取音频按钮契约', async () => {
  const { canExtractAudioFromVideoNode, buildExtractAudioPillActionSpec, resolveVideoAudioExtractPath } =
    await import('./nodeToolbarLogic.ts');

  assert.equal(canExtractAudioFromVideoNode({ materialType: 'video', realPath: '/test.mp4' }), true);
  assert.equal(canExtractAudioFromVideoNode({ materialType: 'image', realPath: '/test.mp4' }), false);
  assert.equal(canExtractAudioFromVideoNode({ materialType: 'video', isOffline: true, realPath: '/test.mp4' }), false);
  assert.equal(canExtractAudioFromVideoNode({ materialType: 'video', realPath: '/test.mp4', executionStatus: 'running' }), false);

  const spec = buildExtractAudioPillActionSpec();
  assert.equal(spec.id, 'extract-audio');
  assert.equal(spec.section, 'primary');
  assert.equal(spec.width, 88);

  assert.equal(resolveVideoAudioExtractPath({ realPath: '/a.mp4' }), '/a.mp4');
});

test('buildConversationPayloadFromMaterialNodeData：透传真实路径、时长、prompt 与纯文本正文且不写 summary', () => {
  assert.equal(
    normalizeWorkflowMediaUrl('/api/local-file?path=%2Ftmp%2Fa.mp4'),
    '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fa.mp4',
  );
  assert.equal(formatMediaDuration(75), '1:15');
  assert.equal(formatMediaDuration('0:31'), '0:31');

  const videoPayload = buildConversationPayloadFromMaterialNodeData('n-vid', {
    materialType: 'video',
    label: '深度视频',
    relPath: 'assets/depth/v1.mp4',
    realPath: '/abs/v1.mp4',
    previewUrl: '/api/local-file?path=%2Fabs%2Fv1.mp4',
    durationSeconds: 19,
    prompt: '雨夜霓虹追踪镜头',
  });
  assert.equal(videoPayload?.relativePath, 'assets/depth/v1.mp4');
  assert.equal(videoPayload?.previewUrl, '/omnimux-workflow/api/local-file?path=%2Fabs%2Fv1.mp4');
  assert.equal(videoPayload?.duration, '0:19');
  assert.equal(videoPayload?.metadata?.prompt, '雨夜霓虹追踪镜头');
  assert.equal(videoPayload?.metadata?.summary, undefined);

  const textPayload = buildConversationPayloadFromMaterialNodeData('n-txt', {
    materialType: 'text',
    label: '口播文案',
    generatedContent: '新生成正文内容',
    content: '旧版正文不应覆盖当前结果',
    prompt: '写一段开场白',
  });
  assert.equal(textPayload?.kind, 'document');
  assert.equal(textPayload?.metadata?.textPreview, '新生成正文内容');
  assert.equal(textPayload?.metadata?.prompt, '写一段开场白');
  assert.equal(textPayload?.metadata?.summary, undefined);

  const clearedTextPayload = buildConversationPayloadFromMaterialNodeData('n-txt-cleared', {
    materialType: 'text',
    label: '已清空',
    generatedContent: '',
    content: '残留旧文本',
  });
  assert.equal(clearedTextPayload?.metadata?.textPreview, undefined);
});

test('hasVisiblePillLabel：与 PillButton 真值渲染对齐并过滤纯空白与布尔值', () => {
  assert.equal(hasVisiblePillLabel(undefined), false);
  assert.equal(hasVisiblePillLabel(null), false);
  assert.equal(hasVisiblePillLabel(false), false);
  assert.equal(hasVisiblePillLabel(true), false);
  assert.equal(hasVisiblePillLabel(0), false);
  assert.equal(hasVisiblePillLabel(Number.NaN), false);
  assert.equal(hasVisiblePillLabel(''), false);
  assert.equal(hasVisiblePillLabel('   \t\n  '), false);
  assert.equal(hasVisiblePillLabel(1), true);
  assert.equal(hasVisiblePillLabel('保存'), true);
  assert.equal(hasVisiblePillLabel(' Copy '), true);
  assert.equal(hasVisiblePillLabel({ type: 'span', props: { children: 'ok' } }), true);
});

test('buildFloatingPillSegments：在文字按钮与纯图标按钮之间准确切分，并保留同构主/次语义', () => {
  const act = (key, section, label) => ({ key, section, label });
  const keys = (segments) => segments.map((s) => ({
    keys: s.items.map((item) => item.key),
    more: Boolean(s.appendMore),
  }));

  // 视频节点：4 文字 primary + 2 纯图标 secondary → 2 片，1 根分割线
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('deconstruct-video', 'primary', '内容拆解'),
      act('storyboard-video', 'primary', '分镜表'),
      act('extract-audio', 'primary', '提取音频'),
      act('depth-video', 'primary', '深度视频'),
      act('save-file', 'secondary'),
      act('add-to-conversation', 'secondary'),
    ], false)),
    [
      { keys: ['deconstruct-video', 'storyboard-video', 'extract-audio', 'depth-video'], more: false },
      { keys: ['save-file', 'add-to-conversation'], more: false },
    ],
  );

  // 文本节点：编辑(primary 文字) + 复制/拆分(secondary 文字) + 保存/对话(secondary 纯图标)
  // 分割线应落在「拆分」与「保存」之间，而非「编辑」与「复制」之间。
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('edit', 'primary', '编辑'),
      act('copy', 'secondary', '复制'),
      act('split', 'secondary', '拆分'),
      act('save-file', 'secondary'),
      act('add-to-conversation', 'secondary'),
    ], false)),
    [
      { keys: ['edit', 'copy', 'split'], more: false },
      { keys: ['save-file', 'add-to-conversation'], more: false },
    ],
  );

  // 表格 / 音频 / 导入图 / 提取视频 / ComfyPage：文字 + 纯图标 → 2 片
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('fullscreen-edit', 'primary', '全屏编辑'),
      act('save-file', 'secondary'),
      act('add-to-conversation', 'secondary'),
    ], false)),
    [
      { keys: ['fullscreen-edit'], more: false },
      { keys: ['save-file', 'add-to-conversation'], more: false },
    ],
  );

  // 合成视频 / 生成图：全纯图标 → 1 片，0 根分割线
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('save-file', 'secondary'),
      act('add-to-conversation', 'secondary'),
    ], false)),
    [{ keys: ['save-file', 'add-to-conversation'], more: false }],
  );

  // 空态导入：全文字单区 → 1 片，0 根分割线
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('import-image', 'primary', '导入图片'),
    ], false)),
    [{ keys: ['import-image'], more: false }],
  );

  // 窄视频溢出：2 文字 primary + overflow → 2 片：[内容拆解, 分镜表] | [更多]
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('deconstruct-video', 'primary', '内容拆解'),
      act('storyboard-video', 'primary', '分镜表'),
    ], true)),
    [
      { keys: ['deconstruct-video', 'storyboard-video'], more: false },
      { keys: [], more: true },
    ],
  );

  // 窄文本溢出：编辑(primary) + 复制/拆分(secondary) + overflow → 2 片
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('edit', 'primary', '编辑'),
      act('copy', 'secondary', '复制'),
      act('split', 'secondary', '拆分'),
    ], true)),
    [
      { keys: ['edit'], more: false },
      { keys: ['copy', 'split'], more: true },
    ],
  );

  // 混排 + 溢出：文字 + 纯图标 + overflow(带文字「更多」) → 3 片
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('edit', 'primary', '编辑'),
      act('save-file', 'secondary'),
    ], true)),
    [
      { keys: ['edit'], more: false },
      { keys: ['save-file'], more: false },
      { keys: [], more: true },
    ],
  );

  // 纯图标次区 + overflow(带文字「更多」) → 2 片，纯图标与「更多」间保留分割线
  assert.deepEqual(
    keys(buildFloatingPillSegments([
      act('save-file', 'secondary'),
      act('add-to-conversation', 'secondary'),
    ], true)),
    [
      { keys: ['save-file', 'add-to-conversation'], more: false },
      { keys: [], more: true },
    ],
  );

  // 空动作 + 溢出 → 单片「更多」；全空无溢出 → 空数组
  assert.deepEqual(keys(buildFloatingPillSegments([], true)), [{ keys: [], more: true }]);
  assert.deepEqual(keys(buildFloatingPillSegments([], false)), []);
});

test('buildFloatingPillSegments 属性：所有组合不丢不重且混排时单片内不混合文字与纯图标', () => {
  for (let len = 1; len <= 4; len += 1) {
    const total = Math.pow(4, len);
    for (let mask = 0; mask < total; mask += 1) {
      const actions = [];
      let cur = mask;
      for (let i = 0; i < len; i += 1) {
        const s = cur % 2 === 0 ? 'primary' : 'secondary';
        cur = Math.floor(cur / 2);
        const l = cur % 2 === 0 ? undefined : '文案';
        cur = Math.floor(cur / 2);
        actions.push({ key: `k${i}`, section: s, label: l });
      }
      for (const hasOverflow of [false, true]) {
        const segments = buildFloatingPillSegments(actions, hasOverflow);
        const expectedOrder = [
          ...actions.filter((a) => a.section === 'primary'),
          ...actions.filter((a) => a.section !== 'primary'),
        ];
        const flattened = segments.flatMap((s) => s.items);
        assert.deepEqual(flattened, expectedOrder);
        const moreCount = segments.filter((s) => s.appendMore).length;
        assert.equal(moreCount, hasOverflow ? 1 : 0);

        const hasLabeled = expectedOrder.some((a) => hasVisiblePillLabel(a.label)) || hasOverflow;
        const hasIconOnly = expectedOrder.some((a) => !hasVisiblePillLabel(a.label));
        if (hasLabeled && hasIconOnly) {
          for (const seg of segments) {
            const flags = seg.items.map((a) => hasVisiblePillLabel(a.label));
            if (seg.appendMore) flags.push(true);
            let prevFlag = null;
            for (const flag of flags) {
              if (prevFlag !== null) {
                assert.equal(flag, prevFlag, `segment mixed labeled/icon-only: ${JSON.stringify(seg)}`);
              }
              prevFlag = flag;
            }
          }
        }
      }
    }
  }
});

test('partitionToolbarActions：真实分割线外宽 9px 下 350px 视频节点 6 动作全部可见且 200px 窄节点折叠', () => {
  const actions = [
    spec('deconstruct-video', 'primary', 82),
    spec('storyboard-video', 'primary', 70),
    spec('extract-audio', 'primary', 82),
    spec('depth-video', 'primary', 82),
    spec('save-file', 'secondary', 29),
    spec('chat', 'secondary', 29),
  ];
  const wide = partitionToolbarActions(actions, {
    maxWidth: pillMaxWidthForNode(350),
    moreWidth: 58,
    dividerWidth: 9,
    gap: 0,
  });
  assert.deepEqual(wide.visible.map((item) => item.id), [
    'deconstruct-video',
    'storyboard-video',
    'extract-audio',
    'depth-video',
    'save-file',
    'chat',
  ]);
  assert.deepEqual(wide.overflow, []);

  const narrow = partitionToolbarActions(actions, {
    maxWidth: pillMaxWidthForNode(200),
    moreWidth: 58,
    dividerWidth: 9,
    gap: 0,
  });
  assert.ok(narrow.overflow.length > 0);
});

test('partitionToolbarActions：传入 hasLabel 时按实际分割线数量计费', () => {
  // 纯图标次区 + overflow（带文字「更多」）需要 1 根分割线（9px）。
  const iconOnlySecondary = [
    { id: 'save', section: 'secondary', width: 30, hasLabel: false },
    { id: 'chat', section: 'secondary', width: 30, hasLabel: false },
    { id: 'extra', section: 'secondary', width: 70, hasLabel: false },
  ];
  // 3 项总宽 130 > 126/127 必然溢出；保留 2 项 + 9px 分割线 + 58px 更多 = 127。
  // 预算 126 放不下（应折叠为 []），预算 127 恰好放下 ['save', 'chat']。
  assert.deepEqual(
    partitionToolbarActions(iconOnlySecondary, { maxWidth: 126, moreWidth: 58, dividerWidth: 9, gap: 0 }).visible,
    [],
  );
  assert.deepEqual(
    partitionToolbarActions(iconOnlySecondary, { maxWidth: 127, moreWidth: 58, dividerWidth: 9, gap: 0 }).visible.map((i) => i.id),
    ['save', 'chat'],
  );

  // [edit(文字 primary), save(图标 secondary), chat(图标 secondary), extra(文字 secondary)]
  // 4 项总宽 50 + 9 + 29 + 29 + 9 + 70 = 196 > 184 必然溢出；
  // 保留 edit + save + chat + 更多 时共 2 根分割线（18px）：50 + 9 + 29 + 29 + 9 + 58 = 184。
  const mixedTwoDividers = [
    { id: 'edit', section: 'primary', width: 50, hasLabel: true },
    { id: 'save', section: 'secondary', width: 29, hasLabel: false },
    { id: 'chat', section: 'secondary', width: 29, hasLabel: false },
    { id: 'extra', section: 'secondary', width: 70, hasLabel: true },
  ];
  const tight = partitionToolbarActions(mixedTwoDividers, { maxWidth: 183, moreWidth: 58, dividerWidth: 9, gap: 0 });
  assert.deepEqual(tight.visible.map((i) => i.id), ['edit']);
  const exact = partitionToolbarActions(mixedTwoDividers, { maxWidth: 184, moreWidth: 58, dividerWidth: 9, gap: 0 });
  assert.deepEqual(exact.visible.map((i) => i.id), ['edit', 'save', 'chat']);
});
