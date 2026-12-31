import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'

import {
  DurationControl,
  clampAndSnapDuration,
  durationPercent,
  formatDurationNumber,
  getStepPrecision,
  parseDurationInput,
  roundToPrecision,
  stepDurationValue,
} from '../../lib/duration-control.js'

const here = dirname(fileURLToPath(import.meta.url))
const cssSrc = readFileSync(join(here, 'DurationControl.module.css'), 'utf8')

function withDom(run) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
  })
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement,
    Event: globalThis.Event,
    PointerEvent: globalThis.PointerEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Event = dom.window.Event
  globalThis.PointerEvent = dom.window.PointerEvent || dom.window.MouseEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  return Promise.resolve()
    .then(async () => {
      const { createRoot } = await import('react-dom/client')
      return run(dom, createRoot)
    })
    .finally(() => {
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      Object.defineProperty(globalThis, 'navigator', { value: prev.navigator, configurable: true })
      globalThis.HTMLElement = prev.HTMLElement
      globalThis.Event = prev.Event
      globalThis.PointerEvent = prev.PointerEvent
      globalThis.KeyboardEvent = prev.KeyboardEvent
      globalThis.requestAnimationFrame = prev.requestAnimationFrame
      globalThis.cancelAnimationFrame = prev.cancelAnimationFrame
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT
    })
}

function fireInput(el, value) {
  const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')?.set
  if (setter) setter.call(el, value)
  else el.value = value
  el.dispatchEvent(new globalThis.window.Event('input', { bubbles: true }))
}

describe('duration-math helpers', () => {
  it('computes precision, clamps, snaps integer and decimal steps, and formats cleanly', () => {
    assert.equal(getStepPrecision(1), 0)
    assert.equal(getStepPrecision(0.5), 1)
    assert.equal(getStepPrecision(0.25), 2)
    assert.equal(roundToPrecision(0.1 + 0.2, 1), 0.3)

    assert.equal(clampAndSnapDuration(12.4, 4, 30, 1), 12)
    assert.equal(clampAndSnapDuration(100, 4, 30, 1), 30)
    assert.equal(clampAndSnapDuration(-3, 4, 30, 1), 4)
    assert.equal(clampAndSnapDuration(1.73, 0.5, 30, 0.5), 1.5)
    assert.equal(clampAndSnapDuration(1.76, 0.5, 30, 0.5), 2)
    assert.equal(clampAndSnapDuration(5, 5, 5, 1), 5)

    assert.equal(stepDurationValue(5, 1, 4, 30, 1), 6)
    assert.equal(stepDurationValue(5, -5, 4, 30, 1), 4)
    assert.equal(stepDurationValue(1.5, 1, 0.5, 30, 0.5), 2)

    assert.equal(durationPercent(4, 4, 30), 0)
    assert.equal(durationPercent(30, 4, 30), 1)
    assert.equal(durationPercent(17, 4, 30), 0.5)
    assert.equal(durationPercent(5, 5, 5), 0)

    assert.equal(formatDurationNumber(2, 0.5), '2')
    assert.equal(formatDurationNumber(2.5, 0.5), '2.5')
    assert.equal(formatDurationNumber(0.5, 1, 0.5), '0.5')
    assert.equal(formatDurationNumber(10.5, 1, 0.5), '10.5')
    assert.equal(parseDurationInput('12.5'), 12.5)
    assert.equal(parseDurationInput(''), null)
    assert.equal(parseDurationInput('abc'), null)
    assert.equal(parseDurationInput('5s'), null)
  })
})

describe('DurationControl CSS contract', () => {
  it('avoids bare fractional literals that tsdown CSS modules transform would corrupt', () => {
    assert.doesNotMatch(cssSrc, /(?:^|[^\d])\.[0-9]+s\b/)
    assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/)
    assert.doesNotMatch(cssSrc, /rgba?\((?!.*var\()/)
    assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/)
  })
})

