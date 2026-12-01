import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, it } from 'node:test'
import { isProductionReleaseChannel, resolvePluginReleaseChannel } from './release-channel.js'

const roots = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('dsh-ui-kit release-channel runtime guard', () => {
  it('fails closed on production sibling marker, profile snapshot marker, or explicit config', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-release-channel-'))
    roots.push(root)

    const pluginEntry = join(root, 'node_modules', 'omnimux-alpha', 'src', 'index.js')
    const hubMarker = join(root, 'node_modules', 'omnimux', 'src', 'release-channel.json')
    mkdirSync(join(root, 'node_modules', 'omnimux-alpha', 'src'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'omnimux', 'src'), { recursive: true })

    writeFileSync(hubMarker, JSON.stringify({ channel: 'development' }))
    assert.equal(resolvePluginReleaseChannel({ moduleUrl: pathToFileURL(pluginEntry).href }), 'development')
    assert.equal(isProductionReleaseChannel({ moduleUrl: pathToFileURL(pluginEntry).href }), false)

    assert.equal(
      isProductionReleaseChannel({ moduleUrl: pathToFileURL(pluginEntry).href, config: { releaseChannel: 'production' } }),
      true,
    )

    writeFileSync(hubMarker, JSON.stringify({ channel: 'production' }))
    assert.equal(isProductionReleaseChannel({ moduleUrl: pathToFileURL(pluginEntry).href }), true)

    writeFileSync(hubMarker, '{ malformed json')
    assert.equal(isProductionReleaseChannel({ moduleUrl: pathToFileURL(pluginEntry).href }), true)
  })

  it('detects production channel from home profile snapshot even when sibling is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-release-home-'))
    roots.push(root)
    const snapMarker = join(root, 'profiles', 'omnimux', '.materialize-snapshots', 'plugins', 'omnimux', 'src', 'release-channel.json')
    mkdirSync(join(root, 'profiles', 'omnimux', '.materialize-snapshots', 'plugins', 'omnimux', 'src'), { recursive: true })
    writeFileSync(snapMarker, JSON.stringify({ channel: 'production' }))

    assert.equal(isProductionReleaseChannel({ config: { home: root } }), true)
  })

  it('ignores ambient DSH_HOME when an explicit home override is supplied', () => {
    const prodDshHome = mkdtempSync(join(tmpdir(), 'dsh-ambient-prod-'))
    const isolatedHome = mkdtempSync(join(tmpdir(), 'dsh-isolated-dev-'))
    roots.push(prodDshHome, isolatedHome)
    const prodMarkerDir = join(prodDshHome, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src')
    const isolatedMarkerDir = join(isolatedHome, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src')
    mkdirSync(prodMarkerDir, { recursive: true })
    mkdirSync(isolatedMarkerDir, { recursive: true })
    writeFileSync(join(prodMarkerDir, 'release-channel.json'), JSON.stringify({ channel: 'production' }))
    writeFileSync(join(isolatedMarkerDir, 'release-channel.json'), JSON.stringify({ channel: 'development' }))

    const prevDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = prodDshHome
    try {
      assert.equal(isProductionReleaseChannel({ config: { home: isolatedHome } }), false)
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
    }
  })

  it('fails closed when positive Dev markers are missing or channel values are unknown', () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), 'dsh-no-marker-'))
    const devRoot = mkdtempSync(join(tmpdir(), 'dsh-dev-marker-'))
    roots.push(emptyRoot, devRoot)
    const devMarkerDir = join(devRoot, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src')
    mkdirSync(devMarkerDir, { recursive: true })
    writeFileSync(join(devMarkerDir, 'release-channel.json'), JSON.stringify({ channel: 'development' }))

    assert.equal(resolvePluginReleaseChannel({ config: { home: emptyRoot } }), 'production')
    assert.equal(isProductionReleaseChannel({ config: { home: emptyRoot } }), true)
    assert.equal(isProductionReleaseChannel({ config: { home: devRoot, releaseChannel: 'staging' } }), true)

    const prevEnv = process.env.OMNIMUX_RELEASE_CHANNEL
    process.env.OMNIMUX_RELEASE_CHANNEL = 'staging'
    try {
      assert.equal(isProductionReleaseChannel({ config: { home: devRoot } }), true)
    } finally {
      if (prevEnv === undefined) delete process.env.OMNIMUX_RELEASE_CHANNEL
      else process.env.OMNIMUX_RELEASE_CHANNEL = prevEnv
    }
  })

  it('fails closed on non-ENOENT marker read errors such as ENOTDIR even when another marker says development', () => {
    const blockedRoot = mkdtempSync(join(tmpdir(), 'dsh-enotdir-home-'))
    const siblingRoot = mkdtempSync(join(tmpdir(), 'dsh-sibling-dev-'))
    roots.push(blockedRoot, siblingRoot)

    // First candidate under blockedRoot hits ENOTDIR because `profiles` is a regular file, not a directory.
    writeFileSync(join(blockedRoot, 'profiles'), 'not-a-directory\n')

    const pluginEntry = join(siblingRoot, 'node_modules', 'omnimux-alpha', 'src', 'index.js')
    const hubMarkerDir = join(siblingRoot, 'node_modules', 'omnimux', 'src')
    mkdirSync(join(siblingRoot, 'node_modules', 'omnimux-alpha', 'src'), { recursive: true })
    mkdirSync(hubMarkerDir, { recursive: true })
    writeFileSync(join(hubMarkerDir, 'release-channel.json'), JSON.stringify({ channel: 'development' }))

    assert.equal(
      isProductionReleaseChannel({
        moduleUrl: pathToFileURL(pluginEntry).href,
        config: { home: blockedRoot },
      }),
      true,
    )
  })
})
