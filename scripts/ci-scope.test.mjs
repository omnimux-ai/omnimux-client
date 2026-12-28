import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SHARD_NAMES } from '../plugins/scripts/run-workspace-tests.mjs'
import {
  ALL_SHARDS,
  PLUGIN_TO_SHARDS,
  SKIP_SHARD_SENTINEL,
  classifyChangedFiles,
  resolveCiScope,
} from './ci-scope.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

test('routes pure omnimux-workflow source change to workflow and rest shards', () => {
  const scope = classifyChangedFiles(['plugins/plugins/omnimux-workflow/src/client/index.js'])
  assert.equal(scope.plugins_build, true)
  assert.equal(scope.workspace_meta, true)
  assert.equal(scope.desktop_app, false)
  assert.equal(scope.script_regressions, false)
  assert.equal(scope.any_plugin_shard, true)
  assert.deepEqual(scope.plugin_shards, ['workflow', 'rest'])
})

test('adds desktop_app and script_regressions when a plugin package.json changes', () => {
  const scope = classifyChangedFiles(['plugins/plugins/omnimux-workflow/package.json'])
  assert.equal(scope.plugins_build, true)
  assert.equal(scope.workspace_meta, true)
  assert.equal(scope.desktop_app, true)
  assert.equal(scope.script_regressions, true)
  assert.equal(scope.any_plugin_shard, true)
  assert.deepEqual(scope.plugin_shards, ['workflow', 'rest'])
})

test('expands cross-plugin dependencies and desktop-coupled plugins conservatively', () => {
  const hub = classifyChangedFiles(['plugins/plugins/omnimux/src/index.js'])
  assert.equal(hub.desktop_app, true)
  assert.deepEqual(hub.plugin_shards, [...ALL_SHARDS])

  const market = classifyChangedFiles(['plugins/plugins/omnimux-market/src/index.js'])
  assert.equal(market.desktop_app, true)
  assert.deepEqual(market.plugin_shards, ['hub', 'workflow', 'market-inspiration'])

  const inspiration = classifyChangedFiles(['plugins/plugins/omnimux-inspiration/src/index.js'])
  assert.equal(inspiration.desktop_app, false)
  assert.deepEqual(inspiration.plugin_shards, ['hub', 'market-inspiration', 'rest'])

  const assets = classifyChangedFiles(['plugins/plugins/omnimux-assets/src/index.js'])
  assert.equal(assets.desktop_app, false)
  assert.deepEqual(assets.plugin_shards, ['hub', 'workflow', 'market-inspiration', 'rest'])

  const clip = classifyChangedFiles(['plugins/plugins/omnimux-clip/src/index.js'])
  assert.equal(clip.desktop_app, false)
  assert.deepEqual(clip.plugin_shards, ['market-inspiration', 'rest'])

  const clipSkill = classifyChangedFiles(['plugins/plugins/omnimux-clip/skills/clip-motion-code/SKILL.md'])
  assert.equal(clipSkill.plugins_build, true)
  assert.deepEqual(clipSkill.plugin_shards, ['market-inspiration', 'rest'])

  const social = classifyChangedFiles(['plugins/plugins/omnimux-social/src/engine/mcp-bridge.js'])
  assert.equal(social.desktop_app, true)
  assert.deepEqual(social.plugin_shards, ['hub', 'rest'])

  for (const file of [
    'plugins/scripts/dsw-token-allowlist.json',
    'plugins/scripts/dev-smoke.mjs',
    'plugins/scripts/dev-upgrade-lock.mjs',
  ]) {
    const scope = classifyChangedFiles([file])
    assert.equal(scope.desktop_app, true, file)
    assert.equal(scope.script_regressions, true, file)
    assert.equal(scope.workspace_meta, true, file)
  }
})

test('routes app-only, script-only, and docs-only diffs narrowly with non-empty matrix sentinel', () => {
  const appScope = classifyChangedFiles(['app/dsh-desktop-next/src/main/index.ts'])
  assert.equal(appScope.desktop_app, true)
  assert.equal(appScope.workspace_meta, true)
  assert.equal(appScope.plugins_build, false)
  assert.equal(appScope.script_regressions, false)
  assert.equal(appScope.any_plugin_shard, false)
  assert.deepEqual(appScope.plugin_shards, [SKIP_SHARD_SENTINEL])

  const scriptScope = classifyChangedFiles(['plugins/scripts/pr-wait.mjs'])
  assert.equal(scriptScope.workspace_meta, true)
  assert.equal(scriptScope.script_regressions, true)
  assert.equal(scriptScope.plugins_build, false)
  assert.equal(scriptScope.desktop_app, false)
  assert.equal(scriptScope.any_plugin_shard, false)
  assert.deepEqual(scriptScope.plugin_shards, [SKIP_SHARD_SENTINEL])

  const buildScriptScope = classifyChangedFiles(['plugins/scripts/build-agent-presets.mjs'])
  assert.equal(buildScriptScope.plugins_build, true)
  assert.equal(buildScriptScope.script_regressions, true)

  for (const file of ['app/scripts/desktop-e2e-plan.mjs', 'app/config/plugin-tiers.json']) {
    const appScriptScope = classifyChangedFiles([file])
    assert.equal(appScriptScope.desktop_app, true, file)
    assert.equal(appScriptScope.workspace_meta, true, file)
    assert.equal(appScriptScope.script_regressions, true, file)
    assert.equal(appScriptScope.plugins_build, false, file)
    assert.equal(appScriptScope.any_plugin_shard, false, file)
  }

  const docsScope = classifyChangedFiles([
    'README.md',
    'specs/example.spec.md',
    'app/docs/desktop-acceptance.md',
    'plugins/plugins/omnimux/README.md',
    'plugins/plugins/omnimux/docs/guide.md',
    '.github/workflows/release.yml',
  ])
  assert.equal(docsScope.workspace_meta, true)
  assert.equal(docsScope.plugins_build, false)
  assert.equal(docsScope.desktop_app, false)
  assert.equal(docsScope.script_regressions, false)
  assert.equal(docsScope.any_plugin_shard, false)
  assert.deepEqual(docsScope.plugin_shards, [SKIP_SHARD_SENTINEL])
})

