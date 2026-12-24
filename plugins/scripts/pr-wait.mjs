#!/usr/bin/env node
/**
 * pr-wait — bounded, background-friendly waiter for PR checks and Merge Queue.
 *
 * Why: an agent that polls with `sleep 60; gh pr view` burns whole model turns
 * on wall-clock waiting. Run this once through the harness background-job
 * facility; it polls inside one process and exits when the condition is met,
 * failed, or timed out. The completion notification is the resume trigger.
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_REPO = process.env.OMNIMUX_PR_REPO || 'omnimux-ai/omnimux-client'
const DEFAULT_INTERVAL_SECONDS = 20
const DEFAULT_TIMEOUT_SECONDS = 1800

const FAILURE_STATES = new Set(['FAILURE', 'FAILED', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'])
const PENDING_STATES = new Set(['PENDING', 'QUEUED', 'IN_PROGRESS', 'REQUESTED', 'WAITING', 'EXPECTED', ''])

function positiveInteger(value, name) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`)
  return parsed
}

export function parseArgs(argv) {
  const options = {
    pr: '',
    until: '',
    repo: DEFAULT_REPO,
    intervalMs: DEFAULT_INTERVAL_SECONDS * 1000,
    timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000,
    required: false,
    requiredContexts: [],
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`missing value for ${arg}`)
      i += 1
      return argv[i]
    }
    if (arg === '--pr') options.pr = String(positiveInteger(next(), '--pr'))
    else if (arg === '--until') {
      const until = next()
      if (until !== 'checks' && until !== 'merged') throw new Error('--until must be checks or merged')
      options.until = until
    } else if (arg === '--repo') options.repo = next()
    else if (arg === '--interval') options.intervalMs = positiveInteger(next(), '--interval') * 1000
    else if (arg === '--timeout') options.timeoutMs = positiveInteger(next(), '--timeout') * 1000
    else if (arg === '--required') options.required = true
    else if (arg === '--required-context') {
      const context = next().trim()
      if (!context) throw new Error('--required-context must not be empty')
      options.requiredContexts.push(context)
    } else if (arg === '--json') options.json = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!options.pr) throw new Error('--pr is required')
  if (!options.until) throw new Error('--until is required')
  return options
}

/** Normalize both check-run and status-context entries into one verdict. */
export function summarizeChecks(rollup) {
  const entries = Array.isArray(rollup) ? rollup : []
  const states = entries.map(entry => String(entry?.conclusion || entry?.state || entry?.status || '').toUpperCase())
  const failures = states.filter(state => FAILURE_STATES.has(state))
  const pending = states.filter(state => PENDING_STATES.has(state))
  return { total: entries.length, hasChecks: entries.length > 0, failures, pending }
}

/**
 * Evaluate a `gh pr view` snapshot.
 * @param {object|null} pr
 * @param {'checks'|'merged'} until
 * @returns {{status: 'pass'|'fail'|'wait', reason: string, checks: ReturnType<typeof summarizeChecks>}}
 */
export function evaluatePr(pr, until) {
  const checks = summarizeChecks(pr?.statusCheckRollup)
  const state = String(pr?.state || '').toUpperCase()

  if (state === 'MERGED') {
    if (pr?.mergedAt && pr?.mergeCommit?.oid) return { status: 'pass', reason: 'merged', checks }
    return { status: 'fail', reason: 'MERGED without merge identity', checks }
  }
  if (state === 'CLOSED') return { status: 'fail', reason: 'PR closed without merge', checks }
  if (checks.failures.length > 0) {
    return { status: 'fail', reason: `checks failed: ${checks.failures.join(', ')}`, checks }
  }
  if (until === 'checks') {
    if (!checks.hasChecks) return { status: 'wait', reason: 'no checks reported yet', checks }
    if (checks.pending.length > 0) return { status: 'wait', reason: `checks pending: ${checks.pending.join(', ')}`, checks }
    return { status: 'pass', reason: 'checks passed', checks }
  }
  return { status: 'wait', reason: `state=${state || 'UNKNOWN'}`, checks }
}

