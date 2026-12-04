import type { Locator, Page } from 'playwright'
import { expect, it } from 'vitest'
import {
  createGoldenSandbox,
  launchGoldenElectron,
  type GoldenElectronSession,
} from '../support/electron-harness.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

const WAIT_MS = 15_000
const DEFERRED_RESIZE_NOTIFICATION = /^ResizeObserver loop completed with undelivered notifications\.$/u
const DEFERRED_RESIZE_DIAGNOSTIC = /^(?:console|uncaught-error) \| (?:Error: )?ResizeObserver loop completed with undelivered notifications\.(?: \| .*|$)/u

function rail(page: Page, id: string): Locator {
  return page.locator(`[data-omnimux-rail-item="${id}"]`)
}

async function signIn(session: GoldenElectronSession, gateway: ScriptedGateway): Promise<void> {
  await session.dismissPreviewNoticeIfPresent()
  await session.page.locator('button.omnimux-native-runtime-signin').click({ timeout: 30_000 })
  const dialog = session.page.locator('.omnimux-onboarding-login-dialog')
  await dialog.locator('.omnimux-onboarding-login-actions button.dshUk-Button-primary').click({ timeout: WAIT_MS })
  const device = await gateway.waitForDeviceCode(WAIT_MS)
  await session.waitForOpenedExternalUrl(url => url.startsWith(gateway.baseUrl) && url.includes(device.userCode), WAIT_MS)
  await rail(session.page, 'home').waitFor({ state: 'visible', timeout: 25_000 })
  await dialog.waitFor({ state: 'hidden', timeout: WAIT_MS })
}

function readWorkbenchTab(page: Page): Promise<{ tabId?: string; instanceId?: string } | undefined> {
  return page.evaluate(() => {
    const renderer = window as Window & {
      __omnimuxWorkbench?: { getActiveSurface(): { tabId?: string; instanceId?: string } }
    }
    const surface = renderer.__omnimuxWorkbench?.getActiveSurface()
    return surface && { tabId: surface.tabId, instanceId: surface.instanceId }
  })
}

async function returnHome(page: Page, tabId: string): Promise<void> {
  const activeTab = await readWorkbenchTab(page)
  expect(activeTab?.tabId).toBe(tabId)
  expect(activeTab?.instanceId).toEqual(expect.any(String))
  await rail(page, 'home').click({ timeout: WAIT_MS })
  await page.locator('html[data-omnimux-nav-view="home"]').waitFor({ state: 'attached', timeout: WAIT_MS })
  await page.locator('[data-sidebar-right-panel="fullscreen"]:visible').waitFor({ state: 'hidden', timeout: WAIT_MS })
  await page.locator('[data-composer-card] [contenteditable="true"]').waitFor({ state: 'visible', timeout: WAIT_MS })
  // The right panel can collapse according to session layout, but its tab survives Home.
  expect(await readWorkbenchTab(page)).toEqual(activeTab)
}

async function openMoreItem(page: Page, name: RegExp): Promise<void> {
  await rail(page, 'more').click({ timeout: WAIT_MS })
  await page.getByRole('menuitem', { name }).click({ timeout: WAIT_MS })
}

async function readStage(page: Page, path: string, activate: () => Promise<void>): Promise<Record<string, unknown>> {
  const [response] = await Promise.all([
    page.waitForResponse(candidate => {
      const url = new URL(candidate.url())
      return url.protocol === 'dsh-app:' && url.host === 'app' && url.pathname === path
        && candidate.request().method() === 'GET' && candidate.ok()
    }, { timeout: WAIT_MS }),
    activate(),
  ])
  const body = await response.json() as Record<string, unknown>
  expect(body, path).toEqual(expect.any(Object))
  return body
}

async function assertProjects(page: Page): Promise<void> {
  const stage = page.locator('.omnimux-workflow-library-page')
  const body = await readStage(page, '/omnimux-workflow/api/projects',
    () => rail(page, 'projects').click({ timeout: WAIT_MS }))
  expect(body.projects).toEqual([])
  const empty = stage.locator('.omnimux-workflow-library-empty:not([data-empty-kind])')
  await empty.waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await empty.getByRole('button', { name: /^(?:创建项目|Create Project)$/iu }).isEnabled()).toBe(true)
  expect(await stage.locator('.omnimux-workflow-library-error').count()).toBe(0)
  await returnHome(page, 'omnimux-workflow:library')
}

