import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildRegistry, verifyAntiDrift } from './registry-tool.mjs'

const PLUGINS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function makeFixturePlugin({ tools = [{ name: 'demo_ping', summary: 'ping' }], pkgVersion = '1.0.0', manifestVersion = '1.0.0', includeSourceTool = true, buildCompiled = true } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'registry-tool-test-'))
  const pluginDir = join(rootDir, 'plugins', 'demo')
  mkdirSync(join(pluginDir, 'src'), { recursive: true })
  writeFileSync(
    join(pluginDir, 'package.json'),
    JSON.stringify({ name: 'demo', version: pkgVersion }, null, 2),
    'utf8',
  )
  writeFileSync(
    join(pluginDir, 'src', 'index.js'),
    includeSourceTool
      ? `export const toolName = '${tools[0]?.name ?? 'demo_ping'}'\n`
      : 'export const noop = true\n',
    'utf8',
  )
  writeFileSync(
    join(pluginDir, 'dsh.manifest.json'),
    JSON.stringify({
      id: 'demo',
      name: 'demo',
      version: manifestVersion,
      tier: 'tier-1-app',
      entrypoint: 'src/index.js',
      status: 'active',
      capabilities: { tools, seamsProvided: [] },
    }, null, 2),
    'utf8',
  )
  const registryFile = join(rootDir, 'plugins.registry.json')
  if (buildCompiled) {
    buildRegistry({ rootDir, registryFile })
  }
  return { rootDir, pluginDir, registryFile }
}

describe('registry-tool', () => {
  it('passes anti-drift verification on the real plugins workspace', () => {
    const result = verifyAntiDrift({
      rootDir: PLUGINS_ROOT,
      registryFile: join(PLUGINS_ROOT, 'plugins.registry.json'),
    })
    assert.equal(result.ok, true, result.errors.join('\n'))
    assert.ok(result.checked >= 15)
  })

  it('rejects a tool declared only in dsh.manifest.json without real source presence', () => {
    const { rootDir, registryFile } = makeFixturePlugin({ includeSourceTool: false })
    try {
      const result = verifyAntiDrift({ rootDir, registryFile })
      assert.equal(result.ok, false)
      assert.ok(result.errors.some(msg => msg.includes("Tool 'demo_ping' declared in manifest but not found")))
    } finally {
      rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('rejects package.json vs dsh.manifest.json version mismatch', () => {
    const { rootDir, registryFile } = makeFixturePlugin({ pkgVersion: '1.1.0', manifestVersion: '1.0.0' })
    try {
      const result = verifyAntiDrift({ rootDir, registryFile })
      assert.equal(result.ok, false)
      assert.ok(result.errors.some(msg => msg.includes('Version mismatch')))
    } finally {
      rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('rejects stale plugins.registry.json out of sync with plugin manifests', () => {
    const { rootDir, registryFile } = makeFixturePlugin({ pkgVersion: '1.0.0', manifestVersion: '1.0.0' })
    try {
      const stale = JSON.parse(readFileSync(registryFile, 'utf8'))
      stale.plugins[0].description = 'stale description'
      writeFileSync(registryFile, JSON.stringify(stale, null, 2), 'utf8')
      const result = verifyAntiDrift({ rootDir, registryFile })
      assert.equal(result.ok, false)
      assert.ok(result.errors.some(msg => msg.includes('out of sync')))
    } finally {
      rmSync(rootDir, { recursive: true, force: true })
    }
  })
})
