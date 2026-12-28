import test from 'node:test'
import assert from 'node:assert/strict'
import { OmnimuxError, toToolErrorEnvelope } from './omnimux-error.js'
import { assertMediaBudget } from '../media/cost-guard.js'
import { createPost } from '../official/publish.js'
import { mountToolActivationCoordinator } from '../tools/activation.js'

test('OmnimuxError retains self-healing metadata and projects cleanly via toToolErrorEnvelope', () => {
  const err = new OmnimuxError('omnimux-budget-exceeded', 'over budget', {
    status: 409,
    retryable: true,
    remediation: 'Switch to a lower-cost model.',
    nextAction: 'omnimux_models_list',
    missingPrerequisite: 'sufficient-max-points',
    details: { maxPoints: 5 },
  })
  assert.equal(err.remediation, 'Switch to a lower-cost model.')
  assert.equal(err.nextAction, 'omnimux_models_list')
  assert.equal(err.missingPrerequisite, 'sufficient-max-points')

  assert.deepEqual(toToolErrorEnvelope(err), {
    ok: false,
    error: {
      code: 'omnimux-budget-exceeded',
      message: 'over budget',
      retryable: true,
      remediation: 'Switch to a lower-cost model.',
      nextAction: 'omnimux_models_list',
      missingPrerequisite: 'sufficient-max-points',
      details: { maxPoints: 5 },
    },
  })

  assert.deepEqual(toToolErrorEnvelope(new Error('plain boom')), {
    ok: false,
    error: { code: 'omnimux-error', message: 'plain boom', retryable: false },
  })
})

test('assertMediaBudget attaches remediation and nextAction on budget failures', () => {
  assert.throws(
    () => assertMediaBudget({ quote: { priceStatus: 'unknown', pointsNote: 'missing' }, maxPoints: 10 }),
    (err) => err.code === 'omnimux-budget-unknown'
      && err.retryable === true
      && err.nextAction === 'omnimux_models_list'
      && typeof err.remediation === 'string',
  )
  assert.throws(
    () => assertMediaBudget({ quote: { priceStatus: 'quoted', pointsEstimate: 80 }, maxPoints: 10 }),
    (err) => err.code === 'omnimux-budget-exceeded'
      && err.retryable === true
      && err.nextAction === 'omnimux_models_list'
      && err.missingPrerequisite === 'sufficient-max-points',
  )
})

test('createPost dry_run=true runs deterministic preflight without calling POST /api/social/v1/posts', async () => {
  const calls = []
  const client = {
    async withPat(path, opts) {
      calls.push({ path, method: opts?.method || 'GET', body: opts?.body })
      if (path.includes('/accounts')) {
        return { accounts: [{ id: '101', provider: 'tiktok_direct', platform: 'tiktok' }] }
      }
      return { ok: true, id: 'post-1' }
    },
  }
  const metaStore = { readForAuthorization: () => ({ 101: { agent_usable: true } }) }

  const ready = await createPost(client, {
    provider: 'tiktok_direct',
    account_ids: ['101'],
    content: 'launch post',
    dry_run: true,
  }, metaStore)
  assert.deepEqual(ready, {
    mode: 'dry_run',
    published: false,
    ready: true,
    provider: 'tiktok_direct',
    accountIds: ['101'],
    issues: [],
  })
  assert.equal(calls.some((c) => c.method === 'POST'), false)

  const blocked = await createPost(client, {
    provider: 'tiktok_direct',
    account_ids: ['999'],
    dry_run: true,
  }, metaStore)
  assert.equal(blocked.mode, 'dry_run')
  assert.equal(blocked.published, false)
  assert.equal(blocked.ready, false)
  assert.ok(blocked.issues.some((i) => i.code === 'account-provider-mismatch'))
  assert.ok(blocked.issues.some((i) => i.code === 'empty-publish-payload'))
  assert.equal(calls.some((c) => c.method === 'POST'), false)

  // Live failure still throws existing error code with remediation
  await assert.rejects(
    () => createPost(client, { provider: 'tiktok_direct', account_ids: [] }, metaStore),
    (err) => err.code === 'invalid-account-ids' && err.nextAction === 'omnimux_accounts_list',
  )
})

test('omnimux_activate_tools includes self-healing remediation on empty or unknown domains', async () => {
  let activateTool = null
  const dispose = mountToolActivationCoordinator({
    tools: {
      register(spec) {
        activateTool = spec
        return () => {}
      },
      list: () => [],
    },
  })
  try {
    const emptyRes = await activateTool.execute({ domains: [] }, { agent: undefined })
    assert.equal(emptyRes.ok, false)
    assert.equal(emptyRes.error, 'domains-required')
    assert.equal(emptyRes.retryable, true)
    assert.equal(emptyRes.nextAction, 'omnimux_activate_tools')
    assert.match(emptyRes.remediation, /products/)

    const unknownRes = await activateTool.execute(
      { domains: ['bogus_domain'] },
      { agent: { id: 'a1', session: { header: { agentPreset: 'omni-agent' } }, ctx: { tools: { restrict: () => () => {} } } } },
    )
    assert.deepEqual(unknownRes.unknownDomains, ['bogus_domain'])
    assert.equal(unknownRes.retryable, true)
    assert.equal(unknownRes.nextAction, 'omnimux_activate_tools')
    assert.match(unknownRes.remediation, /bogus_domain/)
  } finally {
    dispose()
  }
})