test('does not classify plugin skills or catalog files as docs-only', () => {
  const skill = classifyChangedFiles(['plugins/plugins/omnimux-workflow/skills/demo/SKILL.md'])
  assert.equal(skill.plugins_build, true)
  assert.equal(skill.any_plugin_shard, true)
  assert.deepEqual(skill.plugin_shards, ['workflow', 'rest'])
})

test('fails closed to all scopes on full-suite triggers, unknown paths, unknown plugins, empty diffs, and non-PR events', () => {
  const cases = [
    classifyChangedFiles(['plugins/packages/dsh-ui-kit/src/index.ts']),
    classifyChangedFiles(['.github/workflows/ci.yml']),
    classifyChangedFiles(['.github/workflows/quality-gate.yml']),
    classifyChangedFiles(['pnpm-lock.yaml']),
    classifyChangedFiles(['scripts/ci-scope.mjs']),
    classifyChangedFiles(['scripts/verify-app-local-plugins.mjs']),
    classifyChangedFiles(['plugins/scripts/quality-gate-plan.mjs']),
    classifyChangedFiles(['plugins/scripts/style-dom-probe.test.mjs']),
    classifyChangedFiles(['plugins/scripts/worktree-web-qa.mjs']),
    classifyChangedFiles(['plugins/plugins/omnimux-future-unknown/src/index.js']),
    classifyChangedFiles(['plugins/plugins/omnimux-future-unknown/README.md']),
    classifyChangedFiles(['unexpected-root-file.txt']),
    classifyChangedFiles([]),
    resolveCiScope({ event: 'merge_group', base: SHA_A, head: SHA_B }),
    resolveCiScope({ event: 'workflow_dispatch' }),
    resolveCiScope({ event: 'pull_request', base: 'bad', head: SHA_B }),
    resolveCiScope({ event: 'pull_request', base: SHA_A, head: SHA_A }),
    resolveCiScope(
      { event: 'pull_request', base: SHA_A, head: SHA_B },
      { run: () => ({ status: 1, stdout: '' }) },
    ),
  ]
  for (const scope of cases) {
    assert.equal(scope.plugins_build, true)
    assert.equal(scope.workspace_meta, true)
    assert.equal(scope.desktop_app, true)
    assert.equal(scope.script_regressions, true)
    assert.equal(scope.any_plugin_shard, true)
    assert.deepEqual(scope.plugin_shards, [...ALL_SHARDS])
  }
})

test('parses NUL-delimited git diff output and keeps ALL_SHARDS aligned with SHARD_NAMES', () => {
  assert.deepEqual([...ALL_SHARDS], [...SHARD_NAMES])
  const scope = resolveCiScope(
    { event: 'pull_request', base: SHA_A, head: SHA_B },
    {
      run: (cmd, args) => {
        if (cmd === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '' }
        if (cmd === 'git' && args[0] === 'diff' && args.includes('-z')) {
          return { status: 0, stdout: 'plugins/plugins/omnimux-products/src/index.js\0' }
        }
        return { status: 1, stdout: '' }
      },
    },
  )
  assert.equal(scope.plugins_build, true)
  assert.equal(scope.workspace_meta, true)
  assert.equal(scope.desktop_app, false)
  assert.equal(scope.script_regressions, false)
  assert.equal(scope.any_plugin_shard, true)
  assert.deepEqual(scope.plugin_shards, ['rest'])
})

test('every plugin directory under plugins/plugins is registered in PLUGIN_TO_SHARDS', () => {
  const dirs = readdirSync(join(REPO_ROOT, 'plugins/plugins'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(REPO_ROOT, 'plugins/plugins', entry.name, 'package.json')))
    .map((entry) => entry.name)
    .sort()
  const missing = dirs.filter((name) => !Object.hasOwn(PLUGIN_TO_SHARDS, name))
  assert.deepEqual(missing, [], `unregistered plugin directories in ci-scope.mjs: ${missing.join(', ')}`)
})
