import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { NextProfiles } from '../../src/profiles.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from '../support/electron-harness.ts'
import { hostJson, hostRpc, signInOfficial } from '../support/product-plugin-runtime.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

const PACKAGE = 'omnimux-golden-local-market-fixture'
const VERSION = '1.0.0'
const WAIT_MS = 20_000
const MARKET_API = '/api/community-market'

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

function nextMarketResponse<T>(page: Page, endpoint: string): Promise<T> {
  return page.waitForResponse(response =>
    new URL(response.url()).pathname === `${MARKET_API}/${endpoint}` && response.request().method() === 'POST',
  { timeout: WAIT_MS }).then(async response => {
    expect(response.ok(), `Market ${endpoint} returned HTTP ${response.status()}`).toBe(true)
    return await response.json() as T
  })
}

it('installs a local fixture and verifies disable and removal through Community Plugin Market', async () => {
  const sandbox = createGoldenSandbox('market-lifecycle')
  let session: GoldenElectronSession | undefined
  let gateway: ScriptedGateway | undefined
  try {
    const profiles = new NextProfiles(sandbox.desktopNextHome)
    const name = profiles.active
    const profile = profiles.ensure(name)
    profiles.setFeatures(name, { market: true, remoteControl: false })
    await writeFile(join(profile, '.npmrc'), 'offline=true\nignore-scripts=true\n')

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
    const { sources } = await hostJson<{ sources: Array<{ enabled: boolean }> }>(page, `${MARKET_API}/state`)
    expect(sources.some(source => source.enabled)).toBe(false)
    expect(await readInstallation(page)).toBeUndefined()
    const installed = await hostRpc<{ application: string }>(page, 'pluginManager/installBundle', { spec: fixture })
    expect(installed.application).toBe('applied')
    await expect.poll(() => hasActiveHostRow(page), { timeout: WAIT_MS }).toBe(true)

    await page.getByRole('button', { name: /^(?:插件市场|Plugin Market)$/u }).click({ timeout: WAIT_MS })
    const market = page.getByRole('dialog', { name: /^(?:社区插件市场|Community Plugin Market)$/u })
    const views = market.locator('.dshMarketViewSwitch')
    for (const name of [/^(?:发现|Discover)$/u, /^(?:可安装|Installable)$/u, /^(?:已安装|Installed)$/u, /^(?:来源|Sources)$/u]) {
      await views.getByRole('button', { name }).waitFor({ state: 'visible', timeout: WAIT_MS })
    }
    await views.getByRole('button', { name: /^(?:已安装|Installed)$/u }).click({ timeout: WAIT_MS })
    const card = market.getByRole('article').filter({ has: page.getByRole('heading', { name: PACKAGE, exact: true }) })
    await card.waitFor({ state: 'visible', timeout: WAIT_MS })
    const toggle = card.getByRole('switch', { name: new RegExp(PACKAGE, 'u') })
    expect(await toggle.getAttribute('aria-checked')).toBe('true')
    expect(await readInstallation(page)).toMatchObject({ enabled: true, version: VERSION, removable: true })

    const [toggled] = await Promise.all([
      nextMarketResponse<{ application: string; enabled: boolean }>(page, 'installations/enabled'),
      toggle.click({ timeout: WAIT_MS }),
    ])
    expect(toggled).toMatchObject({ application: 'applied', enabled: false })
    await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: WAIT_MS }).toBe('false')
    expect(await readInstallation(page)).toMatchObject({ enabled: false, version: VERSION })
    await expect.poll(() => hasActiveHostRow(page), { timeout: WAIT_MS }).toBe(false)

    await card.getByRole('button', { name: /^(?:卸载|Uninstall):/u }).click({ timeout: WAIT_MS })
    const confirmation = page.getByRole('dialog', { name: /^(?:确认卸载插件|Confirm plugin removal)$/u })
    await confirmation.getByText(PACKAGE, { exact: true }).first().waitFor({ state: 'visible', timeout: WAIT_MS })
    const [removed] = await Promise.all([
      nextMarketResponse<{ packageName: string; application: string }>(page, 'operations/execute'),
      confirmation.getByRole('button', { name: /^(?:确认卸载|Confirm uninstall)$/u }).click({ timeout: WAIT_MS }),
    ])
    expect(removed).toMatchObject({ packageName: PACKAGE, application: 'applied' })
    await card.waitFor({ state: 'hidden', timeout: WAIT_MS })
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
        await sandbox.cleanup()
      }
    }
  }
}, 150_000)
