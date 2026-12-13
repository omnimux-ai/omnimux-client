import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import type {
  MarketInstallationToggleResponse,
  MarketOperationExecuteResponse,
  MarketOperationPreviewResponse,
} from '../../../dsh-community-market/src/api-types.ts'
import { NextProfiles } from '../../src/profiles.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from '../support/electron-harness.ts'
import { hostJson, hostRpc, signInOfficial } from '../support/product-plugin-runtime.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

const PACKAGE = 'omnimux-golden-local-market-fixture'
const VERSION = '1.0.0'
const WAIT_MS = 20_000
const MARKET_API = '/api/community-market'
const SKILL = 'cinematic-motion-language'

interface Installation {
  packageName: string
  version?: string
  enabled: boolean
  removable: boolean
}

async function readInstallation(page: Page) {
  const { installations } = await hostJson<{ installations: Installation[] }>(page, `${MARKET_API}/installations`)
  return installations.find(item => item.packageName === PACKAGE)
}

async function hasActiveHostRow(page: Page): Promise<boolean> {
  const rows = await hostRpc<Array<{ moduleName: string; enabled: boolean; fiberPhase: string }>>(page, 'pluginManager/listPlugins')
  return rows.some(row => row.moduleName === PACKAGE && row.enabled && row.fiberPhase === 'active')
}

function waitForProductMarketResponse(page: Page, method: string) {
  return page.waitForResponse(response => {
    const request = response.request()
    return new URL(response.url()).pathname === '/omnimux-market' && request.method() === 'POST'
      && request.postDataJSON()?.method === method
  }, { timeout: WAIT_MS })
}

