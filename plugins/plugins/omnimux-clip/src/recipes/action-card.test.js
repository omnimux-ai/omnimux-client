import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RECIPE_BATCH_ACTION, registerRecipeBatchActionCard, validateRecipeBatchDetails } from './action-card.js'

function createHarness(batchOverrides = {}) {
  let registeredKind = null
  let skillFactory = null
  let disposer = null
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
      return () => ({ name: candidate.provider, list: async () => [candidate], get })
    },
  }
  const skills = {
    registerProvider(factory) {
      skillFactory = factory
      return () => { skillFactory = null }
    },
  }
  const recipeBatch = {
    create: async () => ({
      batchId: 'batch_001',
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      status: 'running',
      counts: { total: 1, queued: 0, running: 1, done: 0, failed: 0, canceled: 0 },
      items: [{ productId: 'prd_1', productName: '防晒霜', status: 'running' }],
    }),
    get: () => ({
      batchId: 'batch_001',
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      status: 'done',
      counts: { total: 1, queued: 0, running: 0, done: 1, failed: 0, canceled: 0 },
      items: [{ productId: 'prd_1', productName: '防晒霜', status: 'done', projectId: 'clip_1', projectName: '夏季 - 防晒霜' }],
    }),
    waitForIdle: async () => ({
      batchId: 'batch_001',
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      status: 'done',
      counts: { total: 1, queued: 0, running: 0, done: 1, failed: 0, canceled: 0 },
      items: [{ productId: 'prd_1', productName: '防晒霜', status: 'done', projectId: 'clip_1', projectName: '夏季 - 防晒霜' }],
    }),
    ...batchOverrides,
  }
  const ctx = {
    inject(deps, cb) {
      if (deps.includes('skills')) cb({ actionCards, skills, effect: (fn) => fn() })
      else if (deps.includes('actionCards')) cb({ actionCards, effect: (fn) => { disposer = fn() } })
    },
  }
  registerRecipeBatchActionCard(ctx, { recipeBatch })
  return {
    agent: { session: {} },
    decisions,
    getKind: () => registeredKind,
    getSkillFactory: () => skillFactory,
    dispose: () => disposer?.(),
  }
}

