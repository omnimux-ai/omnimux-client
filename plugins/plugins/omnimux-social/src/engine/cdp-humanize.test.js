import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createCursorTracker,
  generateMouseTrajectory,
  generateTypingPlan,
  generateWheelSteps,
  sampleClickDynamics,
  sampleHitboxPoint,
} from './cdp-humanize.js'

function createSeededRng(seed = 42) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('cdp-humanize behavioral biomechanics', () => {
  it('seeds cursor in natural reading zone and remembers last position per target', () => {
    const tracker = createCursorTracker({ maxEntries: 8 })
    const rng = createSeededRng(7)
    const first = tracker.getOrSeed('sessA', 'tab1', { viewportWidth: 1280, viewportHeight: 800, rng })
    assert.ok(first.x >= 1280 * 0.22 && first.x <= 1280 * 0.76)
    assert.ok(first.y >= 800 * 0.14 && first.y <= 800 * 0.54)

    tracker.set('sessA', 'tab1', 412.34, 288.76)
    const recalled = tracker.getOrSeed('sessA', 'tab1', { viewportWidth: 1280, viewportHeight: 800, rng })
    assert.deepEqual(recalled, { x: 412.3, y: 288.8 })

    for (let i = 0; i < 12; i += 1) {
      tracker.set('sessA', `tab-${i}`, i * 10, i * 10)
    }
    assert.equal(tracker.size(), 8)
  })

  it('samples hitbox points strictly inside padded rect with non-center variance and text-input left bias', () => {
    const rng = createSeededRng(101)
    const buttonRect = { left: 100, top: 200, width: 120, height: 40 }
    const padX = Math.max(1.5, Math.min(120 * 0.16, 120 * 0.4))
    const padY = Math.max(1.5, Math.min(40 * 0.18, 40 * 0.4))
    const buttonPts = Array.from({ length: 120 }, () => sampleHitboxPoint(buttonRect, { tag: 'BUTTON', rng }))
    for (const pt of buttonPts) {
      assert.ok(pt.x >= buttonRect.left + padX && pt.x <= buttonRect.left + buttonRect.width - padX)
      assert.ok(pt.y >= buttonRect.top + padY && pt.y <= buttonRect.top + buttonRect.height - padY)
    }
    const uniqueX = new Set(buttonPts.map((p) => p.x))
    assert.ok(uniqueX.size > 40, 'button click samples should vary instead of locking dead-center')

    const inputRect = { left: 50, top: 100, width: 320, height: 44 }
    const inputPts = Array.from({ length: 160 }, () =>
      sampleHitboxPoint(inputRect, { tag: 'INPUT', inputType: 'text', rng }),
    )
    const avgRatio = inputPts.reduce((acc, p) => acc + (p.x - inputRect.left) / inputRect.width, 0) / inputPts.length
    assert.ok(avgRatio > 0.25 && avgRatio < 0.46, `expected left-biased text input ratio, got ${avgRatio}`)

    const tinyPt = sampleHitboxPoint({ left: 10, top: 20, width: 3, height: 3 }, { rng })
    assert.deepEqual(tinyPt, { x: 11.5, y: 21.5 })
  })

  it('generates smooth trajectories ending exactly on target with positive delays', () => {
    const rng = createSeededRng(2026)
    const start = { x: 120, y: 150 }
    const end = { x: 640, y: 520 }
    const path = generateMouseTrajectory(start, end, { targetWidth: 96, allowOvershoot: true, rng })
    assert.ok(path.length >= 6)
    assert.equal(path[path.length - 1].x, end.x)
    assert.equal(path[path.length - 1].y, end.y)
    assert.ok(path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.delayMs >= 0))

    const totalMs = path.reduce((acc, p) => acc + p.delayMs, 0)
    assert.ok(totalMs >= 60 && totalMs <= 700, `unexpected trajectory duration ${totalMs}ms`)

    const tiny = generateMouseTrajectory({ x: 10, y: 10 }, { x: 11, y: 10.5 }, { rng })
    assert.equal(tiny.length, 1)
    assert.deepEqual({ x: tiny[0].x, y: tiny[0].y }, { x: 11, y: 10.5 })

    const dyn = sampleClickDynamics({ rng })
    assert.ok(dyn.prePressMs >= 18 && dyn.prePressMs <= 110)
    assert.ok(dyn.holdMs >= 36 && dyn.holdMs <= 160)
  })

  it('splits inertial wheel deltas to sum exactly to the requested delta', () => {
    const rng = createSeededRng(99)
    const steps = generateWheelSteps(18, -480, { rng })
    assert.ok(steps.length >= 4)
    const sumX = steps.reduce((acc, s) => acc + s.deltaX, 0)
    const sumY = steps.reduce((acc, s) => acc + s.deltaY, 0)
    assert.equal(sumX, 18)
    assert.equal(sumY, -480)
  })

  it('chooses keystrokes for short ASCII and chunked_insert for CJK or long captions', () => {
    const rng = createSeededRng(55)
    const shortAscii = generateTypingPlan('Hello, World!', { rng })
    assert.equal(shortAscii.mode, 'keystrokes')
    assert.equal(shortAscii.steps.length, 13)
    assert.equal(shortAscii.steps.map((s) => s.text).join(''), 'Hello, World!')

    const cjk = generateTypingPlan('你好世界，这是一条测试发布文案。', { rng })
    assert.equal(cjk.mode, 'chunked_insert')
    assert.ok(cjk.steps.length >= 2)
    assert.equal(cjk.steps.map((s) => s.text).join(''), '你好世界，这是一条测试发布文案。')

    const longAscii = generateTypingPlan('a'.repeat(80), { maxKeystrokeChars: 48, rng })
    assert.equal(longAscii.mode, 'chunked_insert')
    assert.equal(longAscii.steps.map((s) => s.text).join(''), 'a'.repeat(80))
  })

  it('sanitizes NaN and Infinity inputs to finite coordinates and deltas', () => {
    const rng = createSeededRng(7)
    const tracker = createCursorTracker()
    tracker.set('s1', 't1', Number.POSITIVE_INFINITY, Number.NaN)
    const seeded = tracker.getOrSeed('s1', 't1', { viewportWidth: Number.POSITIVE_INFINITY, viewportHeight: -1 })
    assert.ok(Number.isFinite(seeded.x) && Number.isFinite(seeded.y))

    const pt = sampleHitboxPoint({ left: Number.NaN, top: Number.POSITIVE_INFINITY, width: -10, height: Number.NaN }, { rng })
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y))

    const traj = generateMouseTrajectory({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, { x: 100, y: 200 }, { speed: Number.POSITIVE_INFINITY, rng })
    for (const step of traj) {
      assert.ok(Number.isFinite(step.x) && Number.isFinite(step.y) && Number.isFinite(step.delayMs))
    }

    const wheel = generateWheelSteps(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, { rng })
    for (const w of wheel) {
      assert.ok(Number.isFinite(w.deltaX) && Number.isFinite(w.deltaY) && Number.isFinite(w.delayMs))
    }
  })

  it('emits US punctuation key codes, physical enter on newlines, and grapheme-safe chunks', () => {
    const rng = createSeededRng(77)
    const punct = generateTypingPlan('Hi! @a?', { rng })
    assert.equal(punct.mode, 'keystrokes')
    const bang = punct.steps.find((s) => s.text === '!')
    assert.equal(bang.code, 'Digit1')
    assert.equal(bang.windowsVirtualKeyCode, 49)
    assert.equal(bang.modifiers, 8)
    const at = punct.steps.find((s) => s.text === '@')
    assert.equal(at.code, 'Digit2')
    assert.equal(at.modifiers, 8)

    const multiline = generateTypingPlan('Line 1\nLine 2 👨‍👩‍👧‍👦🎉', { rng })
    assert.equal(multiline.mode, 'chunked_insert')
    assert.ok(multiline.steps.some((s) => s.kind === 'enter'))
    assert.equal(multiline.steps.map((s) => s.text).join(''), 'Line 1\nLine 2 👨‍👩‍👧‍👦🎉')
    // Ensure ZWJ family emoji stays intact inside a single insert step
    assert.ok(multiline.steps.some((s) => s.kind === 'insert' && s.text.includes('👨‍👩‍👧‍👦')))
  })
})
