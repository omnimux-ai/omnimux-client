import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page, Request } from 'playwright'
import { expect, it } from 'vitest'
import {
  createGoldenSandbox,
  launchGoldenElectron,
  type GoldenElectronSession,
} from '../support/electron-harness.ts'
import { assertPinnedHost, assertProductBundleStates, createProductProject, hostJson, signInOfficial } from '../support/product-plugin-runtime.ts'
import { executeCanvasNode, reopenCanvasNode } from '../support/workflow-roundtrip.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

const WAIT_MS = 15_000
const PROJECT_NAME = 'Golden Canvas Project'
const ASSET_NAME = 'Golden Solid Color'
const PRODUCT_NAME = 'Golden Desktop Product'
const COLLECTION_NAME = 'Golden Collection'
const DEFERRED_RESIZE_NOTIFICATION = /^ResizeObserver loop completed with undelivered notifications\.$/u
const DEFERRED_RESIZE_DIAGNOSTIC = /^(?:console|uncaught-error(?:\.repeated)?) \| (?:Error: )?ResizeObserver loop completed with undelivered notifications\.(?: \| .*|$)/u

function rail(page: Page, id: string): Locator {
  return page.locator(`[data-omnimux-rail-item="${id}"]`)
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
      const target = new URL(path, 'dsh-app://app')
      return url.protocol === target.protocol && url.host === target.host && url.pathname === target.pathname
        && [...target.searchParams].every(([name, value]) => url.searchParams.get(name) === value)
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
  const body = await readStage(page, '/omnimux-workflow/api/projects?covers=none',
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
  // First-run prompt initialization writes managed folders asynchronously.
  await hostJson(page, '/omnimux/assets/quick-prompts')
  const body = await readStage(page, '/omnimux/assets/state',
    () => rail(page, 'assets').click({ timeout: WAIT_MS }))
  expect(body).toMatchObject({ unchanged: false, mappings: [] })
  const folders = [['通用', '常用提示词'], ['研发', '提示词 研发'], ['排查', '提示词 排查']] as const
  expect(body.assets).toHaveLength(folders.length)
  for (const [group, name] of folders) {
    expect(body.assets).toContainEqual(expect.objectContaining({
      name, type: 'knowledge', tags: ['quick-prompts', group],
      source: `quick-prompts:group:${encodeURIComponent(group)}`,
      files: [expect.objectContaining({ kind: 'directory' })],
    }))
    await stage.locator('[data-asset-id][data-type="knowledge"]').getByText(name, { exact: true })
      .waitFor({ state: 'visible', timeout: WAIT_MS })
  }
  await stage.getByRole('button', { name: /^(?:场景|Scenes)$/u }).click({ timeout: WAIT_MS })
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

const CLIP_PROJECT_NAME = 'Golden Clip Preview'
const CLIP_PROJECT_ROUTE = /^\/omnimux-clip\/api\/projects\/[^/]+$/u

async function assertClipAndGeneration(page: Page): Promise<string> {
  await openMoreItem(page, /^(?:视频剪辑|Video Editing)$/iu)
  const studio = page.locator('.omnimux-clip-studio-entry')
  await studio.waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await studio.getAttribute('data-clip-mode')).toBe('standalone')
  const clipName = studio.locator('#omnimux-clip-project-name')
  await clipName.fill(CLIP_PROJECT_NAME, { timeout: WAIT_MS })
  expect(await clipName.inputValue()).toBe(CLIP_PROJECT_NAME)
  const readsBeforeSave = new Set<string>()
  const trackProjectRead = (request: Request) => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'GET' && CLIP_PROJECT_ROUTE.test(pathname)) readsBeforeSave.add(pathname)
  }
  page.on('request', trackProjectRead)
  let projectId: string
  try {
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'PUT'
        && CLIP_PROJECT_ROUTE.test(new URL(response.url()).pathname), { timeout: 30_000 }),
      studio.getByRole('button', { name: /^(?:创建并进入编辑器|Create and open editor)$/u }).click({ timeout: WAIT_MS }),
    ])
    const { pathname } = new URL(saved.url())
    expect(saved.status()).toBe(200)
    expect(saved.request().postDataJSON()).toMatchObject({ expectedRevision: 0 })
    expect(readsBeforeSave.has(pathname), 'Host reads before the first Clip save').toBe(false)
    const stored = await hostJson<{ project: { id: string; name: string }; revision: number }>(page, pathname)
    const id = pathname.split('/').at(-1)
    expect(id).toBeTruthy()
    expect(stored.project).toMatchObject({ id, name: CLIP_PROJECT_NAME })
    expect(stored.revision).toBeGreaterThan(0)
    projectId = stored.project.id
    await studio.locator('.workspace-timeline-toolbar').waitFor({ state: 'visible', timeout: 30_000 })
  } finally {
    page.off('request', trackProjectRead)
  }
  expect(await studio.locator('.omnimux-clip-error-boundary').count()).toBe(0)
  await returnHome(page, 'omnimux-clip:studio')

  const catalog = await readStage(page, '/omnimux/model-catalog',
    () => openMoreItem(page, /^(?:图像生成|Image Generation)$/iu))
  const imageLabels = catalogLabels(catalog.image, 'image')
  const videoLabels = catalogLabels(catalog.video, 'video')
  const viewer = page.locator('.omx-media-viewer')
  await viewer.locator('[data-omx-prompt-library="true"]').waitFor({ state: 'visible', timeout: WAIT_MS })
  await viewer.locator('[data-omx-prompt-card]').first().waitFor({ state: 'visible', timeout: WAIT_MS })
  await viewer.getByRole('tab', { name: /^(?:画布|Canvas)$/u }).click({ timeout: WAIT_MS })
  await viewer.locator('.omx-mv-empty-state').waitFor({ state: 'visible', timeout: WAIT_MS })
  const imageMode = viewer.getByRole('tab', { name: '图像', exact: true })
  const videoMode = viewer.getByRole('tab', { name: '视频', exact: true })
  const model = viewer.locator('#modelCascadeTriggerBtn')
  expect(await imageMode.getAttribute('aria-selected')).toBe('true')
  await expect.poll(() => model.getAttribute('title'), { timeout: WAIT_MS }).toBeOneOf(imageLabels)
  const prompt = viewer.locator('.omx-mv-composer-root .omx-mv-prompt-textarea')
  await prompt.fill('A blue notebook beside a window', { timeout: WAIT_MS })
  expect(await prompt.textContent()).toBe('A blue notebook beside a window')
  await prompt.clear()
  await videoMode.click({ timeout: WAIT_MS })
  expect(await videoMode.getAttribute('aria-selected')).toBe('true')
  await expect.poll(() => model.getAttribute('title'), { timeout: WAIT_MS }).toBeOneOf(videoLabels)
  await returnHome(page, 'omnimux:media-viewer')
  return projectId
}

