#!/usr/bin/env node
/**
 * Official npm registry & lockfile source gate.
 *
 * Enforces:
 * 1. No `.npmrc` file may be committed anywhere in the tracked repository; personal
 *    mirrors belong in user-level `~/.npmrc`.
 * 2. `pnpm-lock.yaml` `tarball:` resolution URLs (inline or multiline YAML) may only
 *    use `file:`/relative paths or `https://registry.npmjs.org/`.
 * 3. `app/.yarnrc.yml` `npmRegistryServer` (if set) must be `https://registry.npmjs.org`.
 * 4. `app/yarn.lock` `resolution:` entries must not pull HTTP(S)/git tarballs from
 *    non-official registries.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const OFFICIAL_REGISTRY = 'https://registry.npmjs.org'
const OFFICIAL_REGISTRY_PREFIX = `${OFFICIAL_REGISTRY}/`
const LOCAL_ALLOWED_PROTOCOLS = /^(?:file|workspace|link|portal|builtin):/i
const ALLOWED_YARN_RESOLUTION_SCHEMES = /@(?:npm|workspace|file|patch|builtin|portal|link):/i

function cleanGitEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key]
  }
  return env
}

function stripQuotes(value) {
  const trimmed = String(value ?? '').trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function isOfficialRegistryUrl(url) {
  const clean = stripQuotes(url)
  return clean === OFFICIAL_REGISTRY || clean.startsWith(OFFICIAL_REGISTRY_PREFIX)
}

function listTrackedFiles(repoRoot) {
  const res = spawnSync(
    'git',
    ['-C', repoRoot, '-c', 'core.quotepath=false', 'ls-files', '-z'],
    { encoding: 'utf8', env: cleanGitEnv(), maxBuffer: 32 * 1024 * 1024 },
  )
  if (res.error || res.status !== 0) {
    const detail = String(res.stderr || res.stdout || res.error?.message || 'git ls-files failed').trim()
    throw new Error(`git ls-files failed: ${detail}`)
  }
  return String(res.stdout ?? '').split('\0').filter(Boolean)
}

/**
 * Find any tracked `.npmrc` file across the repository.
 * @param {string[]} trackedPaths
 * @returns {string[]}
 */
export function findTrackedNpmrc(trackedPaths) {
  const violations = []
  for (const rawPath of trackedPaths) {
    const rel = String(rawPath ?? '').replace(/\\/g, '/')
    if (!rel) continue
    if (posix.basename(rel) === '.npmrc') {
      violations.push(rel)
    }
  }
  return violations.sort()
}

function validateTarballTarget(target) {
  const clean = stripQuotes(target)
  if (!clean) return null
  if (LOCAL_ALLOWED_PROTOCOLS.test(clean) || clean.startsWith('./') || clean.startsWith('../') || clean.startsWith('/')) {
    return null
  }
  if (/^(?:https?:\/\/|git\+|git:\/\/)/i.test(clean)) {
    if (!isOfficialRegistryUrl(clean)) {
      return clean
    }
  }
  return null
}

/**
 * Audit `pnpm-lock.yaml` `tarball:` resolution fields (inline and multiline YAML).
 * Ignores prose fields such as `deprecated:` which may link to GitHub issues.
 * @param {string} content
 * @param {string} [filePath='pnpm-lock.yaml']
 * @returns {string[]}
 */
export function checkPnpmLockRegistry(content, filePath = 'pnpm-lock.yaml') {
  const errors = []
  const lines = String(content ?? '').split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const multilineMatch = /^\s*tarball:\s*(.+?)\s*$/.exec(line)
    if (multilineMatch) {
      const value = multilineMatch[1].replace(/\s+#.*$/, '').trim()
      const bad = validateTarballTarget(value)
      if (bad) {
        errors.push(`${filePath}:${idx + 1}: non-official pnpm tarball source ${JSON.stringify(bad)} (only ${OFFICIAL_REGISTRY_PREFIX} is allowed)`)
      }
      continue
    }

    const inlineMatch = /^\s*resolution:\s*\{[^}]*\btarball:\s*([^,}]+)/.exec(line)
    if (inlineMatch) {
      const value = inlineMatch[1].trim()
      const bad = validateTarballTarget(value)
      if (bad) {
        errors.push(`${filePath}:${idx + 1}: non-official pnpm tarball source ${JSON.stringify(bad)} (only ${OFFICIAL_REGISTRY_PREFIX} is allowed)`)
      }
    }
  }
  return errors
}

