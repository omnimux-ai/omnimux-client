/**
 * `scripts/verify-dsh-declaration-range.mjs` 的回归测试（#3737）。
 *
 * 覆盖四种扫描面（inject / esbuild external / 依赖声明 / 源码导入）与可选的底座清单差集，
 * 并确认真实仓库当前为通过状态。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { collectFailures } from './verify-dsh-declaration-range.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REMOVED = '@deepseek-ai/dsh-client-runtime'
const BOTS_HOST = '0.3.0-alpha.1'
const BOTS_PEERS = {
  '@deepseek-ai/dsh-client-ui-primitives': BOTS_HOST,
  '@deepseek-ai/dsh-storage-domain': BOTS_HOST,
  '@deepseek-ai/dsh-tools': BOTS_HOST,
}

/** 造一个最小的“仓库”骨架；peer 与 inject 都合法，用来验证各扫描面能单独触发失败。 */
function fixture({ inject = [], devDependencies = {}, source = null, external = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-decl-'))
  const plugin = join(root, 'plugins', 'demo-plugin')
  mkdirSync(join(plugin, 'src'), { recursive: true })
  mkdirSync(join(plugin, 'scripts'), { recursive: true })
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({
    name: '@omnimux/demo-plugin',
    peerDependencies: { '@deepseek-ai/dsh-base': '>=0.1.5-rc.3 <0.3.0-0 || >=0.2.1-rc.3 <0.3.0-0' },
    devDependencies,
    dsh: { client: { inject, platform: 'web' } },
  }, null, 2))
  writeFileSync(join(plugin, 'scripts', 'build-client.mjs'),
    `export default { external: ['react'${external ? `, '${external}'` : ''}] }\n`)
  if (source) writeFileSync(join(plugin, 'src', 'index.ts'), source)
  return root
}

function withFixture(options, body) {
  const root = fixture(options)
  try {
    return body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('干净骨架不报失败', () => {
  withFixture({ inject: ['@deepseek-ai/dsh-client-ui-locale'] }, (root) => {
    const result = collectFailures(root)
    assert.deepEqual(result.failures, [])
    assert.equal(result.peersChecked, 1)
    assert.equal(result.injectChecked, 1)
  })
})

test('inject 指向已删包时失败', () => {
  withFixture({ inject: [REMOVED] }, (root) => {
    const { failures } = collectFailures(root)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /dsh\.client\.inject 仍指向/)
  })
})

test('devDependency 指向已删包时失败（#3737 补齐的扫描面）', () => {
  withFixture({ devDependencies: { [REMOVED]: '0.1.1-rc.2' } }, (root) => {
    const { failures } = collectFailures(root)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /devDependencies 仍指向/)
  })
})

test('源码类型导入指向已删包时失败（viewer 漏过去的那一类）', () => {
  withFixture({ source: `import type { ToolCallBlock } from '${REMOVED}/client'\n` }, (root) => {
    const { failures } = collectFailures(root)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /源码仍引用/)
  })
})

test('esbuild external 指向已删包时失败', () => {
  withFixture({ external: REMOVED }, (root) => {
    const { failures } = collectFailures(root)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /esbuild external 仍包含/)
  })
})

test('底座清单缺该引用名时失败；设置清单后生效', () => {
  withFixture({ inject: ['@deepseek-ai/dsh-client-ui-locale'] }, (root) => {
    const manifestPath = join(root, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify({ packages: [{ name: '@deepseek-ai/dsh-base' }, { name: '@deepseek-ai/dsh-client-ui-chat' }] }))
    const missing = collectFailures(root, { manifestPath })
    assert.equal(missing.manifestStatus, 'checked')
    assert.equal(missing.failures.length, 1)
    assert.match(missing.failures[0], /不在底座清单/)

    writeFileSync(manifestPath, JSON.stringify({ packages: [{ name: '@deepseek-ai/dsh-base' }, { name: '@deepseek-ai/dsh-client-ui-locale' }] }))
    const ok = collectFailures(root, { manifestPath })
    assert.deepEqual(ok.failures, [])
    assert.deepEqual(ok.manifestMissing, [])

    const skipped = collectFailures(root, { manifestPath: join(root, 'absent.json') })
    assert.equal(skipped.manifestStatus, 'missing')
    assert.equal(skipped.failures.length, 1)
    assert.match(skipped.failures[0], /底座清单缺失/)
  })
})