async function reopenClipProject(page: Page, projectId: string, output?: string) {
  await openMoreItem(page, /^(?:视频剪辑|Video Editing)$/iu)
  const studio = page.locator('.omnimux-clip-studio-entry')
  const timeline = studio.locator('.workspace-timeline-toolbar')
  const existing = studio.locator('.omnimux-clip-existing-projects')
  await existing.or(timeline).first().waitFor({ state: 'visible', timeout: WAIT_MS })
  if (await existing.isVisible()) {
    await existing.getByRole('button', { name: /^(?:全部|All)$/u }).click({ timeout: WAIT_MS })
    await existing.getByRole('button').filter({
      has: page.getByText(CLIP_PROJECT_NAME, { exact: true }),
    }).click({ timeout: WAIT_MS })
  }
  await timeline.waitFor({ state: 'visible', timeout: 30_000 })
  expect(await studio.getAttribute('data-clip-project-id')).toBe(projectId)
  if (output) await page.screenshot({ path: join(output, 'clip-reopened.png'), animations: 'disabled' })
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

/** Exercise the desktop's one-use file selection in an offscreen Electron window. */
async function stageProductImage(page: Page, imagePath: string) {
  const client = await page.context().newCDPSession(page)
  try {
    // Let the desktop preload observe the native drop without navigating the open canvas.
    // Keep dragover prevented across the entire sequence: Chromium emits a second dragover
    // during drop, and an unhandled one falls through to dropEffect='none' and cancels drop.
    await page.evaluate(() => {
      const state = { controller: new AbortController(), dropped: false }
      const win = window as Window & { __omnimuxDropFixture?: typeof state }
      win.__omnimuxDropFixture?.controller.abort()
      win.__omnimuxDropFixture = state
      window.addEventListener('dragover', event => event.preventDefault(), {
        capture: true,
        signal: state.controller.signal,
      })
      window.addEventListener('drop', event => {
        state.dropped = true
        event.preventDefault()
        event.stopPropagation()
      }, {
        capture: true,
        signal: state.controller.signal,
      })
    })
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await client.send('Input.dispatchDragEvent', {
        type, x: 10, y: 10, data: { items: [], files: [imagePath], dragOperationsMask: 1 },
      })
    }
    const dropped = await page.evaluate(() => {
      const win = window as Window & { __omnimuxDropFixture?: { dropped: boolean } }
      return win.__omnimuxDropFixture?.dropped === true
    })
    expect(dropped, 'CDP native drop event fired').toBe(true)
  } finally {
    try {
      if (!page.isClosed()) {
        await page.evaluate(() => {
          const win = window as Window & { __omnimuxDropFixture?: { controller: AbortController } }
          win.__omnimuxDropFixture?.controller.abort()
          delete win.__omnimuxDropFixture
        })
      }
    } finally {
      await client.detach()
    }
  }
  const { media } = await hostJson<{ media: Array<{ id: string; real_path: string }> }>(
    page, '/omnimux/products/media/stage', { paths: [imagePath] },
  )
  expect(media).toHaveLength(1)
  expect(media[0]!.real_path).toEqual(expect.any(String))
  expect(media[0]!.real_path).not.toBe(imagePath)
  return media
}

