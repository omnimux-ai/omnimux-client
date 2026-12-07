import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMediaAttachment,
  isVideoAttachment,
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
} from './media-detector.ts';
import type { ConversationAttachment } from './types.ts';

function createMockAttachment(partial: Partial<ConversationAttachment>): ConversationAttachment {
  return {
    id: 'test-att-1',
    fingerprint: 'fp-1',
    sessionId: 'sess-1',
    sourcePlugin: 'omnimux',
    kind: 'asset',
    entityId: 'ent-1',
    title: '测试素材',
    extension: 'PNG',
    relativePath: 'assets/test.png',
    status: 'ready',
    createdAt: Date.now(),
    ...partial,
  };
}

test('AttachmentCard extension sets define required media formats', () => {
  assert.ok(IMAGE_EXTENSIONS.has('PNG'));
  assert.ok(IMAGE_EXTENSIONS.has('JPG'));
  assert.ok(IMAGE_EXTENSIONS.has('WEBP'));
  assert.ok(VIDEO_EXTENSIONS.has('MP4'));
  assert.ok(VIDEO_EXTENSIONS.has('MOV'));
  assert.ok(AUDIO_EXTENSIONS.has('MP3'));
  assert.ok(AUDIO_EXTENSIONS.has('WAV'));
});

test('isMediaAttachment: 资产中心添加图片素材必须判定为媒体卡片 (Issue #733)', () => {
  const assetImage = createMockAttachment({
    sourcePlugin: 'omnimux-assets',
    kind: 'asset',
    title: '红发蓝眸女性.png',
    extension: 'PNG',
    previewUrl: '/omnimux/assets/library/preview?id=ast_123&file=fil_1',
    relativePath: 'assets/hero.png',
  });
  assert.equal(isMediaAttachment(assetImage), true);
});

test('isMediaAttachment: 原生图片或视频无论是否有 previewUrl 均判定为媒体卡片', () => {
  const imageAtt = createMockAttachment({ kind: 'image', extension: 'PNG' });
  assert.equal(isMediaAttachment(imageAtt), true);

  const videoAtt = createMockAttachment({ kind: 'video', extension: 'MP4' });
  assert.equal(isMediaAttachment(videoAtt), true);
});

test('isMediaAttachment: 视频资产带预览图判定为媒体卡片', () => {
  const videoAsset = createMockAttachment({
    sourcePlugin: 'omnimux-assets',
    kind: 'asset',
    title: '分镜素材.mp4',
    extension: 'MP4',
    previewUrl: 'blob:preview-video',
  });
  assert.equal(isMediaAttachment(videoAsset), true);
});

test('isMediaAttachment: 纯音频与纯文本即使有 previewUrl 也排除在媒体卡片外', () => {
  const audioAtt = createMockAttachment({
    kind: 'audio',
    extension: 'MP3',
    previewUrl: 'https://example.com/audio-waveform.png',
  });
  assert.equal(isMediaAttachment(audioAtt), false);

  const docAtt = createMockAttachment({
    kind: 'document',
    extension: 'MD',
    previewUrl: 'https://example.com/doc-thumb.png',
  });
  assert.equal(isMediaAttachment(docAtt), false);

  const tableAtt = createMockAttachment({
    kind: 'table',
    extension: 'HTABLE',
  });
  assert.equal(isMediaAttachment(tableAtt), false);
});

test('isVideoAttachment: 视频格式或具有时长判定为视频', () => {
  const mp4Att = createMockAttachment({ extension: 'mp4' });
  assert.equal(isVideoAttachment(mp4Att), true);

  const movAtt = createMockAttachment({ extension: 'MOV' });
  assert.equal(isVideoAttachment(movAtt), true);

  const videoKindAtt = createMockAttachment({ kind: 'video', extension: 'CUSTOM' });
  assert.equal(isVideoAttachment(videoKindAtt), true);

  const inspirationWithDuration = createMockAttachment({
    kind: 'inspiration',
    duration: '0:45',
  });
  assert.equal(isVideoAttachment(inspirationWithDuration), true);

  const pngAtt = createMockAttachment({ kind: 'image', extension: 'PNG' });
  assert.equal(isVideoAttachment(pngAtt), false);
});

test('normalizeAttachmentPreviewUrl & withVideoFirstFrameHash: 规范化工作流前缀并过滤不安全地址', async () => {
  const { normalizeAttachmentPreviewUrl, withVideoFirstFrameHash } = await import('./media-detector.ts');
  assert.equal(
    normalizeAttachmentPreviewUrl(' /api/local-file?path=%2Ftmp%2Fa.mp4 '),
    '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fa.mp4',
  );
  assert.equal(normalizeAttachmentPreviewUrl('http://127.0.0.1:3000/api/local-file?path=x.png'), 'http://127.0.0.1:3000/omnimux-workflow/api/local-file?path=x.png');
  assert.equal(normalizeAttachmentPreviewUrl('javascript:alert(1)'), '');
  assert.equal(normalizeAttachmentPreviewUrl('data:text/html,<script>1</script>'), '');
  assert.equal(normalizeAttachmentPreviewUrl('[object Object]'), '');

  assert.equal(
    withVideoFirstFrameHash('/omnimux-workflow/media/videos/clip.mp4'),
    '/omnimux-workflow/media/videos/clip.mp4#t=0.001',
  );
  assert.equal(
    withVideoFirstFrameHash('/omnimux-workflow/media/videos/clip.mp4#t=2'),
    '/omnimux-workflow/media/videos/clip.mp4#t=2',
  );
});