function pinnedHostFixture(t, { beta = ['omnimux-bots'], alpha = [], preview = [] } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-decl-pinned-bots-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const pluginsRoot = join(repo, 'plugins')
  const desktop = join(repo, 'app', 'dsh-desktop-next')
  const config = join(repo, 'app', 'config')
  mkdirSync(desktop, { recursive: true })
  mkdirSync(config, { recursive: true })
  writeFileSync(join(repo, 'dsh-version.json'), JSON.stringify({ dsh: { runtimePackageVersion: BOTS_HOST } }))
  writeFileSync(join(desktop, 'package.json'), JSON.stringify({
    dependencies: { '@deepseek-ai/cordis': '4.2.0-alpha.4', '@deepseek-ai/schemastery': '3.20.0-alpha.4', react: '19.3.1', 'react-dom': '19.3.1' },
  }))
  writeFileSync(join(config, 'plugin-tiers.json'), JSON.stringify({
    tiers: { infrastructure: [], preview, beta, alpha, retired: [] },
  }))

  function writePlugin(name, peerDependencies, { engines, listedByDefault, isPrivate = true } = {}) {
    const plugin = join(pluginsRoot, 'plugins', name)
    mkdirSync(plugin, { recursive: true })
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name,
      version: '0.1.0',
      ...(isPrivate === undefined ? {} : { private: isPrivate }),
      peerDependencies,
      engines,
      dsh: {
        bundle: {
          patch: './cordis.patch.yml',
          ...(listedByDefault === undefined ? {} : { listedByDefault }),
        },
        client: { inject: ['@deepseek-ai/dsh-client-ui-primitives'], platform: 'web' },
      },
    }))
  }

  return { pluginsRoot, writePlugin }
}

test('Bots 内测只声明当前桌面宿主的精确 peer 时通过', (t) => {
  const { pluginsRoot, writePlugin } = pinnedHostFixture(t)
  writePlugin('omnimux-bots', BOTS_PEERS)
  const result = collectFailures(pluginsRoot)
  assert.deepEqual(result.failures, [])
  assert.equal(result.peersChecked, 3)
  assert.equal(result.pinnedBotsPeers, 3)

  const alphaOnly = pinnedHostFixture(t, { beta: [], alpha: ['omnimux-bots'] })
  alphaOnly.writePlugin('omnimux-bots', BOTS_PEERS)
  const alphaResult = collectFailures(alphaOnly.pluginsRoot)
  assert.deepEqual(alphaResult.failures, [])
  assert.equal(alphaResult.peersChecked, 3)
  assert.equal(alphaResult.pinnedBotsPeers, 3)
})

test('其他 Beta、Preview 和 Bots 的其他 peer 仍须兼容旧宿主', (t) => {
  const { pluginsRoot, writePlugin } = pinnedHostFixture(t, {
    beta: ['omnimux-bots', 'omnimux-beta-fixture'], preview: ['omnimux-preview-fixture'],
  })
  writePlugin('omnimux-bots', { ...BOTS_PEERS, '@deepseek-ai/dsh-base': BOTS_HOST })
  writePlugin('omnimux-beta-fixture', { '@deepseek-ai/dsh-tools': BOTS_HOST })
  writePlugin('omnimux-preview-fixture', { '@deepseek-ai/dsh-tools': BOTS_HOST })
  const { failures } = collectFailures(pluginsRoot)
  assert.equal(failures.length, 3)
  assert.ok(failures.some(failure => /^plugins\/omnimux-bots\/package\.json peerDependencies @deepseek-ai\/dsh-base .+ 收窄了旧世代/.test(failure)))
  assert.ok(failures.some(failure => /^plugins\/omnimux-beta-fixture\/package\.json peerDependencies @deepseek-ai\/dsh-tools .+ 收窄了旧世代/.test(failure)))
  assert.ok(failures.some(failure => /^plugins\/omnimux-preview-fixture\/package\.json peerDependencies @deepseek-ai\/dsh-tools .+ 收窄了旧世代/.test(failure)))
})

test('Bots 的精确 peer 必须等于当前桌面宿主版本', (t) => {
  const { pluginsRoot, writePlugin } = pinnedHostFixture(t)
  writePlugin('omnimux-bots', { ...BOTS_PEERS, '@deepseek-ai/dsh-tools': '0.3.0-alpha.0' })
  const { failures, pinnedBotsPeers } = collectFailures(pluginsRoot)
  assert.equal(pinnedBotsPeers, 2)
  assert.equal(failures.length, 2)
  assert.match(failures[0], /dsh-tools 0\.3\.0-alpha\.0 不满足新宿主 0\.3\.0-alpha\.1/)
  assert.match(failures[1], /dsh-tools 0\.3\.0-alpha\.0 收窄了旧世代/)

  writePlugin('omnimux-bots', { ...BOTS_PEERS, '@deepseek-ai/dsh-tools': '^0.3.0-alpha.1' })
  const inexact = collectFailures(pluginsRoot)
  assert.equal(inexact.pinnedBotsPeers, 2)
  assert.equal(inexact.failures.length, 1)
  assert.match(inexact.failures[0], /dsh-tools \^0\.3\.0-alpha\.1 收窄了旧世代/)
})

