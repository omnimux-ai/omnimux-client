import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { listInstalledProductPlugins } from '../builtin-plugins.js'
import { withDefaults } from '../config-store.js'
import { apply } from '../host.js'
import { handleApi, setActiveProfileContextProvider } from '../local-api.js'

const PREVIEW_IDS = [
  'omnimux',
  'omnimux-assets',
  'omnimux-browser',
  'omnimux-clip',
  'omnimux-inspiration',
  'omnimux-market',
  'omnimux-products',
  'omnimux-viewer',
  'omnimux-workflow',
]

function mockRes() {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string) {
      this.headers[name.toLowerCase()] = value
    },
    writeHead(status: number, headers: Record<string, string> = {}) {
      this.statusCode = status
      for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v
    },
    end(chunk?: string | Buffer) {
      this.body = chunk ? String(chunk) : ''
    },
  }
  return res
}

function mockPostReq(payload: unknown): IncomingMessage {
  const json = JSON.stringify(payload)
  const chunk = Buffer.from(json, 'utf8')
  async function* gen() {
    yield chunk
  }
  return Object.assign(gen(), {
    method: 'POST',
    url: '/omnimux-market',
    headers: {
      'content-type': 'application/json',
      host: '127.0.0.1:43198',
      origin: 'http://127.0.0.1:43198',
    },
  }) as unknown as IncomingMessage
}

test('listInstalledProductPlugins reads brand-new Prod profiles/desktop bundles accurately and excludes phantom/beta/alpha/support', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-prod-desktop-'))
  t.after(() => rmSync(tempHome, { recursive: true, force: true }))

  const desktopProfile = join(tempHome, 'profiles', 'desktop')
  mkdirSync(desktopProfile, { recursive: true })
  writeFileSync(
    join(desktopProfile, 'package.json'),
    JSON.stringify({
      name: 'desktop-profile',
      private: true,
      dependencies: {
        '@deepseek-ai/dsh-base': '0.2.3-alpha.2',
        '@deepseek-ai/dsh-web-app': '0.2.3-alpha.2',
        'dsh-better-sidebar': 'file:.materialize-snapshots/plugins/dsh-better-sidebar',
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
        omnimux: 'file:.materialize-snapshots/plugins/omnimux',
        'omnimux-market': 'file:.materialize-snapshots/plugins/omnimux-market',
        zod: '4.6.6',
      },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            'dsh-better-sidebar',
            ...PREVIEW_IDS,
          ],
        },
      },
    }),
  )

  const pkgRoot = join(desktopProfile, 'node_modules', 'omnimux-market')
  mkdirSync(pkgRoot, { recursive: true })

  const res = await listInstalledProductPlugins(withDefaults({}), {
    home: tempHome,
    pkgRoot,
    env: {},
  })

  assert.equal(res.releaseChannel, 'production')
  assert.equal(res.profileName, 'desktop')
  assert.deepEqual(res.items.map((it) => it.id).sort(), [...PREVIEW_IDS].sort())
  assert.equal(res.items.find((it) => it.id === 'omnimux')?.isProtected, true)
  assert.equal(res.items.find((it) => it.id === 'omnimux-market')?.isProtected, true)
  assert.equal(res.items.find((it) => it.id === 'omnimux-browser')?.isProtected, false)
  assert.equal(res.items.find((it) => it.id === 'omnimux-viewer')?.isProtected, false)
})