test('resolveMediaThumbMode: 区分视频流、独立封面图、音频与文档', async () => {
  const { resolveMediaThumbMode } = await import('./media-detector.ts');
  assert.equal(resolveMediaThumbMode({ kind: 'video', previewUrl: '/omnimux-workflow/media/videos/demo.mp4' }), 'video');
  assert.equal(resolveMediaThumbMode({ kind: 'video', previewUrl: '/api/local-file?path=%2Ftmp%2Fdepth.mp4' }), 'video');
  assert.equal(resolveMediaThumbMode({ kind: 'video', previewUrl: '/cover.jpg' }), 'image');
  assert.equal(resolveMediaThumbMode({ kind: 'inspiration', duration: '0:30', previewUrl: '/omnimux/assets/cloud/media?id=1&which=cover' }), 'image');
  assert.equal(resolveMediaThumbMode({ kind: 'video', sourcePlugin: 'omnimux-workflow', previewUrl: '/omnimux-workflow/media/video-depth/ws1/out' }), 'video');
  assert.equal(resolveMediaThumbMode({ kind: 'audio', previewUrl: '/omnimux-workflow/media/extracted-audio/ws1/a.mp3' }), 'none');
  assert.equal(resolveMediaThumbMode({ kind: 'document', previewUrl: '/omnimux-workflow/media/docs/script.json' }), 'none');
  assert.equal(resolveMediaThumbMode({ kind: 'image', previewUrl: 'javascript:alert(1)' }), 'none');
});

test('resolveAttachmentPreviewTarget: 覆盖视频、文本节点、复合商品/灵感/云端音色资产与不可预览拦截', async () => {
  const { resolveAttachmentPreviewTarget } = await import('./media-detector.ts');

  const videoWithPrompt = resolveAttachmentPreviewTarget(createMockAttachment({
    id: 'vid-1',
    kind: 'video',
    extension: 'MP4',
    title: '深度视频.mp4',
    previewUrl: '/api/local-file?path=%2Ftmp%2Fdepth.mp4',
    metadata: { prompt: '深景运动镜头' },
  }), 'draft');
  assert.equal(videoWithPrompt?.mediaKind, 'video');
  assert.equal(videoWithPrompt?.src, '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fdepth.mp4');
  assert.match(videoWithPrompt?.textContent || '', /深景运动镜头/);

  const pureTextNode = resolveAttachmentPreviewTarget(createMockAttachment({
    id: 'txt-1',
    kind: 'document',
    extension: 'MD',
    title: '分镜旁白.md',
    previewUrl: '',
    metadata: { textPreview: '第一幕：晨光洒在桌面上。' },
  }));
  assert.equal(pureTextNode?.mediaKind, 'text');
  assert.equal(pureTextNode?.textContent, '第一幕：晨光洒在桌面上。');

  const productTarget = resolveAttachmentPreviewTarget(createMockAttachment({
    id: 'prod-1',
    kind: 'product',
    title: '智能咖啡机',
    previewUrl: 'https://cdn.example.com/coffee.jpg',
    metadata: { product: { brand: 'Aroma', price: 299, selling_points: ['秒速萃取'] } },
  }));
  assert.equal(productTarget?.mediaKind, 'image');
  assert.equal(productTarget?.details?.[0]?.value, 'Aroma');
  assert.match(productTarget?.textContent || '', /秒速萃取/);

  const voicePackTarget = resolveAttachmentPreviewTarget(createMockAttachment({
    id: 'ast-voice',
    kind: 'asset',
    extension: 'AUDIO',
    title: '精灵弓手',
    previewUrl: '/omnimux/assets/cloud/media?id=voice-1&which=cover',
    metadata: { media_type: 'audio', media_url: '/omnimux/assets/cloud/media?id=voice-1&which=media', tags: ['清晰', '叙事'] },
  }));
  assert.equal(voicePackTarget?.mediaKind, 'image');
  assert.equal(voicePackTarget?.audioSrc, '/omnimux/assets/cloud/media?id=voice-1&which=media');

  const emptyTable = resolveAttachmentPreviewTarget(createMockAttachment({ kind: 'table', extension: 'HTABLE', previewUrl: '' }));
  assert.equal(emptyTable, null);
  const pdfDoc = resolveAttachmentPreviewTarget(createMockAttachment({ kind: 'document', extension: 'PDF', previewUrl: 'https://cdn.example.com/manual.pdf' }));
  assert.equal(pdfDoc, null);

  const assetCompTarget = resolveAttachmentPreviewTarget(createMockAttachment({
    id: 'comp-asset-1',
    kind: 'asset',
    extension: 'FILE',
    title: '混剪成品',
    previewUrl: '/omnimux-workflow/media/clip/out.mp4',
  }));
  assert.equal(assetCompTarget?.mediaKind, 'video');
});