async function createLocalRecords(page: Page, projectPath: string, workspaceId: string) {
  const imported = await page.evaluate(async workspace => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 8
    const context = canvas.getContext('2d')!
    context.fillStyle = 'steelblue'
    context.fillRect(0, 0, 8, 8)
    const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!image) throw new Error('Could not encode the fixture image')
    const response = await fetch(`/omnimux-workflow/api/workspaces/${encodeURIComponent(workspace)}/assets/media-bytes`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-media-name': 'golden-color.png' },
      body: image,
    })
    return { status: response.status, body: await response.json() as { item?: { relative_path: string } } }
  }, workspaceId)
  expect(imported.status).toBe(201)
  const imagePath = await realpath(join(projectPath, imported.body.item!.relative_path))
  const { asset } = await hostJson<{ asset: { id: string; files: Array<{ id: string }> } }>(page, '/omnimux/assets/library', {
    name: ASSET_NAME,
    files: [{ real_path: imagePath }],
  })
  expect(asset.files).toHaveLength(1)
  const { product } = await hostJson<{ product: { id: string; media: Array<{ id: string }> } }>(page, '/omnimux/products', {
    name: PRODUCT_NAME,
    kind: 'physical',
    media: await stageProductImage(page, imagePath),
  })
  expect(product.media).toHaveLength(1)
  const inspirationPath = '/omnimux/inspiration/local'
  const { data: first } = await hostJson<{ data: { id: string } }>(page, inspirationPath, { title: 'Golden Source One' })
  const { data: second } = await hostJson<{ data: { id: string } }>(page, inspirationPath, { title: 'Golden Source Two' })
  const { data: collection } = await hostJson<{ data: { id: string } }>(page, `${inspirationPath}/collections`, {
    title: COLLECTION_NAME,
    item_ids: [first.id, second.id],
  })
  return { asset, product, collection }
}

async function assertImagePreview(page: Page, url: string): Promise<void> {
  const info = await page.evaluate(async preview => {
    const response = await fetch(preview)
    const bitmap = await createImageBitmap(await response.blob())
    try { return { status: response.status, width: bitmap.width, height: bitmap.height } }
    finally { bitmap.close() }
  }, url)
  expect(info).toEqual({ status: 200, width: 8, height: 8 })
}

