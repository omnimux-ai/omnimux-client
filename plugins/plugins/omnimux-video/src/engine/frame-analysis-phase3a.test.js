import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectAdaptiveCuts, rgbToGray } from './frame-analysis.js'
import {
  classifyProductionClassHeuristic,
  classifyTransitionSpan,
  computeRhythmCurve,
  computeSpatialForensics,
  detectContentCropBox,
  detectDuplicateCadence,
  detectPersistentOverlays,
  detectSameClipDuplicates,
  estimateStillMotionParams,
  scoreFramePairsDiff,
} from './forensics-math.js'

function makeRgb(w, h, fn) {
  const buf = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b] = fn(x, y)
      const p = (y * w + x) * 3
      buf[p] = r; buf[p + 1] = g; buf[p + 2] = b
    }
  }
  return buf
}

function makeGray(w, h, fn) {
  const buf = new Uint8Array(w * h)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      buf[y * w + x] = Math.max(0, Math.min(255, Math.round(fn(x, y))))
    }
  }
  return buf
}

function pseudoNoise(x, y, seed = 1) {
  const s = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43758.5453
  return s - Math.floor(s)
}

test('detectContentCropBox finds active area inside letterboxed frames', () => {
  const w = 96; const h = 96
  const frames = Array.from({ length: 12 }, (_, t) => makeGray(w, h, (x, y) => {
    if (y < 16 || y >= 80) return 0
    return (x + t * 11) % 255
  }))
  const box = detectContentCropBox(frames, w, h, 4)
  assert.equal(box.hasBorders, true)
  assert.ok(box.y >= 14 && box.y <= 18, `expected y~16, got ${box.y}`)
  assert.ok(box.height >= 60 && box.height <= 68, `expected h~64, got ${box.height}`)
})

test('detectDuplicateCadence distinguishes 24->30 pattern, native 30fps, and static shots', () => {
  const w = 48; const h = 36
  // 24->30 pattern: every 5th frame duplicates the previous frame (gap between duplicates = 5)
  const uniqueFrames = Array.from({ length: 30 }, (_, t) => makeGray(w, h, (x, y) => (x * 5 + y * 3 + t * 23) % 255))
  const pullDown = []
  for (let i = 0; i < 30; i += 1) {
    pullDown.push(uniqueFrames[i])
    if ((i + 1) % 4 === 0) pullDown.push(uniqueFrames[i])
  }
  const cad30 = detectDuplicateCadence(pullDown, 30)
  assert.equal(cad30.is24To30Cadence, true)
  assert.equal(cad30.period, 5)
  assert.equal(cad30.staticShot, false)

  const native30 = detectDuplicateCadence(uniqueFrames, 30)
  assert.equal(native30.is24To30Cadence, false)
  assert.equal(native30.staticShot, false)

  const frozen = Array.from({ length: 20 }, () => uniqueFrames[0])
  const cadStatic = detectDuplicateCadence(frozen, 30)
  assert.equal(cadStatic.staticShot, true)
  assert.equal(cadStatic.is24To30Cadence, false)
})

test('computeSpatialForensics separates flat graphics from noisy footage and measures lighting/grade', () => {
  const w = 96; const h = 64
  const flatRgb = makeRgb(w, h, (x, y) => {
    if (x < 48 && y < 32) return [240, 240, 240]
    if (x >= 48 && y < 32) return [40, 120, 220]
    return [240, 240, 240]
  })
  const flatG = rgbToGray(flatRgb, w, h)
  const flatStats = computeSpatialForensics(flatRgb, flatG, w, h)
  assert.ok(flatStats.litFlat > 0.7, `expected high litFlat, got ${flatStats.litFlat}`)
  assert.ok(flatStats.palette95 <= 5, `expected tiny palette95, got ${flatStats.palette95}`)
  assert.ok(flatStats.axisEdgeRatio > 0.8, `expected axis edges, got ${flatStats.axisEdgeRatio}`)
  assert.ok(flatStats.noiseSigma < 0.5)

  const noisyRgb = makeRgb(w, h, (x, y) => {
    const base = 110 + (x / w) * 80
    const n1 = (pseudoNoise(x, y, 1) - 0.5) * 18
    const n2 = (pseudoNoise(x, y, 2) - 0.5) * 18
    const n3 = (pseudoNoise(x, y, 3) - 0.5) * 18
    return [
      Math.max(0, Math.min(255, Math.round(base + 24 + n1))),
      Math.max(0, Math.min(255, Math.round(base + 8 + n2))),
      Math.max(0, Math.min(255, Math.round(base - 4 + n3))),
    ]
  })
  const noisyG = rgbToGray(noisyRgb, w, h)
  const noisyStats = computeSpatialForensics(noisyRgb, noisyG, w, h)
  assert.ok(noisyStats.noiseSigma > 1.5, `expected high noiseSigma, got ${noisyStats.noiseSigma}`)
  assert.equal(noisyStats.keyLightSide, 'right')
  assert.equal(noisyStats.colorGradeStyle, 'warm')
  assert.ok(noisyStats.palette95 > 20, `expected rich palette95, got ${noisyStats.palette95}`)
})

