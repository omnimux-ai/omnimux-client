import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SOCIAL_CONNECT_ACTION,
  registerSocialConnectActionCard,
  validateSocialConnectDetails,
} from './social-connect-action-card.js'

function createHarness({ client, gate, accountMetaStore } = {}) {
  let registeredKind = null
  let skillFactory = null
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
  const ctx = {
    inject(deps, cb) {
      if (deps.includes('skills')) cb({ actionCards, skills, effect: (fn) => fn() })
      else if (deps.includes('actionCards')) cb({ actionCards, effect: (fn) => fn() })
    },
  }
  registerSocialConnectActionCard(ctx, { client, gate, accountMetaStore })
  return {
    agent: { session: {} },
    decisions,
    getKind: () => registeredKind,
    getSkillFactory: () => skillFactory,
  }
}

describe('omnimux_social_connect_plan host action card', () => {
  it('validates schema strictly including tiktok_direct constraint', () => {
    assert.equal(validateSocialConnectDetails({ provider: 'unknown', platforms: ['tiktok'] }).success, false)
    assert.equal(validateSocialConnectDetails({ provider: 'tiktok_direct', platforms: ['instagram'] }).success, false)
    assert.equal(validateSocialConnectDetails({ provider: 'zernio', platforms: [] }).success, false)
    const ok = validateSocialConnectDetails({ provider: 'zernio', platforms: ['TikTok', 'instagram', 'tiktok'], purpose: '新品发布' })
    assert.equal(ok.success, true)
    assert.deepEqual(ok.data.platforms, ['tiktok', 'instagram'])
  })

  it('preserves safe https and exact account avatar URLs while stripping unsafe values', () => {
    const ok = validateSocialConnectDetails({
      provider: 'zernio',
      platforms: ['tiktok', 'instagram'],
      accounts: [
        { id: 'a1', platform: 'tiktok', status: 'active', avatar_url: 'https://cdn.example.com/a1.jpg' },
        { id: 'a2', platform: 'instagram', status: 'active', avatar_url: '/omnimux/accounts/a2/avatar' },
        { id: 'a3', platform: 'tiktok', status: 'active', avatar_url: '/omnimux/accounts/other/avatar' },
        { id: 'a4', platform: 'tiktok', status: 'active', avatar_url: 'javascript:alert(1)' },
        { id: 'a5', platform: 'tiktok', status: 'active', avatar_url: 'http://evil.example.com/a.jpg' },
        { id: 'a6', platform: 'tiktok', status: 'active', avatar_url: 'data:image/png;base64,AAAA' },
      ],
    })
    assert.equal(ok.success, true)
    assert.equal(ok.data.accounts[0].avatar_url, 'https://cdn.example.com/a1.jpg')
    assert.equal(ok.data.accounts[1].avatar_url, '/omnimux/accounts/a2/avatar')
    assert.equal(Object.hasOwn(ok.data.accounts[2], 'avatar_url'), false)
    assert.equal(Object.hasOwn(ok.data.accounts[3], 'avatar_url'), false)
    assert.equal(Object.hasOwn(ok.data.accounts[4], 'avatar_url'), false)
    assert.equal(Object.hasOwn(ok.data.accounts[5], 'avatar_url'), false)
  })

  it('skips registration when capability gate disables omnimux_accounts_list', () => {
    const h = createHarness({
      client: { withPat: async () => ({ accounts: [] }) },
      gate: { enabled: true, tools: { omnimux_accounts_list: false } },
    })
    assert.equal(h.getKind(), null)
    assert.equal(h.getSkillFactory(), null)
  })

  it('rechecks live accounts with meta overlay, connects only allowlisted platforms with https auth_url, and enforces active status on confirm', async () => {
    let rows = [
      { id: 'acc_1', platform: 'tiktok', provider: 'zernio', username: 'aura.us', status: 'active' },
      { id: 'acc_2', platform: 'instagram', provider: 'zernio', username: 'aura.ig', status: 'expired' },
    ]
    const client = {
      async withPat(path, init = {}) {
        if (path.startsWith('/api/social/v1/accounts?')) return { accounts: rows }
        if (path === '/api/social/v1/connect' && init.method === 'POST') {
          if (init.body.platform === 'instagram') return { auth_url: 'https://auth.example.com/ig' }
          return { auth_url: 'javascript:alert(1)' }
        }
        throw new Error(`unexpected ${path}`)
      },
    }
    const h = createHarness({
      client,
      gate: { enabled: true },
      accountMetaStore: { readForAuthorization: () => ({ acc_1: { group: 'US' } }) },
    })
    const proposal = {
      cardId: 'sc_1',
      turn: 1,
      action: SOCIAL_CONNECT_ACTION,
      title: '社媒账号确认',
      brief: '',
      details: validateSocialConnectDetails({ provider: 'zernio', platforms: ['tiktok', 'instagram'] }).data,
    }

    const rechecked = await h.getKind().act(h.agent, proposal, 'recheck')
    assert.equal(rechecked.decision.phase, 'needs-connect')
    assert.deepEqual(rechecked.decision.data.missingPlatforms, ['instagram'])
    assert.equal(rechecked.decision.data.accounts[0].group, 'US')

    // Rejects platform outside proposal whitelist.
    assert.deepEqual(
      await h.getKind().act(h.agent, proposal, 'connect', { platform: 'youtube' }),
      { status: 'refused', reason: 'invalid-platform' },
    )

    // Rejects non-https auth_url explicitly.
    const unsafe = await h.getKind().act(h.agent, proposal, 'connect', { platform: 'tiktok' })
    assert.equal(unsafe.decision.phase, 'failed')
    assert.equal(unsafe.decision.data.errorCode, 'missing-auth-url')

    // Accepts valid https auth_url.
    const started = await h.getKind().act(h.agent, proposal, 'connect', { platform: 'instagram' })
    assert.equal(started.decision.phase, 'auth-started')
    assert.equal(started.decision.data.authUrl, 'https://auth.example.com/ig')

    // Rejects expired account on confirm.
    const blocked = await h.getKind().act(h.agent, proposal, 'confirm', { accountIds: ['acc_1', 'acc_2'] })
    assert.equal(blocked.decision.phase, 'needs-connect')
    assert.equal(blocked.decision.data.errorCode, 'account-not-ready')

    // Succeeds once account becomes active.
    rows = [
      { id: 'acc_1', platform: 'tiktok', provider: 'zernio', username: 'aura.us', status: 'active' },
      { id: 'acc_2', platform: 'instagram', provider: 'zernio', username: 'aura.ig', status: 'active' },
    ]
    const confirmed = await h.getKind().act(h.agent, proposal, 'confirm', { accountIds: ['acc_1', 'acc_2'] })
    assert.equal(confirmed.decision.phase, 'confirmed')
    assert.deepEqual(confirmed.decision.data.selectedAccountIds, ['acc_1', 'acc_2'])
  })

  it('surfaces explicit failure when upstream list fails instead of faking readiness', async () => {
    const h = createHarness({
      client: {
        async withPat() {
          throw new Error('upstream unavailable')
        },
      },
      gate: { enabled: true },
    })
    const proposal = {
      cardId: 'sc_err',
      turn: 1,
      action: SOCIAL_CONNECT_ACTION,
      title: '社媒账号确认',
      brief: '',
      details: validateSocialConnectDetails({ provider: 'zernio', platforms: ['tiktok'] }).data,
    }
    const res = await h.getKind().act(h.agent, proposal, 'recheck')
    assert.equal(res.decision.phase, 'failed')
    assert.equal(res.decision.data.errorCode, 'recheck-failed')
    // Reconcile swallows errors silently with debug log so dismiss is never blocked.
    await h.getKind().reconcile(h.agent, proposal)
  })
})
