import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bhattacharyyaDistance,
  computeBlockMotionCurve,
  computeStructVec,
  computeThumbDims,
  computeWarpMap,
  detectAdaptiveCuts,
  dotVec,
  findUnitCuts,
  groupUnitPieces,
  hsvHistogram,
  parseFrameRate,
  rgbToGray,
  trimEdgeGlitches,
} from './frame-analysis.js'

function solidFrame(w, h, r, g, b) {
  const buf = new Uint8Array(w * h * 3)
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = r
    buf[i + 1] = g
    buf[i + 2] = b
  }
  return buf
}

function boxFrame(w, h, bg, fg, box) {
  const buf = solidFrame(w, h, bg[0], bg[1], bg[2])
  for (let y = box.y0; y < box.y1; y += 1) {
    if (y < 0 || y >= h) continue
    for (let x = box.x0; x < box.x1; x += 1) {
      if (x < 0 || x >= w) continue
      const p = (y * w + x) * 3
      buf[p] = fg[0]
      buf[p + 1] = fg[1]
      buf[p + 2] = fg[2]
    }
  }
  return buf
}

function checkerFrame(w, h, c1, c2, cell = 4) {
  const buf = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const c = ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0) ? c1 : c2
      const p = (y * w + x) * 3
      buf[p] = c[0]
      buf[p + 1] = c[1]
      buf[p + 2] = c[2]
    }
  }
  return buf
}

function blendFrame(a, b, alpha) {
  const out = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i += 1) {
    out[i] = Math.round(a[i] * (1 - alpha) + b[i] * alpha)
  }
  return out
}

test('frame-analysis: parseFrameRate and computeThumbDims', () => {
  assert.ok(Math.abs(parseFrameRate('30000/1001') - 29.97002997) < 0.001)
  assert.equal(parseFrameRate('24/1'), 24)
  assert.equal(parseFrameRate('25'), 25)
  assert.equal(parseFrameRate('0/0'), 30)
  assert.equal(parseFrameRate('bad'), 30)
  assert.deepEqual(computeThumbDims(1920, 1080, 96, 'width'), { width: 96, height: 54 })
  assert.deepEqual(computeThumbDims(1080, 1920, 96, 'short'), { width: 96, height: 172 })
})

test('frame-analysis: hsvHistogram, bhattacharyyaDistance, and computeStructVec', () => {
  const red = solidFrame(16, 16, 220, 20, 20)
  const blue = solidFrame(16, 16, 20, 20, 220)
  const hRed = hsvHistogram(red, 16, 16)
  const hBlue = hsvHistogram(blue, 16, 16)
  assert.ok(Math.abs(bhattacharyyaDistance(hRed, hRed)) < 1e-6)
  assert.ok(bhattacharyyaDistance(hRed, hBlue) > 0.9)

  const leftBar = boxFrame(32, 24, [20, 20, 20], [230, 230, 230], { x0: 0, y0: 0, x1: 12, y1: 24 })
  const leftBarDiffColor = boxFrame(32, 24, [10, 30, 50], [250, 200, 180], { x0: 0, y0: 0, x1: 12, y1: 24 })
  const rightBar = boxFrame(32, 24, [20, 20, 20], [230, 230, 230], { x0: 20, y0: 0, x1: 32, y1: 24 })
  const vLeft = computeStructVec(rgbToGray(leftBar, 32, 24), 32, 24, 16)
  const vLeft2 = computeStructVec(rgbToGray(leftBarDiffColor, 32, 24), 32, 24, 16)
  const vRight = computeStructVec(rgbToGray(rightBar, 32, 24), 32, 24, 16)
  assert.ok(dotVec(vLeft, vLeft2) > dotVec(vLeft, vRight), 'same layout should score higher than mirrored layout')
})

