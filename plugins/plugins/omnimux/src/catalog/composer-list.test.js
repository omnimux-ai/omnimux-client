import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  composeComposerModels,
  filterComposerHubRows,
  hiddenIdSet,
  isRouteReasoningCompatible,
  modelSupportsReasoningEffort,
  modelSupportsRequestReasoningEffort,
  resolveComposerMaxTokens,
  sameModelList,
  sanitizeReasoningEfforts,
} from './composer-list.js'

/** Shipped rows: what the profile says each model looks like. */
function shipped() {
  return [
    { id: 'alpha', name: 'Alpha', contextWindow: 1000000, input: ['text', 'image'] },
    { id: 'beta', name: 'Beta', contextWindow: 500000 },
    { id: 'gamma', name: 'Gamma' },
  ]
}

/** Hub rows: what the execution hub currently serves. */
function hub(...ids) {
  return ids.map((id) => ({ id, label: `Label ${id}` }))
}

describe('composeComposerModels', () => {
  it('keeps the shipped rows for hub-listed ids, in shipped order', () => {
    const out = composeComposerModels({ hubText: hub('gamma', 'alpha'), shippedModels: shipped() })
    assert.deepEqual(out.map((row) => row.id), ['alpha', 'gamma'])
    assert.equal(out[0].contextWindow, 1000000)
    assert.deepEqual(out[0].input, ['text', 'image'])
  })

  it('drops a model the hub no longer lists', () => {
    const out = composeComposerModels({ hubText: hub('alpha', 'gamma'), shippedModels: shipped() })
    assert.deepEqual(out.map((row) => row.id), ['alpha', 'gamma'])
    assert.ok(!out.some((row) => row.id === 'beta'))
  })

  it('subtracts the user hidden set', () => {
    const out = composeComposerModels({
      hubText: hub('alpha', 'beta', 'gamma'),
      shippedModels: shipped(),
      hiddenIds: ['beta'],
    })
    assert.deepEqual(out.map((row) => row.id), ['alpha', 'gamma'])
  })

  it('cannot add a model the hub does not list, however configured', () => {
    // `beta` is shipped and not hidden, but the hub dropped it: membership wins.
    const out = composeComposerModels({
      hubText: hub('alpha'),
      shippedModels: shipped(),
      hiddenIds: [],
    })
    assert.deepEqual(out.map((row) => row.id), ['alpha'])
  })

  it('appends hub-only ids after shipped rows and carries a declared execution profile', () => {
    const out = composeComposerModels({
      hubText: [
        { id: 'delta', label: 'Label delta', executionProfile: {
          contextWindowTokens: 12345,
          maxOutputTokens: 678,
          inputModalities: ['text', 'image', 'video'],
          reasoningEfforts: { low: 'low', high: 'high' },
        } },
        hub('alpha')[0],
      ],
      shippedModels: shipped(),
    })
    assert.deepEqual(out.map((row) => row.id), ['alpha', 'delta'])
    const added = out.find((row) => row.id === 'delta')
    assert.deepEqual(added, {
      id: 'delta',
      name: 'Label delta',
      contextWindow: 12345,
      maxTokens: 678,
      input: ['text', 'image'],
      reasoningEfforts: { low: 'low', high: 'high' },
    })
    // Values the gateway does not declare are not guessed.
    assert.equal('promptCaching' in added, false)
  })

  it('lets the gateway profile update a shipped row without dropping its display name', () => {
    const out = composeComposerModels({
      hubText: [{ id: 'alpha', label: 'Gateway Alpha', executionProfile: {
        contextWindowTokens: 999,
        maxOutputTokens: 111,
        inputModalities: ['text'],
      } }],
      shippedModels: shipped(),
    })
    assert.equal(out[0].name, 'Alpha')
    assert.equal(out[0].contextWindow, 999)
    assert.equal(out[0].maxTokens, 111)
    assert.deepEqual(out[0].input, ['text'])
  })

  it('keeps only id and label when the hub has no execution profile', () => {
    const out = composeComposerModels({ hubText: hub('delta'), shippedModels: shipped() })
    assert.deepEqual(out.find((row) => row.id === 'delta'), { id: 'delta', name: 'Label delta' })
  })

  it('falls back to the id as the label when the hub states none', () => {
    const out = composeComposerModels({ hubText: [{ id: 'epsilon' }], shippedModels: shipped() })
    assert.deepEqual(out, [{ id: 'epsilon', name: 'epsilon' }])
  })

  it('returns an empty list for an empty hub bucket, leaving the caller to gate', () => {
    assert.deepEqual(composeComposerModels({ hubText: [], shippedModels: shipped() }), [])
  })

  it('ignores hidden ids that reference nothing', () => {
    const out = composeComposerModels({
      hubText: hub('alpha'),
      shippedModels: shipped(),
      hiddenIds: ['ghost'],
    })
    assert.deepEqual(out.map((row) => row.id), ['alpha'])
  })

  it('de-duplicates repeated hub and hidden entries', () => {
    const out = composeComposerModels({
      hubText: hub('alpha', 'alpha'),
      shippedModels: [...shipped(), { id: 'alpha', name: 'Alpha again' }],
      hiddenIds: ['ghost', 'ghost'],
    })
    assert.deepEqual(out.map((row) => row.id), ['alpha'])
    assert.equal(out[0].name, 'Alpha')
  })

  it('does not mutate its inputs', () => {
    const hubRows = hub('alpha')
    const shippedRows = shipped()
    const out = composeComposerModels({ hubText: hubRows, shippedModels: shippedRows })
    out[0].name = 'mutated'
    assert.equal(shippedRows[0].name, 'Alpha')
    assert.equal(hubRows[0].id, 'alpha')
  })

  it('survives absent or malformed input', () => {
    assert.deepEqual(composeComposerModels({}), [])
    assert.deepEqual(composeComposerModels(undefined), [])
    assert.deepEqual(composeComposerModels({ hubText: [null, 7, { id: '  ' }], shippedModels: [null, 'x'] }), [])
  })

  it('excludes custom BYOK, unselectable, and non-streaming rows while preserving bare fixtures', () => {
    const rows = [
      { id: 'alpha', label: 'Alpha', executionProfile: { streaming: true } },
      { id: 'byok-openai', label: 'BYOK OpenAI', source: 'custom' },
      { id: 'gemini-4-argon', label: 'Argon', selectable: false },
      { id: 'jev-decision', label: 'Decision', selectable: true, executionProfile: { streaming: false } },
      { id: 'beta', label: 'Beta' },
    ]
    assert.deepEqual(filterComposerHubRows(rows).map((row) => row.id), ['alpha', 'beta'])

    const out = composeComposerModels({
      hubText: rows,
      shippedModels: [
        { id: 'alpha', name: 'Alpha' },
        { id: 'byok-openai', name: 'BYOK' },
        { id: 'gemini-4-argon', name: 'Argon' },
        { id: 'jev-decision', name: 'Decision' },
        { id: 'beta', name: 'Beta' },
      ],
    })
    assert.deepEqual(out.map((row) => row.id), ['alpha', 'beta'])
  })
})