describe('DurationControl DOM interaction', () => {
  it('supports stepper click, boundary disable, direct input clamping, Escape revert, and Shift arrow jumps', async () => {
    await withDom(async (dom, createRoot) => {
      const calls = []
      let current = 5
      const root = createRoot(document.getElementById('root'))

      const render = () =>
        root.render(
          React.createElement(DurationControl, {
            label: '时长',
            min: 4,
            max: 10,
            step: 1,
            unit: 's',
            showLimits: true,
            value: current,
            inputTestId: 'dur-input',
            onChange: (next) => {
              current = next
              calls.push(next)
              render()
            },
          }),
        )

      await act(async () => render())
      const container = document.querySelector('[data-dsh-duration-control="true"]')
      const minus = document.querySelector('button[aria-label="减少时长"]')
      const plus = document.querySelector('button[aria-label="增加时长"]')
      const input = document.querySelector('[data-testid="dur-input"]')
      const range = document.querySelector('input[type="range"]')

      assert.ok(container.classList.contains('nodrag'))
      assert.ok(container.classList.contains('nowheel'))
      assert.equal(input.value, '5')

      await act(async () => minus.click())
      assert.equal(current, 4)
      assert.equal(minus.disabled, true)

      await act(async () => plus.click())
      assert.equal(current, 5)
      assert.equal(minus.disabled, false)

      // Shift+ArrowUp jumps 5 steps clamped to max
      await act(async () => {
        input.focus()
        input.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }))
      })
      assert.equal(current, 10)
      assert.equal(plus.disabled, true)

      // Escape reverts draft without changing committed value
      await act(async () => {
        input.focus()
        fireInput(input, '99')
        input.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        input.blur()
      })
      assert.equal(current, 10)
      assert.equal(input.value, '10')

      // Reset to mid-range and verify Escape after out-of-range edit does not clamp to max
      await act(async () => minus.click())
      await act(async () => minus.click())
      assert.equal(current, 8)
      await act(async () => {
        input.focus()
        fireInput(input, '99')
        input.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        input.blur()
      })
      assert.equal(current, 8)
      assert.equal(input.value, '8')

      // Escape even without a synthetic blur must not swallow the next valid edit commit
      await act(async () => {
        input.focus()
        fireInput(input, '99')
        input.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      assert.equal(current, 8)
      await act(async () => {
        input.focus()
        fireInput(input, '2')
        input.blur()
      })
      assert.equal(current, 4)
      assert.equal(input.value, '4')

      // Range drag toggles data-dragging and cleans up on window pointerup
      await act(async () => {
        range.dispatchEvent(new globalThis.window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      })
      assert.equal(container.getAttribute('data-dragging'), 'true')
      await act(async () => {
        fireInput(range, '8')
      })
      assert.equal(current, 8)
      await act(async () => {
        globalThis.window.dispatchEvent(new globalThis.window.PointerEvent('pointerup', { bubbles: true }))
      })
      assert.equal(container.getAttribute('data-dragging'), 'false')
      assert.ok(calls.length >= 4)

      await act(async () => root.unmount())
    })
  })

  it('keeps press-and-hold repeat timers cleaned up on release and allows exiting muted auto mode', async () => {
    await withDom(async (_dom, createRoot) => {
      let current = 15
      let muted = true
      const root = createRoot(document.getElementById('root'))
      const render = () =>
        root.render(
          React.createElement(DurationControl, {
            layout: 'inline',
            min: 4,
            max: 180,
            step: 1,
            value: current,
            muted,
            mutedDisplayText: '自动',
            ariaLabel: '视频时长',
            inputTestId: 'u2v-dur',
            onChange: (next) => {
              current = next
              muted = false
              render()
            },
          }),
        )

      await act(async () => render())
      const input = document.querySelector('[data-testid="u2v-dur"]')
      const plus = document.querySelector('button[aria-label="增加视频时长"]')
      assert.equal(input.value, '自动')

      await act(async () => {
        plus.dispatchEvent(new globalThis.window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        // Click fired after pointerdown must not double-step
        plus.click()
      })
      assert.equal(muted, false)
      assert.equal(current, 16)

      await act(async () => {
        await new Promise((r) => setTimeout(r, 520))
      })
      const afterHold = current
      assert.ok(afterHold > 16, `expected hold repeat to advance beyond 16, got ${afterHold}`)

      await act(async () => {
        plus.dispatchEvent(new globalThis.window.PointerEvent('pointerup', { bubbles: true }))
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 180))
      })
      assert.equal(current, afterHold, 'releasing pointer must stop hold repeat immediately')

      await act(async () => root.unmount())
    })
  })

  it('stops hold timer when button disables at max and clears pointer dedup after drag-off', async () => {
    await withDom(async (_dom, createRoot) => {
      const calls = []
      let current = 9
      const root = createRoot(document.getElementById('root'))
      const render = () =>
        root.render(
          React.createElement(DurationControl, {
            min: 4,
            max: 10,
            step: 1,
            value: current,
            ariaLabel: '时长',
            onChange: (next) => {
              calls.push(next)
              current = next
              render()
            },
          }),
        )

      await act(async () => render())
      const plus = document.querySelector('button[aria-label="增加时长"]')
      const minus = document.querySelector('button[aria-label="减少时长"]')

      // Press + from 9 -> 10 disables the button; no pointerup is fired on it.
      await act(async () => {
        plus.dispatchEvent(new globalThis.window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      })
      assert.equal(current, 10)
      assert.equal(plus.disabled, true)
      const countAtDisable = calls.length

      await act(async () => {
        await new Promise((r) => setTimeout(r, 560))
      })
      assert.equal(calls.length, countAtDisable, 'hold interval must stop once button disables at max')

      // Drag off minus button (pointerdown -> pointerleave -> window pointerup without button click).
      await act(async () => {
        minus.dispatchEvent(new globalThis.window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        minus.dispatchEvent(new globalThis.window.PointerEvent('pointerleave', { bubbles: true }))
        globalThis.window.dispatchEvent(new globalThis.window.PointerEvent('pointerup', { bubbles: true }))
      })
      assert.equal(current, 9)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
      // Next keyboard activation (click without pointerdown) must not be swallowed.
      await act(async () => {
        minus.click()
      })
      assert.equal(current, 8)

      await act(async () => root.unmount())
    })
  })

  it('preserves muted auto mode on unmodified blur, ignores secondary-button slider press, normalizes invalid bounds, and handles multi-digit typing', async () => {
    await withDom(async (_dom, createRoot) => {
      const calls = []
      let current = 15
      let muted = true
      const root = createRoot(document.getElementById('root'))
      const render = (override = {}) =>
        root.render(
          React.createElement(DurationControl, {
            min: 4,
            max: 15,
            step: 1,
            value: current,
            muted,
            mutedDisplayText: '跟随原片',
            ariaLabel: '时长',
            inputTestId: 'dur-reg',
            onChange: (next) => {
              calls.push(next)
              current = next
              muted = false
              render(override)
            },
            ...override,
          }),
        )

      await act(async () => render())
      const container = document.querySelector('[data-dsh-duration-control="true"]')
      const input = document.querySelector('[data-testid="dur-reg"]')
      const range = document.querySelector('input[type="range"]')

      assert.equal(input.value, '跟随原片')
      // Focus + blur with no edit must not exit muted mode.
      await act(async () => {
        input.focus()
        input.blur()
      })
      assert.deepEqual(calls, [])
      assert.equal(muted, true)

      // Right-click on range input must not engage dragging.
      await act(async () => {
        range.dispatchEvent(new globalThis.window.PointerEvent('pointerdown', { bubbles: true, button: 2 }))
      })
      assert.equal(container.getAttribute('data-dragging'), 'false')

      // Typing '1' then '10' via real DOM input events must not prematurely clamp '1' to min=4.
      await act(async () => {
        input.focus()
        fireInput(input, '1')
      })
      assert.equal(input.value, '1')
      assert.deepEqual(calls, [])
      await act(async () => {
        fireInput(input, '10')
      })
      assert.equal(input.value, '10')
      assert.deepEqual(calls, [10])
      assert.equal(muted, false)

      // Invalid/inverted bounds normalize safely.
      await act(async () => render({ min: 8, max: 4, value: 6 }))
      assert.equal(range.getAttribute('min'), '8')
      assert.equal(range.getAttribute('max'), '8')
      assert.equal(document.querySelector('button[aria-label="减少时长"]').disabled, true)
      assert.equal(document.querySelector('button[aria-label="增加时长"]').disabled, true)

      await act(async () => root.unmount())
    })
  })
})
