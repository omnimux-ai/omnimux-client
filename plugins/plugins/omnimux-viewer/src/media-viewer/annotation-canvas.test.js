import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANNOTATION_COLORS,
  compositeAnnotatedImage,
  compositeAnnotatedVideoFrame,
  dataUrlToPngFile,
  describeStrokeBoundsHint,
  formatMultiframeChatPrompt,
  formatVideoTimecode,
  normalizeStrokePoint,
  renderPinsToContext,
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
    fillRect: (x, y, w, h) => ops.push(['fillRect', x, y, w, h]),
    fillText: (text, x, y) => ops.push(['fillText', text, x, y]),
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

  it('formats video timecode and renders pins onto composite video frames', () => {
    assert.equal(formatVideoTimecode(-5), '00:00.0');
    assert.equal(formatVideoTimecode(8.64), '00:08.6');
    assert.equal(formatVideoTimecode(65.2), '01:05.2');

    const ctx = createFakeCtx();
    renderPinsToContext(ctx, 1000, 500, [{ index: 2, xPercent: 50, yPercent: 40 }]);
    assert.ok(ctx.ops.some((op) => op[0] === 'fillText' && op[1] === '2'));

    const videoEl = { videoWidth: 1920, videoHeight: 1080, currentTime: 4.5 };
    const created = { width: 0, height: 0, ctx: createFakeCtx() };
    const ok = compositeAnnotatedVideoFrame(
      videoEl,
      [{ kind: 'rect', points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.4 }] }],
      [{ index: 1, xPercent: 60, yPercent: 50, text: '瓶身高光' }],
      {
        timestampSec: 4.5,
        createCanvas: () => ({
          set width(v) { created.width = v; },
          get width() { return created.width; },
          set height(v) { created.height = v; },
          get height() { return created.height; },
          getContext: () => created.ctx,
          toDataURL: (mime) => `data:${mime};base64,AAAA`,
        }),
      },
    );
    assert.equal(created.width, 1280);
    assert.equal(created.height, 720);
    assert.equal(ok.dataUrl, 'data:image/png;base64,AAAA');
    assert.equal(ok.tainted, false);
    assert.ok(created.ctx.ops.some((op) => op[0] === 'fillText' && op[1] === '00:04.5'));
  });

  it('degrades cross-origin video frame export explicitly and formats zero-middot prompts', () => {
    const videoEl = { videoWidth: 640, videoHeight: 360, currentTime: 7.1 };
    const tainted = compositeAnnotatedVideoFrame(
      videoEl,
      [{ kind: 'rect', points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.6 }] }],
      [],
      {
        timestampSec: 7.1,
        createCanvas: () => ({
          width: 0,
          height: 0,
          getContext: () => createFakeCtx(),
          toDataURL: () => {
            const err = new Error('Tainted canvas');
            err.name = 'SecurityError';
            throw err;
          },
        }),
      },
    );
    assert.equal(tainted.dataUrl, null);
    assert.equal(tainted.tainted, true);
    assert.match(tainted.fallbackHint, /时间码 00:07\.1/);
    assert.match(tainted.fallbackHint, /框选: x 20%-80%, y 20%-60%/);

    const file = dataUrlToPngFile('data:image/png;base64,AAAA', 'frame-1.png');
    assert.equal(file.name, 'frame-1.png');
    assert.equal(file.type, 'image/png');

    const prompt = formatMultiframeChatPrompt({
      title: '成片.mp4',
      mediaType: 'video',
      frameNotes: [
        { timecode: '00:03.2', comment: '价格标签缩小', snapshotDataUrl: 'data:image/png;base64,AAAA', tainted: false, pins: [] },
        { timecode: '00:07.1', comment: '外链帧', snapshotDataUrl: null, tainted: true, fallbackHint: tainted.fallbackHint },
      ],
    });
    assert.equal(prompt.includes('\u00b7'), false);
    assert.match(prompt, /共 2 帧/);
    assert.match(prompt, /\[00:03\.2\] 价格标签缩小/);
    assert.match(prompt, /外链无法截帧/);
  });
});
