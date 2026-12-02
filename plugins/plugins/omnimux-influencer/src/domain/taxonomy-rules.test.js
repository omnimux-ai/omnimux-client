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
    assert.deepEqual(catCats, ANIMAL_CATEGORY_IDS)

    const normalCats = visibleCategoriesForTier(taxonomy, 'normal').map((c) => c.id)
    assert.equal(normalCats.includes('animal_breed'), false)
    assert.equal(normalCats.includes('gender'), true)
    assert.equal(normalCats.includes('freak_head'), false)

    const totalCats = visibleCategoriesForTier(taxonomy, 'total').map((c) => c.id)
    assert.equal(totalCats.includes('freak_head'), true)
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
      selection: { animal_breed: ['cat_sphynx'], coat_color: ['coat_white'] },
      brief: 'wearing tiny sunglasses',
    })
    assert.match(catPrompt, /domestic cat/i)
    assert.match(catPrompt, /tiny sunglasses/)

    const refPrompt = buildReferencePrompt(taxonomy, {
      tier: 'normal',
      selection: { gender: ['female'] },
      brief: 'change jacket to leather',
    })
    assert.match(refPrompt, /strict identity anchor/i)
    assert.match(refPrompt, /change jacket to leather/)

    assert.match(buildMultiViewPromptForTier('dogs'), /animal character turnaround/i)
    assert.match(buildMultiViewPromptForTier('normal'), /16:9 horizontal 2x2/)
    assert.equal(combineStylePrompt('Cel style', 'wave hand', 'motion'), 'Cel style\n\nwave hand')
  })

  it('parses and validates @image / @图 mentions within bounds', () => {
    const inserted = insertMentionToken('Make @', 6, 2, 'zh')
    assert.equal(inserted.text.trim(), 'Make @图 2')
    assert.equal(normalizeMentions('Have @图 1 and @image 2 smile', 2).valid, true)
    assert.equal(normalizeMentions('Have @图 3 smile', 2).valid, false)
  })
})
