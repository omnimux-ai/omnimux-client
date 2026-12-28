#!/usr/bin/env node
/**
 * scripts/ci-scope.mjs
 *
 * Fail-closed path-based CI scope classifier for omnimux-client.
 * Emits independent boolean flags (`plugins_build`, `workspace_meta`,
 * `desktop_app`, `script_regressions`, `any_plugin_shard`), a non-empty JSON
 * matrix array (`plugin_shards`, using `["__skip__"]` when no shard runs), and
 * a compact `reason` string.
 *
 * Any unrecognized path, missing/invalid commit, empty diff, unknown plugin
 * directory, or non-PR/merge_group event enables all scopes so required checks
 * never skip unsafely.
 */

import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FULL_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

export const ALL_SHARDS = Object.freeze(['hub', 'workflow', 'market-inspiration', 'rest'])
export const SKIP_SHARD_SENTINEL = '__skip__'

const FULL_SUITE_EXACT = new Set([
  '.github/workflows/ci.yml',
  '.github/workflows/quality-gate.yml',
  'scripts/ci-scope.mjs',
  'scripts/ci-scope.test.mjs',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package.json',
  'plugins/package.json',
  'dsh-version.json',
  'PROVENANCE.json',
  '.gitleaks.toml',
  'scripts/prepare-local-plugins.mjs',
  'scripts/verify-plugin-builds.mjs',
  'scripts/desktop-plugin-specs.mjs',
  'scripts/verify-app-local-plugins.mjs',
  'plugins/scripts/build-all.mjs',
  'plugins/scripts/quality-gate-plan.mjs',
  'plugins/scripts/quality-gate-plan.test.mjs',
  'plugins/scripts/run-workspace-tests.mjs',
  'plugins/scripts/run-workspace-tests.test.mjs',
])

const FULL_SUITE_PREFIXES = [
  'plugins/packages/',
  'plugins/scripts/test-fixtures/',
]

const CORE_RUNNER_RE = /^plugins\/scripts\/(?:run-workspace-tests|build-all|style-dom-probe|worktree-web-qa|quality-gate-plan|test-fixtures\/)/u

const DOCS_NON_CODE_EXACT = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'DESIGN.md',
  'LESSONS.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'LICENSE',
  'NOTICE',
  'CODE_OF_CONDUCT.md',
  'SECURITY.md',
  'PRIVACY.md',
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.github/dependabot.yml',
  '.github/pull_request_template.md',
  '.github/workflows/desktop-e2e.yml',
  '.github/workflows/desktop-packaged-smoke.yml',
  '.github/workflows/lessons-review-digest.yml',
  '.github/workflows/publish.yml',
  '.github/workflows/r2-publish.yml',
  '.github/workflows/release.yml',
  '.github/workflows/skill-kernel-sync-audit.yml',
])

const DOCS_NON_CODE_PREFIXES = [
  'docs/',
  'specs/',
  'app/docs/',
  'plugins/docs/',
  'ui-demo/',
  '.agents/',
  '.github/ISSUE_TEMPLATE/',
  '.github/PULL_REQUEST_TEMPLATE',
]

const ROOT_README_RE = /^README(?:\.[A-Za-z-]+)?\.md$/
const PLUGIN_ROOT_DOC_RE = /^plugins\/(?:README(?:\.[A-Za-z-]+)?|AGENTS|CLAUDE)\.md$/
const PER_PLUGIN_DOC_RE = /^plugins\/plugins\/[^/]+\/(?:(?:README(?:\.[A-Za-z-]+)?|AGENTS|CLAUDE)\.md|docs\/.+\.md)$/
const PLUGIN_BUILD_SCRIPT_RE = /^plugins\/scripts\/(?:build-|lib\/)/

const DESKTOP_CROSS_IMPACT_PLUGINS = new Set([
  'omnimux',
  'omnimux-bots',
  'omnimux-analytics',
  'omnimux-market',
  'omnimux-social',
])

const DESKTOP_CROSS_IMPACT_FILES = new Set([
  'plugins/scripts/dsw-token-allowlist.json',
  'plugins/scripts/dev-smoke.mjs',
  'plugins/scripts/dev-upgrade-lock.mjs',
])

export const PLUGIN_TO_SHARDS = Object.freeze({
  omnimux: Object.freeze(['hub', 'workflow', 'market-inspiration', 'rest']),
  'omnimux-analytics': Object.freeze(['rest']),
  'omnimux-assets': Object.freeze(['rest', 'market-inspiration', 'workflow', 'hub']),
  'omnimux-bots': Object.freeze(['rest', 'hub']),
  'omnimux-browser': Object.freeze(['rest', 'workflow']),
  'omnimux-clip': Object.freeze(['rest', 'market-inspiration']),
  'omnimux-influencer': Object.freeze(['rest']),
  'omnimux-inspiration': Object.freeze(['market-inspiration', 'hub', 'rest']),
  'omnimux-market': Object.freeze(['market-inspiration', 'hub', 'workflow']),
  'omnimux-products': Object.freeze(['rest']),
  'omnimux-social': Object.freeze(['rest', 'hub']),
  'omnimux-tiktok-selection': Object.freeze(['rest']),
  'omnimux-video': Object.freeze(['rest', 'workflow']),
  'omnimux-viewer': Object.freeze(['rest', 'hub', 'workflow']),
  'omnimux-workflow': Object.freeze(['workflow', 'rest']),
})

