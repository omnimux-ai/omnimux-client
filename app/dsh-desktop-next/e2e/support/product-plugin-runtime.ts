import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import type { GoldenElectronSession } from './electron-harness.ts'
import type { ScriptedGateway } from './scripted-gateway.ts'

type PluginTiers = Record<'infrastructure' | 'preview' | 'beta' | 'alpha' | 'retired', string[]>
interface Bundle {
  name: string
  version?: string
  enabled: boolean
  availability: 'installation' | 'profile' | 'missing'
  error?: unknown
  rows: Array<{ moduleName: string; entryId?: string }>
}
interface Plugin {
  entryId: string
  moduleName: string
  enabled: boolean
  fiberPhase: string
}

const repo = resolve(import.meta.dirname, '../../../..')
export const { tiers } = JSON.parse(readFileSync(resolve(repo, 'app/config/plugin-tiers.json'), 'utf8')) as {
  tiers: PluginTiers
}
const { dsh: target } = JSON.parse(readFileSync(resolve(repo, 'dsh-version.json'), 'utf8')) as {
  dsh: { sourceVersion: string; commit: string }
}

export async function assertPinnedHost(page: Page): Promise<void> {
  // Electron creates the window before the asynchronous Host bootstrap finishes.
  const release = await page.waitForFunction(() => {
    const renderer = window as Window & { __DSH_BOOT__?: { release?: { version?: string; commit?: string } } }
    return renderer.__DSH_BOOT__?.release
  }, undefined, { timeout: 55_000 }).then(handle => handle.jsonValue())
  expect(release?.version, 'running Host version').toBe(target.sourceVersion)
  expect(release?.commit, 'running Host commit').toBeOneOf([target.commit, target.commit.slice(0, 7)])
}

export async function signInOfficial(session: GoldenElectronSession, gateway: ScriptedGateway): Promise<void> {
  await assertPinnedHost(session.page)
  await session.dismissPreviewNoticeIfPresent()
  await session.page.locator('button.omnimux-native-runtime-signin').click({ timeout: 30_000 })
  const dialog = session.page.locator('.omnimux-onboarding-login-dialog')
  await dialog.locator('.omnimux-onboarding-login-actions button.dshUk-Button-primary').click({ timeout: 15_000 })
  const device = await gateway.waitForDeviceCode(15_000)
  await session.waitForOpenedExternalUrl(url => url.startsWith(gateway.baseUrl) && url.includes(device.userCode), 15_000)
  await session.page.locator('[data-omnimux-rail-item="home"]').waitFor({ state: 'visible', timeout: 25_000 })
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 })
}

/** Exercise the same-origin connection used by the native Electron window. */
export async function hostJson<T>(page: Page, path: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await page.evaluate(async ({ path, body, method }) => {
    const result = await fetch(path, body === undefined ? undefined : {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: result.status, body: await result.json() }
  }, { path, body, method })
  expect(response.status, `${path} returned ${response.status}`).toBeGreaterThanOrEqual(200)
  expect(response.status, `${path} returned ${response.status}`).toBeLessThan(300)
  expect((response.body as { ok?: boolean })?.ok, `${path} rejected the operation`).not.toBe(false)
  return response.body as T
}

export async function hostRpc<T>(page: Page, method: string, args = {}): Promise<T> {
  const response = await hostJson<{ result: { ok: boolean; value: T } }>(page, `/api/${method}`, {
    type: 'client-request',
    rpcId: crypto.randomUUID(),
    method,
    payload: { args },
  })
  expect(response.result?.ok, method).toBe(true)
  return response.result.value
}

export async function createProductProject(page: Page, title: string): Promise<{ id: string; path: string; title: string }> {
  await page.locator('[data-omnimux-rail-item="projects"]').click({ timeout: 15_000 })
  await page.locator('.omnimux-workflow-library-empty:not([data-empty-kind])')
    .getByRole('button', { name: /^(?:创建项目|Create Project)$/iu }).click({ timeout: 15_000 })
  const input = page.locator('#omnimux-new-local-project-name')
  await input.fill(title, { timeout: 15_000 })
  await input.press('Enter')
  await page.locator('[data-omnimux-canvas-tab]').waitFor({ state: 'visible', timeout: 30_000 })
  const { projects } = await hostJson<{ projects: Array<{ id: string; path: string; title: string }> }>(
    page, '/omnimux-workflow/api/projects',
  )
  const project = projects.find(row => row.title === title)
  if (project === undefined) throw new Error('The saved project is missing from the Host project library')
  return project
}

export async function assertProductBundleStates(page: Page, internalEnabled: boolean): Promise<void> {
  await assertPinnedHost(page)
  const [bundles, plugins, clientEntries] = await Promise.all([
    hostRpc<Bundle[]>(page, 'pluginManager/listBundles'),
    hostRpc<Plugin[]>(page, 'pluginManager/listPlugins'),
    page.evaluate(() => {
      const renderer = window as Window & { __DSH_BOOT__?: { entries?: Array<{ id: string; rev: string }> } }
      return (renderer.__DSH_BOOT__?.entries ?? []).filter(entry => entry.rev.length > 0).map(entry => entry.id)
    }),
  ])
  const internal = [...tiers.beta, ...tiers.alpha]
  const selected = [...tiers.infrastructure, ...tiers.preview, ...(internalEnabled ? internal : [])]
  for (const name of selected) {
    const bundle = bundles.find(row => row.name === name)
    expect(bundle, name).toMatchObject({ enabled: true, version: expect.any(String) })
    if (!bundle) throw new Error(`Host did not return bundle ${name}`)
    expect(bundle.error, name).toBeUndefined()
    expect(bundle.availability, name).not.toBe('missing')
    if (name.startsWith('omnimux')) {
      const manifest = JSON.parse(readFileSync(resolve(repo, 'plugins/plugins', name, 'package.json'), 'utf8')) as {
        version: string
        dsh?: { client?: unknown }
      }
      expect(bundle.version, name).toBe(manifest.version)
      if (manifest.dsh?.client !== undefined) expect(clientEntries, name).toContain(name)
    }
    const entries = bundle.rows.filter(row => row.moduleName === name)
    expect(entries, name).toHaveLength(1)
    const entryId = entries[0]!.entryId
    expect(entryId, name).toEqual(expect.any(String))
    expect(plugins.find(row => row.entryId === entryId), name).toMatchObject({
      moduleName: name,
      fiberPhase: 'active',
      enabled: true,
    })
  }
  if (!internalEnabled) {
    for (const name of tiers.beta) {
      expect(bundles.find(row => row.name === name), name).toMatchObject({ enabled: false, availability: 'installation' })
    }
    for (const name of tiers.alpha) expect(bundles.find(row => row.name === name), name).toBeUndefined()
  }
  for (const name of tiers.retired) {
    expect(bundles.some(row => row.name === name), name).toBe(false)
    expect(plugins.some(row => row.moduleName === name), name).toBe(false)
  }
}
