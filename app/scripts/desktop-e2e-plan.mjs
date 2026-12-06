#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { appendFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DESKTOP_WORKSPACE = 'app/dsh-desktop-next/'
const GOLDEN_DIRECTORY = `${DESKTOP_WORKSPACE}e2e/golden`
const NAMED_SPEC = /^[a-z0-9]+(?:-[a-z0-9]+)*\.spec\.ts$/u
const DOC_PATH = /^(?:(?:README(?:\.[A-Za-z-]+)?|CONTRIBUTING|CHANGELOG)\.md|docs\/(?:[\w.-]+\/)*[\w.-]+\.md)$/u
const FULL = Object.freeze({ lane: 'full', specs: Object.freeze([]) })

export function routeGoldenChanges(changedPaths, knownSpecs) {
  if (!Array.isArray(changedPaths) || changedPaths.length === 0) return FULL
  const known = new Set(knownSpecs.filter(spec => NAMED_SPEC.test(spec)).map(spec => `${GOLDEN_DIRECTORY}/${spec}`))
  const specs = new Set()
  for (const path of changedPaths) {
    if (DOC_PATH.test(path)) continue
    if (!known.has(path)) return FULL
    specs.add(path.slice(DESKTOP_WORKSPACE.length))
  }
  return specs.size > 0
    ? { lane: 'specs', specs: [...specs].sort() }
    : { lane: 'skip', specs: [] }
}

function changedGoldenInputs(root, base) {
  // An untrusted event value must never become a Git flag or revision expression.
  if (typeof base !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base)) return null
  const git = args => spawnSync('git', args, {
    cwd: root, encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
  })
  if (git(['merge-base', '--is-ancestor', base, 'HEAD']).status !== 0) return null
  // Keep both sides of renames so deletion of a build input cannot disappear.
  const diff = git(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'])
  return diff.status === 0 ? diff.stdout.split('\0').filter(Boolean) : null
}

export function planGoldenRun({ root = REPO_ROOT, event, base } = {}) {
  if (event !== 'pull_request') return FULL
  const changedPaths = changedGoldenInputs(root, base)
  if (changedPaths === null) return FULL
  const specNames = readdirSync(resolve(root, GOLDEN_DIRECTORY), { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.name)
  return routeGoldenChanges(changedPaths, specNames)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = planGoldenRun({ event: process.env.GITHUB_EVENT_NAME, base: process.env.GOLDEN_BASE_SHA })
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `lane=${plan.lane}\nspecs=${plan.specs.join(' ')}\n`)
  }
  console.log(`Desktop Golden E2E plan: ${plan.lane}${plan.specs.length ? ` (${plan.specs.join(', ')})` : ''}`)
}
