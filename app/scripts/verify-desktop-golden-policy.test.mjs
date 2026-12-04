import assert from 'node:assert/strict'
import { test } from 'node:test'
import { goldenPolicyErrors } from './verify-desktop-golden-policy.mjs'

const config = `import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: { include: ['e2e/golden/**/*.spec.ts'], retry: 0, allowOnly: false, passWithNoTests: false, fileParallelism: false },
})`
const harness = `import { _electron } from 'playwright'
import { RETIRED_LEGACY_BUNDLES, SUPPORTED_LEGACY_BUNDLES } from './legacy-profile-fixture.ts'
export async function launchGoldenElectron(sandbox, options) {
  const historicalUpgrade = options.profileMode === 'historical-upgrade'
  if (historicalUpgrade) assertHistoricalProfile(sandbox, 'before')
  const app = await _electron.launch({ executablePath, args: [mainEntry], env })
  await app.evaluate(({ shell }) => {
    Object.defineProperty(shell, 'openExternal', { value: url => captured.push(url) })
  })
  try {
    if (historicalUpgrade) assertHistoricalProfile(sandbox, 'after')
    else await assertAllProductBundlesPresent()
  } catch (error) {
    await app.close()
    throw error
  }
  return { app }
}`
const spec = 'golden/01-fresh-onboarding-login.spec.ts'
const launcher = 'support/electron-harness.ts'

function errorsFor(options = {}) {
  return goldenPolicyErrors({
    config,
    appCommand: 'yarn workspace dsh-desktop-next e2e:golden',
    workspaceCommand: 'vitest run -c e2e/vitest.golden.config.ts',
    sources: new Map([[launcher, harness]]),
    ...options,
  })
}

test('accepts real Electron, separate loopback gateway and readonly renderer observations', () => {
  const sources = new Map([
    [launcher, harness],
    [spec, `test('captures a genuine system URL', async () => {
      const gateway = await startScriptedGateway()
      const session = await launchGoldenElectron(sandbox, { gatewayBaseUrl: gateway.baseUrl })
      await session.page.evaluate(() => window.desktopNext.state())
      await session.waitForOpenedExternalUrl(url => url.startsWith(gateway.baseUrl))
    })`],
    ['support/bots-m1-flow.ts', `function enableBundleInProfileManifest() {
      const bundles = [...profile.bundles]
      if (!bundles.includes(bundleName)) bundles.push(bundleName)
      profile.bundles = bundles
    }`],
  ])
  assert.deepEqual(errorsFor({ sources }), [])
})

test('rejects retry, empty-run or selection overrides in config, commands and cases', () => {
  for (const text of [
    config.replace('retry: 0', 'retry: 1'),
    config.replace('retry: 0', "retry: Number(process.env.GOLDEN_RETRY)"),
    config.replace('fileParallelism: false', 'fileParallelism: false, ...extra'),
  ]) assert.match(errorsFor({ config: text }).join('\n'), /retry/)
  assert.match(errorsFor({ config: config.replace('passWithNoTests: false', 'passWithNoTests: true') }).join('\n'), /passWithNoTests/)
  assert.match(errorsFor({ config: config.replace('e2e/golden/**/*.spec.ts', 'tests/**/*.spec.ts') }).join('\n'), /Golden test discovery/)
  assert.match(errorsFor({ workspaceCommand: 'vitest run --retry 1' }).join('\n'), /option overrides/)
  for (const code of [
    "test.skip('example', () => {})",
    "test.only('example', () => {})",
    "test('example', { retry: 1 }, () => {})",
    "test('example', { skip: true }, () => {})",
  ]) assert.match(errorsFor({ sources: new Map([[launcher, harness], [spec, code]]) }).join('\n'), /cases must/)
})

