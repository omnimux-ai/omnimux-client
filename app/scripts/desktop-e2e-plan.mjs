#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { appendFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DESKTOP_WORKSPACE = 'app/dsh-desktop-next/'
const GOLDEN_DIRECTORY = `${DESKTOP_WORKSPACE}e2e/golden`
const NAMED_SPEC = /^[a-z0-9]+(?:-[a-z0-9]+)*\.spec\.ts$/u
const BOTS_PARITY_SPEC_RE = /^0[4-9]-bots-m[1-6]-parity\.spec\.ts$/u
const ALL_BOTS_SPECS = Object.freeze([
  '04-bots-m1-parity.spec.ts',
  '05-bots-m2-parity.spec.ts',
  '06-bots-m3-parity.spec.ts',
  '07-bots-m4-parity.spec.ts',
  '08-bots-m5-parity.spec.ts',
  '09-bots-m6-parity.spec.ts',
])
const BOTS_FLOW_TO_SPECS = Object.freeze({
  'app/dsh-desktop-next/e2e/support/bots-m2-flow.ts': Object.freeze([
    '05-bots-m2-parity.spec.ts',
    '06-bots-m3-parity.spec.ts',
    '07-bots-m4-parity.spec.ts',
  ]),
  'app/dsh-desktop-next/e2e/support/bots-m3-flow.ts': Object.freeze(['06-bots-m3-parity.spec.ts']),
  'app/dsh-desktop-next/e2e/support/bots-m4-flow.ts': Object.freeze([
    '07-bots-m4-parity.spec.ts',
    '08-bots-m5-parity.spec.ts',
    '09-bots-m6-parity.spec.ts',
  ]),
  'app/dsh-desktop-next/e2e/support/bots-m5-flow.ts': Object.freeze(['08-bots-m5-parity.spec.ts']),
  'app/dsh-desktop-next/e2e/support/bots-m6-flow.ts': Object.freeze(['09-bots-m6-parity.spec.ts']),
  'app/dsh-desktop-next/e2e/support/run-packaged-bots-acceptance.ts': ALL_BOTS_SPECS,
})
const FULL_SUITE_EXACT = new Set([
  'app/config/plugin-tiers.json',
  'app/dsh-desktop-next/e2e/vitest.golden.config.ts',
  'app/scripts/verify-desktop-golden-policy.mjs',
  'app/scripts/desktop-e2e-plan.mjs',
  'app/dsh-desktop-next/e2e/support/electron-harness.ts',
  'app/dsh-desktop-next/e2e/support/electron-relaunch.ts',
  'app/dsh-desktop-next/e2e/support/scripted-gateway.ts',
  'app/dsh-desktop-next/e2e/support/runtime-oracle.ts',
  'app/dsh-desktop-next/e2e/support/bots-m1-flow.ts',
  'app/dsh-desktop-next/e2e/support/choose-workspace.ts',
])
const FULL_SUITE_PREFIXES = [
  'plugins/plugins/omnimux-bots/',
  'plugins/packages/dsh-ui-kit/',
  'plugins/packages/host-kit/',
]
const CORE_DESKTOP_EXACT = new Set([
  '.github/workflows/desktop-e2e.yml',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/prepare-local-plugins.mjs',
  'scripts/verify-plugin-builds.mjs',
  'scripts/desktop-plugin-specs.mjs',
  'plugins/scripts/build-all.mjs',
  'plugins/scripts/omnimux.mjs',
  'plugins/scripts/app-restart.mjs',
  'app/package.json',
  'app/yarn.lock',
  'app/.yarnrc.yml',
  'app/upstream.json',
  'app/deepseek-harness',
  'app/dsh-desktop-next/package.json',
])
const CORE_DESKTOP_PREFIXES = [
  'app/dsh-desktop-next/src/',
  'app/dsh-desktop-next/tests/',
  'app/dsh-desktop-next/e2e/support/',
  'app/dsh-community-fabric/',
  'app/dsh-community-market/',
  'app/patches/',
  'app/vendor/',
  'app/.yarn/',
  'app/assets/',
  'app/scripts/',
  'plugins/plugins/',
  'plugins/packages/',
]
const NON_E2E_INPUT_PATH = new RegExp([
  // Root documentation, governance instructions, and changelogs
  /^(?:README(?:\.[A-Za-z-]+)?|CONTRIBUTING|CHANGELOG|AGENTS|CLAUDE|LESSONS|CODE_OF_CONDUCT|SECURITY|PRIVACY)\.md$/.source,
  // Documentation, specs, demos, and agent tooling metadata (never skills/ or catalog/)
  /^docs\/(?:[\w.-]+\/)*[\w.-]+\.md$/.source,
  /^specs\/(?:[\w.-]+\/)*[\w.-]+\.md$/.source,
  /^app\/docs\/(?:[\w.-]+\/)*[\w.-]+\.md$/.source,
  /^plugins\/docs\/(?:[\w.-]+\/)*[\w.-]+\.md$/.source,
  /^plugins\/(?:README(?:\.[A-Za-z-]+)?|AGENTS|CLAUDE)\.md$/.source,
  /^plugins\/plugins\/[^/]+\/(?:README(?:\.[A-Za-z-]+)?|AGENTS|CLAUDE)\.md$/.source,
  /^plugins\/plugins\/[^/]+\/docs\/(?:[\w.-]+\/)*[\w.-]+\.md$/.source,
  /^\.agents\//.source,
  /^ui-demo\//.source,
  // Workflows unrelated to the Desktop Golden E2E runtime
  /^\.github\/workflows\/(?:quality-gate|lessons-review-digest|publish|r2-publish|skill-kernel-sync-audit)\.yml$/.source,
  // Root governance scripts and tests (staging/build helpers stay routed to full)
  /^scripts\/(?!prepare-local-plugins\.mjs$|verify-plugin-builds\.mjs$|desktop-plugin-specs\.mjs$)[^/]+\.(?:mjs|js|test\.mjs)$/.source,
  // Plugin governance scripts and unit tests (build-all/omnimux/app-restart stay routed to full)
  /^plugins\/scripts\/(?!build-all\.mjs$|omnimux\.mjs$|app-restart\.mjs$)[^/]+\.(?:mjs|js|sh|py|json)$/.source,
  /^plugins\/scripts\/lib\/git-changed-files\.mjs$/.source,
  // Plugin/package unit tests (never bundled into built lib/)
  /^plugins\/(?:plugins|packages)\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/.source,
].join('|'), 'u')
const FULL = Object.freeze({ lane: 'full', specs: Object.freeze([]) })

