import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  evaluateAutoRollout,
  formatStepSummaryMarkdown,
  getLocalHour,
  isWithinBusinessWindow,
  nextRolloutStep,
  resolveGithubApiBaseUrl,
  selectAuthoritativeSmokeRun,
} from './r2-auto-rollout.mjs'
import { generateEd25519KeyPair, signManifestBytes } from './sign-release-manifest.mjs'

const cliScript = fileURLToPath(new URL('./r2-auto-rollout.mjs', import.meta.url))

function makeManifest(overrides = {}) {
  return {
    schemaVersion: 2,
    product: 'omnimux',
    channel: 'stable',
    version: '2.0.45',
    publishedAt: '2026-12-30T23:00:00.000Z',
    urgency: 'normal',
    rollout: {
      percentage: 10,
      salt: '2.0.45-stable',
      ...(overrides.rollout ?? {}),
    },
    releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
    notes: { zh: ['ok'], en: ['ok'] },
    artifacts: {
      'darwin-arm64': { url: 'https://dl.omnimux.ai/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg', sha256: 'a'.repeat(64), size: 10 },
      'darwin-x64': { url: 'https://dl.omnimux.ai/releases/v2.0.45/OmniMux-2.0.45-x64.dmg', sha256: 'b'.repeat(64), size: 10 },
      'win32-x64': { url: 'https://dl.omnimux.ai/releases/v2.0.45/OmniMux-2.0.45-x64-Setup.exe', sha256: 'c'.repeat(64), size: 10 },
    },
    ...overrides,
    ...(overrides.rollout ? { rollout: { percentage: 10, salt: '2.0.45-stable', ...overrides.rollout } } : {}),
  }
}

function baseInput(overrides = {}) {
  return {
    now: '2026-12-31T12:00:00.000Z', // 20:00 Asia/Shanghai
    channel: 'stable',
    liveManifest: makeManifest(),
    liveV1: { version: '2.0.45', channel: 'stable' },
    signatureCheck: { ok: true, reason: 'verified' },
    artifactsCheck: { ok: true, reason: 'ok' },
    rolloutState: { ok: true, halted: false, absent: true },
    openBlockerIssues: { issues: [] },
    smokeCheck: { ok: true, source: 'release-branch', reason: 'smoke-passed', run: { id: 100, headBranch: 'release/v2.0.45' } },
    paused: false,
    ...overrides,
  }
}

function runCli(args, env = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [cliScript, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', status => resolvePromise({ status, stdout, stderr }))
  })
}

test('getLocalHour and business window obey Asia/Shanghai 09:00-22:00 boundary', () => {
  assert.equal(getLocalHour('2026-12-31T00:59:59.000Z', 'Asia/Shanghai'), 8)
  assert.equal(getLocalHour('2026-12-31T01:00:00.000Z', 'Asia/Shanghai'), 9)
  assert.equal(getLocalHour('2026-12-31T13:59:59.000Z', 'Asia/Shanghai'), 21)
  assert.equal(getLocalHour('2026-12-31T14:00:00.000Z', 'Asia/Shanghai'), 22)
  assert.equal(getLocalHour('2026-12-31T16:00:00.000Z', 'Asia/Shanghai'), 0)

  assert.equal(isWithinBusinessWindow(8, 9, 22), false)
  assert.equal(isWithinBusinessWindow(9, 9, 22), true)
  assert.equal(isWithinBusinessWindow(21, 9, 22), true)
  assert.equal(isWithinBusinessWindow(22, 9, 22), false)
})

test('nextRolloutStep enforces 10 -> 30 -> 100, parked 0%, and done 100%', () => {
  assert.deepEqual(nextRolloutStep(0), { done: false, parked: true, nextPercentage: 0, requiredHours: 0 })
  assert.deepEqual(nextRolloutStep(10), { done: false, parked: false, nextPercentage: 30, requiredHours: 12 })
  assert.deepEqual(nextRolloutStep(25), { done: false, parked: false, nextPercentage: 30, requiredHours: 12 })
  assert.deepEqual(nextRolloutStep(30), { done: false, parked: false, nextPercentage: 100, requiredHours: 12 })
  assert.deepEqual(nextRolloutStep(100), { done: true, parked: false, nextPercentage: 100, requiredHours: 0 })
})