async function assertAssetsAndProducts(page: Page): Promise<void> {
  const stage = page.locator('.omnimux-assets-stage')
  const body = await readStage(page, '/omnimux/assets/state',
    () => rail(page, 'assets').click({ timeout: WAIT_MS }))
  expect(body).toMatchObject({ unchanged: false, assets: [], mappings: [] })
  await stage.locator('.omnimux-assets-empty').waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await stage.locator('.omnimux-assets-error').count()).toBe(0)

  const products = await readStage(page, '/omnimux/products/state',
    () => stage.getByRole('tab', { name: /^(?:产品库|Products)$/u }).click({ timeout: WAIT_MS }))
  expect(products.products).toEqual([])
  const productTab = stage.locator('.omnimux-assets-product-tab')
  await productTab.getByText(/^(?:暂无产品数据。|No products yet\.)/u).waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await productTab.locator('.omnimux-products-error').count()).toBe(0)
  await stage.getByRole('tab', { name: /^(?:本地|Local)$/u }).click({ timeout: WAIT_MS })
  await productTab.waitFor({ state: 'hidden', timeout: WAIT_MS })
  await returnHome(page, 'omnimux-assets:library')
}

async function assertInspiration(page: Page, gateway: ScriptedGateway): Promise<void> {
  const stage = page.locator('.omnimux-inspiration-stage')
  const body = await readStage(page, '/omnimux/inspiration',
    () => rail(page, 'inspiration').click({ timeout: WAIT_MS }))
  expect(body.items).toEqual([])
  await stage.getByRole('heading', { name: /^(?:灵感社区暂无数据|Inspiration community is empty)$/u })
    .waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await stage.locator('.omnimux-inspiration-gate, .omnimux-inspiration-error, .omnimux-inspiration-skeleton').count()).toBe(0)
  expect(gateway.getRequests().some(req => req.method === 'GET' && req.pathname === '/api/inspiration/v1/inspirations'
    && typeof req.headers.authorization === 'string')).toBe(true)
  await returnHome(page, 'omnimux-inspiration:library')
}

function catalogLabels(rows: unknown, mode: string): string[] {
  expect(rows, `${mode} model catalog`).toEqual(expect.any(Array))
  const entries = rows as Array<{ id?: string; label?: string }>
  const labels = entries.flatMap(row => typeof row?.id === 'string' && row.id ? [row.label || row.id] : [])
  expect(labels, `${mode} models with an ID`).not.toHaveLength(0)
  return labels
}

async function assertClipAndGeneration(page: Page): Promise<void> {
  await openMoreItem(page, /^(?:视频剪辑|Video Editing)$/iu)
  const studio = page.locator('.omnimux-clip-studio-entry')
  await studio.waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await studio.getAttribute('data-clip-mode')).toBe('standalone')
  const clipName = studio.locator('#omnimux-clip-project-name')
  await clipName.fill('Golden Clip Preview', { timeout: WAIT_MS })
  expect(await clipName.inputValue()).toBe('Golden Clip Preview')
  expect(await studio.locator('.omnimux-clip-error-boundary').count()).toBe(0)
  await returnHome(page, 'omnimux-clip:studio')

  const catalog = await readStage(page, '/omnimux/model-catalog',
    () => openMoreItem(page, /^(?:图像生成|Image Generation)$/iu))
  const imageLabels = catalogLabels(catalog.image, 'image')
  const videoLabels = catalogLabels(catalog.video, 'video')
  const viewer = page.locator('.omx-media-viewer')
  await viewer.locator('.omx-mv-empty-state').waitFor({ state: 'visible', timeout: WAIT_MS })
  const imageMode = viewer.getByRole('tab', { name: '图像', exact: true })
  const videoMode = viewer.getByRole('tab', { name: '视频', exact: true })
  const model = viewer.locator('#modelCascadeTriggerBtn')
  expect(await imageMode.getAttribute('aria-selected')).toBe('true')
  await expect.poll(() => model.getAttribute('title'), { timeout: WAIT_MS }).toBeOneOf(imageLabels)
  const prompt = viewer.locator('.omx-mv-composer-root textarea.omx-mv-prompt-textarea')
  await prompt.fill('A blue notebook beside a window', { timeout: WAIT_MS })
  expect(await prompt.inputValue()).toBe('A blue notebook beside a window')
  await prompt.clear()
  await videoMode.click({ timeout: WAIT_MS })
  expect(await videoMode.getAttribute('aria-selected')).toBe('true')
  await expect.poll(() => model.getAttribute('title'), { timeout: WAIT_MS }).toBeOneOf(videoLabels)
  await returnHome(page, 'omnimux:media-viewer')
}

