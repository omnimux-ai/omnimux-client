import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createLibraryStore } from './library.js'
import { PRODUCT_IMPORT_ACTION, registerProductImportActionCard, validateProductImportDetails } from './action-card.js'

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

function createHarness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-products-card-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const paths = { dir, libraryFile: join(dir, 'library.json'), mediaDir: join(dir, 'media'), trustedRoot: dir }
  const library = createLibraryStore({ paths })
  let registeredKind = null
  let skillFactory = null
  let enabled = true
  const decisions = new Map()
  const actionCards = {
    register(kind) {
      registeredKind = kind
      return () => { registeredKind = null }
    },
    view() {
      return { proposals: {}, decisions: Object.fromEntries(decisions) }
    },
    record(_agent, decision) {
      decisions.set(decision.cardId, decision)
    },
    skillProvider(candidate, get) {
      return () => ({
        name: candidate.provider,
        list: async () => (enabled ? [candidate] : []),
        get,
      })
    },
  }
  const skills = {
    registerProvider(factory) {
      skillFactory = factory
      return () => { skillFactory = null }
    },
  }
  const ctx = {
    inject(deps, cb) {
      if (deps.includes('skills')) cb({ actionCards, skills, effect: (fn) => fn() })
      else if (deps.includes('actionCards')) cb({ actionCards, effect: (fn) => fn() })
    },
  }
  registerProductImportActionCard(ctx, {
    library,
    paths,
    resolveProductMediaRefs: async (media) => media,
  })
  return {
    dir,
    paths,
    library,
    decisions,
    agent: { session: {} },
    getKind: () => registeredKind,
    getSkillFactory: () => skillFactory,
    setEnabled: (v) => { enabled = v },
  }
}