test('selectAuthoritativeSmokeRun prefers release/v<ver> or tag commit over main and ignores cancelled', () => {
  const mainFail = {
    id: 1,
    status: 'completed',
    event: 'schedule',
    head_branch: 'main',
    head_sha: '1111111111111111111111111111111111111111',
    conclusion: 'failure',
    updated_at: '2026-12-31T01:00:00.000Z',
  }
  const releasePass = {
    id: 2,
    status: 'completed',
    event: 'workflow_dispatch',
    head_branch: 'release/v2.0.45',
    head_sha: '3cd92d25daea91b440be0d40685e7f20c55f610e',
    conclusion: 'success',
    updated_at: '2026-12-31T00:30:00.000Z',
  }
  const cancelledLater = {
    ...releasePass,
    id: 3,
    conclusion: 'cancelled',
    updated_at: '2026-12-31T02:00:00.000Z',
  }
  const picked = selectAuthoritativeSmokeRun({
    version: '2.0.45',
    releaseCommitSha: '3cd92d25daea91b440be0d40685e7f20c55f610e',
    runs: [mainFail, releasePass, cancelledLater],
  })
  assert.equal(picked.ok, true)
  assert.equal(picked.source, 'release-branch')
  assert.equal(picked.run.id, 2)

  const mainOnly = selectAuthoritativeSmokeRun({
    version: '2.0.45',
    releaseCommitSha: '9999999999999999999999999999999999999999',
    runs: [mainFail],
  })
  assert.equal(mainOnly.ok, false)
  assert.equal(mainOnly.source, 'main-scheduled')
  assert.equal(mainOnly.reason, 'smoke-failure')

  const none = selectAuthoritativeSmokeRun({ version: '2.0.45', runs: [] })
  assert.equal(none.ok, false)
  assert.equal(none.reason, 'no-completed-smoke-run')

  const prOnly = selectAuthoritativeSmokeRun({
    version: '2.0.45',
    runs: [{ ...releasePass, event: 'pull_request' }],
  })
  assert.equal(prOnly.ok, false)
  assert.equal(prOnly.reason, 'no-completed-smoke-run')

  // Stale main-scheduled green run (>48h old) must fail closed.
  const staleMainPass = {
    ...mainFail,
    id: 4,
    conclusion: 'success',
    updated_at: '2026-12-28T00:00:00.000Z',
  }
  const stalePicked = selectAuthoritativeSmokeRun({
    version: '2.0.45',
    releaseCommitSha: '9999999999999999999999999999999999999999',
    runs: [staleMainPass],
    now: '2026-12-31T12:00:00.000Z',
  })
  assert.equal(stalePicked.ok, false)
  assert.equal(stalePicked.source, 'main-scheduled')
  assert.equal(stalePicked.reason, 'smoke-stale')
})

test('evaluateAutoRollout promotes 10% -> 30% and respects stageUpdatedAt for 30% -> 100%', () => {
  const ready10 = evaluateAutoRollout(baseInput())
  assert.equal(ready10.decision, 'promote')
  assert.equal(ready10.currentPercentage, 10)
  assert.equal(ready10.nextPercentage, 30)

  // Published 24h ago, but entered 30% only 4h ago -> must hold!
  const early30 = evaluateAutoRollout(baseInput({
    now: '2026-12-31T13:00:00.000Z', // 21:00 CST (in window)
    liveManifest: makeManifest({
      publishedAt: '2026-12-30T10:00:00.000Z',
      rollout: {
        percentage: 30,
        stageUpdatedAt: '2026-12-31T09:00:00.000Z',
      },
    }),
  }))
  assert.equal(early30.decision, 'hold')
  assert.equal(early30.reason, 'soak-duration')
  assert.equal(early30.nextPercentage, 100)

  // Entered 30% 12.5h ago and inside window -> promote to 100%!
  const ready30 = evaluateAutoRollout(baseInput({
    now: '2026-12-31T13:30:00.000Z', // 21:30 CST (in window)
    liveManifest: makeManifest({
      publishedAt: '2026-12-30T10:00:00.000Z',
      rollout: {
        percentage: 30,
        stageUpdatedAt: '2026-12-31T01:00:00.000Z',
      },
    }),
  }))
  assert.equal(ready30.decision, 'promote')
  assert.equal(ready30.currentPercentage, 30)
  assert.equal(ready30.nextPercentage, 100)
})

