import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  agentIdForSubscriptionProvider,
  decodeJwtPayload,
  inspectLocalCliCredential,
  readLocalCliOAuthGrant,
  readLocalCliOAuthGrantAsync,
  shouldAdoptLocalCliGrant,
  subscriptionSpecFor,
} from './cli-credential-import.js'

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

function withTempHome(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-cli-import-'))
  try {
    return fn(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe('subscriptionSpecFor & reverse mapping', () => {
  it('maps codex, claude, kimi and leaves qwen unsupported', () => {
    const codex = subscriptionSpecFor('codex')
    assert.equal(codex.providerId, 'openai-codex')
    assert.equal(codex.recordKey, 'llm-pi-ai/openai-codex')
    assert.equal(codex.profile.transport, 'sse')
    assert.deepEqual(codex.oauthMethods, ['browser', 'device_code'])

    assert.equal(subscriptionSpecFor('claude')?.providerId, 'anthropic')
    assert.equal(subscriptionSpecFor('kimi')?.providerId, 'kimi-coding')
    assert.equal(subscriptionSpecFor('qwen'), null)

    assert.equal(agentIdForSubscriptionProvider('openai-codex'), 'codex')
    assert.equal(agentIdForSubscriptionProvider('anthropic'), 'claude')
    assert.equal(agentIdForSubscriptionProvider('kimi-coding'), 'kimi')
    assert.equal(agentIdForSubscriptionProvider('omnimux'), '')
  })
})

describe('readLocalCliOAuthGrant · codex', () => {
  it('parses Codex auth.json with JWT exp and chatgpt_account_id claim fallback', () => withTempHome((home) => {
    const expSec = 1_900_000_000
    const accessToken = makeJwt({
      exp: expSec,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct-from-jwt' },
    })
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'rt-codex-sample',
      },
    }))

    const res = readLocalCliOAuthGrant('codex', { home, env: { HOME: home } })
    assert.equal(res.ok, true)
    assert.equal(res.source, 'file')
    assert.equal(res.expiresAt, expSec * 1000)
    assert.deepEqual(res.grant, {
      kind: 'grant',
      payload: {
        type: 'oauth',
        access: accessToken,
        refresh: 'rt-codex-sample',
        expires: expSec * 1000,
        accountId: 'acct-from-jwt',
      },
    })
  }))

  it('prefers explicit tokens.account_id and sets expires to 0 when exp is absent', () => withTempHome((home) => {
    const customDir = path.join(home, 'custom-codex')
    fs.mkdirSync(customDir, { recursive: true })
    fs.writeFileSync(path.join(customDir, 'auth.json'), JSON.stringify({
      tokens: {
        access_token: 'opaque-access-token',
        refresh_token: 'rt-codex-2',
        account_id: 'acct-explicit',
      },
    }))

    const res = readLocalCliOAuthGrant('codex', {
      home,
      env: { HOME: home, CODEX_HOME: customDir },
    })
    assert.equal(res.ok, true)
    assert.equal(res.grant.payload.accountId, 'acct-explicit')
    assert.equal(res.grant.payload.expires, 0)
  }))

  it('recognizes OPENAI_API_KEY mode without fabricating an OAuth grant', () => withTempHome((home) => {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({
      auth_mode: 'apikey',
      OPENAI_API_KEY: 'sk-user-key',
    }))

    const res = readLocalCliOAuthGrant('codex', { home, env: { HOME: home } })
    assert.deepEqual(res, { ok: false, reason: 'api-key-mode' })
  }))

  it('reports keyring-or-external when auth.json is absent on a signed-in machine', () => withTempHome((home) => {
    const signedIn = readLocalCliOAuthGrant('codex', { home, env: { HOME: home }, cliSignedIn: true })
    assert.deepEqual(signedIn, { ok: false, reason: 'keyring-or-external' })

    const signedOut = readLocalCliOAuthGrant('codex', { home, env: { HOME: home }, cliSignedIn: false })
    assert.deepEqual(signedOut, { ok: false, reason: 'missing' })
  }))

  it('rejects malformed JSON, symlinks escaping $HOME, and oversized files', () => withTempHome((home) => {
    const codexDir = path.join(home, '.codex')
    fs.mkdirSync(codexDir, { recursive: true })

    // 1. Malformed JSON
    fs.writeFileSync(path.join(codexDir, 'auth.json'), '{ broken json')
    assert.deepEqual(readLocalCliOAuthGrant('codex', { home, env: { HOME: home } }), { ok: false, reason: 'malformed' })

    // 2. Symlink pointing outside $HOME
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-outside-'))
    try {
      const outsideFile = path.join(outsideDir, 'secret.json')
      fs.writeFileSync(outsideFile, JSON.stringify({
        tokens: { access_token: 'tok', refresh_token: 'ref', account_id: 'acct' },
      }))
      fs.rmSync(path.join(codexDir, 'auth.json'))
      fs.symlinkSync(outsideFile, path.join(codexDir, 'auth.json'))
      assert.deepEqual(readLocalCliOAuthGrant('codex', { home, env: { HOME: home } }), { ok: false, reason: 'malformed' })
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }

    // 3. Oversized file (> 256 KiB)
    fs.rmSync(path.join(codexDir, 'auth.json'))
    fs.writeFileSync(path.join(codexDir, 'auth.json'), JSON.stringify({
      tokens: { access_token: 'x'.repeat(300 * 1024), refresh_token: 'r', account_id: 'a' },
    }))
    assert.deepEqual(readLocalCliOAuthGrant('codex', { home, env: { HOME: home } }), { ok: false, reason: 'malformed' })
  }))
})

