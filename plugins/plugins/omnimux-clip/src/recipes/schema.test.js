import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RECIPE_SCHEMA, validateRecipe } from './schema.js'
import { sampleRecipe } from '../../test/recipe-fixture.js'

const clone = (value) => JSON.parse(JSON.stringify(value))
const errorsOf = (recipe, options) => validateRecipe(recipe, options).errors

describe('validateRecipe', () => {
  it('accepts a real-shaped recipe and totals the segment durations', () => {
    const result = validateRecipe(sampleRecipe())
    assert.deepEqual(result.errors, [])
    assert.equal(result.ok, true)
    assert.equal(result.totalDurationSec, 23.2)
  })

  it('keeps vocabulary free: unknown kinds, styles, transitions and string or numeric beat anchors pass', () => {
    const recipe = sampleRecipe()
    recipe.slots[0].kind = 'hologram'
    recipe.segments[0].shot.kind = 'drone-whip'
    recipe.segments[0].transitionOut.type = 'whip-pan'
    recipe.captions.style = 'my-custom-style'
    recipe.segments[3].beatAnchor = 1.5
    assert.deepEqual(errorsOf(recipe), [])
  })

  it('does not require word timestamps, only warns that word-highlight needs them', () => {
    const result = validateRecipe(sampleRecipe())
    assert.ok(result.warnings.some((message) => message.includes('word timestamps')))
    const plain = sampleRecipe()
    plain.captions.style = 'segment-bar'
    assert.deepEqual(validateRecipe(plain).warnings, [])
  })

  it('rejects the wrong schema id and bad names', () => {
    assert.ok(errorsOf({ ...sampleRecipe(), schema: 'omnimux.replication-recipe/v9' }).some((m) => m.startsWith('schema')))
    assert.ok(errorsOf({ ...sampleRecipe(), name: '' }).some((m) => m.startsWith('name')))
    assert.ok(errorsOf({ ...sampleRecipe(), name: ' padded' }).some((m) => m.startsWith('name')))
    assert.ok(errorsOf({ ...sampleRecipe(), name: 'x'.repeat(41) }).some((m) => m.startsWith('name')))
    assert.deepEqual(errorsOf('not an object'), ['recipe must be a JSON object'])
  })

  it('rejects an unknown slot reference, duplicate ids and non-positive durations', () => {
    const unknownSlot = sampleRecipe()
    unknownSlot.segments[0].slots.push('ghost')
    assert.ok(errorsOf(unknownSlot).some((m) => m.includes('unknown slot ghost')))

    const duplicateSegment = sampleRecipe()
    duplicateSegment.segments[1].id = 'hook'
    assert.ok(errorsOf(duplicateSegment).some((m) => m.includes('duplicates hook')))

    const duplicateSlot = sampleRecipe()
    duplicateSlot.slots[1].id = 'scene'
    assert.ok(errorsOf(duplicateSlot).some((m) => m.includes('duplicates scene')))

    const zero = sampleRecipe()
    zero.segments[0].durationSec = 0
    assert.ok(errorsOf(zero).some((m) => m.includes('segments[0].durationSec')))
  })

  it('requires the segment total to sit inside scope.durationSec with a 0.5 second tolerance', () => {
    const near = sampleRecipe()
    near.segments[0].durationSec += 0.4
    assert.deepEqual(errorsOf(near), [])
    const far = sampleRecipe()
    far.segments[0].durationSec += 0.6
    assert.ok(errorsOf(far).some((m) => m.includes('outside scope.durationSec')))
    const badScope = sampleRecipe()
    badScope.scope.durationSec = { min: 30, max: 20 }
    assert.ok(errorsOf(badScope).some((m) => m.startsWith('scope.durationSec')))
  })

  it('bounds check points by the recipe duration', () => {
    const recipe = sampleRecipe()
    recipe.checks.push({ atSec: 30, expect: 'too late' })
    assert.ok(errorsOf(recipe).some((m) => m.includes('beyond the recipe duration')))
    assert.ok(errorsOf({ ...sampleRecipe(), checks: [] }).some((m) => m.startsWith('checks')))
  })

  it('only warns about an unknown graphic templateId', () => {
    const result = validateRecipe(sampleRecipe(), { knownTemplateIds: ['other-template'] })
    assert.equal(result.ok, true)
    assert.ok(result.warnings.some((m) => m.includes('builtin-title-bold-block')))
    assert.deepEqual(validateRecipe(sampleRecipe(), { knownTemplateIds: ['builtin-title-bold-block'] }).warnings.filter((m) => m.includes('templateId')), [])
  })

  it('accepts a slot fallback string and rejects an empty one', () => {
    const recipe = sampleRecipe()
    recipe.slots[0].fallback = ''
    assert.ok(errorsOf(recipe).some((m) => m.includes('fallback')))
  })

  it('refuses oversized recipes without walking them', () => {
    const recipe = sampleRecipe({ notes: 'x'.repeat(300 * 1024) })
    assert.match(errorsOf(recipe)[0], /exceeds/)
  })

  it('does not mutate its input', () => {
    const recipe = sampleRecipe()
    const before = clone(recipe)
    validateRecipe(recipe)
    assert.deepEqual(recipe, before)
    assert.equal(recipe.schema, RECIPE_SCHEMA)
  })
})