test('frame-analysis: computeBlockMotionCurve and computeWarpMap align shifted peaks', () => {
  const w = 24
  const h = 16
  const flat = Array.from({ length: 12 }, () => new Uint8Array(w * h).fill(100))
  assert.equal(computeBlockMotionCurve(flat, w, h).every((v) => v === 0), true)
  assert.equal(computeWarpMap(new Float32Array(12), new Float32Array(12)), null)
  assert.equal(computeWarpMap(new Float32Array(10).fill(1), new Float32Array(10).fill(1), { maxCells: 50 }), null)

  // Boundary 1-frame spike is clamped and interior moving block produces peak
  const makeMotionSeq = (len, burstAt) => {
    const seq = []
    for (let i = 0; i < len; i += 1) {
      const box = i >= burstAt && i < burstAt + 3
        ? { x0: 6 + (i - burstAt) * 4, y0: 4, x1: 12 + (i - burstAt) * 4, y1: 12 }
        : { x0: 2, y0: 4, x1: 8, y1: 12 }
      const fr = rgbToGray(boxFrame(w, h, [20, 20, 20], [220, 220, 220], box), w, h)
      seq.push(fr)
    }
    return seq
  }
  const refCurve = computeBlockMotionCurve(makeMotionSeq(18, 5), w, h)
  const genCurve = computeBlockMotionCurve(makeMotionSeq(24, 12), w, h)
  assert.ok(refCurve.some((v) => v === 1))
  assert.ok(genCurve.some((v) => v === 1))
  const path = computeWarpMap(refCurve, genCurve)
  assert.ok(Array.isArray(path) && path.length === 18)
  for (let i = 1; i < path.length; i += 1) {
    assert.ok(path[i] >= path[i - 1], 'warp path must be monotonic non-decreasing')
  }
})