function hasPrefix(path, prefixes) {
  return prefixes.some(prefix => path.startsWith(prefix))
}

export function routeGoldenChanges(changedPaths, knownSpecs) {
  if (!Array.isArray(changedPaths) || changedPaths.length === 0) return FULL
  const validNames = knownSpecs.filter(spec => NAMED_SPEC.test(spec))
  const known = new Set(validNames.map(spec => `${GOLDEN_DIRECTORY}/${spec}`))
  const coreSpecs = validNames
    .filter(spec => !BOTS_PARITY_SPEC_RE.test(spec))
    .map(spec => `e2e/golden/${spec}`)
  const selected = new Set()
  let needsCore = false

  for (const path of changedPaths) {
    if (NON_E2E_INPUT_PATH.test(path)) continue
    if (FULL_SUITE_EXACT.has(path) || hasPrefix(path, FULL_SUITE_PREFIXES)) return FULL
    if (Object.hasOwn(BOTS_FLOW_TO_SPECS, path)) {
      for (const specName of BOTS_FLOW_TO_SPECS[path]) {
        const specPath = `${GOLDEN_DIRECTORY}/${specName}`
        if (!known.has(specPath)) return FULL
        selected.add(`e2e/golden/${specName}`)
      }
      continue
    }
    if (known.has(path)) {
      selected.add(path.slice(DESKTOP_WORKSPACE.length))
      continue
    }
    if (CORE_DESKTOP_EXACT.has(path) || hasPrefix(path, CORE_DESKTOP_PREFIXES)) {
      needsCore = true
      continue
    }
    return FULL
  }

  if (needsCore) {
    if (coreSpecs.length === 0) return FULL
    for (const spec of coreSpecs) selected.add(spec)
  }
  if (selected.size === 0) return { lane: 'skip', specs: [] }
  if (needsCore && selected.size === validNames.length) return FULL
  return { lane: 'specs', specs: [...selected].sort() }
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
