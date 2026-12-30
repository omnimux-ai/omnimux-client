import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { validateJsonSchema, validateToolContract } from './schema-lint.mjs'

describe('strict DSH JSON Schema lint', () => {
  it('accepts valid DSH subset schemas including flattened objects and valid oneOf unions', () => {
    const valid = validateJsonSchema(
      {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'run'] },
          tags: { type: 'array', items: { type: 'string' } },
          choices: {
            oneOf: [
              { type: 'object', additionalProperties: true },
              { type: 'array', items: { type: 'string' } },
            ],
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      'parameters',
      { isRoot: true },
    )
    assert.equal(valid.valid, true)
    assert.deepEqual(valid.errors, [])
  })

  it('rejects unsupported DSH JSON Schema keywords', () => {
    for (const bad of [
      { type: 'number', minimum: 0 },
      { type: 'string', pattern: '^foo' },
      { anyOf: [{ type: 'string' }, { type: 'number' }] },
      { type: 'object', $ref: '#/defs/x' },
      { type: 'string', nullable: true },
      { type: 'array', items: { type: 'string' }, minItems: 1 },
    ]) {
      const res = validateJsonSchema(bad)
      assert.equal(res.valid, false, `expected reject for ${JSON.stringify(bad)}`)
      assert.match(res.errors[0], /不支持/)
    }
  })

  it('rejects type arrays, type+oneOf coexistence, root oneOf without properties, non-boolean additionalProperties, and arrays without items', () => {
    assert.equal(validateJsonSchema({ type: ['object', 'null'] }).valid, false)
    assert.equal(
      validateJsonSchema({
        type: 'object',
        oneOf: [{ type: 'object' }, { type: 'null' }],
      }).valid,
      false,
    )
    assert.equal(
      validateJsonSchema(
        {
          type: 'object',
          oneOf: [
            { type: 'object', properties: { action: { type: 'string' } } },
            { type: 'object', properties: { mode: { type: 'string' } } },
          ],
        },
        'parameters',
        { isRoot: true },
      ).valid,
      false,
    )
    assert.equal(
      validateJsonSchema(
        {
          oneOf: [
            { type: 'object', properties: { action: { type: 'string' } } },
            { type: 'object', properties: { mode: { type: 'string' } } },
          ],
        },
        'parameters',
        { isRoot: true },
      ).valid,
      false,
    )
    assert.equal(
      validateJsonSchema({ type: 'object', additionalProperties: { type: 'string' } }).valid,
      false,
    )
    assert.equal(validateJsonSchema({ type: 'array' }).valid, false)
    assert.equal(
      validateJsonSchema({ oneOf: [{ type: 'string' }] }).valid,
      false,
    )
    assert.equal(
      validateJsonSchema({
        oneOf: [{ type: 'string' }, { type: 'number', maximum: 10 }],
      }).valid,
      false,
    )
  })

  it('enforces root contract validation through validateToolContract', () => {
    const res = validateToolContract({
      name: 'bad_tool',
      description: 'Valid description for testing schema lint',
      parameters: {
        type: 'object',
        properties: {
          items: { type: 'array' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: () => [] },
      execute: async () => ({ ok: true }),
    })
    assert.equal(res.valid, false)
    assert.ok(res.errors.some((e) => e.includes('缺少 items')))

    const protoReq = validateJsonSchema({
      type: 'object',
      properties: { action: { type: 'string' } },
      required: ['toString'],
    })
    assert.equal(protoReq.valid, false)

    const nullParams = validateToolContract({
      name: 'null_params_tool',
      description: 'Valid description for testing null parameters',
      parameters: null,
      output: { schema: { type: 'object' }, render: () => [] },
      execute: async () => ({ ok: true }),
    })
    assert.equal(nullParams.valid, false)
  })

  it('rejects empty, duplicate, and type-mismatched enum declarations while accepting valid enums', () => {
    assert.equal(validateJsonSchema({ type: 'string', enum: ['a', 'b'] }).valid, true)
    assert.equal(validateJsonSchema({ type: 'integer', enum: [1, 2, 3] }).valid, true)
    assert.equal(validateJsonSchema({ type: 'number', enum: [0.5, 1.5] }).valid, true)
    assert.equal(validateJsonSchema({ type: 'null', enum: [null] }).valid, true)
    assert.equal(validateJsonSchema({ type: 'object', enum: [{ a: 1 }] }).valid, true)
    assert.equal(validateJsonSchema({ type: 'array', items: { type: 'string' }, enum: [['x']] }).valid, true)

    const emptyEnum = validateJsonSchema({ type: 'string', enum: [] })
    assert.equal(emptyEnum.valid, false)
    assert.ok(emptyEnum.errors.some((e) => e.includes('非空数组')))

    const dupEnum = validateJsonSchema({ type: 'string', enum: ['a', 'a'] })
    assert.equal(dupEnum.valid, false)
    assert.ok(dupEnum.errors.some((e) => e.includes('重复枚举值')))

    const dupObjEnum = validateJsonSchema({ type: 'object', enum: [{ a: 1, b: 2 }, { b: 2, a: 1 }] })
    assert.equal(dupObjEnum.valid, false)
    assert.ok(dupObjEnum.errors.some((e) => e.includes('重复枚举值')))

    const nonFiniteEnum = validateJsonSchema({ enum: [NaN, Infinity] })
    assert.equal(nonFiniteEnum.valid, false)
    assert.ok(nonFiniteEnum.errors.some((e) => e.includes('NaN')))
    assert.ok(nonFiniteEnum.errors.some((e) => e.includes('Infinity')))

    const undefEnum = validateJsonSchema({ enum: [null, undefined] })
    assert.equal(undefEnum.valid, false)
    assert.ok(undefEnum.errors.some((e) => e.includes('undefined')))

    const mismatchInt = validateJsonSchema({ type: 'integer', enum: ['1'] })
    assert.equal(mismatchInt.valid, false)
    assert.ok(mismatchInt.errors.some((e) => e.includes('integer')))

    const mismatchNum = validateJsonSchema({ type: 'number', enum: [NaN] })
    assert.equal(mismatchNum.valid, false)
    assert.ok(mismatchNum.errors.some((e) => e.includes('NaN')))

    const mismatchStr = validateJsonSchema({ type: 'string', enum: [1] })
    assert.equal(mismatchStr.valid, false)
    assert.ok(mismatchStr.errors.some((e) => e.includes('string')))

    const mismatchBool = validateJsonSchema({ type: 'boolean', enum: ['true'] })
    assert.equal(mismatchBool.valid, false)
    assert.ok(mismatchBool.errors.some((e) => e.includes('boolean')))

    const mismatchNull = validateJsonSchema({ type: 'null', enum: ['null'] })
    assert.equal(mismatchNull.valid, false)
    assert.ok(mismatchNull.errors.some((e) => e.includes('null')))

    const mismatchObj = validateJsonSchema({ type: 'object', enum: ['foo'] })
    assert.equal(mismatchObj.valid, false)
    assert.ok(mismatchObj.errors.some((e) => e.includes('object')))

    const mismatchArr = validateJsonSchema({ type: 'array', items: { type: 'string' }, enum: [{}] })
    assert.equal(mismatchArr.valid, false)
    assert.ok(mismatchArr.errors.some((e) => e.includes('array')))
  })
})
