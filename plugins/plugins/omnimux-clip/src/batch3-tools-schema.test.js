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

test('validateValue gives self-healing diagnostics for clip_edit ops, alias hints, multi-op batches, and keeps security precedence', async () => {
  const tools = createClipTools({ store: { paths: { dir: '/tmp', tmpDir: '/tmp', vaultDir: '/tmp', projectsDir: '/tmp', mediaDir: '/tmp', motionDir: '/tmp' } } })
  const byName = new Map(tools.map((t) => [t.name, t]))
  const clipEdit = byName.get('clip_edit')

  await assert.rejects(
    () => clipEdit.execute({
      projectId: 'clip_test',
      description: 'Add track with wrong order key',
      operations: [{ type: 'add_track', trackType: 'video', index: 0 }],
    }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /\(add_track\)/)
      assert.match(err.message, /"index" \(use "position" instead\)/)
      assert.match(err.message, /Required: type, trackType\./)
      assert.match(err.message, /Allowed fields: .*position/)
      return true
    },
  )

  await assert.rejects(
    () => clipEdit.execute({
      projectId: 'clip_test',
      description: 'Add text with multiple wrong fields',
      operations: [{ type: 'add_text', text: 'Hi', x: 0.5, y: 0.8 }],
    }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /\(add_text\)/)
      assert.match(err.message, /content is required/)
      assert.match(err.message, /"text" \(use "content" instead\)/)
      assert.match(err.message, /"x" \(use "position": \{ "x": \.\.\., "y": \.\.\. \} instead\)/)
      assert.match(err.message, /"y" \(use "position": \{ "x": \.\.\., "y": \.\.\. \} instead\)/)
      return true
    },
  )

  await assert.rejects(
    () => clipEdit.execute({
      projectId: 'clip_test',
      description: 'Nested transform mistake',
      operations: [{ type: 'set_transform', clipId: 'c1', transform: { scale: 1.2 } }],
    }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /\(set_transform\)/)
      assert.match(err.message, /pass transform fields flat on the operation/)
      return true
    },
  )

  await assert.rejects(
    () => clipEdit.execute({
      projectId: 'clip_test',
      description: 'Flat relink mistake',
      operations: [{ type: 'relink_media', mediaId: 'm1', path: 'sample.mp4' }],
    }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /\(relink_media\)/)
      assert.match(err.message, /nest media source fields inside "source"/)
      return true
    },
  )

  await assert.rejects(
    () => clipEdit.execute({
      projectId: 'clip_test',
      description: 'Batch with three invalid ops',
      operations: [
        { type: 'add_track', trackType: 'video', index: 0 },
        { type: 'trim_clip', clipId: 'c1', inPointSec: 0.5 },
        { type: 'move_clip', clipId: 'c1', toSec: 2, toTrackId: 't2' },
      ],
    }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /Found 3 invalid operations/)
      assert.match(err.message, /use "sourceInSec" instead/)
      assert.match(err.message, /use "startSec" instead/)
      assert.match(err.message, /use "trackId" instead/)
      assert.equal(err.details.errors.length, 3)
      return true
    },
  )

  await assert.rejects(
    () => clipEdit.execute({
      projectId: 'clip_test',
      description: 'Motion expression must still win over invalid-json aggregation',
      operations: [
        { type: 'add_track', trackType: 'video', index: 0 },
        { type: 'add_track', trackType: 'video', index: 1, expression: '1+1' },
      ],
    }),
    (err) => err.code === 'motion-expression-denied',
  )
})

test('clip_analyze cross-mode errors include supported parameter lists and mode routing hints', async () => {
  const tools = createClipTools({ store: { paths: { dir: '/tmp', tmpDir: '/tmp', vaultDir: '/tmp', projectsDir: '/tmp', mediaDir: '/tmp', motionDir: '/tmp' } } })
  const analyze = tools.find((t) => t.name === 'clip_analyze')

  await assert.rejects(
    () => analyze.execute({ mode: 'plan', projectId: 'clip_test', canvasNodeId: 'node_1' }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /canvasNodeId is only supported in media_index analysis mode\./)
      assert.match(err.message, /Use mode="media_index" to index individual assets\./)
      assert.match(err.message, /Supported parameters for mode="plan": projectId \(required\), style, targetDurationSec, aspectRatio, beats, maxClips, targetLufs\./)
      return true
    },
  )

  await assert.rejects(
    () => analyze.execute({ mode: 'plan', projectId: 'clip_test', mediaId: 'med_1' }),
    (err) => {
      assert.equal(err.code, 'invalid-json')
      assert.match(err.message, /mediaId is not supported in plan analysis mode\./)
      assert.match(err.message, /Use mode="media_index"/)
      assert.match(err.message, /Supported parameters for mode="plan":/)
      return true
    },
  )
})