test('listInstalledProductPlugins fail-closed strips Alpha plugins when production profile has no development marker', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-prod-failclosed-'))
  t.after(() => rmSync(tempHome, { recursive: true, force: true }))

  const desktopProfile = join(tempHome, 'profiles', 'desktop')
  mkdirSync(desktopProfile, { recursive: true })
  writeFileSync(
    join(desktopProfile, 'package.json'),
    JSON.stringify({
      name: 'poisoned-prod-profile',
      private: true,
      dependencies: {
        omnimux: '0.1.8',
        'omnimux-pibrowse': '0.1.0',
        'omnimux-tiktok-selection': '0.1.0',
      },
      dsh: {
        profile: {
          bundles: ['omnimux', 'omnimux-pibrowse', 'omnimux-tiktok-selection'],
        },
      },
    }),
  )

  const devSiblingMarker = join(tempHome, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src')
  const siblingPkgRoot = join(tempHome, 'profiles', 'omnimux', 'node_modules', 'omnimux-market')
  mkdirSync(devSiblingMarker, { recursive: true })
  mkdirSync(siblingPkgRoot, { recursive: true })
  writeFileSync(join(devSiblingMarker, 'release-channel.json'), JSON.stringify({ channel: 'development' }))

  const res = await listInstalledProductPlugins(withDefaults({}), {
    ctxProfileDir: desktopProfile,
    home: tempHome,
    pkgRoot: siblingPkgRoot,
    env: {},
  })

  assert.equal(res.releaseChannel, 'production')
  assert.deepEqual(res.items.map((it) => it.id), ['omnimux'])
})

test('listInstalledProductPlugins reads Dev profiles/omnimux with development marker and surfaces Beta + Alpha plugins + versions', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-dev-profile-'))
  t.after(() => rmSync(tempHome, { recursive: true, force: true }))

  const devProfile = join(tempHome, 'profiles', 'omnimux')
  const markerDir = join(devProfile, '.materialize-snapshots', 'plugins', 'omnimux', 'src')
  const pibrowseMod = join(devProfile, 'node_modules', 'omnimux-pibrowse')
  mkdirSync(markerDir, { recursive: true })
  mkdirSync(pibrowseMod, { recursive: true })
  writeFileSync(join(markerDir, 'release-channel.json'), JSON.stringify({ channel: 'development' }))
  writeFileSync(join(pibrowseMod, 'package.json'), JSON.stringify({ name: 'omnimux-pibrowse', version: '0.1.0' }))
  writeFileSync(
    join(devProfile, 'package.json'),
    JSON.stringify({
      name: 'dev-profile',
      private: true,
      dependencies: {
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
        'omnimux-accounts': '0.1.3',
        'omnimux-analytics': '0.2.2',
        'omnimux-assets': '0.2.2',
        'omnimux-bots': '0.1.0',
        'omnimux-clip': '0.1.2',
        'omnimux-inspiration': '0.1.2',
        'omnimux-market': '0.2.13-omni.2',
        'omnimux-pibrowse': 'file:.materialize-snapshots/plugins/omnimux-pibrowse',
        'omnimux-products': '0.1.0',
        'omnimux-publish': '0.1.2',
        'omnimux-tiktok-selection': '0.1.0',
        'omnimux-video': '0.1.0',
        'omnimux-workflow': '1.0.0-rc.3',
        omnimux: '0.1.8',
      },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            'dsh-better-sidebar',
            ...PREVIEW_IDS,
            'omnimux-accounts',
            'omnimux-analytics',
            'omnimux-bots',
            'omnimux-publish',
            'omnimux-video',
            'omnimux-pibrowse',
            'omnimux-tiktok-selection',
          ],
        },
      },
    }),
  )

  const res = await listInstalledProductPlugins(withDefaults({}), {
    home: tempHome,
    pkgRoot: join(tempHome, 'outside-pkg'),
    env: {},
  })

  assert.equal(res.releaseChannel, 'development')
  assert.equal(res.profileName, 'omnimux')
  assert.equal(res.items.length, 16)
  assert.equal(res.items.find((it) => it.id === 'omnimux-bots')?.tier, 'beta')
  assert.equal(res.items.find((it) => it.id === 'omnimux-pibrowse')?.tier, 'alpha')
  assert.equal(res.items.find((it) => it.id === 'omnimux-pibrowse')?.version, '0.1.0')
  assert.equal(res.items.find((it) => it.id === 'omnimux-tiktok-selection')?.tier, 'alpha')
  assert.equal(res.items.some((it) => it.id === 'dsh-better-sidebar'), false)
  assert.equal(res.items.some((it) => it.id === 'omnimux-studio'), false)
})