function normalizePath(rawPath) {
  let normalized = String(rawPath || '').trim().replaceAll('\\', '/')
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  return normalized
}

function hasPrefix(file, prefixes) {
  return prefixes.some((prefix) => file.startsWith(prefix))
}

function createEmptyResult() {
  return {
    plugins_build: false,
    workspace_meta: false,
    desktop_app: false,
    script_regressions: false,
    shards: new Set(),
    reasons: [],
  }
}

function enableAll(state, reason, addReason) {
  state.plugins_build = true
  state.workspace_meta = true
  state.desktop_app = true
  state.script_regressions = true
  for (const shard of ALL_SHARDS) state.shards.add(shard)
  addReason(reason)
}

function finalizeResult(state) {
  const orderedShards = ALL_SHARDS.filter((shard) => state.shards.has(shard))
  const anyPluginShard = orderedShards.length > 0
  return {
    plugins_build: state.plugins_build,
    workspace_meta: state.workspace_meta,
    desktop_app: state.desktop_app,
    script_regressions: state.script_regressions,
    any_plugin_shard: anyPluginShard,
    plugin_shards: anyPluginShard ? orderedShards : [SKIP_SHARD_SENTINEL],
    reasons: state.reasons,
  }
}

export function classifyChangedFiles(files) {
  const state = createEmptyResult()
  const seenReasons = new Set()
  const addReason = (tag) => {
    if (!seenReasons.has(tag)) {
      seenReasons.add(tag)
      state.reasons.push(tag)
    }
  }

  if (!Array.isArray(files) || files.length === 0) {
    enableAll(state, 'empty-diff', addReason)
    return finalizeResult(state)
  }

  for (const rawFile of files) {
    const file = normalizePath(rawFile)
    if (!file) {
      enableAll(state, 'empty-path', addReason)
      return finalizeResult(state)
    }

    if (
      FULL_SUITE_EXACT.has(file) ||
      hasPrefix(file, FULL_SUITE_PREFIXES) ||
      CORE_RUNNER_RE.test(file)
    ) {
      enableAll(state, `full:${file}`, addReason)
      continue
    }

    if (
      DOCS_NON_CODE_EXACT.has(file) ||
      hasPrefix(file, DOCS_NON_CODE_PREFIXES) ||
      ROOT_README_RE.test(file) ||
      PLUGIN_ROOT_DOC_RE.test(file)
    ) {
      state.workspace_meta = true
      addReason('docs-only')
      continue
    }

    if (PER_PLUGIN_DOC_RE.test(file)) {
      const pluginName = file.slice('plugins/plugins/'.length).split('/')[0]
      if (Object.hasOwn(PLUGIN_TO_SHARDS, pluginName)) {
        state.workspace_meta = true
        addReason('docs-only')
        continue
      }
      enableAll(state, `unknown-plugin:${pluginName || 'empty'}`, addReason)
      continue
    }

    if (file.startsWith('app/')) {
      state.desktop_app = true
      state.workspace_meta = true
      if (file.startsWith('app/scripts/') || file === 'app/config/plugin-tiers.json') {
        state.script_regressions = true
        addReason('app-scripts')
      } else {
        addReason('desktop-app')
      }
      continue
    }

    if (file.startsWith('scripts/') || file.startsWith('plugins/scripts/')) {
      state.workspace_meta = true
      state.script_regressions = true
      if (DESKTOP_CROSS_IMPACT_FILES.has(file)) {
        state.desktop_app = true
        addReason(`desktop-cross-script:${file}`)
      }
      if (PLUGIN_BUILD_SCRIPT_RE.test(file)) {
        state.plugins_build = true
        addReason('plugin-build-script')
      } else {
        addReason('scripts')
      }
      continue
    }

    if (file.startsWith('plugins/plugins/')) {
      const rest = file.slice('plugins/plugins/'.length)
      const sep = rest.indexOf('/')
      const pluginName = sep === -1 ? rest : rest.slice(0, sep)
      state.plugins_build = true
      state.workspace_meta = true

      if (!Object.hasOwn(PLUGIN_TO_SHARDS, pluginName)) {
        enableAll(state, `unknown-plugin:${pluginName || 'empty'}`, addReason)
        continue
      }

      if (file === `plugins/plugins/${pluginName}/package.json`) {
        state.desktop_app = true
        state.script_regressions = true
        addReason(`plugin-manifest:${pluginName}`)
      }
      if (DESKTOP_CROSS_IMPACT_PLUGINS.has(pluginName)) {
        state.desktop_app = true
        addReason(`desktop-cross:${pluginName}`)
      }
      for (const shard of PLUGIN_TO_SHARDS[pluginName]) {
        state.shards.add(shard)
      }
      addReason(`plugin:${pluginName}`)
      continue
    }

    enableAll(state, `unclassified:${file}`, addReason)
  }

  return finalizeResult(state)
}