test('Bots 开放公开、离开 Beta 或放宽宿主声明时保留旧世代检查', (t) => {
  const { pluginsRoot, writePlugin } = pinnedHostFixture(t, { beta: [], preview: ['omnimux-bots'] })
  writePlugin('omnimux-bots', BOTS_PEERS)
  const promoted = collectFailures(pluginsRoot)
  assert.equal(promoted.pinnedBotsPeers, 0)
  assert.equal(promoted.failures.length, 3)
  assert.ok(promoted.failures.every(failure => failure.includes('收窄了旧世代')))

  const betaFixture = pinnedHostFixture(t)
  betaFixture.writePlugin('omnimux-bots', BOTS_PEERS, { engines: { dsh: '>=0.1.0' } })
  const engineOverride = collectFailures(betaFixture.pluginsRoot)
  assert.equal(engineOverride.pinnedBotsPeers, 0)
  assert.equal(engineOverride.failures.length, 3)
  assert.ok(engineOverride.failures.every(failure => failure.includes('收窄了旧世代')))

  betaFixture.writePlugin('omnimux-bots', BOTS_PEERS, { isPrivate: false })
  const publicPackage = collectFailures(betaFixture.pluginsRoot)
  assert.equal(publicPackage.pinnedBotsPeers, 0)
  assert.equal(publicPackage.failures.length, 3)
  assert.ok(publicPackage.failures.every(failure => failure.includes('收窄了旧世代')))
})

test('仓库清单提交与当前 pin 不一致时失败', (t) => {
  const { pluginsRoot, writePlugin } = pinnedHostFixture(t)
  writePlugin('omnimux-bots', BOTS_PEERS)
  const repo = dirname(pluginsRoot)
  const commit = 'a'.repeat(40)
  const runtimeSource = 'vendor/dsh-runtime/manifest.json'
  writeFileSync(join(repo, 'dsh-version.json'), JSON.stringify({
    dsh: { sourceVersion: BOTS_HOST, runtimePackageVersion: BOTS_HOST, runtimeSource, commit },
  }))
  const manifestPath = join(repo, 'app', runtimeSource)
  mkdirSync(dirname(manifestPath), { recursive: true })
  const packages = Object.keys(BOTS_PEERS).map(name => ({ name }))
  writeFileSync(manifestPath, JSON.stringify({ version: BOTS_HOST, commit: 'b'.repeat(40), packages }))
  const wrong = collectFailures(pluginsRoot)
  assert.equal(wrong.manifestStatus, 'invalid')
  assert.equal(wrong.failures.length, 1)
  assert.match(wrong.failures[0], /底座清单 .* 无效：commit/)
  writeFileSync(manifestPath, JSON.stringify({ version: BOTS_HOST, commit, packages }))
  const pinned = collectFailures(pluginsRoot)
  assert.equal(pinned.manifestStatus, 'checked')
  assert.deepEqual(pinned.failures, [])
})

test('同一插件安装宿主库或只声明 React 18 时失败', (t) => {
  const { pluginsRoot, writePlugin } = pinnedHostFixture(t)
  writePlugin('omnimux-bots', { ...BOTS_PEERS, react: '^18.3.1' })
  const browser = join(pluginsRoot, 'plugins', 'browser')
  mkdirSync(browser, { recursive: true })
  writeFileSync(join(browser, 'package.json'), JSON.stringify({
    name: 'browser',
    optionalDependencies: { '@deepseek-ai/schemastery': '3.20.0-alpha.4' },
  }))
  const { failures } = collectFailures(pluginsRoot)
  assert.equal(failures.length, 2)
  assert.ok(failures.some(failure => failure.includes('peerDependencies react ^18.3.1 不满足新宿主 19.3.1')))
  assert.ok(failures.some(failure => failure.includes('optionalDependencies 直接安装宿主包 @deepseek-ai/schemastery')))
})

test('真实仓库当前通过（无已删包残留、peer 容纳新宿主）', () => {
  const result = collectFailures(repoRoot)
  assert.deepEqual(result.failures, [])
  assert.equal(result.manifestStatus, 'checked')
  assert.ok(result.manifestChecked > 0)
  // [client-port] The client ships 12 plugin packages; 10 declare dsh.client.inject.
  // The legacy single-repo threshold was >10 over the full 21-package monorepo.
  assert.ok(result.injectChecked >= 10, `injectChecked=${result.injectChecked}`)
})