test('handleApi installedPlugins returns 200 for active profile and explicit 500 when profile manifest is missing or corrupt', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-api-installed-'))
  t.after(() => {
    setActiveProfileContextProvider(null)
    rmSync(tempHome, { recursive: true, force: true })
  })

  const activeDir = join(tempHome, 'profiles', 'desktop')
  mkdirSync(activeDir, { recursive: true })
  writeFileSync(
    join(activeDir, 'package.json'),
    JSON.stringify({
      name: 'desktop',
      dependencies: { omnimux: '0.1.8', 'omnimux-market': '0.2.13-omni.2' },
      dsh: { profile: { bundles: ['omnimux', 'omnimux-market', 'omnimux-browser'] } },
    }),
  )

  setActiveProfileContextProvider(() => ({
    ctxProfileDir: activeDir,
    rootBaseUrl: pathToFileURL(join(tempHome, 'Applications/OmniMux.app/Contents/Resources/app.asar/out/main.js')).href,
    home: tempHome,
    pkgRoot: join(tempHome, 'Applications/OmniMux.app/Contents/Resources/app.asar/node_modules/omnimux-market'),
  }))

  const okRes = mockRes()
  await handleApi(mockPostReq({ method: 'installedPlugins' }), okRes as unknown as ServerResponse, withDefaults({}))
  assert.equal(okRes.statusCode, 200)
  const parsed = JSON.parse(okRes.body) as { ok: boolean; releaseChannel: string; profileName: string; items: Array<{ id: string }> }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.releaseChannel, 'production')
  assert.equal(parsed.profileName, 'desktop')
  assert.deepEqual(parsed.items.map((it) => it.id).sort(), ['omnimux', 'omnimux-browser', 'omnimux-market'])

  setActiveProfileContextProvider(() => ({ ctxProfileDir: join(tempHome, 'missing-profile'), home: tempHome }))
  const errRes = mockRes()
  await handleApi(mockPostReq({ method: 'installedPlugins' }), errRes as unknown as ServerResponse, withDefaults({}))
  assert.equal(errRes.statusCode, 500)
  const errBody = JSON.parse(errRes.body) as { ok: boolean; error: string }
  assert.equal(errBody.ok, false)
  assert.ok(errBody.error.length > 0)
})

test('host webServer guard rejects unauthorized installedPlugins requests with 401/503 and wires ctx.profileContext', async () => {
  const routes = new Map<string, { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }>()
  let capturedProfileDir: string | undefined
  const ctx = {
    webServer: {
      register(route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    get(name: string) {
      if (name === 'connection') return { requestRejection: () => 401 }
      if (name === 'profileContext') return { dir: '/tmp/profile-context-dir' }
      return undefined
    },
    inject(deps: string[], fn: (c: unknown) => void) {
      if (deps.length === 1 && deps[0] === 'webServer') fn(ctx)
      if (deps.length === 1 && deps[0] === 'profileContext') {
        capturedProfileDir = '/tmp/profile-context-dir'
        fn({ profileContext: { dir: capturedProfileDir }, effect() {} })
      }
    },
    effect() {},
    tools: { register() {} },
  }
  try {
    apply(ctx as never, withDefaults({}))
    const route = routes.get('/omnimux-market')
    assert.ok(route)
    assert.equal(capturedProfileDir, '/tmp/profile-context-dir')
    const res = mockRes()
    await route.handler(mockPostReq({ method: 'installedPlugins' }), res as unknown as ServerResponse)
    assert.equal(res.statusCode, 401)
  } finally {
    setActiveProfileContextProvider(null)
  }
})
