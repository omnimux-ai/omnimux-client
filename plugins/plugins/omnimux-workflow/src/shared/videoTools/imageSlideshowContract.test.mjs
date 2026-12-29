import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_IMAGE_SLIDESHOW_DRAFT,
  IMAGE_SLIDESHOW_MAX_IMAGES,
  IMAGE_SLIDESHOW_MAX_TOTAL_DURATION_SECONDS,
  buildImageSlideshowNodeLabel,
  computeSlideshowTransitionDuration,
  estimateSlideshowDurationSeconds,
  normalizeImageSlideshowDraft,
  validateImageSlideshowDraft,
} from './imageSlideshowContract.ts';

test('normalizeImageSlideshowDraft and transition duration formula match slideshow.js', () => {
  assert.deepEqual(normalizeImageSlideshowDraft(), DEFAULT_IMAGE_SLIDESHOW_DRAFT);
  assert.equal(computeSlideshowTransitionDuration(0.2), 0.08);
  assert.equal(computeSlideshowTransitionDuration(1), 0.25);
  assert.equal(computeSlideshowTransitionDuration(2), 0.5);
  assert.equal(computeSlideshowTransitionDuration(10), 0.5);
  assert.equal(estimateSlideshowDurationSeconds(3, 2, 'none'), 6);
  // 3 * 2 - 2 * 0.5 = 5.0
  assert.equal(estimateSlideshowDurationSeconds(3, 2, 'fade'), 5);
  assert.equal(estimateSlideshowDurationSeconds(0, 2, 'fade'), null);
});

test('validateImageSlideshowDraft enforces image count, per-image duration, 600s cap, enums, and audio volume', () => {
  assert.equal(validateImageSlideshowDraft(1, DEFAULT_IMAGE_SLIDESHOW_DRAFT, false).reason, 'too_few_images');
  assert.equal(validateImageSlideshowDraft(IMAGE_SLIDESHOW_MAX_IMAGES + 1, DEFAULT_IMAGE_SLIDESHOW_DRAFT, false).reason, 'too_many_images');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, durationPerImage: 0.4 }, false).reason, 'invalid_duration');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, durationPerImage: 31 }, false).reason, 'invalid_duration');
  assert.equal(validateImageSlideshowDraft(25, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, durationPerImage: 25, transitionType: 'none' }, false).reason, 'total_too_long');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, resolution: '8k' }, false).reason, 'invalid_resolution');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, aspectRatio: '21:9' }, false).reason, 'invalid_aspect_ratio');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, transitionType: 'spin' }, false).reason, 'invalid_transition');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, audioVolume: 0 }, true).reason, 'invalid_volume');
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, audioVolume: 2.5 }, true).reason, 'invalid_volume');
  // audioVolume ignored when no audio is selected
  assert.equal(validateImageSlideshowDraft(2, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, audioVolume: 0 }, false).ok, true);
  // Exact 600s cap allowed
  const ok = validateImageSlideshowDraft(20, { ...DEFAULT_IMAGE_SLIDESHOW_DRAFT, durationPerImage: 30, transitionType: 'none' }, false);
  assert.equal(ok.ok, true);
  assert.equal(ok.estimatedDurationSeconds, IMAGE_SLIDESHOW_MAX_TOTAL_DURATION_SECONDS);
});

test('buildImageSlideshowNodeLabel never emits middot', () => {
  const label = buildImageSlideshowNodeLabel(4, '多图合视频');
  assert.equal(label, '多图合视频 4图');
  assert.equal(label.includes('·'), false);
});
