import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  enableBundleInProfileManifest,
  sendComposerPrompt,
  waitForResponseText,
} from '../support/bots-m1-flow.ts'
import { ensureWorkspaceComposer } from '../support/choose-workspace.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from '../support/electron-harness.ts'
import { assertPinnedHost, hostJson, signInOfficial } from '../support/product-plugin-runtime.ts'
import { getTurnPromptText, ScriptedGateway, type RecordedChatRequest } from '../support/scripted-gateway.ts'

const WAIT_MS = 20_000
const TREND_ID = 'golden_trend_coffee'
const TREND_TITLE = 'Golden rainy morning coffee'
const SOCIAL_TAB = 'omnimux-social:workbench'
const ANALYTICS_LABEL = /^(?:增长复盘|Analytics)$/u
const SCHEDULE_LABEL = /^(?:内容排期|Schedule)$/u

async function capture(page: Page, name: string): Promise<void> {
  const dir = process.env.OMNIMUX_E2E_ARTIFACT_DIR
  if (!dir) return
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: join(dir, `active-paths-${name}.png`), animations: 'disabled' })
}

async function openAssetsBesideChat(page: Page): Promise<void> {
  await page.locator('[data-omnimux-rail-item="assets"]').click({ timeout: WAIT_MS })
  await page.locator('.omnimux-assets-stage:visible').waitFor({ state: 'visible', timeout: WAIT_MS })
  const exitFullscreen = page.locator('button[data-sidebar-right-mode="push"]:visible')
  if (await exitFullscreen.count()) await exitFullscreen.click({ timeout: WAIT_MS })
  await page.locator('[data-sidebar-right-panel="push"][data-sidebar-right-open]:visible')
    .waitFor({ state: 'visible', timeout: WAIT_MS })
  await page.locator('[data-composer-card] [contenteditable="true"]:visible')
    .waitFor({ state: 'visible', timeout: WAIT_MS })
}

async function assertHomeTrending(page: Page, gateway: ScriptedGateway): Promise<void> {
  const listRequests: URL[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.pathname === '/omnimux/inspiration') listRequests.push(url)
  })

  await ensureWorkspaceComposer(page)
  const explore = page.locator('[data-omnimux-explore-section]:visible')
  const openTrending = explore.locator('button[data-primary-tab="trending"]')
  await openTrending.waitFor({ state: 'visible', timeout: WAIT_MS })
  const chatCount = gateway.getChatRequests().length

  const [response] = await Promise.all([
    page.waitForResponse(candidate => {
      const url = new URL(candidate.url())
      return url.pathname === '/omnimux/inspiration'
        && url.searchParams.get('sort') === 'views'
        && url.searchParams.get('projection') === 'lean'
        && candidate.ok()
    }, { timeout: WAIT_MS }),
    openTrending.click({ timeout: WAIT_MS }),
  ])
  expect(JSON.stringify(await response.json())).toContain(TREND_ID)
  expect(gateway.getRequests().filter(({ method, pathname, url }) =>
    method === 'GET' && pathname === '/api/inspiration/v1/inspirations'
      && new URL(url, gateway.baseUrl).searchParams.get('type') === 'video').length,
    'the hidden trends feed never fetched video rows',
  ).toBe(0)
  expect(listRequests.every(url => url.searchParams.get('projection') === 'lean')).toBe(true)

  const card = explore.locator('[data-library-lane="trending"]').filter({ hasText: TREND_TITLE })
  const recreate = card.locator('.omnimux-trending-recreate-btn')
  const editor = page.locator('[data-composer-card] [contenteditable="true"]:visible')
  const attachment = page.locator('[data-omnimux-attachments-dock] [data-omnimux-attachment-id]')
    .filter({ hasText: TREND_TITLE })
  const clickRecreate = async () => {
    await card.hover({ timeout: WAIT_MS })
    await recreate.click({ timeout: WAIT_MS })
  }

  await clickRecreate()
  await expect.poll(() => editor.innerText(), { timeout: WAIT_MS }).toContain(`#${TREND_ID}`)
  await attachment.waitFor({ state: 'visible', timeout: WAIT_MS })
  await capture(page, 'trending-draft')
  await clickRecreate()
  await expect.poll(async () => (await editor.innerText()).trim(), { timeout: WAIT_MS }).toBe('')
  await attachment.waitFor({ state: 'detached', timeout: WAIT_MS })

  await clickRecreate()
  await attachment.waitFor({ state: 'visible', timeout: WAIT_MS })
  await openAssetsBesideChat(page)
  await explore.waitFor({ state: 'hidden', timeout: WAIT_MS })
  expect(await editor.innerText()).toContain(`#${TREND_ID}`)
  await attachment.waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(gateway.getChatRequests().length, 'replicate remains a draft').toBe(chatCount)
  expect(listRequests.every(url => url.searchParams.get('projection') === 'lean')).toBe(true)
}

