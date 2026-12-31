import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import fc from 'fast-check'
import { resolveActiveProfileDirAsync, resolveRuntimeReleaseChannelAsync, listInstalledProductPlugins } from '../builtin-plugins.js'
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
  'omnimux-video',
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

test('#533 property: active production profiles report the union of installed preview bundles and dependencies', async () => {
  const plugin = fc.constantFrom(...PREVIEW_IDS, 'omnimux-automation', 'dsh-better-sidebar')
  const manifest = fc.record({
    bundles: fc.uniqueArray(plugin, { maxLength: 6 }),
    dependencies: fc.uniqueArray(plugin, { maxLength: 6 }),
  })
  await fc.assert(fc.asyncProperty(manifest, async ({ bundles, dependencies }) => {
    const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-profiles-'))
    try {
      const active = join(tempHome, 'profiles', 'desktop')
      const sibling = join(tempHome, 'profiles', 'omnimux')
      const pkgRoot = join(sibling, 'node_modules', 'omnimux-market')
      mkdirSync(active, { recursive: true })
      mkdirSync(pkgRoot, { recursive: true })
      writeFileSync(join(sibling, 'package.json'), JSON.stringify({ dependencies: { 'omnimux-market': '9.9.9' } }))
      writeFileSync(join(active, 'package.json'), JSON.stringify({
        dependencies: Object.fromEntries(dependencies.map((id) => [id, '1.2.3'])),
        dsh: { profile: { bundles } },
      }))

      const result = await listInstalledProductPlugins(withDefaults({}), {
        ctxProfileDir: active, pkgRoot, home: tempHome, env: {},
      })
      const expected = PREVIEW_IDS.filter((id) => bundles.includes(id) || dependencies.includes(id)).sort()
      assert.equal(result.profileName, 'desktop')
      assert.deepEqual(result.items.map((item) => item.id).sort(), expected)
      assert.equal(result.items.every((item) => item.version === null), true, 'sibling and requested versions are not installed versions')
    } finally {
      rmSync(tempHome, { recursive: true, force: true })
    }
  }), {
    seed: 533,
    numRuns: 24,
    examples: [[{ bundles: ['omnimux-browser', 'dsh-better-sidebar'], dependencies: ['omnimux'] }]],
  })
})

