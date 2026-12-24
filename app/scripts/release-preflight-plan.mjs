#!/usr/bin/env node
/**
 * Plan whether Release PR packaging preflight (Windows + macOS arm64/x64)
 * needs to run.
 *
 * `release.yml` watches `plugins/plugins/<name>/package.json` because manifest
 * changes can affect shipped dependencies, entry points, or bundled files.
 * Non-packaging edits (e.g. `scripts`, `devDependencies`, `description`) in
 * plugin manifests do not change packaged payloads; everything else fails
 * closed and runs the preflight.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PLUGIN_MANIFEST_RE = /^plugins\/plugins\/[^/]+\/package\.json$/u

export const PACKAGING_MANIFEST_KEYS = Object.freeze([
  'name',
  'version',
  'main',
  'module',
  'exports',
  'browser',
  'imports',
  'sideEffects',
  'files',
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'dependenciesMeta',
  'bundledDependencies',
  'bundleDependencies',
  'bin',
  'engines',
  'os',
  'cpu',
  'dsh',
  'cordis',
  'type',
])

export const PACKAGING_SCRIPT_KEYS = Object.freeze([
  'build',
  'prebuild',
  'postbuild',
  'prepare',
  'prepack',
  'postpack',
  'install',
  'preinstall',
  'postinstall',
])

const NON_PLUGIN_RELEASE_TRIGGER_PATTERNS = Object.freeze([
  /^\.github\/workflows\/release\.yml$/u,
  /^\.github\/actions\/prepare-desktop-package\//u,
  /^app\/dsh-desktop-next\/scripts\//u,
  /^app\/scripts\/[^/]*package[^/]*$/u,
  /^app\/scripts\/[^/]*release[^/]*$/u,
  /^app\/scripts\/prepare-dsh-market\.mjs$/u,
  /^app\/scripts\/verify-version\.mjs$/u,
  /^app\/scripts\/run-parallel\.mjs$/u,
  /^app\/config\/plugin-tiers\.json$/u,
  /^app\/deepseek-harness$/u,
  /^app\/vendor\//u,
  /^app\/[^/]+\.json$/u,
  /^app\/[^/]+\/package\.json$/u,
  /^app\/yarn\.lock$/u,
  /^app\/\.yarnrc\.yml$/u,
  /^app\/\.yarn\//u,
  /^app\/patches\//u,
  /^app\/dsh-desktop-next\/[^/]+\.yml$/u,
  /^app\/dsh-desktop-next\/[^/]*config\.ts$/u,
  /^scripts\/prepare-local-plugins\.mjs$/u,
  /^pnpm-lock\.yaml$/u,
  /^pnpm-workspace\.yaml$/u,
])

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonicalize(value[key])]),
    )
  }
  return value
}

export function isNonPluginReleaseTrigger(path) {
  return NON_PLUGIN_RELEASE_TRIGGER_PATTERNS.some(pattern => pattern.test(path))
}

export function hasPackagingManifestChange(beforeText, afterText) {
  let before
  let after
  try {
    before = JSON.parse(beforeText)
    after = JSON.parse(afterText)
  } catch {
    return true
  }
  if (!before || typeof before !== 'object' || Array.isArray(before)) return true
  if (!after || typeof after !== 'object' || Array.isArray(after)) return true
  for (const key of PACKAGING_MANIFEST_KEYS) {
    const hasBefore = Object.hasOwn(before, key)
    const hasAfter = Object.hasOwn(after, key)
    if (hasBefore !== hasAfter) return true
    if (hasBefore && JSON.stringify(canonicalize(before[key])) !== JSON.stringify(canonicalize(after[key]))) {
      return true
    }
  }
  const hasBeforeScripts = Object.hasOwn(before, 'scripts')
  const hasAfterScripts = Object.hasOwn(after, 'scripts')
  if (hasBeforeScripts && (!before.scripts || typeof before.scripts !== 'object' || Array.isArray(before.scripts))) return true
  if (hasAfterScripts && (!after.scripts || typeof after.scripts !== 'object' || Array.isArray(after.scripts))) return true
  const beforeScripts = hasBeforeScripts ? before.scripts : {}
  const afterScripts = hasAfterScripts ? after.scripts : {}
  for (const key of PACKAGING_SCRIPT_KEYS) {
    const had = Object.hasOwn(beforeScripts, key)
    const has = Object.hasOwn(afterScripts, key)
    if (had !== has) return true
    if (had && beforeScripts[key] !== afterScripts[key]) return true
  }
  return false
}

/**
 * @param {Array<{status: string, path: string}>} changes
 * @param {(path: string) => string | null} readBase
 * @param {(path: string) => string | null} readHead
 * @returns {{run: boolean, reason: string}}
 */
