import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createInfluencerRunner } from '../runner.js'
import { createTaskStore } from '../store.js'
import { randomizeSelection } from './randomize.js'
import {
  ALL_TIERS,
  filterOptionsForTier,
  isAnimalTier,
  normalizeSelection,
  validateSelection,
  visibleCategoriesForTier,
} from './taxonomy.js'
import {
  buildCharacterPrompt,
  buildMultiViewPrompt,
  buildMultiViewPromptForTier,
  buildReferencePrompt,
  extractTraitFragments,
} from './prompt-builder.js'

const HUMAN_ORDER = [
  'gender',
  'ethnicity_origin_base',
  'age',
  'skin_tone',
  'height',
  'body_type',
  'proportions',
  'freak_head',
  'freak_neck',
  'eye_shape',
  'eye_color',
  'freak_face',
  'facial_hair',
  'hair',
  'hair_colour',
  'distinctive',
  'aesthetic',
  'accessory',
]

const ANIMAL_ORDER = [
  'animal_breed',
  'coat_color',
  'coat_pattern',
  'gender',
  'height',
  'body_type',
  'proportions',
  'hair',
  'hair_colour',
  'distinctive',
  'aesthetic',
  'accessory',
]

const here = dirname(fileURLToPath(import.meta.url))
const taxonomy = JSON.parse(readFileSync(join(here, '..', '..', 'data', 'taxonomy.json'), 'utf8'))

function seededRng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function getCategoryPromptArray(container, catId) {
  if (!container || typeof container !== 'object') return []
  const hit = Object.entries(container).find(([k]) => k === catId)
  return Array.isArray(hit?.[1]) ? hit[1] : []
}

function expectedFragmentFor(tier, catId, optId) {
  if (isAnimalTier(tier)) {
    const animalEntries = getCategoryPromptArray(taxonomy.prompt_map?.animal_categories, catId)
    const override = animalEntries.find((entry) => entry.id === optId)
    if (override?.fragment) return override.fragment.trim()
  }
  const catEntries = getCategoryPromptArray(taxonomy.prompt_map?.categories, catId)
  const hit = catEntries.find((entry) => entry.id === optId)
  return typeof hit?.fragment === 'string' ? hit.fragment.trim() : optId
}