test('listInstalledProductPlugins omits disabled beta plugins while surfacing explicitly enabled beta plugins in production', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-prod-beta-optin-'))
  t.after(() => rmSync(tempHome, { recursive: true, force: true }))

  const desktopProfile = join(tempHome, 'profiles', 'desktop')
  mkdirSync(desktopProfile, { recursive: true })
  writeFileSync(
    join(desktopProfile, 'package.json'),
    JSON.stringify({
      name: 'prod-beta-optin-profile',
      private: true,
      dependencies: {
        omnimux: '0.1.8',
        'omnimux-bots': '0.1.0',
        'omnimux-social': '0.1.0',
      },
      dsh: {
        profile: {
          bundles: ['omnimux', 'omnimux-bots'],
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
  assert.deepEqual(res.items.map((it) => it.id).sort(), ['omnimux', 'omnimux-bots', 'omnimux-social'])
  assert.equal(res.items.find((it) => it.id === 'omnimux-bots')?.tier, 'beta')
  assert.equal(res.items.some((it) => it.id === 'omnimux-tiktok-selection'), false)
  assert.equal(res.items.some((it) => it.id === 'omnimux-influencer'), false)
})

test('listInstalledProductPlugins reads Dev profiles/omnimux with development marker and surfaces Beta + Alpha plugins + versions', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-dev-profile-'))
  t.after(() => rmSync(tempHome, { recursive: true, force: true }))

  const devProfile = join(tempHome, 'profiles', 'omnimux')
  const markerDir = join(devProfile, '.materialize-snapshots', 'plugins', 'omnimux', 'src')
  const socialMod = join(devProfile, 'node_modules', 'omnimux-social')
  mkdirSync(markerDir, { recursive: true })
  mkdirSync(socialMod, { recursive: true })
  writeFileSync(join(markerDir, 'release-channel.json'), JSON.stringify({ channel: 'development' }))
  writeFileSync(join(socialMod, 'package.json'), JSON.stringify({ name: 'omnimux-social', version: '0.1.0' }))
  writeFileSync(
    join(devProfile, 'package.json'),
    JSON.stringify({
      name: 'dev-profile',
      private: true,
      dependencies: {
        'dsh-ui-kit': 'file:.materialize-snapshots/plugins/dsh-ui-kit',
        'omnimux-analytics': '0.2.2',
        'omnimux-assets': '0.2.2',
        'omnimux-bots': '0.1.0',
        'omnimux-clip': '0.1.2',
        'omnimux-inspiration': '0.1.2',
        'omnimux-market': '0.2.13-omni.2',
        'omnimux-products': '0.1.0',
        'omnimux-social': 'file:.materialize-snapshots/plugins/omnimux-social',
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
            'omnimux-analytics',
            'omnimux-bots',
            'omnimux-social',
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
  assert.equal(res.items.length, 13)
  assert.equal(res.items.some((it) => it.id === 'omnimux-analytics'), false)
  assert.equal(res.items.find((it) => it.id === 'omnimux-bots')?.tier, 'beta')
  assert.equal(res.items.find((it) => it.id === 'omnimux-social')?.tier, 'beta')
  assert.equal(res.items.find((it) => it.id === 'omnimux-social')?.version, '0.1.0')
  assert.equal(res.items.find((it) => it.id === 'omnimux-tiktok-selection')?.tier, 'beta')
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

  const emptyManifestDir = join(tempHome, 'empty-manifest-profile')
  mkdirSync(emptyManifestDir, { recursive: true })
  writeFileSync(join(emptyManifestDir, 'package.json'), JSON.stringify({ name: 'empty' }))
  setActiveProfileContextProvider(() => ({ ctxProfileDir: emptyManifestDir, home: tempHome }))
  const emptyErrRes = mockRes()
  await handleApi(mockPostReq({ method: 'installedPlugins' }), emptyErrRes as unknown as ServerResponse, withDefaults({}))
  assert.equal(emptyErrRes.statusCode, 500)

  const badBundlesDir = join(tempHome, 'bad-bundles-profile')
  mkdirSync(badBundlesDir, { recursive: true })
  writeFileSync(join(badBundlesDir, 'package.json'), JSON.stringify({ name: 'bad-bundles', dsh: { profile: { bundles: 'invalid' } } }))
  setActiveProfileContextProvider(() => ({ ctxProfileDir: badBundlesDir, home: tempHome }))
  const badBundlesRes = mockRes()
  await handleApi(mockPostReq({ method: 'installedPlugins' }), badBundlesRes as unknown as ServerResponse, withDefaults({}))
  assert.equal(badBundlesRes.statusCode, 500)

  const nonStringBundleDir = join(tempHome, 'non-string-bundle-profile')
  mkdirSync(nonStringBundleDir, { recursive: true })
  writeFileSync(join(nonStringBundleDir, 'package.json'), JSON.stringify({ name: 'bad-elem', dsh: { profile: { bundles: [123, 'omnimux'] } } }))
  setActiveProfileContextProvider(() => ({ ctxProfileDir: nonStringBundleDir, home: tempHome }))
  const nonStringBundleRes = mockRes()
  await handleApi(mockPostReq({ method: 'installedPlugins' }), nonStringBundleRes as unknown as ServerResponse, withDefaults({}))
  assert.equal(nonStringBundleRes.statusCode, 500)

  const nonStringDepDir = join(tempHome, 'non-string-dep-profile')
  mkdirSync(nonStringDepDir, { recursive: true })
  writeFileSync(join(nonStringDepDir, 'package.json'), JSON.stringify({ name: 'bad-dep', dependencies: { omnimux: 123 } }))
  setActiveProfileContextProvider(() => ({ ctxProfileDir: nonStringDepDir, home: tempHome }))
  const nonStringDepRes = mockRes()
  await handleApi(mockPostReq({ method: 'installedPlugins' }), nonStringDepRes as unknown as ServerResponse, withDefaults({}))
  assert.equal(nonStringDepRes.statusCode, 500)
})

test('resolveActiveProfileDirAsync & resolveRuntimeReleaseChannelAsync isolate same-name profiles, ambient flags, corrupt markers, and prioritize cordis.root over env defaults', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-isolation-'))
  t.after(() => rmSync(tempHome, { recursive: true, force: true }))

  const homeOmnimuxMarker = join(tempHome, 'profiles', 'omnimux', 'node_modules', 'omnimux', 'src')
  mkdirSync(homeOmnimuxMarker, { recursive: true })
  writeFileSync(join(homeOmnimuxMarker, 'release-channel.json'), JSON.stringify({ channel: 'development' }))

  const customSameNameProfile = join(tempHome, 'sandbox', 'omnimux')
  mkdirSync(customSameNameProfile, { recursive: true })
  writeFileSync(
    join(customSameNameProfile, 'package.json'),
    JSON.stringify({ name: 'custom-omnimux', dependencies: { omnimux: '0.1.8', 'omnimux-automation': '0.1.0' } }),
  )

  const isolatedRes = await listInstalledProductPlugins(withDefaults({}), {
    ctxProfileDir: customSameNameProfile,
    home: tempHome,
    pkgRoot: join(tempHome, 'elsewhere', 'omnimux-market'),
    env: { OMNIMUX_RELEASE_CHANNEL: 'development' },
  })
  assert.equal(isolatedRes.releaseChannel, 'production')
  assert.deepEqual(isolatedRes.items.map((it) => it.id), ['omnimux'])

  const corruptProfile = join(tempHome, 'corrupt-marker-profile')
  const validSnapshotMarker = join(corruptProfile, '.materialize-snapshots', 'plugins', 'omnimux', 'src')
  const corruptNodeMarker = join(corruptProfile, 'node_modules', 'omnimux', 'src')
  mkdirSync(validSnapshotMarker, { recursive: true })
  mkdirSync(corruptNodeMarker, { recursive: true })
  writeFileSync(join(validSnapshotMarker, 'release-channel.json'), JSON.stringify({ channel: 'development' }))
  writeFileSync(join(corruptNodeMarker, 'release-channel.json'), '{not-valid-json')
  assert.equal(await resolveRuntimeReleaseChannelAsync({ profileDir: corruptProfile, home: tempHome, env: {} }), 'production')

  const rootProfileDir = join(tempHome, 'profiles', 'cordis-active')
  mkdirSync(rootProfileDir, { recursive: true })
  writeFileSync(join(rootProfileDir, 'package.json'), JSON.stringify({ name: 'cordis-active', dsh: { profile: { bundles: ['omnimux'] } } }))
  const resolved = await resolveActiveProfileDirAsync({
    rootBaseUrl: pathToFileURL(join(rootProfileDir, 'package.json')).href,
    home: tempHome,
    env: {
      DSH_PROFILE_DIR: join(tempHome, 'profiles', 'env-override'),
      OMNIMUX_PLUGIN_PROFILE: 'env-plugin',
      DSH_DESKTOP_DEFAULT_PROFILE: 'desktop',
    },
  })
  assert.equal(resolved, rootProfileDir)

  const nullProfileRoot = join(tempHome, 'null-profile-root')
  mkdirSync(nullProfileRoot, { recursive: true })
  writeFileSync(join(nullProfileRoot, 'package.json'), JSON.stringify({ name: 'not-a-profile', dsh: { profile: null } }))
  const validFallbackDir = join(tempHome, 'profiles', 'env-fallback')
  assert.equal(
    await resolveActiveProfileDirAsync({
      rootBaseUrl: pathToFileURL(join(nullProfileRoot, 'package.json')).href,
      home: tempHome,
      env: { DSH_PROFILE_DIR: validFallbackDir },
    }),
    validFallbackDir,
  )
})

test('host webServer guard rejects unauthorized requests and serves authorized installedPlugins from ctx.profileContext and cordis.root', async (t) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-market-host-auth-'))
  const prevEnvProfile = process.env.OMNIMUX_PLUGIN_PROFILE
  const prevDefaultProfile = process.env.DSH_DESKTOP_DEFAULT_PROFILE
  t.after(() => {
    setActiveProfileContextProvider(null)
    if (prevEnvProfile === undefined) delete process.env.OMNIMUX_PLUGIN_PROFILE
    else process.env.OMNIMUX_PLUGIN_PROFILE = prevEnvProfile
    if (prevDefaultProfile === undefined) delete process.env.DSH_DESKTOP_DEFAULT_PROFILE
    else process.env.DSH_DESKTOP_DEFAULT_PROFILE = prevDefaultProfile
    rmSync(tempHome, { recursive: true, force: true })
  })

  const ctxProfile = join(tempHome, 'ctx-active-profile')
  mkdirSync(ctxProfile, { recursive: true })
  writeFileSync(
    join(ctxProfile, 'package.json'),
    JSON.stringify({ name: 'ctx-active', dsh: { profile: { bundles: ['omnimux', 'omnimux-clip'] } } }),
  )
  process.env.OMNIMUX_PLUGIN_PROFILE = 'wrong-env-profile'
  process.env.DSH_DESKTOP_DEFAULT_PROFILE = 'wrong-default-profile'

  const mount = (opts: { rejection: unknown; ctxDir?: string; rootBaseUrl?: string }) => {
    const routes = new Map<string, { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }>()
    const ctx: Record<PropertyKey, unknown> = {
      webServer: {
        register(route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
      get(name: string) {
        if (name === 'connection') return { requestRejection: () => opts.rejection }
        if (name === 'profileContext' && opts.ctxDir) return { dir: opts.ctxDir }
        return undefined
      },
      inject(deps: string[], fn: (c: unknown) => void) {
        if (deps.length === 1 && deps[0] === 'webServer') fn(ctx)
        if (deps.length === 1 && deps[0] === 'profileContext' && opts.ctxDir) {
          fn({ profileContext: { dir: opts.ctxDir }, effect() {} })
        }
      },
      effect() {},
      tools: { register() {} },
    }
    if (opts.rootBaseUrl) {
      ctx[Symbol.for('cordis.root')] = { baseUrl: opts.rootBaseUrl }
    }
    apply(ctx as never, withDefaults({}))
    return routes.get('/omnimux-market')!
  }

  const deniedRoute = mount({ rejection: 401, ctxDir: ctxProfile })
  const deniedRes = mockRes()
  await deniedRoute.handler(mockPostReq({ method: 'installedPlugins' }), deniedRes as unknown as ServerResponse)
  assert.equal(deniedRes.statusCode, 401)

  const okCtxRoute = mount({ rejection: undefined, ctxDir: ctxProfile })
  const okCtxRes = mockRes()
  await okCtxRoute.handler(mockPostReq({ method: 'installedPlugins' }), okCtxRes as unknown as ServerResponse)
  assert.equal(okCtxRes.statusCode, 200)
  const ctxBody = JSON.parse(okCtxRes.body) as { ok: boolean; items: Array<{ id: string }> }
  assert.deepEqual(ctxBody.items.map((it) => it.id).sort(), ['omnimux', 'omnimux-clip'])

  const rootProfile = join(tempHome, 'cordis-root-profile')
  mkdirSync(rootProfile, { recursive: true })
  writeFileSync(
    join(rootProfile, 'package.json'),
    JSON.stringify({ name: 'root-profile', dsh: { profile: { bundles: ['omnimux-market', 'omnimux-viewer'] } } }),
  )
  const okRootRoute = mount({
    rejection: undefined,
    rootBaseUrl: pathToFileURL(join(rootProfile, 'package.json')).href,
  })
  const okRootRes = mockRes()
  await okRootRoute.handler(mockPostReq({ method: 'installedPlugins' }), okRootRes as unknown as ServerResponse)
  assert.equal(okRootRes.statusCode, 200)
  const rootBody = JSON.parse(okRootRes.body) as { ok: boolean; items: Array<{ id: string }> }
  assert.deepEqual(rootBody.items.map((it) => it.id).sort(), ['omnimux-market', 'omnimux-viewer'])
})