test('estimateStillMotionParams detects synthetic horizontal pan as still_motion', () => {
  const w = 96; const h = 72
  const fps = 10
  // Rich non-repeating texture so block matching is unambiguous
  const tex = (tx, ty) => (Math.sin(tx * 0.25) * 60 + Math.cos(ty * 0.31) * 60 + Math.sin((tx + ty) * 0.17) * 50 + 128)
  const frames = Array.from({ length: 12 }, (_, t) => makeGray(w, h, (x, y) => tex(x + t * 2, y)))
  const mot = estimateStillMotionParams(frames, w, h, fps)
  assert.equal(mot.isStillMotion, true, JSON.stringify(mot))
  assert.equal(mot.cameraMode, 'still_motion')
  assert.ok(mot.panXPerSecond > 0.1 && mot.panXPerSecond < 0.35, `unexpected panXPerSecond=${mot.panXPerSecond}`)
})

test('detectPersistentOverlays catches static bottom subtitle band surviving hard cuts', () => {
  const w = 96; const h = 96
  const scenes = [
    (x, y) => ((x + y) % 2 === 0 ? [20, 90, 200] : [30, 110, 220]),
    (x, y) => ((x * 2 + y) % 3 === 0 ? [210, 60, 50] : [180, 40, 40]),
    (x, y) => ((x + y * 3) % 4 === 0 ? [40, 180, 90] : [30, 150, 70]),
  ]
  const rgbFrames = []
  for (let i = 0; i < 30; i += 1) {
    const sc = scenes[Math.floor(i / 10)]
    rgbFrames.push(makeRgb(w, h, (x, y) => {
      // Static white/black subtitle band across y in [76, 88], x in [12, 84]
      if (y >= 76 && y < 88 && x >= 12 && x < 84) {
        return (x % 8 < 4) ? [250, 250, 250] : [30, 30, 30]
      }
      return sc(x, y)
    }))
  }
  const grayFrames = rgbFrames.map((r) => rgbToGray(r, w, h))
  const overlays = detectPersistentOverlays(rgbFrames, grayFrames, w, h, [10, 20])
  assert.ok(overlays.some((o) => o.kindHint === 'subtitle_band' && o.persistent === true), JSON.stringify(overlays))
})

test('detectSameClipDuplicates links repeated shots and computeRhythmCurve detects peaks', () => {
  const w = 64; const h = 48
  const shotA = makeRgb(w, h, (x, y) => [Math.min(255, x * 4), Math.min(255, y * 5), 100])
  const shotB = makeRgb(w, h, (x, y) => [200, Math.min(255, (64 - x) * 4), 40])
  const rgbFrames = [
    ...Array(6).fill(shotA),
    ...Array(6).fill(shotB),
    ...Array(6).fill(shotA),
  ]
  const shots = [
    { index: 1, startFrame: 0, endFrame: 6 },
    { index: 2, startFrame: 6, endFrame: 12 },
    { index: 3, startFrame: 12, endFrame: 18 },
  ]
  const { shotLinks, duplicateGroups } = detectSameClipDuplicates(rgbFrames, w, h, shots)
  assert.equal(shotLinks[3]?.sameClipAs, 1)
  assert.equal(duplicateGroups.length, 1)
  assert.deepEqual(duplicateGroups[0].duplicateShots, [3])

  const grayFrames = rgbFrames.map((r) => rgbToGray(r, w, h))
  const curve = computeRhythmCurve(grayFrames, w, h, 10, 0.25)
  assert.ok(curve.values.length >= 6)
  assert.ok(Math.max(...curve.values) === 1)
})

