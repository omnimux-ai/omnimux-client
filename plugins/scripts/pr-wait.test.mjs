import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluatePr, main, normalizeRequiredChecks, parseArgs, summarizeChecks, waitForPr } from './pr-wait.mjs'

function pr(overrides = {}) {
  return { number: 12, state: 'OPEN', statusCheckRollup: [], ...overrides }
}

function checks(...states) {
  return states.map((state, index) => ({
    __typename: 'CheckRun',
    name: `check-${index}`,
    status: state === 'SUCCESS' ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion: state === 'SUCCESS' ? 'SUCCESS' : state === 'IN_PROGRESS' ? null : state,
  }))
}

test('summarizeChecks treats pending and failure states explicitly', () => {
  assert.deepEqual(summarizeChecks([]), { total: 0, hasChecks: false, failures: [], pending: [] })
  const pending = summarizeChecks(checks('IN_PROGRESS'))
  assert.equal(pending.hasChecks, true)
  assert.deepEqual(pending.pending, ['IN_PROGRESS'])
  const failed = summarizeChecks(checks('FAILURE'))
  assert.deepEqual(failed.failures, ['FAILURE'])
})

test('evaluatePr waits for checks and fails on a failed check', () => {
  assert.equal(evaluatePr(pr({ statusCheckRollup: checks('IN_PROGRESS') }), 'checks').status, 'wait')
  assert.equal(evaluatePr(pr({ statusCheckRollup: [] }), 'checks').status, 'wait')
  assert.equal(evaluatePr(pr({ statusCheckRollup: checks('SUCCESS') }), 'checks').status, 'pass')
  const failed = evaluatePr(pr({ statusCheckRollup: checks('SUCCESS', 'FAILURE') }), 'checks')
  assert.equal(failed.status, 'fail')
  assert.match(failed.reason, /FAILURE/)
  assert.equal(evaluatePr(pr({ statusCheckRollup: checks('STARTUP_FAILURE') }), 'checks').status, 'fail')
  assert.equal(evaluatePr(pr({ statusCheckRollup: checks('STALE') }), 'checks').status, 'fail')
  assert.equal(evaluatePr(pr({ statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' }] }), 'checks').status, 'pass')
  const statusContext = [{ __typename: 'StatusContext', context: 'legacy/check', state: 'SUCCESS' }]
  assert.equal(evaluatePr(pr({ statusCheckRollup: statusContext }), 'checks').status, 'pass')
  const pendingContext = [{ __typename: 'StatusContext', context: 'legacy/check', state: 'PENDING' }]
  assert.equal(evaluatePr(pr({ statusCheckRollup: pendingContext }), 'checks').status, 'wait')
})

test('evaluatePr treats MERGED with identity as pass and CLOSED as fail', () => {
  assert.equal(evaluatePr({ state: 'MERGED', mergedAt: 'now', mergeCommit: { oid: 'abc' } }, 'merged').status, 'pass')
  assert.equal(evaluatePr({ state: 'MERGED' }, 'merged').status, 'fail')
  assert.equal(evaluatePr({ state: 'CLOSED' }, 'merged').status, 'fail')
  assert.equal(evaluatePr(pr({ statusCheckRollup: checks('SUCCESS') }), 'merged').status, 'wait')
})

test('waitForPr polls until checks pass without leaving the process stuck', async () => {
  let now = 0
  const responses = [pr({ statusCheckRollup: checks('IN_PROGRESS') }), pr({ statusCheckRollup: checks('SUCCESS') })]
  const result = await waitForPr(
    { pr: '12', until: 'checks', repo: 'owner/repo', intervalMs: 1000, timeoutMs: 10_000 },
    { now: () => now, sleep: async ms => { now += ms }, query: () => responses.shift(), log: () => {} },
  )
  assert.equal(result.ok, true)
  assert.equal(result.status, 'pass')
  assert.equal(result.polls, 2)
  assert.equal(result.pr.number, 12)
})

test('waitForPr reports timeout instead of pretending success', async () => {
  let now = 0
  const result = await waitForPr(
    { pr: '12', until: 'merged', repo: 'owner/repo', intervalMs: 1000, timeoutMs: 2000 },
    { now: () => now, sleep: async ms => { now += ms }, query: () => pr({ statusCheckRollup: checks('SUCCESS') }), log: () => {} },
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'timeout')
})

test('waitForPr caps sleep at the remaining timeout budget', async () => {
  let now = 0
  const result = await waitForPr(
    { pr: '12', until: 'merged', repo: 'owner/repo', intervalMs: 30_000, timeoutMs: 2_000 },
    { now: () => now, sleep: async ms => { now += ms }, query: () => pr({ statusCheckRollup: checks('SUCCESS') }), log: () => {} },
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'timeout')
  assert.equal(result.elapsedMs, 2_000)
})

test('parseArgs requires a PR, a supported condition, and positive timings', () => {
  assert.deepEqual(parseArgs(['--pr', '12', '--until', 'checks']).until, 'checks')
  assert.equal(parseArgs(['--pr', '12', '--until', 'checks']).required, false)
  assert.equal(parseArgs(['--pr', '12', '--until', 'checks', '--required']).required, true)
  assert.throws(() => parseArgs([]), /--pr is required/)
  assert.throws(() => parseArgs(['--pr', '12']), /--until is required/)
  assert.throws(() => parseArgs(['--pr', '0', '--until', 'checks']), /positive integer/)
  assert.throws(() => parseArgs(['--pr', '12', '--until', 'done']), /checks or merged/)
  assert.throws(() => parseArgs(['--pr', '12', '--until', 'checks', '--nope']), /unknown argument/)
})

test('normalizeRequiredChecks maps gh pr checks buckets to rollup entries', () => {
  const normalized = normalizeRequiredChecks([
    { name: 'CI', bucket: 'pass', state: 'SUCCESS' },
    { name: 'Skipped', bucket: 'skipping', state: 'SKIPPED' },
    { name: 'Cancelled', bucket: 'cancel', state: 'CANCELLED' },
    { name: 'Failed', bucket: 'fail', state: 'FAILURE' },
    { name: 'CustomFail', bucket: 'fail', state: 'UNKNOWN' },
    { name: 'Running', bucket: 'pending', state: 'IN_PROGRESS' },
  ])
  assert.deepEqual(normalized.map(item => item.conclusion), ['SUCCESS', 'SKIPPED', 'CANCELLED', 'FAILURE', 'FAILURE', 'PENDING'])
})

test('waitForPr with --required ignores pending/failing non-required checks and fails on required failures', async () => {
  let now = 0
  const passed = await waitForPr(
    { pr: '12', until: 'checks', required: true, repo: 'owner/repo', intervalMs: 1000, timeoutMs: 10_000 },
    {
      now: () => now,
      sleep: async ms => { now += ms },
      query: () => pr({ statusCheckRollup: checks('IN_PROGRESS', 'FAILURE') }),
      queryRequiredChecks: () => [
        { name: 'Static L0 QA & Tests', bucket: 'pass', state: 'SUCCESS' },
        { name: 'Desktop app check', bucket: 'pass', state: 'SUCCESS' },
      ],
      log: () => {},
    },
  )
  assert.equal(passed.ok, true)
  assert.equal(passed.status, 'pass')
  assert.equal(passed.polls, 1)

  const failed = await waitForPr(
    { pr: '12', until: 'checks', required: true, repo: 'owner/repo', intervalMs: 1000, timeoutMs: 10_000 },
    {
      now: () => now,
      sleep: async ms => { now += ms },
      query: () => pr({ statusCheckRollup: checks('SUCCESS') }),
      queryRequiredChecks: () => [
        { name: 'Static L0 QA & Tests', bucket: 'fail', state: 'FAILURE' },
      ],
      log: () => {},
    },
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 'fail')
  assert.match(failed.reason, /FAILURE/)

  const pending = await waitForPr(
    { pr: '12', until: 'checks', required: true, repo: 'owner/repo', intervalMs: 1000, timeoutMs: 1000 },
    {
      now: () => now,
      sleep: async ms => { now += ms },
      query: () => pr({ statusCheckRollup: checks('SUCCESS') }),
      queryRequiredChecks: () => [],
      log: () => {},
    },
  )
  assert.equal(pending.ok, false)
  assert.equal(pending.status, 'timeout')
})

test('main emits clean JSON and maps pass/fail/timeout to exit codes', async () => {
  const writes = []
  const original = process.stdout.write
  process.stdout.write = chunk => { writes.push(String(chunk)); return true }
  try {
    const pass = await main(
      ['--pr', '12', '--until', 'merged', '--json'],
      { query: () => ({ number: 12, state: 'MERGED', mergedAt: 'now', mergeCommit: { oid: 'abc' } }), now: () => 0 },
    )
    assert.equal(pass, 0)
    assert.equal(JSON.parse(writes.join('')).ok, true)

    const fail = await main(
      ['--pr', '12', '--until', 'checks', '--json'],
      { query: () => pr({ statusCheckRollup: checks('FAILURE') }), now: () => 0 },
    )
    assert.equal(fail, 1)

    let now = 0
    const timeout = await main(
      ['--pr', '12', '--until', 'merged', '--interval', '1', '--timeout', '2', '--json'],
      {
        query: () => pr({ statusCheckRollup: checks('SUCCESS') }),
        now: () => now,
        sleep: async ms => { now += ms },
      },
    )
    assert.equal(timeout, 2)
  } finally {
    process.stdout.write = original
  }
})