describe('omnimux-influencer prompt assembly parity properties', () => {
  it('property: every visible option across all 5 tiers and 21 categories resolves from nested prompt_map into character prompts', () => {
    for (const tier of ALL_TIERS) {
      const visibleCats = visibleCategoriesForTier(taxonomy, tier)
      const expectedCatCount = isAnimalTier(tier) ? 12 : 18
      assert.equal(
        visibleCats.length,
        expectedCatCount,
        `tier "${tier}" must expose ${expectedCatCount} visible categories matching taxonomy.json visibleIn`,
      )

      for (const cat of visibleCats) {
        const visibleOpts = filterOptionsForTier(cat, tier)
        assert.ok(visibleOpts.length > 0, `${tier}/${cat.id} must have visible options`)
        for (const opt of visibleOpts) {
          const singleSelection = Object.fromEntries([[cat.id, [opt.id]]])
          const fragments = extractTraitFragments(taxonomy, tier, singleSelection)
          const wantFragment = expectedFragmentFor(tier, cat.id, opt.id)
          assert.ok(
            fragments.includes(wantFragment),
            `${tier}/${cat.id}/${opt.id} expected fragment "${wantFragment}", got ${JSON.stringify(fragments)}`,
          )

          const prompt = buildCharacterPrompt(taxonomy, { tier, selection: singleSelection })
          assert.ok(
            prompt.includes(wantFragment),
            `buildCharacterPrompt(${tier}, ${cat.id}=${opt.id}) missing "${wantFragment}"`,
          )
          assert.match(prompt, /16:9 landscape canvas/)
          assert.match(prompt, /#FFFFFF/)
        }

        // Distinct fragments inside a category must yield distinct generated prompts (except female facial_hair gate)
        if (cat.id !== 'facial_hair' && visibleOpts.length >= 2) {
          const first = visibleOpts.at(0)
          const second = visibleOpts.at(-1)
          const fragA = expectedFragmentFor(tier, cat.id, first.id)
          const fragB = expectedFragmentFor(tier, cat.id, second.id)
          if (fragA !== fragB) {
            const pA = buildCharacterPrompt(taxonomy, { tier, selection: Object.fromEntries([[cat.id, [first.id]]]) })
            const pB = buildCharacterPrompt(taxonomy, { tier, selection: Object.fromEntries([[cat.id, [second.id]]]) })
            assert.notEqual(pA, pB, `distinct options ${first.id} vs ${second.id} must produce different prompts`)
          }
        }
      }
    }
  })

  it('property: seeded randomized selections across all tiers produce distinct, complete 16:9 prompts without losing traits', () => {
    const distinctPrompts = new Set()
    const humanPrompts = []

    for (const tier of ALL_TIERS) {
      for (let i = 1; i <= 5; i += 1) {
        const rng = seededRng(20261206 + ALL_TIERS.indexOf(tier) * 100 + i)
        const sel = randomizeSelection(taxonomy, tier, [], {}, rng)
        const norm = normalizeSelection(taxonomy, tier, sel)
        const prompt = buildCharacterPrompt(taxonomy, { tier, selection: norm, brief: `seed-${i}` })
        distinctPrompts.add(prompt)

        const order = isAnimalTier(tier) ? ANIMAL_ORDER : HUMAN_ORDER
        for (const catId of order) {
          const pickedPair = Object.entries(norm).find(([k]) => k === catId)
          const pickedIds = Array.isArray(pickedPair?.[1]) ? pickedPair[1] : []
          for (const optId of pickedIds) {
            const want = expectedFragmentFor(tier, catId, optId)
            assert.ok(prompt.includes(want), `${tier} seed=${i} missing fragment "${want}" for ${catId}:${optId}`)
          }
        }

        assert.ok(prompt.includes(`seed-${i}`))
        if (isAnimalTier(tier)) {
          const species = tier === 'dogs' ? 'dog' : 'cat'
          assert.ok(prompt.includes(`anthropomorphic bipedal ${species}`))
          assert.equal(prompt.includes('pores'), false)
          assert.equal(prompt.includes('both hands'), false)
          assert.equal(prompt.includes('soles of both shoes'), false)
          assert.equal(prompt.includes('Trans woman'), false)
          assert.equal(prompt.includes('Non-binary person'), false)
        } else {
          humanPrompts.push(prompt)
          if (tier === 'normal') assert.match(prompt, /^Natural, realistic, character reference portrait of a/)
          if (tier === 'freak') assert.match(prompt, /^Stylized, slightly exaggerated, character reference portrait of a/)
          if (tier === 'total') assert.match(prompt, /^Extreme caricature, exaggerated proportions, character reference portrait of a/)
        }
      }
    }

    assert.equal(distinctPrompts.size, ALL_TIERS.length * 5, 'distinct seeds must produce 25 distinct character prompts')
    assert.ok(humanPrompts.every((p) => p.includes('LEFT HALF:') && p.includes('RIGHT HALF:') && p.includes('pure white background (#FFFFFF)')))

    // Empty animal defaults inject species baseline
    const emptyCat = buildCharacterPrompt(taxonomy, { tier: 'cats', selection: {} })
    assert.match(emptyCat, /generic cat breed features/)
    assert.match(emptyCat, /natural breed-appropriate coat colour/)
    assert.match(emptyCat, /natural head fur/)
    assert.match(emptyCat, /casual outfit/)
  })

  it('property: reference prompts follow cloud priority rules and multi-view prompts embed 8 panels plus parent character traits', () => {
    const refHumanEmpty = buildReferencePrompt(taxonomy, { tier: 'freak', selection: {}, brief: '' })
    assert.match(refHumanEmpty, /only as inspiration/)
    assert.match(refHumanEmpty, /do not lock the reference identity/)
    assert.match(refHumanEmpty, /an original character inspired by the reference image/)

    const refHumanTraits = buildReferencePrompt(taxonomy, {
      tier: 'total',
      selection: { gender: ['trans_woman'], age: ['mature'], ethnicity_origin_base: ['indian'] },
      brief: 'wear a crimson scarf',
    })
    assert.match(refHumanTraits, /Extreme caricature, exaggerated proportions/)
    assert.match(refHumanTraits, /Trans woman/)
    assert.match(refHumanTraits, /Indian/)
    assert.match(refHumanTraits, /wear a crimson scarf/)

    const refCat = buildReferencePrompt(taxonomy, { tier: 'cats', selection: { coat_color: ['coat_white'] }, brief: 'silver visor' })
    assert.match(refCat, /only as style inspiration/)
    assert.match(refCat, /selected species takes priority over the brief and image inspiration/)
    assert.match(refCat, /white coat fur/)
    assert.match(refCat, /silver visor/)
    assert.equal(refCat.includes('a different person'), false)

    const mvHuman = buildMultiViewPrompt(taxonomy, {
      tier: 'total',
      selection: { gender: ['female'], hair: ['hs_lampshade'], ethnicity_origin_base: ['east_asian'] },
      brief: 'blue tailored coat',
    })
    assert.match(mvHuman, /five full-body panels/)
    assert.match(mvHuman, /three large close-up portraits/)
    assert.match(mvHuman, /8\. Front headshot, eyes open looking straight into the lens/)
    assert.match(mvHuman, /East Asian/)
    assert.match(mvHuman, /blue tailored coat/)
    assert.equal(mvHuman.includes('Extreme caricature, exaggerated proportions'), false)

    const mvCatEmpty = buildMultiViewPromptForTier(taxonomy, 'cats', {}, '')
    assert.match(mvCatEmpty, /retain the reference breed/)
    assert.match(mvCatEmpty, /five full-body panels/)
    assert.equal(mvCatEmpty.includes('generic cat'), false)
    assert.equal(mvCatEmpty.includes('casual outfit'), false)

    // Null/undefined taxonomy in multi-arg calls must preserve tier and brief
    const mvNullTaxCat = buildMultiViewPrompt(null, {
      tier: 'cats',
      selection: { coat_color: ['coat_white'] },
      brief: 'blue scarf',
    })
    assert.match(mvNullTaxCat, /anthropomorphic bipedal cat/)
    assert.match(mvNullTaxCat, /blue scarf/)

    const mvUndefTaxDog = buildMultiViewPromptForTier(undefined, 'dogs', {}, 'red collar')
    assert.match(mvUndefTaxDog, /anthropomorphic bipedal dog/)
    assert.match(mvUndefTaxDog, /red collar/)

    // Animal tiers skip human cross-category conflicts (body_heavy + h_tall + pr_shortlegs)
    const heavyTallAnimal = { body_type: ['body_heavy'], height: ['h_tall'], proportions: ['pr_shortlegs'] }
    assert.equal(validateSelection(taxonomy, 'cats', heavyTallAnimal).valid, true)
    assert.equal(validateSelection(taxonomy, 'dogs', heavyTallAnimal).valid, true)
    assert.equal(validateSelection(taxonomy, 'total', heavyTallAnimal).valid, false)
  })

  it('integration: runner sends distinct 16:9 trait prompts and threads parent traits into 8-panel multi-view execution', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inf-prompt-runner-'))
    const calls = []
    try {
      const store = createTaskStore({ dataDir: dir })
      const runner = createInfluencerRunner({
        store,
        dirs: { outputsDir: dir, uploadsDir: dir, cacheDir: dir },
        uploads: {
          toMediaUrl: (p) => `file://${p}`,
          validateResolvedLocalFile: async () => {},
          resolveRefToLocalOrUrl: (v) => v,
        },
        getService: (name) => {
          if (name === 'imageGenerate') {
            return {
              execute: async (req) => {
                calls.push(req)
                writeFileSync(req.dest, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
                return { path: req.dest, taskId: `hub_${calls.length}` }
              },
            }
          }
          return undefined
        },
        taxonomy,
        configStore: { readConfig: () => ({ siteOrigin: 'https://omnimux.example' }) },
      })

      const role = {
        effectiveModel: 'gpt-image-2',
        effectiveGroup: '',
        status: 'selected',
        constraints: { resolutions: ['2K'], operations: ['text_to_image', 'image_to_image'], mediaSlots: { image: { supported: true, max: 1 } } },
      }

      const taskA = await runner.runCharacterSheet({
        tier: 'total',
        selection: { gender: ['trans_woman'], age: ['mature'], ethnicity_origin_base: ['indian'] },
        brief: '',
        effectiveRole: role,
      })
      const taskB = await runner.runCharacterSheet({
        tier: 'normal',
        selection: { gender: ['female'], age: ['young'], ethnicity_origin_base: ['european'] },
        brief: '',
        effectiveRole: role,
      })

      assert.equal(calls[0].aspectRatio, '16:9')
      assert.equal(calls[1].aspectRatio, '16:9')
      assert.notEqual(calls[0].prompt, calls[1].prompt)
      assert.match(calls[0].prompt, /Trans woman/)
      assert.match(calls[0].prompt, /Indian/)
      assert.match(calls[1].prompt, /Female/)
      assert.match(calls[1].prompt, /European/)
      assert.equal(taskA.prompt, calls[0].prompt)

      await runner.runMultiView({ parentTaskId: taskA.task_id, effectiveRole: role })
      assert.equal(calls[2].aspectRatio, '16:9')
      assert.match(calls[2].prompt, /five full-body panels/)
      assert.match(calls[2].prompt, /Trans woman/)
      assert.match(calls[2].prompt, /Indian/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