async function assertLocalRecordsAfterRestart(page: Page, records: Awaited<ReturnType<typeof createLocalRecords>>): Promise<void> {
  const asset = await hostJson<{ assets: Array<{ id: string; name: string }> }>(page, '/omnimux/assets/state')
  expect(asset.assets).toContainEqual(expect.objectContaining({ id: records.asset.id, name: ASSET_NAME }))
  const file = records.asset.files[0]!
  await assertImagePreview(page, `/omnimux/assets/library/preview?${new URLSearchParams({ id: records.asset.id, file: file.id })}`)

  const product = await hostJson<{ product: { id: string; name: string; media: Array<{ id: string }> } }>(
    page, `/omnimux/products/${encodeURIComponent(records.product.id)}/media`,
  )
  expect(product).toMatchObject({ product: { id: records.product.id, name: PRODUCT_NAME }, media: [records.product.media[0]] })
  await assertImagePreview(page, `/omnimux/products/${encodeURIComponent(records.product.id)}?${new URLSearchParams({ preview: records.product.media[0]!.id })}`)
  const collections = await hostJson<{ data: { collections: Array<{ id: string; title: string }> } }>(
    page, '/omnimux/inspiration/local/collections',
  )
  expect(collections.data.collections).toContainEqual(expect.objectContaining({ id: records.collection.id, title: COLLECTION_NAME }))

  await rail(page, 'projects').click({ timeout: WAIT_MS })
  await page.locator('.omnimux-workflow-library-page').getByText(PROJECT_NAME, { exact: true })
    .waitFor({ state: 'visible', timeout: WAIT_MS })
}

it('opens core preview stages from the signed-in desktop and reads their local Host state', async () => {
  const sandbox = createGoldenSandbox('core-preview-stages')
  let gateway: ScriptedGateway | undefined
  let session: GoldenElectronSession | undefined
  try {
    gateway = await ScriptedGateway.start()
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 1 })
    const launch = (gatewayBaseUrl: string) => launchGoldenElectron(sandbox, {
      gatewayBaseUrl,
      env: { OMNIMUX_WORKFLOW_GATEWAY: 'mock' },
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
    session = await launch(gateway.baseUrl)
    await session.assertAllProductBundlesPresent()
    await assertPinnedHost(session.page)
    expect(await session.getOpenedExternalUrls()).toEqual([])
    await signInOfficial(session, gateway)
    const output = process.env.OMNIMUX_E2E_ARTIFACT_DIR
    if (output) {
      await mkdir(output, { recursive: true })
      await session.page.screenshot({ path: join(output, 'empty-session.png'), animations: 'disabled' })
    }
    expect(await session.page.locator('[data-composer-seat] [data-omnimux-brand]').count()).toBe(0)
    await assertProductBundleStates(session.page, false)
    await assertProjects(session.page)
    await assertAssetsAndProducts(session.page)
    await assertInspiration(session.page, gateway)
    const clipProjectId = await assertClipAndGeneration(session.page)
    await assertLocalHostEntries(session.page)
    const project = await createProductProject(session.page, PROJECT_NAME)
    const workspaceId = await executeCanvasNode(session.page)
    const records = await createLocalRecords(session.page, project.path, workspaceId)
    expect(await session.page.locator('[data-slot-error]').count()).toBe(0)
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
    session.oracle.assertClean('core preview stages')
    // Chromium can defer a ResizeObserver notification between stage layouts.
    // Each destination above must still reach its real, interactive state.
    await session.close({ allowedDiagnosticPatterns: [DEFERRED_RESIZE_DIAGNOSTIC] })
    session = await launch(gateway.baseUrl)
    await rail(session.page, 'home').waitFor({ state: 'visible', timeout: 30_000 })
    await assertLocalRecordsAfterRestart(session.page, records)
    await reopenCanvasNode(session.page, PROJECT_NAME, workspaceId)
    await returnHome(session.page, 'omnimux-workflow:canvas')
    await reopenClipProject(session.page, clipProjectId, output)
    session.oracle.assertClean('after reopening the saved Clip project')
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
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
}, 210_000)