test('classifyTransitionSpan distinguishes flash, fade, dissolve, wipe, and blur', () => {
  const w = 64; const h = 48; const fps = 10
  const texA = makeGray(w, h, (x, y) => (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? 40 : 180)
  const texB = makeGray(w, h, (x, y) => (x * 3 + y * 5) % 200 + 20)
  const avg = (arr) => arr.map((f) => f.reduce((s, v) => s + v, 0) / f.length)

  // Flash
  const flashSeq = [
    ...Array(6).fill(texA),
    makeGray(w, h, () => 252),
    makeGray(w, h, () => 250),
    ...Array(6).fill(texB),
  ]
  assert.equal(classifyTransitionSpan(flashSeq, avg(flashSeq), w, h, 6, 'cut', fps).type, 'flash')

  // Fade through black
  const fadeSeq = []
  for (let i = 0; i < 6; i += 1) fadeSeq.push(texA)
  for (let i = 1; i <= 4; i += 1) fadeSeq.push(texA.map((v) => Math.round(v * (1 - i / 4))))
  fadeSeq.push(makeGray(w, h, () => 0))
  for (let i = 1; i <= 4; i += 1) fadeSeq.push(texB.map((v) => Math.round(v * (i / 4))))
  for (let i = 0; i < 6; i += 1) fadeSeq.push(texB)
  const fadeRes = classifyTransitionSpan(fadeSeq, avg(fadeSeq), w, h, 10, 'fade', fps)
  assert.equal(fadeRes.type, 'fade')
  assert.equal(fadeRes.via, 'black')

  // Dissolve
  const disSeq = []
  for (let i = 0; i < 6; i += 1) disSeq.push(texA)
  for (let i = 1; i <= 5; i += 1) {
    const a = i / 6
    disSeq.push(texA.map((v, p) => Math.round(v * (1 - a) + texB[p] * a)))
  }
  for (let i = 0; i < 6; i += 1) disSeq.push(texB)
  assert.equal(classifyTransitionSpan(disSeq, avg(disSeq), w, h, 8, 'dissolve', fps).type, 'dissolve')

  // Wipe left -> right
  const wipeSeq = []
  for (let i = 0; i < 6; i += 1) wipeSeq.push(texA)
  for (let i = 1; i <= 6; i += 1) {
    const splitX = Math.floor((w * i) / 7)
    wipeSeq.push(makeGray(w, h, (x, y) => (x < splitX ? texB[y * w + x] : texA[y * w + x])))
  }
  for (let i = 0; i < 6; i += 1) wipeSeq.push(texB)
  const wipeRes = classifyTransitionSpan(wipeSeq, avg(wipeSeq), w, h, 9, 'cut', fps)
  assert.equal(wipeRes.type, 'wipe')
  assert.equal(wipeRes.direction, 'right')

  // Blur dip (smooth flat mid frames without linear blend or flash)
  const blurSeq = []
  for (let i = 0; i < 6; i += 1) blurSeq.push(texA)
  for (let i = 0; i < 5; i += 1) blurSeq.push(makeGray(w, h, () => 115 + i * 2))
  for (let i = 0; i < 6; i += 1) blurSeq.push(texB)
  const blurRes = classifyTransitionSpan(blurSeq, avg(blurSeq), w, h, 8, 'cut', fps)
  assert.equal(blurRes.type, 'blur')

  // Spin (rotating textured pattern)
  const sw = 96; const sh = 72
  const rotTex = (tx, ty) => Math.sin(tx * 0.25) * 55 + Math.cos(ty * 0.31) * 55 + Math.sin((tx + ty) * 0.17) * 45 + 128
  const makeRot = (rad) => makeGray(sw, sh, (x, y) => {
    const px = x - sw / 2; const py = y - sh / 2
    const c = Math.cos(rad); const s = Math.sin(rad)
    return rotTex(px * c + py * s + sw / 2, -px * s + py * c + sh / 2)
  })
  const spinSeq = [
    ...Array(4).fill(makeRot(0)),
    ...Array.from({ length: 6 }, (_, i) => makeRot((i + 1) * 0.085)),
    ...Array(4).fill(makeRot(6 * 0.085)),
  ]
  const spinRes = classifyTransitionSpan(spinSeq, avg(spinSeq), sw, sh, 6, 'cut', fps)
  assert.equal(spinRes.type, 'spin')

  // Slide (horizontal translation, sharp)
  const slideSeq = [
    ...Array(4).fill(makeGray(sw, sh, (x, y) => rotTex(x, y))),
    ...Array.from({ length: 5 }, (_, i) => makeGray(sw, sh, (x, y) => rotTex(x - (i + 1) * 3, y))),
    ...Array(4).fill(makeGray(sw, sh, (x, y) => rotTex(x - 15, y))),
  ]
  const slideRes = classifyTransitionSpan(slideSeq, avg(slideSeq), sw, sh, 6, 'cut', fps)
  assert.equal(slideRes.type, 'slide')
  assert.equal(slideRes.direction, 'right')

  // Whip (horizontal translation + strong motion-blur sharpness dip on high-frequency texture)
  const sharpTex = (tx, ty) => Math.sin(tx * 0.25) * 45 + Math.cos(ty * 0.31) * 45 + (((Math.floor(tx / 2) + Math.floor(ty / 2)) % 2 === 0) ? 25 : -25) + 128
  const whipMid = (shift) => makeGray(sw, sh, (x, y) => {
    let sum = 0
    for (let dx = -5; dx <= 5; dx += 1) sum += sharpTex(x - shift + dx, y)
    return sum / 11
  })
  const whipSeq = [
    ...Array(5).fill(makeGray(sw, sh, (x, y) => sharpTex(x, y))),
    ...Array.from({ length: 5 }, (_, i) => whipMid((i + 1) * 4)),
    ...Array(5).fill(makeGray(sw, sh, (x, y) => sharpTex(x - 20, y))),
  ]
  const whipRes = classifyTransitionSpan(whipSeq, avg(whipSeq), sw, sh, 7, 'cut', fps)
  assert.equal(whipRes.type, 'whip')
  assert.equal(whipRes.direction, 'right')

  // Zoom (isotropic scale burst)
  const makeZoom = (scale) => makeGray(sw, sh, (x, y) => rotTex((x - sw / 2) / scale + sw / 2, (y - sh / 2) / scale + sh / 2))
  const zoomSeq = [
    ...Array(4).fill(makeZoom(1.0)),
    ...Array.from({ length: 6 }, (_, i) => makeZoom(1.0 + (i + 1) * 0.08)),
    ...Array(4).fill(makeZoom(1.48)),
  ]
  const zoomRes = classifyTransitionSpan(zoomSeq, avg(zoomSeq), sw, sh, 6, 'cut', fps)
  assert.equal(zoomRes.type, 'zoom')

  // Shake (alternating high-amplitude horizontal jitter)
  const offsets = [0, 0, 0, 0, 4, -4, 4, -4, 4, 0, 0, 0, 0]
  const shakeSeq = offsets.map((dx) => makeGray(sw, sh, (x, y) => rotTex(x + dx, y)))
  const shakeRes = classifyTransitionSpan(shakeSeq, avg(shakeSeq), sw, sh, 6, 'cut', fps)
  assert.equal(shakeRes.type, 'shake')

  // Glitch (alternating spike frame that jumps away and snaps back)
  const glitchSeq = [
    ...Array(5).fill(texA),
    texB,
    texA,
    texB,
    texA,
    ...Array(5).fill(texB),
  ]
  const glitchRes = classifyTransitionSpan(glitchSeq, avg(glitchSeq), w, h, 7, 'cut', fps)
  assert.equal(glitchRes.type, 'glitch')

  // Fade through white (rawKind === 'fade' must report via: 'white')
  const whiteFade = [
    ...Array(4).fill(texA),
    makeGray(w, h, () => 245),
    makeGray(w, h, () => 252),
    ...Array(4).fill(texB),
  ]
  const whiteRes = classifyTransitionSpan(whiteFade, avg(whiteFade), w, h, 5, 'fade', fps)
  assert.equal(whiteRes.type, 'fade')
  assert.equal(whiteRes.via, 'white')
})

test('detectAdaptiveCuts rejects textured cross-hue dissolves and 1-frame equal-luma hue strobes', () => {
  const w = 48; const h = 48
  const blueTex = makeRgb(w, h, (x) => { const d = (x % 6 < 3 ? 12 : -12); return [30 + d, 108 + d, 220 + d] })
  const redTex = makeRgb(w, h, (x) => { const d = (x % 6 < 3 ? 12 : -12); return [215 + d, 65 + d, 35 + d] })
  // 30fps textured cross-hue dissolve over 6 frames (fails on pre-fix `|| histDist[i] > 0.55`)
  const dissolveFrames = [
    ...Array(15).fill(blueTex),
    ...Array.from({ length: 6 }, (_, i) => {
      const a = (i + 1) / 7
      return blueTex.map((v, p) => Math.round(v * (1 - a) + redTex[p] * a))
    }),
    ...Array(15).fill(redTex),
  ]
  const disRes = detectAdaptiveCuts(dissolveFrames, w, h, 30, { detectDissolves: false })
  const hardCuts = disRes.cuts.filter((c) => c.kind === 'cut')
  assert.equal(hardCuts.length, 0, `expected zero false hard cuts in cross-hue dissolve, got ${JSON.stringify(hardCuts)}`)

  // 1-frame equal-luma hue strobe
  const strobeFrames = [...Array(15).fill(blueTex), redTex, ...Array(15).fill(blueTex)]
  const strobeRes = detectAdaptiveCuts(strobeFrames, w, h, 30)
  assert.equal(strobeRes.cuts.length, 0, `expected 1-frame equal-luma strobe suppressed, got ${JSON.stringify(strobeRes.cuts)}`)
})

test('detectPersistentOverlays drops pillarbox sidebars and detectSameClipDuplicates matches solid colors', () => {
  const w = 96; const h = 64
  const scenes = [
    (x, y) => ((x + y) % 2 === 0 ? [30, 100, 220] : [50, 120, 230]),
    (x, y) => ((x * 2 + y) % 3 === 0 ? [220, 60, 40] : [190, 40, 30]),
    (x, y) => ((x + y * 3) % 4 === 0 ? [40, 190, 90] : [30, 160, 70]),
  ]
  const rgbFrames = []
  for (let i = 0; i < 30; i += 1) {
    const sc = scenes[Math.floor(i / 10)]
    rgbFrames.push(makeRgb(w, h, (x, y) => (x < 18 || x >= 78 ? [0, 0, 0] : sc(x, y))))
  }
  const grayFrames = rgbFrames.map((r) => rgbToGray(r, w, h))
  assert.deepEqual(detectPersistentOverlays(rgbFrames, grayFrames, w, h, [10, 20]), [])

  const solidBlue = makeRgb(32, 32, () => [20, 80, 220])
  const solidRed = makeRgb(32, 32, () => [220, 40, 40])
  const dups = detectSameClipDuplicates(
    [...Array(5).fill(solidBlue), ...Array(5).fill(solidRed), ...Array(5).fill(solidBlue)],
    32, 32,
    [{ index: 1, startFrame: 0, endFrame: 5 }, { index: 2, startFrame: 5, endFrame: 10 }, { index: 3, startFrame: 10, endFrame: 15 }],
  )
  assert.equal(dups.shotLinks[3]?.sameClipAs, 1)
})

test('classifyProductionClassHeuristic invalidates noise cues on transcoded videos', () => {
  const transcoded = classifyProductionClassHeuristic(
    { spatial: { noiseSigma: 0.2, litFlat: 0.05, palette95: 300, axisEdgeRatio: 0.1 }, cadence: { staticShot: false, is24To30Cadence: false }, motion: { isStillMotion: false } },
    { transcoded: true, aigc_declared: false },
  )
  assert.equal(transcoded.unconfirmed, true)
  assert.ok(transcoded.evidence.includes('transcoded_container_noise_cues_invalidated'))

  const aigc = classifyProductionClassHeuristic(
    { spatial: { noiseSigma: 0.2, litFlat: 0.05, palette95: 300 }, cadence: { is24To30Cadence: true }, motion: { isStillMotion: false } },
    { transcoded: true, aigc_declared: true },
  )
  assert.equal(aigc.label, 'ai-video')
  assert.equal(aigc.unconfirmed, false, `expected high-evidence ai-video to confirm, got ${JSON.stringify(aigc)}`)
  assert.ok(aigc.evidence.includes('container_aigc_metadata_declared'))

  const staticHold = classifyProductionClassHeuristic(
    { spatial: { noiseSigma: 0.2, litFlat: 0.05, palette95: 300 }, cadence: { staticShot: true }, motion: { isStillMotion: false } },
    {},
  )
  assert.equal(staticHold.label, 'static-hold')
  assert.equal(staticHold.unconfirmed, false, `expected static-hold to confirm, got ${JSON.stringify(staticHold)}`)
})

test('scoreFramePairsDiff scores identical frames at 1.0 and locates altered worst segment', () => {
  const w = 64; const h = 48
  const base = makeGray(w, h, (x, y) => (x * 3 + y * 2) % 255)
  const bad = makeGray(w, h, () => 255)
  const orig = Array(20).fill(base)
  const remake = [...Array(10).fill(base), ...Array(10).fill(bad)]
  const diff = scoreFramePairsDiff(orig, remake, w, h, 10, { segmentSeconds: 1.0 })
  assert.ok(diff.meanSimilarity <= 0.75 && diff.meanSimilarity > 0.4, `unexpected meanSimilarity=${diff.meanSimilarity}`)
  assert.ok(diff.minSimilarity < 0.45)
  assert.ok(diff.worstFrameIndex >= 10)
  assert.equal(diff.lowestSegments[0].id, 2)
  assert.equal(diff.lowestSegments[0].advice, 'brightness_mismatch')
  assert.equal(diff.segments[0].advice, 'aligned')
})
