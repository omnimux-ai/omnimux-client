#!/usr/bin/env node
/**
 * Diff-aware planner for Quality Gate & Auto QA (`quality-gate.yml`).
 *
 * Delegates classification to the unified fail-closed classifier in
 * `scripts/ci-scope.mjs` so `ci.yml` and `quality-gate.yml` share one source
 * of truth for cross-plugin reverse dependencies and fallback rules.
 * `merge_group` (and any unreadable, empty, shared, or unrecognized diff)
 * always fails closed to the full authoritative matrix.
 */
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ALL_SHARDS, classifyChangedFiles, resolveCiScope } from '../../scripts/ci-scope.mjs'

const REPO_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)))

function toQualityGatePlan(scope) {
  const shards = scope.any_plugin_shard ? [...scope.plugin_shards] : []
  return {
    runScriptRegressions: Boolean(scope.script_regressions),
    shards,
    hasShards: shards.length > 0,
    reason: Array.isArray(scope.reasons) && scope.reasons.length > 0 ? scope.reasons.join(', ') : 'none',
  }
}

/**
 * Classify a list of repository-relative changed paths into the minimal
 * safe Quality Gate execution set for a `pull_request` run.
 * @param {readonly string[]} changedFiles
 */
export function classifyQualityGateChanges(changedFiles) {
  return toQualityGatePlan(classifyChangedFiles(changedFiles))
}

/**
 * Produce the Quality Gate execution plan for the current GitHub event.
 * Always fails closed to the full matrix on `merge_group`, non-PR events,
 * or invalid/unreadable git comparisons.
 */
export function planQualityGate({
  root = REPO_ROOT,
  eventName = process.env.GITHUB_EVENT_NAME || '',
  baseSha = process.env.QA_BASE || '',
  headSha = process.env.QA_HEAD || process.env.GITHUB_SHA || '',
  changedFiles,
} = {}) {
  if (eventName !== 'pull_request') {
    return {
      runScriptRegressions: true,
      shards: [...ALL_SHARDS],
      hasShards: ALL_SHARDS.length > 0,
      reason: `event=${eventName || 'unknown'} requires full authoritative matrix`,
    }
  }
  if (changedFiles !== undefined) {
    return classifyQualityGateChanges(changedFiles)
  }
  return toQualityGatePlan(resolveCiScope({
    event: eventName,
    base: baseSha,
    head: headSha,
    cwd: root,
  }))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const plan = planQualityGate()
  const shardsJson = JSON.stringify(plan.shards)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `run_script_regressions=${plan.runScriptRegressions}\nshards=${shardsJson}\nhas_shards=${plan.hasShards}\n`,
    )
  }
  console.log(`Quality Gate plan: shards=${shardsJson} has_shards=${plan.hasShards} script_regressions=${plan.runScriptRegressions} (${plan.reason})`)
}