/**
 * Audit `app/.yarnrc.yml` `npmRegistryServer` configuration.
 * @param {string} content
 * @param {string} [filePath='app/.yarnrc.yml']
 * @returns {string[]}
 */
export function checkYarnRcRegistry(content, filePath = 'app/.yarnrc.yml') {
  const errors = []
  const lines = String(content ?? '').split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = /^\s*npmRegistryServer:\s*(.+?)\s*$/.exec(line)
    if (!match) continue
    const rawVal = match[1].replace(/\s+#.*$/, '').trim()
    const clean = stripQuotes(rawVal)
    if (!isOfficialRegistryUrl(clean)) {
      errors.push(`${filePath}:${idx + 1}: non-official npmRegistryServer ${JSON.stringify(clean)} (must be ${OFFICIAL_REGISTRY})`)
    }
  }
  return errors
}

/**
 * Audit `app/yarn.lock` `resolution:` fields.
 * @param {string} content
 * @param {string} [filePath='app/yarn.lock']
 * @returns {string[]}
 */
export function checkYarnLockRegistry(content, filePath = 'app/yarn.lock') {
  const errors = []
  const lines = String(content ?? '').split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]
    const match = /^\s*resolution:\s*["']?(.+?)["']?\s*$/.exec(line)
    if (!match) continue
    const resVal = match[1].trim()
    const urls = resVal.match(/(?:git\+https?:\/\/|git:\/\/|https?:\/\/)[^\s#"')]+/gi) ?? []
    if (urls.length > 0) {
      for (const url of urls) {
        if (!isOfficialRegistryUrl(url)) {
          errors.push(`${filePath}:${idx + 1}: non-official yarn resolution source ${JSON.stringify(url)} (only ${OFFICIAL_REGISTRY_PREFIX} is allowed)`)
        }
      }
      continue
    }
    if (ALLOWED_YARN_RESOLUTION_SCHEMES.test(resVal)) {
      continue
    }
    if (/^(?:https?:\/\/|git\+|git:\/\/)/i.test(resVal) && !isOfficialRegistryUrl(resVal)) {
      errors.push(`${filePath}:${idx + 1}: non-official yarn resolution source ${JSON.stringify(resVal)} (only ${OFFICIAL_REGISTRY_PREFIX} is allowed)`)
    }
  }
  return errors
}

/**
 * Run all lockfile & registry source checks against a repository root.
 * @param {string} repoRoot
 * @param {{ trackedPaths?: string[] }} [options]
 * @returns {string[]} List of error messages (empty when valid).
 */
export function verifyLockfileRegistry(repoRoot, options = {}) {
  const root = resolve(repoRoot)
  const errors = []

  const trackedPaths = options.trackedPaths ?? listTrackedFiles(root)
  for (const npmrc of findTrackedNpmrc(trackedPaths)) {
    errors.push(`${npmrc}: committed .npmrc is forbidden; configure personal mirrors in ~/.npmrc`)
  }

  const pnpmLockPath = join(root, 'pnpm-lock.yaml')
  if (!existsSync(pnpmLockPath)) {
    errors.push('pnpm-lock.yaml is missing at repository root (fail-closed)')
  } else {
    errors.push(...checkPnpmLockRegistry(readFileSync(pnpmLockPath, 'utf8'), 'pnpm-lock.yaml'))
  }

  const yarnLockPath = join(root, 'app', 'yarn.lock')
  if (!existsSync(yarnLockPath)) {
    errors.push('app/yarn.lock is missing (fail-closed)')
  } else {
    errors.push(...checkYarnLockRegistry(readFileSync(yarnLockPath, 'utf8'), 'app/yarn.lock'))
  }

  const yarnRcPath = join(root, 'app', '.yarnrc.yml')
  if (existsSync(yarnRcPath)) {
    errors.push(...checkYarnRcRegistry(readFileSync(yarnRcPath, 'utf8'), 'app/.yarnrc.yml'))
  }

  return errors
}

export function main(argv = process.argv.slice(2)) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      root = resolve(argv[i + 1])
      i += 1
    }
  }
  const errors = verifyLockfileRegistry(root)
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`verify-lockfile-registry: ${error}`)
    }
    return 1
  }
  console.log('verify-lockfile-registry: OK — lockfiles and registry config use official registry.npmjs.org')
  return 0
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  process.exitCode = main()
}