export function evaluateReleasePreflight(changes, readBase, readHead) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return { run: true, reason: 'empty or unreadable change list (fail-closed)' }
  }
  const manifestChanges = []
  for (const change of changes) {
    const path = String(change?.path || '')
    const status = String(change?.status || '')
    if (!path) return { run: true, reason: 'invalid diff entry (fail-closed)' }
    if (PLUGIN_MANIFEST_RE.test(path)) {
      manifestChanges.push({ status, path })
      continue
    }
    if (isNonPluginReleaseTrigger(path)) {
      return { run: true, reason: `packaging trigger changed: ${path}` }
    }
  }
  if (manifestChanges.length === 0) {
    return { run: false, reason: 'no packaging-relevant release inputs changed' }
  }
  for (const { status, path } of manifestChanges) {
    if (status !== 'M') return { run: true, reason: `plugin manifest ${status || 'changed'}: ${path}` }
    const before = readBase(path)
    const after = readHead(path)
    if (typeof before !== 'string' || typeof after !== 'string') {
      return { run: true, reason: `unable to read plugin manifest diff: ${path}` }
    }
    if (hasPackagingManifestChange(before, after)) {
      return { run: true, reason: `packaging fields changed in ${path}` }
    }
  }
  return { run: false, reason: `only non-packaging fields changed in ${manifestChanges.map(item => item.path).join(', ')}` }
}

function runGit(root, args) {
  return spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
  })
}

function readBlob(root, ref, path) {
  const result = runGit(root, ['show', `${ref}:${path}`])
  return result.status === 0 ? result.stdout : null
}

function parseNameStatusZ(output) {
  const tokens = String(output || '').split('\0').filter(Boolean)
  const changes = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    changes.push({ status: tokens[i], path: tokens[i + 1] })
  }
  return changes
}

export function planReleasePreflight({ root = REPO_ROOT, event, base, head = 'HEAD' } = {}) {
  if (event !== 'pull_request') {
    return { run: true, reason: `non-pull_request event (${event || 'unknown'})` }
  }
  if (typeof base !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base)) {
    return { run: true, reason: 'missing or invalid RELEASE_BASE_SHA (fail-closed)' }
  }
  if (runGit(root, ['merge-base', '--is-ancestor', base, head]).status !== 0) {
    return { run: true, reason: 'RELEASE_BASE_SHA is not an ancestor of HEAD (fail-closed)' }
  }
  const diff = runGit(root, ['diff', '--name-status', '-z', '--no-renames', base, head, '--'])
  if (diff.status !== 0) {
    return { run: true, reason: 'git diff failed (fail-closed)' }
  }
  const changes = parseNameStatusZ(diff.stdout)
  return evaluateReleasePreflight(
    changes,
    path => readBlob(root, base, path),
    path => readBlob(root, head, path),
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = planReleasePreflight({
    event: process.env.GITHUB_EVENT_NAME,
    base: process.env.RELEASE_BASE_SHA,
    head: process.env.RELEASE_HEAD_SHA || 'HEAD',
  })
  if (process.env.GITHUB_OUTPUT) {
    const safeReason = String(plan.reason).replace(/[\r\n]+/g, ' ')
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${plan.run}\nreason=${safeReason}\n`)
  }
  console.log(`Release preflight plan: run=${plan.run} (${plan.reason})`)
}