describe('omnimux_recipe_batch_plan host action card', () => {
  it('validates schema strictly and never fabricates estimatedCredits', () => {
    assert.equal(validateRecipeBatchDetails({ recipeAssetId: '', recipeName: 'A', products: [] }).success, false)
    assert.equal(validateRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      estimatedCredits: -1,
      products: [{ productId: 'prd_1', name: '防晒霜' }],
    }).success, false)
    const ok = validateRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      recipeThumbnailUrl: '/omnimux/api/media/file?name=recipe-cover.jpg',
      aspect: '9:16',
      durationSec: 18,
      products: [{
        productId: 'prd_1',
        name: '防晒霜',
        mediaCount: 2,
        thumbnailUrl: 'https://cdn.example.com/p1.jpg',
        coverMediaId: 'med_1',
      }],
    })
    assert.equal(ok.success, true)
    assert.equal(Object.hasOwn(ok.data, 'estimatedCredits'), false)
    assert.equal(ok.data.recipeThumbnailUrl, '/omnimux/api/media/file?name=recipe-cover.jpg')
    assert.equal(ok.data.products[0].thumbnailUrl, 'https://cdn.example.com/p1.jpg')
    assert.equal(ok.data.products[0].coverMediaId, 'med_1')

    assert.equal(validateRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      recipeThumbnailUrl: 'javascript:alert(1)',
      products: [{ productId: 'prd_1', name: '防晒霜' }],
    }).success, false)
    assert.equal(validateRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      products: [{ productId: 'prd_1', name: '防晒霜', thumbnailUrl: '/omnimux/products/../secret' }],
    }).success, false)
    assert.equal(validateRecipeBatchDetails({
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      products: [{ productId: 'prd_1', name: '防晒霜', coverMediaId: 'bad/id' }],
    }).success, false)
  })

  it('refuses unknown productIds and long prefixes, starts valid batch, syncs completion, and supports refresh', async () => {
    let createdArgs = null
    let finishIdle
    const idlePromise = new Promise((resolve) => { finishIdle = resolve })
    const h = createHarness({
      create: async (args) => {
        createdArgs = args
        return {
          batchId: 'batch_001',
          recipeAssetId: args.recipeAssetId,
          recipeName: '美妆模板',
          projectNamePrefix: args.projectNamePrefix,
          status: 'running',
          counts: { total: 1, queued: 0, running: 1, done: 0, failed: 0, canceled: 0 },
          items: [{ productId: 'prd_1', productName: '防晒霜', status: 'running' }],
        }
      },
      waitForIdle: () => idlePromise,
    })
    const proposal = {
      cardId: 'rc_1',
      turn: 1,
      action: RECIPE_BATCH_ACTION,
      title: '套拍配置',
      brief: '',
      details: validateRecipeBatchDetails({
        recipeAssetId: 'ast_1',
        recipeName: '美妆模板',
        products: [
          { productId: 'prd_1', name: '防晒霜' },
          { productId: 'prd_2', name: '修复乳' },
        ],
      }).data,
    }

    assert.deepEqual(
      await h.getKind().act(h.agent, proposal, 'start', { productIds: ['prd_unknown'] }),
      { status: 'refused', reason: 'unknown-product' },
    )
    assert.deepEqual(
      await h.getKind().act(h.agent, proposal, 'start', { productIds: ['prd_1'], projectNamePrefix: 'x'.repeat(41) }),
      { status: 'refused', reason: 'invalid-prefix' },
    )

    const started = await h.getKind().act(h.agent, proposal, 'start', { productIds: ['prd_1'], projectNamePrefix: '夏季' })
    assert.equal(started.decision.phase, 'running')
    assert.deepEqual(createdArgs, { recipeAssetId: 'ast_1', productIds: ['prd_1'], projectNamePrefix: '夏季' })

    const refreshed = await h.getKind().act(h.agent, proposal, 'refresh')
    assert.equal(refreshed.decision.phase, 'running')

    finishIdle({
      batchId: 'batch_001',
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      status: 'partial',
      counts: { total: 1, queued: 0, running: 0, done: 1, failed: 0, canceled: 0 },
      items: [{ productId: 'prd_1', productName: '防晒霜', status: 'done', projectId: 'clip_1', projectName: '夏季 - 防晒霜' }],
    })
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.decisions.get('rc_1').phase, 'partial')
  })

  it('reconciles running card via recipeBatch.get and ignores batch-not-found safely', async () => {
    const h = createHarness()
    const proposal = {
      cardId: 'rc_2',
      turn: 1,
      action: RECIPE_BATCH_ACTION,
      title: '套拍配置',
      brief: '',
      details: validateRecipeBatchDetails({
        recipeAssetId: 'ast_1',
        recipeName: '美妆模板',
        products: [{ productId: 'prd_1', name: '防晒霜' }],
      }).data,
    }
    h.decisions.set('rc_2', {
      cardId: 'rc_2',
      action: RECIPE_BATCH_ACTION,
      phase: 'running',
      data: { batchId: 'batch_001' },
    })
    await h.getKind().reconcile(h.agent, proposal)
    assert.equal(h.decisions.get('rc_2').phase, 'done')

    const missing = createHarness({
      get: () => {
        const err = new Error('missing')
        err.code = 'batch-not-found'
        throw err
      },
    })
    missing.decisions.set('rc_3', {
      cardId: 'rc_3',
      action: RECIPE_BATCH_ACTION,
      phase: 'running',
      data: { batchId: 'gone' },
    })
    await missing.getKind().reconcile(missing.agent, { ...proposal, cardId: 'rc_3' })
    assert.equal(missing.decisions.get('rc_3').phase, 'running')
  })

  it('does not record completion after plugin disposal', async () => {
    let finishIdle
    const idlePromise = new Promise((resolve) => { finishIdle = resolve })
    const h = createHarness({ waitForIdle: () => idlePromise })
    const proposal = {
      cardId: 'rc_4',
      turn: 1,
      action: RECIPE_BATCH_ACTION,
      title: '套拍配置',
      brief: '',
      details: validateRecipeBatchDetails({
        recipeAssetId: 'ast_1',
        recipeName: '美妆模板',
        products: [{ productId: 'prd_1', name: '防晒霜' }],
      }).data,
    }
    await h.getKind().act(h.agent, proposal, 'start', { productIds: ['prd_1'] })
    assert.equal(h.decisions.get('rc_4').phase, 'running')
    h.dispose()
    finishIdle({
      batchId: 'batch_001',
      recipeAssetId: 'ast_1',
      recipeName: '美妆模板',
      status: 'done',
      counts: { total: 1, queued: 0, running: 0, done: 1, failed: 0, canceled: 0 },
      items: [],
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(h.decisions.get('rc_4').phase, 'running')
  })
})
