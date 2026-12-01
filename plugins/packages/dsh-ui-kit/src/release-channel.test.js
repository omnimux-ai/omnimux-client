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
    mkdirSync(prodMarkerDir, { recursive: true })
    writeFileSync(join(prodMarkerDir, 'release-channel.json'), JSON.stringify({ channel: 'production' }))

    const prevDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = prodDshHome
    try {
      assert.equal(isProductionReleaseChannel({ config: { home: isolatedHome } }), false)
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
    }
  })
})