function snapshot(pr) {
  return {
    number: pr?.number ?? null,
    url: pr?.url ?? null,
    state: pr?.state ?? null,
    headRefOid: pr?.headRefOid ?? null,
    mergedAt: pr?.mergedAt ?? null,
    mergeCommit: pr?.mergeCommit?.oid ?? null,
  }
}

export function queryPr(prNumber, repo) {
  const result = spawnSync('gh', [
    'pr', 'view', String(prNumber), '--repo', repo, '--json',
    'number,url,state,baseRefName,headRefOid,mergeStateStatus,statusCheckRollup,mergedAt,mergeCommit',
  ], { encoding: 'utf8', timeout: 60_000 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'gh pr view failed').trim())
  return JSON.parse(result.stdout)
}

const BUCKET_SEVERITY = { pass: 1, skipping: 2, pending: 3, cancel: 4, fail: 5 }

function entryToCheckRun(entry) {
  const bucket = String(entry?.bucket || '').toLowerCase()
  const rawState = String(entry?.state || '').toUpperCase()
  if (bucket === 'pass') return { severity: BUCKET_SEVERITY.pass, run: { __typename: 'CheckRun', name: entry?.name, status: 'COMPLETED', conclusion: 'SUCCESS' } }
  if (bucket === 'skipping') return { severity: BUCKET_SEVERITY.skipping, run: { __typename: 'CheckRun', name: entry?.name, status: 'COMPLETED', conclusion: 'SKIPPED' } }
  if (bucket === 'cancel') return { severity: BUCKET_SEVERITY.cancel, run: { __typename: 'CheckRun', name: entry?.name, status: 'COMPLETED', conclusion: 'CANCELLED' } }
  if (bucket === 'fail') {
    const conclusion = FAILURE_STATES.has(rawState) ? rawState : 'FAILURE'
    return { severity: BUCKET_SEVERITY.fail, run: { __typename: 'CheckRun', name: entry?.name, status: 'COMPLETED', conclusion } }
  }
  return { severity: BUCKET_SEVERITY.pending, run: { __typename: 'CheckRun', name: entry?.name, status: 'IN_PROGRESS', conclusion: 'PENDING' } }
}

/**
 * Convert `gh pr checks --required --json` entries into statusCheckRollup shape,
 * keeping the most severe entry on duplicate names and synthesizing PENDING rows
 * for expected required contexts not yet created by GitHub (e.g. aggregator jobs).
 */
export function normalizeRequiredChecks(entries, expectedContexts = []) {
  const byName = new Map()
  const anonymous = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const converted = entryToCheckRun(entry)
    const name = typeof entry?.name === 'string' ? entry.name.trim() : ''
    if (!name) {
      anonymous.push(converted.run)
      continue
    }
    const existing = byName.get(name)
    if (!existing || converted.severity >= existing.severity) {
      byName.set(name, converted)
    }
  }
  for (const context of Array.isArray(expectedContexts) ? expectedContexts : []) {
    const name = String(context || '').trim()
    if (name && !byName.has(name)) {
      byName.set(name, {
        severity: BUCKET_SEVERITY.pending,
        run: { __typename: 'CheckRun', name, status: 'IN_PROGRESS', conclusion: 'PENDING' },
      })
    }
  }
  return [...[...byName.values()].map(item => item.run), ...anonymous]
}

export function queryRequiredContexts(repo, baseBranch) {
  const branch = String(baseBranch || 'main').trim()
  if (!branch) throw new Error('base branch is required to resolve required status checks')
  const result = spawnSync('gh', [
    'api', `repos/${repo}/branches/${encodeURIComponent(branch)}/protection/required_status_checks`,
    '--jq', '.contexts // []',
  ], { encoding: 'utf8', timeout: 60_000 })
  if (result.error) throw result.error
  const stdout = String(result.stdout || '').trim()
  const stderr = String(result.stderr || '').trim()
  if (result.status !== 0) {
    throw new Error(stderr || stdout || `failed to fetch required status checks for ${repo}@${branch}`)
  }
  const contexts = stdout ? JSON.parse(stdout) : []
  if (!Array.isArray(contexts) || contexts.length === 0) {
    throw new Error(`no required status check contexts configured for ${repo}@${branch}`)
  }
  return contexts.map(item => String(item || '').trim()).filter(Boolean)
}

