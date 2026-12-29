import assert from 'node:assert/strict'
import test from 'node:test'
import { objectParams } from '../lib/host-kit.js'
import { createClipTools } from './tools.js'
import { EDIT_FIELDS, arrayOf, choices, oneOf, toHarnessParameters, validateValue } from './tools-schema.js'

test('validateValue handles all 7 Batch 3 defects and numeric enum enforcement', () => {
  // 1. Non-object passed to object schema reports "must be an object"
  assert.throws(
    () => validateValue(null, objectParams({ x: { type: 'number' } }), 'root'),
    /root must be an object\./,
  )
  assert.throws(
    () => validateValue([], objectParams({ x: { type: 'number' } }), 'root'),
    /root must be an object\./,
  )

  // 2. Non-operation oneOf reports expected branch summary
  assert.throws(
    () => validateValue(true, oneOf({ type: 'string' }, { type: 'number', minimum: 1, maximum: 5 }), 'size'),
    /size must match one of: string or number\(1-5\)\./,
  )
  assert.throws(
    () => validateValue(true, oneOf({ type: 'number', maximum: 10 }, { type: 'string' }), 'cap'),
    /cap must match one of: number\(<=10\) or string\./,
  )
  assert.throws(
    () => validateValue(true, oneOf({ type: 'number', exclusiveMinimum: 0, maximum: 10 }, { type: 'string' }), 'ratio'),
    /ratio must match one of: number\(>0, <=10\) or string\./,
  )

  // 3. Operation oneOf handles non-object and reports received type + supported ops
  const opUnion = oneOf(
    objectParams({ type: { ...choices('add_track'), required: true } }),
    objectParams({ type: { ...choices('remove_track'), required: true } }),
  )
  assert.throws(
    () => validateValue(null, opUnion, 'operations[0]'),
    /operations\[0\] must be an edit operation object/,
  )
  assert.throws(
    () => validateValue({ type: 'bogus_op' }, opUnion, 'operations[0]'),
    /operations\[0\]\.type \("bogus_op"\) is not a supported edit operation\. Supported: add_track, remove_track\./,
  )

  // 4. Object schema without properties and additionalProperties: true does not throw TypeError and still enforces required
  assert.doesNotThrow(() => validateValue({ anyKey: 123 }, { type: 'object', additionalProperties: true }, 'params'))
  assert.throws(() => validateValue({}, { type: 'object', required: ['id'], additionalProperties: true }, 'params'), /params\.id is required\./)
  assert.doesNotThrow(() => validateValue({ id: '1', extra: true }, { type: 'object', required: ['id'], additionalProperties: true }, 'params'))
  assert.doesNotThrow(() => validateValue({ known: 'ok', extra: 1 }, { type: 'object', properties: { known: { type: 'string' } }, additionalProperties: true }, 'params'))
  assert.throws(() => validateValue({ known: 123 }, { type: 'object', properties: { known: { type: 'string' } }, additionalProperties: true }, 'params'), /params\.known must be a string/)

  // 5. Array schema without minItems/maxItems does not print "undefined"
  assert.throws(
    () => validateValue([], { type: 'array', items: { type: 'string' }, minItems: 1 }, 'tags'),
    /tags must be an array of at least 1 items\./,
  )
  assert.doesNotThrow(() => validateValue(['a'], { type: 'array', items: { type: 'string' } }, 'tags'))
  assert.throws(
    () => validateValue(['a', 'b'], arrayOf({ type: 'string' }, 1, 0), 'tags'),
    /tags must be an array of 0 to 1 items\./,
  )

  // 6. Enum display cap raised to 16 (all 7 analyze modes shown) + numeric enum enforcement
  assert.throws(
    () => validateValue('bad', choices('transcript', 'beats', 'highlights', 'media_index', 'search', 'plan', 'improve'), 'mode'),
    /improve/,
  )
  assert.throws(
    () => validateValue(29, { type: 'integer', enum: [24, 25, 30, 60] }, 'fps'),
    /fps must be one of: 24, 25, 30, 60\./,
  )
  assert.throws(
    () => validateValue(3, { type: 'integer', enum: [1, 2, 4] }, 'subdivision'),
    /subdivision must be one of: 1, 2, 4\./,
  )
  assert.doesNotThrow(() => validateValue(30, { type: 'integer', enum: [24, 25, 30, 60] }, 'fps'))

  // 7. Untyped schema node does not assume numeric
  assert.doesNotThrow(() => validateValue('anything', {}, 'opaque'))

  // sync_clips_to_beats.subdivision uses enum [1, 2, 4]
  assert.deepEqual(EDIT_FIELDS.sync_clips_to_beats.subdivision.enum, [1, 2, 4])

  // toHarnessParameters preserves numeric enums on clip_motion_clip and clip_analyze
  const projected = toHarnessParameters(objectParams({ fps: { type: 'integer', enum: [24, 25, 30, 60] } }))
  assert.deepEqual(projected.properties.fps.enum, [24, 25, 30, 60])
})

test('clip_motion_clip and clip_analyze expose discrete numeric enums and enforce them at runtime', async () => {
  const tools = createClipTools({ store: { paths: { dir: '/tmp', tmpDir: '/tmp', vaultDir: '/tmp', projectsDir: '/tmp', mediaDir: '/tmp', motionDir: '/tmp' } } })
  const byName = new Map(tools.map((t) => [t.name, t]))

  assert.deepEqual(byName.get('clip_motion_clip').parameters.properties.fps.enum, [24, 25, 30, 60])
  assert.deepEqual(byName.get('clip_analyze').parameters.properties.subdivision.enum, [1, 2, 4])

  await assert.rejects(
    () => byName.get('clip_motion_clip').execute({ action: 'render', fps: 29 }),
    /clip_motion_clip\.fps must be one of: 24, 25, 30, 60\./,
  )
  await assert.rejects(
    () => byName.get('clip_analyze').execute({ mode: 'beats', subdivision: 3 }),
    /clip_analyze\.subdivision must be one of: 1, 2, 4\./,
  )
})