test('evaluateAutoRollout handles noop, parked 0%, pause, window, and every fail-closed block', () => {
  assert.equal(evaluateAutoRollout(baseInput({
    liveManifest: makeManifest({ rollout: { percentage: 100 } }),
  })).decision, 'noop')

  assert.equal(evaluateAutoRollout(baseInput({
    liveManifest: makeManifest({ rollout: { percentage: 0 } }),
  })).reason, 'rollout-stage')

  assert.equal(evaluateAutoRollout(baseInput({ paused: true })).reason, 'operator-pause')

  assert.equal(evaluateAutoRollout(baseInput({
    now: '2026-12-31T14:00:00.000Z', // 22:00 CST (outside window)
  })).reason, 'business-window')

  // Blockers outrank soak hold / window hold so operators see them immediately.
  const halted = evaluateAutoRollout(baseInput({
    now: '2026-12-31T16:00:00.000Z', // 00:00 CST (outside window)
    rolloutState: { ok: true, halted: true, rolledBackFrom: '2.0.45', rolledBackTo: '2.0.44', reason: 'crash regression' },
  }))
  assert.equal(halted.decision, 'blocked')
  assert.equal(halted.reason, 'stop-bleed-halt')
  assert.match(formatStepSummaryMarkdown(halted, { dryRun: true }), /stop-bleed/)

  assert.equal(evaluateAutoRollout(baseInput({
    rolloutState: { error: 'HTTP 502' },
  })).decision, 'blocked')

  assert.equal(evaluateAutoRollout(baseInput({
    openBlockerIssues: { issues: [{ number: 1999, title: 'critical crash' }] },
  })).reason, 'release-blocker-issues')

  assert.equal(evaluateAutoRollout(baseInput({
    openBlockerIssues: { error: 'HTTP 503' },
  })).reason, 'release-blocker-issues')

  assert.equal(evaluateAutoRollout(baseInput({
    signatureCheck: { ok: false, reason: 'bad signature' },
  })).reason, 'manifest-integrity')

  assert.equal(evaluateAutoRollout(baseInput({
    artifactsCheck: { ok: false, reason: 'darwin-x64: HTTP 404' },
  })).reason, 'manifest-integrity')

  assert.equal(evaluateAutoRollout(baseInput({
    liveManifest: makeManifest({ urgency: 'urgent' }),
  })).reason, 'manifest-integrity')

  assert.equal(evaluateAutoRollout(baseInput({
    liveManifest: makeManifest({ publishedAt: 'not-a-date' }),
  })).reason, 'manifest-integrity')

  assert.equal(evaluateAutoRollout(baseInput({
    liveV1: { version: '2.0.45', channel: 'beta' },
  })).reason, 'manifest-integrity')

  assert.equal(evaluateAutoRollout(baseInput({
    smokeCheck: { ok: false, source: 'main-scheduled', reason: 'smoke-failure', run: { id: 99, headBranch: 'main' } },
  })).reason, 'packaged-smoke')
})

test('resolveGithubApiBaseUrl rejects untrusted non-loopback origins', () => {
  assert.equal(resolveGithubApiBaseUrl(''), 'https://api.github.com')
  assert.equal(resolveGithubApiBaseUrl('http://127.0.0.1:4321'), 'http://127.0.0.1:4321')
  assert.throws(() => resolveGithubApiBaseUrl('https://evil.example.com'), /must target/)
})

