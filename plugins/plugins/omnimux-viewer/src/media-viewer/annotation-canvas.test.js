import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANNOTATION_COLORS,
  compositeAnnotatedImage,
  describeStrokeBoundsHint,
  normalizeStrokePoint,
  renderStrokesToContext,
} from './annotation-canvas.js';

function createFakeCtx() {
  const ops = [];
  return {
    ops,
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
    save: () => ops.push(['save']),
    restore: () => ops.push(['restore']),
    beginPath: () => ops.push(['beginPath']),
    moveTo: (x, y) => ops.push(['moveTo', x, y]),
    lineTo: (x, y) => ops.push(['lineTo', x, y]),
    stroke: () => ops.push(['stroke', undefined]),
    strokeRect: (x, y, w, h) => ops.push(['strokeRect', x, y, w, h]),
    arc: (x, y, r) => ops.push(['arc', x, y, r]),
    fill: () => ops.push(['fill']),
    drawImage: (...args) => ops.push(['drawImage', ...args]),
  };
}

describe('annotation-canvas vector helpers', () => {
  it('clamps normalized points and renders freehand + rect strokes at target dimensions', () => {
    assert.deepEqual(normalizeStrokePoint({ x: -0.2, y: 1.8 }), { x: 0, y: 1 });
    assert.equal(ANNOTATION_COLORS.length, 3);

    const ctx = createFakeCtx();
    renderStrokesToContext(ctx, 1000, 500, [
      { kind: 'freehand', color: '#2563eb', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.6 }] },
      { kind: 'rect', color: '#ef4444', points: [{ x: 0.5, y: 0.2 }, { x: 0.8, y: 0.7 }] },
    ]);

    assert.ok(ctx.ops.some((op) => op[0] === 'moveTo' && Math.abs(op[1] - 100) < 1e-6 && Math.abs(op[2] - 100) < 1e-6));
    assert.ok(ctx.ops.some((op) => op[0] === 'lineTo' && Math.abs(op[1] - 400) < 1e-6 && Math.abs(op[2] - 300) < 1e-6));
    assert.ok(ctx.ops.some((op) => op[0] === 'strokeRect' && Math.abs(op[1] - 500) < 1e-6 && Math.abs(op[2] - 100) < 1e-6 && Math.abs(op[3] - 300) < 1e-6 && Math.abs(op[4] - 250) < 1e-6));
  });

  it('builds readable normalized bounds hint for fallback degradation', () => {
    const hint = describeStrokeBoundsHint([
      { kind: 'rect', points: [{ x: 0.12, y: 0.2 }, { x: 0.58, y: 0.64 }] },
      { kind: 'freehand', points: [{ x: 0.7, y: 0.1 }, { x: 0.9, y: 0.4 }] },
    ]);
    assert.match(hint, /框选: x 12%-58%, y 20%-64%/);
    assert.match(hint, /涂鸦: x 70%-90%, y 10%-40%/);
  });

  it('composites clean image into PNG data URL and falls back to JPEG when PNG exceeds maxBytes', () => {
    const imgEl = { naturalWidth: 800, naturalHeight: 600 };
    const strokes = [{ kind: 'rect', points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.5 }] }];

    const okResult = compositeAnnotatedImage(imgEl, strokes, {
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => createFakeCtx(),
        toDataURL: (mime) => `data:${mime};base64,AAAA`,
      }),
    });
    assert.equal(okResult.dataUrl, 'data:image/png;base64,AAAA');
    assert.equal(okResult.mime, 'image/png');
    assert.equal(okResult.tainted, false);

    const bigBase64 = 'A'.repeat(200);
    const jpegResult = compositeAnnotatedImage(imgEl, strokes, {
      maxBytes: 100,
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => createFakeCtx(),
        toDataURL: (mime) => (mime === 'image/png' ? `data:image/png;base64,${bigBase64}` : 'data:image/jpeg;base64,BBBB'),
      }),
    });
    assert.equal(jpegResult.dataUrl, 'data:image/jpeg;base64,BBBB');
    assert.equal(jpegResult.mime, 'image/jpeg');
  });

  it('returns explicit tainted degradation with fallbackHint on cross-origin SecurityError', () => {
    const imgEl = { naturalWidth: 800, naturalHeight: 600 };
    const strokes = [{ kind: 'rect', points: [{ x: 0.2, y: 0.3 }, { x: 0.7, y: 0.8 }] }];
    const result = compositeAnnotatedImage(imgEl, strokes, {
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => createFakeCtx(),
        toDataURL: () => {
          const err = new Error('Tainted canvases may not be exported.');
          err.name = 'SecurityError';
          throw err;
        },
      }),
    });

    assert.equal(result.dataUrl, null);
    assert.equal(result.tainted, true);
    assert.match(result.fallbackHint, /框选: x 20%-70%, y 30%-80%/);
  });
});
