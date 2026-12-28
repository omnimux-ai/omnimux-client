#!/usr/bin/env node
/**
 * Diff-aware planner for Quality Gate & Auto QA (`quality-gate.yml`).
 *
 * `pull_request` runs only the affected plugin test shards and script
 * regressions so unrelated plugin edits stop saturating runners.
 * `merge_group` (and any unreadable, empty, shared, or unrecognized diff)
 * always fails closed to the full authoritative matrix.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { REST_SHARD, SHARD_NAMES, TEST_SHARDS } from './run-workspace-tests.mjs'

const REPO_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const HEX_SHA_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u

const ROOT_FULL_MATRIX_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'plugins/package.json',
  '.github/workflows/quality-gate.yml',
])

const CORE_RUNNER_RE = /^plugins\/scripts\/(?:run-workspace-tests|build-all|style-dom-probe|worktree-web-qa|quality-gate-plan|test-fixtures\/)/u
const PLUGIN_DOCS_RE = /^(?:README(?:\.[A-Za-z-]+)?|AGENTS|CLAUDE)\.md$|^docs\//u
const NON_PLUGIN_DOC_RE = new RegExp([
  /^(?:README(?:\.[A-Za-z-]+)?|CONTRIBUTING|CHANGELOG|AGENTS|CLAUDE|LESSONS|DESIGN|CODE_OF_CONDUCT|SECURITY|PRIVACY)\.md$/.source,
  /^(?:docs|specs|\.agents|ui-demo)\//.source,
  /^plugins\/(?:README(?:\.[A-Za-z-]+)?|AGENTS|CLAUDE)\.md$/.source,
  /^plugins\/docs\//.source,
  /^\.github\/pull_request_template\.md$/.source,
  /^\.github\/workflows\/(?!quality-gate\.yml$)[^/]+\.yml$/.source,
].join('|'), 'u')

const SHARD_BY_PLUGIN = new Map()
for (const [shard, pkgs] of Object.entries(TEST_SHARDS)) {
  for (const pkg of pkgs) SHARD_BY_PLUGIN.set(pkg, shard)
}

function fullMatrix(reason) {
  return {
    runScriptRegressions: true,
    shards: [...SHARD_NAMES],
    hasShards: SHARD_NAMES.length > 0,
    reason,
  }
}

function normalizePath(raw) {
  return String(raw ?? '').trim().replaceAll('\\', '/').replace(/^\.\//u, '')
}

/**
 * Classify a list of repository-relative changed paths into the minimal
 * safe Quality Gate execution set for a `pull_request` run.
 * @param {readonly string[]} changedFiles
 */
export function classifyQualityGateChanges(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return fullMatrix('empty or missing changed-files list')
  }

  let runScriptRegressions = false
  let seen = 0
  const selectedShards = new Set()
  const unknownPaths = []

  for (const raw of changedFiles) {
    const file = normalizePath(raw)
    if (!file) continue
    seen += 1

    if (
      ROOT_FULL_MATRIX_FILES.has(file)
      || file.startsWith('plugins/packages/')
      || CORE_RUNNER_RE.test(file)
    ) {
      return fullMatrix(`shared or runner input changed: ${file}`)
    }

    if (file.startsWith('plugins/plugins/')) {
      const rest = file.slice('plugins/plugins/'.length)
      const slash = rest.indexOf('/')
      if (slash <= 0) {
        return fullMatrix(`unrecognized plugin path: ${file}`)
      }
      const pkg = rest.slice(0, slash)
      const inner = rest.slice(slash + 1)
      if (PLUGIN_DOCS_RE.test(inner)) continue
      if (pkg === 'omnimux') {
        for (const shard of SHARD_NAMES) selectedShards.add(shard)
        continue
      }
      selectedShards.add(SHARD_BY_PLUGIN.get(pkg) ?? REST_SHARD)
      continue
    }

    if (
      file.startsWith('plugins/scripts/')
      || file.startsWith('scripts/')
      || file.startsWith('app/scripts/')
      || file === 'app/config/plugin-tiers.json'
    ) {
      runScriptRegressions = true
      continue
    }

    if (NON_PLUGIN_DOC_RE.test(file) || file.startsWith('app/')) {
      continue
    }

    unknownPaths.push(file)
  }

  if (seen === 0) {
    return fullMatrix('empty or whitespace-only changed-files list')
  }

  if (unknownPaths.length > 0) {
    return fullMatrix(`unrecognized path(s): ${unknownPaths.slice(0, 3).join(', ')}`)
  }

  const shards = SHARD_NAMES.filter((name) => selectedShards.has(name))
  return {
    runScriptRegressions,
    shards,
    hasShards: shards.length > 0,
    reason: `scoped to ${shards.length ? shards.join(', ') : 'no plugin shards'}${runScriptRegressions ? ' + script-regressions' : ''}`,
  }
}

function readChangedFilesFromGit(root, baseSha, headSha) {
  if (typeof baseSha !== 'string' || !HEX_SHA_RE.test(baseSha)) return null
  if (typeof headSha !== 'string' || !HEX_SHA_RE.test(headSha)) return null
  const git = (args) => spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  const triple = git(['diff', '--name-only', '--no-renames', '-z', `${baseSha}...${headSha}`, '--'])
  if (triple.status === 0) {
    return triple.stdout.split('\0').filter(Boolean)
  }
  const direct = git(['diff', '--name-only', '--no-renames', '-z', baseSha, headSha, '--'])
  return direct.status === 0 ? direct.stdout.split('\0').filter(Boolean) : null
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
    return fullMatrix(`event=${eventName || 'unknown'} requires full authoritative matrix`)
  }
  const files = changedFiles !== undefined ? changedFiles : readChangedFilesFromGit(root, baseSha, headSha)
  if (!Array.isArray(files)) {
    return fullMatrix('unable to compute pull_request changed files from git')
  }
  return classifyQualityGateChanges(files)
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