async function assertLocalHostEntries(page: Page): Promise<void> {
  const { skills, plugins, browser } = await page.evaluate(async () => {
    // The Plaza opens remote Discover by default. Use its local inventory endpoints.
    const market = (method: 'list' | 'installedPlugins') => fetch('/omnimux-market', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method }),
    })
    const [skillsResponse, pluginsResponse, browserResponse] = await Promise.all([
      market('list'),
      market('installedPlugins'),
      fetch('/ext/bridge-status'),
    ])
    const skills = await skillsResponse.json()
    const plugins = await pluginsResponse.json()
    const browser = await browserResponse.json()
    return {
      skills: {
        status: skillsResponse.status,
        ok: skills.ok,
        itemsList: Array.isArray(skills.items),
        providersList: Array.isArray(skills.providerSlugs),
      },
      plugins: {
        status: pluginsResponse.status,
        ok: plugins.ok,
        installedIds: Array.isArray(plugins.items) ? plugins.items.flatMap((item: { id?: unknown; installed?: unknown }) =>
          item.installed === true && typeof item.id === 'string' ? [item.id] : []) : [],
      },
      browser: {
        status: browserResponse.status,
        connected: browser.connected,
        loopbackBridge: /^ws:\/\/127\.0\.0\.1:\d+\/ext\/bridge$/u.test(browser.wsUrl),
      },
    }
  })
  expect(skills).toEqual({ status: 200, ok: true, itemsList: true, providersList: true })
  expect(plugins).toMatchObject({
    status: 200,
    ok: true,
    installedIds: expect.arrayContaining(['omnimux-assets', 'omnimux-inspiration']),
  })
  // The bridge is serving, with no external browser extension in this fixture.
  expect(browser).toEqual({ status: 200, connected: false, loopbackBridge: true })
}

it('opens core preview stages from the signed-in desktop and reads their local Host state', async () => {
  const sandbox = createGoldenSandbox('core-preview-stages')
  let gateway: ScriptedGateway | undefined
  let session: GoldenElectronSession | undefined
  try {
    gateway = await ScriptedGateway.start()
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 1 })
    session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        // The pre-login Inspiration preflight can run before device sign-in.
        allowConsolePatterns: [
          /status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u,
          DEFERRED_RESIZE_NOTIFICATION,
        ],
        allowPageErrorPatterns: [DEFERRED_RESIZE_NOTIFICATION],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    await session.assertAllProductBundlesPresent()
    await signIn(session, gateway)
    await assertProjects(session.page)
    await assertAssetsAndProducts(session.page)
    await assertInspiration(session.page, gateway)
    await assertClipAndGeneration(session.page)
    await assertLocalHostEntries(session.page)
    expect(await session.page.locator('[data-slot-error]').count()).toBe(0)
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
    session.oracle.assertClean('core preview stages')
    // Chromium can defer a ResizeObserver notification between stage layouts.
    // Each destination above must still reach its real, interactive state.
    await session.close({ allowedDiagnosticPatterns: [DEFERRED_RESIZE_DIAGNOSTIC] })
  } catch (error) {
    if (!session) throw error
    const artifacts = await session.captureFailureArtifacts('core-preview-stages')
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