describe('readLocalCliOAuthGrant · kimi & claude', () => {
  it('uses the managed Kimi credential from the selected data home', () => withTempHome((home) => {
    const customHome = path.join(home, 'selected-profile')
    const defaultDir = path.join(home, '.kimi-code', 'credentials')
    const selectedDir = path.join(customHome, 'credentials')
    const options = { home, env: { HOME: home, KIMI_CODE_HOME: customHome } }
    fs.mkdirSync(defaultDir, { recursive: true })
    fs.mkdirSync(selectedDir, { recursive: true })
    fs.writeFileSync(path.join(defaultDir, 'kimi-code.json'), JSON.stringify({ access_token: 'default-fixture', refresh_token: 'default-refresh' }))
    fs.writeFileSync(path.join(selectedDir, 'other-provider.json'), JSON.stringify({ access_token: 'other-fixture', refresh_token: 'other-refresh' }))
    assert.deepEqual(readLocalCliOAuthGrant('kimi', options), { ok: false, reason: 'missing' })
    fs.writeFileSync(path.join(selectedDir, 'kimi-code.json'), JSON.stringify({ access_token: 'selected-fixture', refresh_token: 'selected-refresh' }))
    assert.equal(readLocalCliOAuthGrant('kimi', options).grant?.payload.access, 'selected-fixture')
  }))

  it('uses Claude credentials from the selected config directory', () => withTempHome((home) => {
    const configured = path.join(home, 'claude-profile')
    const options = { home, env: { HOME: home, CLAUDE_CONFIG_DIR: configured } }
    fs.mkdirSync(configured)
    fs.mkdirSync(path.join(home, '.claude'))
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ accessToken: 'default-fixture', refreshToken: 'default-refresh' }))
    assert.deepEqual(readLocalCliOAuthGrant('claude', options), { ok: false, reason: 'missing' })
    fs.writeFileSync(path.join(configured, '.credentials.json'), JSON.stringify({ accessToken: 'selected-fixture', refreshToken: 'selected-refresh' }))
    assert.equal(readLocalCliOAuthGrant('claude', options).grant?.payload.access, 'selected-fixture')
  }))

  it('prefers the managed Kimi credential over a newer unrelated provider in the default home', () => withTempHome((home) => {
    const dir = path.join(home, '.kimi-code', 'credentials')
    fs.mkdirSync(dir, { recursive: true })
    const older = path.join(dir, 'other-provider.json')
    const newer = path.join(dir, 'kimi-code.json')
    fs.writeFileSync(older, JSON.stringify({ access_token: 'old-access', refresh_token: 'old-ref', expires_at: 1_700_000_000 }))
    fs.writeFileSync(newer, JSON.stringify({ access_token: 'new-access', refresh_token: 'new-ref', expires_at: 1_900_000_000 }))
    fs.utimesSync(older, new Date(1_800_000_000_000), new Date(1_800_000_000_000))
    fs.utimesSync(newer, new Date(1_700_000_000_000), new Date(1_700_000_000_000))

    const res = readLocalCliOAuthGrant('kimi', { home, env: { HOME: home } })
    assert.equal(res.ok, true)
    assert.equal(res.grant.payload.access, 'new-access')
    assert.equal(res.grant.payload.refresh, 'new-ref')
    assert.equal(res.grant.payload.expires, 1_900_000_000_000)
  }))

  it('reads Claude file credentials when present and falls back to keyring-or-external when absent on signed-in macOS', () => withTempHome((home) => {
    const missingSignedIn = readLocalCliOAuthGrant('claude', { home, env: { HOME: home }, cliSignedIn: true })
    assert.deepEqual(missingSignedIn, { ok: false, reason: 'keyring-or-external' })

    const dir = path.join(home, '.claude')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({
      claudeAiOauth: {
        accessToken: 'claude-at',
        refreshToken: 'claude-rt',
        expiresAt: 1_950_000_000_000,
      },
    }))
    const res = readLocalCliOAuthGrant('claude', { home, env: { HOME: home }, cliSignedIn: true })
    assert.equal(res.ok, true)
    assert.deepEqual(res.grant, {
      kind: 'grant',
      payload: {
        type: 'oauth',
        access: 'claude-at',
        refresh: 'claude-rt',
        expires: 1_950_000_000_000,
      },
    })
  }))
})

