import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  classifyChartDataState,
  computeBarGeometry,
  computeLabelStep,
  computeNiceScale,
  computePlotX,
  formatPercentTick,
} from './analytics/chart-math.js'

describe('Analytics chart-math helpers (sparse & empty scaling)', () => {
  it('scales percent axes above 100% without clamping and avoids fractional integer ticks', () => {
    const highEr = computeNiceScale(21.0333, { isPercent: true })
    assert.ok(highEr.niceMax > 21.0333, 'percent scale must never clamp above 100%')
    assert.equal(highEr.niceMax, 30)
    assert.deepEqual(highEr.ticks, [0, 15, 30])
    assert.deepEqual(highEr.ticks.map(formatPercentTick), ['0%', '1500%', '3000%'])

    const lowEr = computeNiceScale(0.032, { isPercent: true })
    assert.equal(lowEr.niceMax, 0.04)
    assert.deepEqual(lowEr.ticks.map(formatPercentTick), ['0%', '2%', '4%'])

    const tinyEr = computeNiceScale(0.005, { isPercent: true })
    assert.equal(tinyEr.niceMax, 0.02)
    assert.deepEqual(tinyEr.ticks.map(formatPercentTick), ['0%', '1%', '2%'])

    const intOne = computeNiceScale(1, { integerOnly: true })
    assert.deepEqual(intOne.ticks, [0, 1, 2])
    const intThree = computeNiceScale(3, { integerOnly: true })
    assert.deepEqual(intThree.ticks, [0, 2, 4])
    const intSeven = computeNiceScale(7, { integerOnly: true })
    assert.equal(intSeven.ticks.every((tick) => Number.isInteger(tick)), true)
    assert.equal(intSeven.niceMax >= 7, true)
    assert.deepEqual(formatPercentTick(150), '15.0K%')
    assert.deepEqual(formatPercentTick(0), '0%')
  })

  it('computes balanced plot X insets, label stride, and bar geometry across densities', () => {
    assert.equal(computePlotX(0, 1, 50, 400), 250)

    const x2Start = computePlotX(0, 2, 50, 400)
    const x2End = computePlotX(1, 2, 50, 400)
    assert.ok(x2Start > 50 + 50, '2-point series must inset cleanly from left edge')
    assert.ok(x2End < 450 - 50, '2-point series must inset cleanly from right edge')
    assert.equal(x2Start + x2End, 500)

    const x4Start = computePlotX(0, 4, 50, 400)
    assert.ok(x4Start > 50 + 20 && x4Start < x2Start)

    assert.equal(computeLabelStep(1, 300), 1)
    assert.ok(computeLabelStep(30, 300) > computeLabelStep(30, 900))

    const singleBar = computeBarGeometry(1, 40, 400)
    assert.equal(singleBar.positions.length, 1)
    assert.ok(singleBar.barW >= 24 && singleBar.barW <= 44)
    assert.equal(singleBar.positions[0] + singleBar.barW / 2, 240)

    const twoBars = computeBarGeometry(2, 40, 400)
    assert.equal(twoBars.positions.length, 2)
    assert.ok(twoBars.positions[1] > twoBars.positions[0] + twoBars.barW)

    const tenBars = computeBarGeometry(10, 40, 400)
    assert.equal(tenBars.positions.length, 10)
    assert.ok(tenBars.barW >= 8 && tenBars.barW <= 34)

    const narrowThree = computeBarGeometry(3, 68, 96)
    assert.equal(narrowThree.positions.length, 3)
    const lastRightEdge = narrowThree.positions[2] + narrowThree.barW
    assert.ok(lastRightEdge <= 68 + 96, `narrow 3-bar chart must fit within plotW (${lastRightEdge} > 164)`)
    assert.ok(narrowThree.positions[0] >= 68)
  })

  it('classifies chart data states honestly into empty, all-zero, single, sparse, and normal', () => {
    assert.equal(classifyChartDataState({ series: [], labels: [] }), 'empty')
    assert.equal(classifyChartDataState({ series: [{ values: [null, undefined] }], labels: ['11-30'] }), 'empty')
    assert.equal(classifyChartDataState({ series: [{ values: [0, 0] }], labels: ['11-29', '11-30'] }), 'all-zero')
    assert.equal(classifyChartDataState({ series: [{ values: [21.0333] }], labels: ['11-30'] }), 'single')
    assert.equal(classifyChartDataState({ series: [{ values: [1, 3, 2] }], labels: ['11-28', '11-29', '11-30'] }), 'sparse')
    assert.equal(
      classifyChartDataState({
        series: [{ values: [1, 2, 3, 4, 5, 6] }],
        labels: ['1', '2', '3', '4', '5', '6'],
      }),
      'normal',
    )
  })
})