describe('hiddenIdSet', () => {
  it('trims, drops blanks, and ignores non-strings', () => {
    assert.deepEqual([...hiddenIdSet([' a ', '', 'b', 7, null])], ['a', 'b'])
    assert.deepEqual([...hiddenIdSet('a,b')], [])
    assert.deepEqual([...hiddenIdSet(undefined)], [])
  })
})

describe('sameModelList', () => {
  it('is order- and key-order-sensitive only where a reader would see it', () => {
    assert.equal(sameModelList([{ id: 'a', name: 'A' }], [{ name: 'A', id: 'a' }]), true)
    assert.equal(sameModelList([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'a' }]), false)
    assert.equal(sameModelList([{ id: 'a' }], [{ id: 'a', name: 'A' }]), false)
  })

  it('treats non-arrays as empty', () => {
    assert.equal(sameModelList(undefined, []), true)
    assert.equal(sameModelList(null, []), true)
  })
})

describe('reasoning effort sanitization & compatibility', () => {
  it('sanitizes gateway reasoningEfforts and strips empty or malformed maps', () => {
    assert.equal(sanitizeReasoningEfforts(undefined), undefined)
    assert.equal(sanitizeReasoningEfforts({}), undefined)
    assert.equal(sanitizeReasoningEfforts({ off: null }), undefined)
    assert.equal(sanitizeReasoningEfforts({ low: '', high: '  ' }), undefined)
    assert.deepEqual(
      sanitizeReasoningEfforts({ off: null, low: ' low ', high: 'high', unknown: 'x' }),
      { off: null, low: 'low', high: 'high' },
    )
  })

  it('drops stale reasoningEfforts on shipped rows when a gateway profile omits them', () => {
    const out = composeComposerModels({
      hubText: [
        {
          id: 'gemini-3.8-flash',
          label: 'Gemini 3.8 Flash',
          executionProfile: {
            source: 'gateway',
            reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' },
          },
        },
        {
          id: 'seed-evolving',
          label: 'seed-evolving',
          executionProfile: { source: 'gateway' },
        },
        {
          id: 'empty-efforts',
          label: 'Empty Efforts',
          executionProfile: { source: 'gateway', reasoningEfforts: {} },
        },
      ],
      shippedModels: [
        {
          id: 'gemini-3.8-flash',
          name: 'Gemini 3.8 Flash',
          reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
        },
        {
          id: 'seed-evolving',
          name: 'seed-evolving',
          reasoningEfforts: { low: 'low', max: 'max' },
        },
      ],
    })
    assert.deepEqual(out.find((r) => r.id === 'gemini-3.8-flash')?.reasoningEfforts, {
      low: 'low',
      medium: 'medium',
      high: 'high',
    })
    assert.equal(Object.hasOwn(out.find((r) => r.id === 'seed-evolving'), 'reasoningEfforts'), false)
    assert.equal(Object.hasOwn(out.find((r) => r.id === 'empty-efforts'), 'reasoningEfforts'), false)
  })

  it('checks per-model and heterogeneous route-level reasoning compatibility accurately', () => {
    const seedEvolving = { id: 'seed-evolving' }
    const gemini38 = { id: 'gemini-3.8-flash', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } }
    const gemini4Neon = { id: 'gemini-4-neon', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' } }
    const deepseekFlash = { id: 'deepseek-flash', reasoningEfforts: { low: 'low', high: 'high', max: 'max' } }
    const withOff = { id: 'with-off', reasoningEfforts: { off: null, high: 'high' } }

    assert.equal(modelSupportsReasoningEffort(seedEvolving, undefined), true)
    assert.equal(modelSupportsReasoningEffort(seedEvolving, 'off'), true)
    assert.equal(modelSupportsReasoningEffort(seedEvolving, 'max'), false)
    assert.equal(modelSupportsReasoningEffort({ id: 'valueless', reasoningEfforts: null }, 'high'), false)
    assert.equal(modelSupportsReasoningEffort({ id: 'valueless', reasoningEfforts: null }, 'off'), true)
    assert.equal(isRouteReasoningCompatible([{ id: 'valueless', reasoningEfforts: null }], 'high'), false)
    assert.equal(modelSupportsRequestReasoningEffort({ id: 'valueless', reasoningEfforts: null }, 'off'), false)
    assert.equal(modelSupportsReasoningEffort(gemini38, 'high'), true)
    assert.equal(modelSupportsReasoningEffort(gemini38, 'max'), false)
    assert.equal(modelSupportsReasoningEffort(withOff, 'off'), true)
    assert.equal(modelSupportsReasoningEffort(deepseekFlash, 'max'), true)

    assert.equal(isRouteReasoningCompatible([seedEvolving, gemini38, gemini4Neon, deepseekFlash], undefined), true)
    assert.equal(isRouteReasoningCompatible([seedEvolving, gemini38, gemini4Neon, deepseekFlash], 'max'), false)
    assert.equal(isRouteReasoningCompatible([gemini38, gemini4Neon, deepseekFlash], 'high'), true)
    assert.equal(isRouteReasoningCompatible([gemini38, gemini4Neon, deepseekFlash], 'medium'), false)
    assert.equal(isRouteReasoningCompatible([gemini38, gemini4Neon, deepseekFlash], 'off'), false)

    assert.equal(modelSupportsRequestReasoningEffort(seedEvolving, undefined), true)
    assert.equal(modelSupportsRequestReasoningEffort(seedEvolving, 'off'), false)
    assert.equal(modelSupportsRequestReasoningEffort(seedEvolving, 'max'), false)
    assert.equal(modelSupportsRequestReasoningEffort(withOff, 'off'), true)
    assert.equal(modelSupportsRequestReasoningEffort(gemini38, 'high'), true)
    assert.equal(modelSupportsRequestReasoningEffort(gemini38, 'max'), false)
    assert.equal(modelSupportsRequestReasoningEffort(gemini38, 'off'), false)
  })
})

