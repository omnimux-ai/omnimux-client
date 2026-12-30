import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatMediaDuration, getSafeDownloadUrl, getSafePreviewMediaUrl } from './fullscreen-utils.js';
import { FULLSCREEN_PREVIEW_CSS } from './fullscreen-preview-styles.js';
import { buildSlotPreviewPayload, resolveSlotMediaType } from './slot-preview.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('media slot card preview helpers and contracts (#1650)', () => {
  it('resolves canonical media type from slot.type first and MIME prefix second', () => {
    assert.equal(resolveSlotMediaType({ type: 'audio' }, { type: 'application/octet-stream' }), 'audio');
    assert.equal(resolveSlotMediaType({ type: 'video' }, { type: 'video/mp4' }), 'video');
    assert.equal(resolveSlotMediaType({ type: 'image' }, { type: 'image/png' }), 'image');
    assert.equal(resolveSlotMediaType({}, { type: 'audio/mpeg' }), 'audio');
    assert.equal(resolveSlotMediaType({}, { mime: 'video/webm' }), 'video');
    assert.equal(resolveSlotMediaType({}, { name: 'clip.mp4' }), 'video');
    assert.equal(resolveSlotMediaType({}, { name: 'voice.wav' }), 'audio');
    assert.equal(resolveSlotMediaType({}, { type: 'image/webp' }), 'image');
  });

  it('allows safe preview media URLs and rejects unsafe schemes', () => {
    assert.equal(getSafePreviewMediaUrl('/omnimux-workflow/api/local-file?path=a.mp4'), '/omnimux-workflow/api/local-file?path=a.mp4');
    assert.equal(getSafePreviewMediaUrl('https://example.test/img.png'), 'https://example.test/img.png');
    assert.equal(getSafePreviewMediaUrl('blob:https://app.local/audio-1'), 'blob:https://app.local/audio-1');
    assert.equal(getSafePreviewMediaUrl('data:image/svg+xml;charset=utf-8,%3Csvg/%3E'), 'data:image/svg+xml;charset=utf-8,%3Csvg/%3E');
    assert.equal(getSafePreviewMediaUrl('data:audio/wav;base64,AAAA'), 'data:audio/wav;base64,AAAA');
    assert.equal(getSafePreviewMediaUrl('data:video/webm;base64,AAAA'), 'data:video/webm;base64,AAAA');
    assert.equal(getSafePreviewMediaUrl('//evil.example/a.png'), '');
    assert.equal(getSafePreviewMediaUrl('javascript:alert(1)'), '');
    assert.equal(getSafePreviewMediaUrl('data:text/html;base64,PGh0bWw+'), '');
    assert.equal(getSafeDownloadUrl('data:audio/wav;base64,AAAA'), 'data:audio/wav;base64,AAAA');
    assert.equal(getSafeDownloadUrl('data:video/mp4;base64,AAAA'), 'data:video/mp4;base64,AAAA');
    assert.equal(getSafeDownloadUrl('data:image/svg+xml;base64,AAAA'), '');
  });

  it('formats media duration safely', () => {
    assert.equal(formatMediaDuration(0), '');
    assert.equal(formatMediaDuration(Number.NaN), '');
    assert.equal(formatMediaDuration(0.4), '00:01');
    assert.equal(formatMediaDuration(8.4), '00:08');
    assert.equal(formatMediaDuration(125), '02:05');
    assert.equal(formatMediaDuration(3661), '1:01:01');
  });

  it('builds ordered mixed-media payload with collision-free IDs and safe filtering', () => {
    const firstSlot = { key: 'image:first_frame:first_frame', type: 'image', label: '首帧' };
    const lastSlot = { key: 'image:last_frame:last_frame', type: 'image', label: '尾帧' };
    const videoSlot = { key: 'video:ref:ref', type: 'video', label: '参考视频' };
    const audioSlot = { key: 'audio:ref:ref', type: 'audio', label: '配音' };
    const bucketKey = (slot) => `k:${slot.key}`;
    const sharedUrl = 'https://example.test/shared.png';

    const buckets = {
      'k:image:first_frame:first_frame': [
        { id: 'dup', name: '帧图.png', type: 'image/png', url: sharedUrl },
        { id: 'bad', name: 'bad.png', type: 'image/png', url: 'javascript:alert(1)' },
      ],
      'k:image:last_frame:last_frame': [
        { id: 'dup', name: '尾帧图.png', type: 'image/png', url: sharedUrl },
      ],
      'k:video:ref:ref': [
        {
          id: 'v1',
          name: '样片.mp4',
          type: 'video/mp4',
          url: 'https://example.test/sample.mp4',
          thumbUrl: 'https://example.test/poster.jpg',
          durationSec: 12,
        },
      ],
      'k:audio:ref:ref': [
        {
          id: 'a1',
          name: '口播.wav',
          type: 'audio/wav',
          url: 'blob:https://app.local/a1',
          durationSec: 4.5,
        },
      ],
    };

    const payload = buildSlotPreviewPayload({
      shownSlots: [firstSlot, lastSlot, videoSlot, audioSlot],
      buckets,
      bucketKey,
      targetSlot: lastSlot,
      targetItem: buckets['k:image:last_frame:last_frame'].at(0),
      targetIndex: 0,
    });

    assert.ok(payload, 'should return preview payload');
    assert.equal(payload.source, 'composer-slot');
    assert.equal(payload.items.length, 4, 'unsafe javascript URL must be filtered out');
    assert.deepEqual(
      payload.items.map((item) => item.type),
      ['image', 'image', 'video', 'audio'],
    );
    const ids = new Set(payload.items.map((item) => item.id));
    assert.equal(ids.size, 4, 'duplicate URLs across slots must have unique preview IDs');
    assert.equal(payload.activeId, payload.items.at(1).id);
    assert.equal(payload.items.at(2).posterUrl, 'https://example.test/poster.jpg');
    assert.equal(payload.items.at(3).type, 'audio');
    assert.equal(payload.items.at(3).durationSec, 4.5);

    const badPayload = buildSlotPreviewPayload({
      shownSlots: [firstSlot],
      buckets,
      bucketKey,
      targetSlot: firstSlot,
      targetItem: buckets['k:image:first_frame:first_frame'].at(1),
      targetIndex: 1,
    });
    assert.equal(badPayload, null, 'clicking an item with unsafe URL must return null');

    const dupUnsafePayload = buildSlotPreviewPayload({
      shownSlots: [firstSlot],
      buckets: {
        'k:image:first_frame:first_frame': [
          { id: 'same', name: 'bad.png', type: 'image/png', url: 'javascript:alert(1)' },
          { id: 'same', name: 'ok.png', type: 'image/png', url: sharedUrl },
        ],
      },
      bucketKey,
      targetSlot: firstSlot,
      targetItem: { id: 'same', name: 'bad.png', type: 'image/png', url: 'javascript:alert(1)' },
      targetIndex: 0,
    });
    assert.equal(dupUnsafePayload, null, 'clicking unsafe index 0 with duplicate id must not fall through to index 1');
  });

  it('keeps component boundaries clean with no circular import and no backdrop-filter', () => {
    const composerSrc = readFileSync(join(here, 'MediaViewerComposer.jsx'), 'utf8');
    const slotSrc = readFileSync(join(here, 'MediaSlotGroup.jsx'), 'utf8');
    const previewSrc = readFileSync(join(here, 'FullscreenImagePreview.jsx'), 'utf8');

    assert.doesNotMatch(composerSrc, /FullscreenImagePreview/, 'MediaViewerComposer must not import FullscreenImagePreview');
    assert.match(composerSrc, /onPreviewItem=\{handlePreviewSlotItem\}/);
    assert.match(composerSrc, /onPreviewSlotItems/);
    assert.match(slotSrc, /getSafePreviewMediaUrl\(item\?\.url\)/);
    assert.match(slotSrc, /className=\{`omx-slot-card-media\$\{canPreview \? ' is-previewable' : ''\}`\}/);
    assert.match(slotSrc, /role=\{canPreview \? 'button' : undefined\}/);
    assert.match(slotSrc, /event\.target !== event\.currentTarget/);
    assert.match(previewSrc, /omx-fp-audio-card/);
    assert.match(previewSrc, /omx-fp-overlay--nested/);
    assert.match(previewSrc, /if \(nestedSlotPreview\) return;/);
    assert.match(previewSrc, /controls=\{isSlotPreview\}/);
    assert.doesNotMatch(FULLSCREEN_PREVIEW_CSS, /backdrop-filter/);
    assert.match(FULLSCREEN_PREVIEW_CSS, /\.omx-fp-overlay--nested\s*\{[^}]*z-index:\s*2147482600;/s);
  });
});
