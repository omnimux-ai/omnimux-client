import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isLosslessJson, sanitizeLosslessJson } from './lossless-json.js'

describe('sanitizeLosslessJson', () => {
  it('preserves clean subtrees by reference and strips undefined, -0, non-finite, sparse arrays, and cycles', () => {
    const cleanChild = { a: 1, b: ['ok', true, null] }
    assert.equal(sanitizeLosslessJson(cleanChild), cleanChild)
    assert.equal(isLosslessJson(cleanChild), true)

    class CustomBox { constructor(x) { this.x = x } }
    const sparse = []
    sparse[2] = undefined
    const cyclic = { ok: 1 }
    cyclic.self = cyclic

    const dirty = {
      cleanChild,
      absent: undefined,
      negZero: -0,
      notANum: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      boxed: new CustomBox('v'),
      sparse,
      cyclic,
    }
    assert.equal(isLosslessJson(dirty), false)
    const sanitized = sanitizeLosslessJson(dirty)
    assert.equal(isLosslessJson(sanitized), true)
    assert.equal(sanitized.cleanChild, cleanChild)
    assert.equal('absent' in sanitized, false)
    assert.equal(Object.is(sanitized.negZero, 0), true)
    assert.equal(sanitized.notANum, null)
    assert.equal(sanitized.inf, null)
    assert.deepEqual(sanitized.boxed, { x: 'v' })
    assert.deepEqual(sanitized.sparse, [null, null, null])
    assert.equal(sanitized.cyclic.ok, 1)
    assert.equal(sanitized.cyclic.self, null)
  })
})