describe('resolveComposerMaxTokens', () => {
  it('bounds capability maxOutputTokens per window tier so compaction thresholds stay healthy', () => {
    const cases = [
      { id: '128k-64k', cw: 128_000, maxOut: 65_536, expectedMaxTokens: 25_600 },
      { id: '200k-64k', cw: 200_000, maxOut: 64_000, expectedMaxTokens: 32_768 },
      { id: '202k-131k', cw: 202_752, maxOut: 131_072, expectedMaxTokens: 32_768 },
      { id: '262k-262k', cw: 262_144, maxOut: 262_144, expectedMaxTokens: 32_768 },
      { id: '272k-128k', cw: 272_000, maxOut: 128_000, expectedMaxTokens: 32_768 },
      { id: '1m-64k', cw: 1_048_576, maxOut: 65_536, expectedMaxTokens: 65_536 },
      { id: '1m-262k', cw: 1_048_576, maxOut: 262_144, expectedMaxTokens: 65_536 },
      { id: '1m-384k', cw: 1_000_000, maxOut: 384_000, expectedMaxTokens: 65_536 },
    ]
    const headroomTokens = 24_576
    const retainRatio = 0.16

    for (const item of cases) {
      const resolved = resolveComposerMaxTokens(item.maxOut, item.cw)
      assert.equal(resolved, item.expectedMaxTokens, item.id)
      assert.ok(resolved <= item.maxOut, `${item.id}: must not exceed capability`)
      const messageBudget = item.cw - resolved
      assert.ok(messageBudget > 0, `${item.id}: positive messageBudget`)
      const thresholdTokens = Math.floor(Math.min(item.cw * 0.8, messageBudget - headroomTokens))
      const retainTokens = Math.floor(messageBudget * retainRatio)
      assert.ok(thresholdTokens > retainTokens, `${item.id}: threshold must exceed retain`)
      assert.ok(thresholdTokens >= Math.floor(item.cw * 0.6), `${item.id}: threshold >= 60% of window (${thresholdTokens})`)
    }

    assert.equal(resolveComposerMaxTokens(262_144, undefined), 32_768)
    assert.equal(resolveComposerMaxTokens(undefined, 1_000_000), undefined)
    assert.equal(resolveComposerMaxTokens(0, 1_000_000), undefined)

    const composed = composeComposerModels({
      hubText: [
        { id: 'gpt-5.5', label: 'GPT 5.5', executionProfile: { contextWindowTokens: 272_000, maxOutputTokens: 128_000 } },
        { id: 'shipped-200k', label: 'Shipped', executionProfile: { maxOutputTokens: 128_000 } },
      ],
      shippedModels: [{ id: 'shipped-200k', name: 'Shipped 200K', contextWindow: 200_000 }],
    })
    assert.equal(composed.find((row) => row.id === 'gpt-5.5')?.maxTokens, 32_768)
    assert.equal(composed.find((row) => row.id === 'shipped-200k')?.maxTokens, 32_768)
  })
})