test('CLI evaluates live loopback CDN + GitHub API end-to-end with Ed25519 verification', async () => {
  const pair = generateEd25519KeyPair()
  const state = {
    halted: false,
    rolloutStateChannel: 'stable',
    blockerPages: [[]],
    tagStatus: 200,
    releaseSmokeRuns: [
      { id: 10, status: 'completed', event: 'workflow_dispatch', head_branch: 'release/v2.0.45', head_sha: '3cd92d25daea91b440be0d40685e7f20c55f610e', conclusion: 'success', updated_at: '2026-12-31T01:00:00.000Z' },
    ],
    mainSmokeRuns: [
      { id: 11, status: 'completed', event: 'schedule', head_branch: 'main', head_sha: '1111111111111111111111111111111111111111', conclusion: 'success', updated_at: '2026-12-31T02:00:00.000Z' },
    ],
  }
  let baseUrl = ''
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url, baseUrl)
    const pathname = reqUrl.pathname
    if (req.method === 'HEAD' && pathname.startsWith('/releases/v2.0.45/')) {
      res.writeHead(200, { 'content-length': '123' })
      res.end()
      return
    }
    if (pathname === '/api/desktop/v2/stable.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(state.v2Raw)
      return
    }
    if (pathname === '/api/desktop/v2/stable.json.sig') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(state.sigRaw)
      return
    }
    if (pathname === '/api/desktop/version-stable.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: '2.0.45', channel: 'stable' }))
      return
    }
    if (pathname === '/api/desktop/rollout-state/stable.json') {
      if (state.halted) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ schemaVersion: 1, channel: state.rolloutStateChannel, halted: true, rolledBackFrom: '2.0.45', rolledBackTo: '2.0.44' }))
      } else {
        res.writeHead(404)
        res.end('not found')
      }
      return
    }
    if (pathname === '/repos/omnimux-ai/omnimux-client/issues') {
      const page = Number(reqUrl.searchParams.get('page') || '1')
      const body = state.blockerPages[page - 1] ?? []
      const resHeaders = { 'content-type': 'application/json' }
      if (page < state.blockerPages.length) {
        resHeaders.link = `<${baseUrl}${pathname}?page=${String(page + 1)}>; rel="next"`
      }
      res.writeHead(200, resHeaders)
      res.end(JSON.stringify(body))
      return
    }
    if (pathname === '/repos/omnimux-ai/omnimux-client/git/ref/tags/v2.0.45') {
      if (state.tagStatus !== 200) {
        res.writeHead(state.tagStatus, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: 'server error' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: { type: 'commit', sha: '3cd92d25daea91b440be0d40685e7f20c55f610e' } }))
      return
    }
    if (pathname === '/repos/omnimux-ai/omnimux-client/actions/workflows/desktop-packaged-smoke.yml/runs') {
      const branch = reqUrl.searchParams.get('branch')
      const headSha = reqUrl.searchParams.get('head_sha')
      let workflowRuns = []
      if (branch === 'release/v2.0.45' || headSha === '3cd92d25daea91b440be0d40685e7f20c55f610e') {
        workflowRuns = state.releaseSmokeRuns
      } else if (branch === 'main') {
        workflowRuns = state.mainSmokeRuns
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ workflow_runs: workflowRuns }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  const buildSignedManifest = (artifactOverrides = {}) => {
    const raw = JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'stable',
      version: '2.0.45',
      publishedAt: '2026-12-30T23:00:00.000Z',
      urgency: 'normal',
      rollout: { percentage: 10, salt: '2.0.45-stable' },
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
      notes: { zh: [], en: [] },
      artifacts: {
        'darwin-arm64': { url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`, sha256: 'a'.repeat(64), size: 123 },
        'darwin-x64': { url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-x64.dmg`, sha256: 'b'.repeat(64), size: 123 },
        'win32-x64': { url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-x64-Setup.exe`, sha256: 'c'.repeat(64), size: 123 },
        ...artifactOverrides,
      },
    }, null, 2)
    return {
      v2Raw: raw,
      sigRaw: JSON.stringify(signManifestBytes(Buffer.from(raw, 'utf8'), { privateKey: pair.privateKeyBase64, keyId: 'k1' })),
    }
  }
  Object.assign(state, buildSignedManifest())

  const cliArgs = [
    '--channel', 'stable',
    '--base-url', baseUrl,
    '--now', '2026-12-31T12:00:00.000Z',
    '--require-signature',
    '--dry-run',
    '--json',
  ]
  const cliEnv = {
    GITHUB_API_BASE_URL: baseUrl,
    OMNIMUX_UPDATE_PUBLIC_KEY: pair.publicKeyBase64,
  }

  try {
    const promoteRes = await runCli(cliArgs, cliEnv)
    assert.equal(promoteRes.status, 0, promoteRes.stderr)
    const promoted = JSON.parse(promoteRes.stdout)
    assert.equal(promoted.decision, 'promote')
    assert.equal(promoted.nextPercentage, 30)

    state.halted = true
    const haltedRes = await runCli(cliArgs, cliEnv)
    assert.equal(haltedRes.status, 0, haltedRes.stderr)
    assert.equal(JSON.parse(haltedRes.stdout).reason, 'stop-bleed-halt')

    // Channel mismatch on rollout-state must fail closed.
    state.rolloutStateChannel = 'beta'
    const mismatchStateRes = await runCli(cliArgs, cliEnv)
    assert.equal(mismatchStateRes.status, 0, mismatchStateRes.stderr)
    assert.equal(JSON.parse(mismatchStateRes.stdout).reason, 'stop-bleed-halt')
    state.halted = false
    state.rolloutStateChannel = 'stable'

    // Blocker issue on page 2 behind PRs on page 1 must block.
    state.blockerPages = [
      [{ number: 1, title: 'pr', pull_request: {} }],
      [{ number: 2, title: 'real blocker' }],
    ]
    const pagedBlockerRes = await runCli(cliArgs, cliEnv)
    assert.equal(pagedBlockerRes.status, 0, pagedBlockerRes.stderr)
    assert.equal(JSON.parse(pagedBlockerRes.stdout).reason, 'release-blocker-issues')
    state.blockerPages = [[]]

    // Tag lookup HTTP 500 must fail closed even when main smoke passes.
    state.tagStatus = 500
    const tagErrRes = await runCli(cliArgs, cliEnv)
    assert.equal(tagErrRes.status, 0, tagErrRes.stderr)
    assert.equal(JSON.parse(tagErrRes.stdout).reason, 'packaged-smoke')
    state.tagStatus = 200

    // Targeted release branch smoke failure must block even when main smoke passes.
    state.releaseSmokeRuns = [
      { id: 12, status: 'completed', event: 'workflow_dispatch', head_branch: 'release/v2.0.45', head_sha: '3cd92d25daea91b440be0d40685e7f20c55f610e', conclusion: 'failure', updated_at: '2026-12-31T01:00:00.000Z' },
    ]
    const relFailRes = await runCli(cliArgs, cliEnv)
    assert.equal(relFailRes.status, 0, relFailRes.stderr)
    assert.equal(JSON.parse(relFailRes.stdout).reason, 'packaged-smoke')
    state.releaseSmokeRuns = [
      { id: 10, status: 'completed', event: 'workflow_dispatch', head_branch: 'release/v2.0.45', head_sha: '3cd92d25daea91b440be0d40685e7f20c55f610e', conclusion: 'success', updated_at: '2026-12-31T01:00:00.000Z' },
    ]

    // Invalid sha256 or foreign URL prefix must block manifest-integrity.
    Object.assign(state, buildSignedManifest({
      'darwin-arm64': { url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`, sha256: 'not-hex', size: 123 },
    }))
    const badShaRes = await runCli(cliArgs, cliEnv)
    assert.equal(badShaRes.status, 0, badShaRes.stderr)
    assert.equal(JSON.parse(badShaRes.stdout).reason, 'manifest-integrity')

    Object.assign(state, buildSignedManifest({
      'darwin-arm64': { url: 'https://evil.example.com/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg', sha256: 'a'.repeat(64), size: 123 },
    }))
    const badUrlRes = await runCli(cliArgs, cliEnv)
    assert.equal(badUrlRes.status, 0, badUrlRes.stderr)
    assert.equal(JSON.parse(badUrlRes.stdout).reason, 'manifest-integrity')
  } finally {
    await new Promise(resolvePromise => server.close(resolvePromise))
  }
})