export function queryRequiredChecks(prNumber, repo) {
  const result = spawnSync('gh', [
    'pr', 'checks', String(prNumber), '--repo', repo, '--required', '--json', 'name,bucket,state,workflow',
  ], { encoding: 'utf8', timeout: 60_000 })
  if (result.error) throw result.error
  const stdout = String(result.stdout || '').trim()
  const stderr = String(result.stderr || '').trim()
  if (result.status !== 0) {
    if (/no (?:required )?checks reported/i.test(`${stdout}\n${stderr}`)) return []
    throw new Error(stderr || stdout || 'gh pr checks --required failed')
  }
  return stdout ? JSON.parse(stdout) : []
}

/**
 * Poll one PR until the requested condition settles.
 * @param {{pr: string, until: 'checks'|'merged', repo: string, intervalMs: number, timeoutMs: number, required?: boolean, requiredContexts?: string[]}} options
 * @param {{query?: Function, queryRequiredChecks?: Function, queryRequiredContexts?: Function, sleep?: Function, now?: Function, log?: Function}} deps
 */
export async function waitForPr(options, deps = {}) {
  const query = deps.query || queryPr
  const queryRequired = deps.queryRequiredChecks || queryRequiredChecks
  const queryContexts = deps.queryRequiredContexts || queryRequiredContexts
  const sleep = deps.sleep || (ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms)))
  const now = deps.now || (() => Date.now())
  const log = deps.log || (() => {})
  const startedAt = now()
  let polls = 0
  let lastReason = ''
  let expectedContexts = Array.isArray(options.requiredContexts) && options.requiredContexts.length > 0
    ? [...options.requiredContexts]
    : null

  for (;;) {
    polls += 1
    const pr = await query(options.pr, options.repo)
    const state = String(pr?.state || '').toUpperCase()
    let evalPr = pr
    if (options.required && state !== 'MERGED' && state !== 'CLOSED') {
      if (!expectedContexts) {
        const fetched = await queryContexts(options.repo, pr?.baseRefName || 'main')
        if (!Array.isArray(fetched) || fetched.length === 0) {
          throw new Error('required status check contexts list is empty')
        }
        expectedContexts = fetched
      }
      evalPr = { ...pr, statusCheckRollup: normalizeRequiredChecks(await queryRequired(options.pr, options.repo), expectedContexts) }
    }
    const verdict = evaluatePr(evalPr, options.until)
    if (verdict.reason !== lastReason) {
      log(`[pr-wait] #${options.pr} ${verdict.status}: ${verdict.reason} (poll ${polls})`)
      lastReason = verdict.reason
    }
    if (verdict.status === 'pass') {
      return { ok: true, status: 'pass', reason: verdict.reason, checks: verdict.checks, polls, elapsedMs: now() - startedAt, pr: snapshot(pr) }
    }
    if (verdict.status === 'fail') {
      return { ok: false, status: 'fail', reason: verdict.reason, checks: verdict.checks, polls, elapsedMs: now() - startedAt, pr: snapshot(pr) }
    }
    if (now() - startedAt >= options.timeoutMs) {
      return { ok: false, status: 'timeout', reason: `timed out after ${Math.round(options.timeoutMs / 1000)}s`, checks: verdict.checks, polls, elapsedMs: now() - startedAt, pr: snapshot(pr) }
    }
    const remaining = options.timeoutMs - (now() - startedAt)
    await sleep(Math.min(options.intervalMs, remaining))
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    process.stderr.write(`[pr-wait] ${error.message}\n`)
    return 2
  }
  let result
  try {
    result = await waitForPr(options, {
      ...deps,
      log: deps.log || (line => (options.json ? process.stderr : process.stdout).write(`${line}\n`)),
    })
  } catch (error) {
    process.stderr.write(`[pr-wait] ERROR ${error.message}\n`)
    return 2
  }
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  else process.stdout.write(`[pr-wait] ${result.status.toUpperCase()} ${result.reason} (${result.polls} polls, ${Math.round(result.elapsedMs / 1000)}s)\n`)
  return result.ok ? 0 : result.status === 'timeout' ? 2 : 1
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await main()
}
