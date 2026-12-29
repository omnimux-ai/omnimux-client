import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  JSON_TOOL_OUTPUT,
  createDomainGatedPromptText,
  isLosslessJson,
  objectParams,
  requireConfirm,
  sanitizeLosslessJson,
} from '../src/tools.js'

describe('@omnimux/host-kit tools', () => {
  it('compiles objectParams with top-level required flags, nested required arrays, and additionalProperties', () => {
    const basic = objectParams({
      id: { type: 'string', required: true },
      label: { type: 'string' },
    })
    assert.deepEqual(basic, {
      type: 'object',
      properties: {
        id: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    })

    const nested = objectParams({
      filter: {
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['a'],
      },
    }, { additionalProperties: true })
    assert.deepEqual(nested, {
      type: 'object',
      properties: {
        filter: {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
        },
      },
      additionalProperties: true,
    })
    assert.equal('required' in nested, false)

    assert.throws(() => objectParams({ a: { type: 'string' } }, ['a']), TypeError)
    assert.throws(() => objectParams({ a: { type: 'string' } }, { required: ['a'] }), TypeError)
    assert.throws(() => objectParams({ a: { type: 'string' } }, { unknownFlag: true }), TypeError)
    assert.throws(() => objectParams({ a: { type: 'string' } }, null), TypeError)
  })

  it('exposes frozen JSON_TOOL_OUTPUT rendering pretty JSON text blocks', () => {
    assert.equal(Object.isFrozen(JSON_TOOL_OUTPUT), true)
    assert.equal(Object.isFrozen(JSON_TOOL_OUTPUT.schema), true)
    assert.deepEqual(JSON_TOOL_OUTPUT.schema, { type: 'object', additionalProperties: true })
    assert.deepEqual(JSON_TOOL_OUTPUT.render({}, { ok: true, count: 2 }), [
      { type: 'text', text: '{\n  "ok": true,\n  "count": 2\n}' },
    ])
  })

  it('sanitizes lossless JSON with structural sharing, cycles, sparse arrays, BigInt, Date, and options', () => {
    const cleanChild = { a: 1, b: ['ok', true, null] }
    assert.equal(sanitizeLosslessJson(cleanChild), cleanChild)
    assert.equal(isLosslessJson(cleanChild), true)

    class CustomBox {
      constructor(x) {
        this.x = x
      }
    }
    const sparse = []
    sparse[2] = undefined
    const cyclic = { ok: 1 }
    cyclic.self = cyclic
    const protoObj = Object.defineProperty({}, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    })
    protoObj.absent = undefined

    const dirty = {
      cleanChild,
      absent: undefined,
      negZero: -0,
      notANum: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      big: 42n,
      when: new Date('2026-12-13T00:00:00.000Z'),
      badDate: new Date('invalid'),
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
    assert.equal(sanitized.big, '42')
    assert.equal(sanitized.when, '2026-12-13T00:00:00.000Z')
    assert.equal(sanitized.badDate, null)
    assert.deepEqual(sanitized.boxed, { x: 'v' })
    assert.deepEqual(sanitized.sparse, [null, null, null])
    assert.equal(sanitized.cyclic.ok, 1)
    assert.equal(sanitized.cyclic.self, null)

    const protoSanitized = sanitizeLosslessJson(protoObj)
    assert.equal(Object.getPrototypeOf(protoSanitized), Object.prototype)
    assert.equal(Object.prototype.polluted, undefined)

    assert.equal(sanitizeLosslessJson(undefined), null)
    assert.equal(sanitizeLosslessJson(null), null)
    assert.deepEqual(sanitizeLosslessJson(undefined, { nullishFallback: {} }), {})
    assert.deepEqual(sanitizeLosslessJson(null, { nullishFallback: {} }), {})
    assert.deepEqual(
      sanitizeLosslessJson({ keep: undefined, fn: () => {} }, { undefinedProperty: 'null' }),
      { keep: null, fn: null },
    )
  })

  it('guards destructive operations via requireConfirm', () => {
    assert.equal(requireConfirm(true, 'delete_item'), null)
    assert.deepEqual(requireConfirm(false, 'delete_item'), {
      ok: false,
      error: 'confirmation-required',
      message: 'Destructive operation "delete_item" requires explicit confirm: true',
    })
    assert.deepEqual(requireConfirm('true', 'delete_item', { message: '需要 confirm: true' }), {
      ok: false,
      error: 'confirmation-required',
      message: '需要 confirm: true',
    })
  })

  it('gates domain prompt sections via omnimuxToolDomains and fails open when absent or unscoped', () => {
    const provider = createDomainGatedPromptText(null, 'assets', 'ASSETS_OPS')
    assert.equal(provider(), 'ASSETS_OPS')

    let active = false
    const ctx = {
      get: (name) => name === 'omnimuxToolDomains'
        ? { isDomainActive: (scope, domain) => scope?.id === 'omni' && domain === 'assets' ? active : true }
        : undefined,
    }
    const gated = createDomainGatedPromptText(ctx, 'assets', 'ASSETS_OPS')
    assert.equal(gated(undefined), 'ASSETS_OPS')
    assert.equal(gated({ scope: { id: 'cordis' } }), 'ASSETS_OPS')
    assert.equal(gated({ scope: { id: 'omni' } }), '')
    assert.equal(gated({ agent: { id: 'omni' } }), '')
    active = true
    assert.equal(gated({ scope: { id: 'omni' } }), 'ASSETS_OPS')
    assert.equal(gated({ agent: { id: 'omni' } }), 'ASSETS_OPS')
  })
})