function parseArgs(argv) {
  const options = {
    githubOutput: '',
    event: process.env.EVENT_NAME || process.env.GITHUB_EVENT_NAME || '',
    base: '',
    head: '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (argv[i + 1] === undefined) throw new Error(`missing value for ${arg}`)
      i += 1
      return argv[i]
    }
    if (arg === '--github-output') options.githubOutput = next()
    else if (arg === '--event') options.event = next()
    else if (arg === '--base') options.base = next()
    else if (arg === '--head') options.head = next()
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function ensureCommitAvailable(sha, run, cwd) {
  const check = run('git', ['cat-file', '-e', `${sha}^{commit}`], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (check.status === 0) return true
  const fetched = run('git', ['fetch', '--no-tags', '--depth=1', 'origin', sha], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  })
  if (fetched.status !== 0) return false
  return (
    run('git', ['cat-file', '-e', `${sha}^{commit}`], {
      cwd,
      encoding: 'utf8',
      timeout: 30_000,
    }).status === 0
  )
}

export function resolveCiScope(options = {}, deps = {}) {
  const run = deps.run || spawnSync
  const env = deps.env || process.env
  const cwd = options.cwd || deps.cwd || REPO_ROOT
  const event = options.event || env.EVENT_NAME || env.GITHUB_EVENT_NAME || ''

  const allTrue = (reason) => ({
    plugins_build: true,
    workspace_meta: true,
    desktop_app: true,
    script_regressions: true,
    any_plugin_shard: true,
    plugin_shards: [...ALL_SHARDS],
    reasons: [reason],
  })

  if (event !== 'pull_request') {
    return allTrue(`event:${event || 'unknown'}`)
  }

  const base = options.base || env.PR_BASE_SHA || env.QA_BASE || ''
  const head = options.head || env.PR_HEAD_SHA || env.QA_HEAD || env.GITHUB_SHA || ''

  if (!FULL_SHA.test(base) || !FULL_SHA.test(head)) {
    return allTrue('git-diff-unavailable')
  }
  if (base.toLowerCase() === head.toLowerCase()) {
    return allTrue('empty-diff')
  }
  if (!ensureCommitAvailable(base, run, cwd) || !ensureCommitAvailable(head, run, cwd)) {
    return allTrue('git-diff-unavailable')
  }

  const gitDiffOpts = {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  }
  let diff = run('git', ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`, '--'], gitDiffOpts)
  if (diff.error || diff.status !== 0) {
    diff = run('git', ['diff', '--name-only', '--no-renames', '-z', base, head, '--'], gitDiffOpts)
  }
  if (diff.error || diff.status !== 0) {
    return allTrue('git-diff-unavailable')
  }

  const files = String(diff.stdout || '')
    .split('\0')
    .map((line) => line.trim())
    .filter(Boolean)
  return classifyChangedFiles(files)
}

export function main(argv = process.argv.slice(2), deps = {}) {
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    process.stderr.write(`[ci-scope] ${error.message}\n`)
    return 2
  }
  const scope = resolveCiScope(options, deps)
  const reason = (scope.reasons.join(',') || 'none').replace(/[\r\n]+/g, ' ')
  const summary = {
    plugins_build: scope.plugins_build,
    workspace_meta: scope.workspace_meta,
    desktop_app: scope.desktop_app,
    script_regressions: scope.script_regressions,
    any_plugin_shard: scope.any_plugin_shard,
    plugin_shards: scope.plugin_shards,
    reason,
  }
  if (options.githubOutput) {
    const lines = [
      `plugins_build=${scope.plugins_build ? 'true' : 'false'}`,
      `workspace_meta=${scope.workspace_meta ? 'true' : 'false'}`,
      `desktop_app=${scope.desktop_app ? 'true' : 'false'}`,
      `script_regressions=${scope.script_regressions ? 'true' : 'false'}`,
      `any_plugin_shard=${scope.any_plugin_shard ? 'true' : 'false'}`,
      `plugin_shards=${JSON.stringify(scope.plugin_shards)}`,
      `reason=${reason}`,
    ]
    appendFileSync(options.githubOutput, `${lines.join('\n')}\n`, 'utf8')
  }
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  return 0
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = main()
}