it('opens Skills & Experts and verifies offline market installation, disable, and removal', async () => {
  const sandbox = createGoldenSandbox('market-lifecycle')
  const skillHubRequests: string[] = []
  const skillHub = createServer((req, res) => {
    const path = req.url ?? ''
    skillHubRequests.push(path)
    if (req.method === 'GET' && /^\/api\/v1\/skills\/[^/]+\/evaluation$/u.test(path)) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
    } else {
      res.writeHead(404).end()
    }
  })
  let session: GoldenElectronSession | undefined
  let gateway: ScriptedGateway | undefined
  try {
    skillHub.listen(0, '127.0.0.1')
    await once(skillHub, 'listening')
    const address = skillHub.address()
    if (!address || typeof address === 'string') throw new Error('SkillHub fixture did not open a loopback port')
    const skillHubUrl = `http://127.0.0.1:${address.port}`
    const profiles = new NextProfiles(sandbox.desktopNextHome)
    const name = profiles.active
    const profile = profiles.ensure(name)
    profiles.setFeatures(name, { market: true, remoteControl: false })
    await writeFile(join(profile, '.npmrc'), 'offline=true\nignore-scripts=true\n')
    await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([{
      id: 'omnimux-market',
      config: { apiBase: skillHubUrl, aggregateChannels: ['custom'] },
    }]))

    const fixture = join(sandbox.rootDir, 'market-fixture')
    await mkdir(fixture)
    await writeFile(join(fixture, 'package.json'), JSON.stringify({
      name: PACKAGE,
      version: VERSION,
      type: 'module',
      main: './index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(fixture, 'index.js'), `export const name = ${JSON.stringify(PACKAGE)}\nexport function apply() {}\n`)
    await writeFile(join(fixture, 'cordis.patch.yml'), `- insert:\n    - name: ${PACKAGE}\n`)

    gateway = await ScriptedGateway.start()
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 1 })
    session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    await signInOfficial(session, gateway)
    const { page } = session

    // Discover still uses the real bundled catalog. Only SkillHub ratings use the loopback fixture.
    expect(await hostJson(page, '/omnimux-market', { method: 'config' })).toMatchObject({ apiBase: skillHubUrl })
    const discover = waitForProductMarketResponse(page, 'search')
    await page.locator('[data-omnimux-rail-item="market"]').click({ timeout: WAIT_MS })
    expect((await discover).ok()).toBe(true)
    const plaza = page.locator('.sh-plaza-page')
    await plaza.waitFor({ state: 'visible', timeout: WAIT_MS })
    const pluginsTab = plaza.getByRole('tab', { name: /^(?:插件专栏|Plugins)$/u })
    const [pluginsResponse] = await Promise.all([
      waitForProductMarketResponse(page, 'installedPlugins'),
      pluginsTab.click({ timeout: WAIT_MS }),
    ])
    expect(pluginsResponse.ok()).toBe(true)
    expect(await pluginsResponse.json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: 'omnimux-assets', installed: true }),
        expect.objectContaining({ id: 'omnimux-inspiration', installed: true }),
      ]),
    })
    expect(await pluginsTab.getAttribute('aria-selected')).toBe('true')
    const asset = plaza.locator('.sh-plugin-card[data-plugin-id="omnimux-assets"][data-plugin-tier="preview"]')
    await asset.getByText(/^(?:已内置|Built-in)$/u).waitFor({ state: 'visible', timeout: WAIT_MS })
    expect(await plaza.locator('.sh-plugins-error-container').count()).toBe(0)
    await expect.poll(() => skillHubRequests.length, { timeout: WAIT_MS }).toBeGreaterThan(0)
    expect(skillHubRequests.every(path => /^\/api\/v1\/skills\/[^/]+\/evaluation$/u.test(path))).toBe(true)

    const skill = await hostJson<{ slug: string; files: number }>(page, '/omnimux-market', {
      method: 'install',
      slug: SKILL,
      catalogId: 'sk-omx-cinematic-motion-language',
    })
    expect(skill.slug).toBe(SKILL)
    expect(skill.files).toBeGreaterThan(0)
    const { items } = await hostJson<{ items: Array<{ slug: string }> }>(page, '/omnimux-market', { method: 'list' })
    expect(items.some(item => item.slug === SKILL)).toBe(true)

    // The OmniMux rail hides the Community launcher. Exercise the same renderer routes its UI uses.
    const { sources } = await hostJson<{ sources: Array<{ enabled: boolean }> }>(page, `${MARKET_API}/state`)
    expect(sources.some(source => source.enabled)).toBe(false)
    expect(await readInstallation(page)).toBeUndefined()
    const installed = await hostRpc<{ application: string }>(page, 'pluginManager/installBundle', { spec: fixture })
    expect(installed.application).toBe('applied')
    await expect.poll(() => hasActiveHostRow(page), { timeout: WAIT_MS }).toBe(true)

    expect(await readInstallation(page)).toMatchObject({ enabled: true, version: VERSION, removable: true })

    const toggled = await hostJson<MarketInstallationToggleResponse>(page, `${MARKET_API}/installations/enabled`, {
      packageName: PACKAGE,
      enabled: false,
    })
    expect(toggled).toMatchObject({ application: 'applied', enabled: false })
    expect(await readInstallation(page)).toMatchObject({ enabled: false, version: VERSION })
    await expect.poll(() => hasActiveHostRow(page), { timeout: WAIT_MS }).toBe(false)

    const preview = await hostJson<MarketOperationPreviewResponse>(page, `${MARKET_API}/operations/preview`, {
      action: 'uninstall',
      packageName: PACKAGE,
    })
    expect(preview).toMatchObject({ action: 'uninstall', packageName: PACKAGE, version: VERSION, previewId: expect.any(String) })
    const removed = await hostJson<MarketOperationExecuteResponse>(page, `${MARKET_API}/operations/execute`, {
      previewId: preview.previewId,
    })
    expect(removed).toMatchObject({ action: 'uninstall', packageName: PACKAGE, application: 'applied' })
    expect(await readInstallation(page)).toBeUndefined()
    const bundles = await hostRpc<Array<{ name: string }>>(page, 'pluginManager/listBundles')
    expect(bundles.some(bundle => bundle.name === PACKAGE)).toBe(false)
    expect(await hasActiveHostRow(page)).toBe(false)
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
    await session.close()
  } catch (error) {
    if (!session) throw error
    const artifacts = await session.captureFailureArtifacts('market-lifecycle')
    throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifacts}`, { cause: error })
  } finally {
    try {
      await session?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
    } finally {
      try {
        await gateway?.close()
      } finally {
        try {
          await skillHub[Symbol.asyncDispose]()
        } finally {
          await sandbox.cleanup()
        }
      }
    }
  }
}, 150_000)