test('rejects selection methods on conditional, aliased and extracted Vitest registrations', () => {
  for (const source of [
    "test.skipIf(true)('skipped case', () => {})",
    "it.runIf(false)('disabled case', () => {})",
    "describe.concurrent['skipIf'](true)('disabled suite', () => {})",
    "import { test as scenario } from 'vitest'; scenario.skip('alias', () => {})",
    "import * as vt from 'vitest'; vt.it.runIf(false)('namespace', () => {})",
    "import * as vt from 'vitest'; const { test: scenario } = vt; scenario.skip('alias', () => {})",
    "const scenario = it; scenario.skip('registration alias', () => {})",
    "const omit = test.skip; omit('method alias', () => {})",
    "const { skip: omit } = test; omit('destructured method alias', () => {})",
    "test[condition ? 'skip' : 'only']('dynamic case', () => {})",
    "it.fails('inverted outcome', () => {})",
    "it('hidden option', { ...selection }, () => {})",
  ]) {
    const sources = new Map([[launcher, harness], [spec, source]])
    assert.match(errorsFor({ sources }).join('\n'), /cases must/, source)
  }

  const sources = new Map([[launcher, harness], [spec, `
    import { it as scenario } from 'vitest'
    const register = scenario
    const reporter = { skip: () => undefined }
    register('skip is ordinary text here', { timeout: 2_000 }, () => reporter.skip())
  `]])
  assert.deepEqual(errorsFor({ sources }), [])
})

test('requires inspectable case options without rejecting valid callback overloads', () => {
  for (const source of [
    "const skip = true; const fn = () => {}; it('Desktop', { skip }, fn)",
    "const opts = { skip: true }; const fn = () => {}; it('Desktop', opts, fn)",
    "function callback() {}; const opts = { skip: true }; it('Desktop', opts, callback)",
    "const opts = { skip: true }; it('Desktop', opts)",
    "const retry = 2; test('Desktop', { retry }, () => {})",
    "it('Desktop', { get skip() { return true } }, () => {})",
    "it('Desktop', { ...options }, () => {})",
    "it('Desktop', { ['skip']: true }, () => {})",
  ]) {
    const sources = new Map([[launcher, harness], [spec, source]])
    assert.match(errorsFor({ sources }).join('\n'), /cases must/, source)
  }

  for (const source of [
    "it('Desktop', async () => /expected/.test('expected'))",
    "it('Desktop', function callback() {})",
    "it('Desktop', () => {}, 90_000)",
    "it('Desktop', { timeout: 90_000, retry: 0, skip: false }, async () => {})",
    "function callback() {}; describe('Desktop', {}, callback)",
    "const callback = async () => {}; test('Desktop', callback, 90_000)",
  ]) {
    const sources = new Map([[launcher, harness], [spec, source]])
    assert.deepEqual(errorsFor({ sources }), [], source)
  }
})

test('keeps all Golden runtime cases discoverable without configured filters', () => {
  for (const [key, value] of [
    ['exclude', "['e2e/golden/**/legacy-profile-upgrade.spec.ts']"],
    ['testNamePattern', "'one case'"],
    ['projects', "['./separate.config.ts']"],
    ['shard', "'1/2'"],
    ['changed', 'true'],
    ['related', "['a-file.ts']"],
    ['tagsFilter', "['smoke']"],
    ['typecheck', '{ enabled: true, only: true }'],
    ['standalone', 'true'],
    ['listTags', 'true'],
    ['mergeReports', "'reports'"],
  ]) {
    const changed = config.replace('test: {', `test: { ${key}: ${value},`)
    assert.match(errorsFor({ config: changed }).join('\n'), new RegExp(`${key} must not select`))
  }
  for (const changed of [
    config.replace('test: {', 'test: { ...filter,'),
    config.replace('test: {', 'test: { [key]: value,'),
    config.replace('defineConfig({', 'defineConfig({ ...filter,'),
  ]) {
    assert.match(errorsFor({ config: changed }).join('\n'), /literal options/)
  }
})

