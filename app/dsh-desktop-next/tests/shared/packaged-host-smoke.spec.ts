import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

function writeRuntimeFixture(root: string) {
  mkdirSync(join(root, 'lib'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', dsh: { optionalBundles: [] } }))
  writeFileSync(join(root, 'lib/desktop-runtime.js'), `
    import { writeFileSync } from 'node:fs'
    import { createServer } from 'node:net'
    import { join } from 'node:path'

    export class NextDesktopRuntime {
      preferences = { port: Number(process.env.PACKAGED_SMOKE_FIXTURE_PORT), hostStartupTimeout: 60 }
      server = createServer()

      constructor({ home, root }) {
        this.root = root
        this.profiles = {
          ensure: () => writeFileSync(join(home, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [] } } })),
          finishOnboarding() {},
          computerUseEnabled: () => true,
          directory: () => home,
        }
      }

      initialize() {}
      writePreferences(preferences) {
        this.preferences = preferences
        const output = process.env.PACKAGED_SMOKE_FIXTURE_PREFERENCES
        if (output) writeFileSync(output, JSON.stringify({ root: this.root, timeout: preferences.hostStartupTimeout }))
      }

      async start() {
        await new Promise((resolve, reject) => {
          this.server.once('error', reject)
          this.server.listen(this.preferences.port, '127.0.0.1', resolve)
        })
        // Stop before packaged Host authentication and RPCs, after the OS has allocated the listening port.
        const samePort = this.server.address().port === Number(process.env.PACKAGED_SMOKE_FIXTURE_PORT)
        throw new Error(samePort ? 'fixture reused the default port' : 'fixture bound an independent port')
      }

      close() { this.server.close() }
    }
  `)
}

it('property #589: packaged Host smoke binds an independent loopback port whenever its default port is occupied', async () => {
  const root = mkdtempSync(join(tmpdir(), 'packaged-host-port-fixture-'))
  const occupied = Array.from({ length: 3 }, () => createServer())
  try {
    writeRuntimeFixture(root)
    await Promise.all(occupied.map(async server => {
      const listening = once(server, 'listening')
      server.listen(0, '127.0.0.1')
      await listening
    }))
    const entry = fileURLToPath(new URL('../../scripts/packaged-host-smoke.mjs', import.meta.url))
    for (const server of occupied) {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('Expected a bound loopback port')
      const result = spawnSync(process.execPath, [entry, root], {
        cwd: root,
        env: { ...process.env, PACKAGED_SMOKE_FIXTURE_PORT: String(address.port) },
        encoding: 'utf8',
        timeout: 4_000,
      })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(1)
      expect(result.stderr).toMatch(/^Error: fixture bound an independent port$/m)
    }
  } finally {
    await Promise.all(occupied.map(server => new Promise<void>(resolve => server.close(() => resolve()))))
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  { mode: 'native', args: [], timeout: 60 },
  { mode: 'Rosetta', args: ['--rosetta'], timeout: 180 },
])('passes the real payload path and $mode startup budget to the packaged Host', ({ args, timeout }) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'packaged-host-launch-fixture-'))
  try {
    const root = join(sandbox, 'payload')
    const alias = join(sandbox, 'payload-alias')
    const preferences = join(sandbox, 'preferences.json')
    mkdirSync(root)
    writeRuntimeFixture(root)
    symlinkSync(root, alias, 'junction')
    const entry = fileURLToPath(new URL('../../scripts/packaged-host-smoke.mjs', import.meta.url))
    for (const input of [root, alias]) {
      const result = spawnSync(process.execPath, [entry, input, ...args], {
        env: { ...process.env, PACKAGED_SMOKE_FIXTURE_PORT: '1', PACKAGED_SMOKE_FIXTURE_PREFERENCES: preferences },
        encoding: 'utf8',
        timeout: 4_000,
      })
      expect(result.error).toBeUndefined()
      expect(result.stderr).toMatch(/^Error: fixture bound an independent port$/m)
      expect(JSON.parse(readFileSync(preferences, 'utf8'))).toEqual({ root: realpathSync.native(root), timeout })
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})