test('frame-analysis: detectAdaptiveCuts catches hard cuts, same-luma flat flips, fades, dissolves, jump cuts and rejects 1-frame flash', () => {
  const w = 32
  const h = 24
  const fps = 10

  // 1) Same-luma flat hue flip: (255,0,0) luma ~76 vs (0,130,0) luma ~76
  const redFlat = solidFrame(w, h, 255, 0, 0)
  const greenFlat = solidFrame(w, h, 0, 130, 0)
  const flatSeq = [
    ...Array.from({ length: 12 }, () => redFlat),
    ...Array.from({ length: 12 }, () => greenFlat),
  ]
  const flatRes = detectAdaptiveCuts(flatSeq, w, h, fps)
  assert.equal(flatRes.cuts.length, 1, `expected 1 same-luma cut, got ${JSON.stringify(flatRes.cuts)}`)
  assert.ok(Math.abs(flatRes.cuts[0].frame - 12) <= 1)

  // 2) Checker hard cut
  const chkA = checkerFrame(w, h, [10, 10, 20], [230, 230, 240], 4)
  const chkB = checkerFrame(w, h, [220, 40, 40], [30, 180, 90], 8)
  const hardRes = detectAdaptiveCuts([
    ...Array.from({ length: 10 }, () => chkA),
    ...Array.from({ length: 10 }, () => chkB),
  ], w, h, fps)
  assert.equal(hardRes.cuts.length, 1)
  assert.equal(hardRes.cuts[0].kind, 'cut')

  // 3) 1-frame white flash inside steady shot must be rejected
  const white = solidFrame(w, h, 255, 255, 255)
  const flashSeq = [
    ...Array.from({ length: 10 }, () => chkA),
    white,
    ...Array.from({ length: 10 }, () => chkA),
  ]
  const flashRes = detectAdaptiveCuts(flashSeq, w, h, fps)
  assert.equal(flashRes.cuts.length, 0, `expected 0 cuts for 1-frame flash, got ${JSON.stringify(flashRes.cuts)}`)

  // 4) Smooth fade through black (gradual ramp avoids tripping hard-cut spikes)
  const black = solidFrame(w, h, 0, 0, 0)
  const fadeSeq = [
    ...Array.from({ length: 10 }, () => chkA),
    ...[0.2, 0.4, 0.6, 0.8].map((a) => blendFrame(chkA, black, a)),
    black,
    black,
    black,
    ...[0.8, 0.6, 0.4, 0.2].map((a) => blendFrame(chkB, black, a)),
    ...Array.from({ length: 10 }, () => chkB),
  ]
  const fadeRes = detectAdaptiveCuts(fadeSeq, w, h, fps)
  assert.ok(fadeRes.cuts.some((c) => c.kind === 'fade'), `expected fade cut, got ${JSON.stringify(fadeRes.cuts)}`)

  // 5) Linear dissolve between distinct patterns
  const dissolveSeq = [
    ...Array.from({ length: 12 }, () => chkA),
    ...[0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((a) => blendFrame(chkA, chkB, a)),
    ...Array.from({ length: 12 }, () => chkB),
  ]
  const dissolveRes = detectAdaptiveCuts(dissolveSeq, w, h, fps, { threshold: 0.45 })
  assert.ok(dissolveRes.cuts.some((c) => c.kind === 'dissolve'), `expected dissolve cut, got ${JSON.stringify(dissolveRes.cuts)}`)

  // 6) Talking-head jump cut (same background, central subject jumps and stays)
  const bg = [30, 30, 35]
  const poseA = boxFrame(w, h, bg, [215, 200, 185], { x0: 8, y0: 4, x1: 18, y1: 20 })
  const poseB = boxFrame(w, h, bg, [215, 200, 185], { x0: 15, y0: 4, x1: 25, y1: 20 })
  const jumpRes = detectAdaptiveCuts([
    ...Array.from({ length: 10 }, () => poseA),
    ...Array.from({ length: 10 }, () => poseB),
  ], w, h, fps)
  assert.equal(jumpRes.cuts.length, 1, `expected 1 jump cut, got ${JSON.stringify(jumpRes.cuts)}`)
  assert.equal(jumpRes.cuts[0].kind, 'jump')

  // 7) Hard cut immediately before a fade-out must NOT be swallowed by fade ramp merging
  const brightScene = solidFrame(w, h, 220, 220, 220)
  const midScene = solidFrame(w, h, 100, 100, 100)
  const cutBeforeFade = [
    ...Array.from({ length: 12 }, () => brightScene),
    midScene,
    solidFrame(w, h, 70, 70, 70),
    solidFrame(w, h, 40, 40, 40),
    solidFrame(w, h, 15, 15, 15),
    black,
    black,
    black,
    ...Array.from({ length: 8 }, () => chkB),
  ]
  const cutFadeRes = detectAdaptiveCuts(cutBeforeFade, w, h, fps)
  assert.ok(cutFadeRes.cuts.some((c) => c.frame === 12 && c.kind === 'cut'), `expected hard cut at 12 preserved, got ${JSON.stringify(cutFadeRes.cuts)}`)
  assert.ok(cutFadeRes.cuts.some((c) => c.kind === 'fade'), `expected fade boundary preserved, got ${JSON.stringify(cutFadeRes.cuts)}`)

  // 8) computeWarpMap clamps r <= 3 even when maxSpeedup > 3
  const rC = computeBlockMotionCurve(makeMotionSeqForWarp(16, 4), 24, 16)
  const gC = computeBlockMotionCurve(makeMotionSeqForWarp(32, 12), 24, 16)
  const fastWarp = computeWarpMap(rC, gC, { maxSpeedup: 5 })
  assert.ok(Array.isArray(fastWarp) && fastWarp.length === 16)
})

function makeMotionSeqForWarp(len, burstAt) {
  const seq = []
  for (let i = 0; i < len; i += 1) {
    const box = i >= burstAt && i < burstAt + 3
      ? { x0: 4 + (i - burstAt) * 4, y0: 4, x1: 10 + (i - burstAt) * 4, y1: 12 }
      : { x0: 2, y0: 4, x1: 8, y1: 12 }
    seq.push(rgbToGray(boxFrame(24, 16, [20, 20, 20], [220, 220, 220], box), 24, 16))
  }
  return seq
}

test('frame-analysis: findUnitCuts, groupUnitPieces, and trimEdgeGlitches', () => {
  const w = 24
  const h = 16
  const fps = 10
  const s1 = solidFrame(w, h, 220, 20, 20)
  const s2 = solidFrame(w, h, 20, 220, 20)
  const s3 = solidFrame(w, h, 20, 20, 220)
  const frames = [
    ...Array.from({ length: 10 }, () => s1),
    ...Array.from({ length: 14 }, () => s2),
    ...Array.from({ length: 10 }, () => s3),
  ]
  const cuts = findUnitCuts(frames, w, h, fps, 2)
  assert.equal(cuts.length, 2)
  assert.ok(Math.abs(cuts[0].frame - 10) <= 1)
  assert.ok(Math.abs(cuts[1].frame - 24) <= 1)

  const pieces = [[0, 2], [2, 12], [12, 20], [20, 32]]
  const pieceVecs = [
    new Float32Array([0, 1]),
    new Float32Array([1, 0]),
    new Float32Array([0.98, 0.05]),
    new Float32Array([0, 1]),
  ]
  const refVecs = [new Float32Array([1, 0]), new Float32Array([0, 1])]
  const grouped = groupUnitPieces(pieces, 2, [0.3, 0.75], [0.6, 0.4], refVecs, pieceVecs)
  assert.ok(grouped && grouped.length === 2)
  const trimmed = trimEdgeGlitches(grouped, 4)
  assert.equal(trimmed[0].startFrame, 2, 'leading 2-frame glitch piece should be trimmed')
  assert.equal(trimmed[0].trimmedEdgeGlitch, true)
  assert.equal(trimmed[1].endFrame, 32)
})