describe('inspectLocalCliCredential · zero secret leakage', () => {
  it('never leaks access/refresh token values in inspection metadata', () => withTempHome((home) => {
    const SENTINEL = 'SENTINEL-DO-NOT-LEAK-9b4a7e2c'
    const access = makeJwt({
      exp: 1_900_000_000,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct-safe' },
      sub: SENTINEL,
    })
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({
      tokens: {
        access_token: access,
        refresh_token: `${SENTINEL}-refresh`,
        account_id: 'acct-safe',
      },
    }))

    const info = inspectLocalCliCredential('codex', { home, env: { HOME: home } })
    assert.equal(info.supported, true)
    assert.equal(info.importable, true)
    assert.equal(info.source, 'file')
    const serialized = JSON.stringify(info)
    assert.equal(serialized.includes(SENTINEL), false)
    assert.equal(serialized.includes(access), false)
    assert.equal(serialized.includes('refresh_token'), false)
    assert.equal(decodeJwtPayload('not-a-jwt'), null)
  }))
})

describe('readLocalCliOAuthGrantAsync', () => {
  it('reads Codex, Kimi, and Claude grants asynchronously with identical root, symlink, size, and JSON guards', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-cli-import-async-'))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-cli-outside-async-'))
    try {
      const expSec = 1_900_000_000
      const codexAccess = makeJwt({
        exp: expSec,
        'https://api.openai.com/auth': { chatgpt_account_id: 'acct-async' },
      })
      fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
      fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: { access_token: codexAccess, refresh_token: 'rt-codex-async' },
      }))
      const codexRes = await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home } })
      assert.equal(codexRes.ok, true)
      assert.deepEqual(codexRes.grant, {
        kind: 'grant',
        payload: { type: 'oauth', access: codexAccess, refresh: 'rt-codex-async', expires: expSec * 1000, accountId: 'acct-async' },
      })

      const kimiDir = path.join(home, '.kimi-code', 'credentials')
      fs.mkdirSync(kimiDir, { recursive: true })
      fs.writeFileSync(path.join(kimiDir, 'kimi-code.json'), JSON.stringify({
        access_token: 'kimi-at',
        refresh_token: 'kimi-rt',
        expires_at: 1_910_000_000_000,
      }))
      const kimiRes = await readLocalCliOAuthGrantAsync('kimi', { home, env: { HOME: home } })
      assert.equal(kimiRes.ok, true)
      assert.equal(kimiRes.grant.payload.access, 'kimi-at')

      const claudeDir = path.join(home, '.claude')
      fs.mkdirSync(claudeDir, { recursive: true })
      fs.writeFileSync(path.join(claudeDir, '.credentials.json'), JSON.stringify({
        claudeAiOauth: { accessToken: 'claude-at', refreshToken: 'claude-rt', expiresAt: 1_920_000_000_000 },
      }))
      const claudeRes = await readLocalCliOAuthGrantAsync('claude', { home, env: { HOME: home } })
      assert.equal(claudeRes.ok, true)
      assert.equal(claudeRes.grant.payload.access, 'claude-at')

      // Malformed JSON
      fs.writeFileSync(path.join(home, '.codex', 'auth.json'), '{not-json')
      assert.deepEqual(await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home } }), { ok: false, reason: 'malformed' })

      // Symlink escaping $HOME
      const outsideFile = path.join(outsideDir, 'outside.json')
      fs.writeFileSync(outsideFile, JSON.stringify({
        tokens: { access_token: 'tok', refresh_token: 'ref', account_id: 'acct' },
      }))
      fs.rmSync(path.join(home, '.codex', 'auth.json'))
      fs.symlinkSync(outsideFile, path.join(home, '.codex', 'auth.json'))
      assert.deepEqual(await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home } }), { ok: false, reason: 'malformed' })

      // Oversized file (> 256 KiB)
      fs.rmSync(path.join(home, '.codex', 'auth.json'))
      fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({
        tokens: { access_token: 'x'.repeat(300 * 1024), refresh_token: 'r', account_id: 'a' },
      }))
      assert.deepEqual(await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home } }), { ok: false, reason: 'malformed' })

      // Missing file
      fs.rmSync(path.join(home, '.codex', 'auth.json'))
      assert.deepEqual(await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home } }), { ok: false, reason: 'missing' })
      assert.deepEqual(await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home }, cliSignedIn: true }), { ok: false, reason: 'keyring-or-external' })

      // Non-missing stat error (e.g. EACCES) without open() maps to malformed, not keyring-or-external.
      const fakeFs = {
        realpath: async (p) => p,
        stat: async () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) },
        readFile: async () => '{}',
      }
      assert.deepEqual(await readLocalCliOAuthGrantAsync('codex', { home, env: { HOME: home }, fsPromisesImpl: fakeFs, cliSignedIn: true }), { ok: false, reason: 'malformed' })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })
})