test('allows only declared Golden configuration options and preserves runtime failures', () => {
  const ignoredErrors = config.replace('test: {', 'test: { dangerouslyIgnoreUnhandledErrors: true,')
  assert.match(errorsFor({ config: ignoredErrors }).join('\n'), /dangerouslyIgnoreUnhandledErrors.*suppress runtime failures/)
  const rootPlugin = config.replace('defineConfig({', `defineConfig({
    plugins: [{ name: 'change-runner', config() { return { test: { dangerouslyIgnoreUnhandledErrors: true } } } }],`)
  assert.match(errorsFor({ config: rootPlugin }).join('\n'), /plugins is outside the Golden root config allowlist/)

  for (const opaque of [
    config.replace('defineConfig({', 'defineConfig({ ...extra,'),
    config.replace('test: {', 'test: { ...extra,'),
    config.replace("from 'vitest/config'", "from './wrapper.ts'"),
    config.replace('export default', "import './extra.ts'; export default"),
  ]) assert.match(errorsFor({ config: opaque }).join('\n'), /Vitest defineConfig with unique literal options/)

  const timing = config.replace('test: {', 'test: { testTimeout: 90_000, hookTimeout: 60_000, maxConcurrency: 1,')
  assert.deepEqual(errorsFor({ config: timing }), [])
  assert.match(errorsFor({ config: timing.replace('testTimeout: 90_000', 'testTimeout: configureTimeout()') }).join('\n'),
    /testTimeout.*numeric literal/)
})

test('detects bridge fakes and removal of the product bundle contract', () => {
  for (const code of [
    'await page.addInitScript(() => {})',
    "await context.exposeFunction('fakeNative', () => {})",
    'window.desktopNext = { state: () => ({}) }',
    'Object.assign(globalThis, { dshDesktopBoot: {} })',
    "Object.defineProperty(window['desktopNext'], 'state', { value: () => ({}) })",
    "vi.mock('playwright')",
  ]) assert.match(errorsFor({ sources: new Map([[launcher, harness], [spec, code]]) }).join('\n'), /renderer injection|preload bridges|real desktop/)
  for (const code of ['profile.bundles = []', "profile.bundles.splice(0, 1)", 'OMNIMUX_PRODUCT_BUNDLES.length = 0']) {
    assert.match(errorsFor({ sources: new Map([[launcher, harness], [spec, code]]) }).join('\n'), /full product bundle set/)
  }
  for (const changed of [
    harness.replace('await assertAllProductBundlesPresent()', 'await noop()'),
    harness.replace("assertHistoricalProfile(sandbox, 'before')", "prepareLegacyProfile(sandbox)"),
    harness.replace("assertHistoricalProfile(sandbox, 'after')", "await noop()"),
    harness.replace("from 'playwright'", "from './fixture.js'"),
  ]) assert.match(errorsFor({ sources: new Map([[launcher, changed]]) }).join('\n'), /real Electron launcher/)
})


test('historical upgrade mode is a literal option reserved for the real legacy spec launch', () => {
  const historical = 'golden/legacy-profile-upgrade.spec.ts'
  const direct = "await launchGoldenElectron(sandbox, { profileMode: 'historical-upgrade' })"
  assert.deepEqual(errorsFor({ sources: new Map([[launcher, harness], [historical, direct]]) }), [])
  for (const [file, source] of [
    [spec, direct],
    [historical, "const opts = { profileMode: 'historical-upgrade' }; await launchGoldenElectron(sandbox, opts)"],
    [historical, "await launchGoldenElectron(sandbox, { profileMode: experiment })"],
    [historical, "await launchGoldenElectron(sandbox, {})"],
    [spec, "await launchGoldenElectron(sandbox, { ...options })"],
    [spec, "await launchGoldenElectron(sandbox, { [selectedOption]: value })"],
  ]) {
    const errors = errorsFor({ sources: new Map([[launcher, harness], [file, source]]) })
    assert.match(errors.join('\n'), /historical|inline object/, source)
  }
})