async function openGrowthReviewByTool(page: Page, gateway: ScriptedGateway, id: string): Promise<void> {
  const prompt = `Open the growth review for the ${id} check.`
  const callId = `call_golden_social_${id}`
  const done = `Growth review request ${id} finished.`
  const matches = (request: RecordedChatRequest) => getTurnPromptText(request) === prompt
  const result = (request: RecordedChatRequest) => request.messages.find(message =>
    message.role === 'tool' && message.tool_call_id === callId)

  gateway.addChatRule({
    match: request => matches(request) && result(request) !== undefined,
    chunks: [done],
  })
  gateway.addChatRule({
    match: matches,
    chunks: [],
    toolCalls: [{
      id: callId,
      name: 'workbench_open_tab',
      arguments: { tabId: SOCIAL_TAB, reason: 'Review social growth', view: { pageId: 'analytics' } },
    }],
    finishReason: 'tool_calls',
  })

  await sendComposerPrompt(page, prompt)
  const receipt = await gateway.waitForChatRequest(request => matches(request) && result(request) !== undefined, WAIT_MS)
  const tool = receipt.tools?.find(candidate => (
    candidate as { function?: { name?: string } } | null
  )?.function?.name === 'workbench_open_tab') as {
    function?: { parameters?: { properties?: { tabId?: { enum?: string[] } } } }
  } | undefined
  expect(tool?.function?.parameters?.properties?.tabId?.enum).toContain(SOCIAL_TAB)
  expect(tool?.function?.parameters?.properties?.tabId?.enum).not.toContain('omnimux-analytics:library')
  const content = result(receipt)?.content
  expect(typeof content === 'string' ? JSON.parse(content) : content).toMatchObject({
    ok: true, applied: true, code: 'opened',
  })
  await waitForResponseText(page, done, WAIT_MS)
}

async function socialLayoutFailures(page: Page, narrow: boolean): Promise<string[]> {
  const stage = page.locator('.omnimux-social-stage:visible')
  const heading = stage.getByRole('heading', { name: /^(?:社媒运营|Social Ops)$/u })
  const diagnostic = stage.locator('[data-stage-runtime-error="true"]')
  await heading.waitFor({ state: 'visible', timeout: WAIT_MS })
  await diagnostic.waitFor({ state: 'visible', timeout: WAIT_MS })
  const failures = await stage.evaluate((root, narrow) => {
    const header = root.querySelector('header')
    const heading = header?.querySelector('h1')
    const actions = header?.querySelector('.omnimux-social-header-actions')
    const detail = root.querySelector('[data-stage-runtime-error="true"]')
    const notice = detail?.closest('[role="alert"]')
    if (!heading || !actions || !detail || !notice) throw new Error('Missing social layout anchors')

    function overflows(text: Element, boundary: Element): boolean {
      const range = document.createRange()
      range.selectNodeContents(text)
      const frame = boundary.getBoundingClientRect()
      return Array.from(range.getClientRects()).some(rect => rect.left < frame.left - 1 || rect.right > frame.right + 1)
    }

    const problems: string[] = []
    if (overflows(heading, heading)) problems.push('标题被截断')
    if (overflows(detail, notice)) problems.push('诊断文本越过提示框')
    const titleRect = heading.getBoundingClientRect()
    const actionsRect = actions.getBoundingClientRect()
    if (!narrow && (actionsRect.left < titleRect.right || actionsRect.top >= titleRect.bottom)) {
      problems.push('普通宽度的页头失去单行布局')
    }
    return problems
  }, narrow)

  if (narrow) {
    const activity = stage.locator('[data-activity-trigger="true"]')
    const panel = stage.locator('[data-activity-popover="true"]')
    await activity.click({ timeout: WAIT_MS })
    await panel.waitFor({ state: 'visible', timeout: WAIT_MS })
    const panelFits = await panel.evaluate(node => {
      const stage = node.closest('.omnimux-social-stage')?.getBoundingClientRect()
      const panel = node.getBoundingClientRect()
      return Boolean(stage && panel.left >= stage.left && panel.right <= stage.right &&
        node.contains(document.elementFromPoint(panel.left + 12, panel.top + 12)))
    })
    if (!panelFits) failures.push('后台任务浮层离开社媒工作台或被遮挡')
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden', timeout: WAIT_MS })

    const drawer = page.locator('[data-env-settings-drawer="true"]')
    for (const open of [stage.locator('[data-open-env-settings="true"]'), stage.getByRole('button', { name: /^(?:前往运行(?:设置|环境)|Open runtime)$/u })]) {
      await open.click({ timeout: WAIT_MS })
      await drawer.waitFor({ state: 'visible', timeout: WAIT_MS })
      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'hidden', timeout: WAIT_MS })
    }
  }
  return failures
}

