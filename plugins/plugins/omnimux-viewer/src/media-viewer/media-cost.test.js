import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estimateMediaPoints, formatEstimatedPoints } from './media-cost.js';

describe('media cost estimate', () => {
  it('multiplies the catalog estimate by the batch count', () => {
    assert.deepEqual(estimateMediaPoints({ points: 0.13, count: 2 }), { points: 0.26, text: '0.26' });
    assert.deepEqual(estimateMediaPoints({ points: 0.13, count: 4 }), { points: 0.52, text: '0.52' });
    assert.deepEqual(estimateMediaPoints({ points: 8, count: 2 }), { points: 16, text: '16' });
    assert.deepEqual(estimateMediaPoints({ points: 1, count: 2 }), { points: 2, text: '2' });
  });

  it('keeps two decimals below one point', () => {
    assert.deepEqual(estimateMediaPoints({ points: 0.01, count: 4 }), { points: 0.04, text: '0.04' });
    assert.deepEqual(estimateMediaPoints({ points: 0.004, count: 1 }), { points: 0, text: '<0.01' });
  });

  it('accepts a string batch value and clamps to at least one', () => {
    assert.deepEqual(estimateMediaPoints({ points: 2, count: '3' }), { points: 6, text: '6' });
    assert.deepEqual(estimateMediaPoints({ points: 2, count: '9' }), { points: 8, text: '8' });
    assert.deepEqual(estimateMediaPoints({ points: 2, count: '0' }), { points: 2, text: '2' });
    assert.deepEqual(estimateMediaPoints({ points: 2, count: undefined }), { points: 2, text: '2' });
  });

  it('returns null when the catalog has no numeric estimate', () => {
    assert.equal(estimateMediaPoints({ points: null, count: 2 }), null);
    assert.equal(estimateMediaPoints({ points: undefined }), null);
    assert.equal(estimateMediaPoints({ points: Number.NaN }), null);
    assert.equal(estimateMediaPoints({}), null);
  });

  it('formats points for display', () => {
    assert.equal(formatEstimatedPoints(0), '0');
    assert.equal(formatEstimatedPoints(0.5), '0.5');
    assert.equal(formatEstimatedPoints(1.25), '1.3');
    assert.equal(formatEstimatedPoints(16.6), '17');
    assert.equal(formatEstimatedPoints(-1), '');
    assert.equal(formatEstimatedPoints(Number.NaN), '');
  });

  it('computes tiered image pricing across dimensions and batch count', () => {
    const pricing = {
      quoteKind: 'tiered',
      billingMode: 'per_task',
      tiers: [
        { when: { resolution: '1K', quality: 'medium' }, points: 0.2 },
        { when: { resolution: '4K', quality: 'high' }, points: 1.6 },
      ],
    };
    assert.deepEqual(
      estimateMediaPoints({ pricing, kind: 'image', count: 2, dimensions: { resolution: '4K', quality: 'high' } }),
      { mode: 'exact', points: 3.2, text: '3.2' },
    );
    assert.equal(
      estimateMediaPoints({ pricing, kind: 'image', count: 1, dimensions: { resolution: '8K', quality: 'high' } }),
      null,
    );
  });

  it('computes per-second video pricing with explicit duration and /5s reference rate', () => {
    const pricing = {
      quoteKind: 'linear',
      quoteUnit: 'second',
      billingMode: 'per_second',
      effectiveUnitPriceUsd: 0.08,
      pointsEstimate: 4,
    };
    assert.deepEqual(
      estimateMediaPoints({ pricing, kind: 'video', duration: 10 }),
      { mode: 'exact', points: 8, text: '8' },
    );
    assert.deepEqual(
      estimateMediaPoints({ pricing, kind: 'video' }),
      { mode: 'rate', points: 4, text: '4', suffix: '/5秒' },
    );
  });

  it('returns range and note modes for structured quotes', () => {
    assert.deepEqual(
      estimateMediaPoints({
        pricing: { quoteKind: 'range', pointsRange: { min: 1.2, max: 3.4 } },
        kind: 'image',
        count: 1,
      }),
      { mode: 'range', min: 1.2, max: 3.4, text: '1.2–3.4' },
    );
    assert.deepEqual(
      estimateMediaPoints({
        pricing: { quoteKind: 'token', billingMode: 'per_token' },
        kind: 'video',
      }),
      { mode: 'note', text: '按词元计费' },
    );
  });
});
