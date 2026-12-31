import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, it } from 'node:test'
import {
  devOnlyPlugins,
  marketablePlugins,
  preinstalledPlugins,
  readPluginTiers,
  tierOf,
  verifyPluginTierAlignment,
  withheldPlugins,
} from './plugin-tiers.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Write one tier file and return its path. */
function tierFile(tiers) {
  const root = mkdtempSync(join(tmpdir(), 'plugin-tiers-'))
  roots.push(root)
  const path = join(root, 'plugin-tiers.json')
  writeFileSync(path, `${JSON.stringify({ tiers }, null, 2)}\n`)
  return path
}

describe('plugin release tiers', () => {
  it('keeps dsh-better-sidebar retired rather than preinstalled or marketable', () => {
    const tiers = readPluginTiers()

    assert.equal(tiers.infrastructure.includes('dsh-better-sidebar'), false)
    assert.ok(tiers.retired.includes('dsh-better-sidebar'))
    assert.ok(!tiers.preview.includes('dsh-better-sidebar'))
    assert.ok(!marketablePlugins().includes('dsh-better-sidebar'))
    assert.ok(!preinstalledPlugins().includes('dsh-better-sidebar'))
  })

  it('reads the shipped config with the expected tiers', () => {
    const tiers = readPluginTiers()

    assert.ok(tiers.infrastructure.includes('omnimux-analytics'))
    assert.ok(tiers.preview.includes('omnimux'))
    assert.ok(!tiers.preview.includes('omnimux-forms'))
    assert.ok(!tiers.beta.includes('omnimux-analytics'))
    assert.ok(tiers.beta.includes('omnimux-bots'))
    assert.ok(tiers.beta.includes('omnimux-influencer'))
    assert.ok(tiers.beta.includes('omnimux-social'))
    assert.ok(tiers.beta.includes('omnimux-tiktok-selection'))
    assert.ok(!tiers.beta.includes('omnimux-accounts'))
    assert.ok(!tiers.beta.includes('omnimux-publish'))
    assert.deepEqual(tiers.alpha, [])
    assert.deepEqual(devOnlyPlugins(), [])
    assert.ok(tiers.retired.includes('dsh-better-sidebar'))
    assert.ok(tiers.retired.includes('omnimux-accounts'))
    assert.ok(tiers.retired.includes('omnimux-automation'))
    assert.ok(tiers.retired.includes('omnimux-device'))
    assert.ok(tiers.retired.includes('omnimux-forms'))
    assert.ok(tiers.retired.includes('omnimux-pibrowse'))
    assert.ok(tiers.retired.includes('omnimux-publish'))
    assert.ok(tiers.retired.includes('omnimux-social-harvest'))
  })

  it('preinstalls infrastructure before preview so the sidebar loads first', () => {
    const path = tierFile({ infrastructure: ['the-base'], preview: ['a-product'], beta: [], alpha: [], retired: [] })

    assert.deepEqual(preinstalledPlugins(path), ['the-base', 'a-product'])
    // The market never lists the base service.
    assert.deepEqual(marketablePlugins(path), ['a-product'])
  })

  it('keeps the shipped tiers disjoint', () => {
    const tiers = readPluginTiers()
    const all = [...tiers.infrastructure, ...tiers.preview, ...tiers.beta, ...tiers.alpha, ...tiers.retired]
    assert.equal(new Set(all).size, all.length, 'a plugin appears in more than one tier')
  })

  it('resolves the tier of a plugin and reports an undeclared one as undefined', () => {
    const path = tierFile({
      infrastructure: ['base'],
      preview: ['a-plugin'],
      beta: ['b-plugin'],
      alpha: ['d-plugin'],
      retired: ['c-plugin'],
    })

    assert.equal(tierOf('base', path), 'infrastructure')
    assert.equal(tierOf('a-plugin', path), 'preview')
    assert.equal(tierOf('b-plugin', path), 'beta')
    assert.equal(tierOf('d-plugin', path), 'alpha')
    assert.equal(tierOf('c-plugin', path), 'retired')
    // Undeclared is not a tier: it is the drift this file exists to catch.
    assert.equal(tierOf('never-declared', path), undefined)
  })

  it('rejects a plugin listed in two tiers', () => {
    const path = tierFile({ infrastructure: [], preview: ['dup'], beta: ['dup'], alpha: [], retired: [] })

    assert.throws(() => readPluginTiers(path), /appears in both tiers/u)
  })

  it('rejects a tier file that omits infrastructure', () => {
    // Dropping the tier would silently demote the sidebar to "not preinstalled",
    // which breaks every plugin that registers through it.
    assert.throws(
      () => readPluginTiers(tierFile({ preview: ['ok'], beta: [], alpha: [], retired: [] })),
      /tiers\.infrastructure must be an array/u,
    )
  })

  it('rejects a malformed tier file', () => {
    assert.throws(() => readPluginTiers(tierFile({ infrastructure: [], preview: ['ok'] })), /tiers\.beta must be an array/u)
    assert.throws(
      () => readPluginTiers(tierFile({ infrastructure: [], preview: ['Bad Name'], beta: [], alpha: [], retired: [] })),
      /invalid plugin name/u,
    )
  })

  it('separates the withheld list from everything that ships', () => {
    const path = tierFile({
      infrastructure: ['base'],
      preview: ['ships'],
      beta: ['testing'],
      alpha: ['dev-only'],
      retired: ['gone'],
    })

    assert.deepEqual(withheldPlugins(path), ['testing', 'dev-only', 'gone'])
  })

  it('verifies alignment across tiers, desktop dependencies, plugin manifests, and runtime lifecycle', () => {
    const liveReport = verifyPluginTierAlignment({ repoRoot: REPO_ROOT })
    assert.equal(liveReport.ok, true, liveReport.problems.join('\n'))

    const fakeRoot = mkdtempSync(join(tmpdir(), 'tier-align-'))
    roots.push(fakeRoot)
    mkdirSync(join(fakeRoot, 'app', 'config'), { recursive: true })
    mkdirSync(join(fakeRoot, 'app', 'dsh-desktop-next'), { recursive: true })
    mkdirSync(join(fakeRoot, 'plugins', 'plugins', 'omnimux', 'src'), { recursive: true })
    mkdirSync(join(fakeRoot, 'plugins', 'plugins', 'omnimux-alpha'), { recursive: true })

    writeFileSync(
      join(fakeRoot, 'app', 'config', 'plugin-tiers.json'),
      JSON.stringify({
        tiers: {
          infrastructure: ['dsh-better-sidebar'],
          preview: ['omnimux'],
          beta: [],
          alpha: ['omnimux-alpha'],
          retired: [],
        },
      }),
    )
    writeFileSync(
      join(fakeRoot, 'app', 'dsh-desktop-next', 'package.json'),
      JSON.stringify({
        dependencies: {
          'dsh-better-sidebar': '1.0.0',
          omnimux: 'link:../../plugins/plugins/omnimux',
          'omnimux-alpha': 'link:../../plugins/plugins/omnimux-alpha',
        },
      }),
    )
    writeFileSync(join(fakeRoot, 'plugins', 'plugins', 'omnimux', 'package.json'), JSON.stringify({ name: 'omnimux' }))
    writeFileSync(join(fakeRoot, 'plugins', 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json'), JSON.stringify({}))
    writeFileSync(
      join(fakeRoot, 'plugins', 'plugins', 'omnimux-alpha', 'package.json'),
      JSON.stringify({ name: 'omnimux-alpha', private: false, dsh: { bundle: {} } }),
    )

    const brokenReport = verifyPluginTierAlignment({ repoRoot: fakeRoot })
    assert.equal(brokenReport.ok, false)
    assert.ok(brokenReport.problems.some((line) => line.includes('must NOT be in app/dsh-desktop-next/package.json')))
    assert.ok(brokenReport.problems.some((line) => line.includes('must set private=true')))
    assert.ok(brokenReport.problems.some((line) => line.includes('must set dsh.bundle.listedByDefault=false')))
    assert.ok(brokenReport.problems.some((line) => line.includes('must set stage=alpha')))

    // Also fail on optionalDependencies and transitive plugin dependencies reaching alpha.
    writeFileSync(
      join(fakeRoot, 'plugins', 'plugins', 'omnimux-alpha', 'package.json'),
      JSON.stringify({ name: 'omnimux-alpha', private: true, dsh: { bundle: { listedByDefault: false } } }),
    )
    writeFileSync(
      join(fakeRoot, 'plugins', 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json'),
      JSON.stringify({ 'omnimux-alpha': { stage: 'alpha', toolPrefixes: ['alpha_'] } }),
    )
    writeFileSync(
      join(fakeRoot, 'app', 'dsh-desktop-next', 'package.json'),
      JSON.stringify({
        dependencies: { 'dsh-better-sidebar': '1.0.0', omnimux: 'link:../../plugins/plugins/omnimux' },
        optionalDependencies: { 'omnimux-alpha': 'link:../../plugins/plugins/omnimux-alpha' },
      }),
    )
    const optionalReport = verifyPluginTierAlignment({ repoRoot: fakeRoot })
    assert.equal(optionalReport.ok, false)
    assert.ok(optionalReport.problems.some((line) => line.includes('unexpected production dependency omnimux-alpha')))
    assert.ok(optionalReport.problems.some((line) => line.includes('production closure reaches tiers.alpha package omnimux-alpha')))

    writeFileSync(
      join(fakeRoot, 'app', 'dsh-desktop-next', 'package.json'),
      JSON.stringify({
        dependencies: { 'dsh-better-sidebar': '1.0.0', omnimux: 'link:../../plugins/plugins/omnimux' },
      }),
    )
    writeFileSync(
      join(fakeRoot, 'plugins', 'plugins', 'omnimux', 'package.json'),
      JSON.stringify({ name: 'omnimux', dependencies: { 'omnimux-alpha': 'workspace:*' } }),
    )
    const transitiveReport = verifyPluginTierAlignment({ repoRoot: fakeRoot })
    assert.equal(transitiveReport.ok, false)
    assert.ok(
      transitiveReport.problems.some((line) => line.includes('omnimux -> omnimux-alpha')),
      `expected transitive closure failure, got: ${transitiveReport.problems.join('; ')}`,
    )

    // Installed node_modules copy declaring an Alpha peerDependency must not be shadowed by clean workspace manifest.
    writeFileSync(join(fakeRoot, 'plugins', 'plugins', 'omnimux', 'package.json'), JSON.stringify({ name: 'omnimux' }))
    mkdirSync(join(fakeRoot, 'app', 'dsh-desktop-next', 'node_modules', 'omnimux'), { recursive: true })
    writeFileSync(
      join(fakeRoot, 'app', 'dsh-desktop-next', 'node_modules', 'omnimux', 'package.json'),
      JSON.stringify({ name: 'omnimux', peerDependencies: { 'omnimux-alpha': 'workspace:*' } }),
    )
    const installedPeerReport = verifyPluginTierAlignment({ repoRoot: fakeRoot })
    assert.equal(installedPeerReport.ok, false)
    assert.ok(
      installedPeerReport.problems.some((line) => line.includes('omnimux -> omnimux-alpha')),
      `expected installed node_modules peer check failure, got: ${installedPeerReport.problems.join('; ')}`,
    )

    // Symlinked app/* workspace package must preserve symlink resolution context and scan app/ workspace manifests.
    rmSync(join(fakeRoot, 'app', 'dsh-desktop-next', 'node_modules'), { recursive: true, force: true })
    mkdirSync(join(fakeRoot, 'app', 'dsh-community-market'), { recursive: true })
    mkdirSync(join(fakeRoot, 'app', 'dsh-desktop-next', 'node_modules', 'helper-pkg'), { recursive: true })
    writeFileSync(
      join(fakeRoot, 'app', 'dsh-desktop-next', 'package.json'),
      JSON.stringify({
        dependencies: {
          'dsh-better-sidebar': '1.0.0',
          omnimux: 'link:../../plugins/plugins/omnimux',
          'dsh-community-market': '0.1.0-dev.0',
        },
      }),
    )
    writeFileSync(
      join(fakeRoot, 'app', 'dsh-community-market', 'package.json'),
      JSON.stringify({ name: 'dsh-community-market', dependencies: { 'omnimux-alpha': 'workspace:*' } }),
    )
    const appWorkspaceReport = verifyPluginTierAlignment({ repoRoot: fakeRoot })
    assert.equal(appWorkspaceReport.ok, false)
    assert.ok(
      appWorkspaceReport.problems.some((line) => line.includes('dsh-community-market -> omnimux-alpha')),
      `expected app/ workspace closure failure, got: ${appWorkspaceReport.problems.join('; ')}`,
    )

    writeFileSync(
      join(fakeRoot, 'app', 'dsh-community-market', 'package.json'),
      JSON.stringify({ name: 'dsh-community-market', dependencies: { 'helper-pkg': '1.0.0' } }),
    )
    writeFileSync(
      join(fakeRoot, 'app', 'dsh-desktop-next', 'node_modules', 'helper-pkg', 'package.json'),
      JSON.stringify({ name: 'helper-pkg', dependencies: { 'omnimux-alpha': 'workspace:*' } }),
    )
    symlinkSync(
      join(fakeRoot, 'app', 'dsh-community-market'),
      join(fakeRoot, 'app', 'dsh-desktop-next', 'node_modules', 'dsh-community-market'),
    )
    const symlinkContextReport = verifyPluginTierAlignment({ repoRoot: fakeRoot })
    assert.equal(symlinkContextReport.ok, false)
    assert.ok(
      symlinkContextReport.problems.some((line) => line.includes('dsh-community-market -> helper-pkg -> omnimux-alpha')),
      `expected symlinked node_modules context failure, got: ${symlinkContextReport.problems.join('; ')}`,
    )

    // Default-listed beta plugins must carry Beta name suffixes and have no stage=alpha gate; hidden beta keeps listedByDefault=false.
    const betaRoot = mkdtempSync(join(tmpdir(), 'tier-beta-align-'))
    roots.push(betaRoot)
    mkdirSync(join(betaRoot, 'app', 'config'), { recursive: true })
    mkdirSync(join(betaRoot, 'app', 'dsh-desktop-next'), { recursive: true })
    mkdirSync(join(betaRoot, 'plugins', 'plugins', 'omnimux', 'src'), { recursive: true })
    mkdirSync(join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-ui', 'locale'), { recursive: true })
    mkdirSync(join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-headless'), { recursive: true })
    writeFileSync(
      join(betaRoot, 'app', 'config', 'plugin-tiers.json'),
      JSON.stringify({
        tiers: {
          infrastructure: ['dsh-better-sidebar'],
          preview: ['omnimux'],
          beta: ['omnimux-beta-ui', 'omnimux-beta-headless'],
          alpha: [],
          retired: [],
        },
      }),
    )
    writeFileSync(
      join(betaRoot, 'app', 'dsh-desktop-next', 'package.json'),
      JSON.stringify({
        dependencies: {
          'dsh-better-sidebar': '1.0.0',
          omnimux: 'link:../../plugins/plugins/omnimux',
          'omnimux-beta-ui': 'link:../../plugins/plugins/omnimux-beta-ui',
          'omnimux-beta-headless': 'link:../../plugins/plugins/omnimux-beta-headless',
        },
      }),
    )
    writeFileSync(join(betaRoot, 'plugins', 'plugins', 'omnimux', 'package.json'), JSON.stringify({ name: 'omnimux' }))
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json'),
      JSON.stringify({ 'omnimux-beta-ui': { stage: 'alpha', toolPrefixes: ['beta_'] } }),
    )
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-ui', 'package.json'),
      JSON.stringify({ name: 'omnimux-beta-ui', private: true, dsh: { bundle: { patch: './cordis.patch.yml' } } }),
    )
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-ui', 'locale', 'zh.json'),
      JSON.stringify({ meta: { title: '内测功能' } }),
    )
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-ui', 'locale', 'en.json'),
      JSON.stringify({ meta: { title: 'Beta Feature' } }),
    )
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-headless', 'package.json'),
      JSON.stringify({ name: 'omnimux-beta-headless', dsh: { bundle: { listedByDefault: false } } }),
    )

    const badBetaReport = verifyPluginTierAlignment({ repoRoot: betaRoot })
    assert.equal(badBetaReport.ok, false)
    assert.ok(badBetaReport.problems.some((line) => line.includes('omnimux-beta-ui listed by default cannot be marked stage=alpha')))
    assert.ok(badBetaReport.problems.some((line) => line.includes('must end zh.meta.title with "（内测版）"')))
    assert.ok(badBetaReport.problems.some((line) => line.includes('must end en.meta.title with " (Beta)"')))

    writeFileSync(join(betaRoot, 'plugins', 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json'), JSON.stringify({}))
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-ui', 'locale', 'zh.json'),
      JSON.stringify({ meta: { title: '内测功能（内测版）' } }),
    )
    writeFileSync(
      join(betaRoot, 'plugins', 'plugins', 'omnimux-beta-ui', 'locale', 'en.json'),
      JSON.stringify({ meta: { title: 'Beta Feature (Beta)' } }),
    )
    const okBetaReport = verifyPluginTierAlignment({ repoRoot: betaRoot })
    assert.equal(okBetaReport.ok, true, okBetaReport.problems.join('\n'))
  })
})