async function assertSocialAnalytics(session: GoldenElectronSession, gateway: ScriptedGateway): Promise<void> {
  const { page, oracle } = session
  await ensureWorkspaceComposer(page)
  await openAssetsBesideChat(page)
  const stage = page.locator('.omnimux-social-stage:visible')
  const analytics = stage.locator('[data-active-tab="analytics"]')
  const growthTab = stage.getByRole('tab', { name: ANALYTICS_LABEL })
  const scheduleTab = stage.getByRole('tab', { name: SCHEDULE_LABEL })
  const occurrence = () => stage.evaluate(node =>
    node.closest('[data-sidebar-right-occurrence]')?.getAttribute('data-sidebar-right-occurrence'))
  expect(await stage.count()).toBe(0)

  await openGrowthReviewByTool(page, gateway, 'initial')
  await analytics.waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await growthTab.getAttribute('aria-selected')).toBe('true')
  const originalOccurrence = await occurrence()
  expect(originalOccurrence).toBeTypeOf('string')
  oracle.assertClean('after the first growth review navigation')
  await capture(page, 'growth-review-light')
  const wideLayout = await socialLayoutFailures(page, false)

  await scheduleTab.click({ timeout: WAIT_MS })
  await stage.locator('[data-active-tab="publish"]').waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await scheduleTab.getAttribute('aria-selected')).toBe('true')
  await openGrowthReviewByTool(page, gateway, 'reuse')
  await analytics.waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await growthTab.getAttribute('aria-selected')).toBe('true')
  expect(await occurrence()).toBe(originalOccurrence)

  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'), undefined, { timeout: WAIT_MS })
  oracle.assertClean('after reusing the growth review tab in dark mode')
  await capture(page, 'growth-review-dark')
  await page.locator('button[data-sidebar-right-mode="fullscreen"]:visible').click({ timeout: WAIT_MS })
  await page.setViewportSize({ width: 390, height: 844 })
  await analytics.waitFor({ state: 'visible', timeout: WAIT_MS })
  await growthTab.click({ trial: true, timeout: WAIT_MS })
  await capture(page, 'growth-review-narrow')
  const darkLayout = await socialLayoutFailures(page, true)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(() => !document.body.hasAttribute('data-ds-dark-theme'), undefined, { timeout: WAIT_MS })
  const lightLayout = await socialLayoutFailures(page, true)
  await capture(page, 'growth-review-narrow-light')
  oracle.assertClean('after checking the narrow growth review layout')
  expect({ wideLayout, darkLayout, lightLayout }).toEqual({ wideLayout: [], darkLayout: [], lightLayout: [] })
}

it('prefills and undoes replication from the visible homepage trend card, then opens growth review through the workbench tool', async () => {
  const sandbox = createGoldenSandbox('workbench-active-paths')
  let gateway: ScriptedGateway | undefined
  let session: GoldenElectronSession | undefined
  try {
    gateway = await ScriptedGateway.start()
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 1 })
    gateway.setRouteFailure('/api/inspiration/v1/inspirations', 200, {
      items: [{
        id: TREND_ID,
        title: TREND_TITLE,
        type: 'video',
        stats: { views: 12_000_000, likes: 300_000 },
      }],
      total: 1,
      page: 1,
      page_size: 48,
    })

    session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    await signInOfficial(session, gateway)
    await session.page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await session.page.setViewportSize({ width: 1440, height: 900 })
    await assertHomeTrending(session.page, gateway)
    await session.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })

    const socialDir = join(sandbox.desktopNextHome, 'omnimux', 'social')
    await mkdir(socialDir, { recursive: true, mode: 0o700 })
    await writeFile(join(socialDir, 'config.json'), JSON.stringify({
      localMatrixEnabled: true,
      agentPath: join(
        sandbox.tmpDir,
        `isolated-browser-${'x'.repeat(150)}`,
        process.platform === 'win32' ? 'fury-agent.exe' : 'fury-agent',
      ),
      autoRegisterMcp: false,
    }), { mode: 0o600 })
    enableBundleInProfileManifest(sandbox, 'omnimux-social')

    session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    await assertPinnedHost(session.page)
    await session.page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await session.page.setViewportSize({ width: 1440, height: 900 })
    session.oracle.assertClean('after relaunching with Social Ops enabled')

    const { revision } = await hostJson<{ revision: number }>(session.page, '/omnimux/byok/config')
    const configured = await hostJson<{ saved: boolean; composerRouteId?: string }>(
      session.page,
      '/omnimux/byok/config',
      {
        provider: 'custom',
        endpoint: `${gateway.baseUrl}/v1`,
        apiKey: gateway.apiKey,
        models: { text: 'gpt-5-mini' },
        capabilities: ['text'],
        scenarioBindings: { text: { channel: 'byok', provider: 'custom' } },
        expectedRevision: revision,
      },
      'PUT',
    )
    expect(configured.saved).toBe(true)
    expect(configured.composerRouteId).toBeTruthy()
    await hostJson(session.page, '/omnimux/runtime/mode', { mode: 'key' }, 'PUT')
    session.oracle.assertClean('after routing chat to the scripted gateway')

    await assertSocialAnalytics(session, gateway)
    expect(
      gateway.getRequests().filter(({ method, pathname }) => method === 'GET' && pathname === '/api/social/v1/accounts').length,
      'opening analytics in Matrix Mode never polls official social accounts',
    ).toBe(0)
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
    await session.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
  } catch (error) {
    if (!session) throw error
    const artifacts = await session.captureFailureArtifacts('workbench-active-paths')
    throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifacts}`, { cause: error })
  } finally {
    try { await session?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true }) }
    finally {
      try { await gateway?.close() }
      finally { await sandbox.cleanup() }
    }
  }
}, 240_000)