describe('omnimux_product_import_plan host action card', () => {
  it('validates schema strictly and rejects malformed items', () => {
    assert.equal(validateProductImportDetails(null).success, false)
    assert.equal(validateProductImportDetails({ items: [] }).success, false)
    assert.equal(validateProductImportDetails({
      items: [{ id: 'dup', name: 'A' }, { id: 'dup', name: 'B' }],
    }).success, false)
    assert.equal(validateProductImportDetails({
      items: [{ id: 'bad', name: 'a/b' }],
    }).success, false)
    const ok = validateProductImportDetails({
      onConflict: 'update',
      items: [{
        id: 'p1',
        name: '冰感防晒霜',
        kind: 'physical',
        selling_points: '清爽不粘腻',
        categories: ['美妆'],
        thumbnailUrl: 'https://cdn.example.com/sunscreen.jpg',
        coverMediaId: 'med_cover_1',
      }],
    })
    assert.equal(ok.success, true)
    assert.equal(ok.data.onConflict, 'update')
    assert.equal(ok.data.items[0].defaultSelected, true)
    assert.equal(ok.data.items[0].thumbnailUrl, 'https://cdn.example.com/sunscreen.jpg')
    assert.equal(ok.data.items[0].coverMediaId, 'med_cover_1')

    assert.equal(validateProductImportDetails({
      items: [{ id: 'p2', name: '草稿商品', thumbnailUrl: '/omnimux/products/draft-media/med_draft_1' }],
    }).success, true)
    assert.equal(validateProductImportDetails({
      items: [{ id: 'p3', name: '已有商品', thumbnailUrl: '/omnimux/products/prd_1?preview=med_1' }],
    }).success, true)

    for (const badUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg></svg>',
      'http://insecure.example.com/a.png',
      'file:///tmp/a.png',
      '/tmp/a.png',
      '//evil.example.com/a.png',
      '/omnimux/products/../../etc/passwd',
    ]) {
      assert.equal(
        validateProductImportDetails({ items: [{ id: 'bad_thumb', name: '商品', thumbnailUrl: badUrl }] }).success,
        false,
        `expected unsafe thumbnailUrl to fail: ${badUrl}`,
      )
    }
    assert.equal(
      validateProductImportDetails({ items: [{ id: 'bad_mid', name: '商品', coverMediaId: '../escape' }] }).success,
      false,
    )
  })

  it('imports selected subset with name overrides, copies proposal media, and refuses forged payload media/paths', async (t) => {
    const h = createHarness(t)
    const samplePng = join(h.dir, 'cover.png')
    writeFileSync(samplePng, TINY_PNG)

    const proposal = {
      cardId: 'card_1',
      turn: 1,
      action: PRODUCT_IMPORT_ACTION,
      title: '批量入库',
      brief: '请勾选',
      details: validateProductImportDetails({
        items: [
          { id: 'p1', name: '防晒霜', selling_points: 'SPF50+', media: [samplePng] },
          { id: 'p2', name: '补光灯', selling_points: '便携折叠' },
        ],
      }).data,
    }

    const forged = await h.getKind().act(h.agent, proposal, 'import', {
      selectedIds: ['p1'],
      media: ['/etc/passwd'],
    })
    assert.deepEqual(forged, { status: 'refused', reason: 'forbidden-payload-field' })

    const unknown = await h.getKind().act(h.agent, proposal, 'import', { selectedIds: ['missing'] })
    assert.deepEqual(unknown, { status: 'refused', reason: 'unknown-item' })

    const res = await h.getKind().act(h.agent, proposal, 'import', {
      selectedIds: ['p1'],
      nameOverrides: { p1: '冰感防晒霜 Pro' },
    })
    assert.equal(res.status, 'settled')
    assert.equal(res.decision.phase, 'imported')
    assert.equal(res.decision.data.importedCount, 1)
    assert.equal(h.library.list().length, 1)
    assert.equal(h.library.list()[0].name, '冰感防晒霜 Pro')
    assert.equal(h.library.list()[0].media.length, 1)

    // Repeat submission is idempotent.
    const repeat = await h.getKind().act(h.agent, proposal, 'import', { selectedIds: ['p1', 'p2'] })
    assert.equal(repeat.status, 'settled')
    assert.equal(h.library.list().length, 1)
  })

  it('handles conflict skip/update and partial failure retry', async (t) => {
    const h = createHarness(t)
    const existing = h.library.add({ name: '便携补光灯', selling_points: '旧卖点', requireContent: true })

    const skipProposal = {
      cardId: 'card_skip',
      turn: 1,
      action: PRODUCT_IMPORT_ACTION,
      title: '冲突跳过',
      brief: '',
      details: validateProductImportDetails({
        onConflict: 'skip',
        items: [
          { id: 'c1', name: '便携补光灯', selling_points: '新卖点' },
          { id: 'c2', name: '无卖点空商品' },
        ],
      }).data,
    }
    const partial = await h.getKind().act(h.agent, skipProposal, 'import', { selectedIds: ['c1', 'c2'] })
    assert.equal(partial.decision.phase, 'partial')
    assert.equal(partial.decision.data.skippedCount, 1)
    assert.equal(partial.decision.data.failedCount, 1)
    assert.equal(h.library.get(existing.id).selling_points, '旧卖点')

    const updateProposal = {
      cardId: 'card_upd',
      turn: 2,
      action: PRODUCT_IMPORT_ACTION,
      title: '冲突更新',
      brief: '',
      details: validateProductImportDetails({
        onConflict: 'update',
        items: [{ id: 'u1', name: '便携补光灯', selling_points: '升级柔光' }],
      }).data,
    }
    const updated = await h.getKind().act(h.agent, updateProposal, 'import', { selectedIds: ['u1'] })
    assert.equal(updated.decision.phase, 'imported')
    assert.equal(updated.decision.data.updatedCount, 1)
    assert.equal(h.library.get(existing.id).selling_points, '升级柔光')
  })

  it('registers hidden skill behind actionCards.skillProvider switch', async (t) => {
    const h = createHarness(t)
    const provider = h.getSkillFactory()()
    const listedOn = await provider.list()
    assert.equal(listedOn.length, 1)
    assert.equal(listedOn[0].invocation.userInvocable, false)
    h.setEnabled(false)
    const listedOff = await provider.list()
    assert.deepEqual(listedOff, [])
  })
})