describe('shouldAdoptLocalCliGrant · monotonic freshness and isolation', () => {
  const NOW = 1_800_000_000_000
  const oauth = (overrides = {}) => ({
    kind: 'grant',
    payload: {
      type: 'oauth',
      access: 'at-1',
      refresh: 'rt-1',
      expires: NOW + 60_000,
      accountId: 'acct-1',
      ...overrides,
    },
  })

  it('enforces freshness, non-downgrade, account isolation, and complete oauth shape across deterministic cases', () => {
    const expiredOld = oauth({ access: 'at-old', refresh: 'rt-old', expires: NOW - 300_000 })
    const expiredNewer = oauth({ access: 'at-mid', refresh: 'rt-mid', expires: NOW - 60_000 })
    const fresh = oauth({ access: 'at-new', refresh: 'rt-new', expires: NOW + 600_000 })
    const fresher = oauth({ access: 'at-fresher', refresh: 'rt-fresher', expires: NOW + 900_000 })
    const sameExpRotated = oauth({ access: 'at-rot', refresh: 'rt-rot', expires: NOW + 600_000 })
    const noExpRotated = oauth({ access: 'at-noexp', refresh: 'rt-noexp', expires: 0 })
    const otherAccount = oauth({ access: 'at-other', refresh: 'rt-other', expires: NOW + 999_000, accountId: 'acct-2' })

    // Strictly fresher CLI grant adopted (including both-expired where CLI rotated more recently).
    assert.equal(shouldAdoptLocalCliGrant(expiredOld, fresh, { now: NOW }), true)
    assert.equal(shouldAdoptLocalCliGrant(expiredOld, expiredNewer, { now: NOW }), true)
    assert.equal(shouldAdoptLocalCliGrant(fresh, fresher, { now: NOW }), true)

    // Identical grant ignored.
    assert.equal(shouldAdoptLocalCliGrant(fresh, structuredClone(fresh), { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(fresh, structuredClone(fresh), { forceOnAuthFailure: true, now: NOW }), false)

    // Strictly fresher stored grant is NEVER downgraded even on AUTH recovery.
    assert.equal(shouldAdoptLocalCliGrant(fresher, fresh, { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(fresher, fresh, { forceOnAuthFailure: true, now: NOW }), false)

    // Different accountId rejected in all modes.
    assert.equal(shouldAdoptLocalCliGrant(fresh, otherAccount, { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(fresh, otherAccount, { forceOnAuthFailure: true, now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(oauth({ accountId: undefined }), otherAccount, { forceOnAuthFailure: true, now: NOW }), false)

    // Equal expiry with rotated tokens: skipped proactively, adopted once on AUTH while unexpired.
    assert.equal(shouldAdoptLocalCliGrant(fresh, sameExpRotated, { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(fresh, sameExpRotated, { forceOnAuthFailure: true, now: NOW }), true)
    assert.equal(shouldAdoptLocalCliGrant(expiredOld, oauth({ access: 'at-rot', refresh: 'rt-rot', expires: expiredOld.payload.expires }), { forceOnAuthFailure: true, now: NOW }), false)

    // Missing expiry (expires=0) only adopted on AUTH when stored grant is already expired.
    assert.equal(shouldAdoptLocalCliGrant(expiredOld, noExpRotated, { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(expiredOld, noExpRotated, { forceOnAuthFailure: true, now: NOW }), true)
    assert.equal(shouldAdoptLocalCliGrant(fresh, noExpRotated, { forceOnAuthFailure: true, now: NOW }), false)

    // Claude/Kimi grants without accountId adopt when strictly fresher.
    const noAcctOld = oauth({ accountId: undefined, access: 'k-old', refresh: 'kr-old', expires: NOW - 10_000 })
    const noAcctNew = oauth({ accountId: undefined, access: 'k-new', refresh: 'kr-new', expires: NOW + 100_000 })
    assert.equal(shouldAdoptLocalCliGrant(noAcctOld, noAcctNew, { now: NOW }), true)
    assert.equal(shouldAdoptLocalCliGrant(noAcctNew, noAcctOld, { forceOnAuthFailure: true, now: NOW }), false)

    // Incomplete legacy/mock grants return false.
    assert.equal(shouldAdoptLocalCliGrant({ kind: 'grant', payload: { accountId: 'acct-1' } }, fresh, { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(fresh, { kind: 'grant', payload: { type: 'oauth', access: 'only-at', expires: NOW + 999_000, accountId: 'acct-1' } }, { now: NOW }), false)
    assert.equal(shouldAdoptLocalCliGrant(null, fresh, { now: NOW }), false)
  })

  it('satisfies monotonic non-downgrade across a deterministic 200-sample sweep', () => {
    let seed = 20261228
    const nextInt = (max) => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed % max
    }
    for (let i = 0; i < 200; i += 1) {
      const storedExp = nextInt(5) === 0 ? 0 : NOW + (nextInt(2_000_000) - 1_000_000)
      const cliExp = nextInt(5) === 0 ? 0 : NOW + (nextInt(2_000_000) - 1_000_000)
      const sameAcct = nextInt(4) !== 0
      const force = nextInt(2) === 1
      const current = oauth({ access: `a-${i}`, refresh: `r-${i}`, expires: storedExp, accountId: 'acct-a' })
      const candidate = oauth({
        access: `b-${i}`,
        refresh: `s-${i}`,
        expires: cliExp,
        accountId: sameAcct ? 'acct-a' : 'acct-b',
      })
      const adopted = shouldAdoptLocalCliGrant(current, candidate, { forceOnAuthFailure: force, now: NOW })
      if (!sameAcct) assert.equal(adopted, false)
      if (cliExp > 0 && storedExp > cliExp) assert.equal(adopted, false)
      if (!force && (cliExp === 0 || cliExp <= storedExp)) assert.equal(adopted, false)
      if (sameAcct && cliExp > 0 && cliExp > storedExp) assert.equal(adopted, true)
      if (force && cliExp === 0 && storedExp > NOW) assert.equal(adopted, false)
    }
  })
})
