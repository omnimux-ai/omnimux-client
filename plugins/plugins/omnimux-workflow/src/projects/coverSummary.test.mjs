import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCover, projectCover, coverUrl } from './coverSummary.ts';
const node = (id, kind, data = {}) => ({ id, type: 'material', data: { materialType: kind, ...data } });
test('empty prompts do not become media; text and table content become document', () => {
  assert.equal(summarizeCover([node('a', 'image', { prompt: 'cat' })]).kind, 'empty');
  assert.equal(summarizeCover([node('a', 'text', { content: 'hello' })]).kind, 'document');
  assert.equal(summarizeCover([{ id: 'a', type: 'table', data: { rows: [{}] } }]).kind, 'document');
});
test('stable first valid media skips placeholders and ignores geometry and active page', () => {
  const a = node('a', 'audio', { mediaUrl: 'https://example.test/a.wav' });
  const b = node('b', 'image', { mediaUrl: 'https://example.test/b.png' });
  assert.equal(summarizeCover([node('empty', 'image'), a, b]).nodeId, 'a');
  assert.equal(summarizeCover([b, a], ['a', 'b']).nodeId, 'a');
  assert.equal(projectCover([{ kind: 'empty' }, summarizeCover([a])]).kind, 'audio');
  assert.equal(summarizeCover([b], ['a', 'b']).nodeId, 'b');
});
test('typed media assets do not cross-fallback and video body is not image poster', () => {
  assert.equal(summarizeCover([node('a', 'image', { mediaAssets: [{ type: 'video', url: 'https://example.test/v.mp4' }] })]).kind, 'empty');
  const video = summarizeCover([node('a', 'video', { mediaUrl: 'https://example.test/v.mp4', thumbnailUrl: 'https://example.test/p.jpg' })]);
  assert.equal(video.thumbnailUrl, 'https://example.test/p.jpg');
  assert.equal(video.mediaUrl, 'https://example.test/v.mp4');
  assert.equal(summarizeCover([node('a', 'video', { mediaUrl: 'https://example.test/v.mp4' })]).thumbnailUrl, undefined);
});
test('local offline media stays typed unavailable; transient URLs never persist', () => {
  for (const url of ['blob:x', 'file:///tmp/private.png', 'javascript:alert(1)', '/tmp/private.png', 'data:image/png;base64,abc']) assert.equal(coverUrl(url), undefined);
  assert.deepEqual(summarizeCover([node('a', 'image', { realPath: '/private/a.png' })]), { kind: 'image', nodeId: 'a', unavailable: true });
  assert.equal(projectCover([{ kind: 'empty', unavailable: true }]).unavailable, true);
});
test('visual items collect up to 3 unique images or videos in stable order and skip audio/offline', () => {
  const img1 = node('i1', 'image', { mediaUrl: 'https://example.test/1.png' });
  const imgDup = node('i1_dup', 'image', { mediaUrl: 'https://example.test/1.png' });
  const audio = node('au', 'audio', { mediaUrl: 'https://example.test/a.wav' });
  const offline = node('off', 'image', { realPath: '/private/off.png' });
  const vid = node('v1', 'video', { mediaUrl: 'https://example.test/v1.mp4', thumbnailUrl: 'https://example.test/v1.jpg' });
  const img2 = node('i2', 'image', { mediaUrl: 'https://example.test/2.png' });
  const img3 = node('i3', 'image', { mediaUrl: 'https://example.test/3.png' });

  const one = summarizeCover([img1]);
  assert.equal(one.items.length, 1);
  assert.equal(one.items[0].mediaUrl, 'https://example.test/1.png');

  const two = summarizeCover([offline, audio, img1, imgDup, vid], ['off', 'au', 'i1', 'i1_dup', 'v1']);
  assert.equal(two.kind, 'audio');
  assert.deepEqual(two.items.map((item) => [item.kind, item.mediaUrl, item.thumbnailUrl]), [
    ['image', 'https://example.test/1.png', 'https://example.test/1.png'],
    ['video', 'https://example.test/v1.mp4', 'https://example.test/v1.jpg'],
  ]);

  const capped = summarizeCover([img3, img2, vid, img1], ['i1', 'v1', 'i2', 'i3']);
  assert.equal(capped.items.length, 3);
  assert.deepEqual(capped.items.map((item) => item.nodeId), ['i1', 'v1', 'i2']);

  assert.equal(summarizeCover([audio]).items, undefined);
  assert.equal(summarizeCover([node('t', 'text', { content: 'hi' })]).items, undefined);
  assert.equal(summarizeCover([]).items, undefined);
});
test('multi-asset node expands typed mediaAssets and avoids duplicating video node poster', () => {
  const batchImage = node('batch', 'image', {
    mediaAssets: [
      { type: 'image', url: 'https://example.test/b1.png', assetId: 'a1' },
      { type: 'image', url: 'https://example.test/b2.png', assetId: 'a2' },
      { type: 'video', url: 'https://example.test/wrong-type.mp4' },
      { type: 'image', url: 'https://example.test/b3.png', assetId: 'a3' },
      { type: 'image', url: 'https://example.test/b4.png', assetId: 'a4' },
    ],
  });
  const imageSummary = summarizeCover([batchImage]);
  assert.deepEqual(imageSummary.items.map((item) => item.mediaUrl), [
    'https://example.test/b1.png',
    'https://example.test/b2.png',
    'https://example.test/b3.png',
  ]);

  const batchVideo = node('vbatch', 'video', {
    thumbnailUrl: 'https://example.test/poster0.jpg',
    mediaAssets: [
      { type: 'video', url: 'https://example.test/v0.mp4' },
      { type: 'video', url: 'https://example.test/v1.mp4' },
      { type: 'video', url: 'https://example.test/v2.mp4', thumbnail: 'https://example.test/poster2.jpg' },
    ],
  });
  const videoSummary = summarizeCover([batchVideo]);
  assert.deepEqual(videoSummary.items.map((item) => item.thumbnailUrl), [
    'https://example.test/poster0.jpg',
    undefined,
    'https://example.test/poster2.jpg',
  ]);
});
