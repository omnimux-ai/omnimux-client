import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ANIMAL_CATEGORY_IDS,
  isAnimalTier,
  normalizeSelection,
  validateSelection,
  visibleCategoriesForTier,
} from './taxonomy.js'
import { randomizeSelection } from './randomize.js'
import { buildCharacterPrompt, buildMultiViewPromptForTier, buildReferencePrompt, combineStylePrompt } from './prompt-builder.js'
import { insertMentionToken, normalizeMentions } from './mention.js'

const here = dirname(fileURLToPath(import.meta.url))
const taxonomy = JSON.parse(readFileSync(join(here, '..', '..', 'data', 'taxonomy.json'), 'utf8'))

describe('omnimux-influencer taxonomy & prompt rules', () => {
  it('filters visible categories between human tiers and animal tiers cleanly', () => {
    assert.equal(isAnimalTier('cats'), true)
    assert.equal(isAnimalTier('dogs'), true)
    assert.equal(isAnimalTier('normal'), false)

    const catCats = visibleCategoriesForTier(taxonomy, 'cats').map((c) => c.id)
    for (const coreId of ANIMAL_CATEGORY_IDS) {
      assert.equal(catCats.includes(coreId), true)
    }
    assert.equal(catCats.includes('gender'), true)
    assert.equal(catCats.includes('ethnicity_origin_base'), false)
    assert.equal(catCats.length, 12)

    const normalCats = visibleCategoriesForTier(taxonomy, 'normal').map((c) => c.id)
    assert.equal(normalCats.includes('animal_breed'), false)
    assert.equal(normalCats.includes('gender'), true)
    assert.equal(normalCats.includes('freak_head'), true)
    assert.equal(normalCats.length, 18)

    const totalCats = visibleCategoriesForTier(taxonomy, 'total').map((c) => c.id)
    assert.equal(totalCats.includes('freak_head'), true)
    assert.equal(totalCats.length, 18)
  })

  it('rejects cross-category conflicts (heavy_no_tall, ultra_no_longneck, longneck_no_buckteeth)', () => {
    const heavyTall = validateSelection(taxonomy, 'normal', {
      body_type: ['body_heavy'],
      height: ['h_tall'],
    })
    assert.equal(heavyTall.valid, false)
    assert.ok(heavyTall.conflicts.some((c) => c.id === 'heavy_no_tall'))

    const ultraNeck = validateSelection(taxonomy, 'total', {
      body_type: ['body_ultra'],
      freak_neck: ['neck_long'],
    })
    assert.equal(ultraNeck.valid, false)
    assert.ok(ultraNeck.conflicts.some((c) => c.id === 'ultra_no_longneck'))

    const neckTeeth = validateSelection(taxonomy, 'freak', {
      freak_neck: ['neck_long'],
      freak_face: ['ff_teeth_11'],
    })
    assert.equal(neckTeeth.valid, false)
    assert.ok(neckTeeth.conflicts.some((c) => c.id === 'longneck_no_buckteeth'))
  })

  it('enforces facial hair gender gate and accessory acc_none mutual exclusion', () => {
    const femStubble = normalizeSelection(taxonomy, 'freak', {
      gender: ['female'],
      facial_hair: ['fh_stubble'],
    })
    assert.equal(femStubble.facial_hair, undefined)

    const accExclusive = normalizeSelection(taxonomy, 'freak', {
      accessory: ['acc_glasses', 'acc_none'],
    })
    assert.deepEqual(accExclusive.accessory, ['acc_none'])
  })

  it('randomizeSelection respects locked categories and returns conflict-free traits', () => {
    const picked = randomizeSelection(
      taxonomy,
      'freak',
      ['gender'],
      { gender: ['female'], hair: ['hs_bald'] },
      () => 0.42,
    )
    assert.deepEqual(picked.gender, ['female'])
    assert.equal(validateSelection(taxonomy, 'freak', picked).valid, true)
  })

  it('compiles human, animal, reference, and multi-view prompts cleanly', () => {
    const catPrompt = buildCharacterPrompt(taxonomy, {
      tier: 'cats',
      selection: { animal_breed: ['cat_siamese'], coat_color: ['coat_white'] },
      brief: 'wearing tiny sunglasses',
    })
    assert.match(catPrompt, /anthropomorphic bipedal cat/i)
    assert.match(catPrompt, /Siamese breed features/i)
    assert.match(catPrompt, /white coat fur/i)
    assert.match(catPrompt, /tiny sunglasses/)

    const refPrompt = buildReferencePrompt(taxonomy, {
      tier: 'normal',
      selection: { gender: ['female'] },
      brief: 'change jacket to leather',
    })
    assert.match(refPrompt, /only as inspiration/i)
    assert.match(refPrompt, /do not lock the reference identity/i)
    assert.match(refPrompt, /Female/)
    assert.match(refPrompt, /change jacket to leather/)

    assert.match(buildMultiViewPromptForTier('dogs'), /anthropomorphic bipedal dog/i)
    assert.match(buildMultiViewPromptForTier('normal'), /five full-body panels[\s\S]*three large close-up portraits/)
    assert.equal(combineStylePrompt('Cel style', 'wave hand', 'motion'), 'Cel style\n\nwave hand')
  })

  it('parses and validates @image / @图 mentions within bounds', () => {
    const inserted = insertMentionToken('Make @', 6, 2, 'zh')
    assert.equal(inserted.text.trim(), 'Make @图 2')
    assert.equal(normalizeMentions('Have @图 1 and @image 2 smile', 2).valid, true)
    assert.equal(normalizeMentions('Have @图 3 smile', 2).valid, false)
  })
})
