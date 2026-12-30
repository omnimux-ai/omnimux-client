import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from 'playwright'
import { ensureWorkspaceComposer } from './choose-workspace.ts'
import { findProfilePackageJsons, type GoldenSandbox } from './electron-harness.ts'
import type { RuntimeOracle, RuntimeOracleOptions } from './runtime-oracle.ts'
import type { ScriptedGateway } from './scripted-gateway.ts'

export const BOTS_E2E_ORACLE_OPTIONS: RuntimeOracleOptions = {
  allowConsolePatterns: [
    /status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u,
    /ResizeObserver loop completed with undelivered notifications/u,
  ],
  allowPageErrorPatterns: [/ResizeObserver loop completed with undelivered notifications/u],
  allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
}

export const BOTS_E2E_DIAGNOSTIC_PATTERNS: readonly RegExp[] = [
  /ResizeObserver loop completed with undelivered notifications/u,
]

export interface BotsFlowSession {
  readonly sandbox: GoldenSandbox
  readonly page: Page
  readonly oracle: RuntimeOracle
  readonly mainPid: number | undefined
  dismissPreviewNoticeIfPresent(timeoutMs?: number): Promise<boolean>
  captureFailureArtifacts(label: string): Promise<string>
  restart(options?: {
    clearGatewayLogs?: boolean
    beforeRelaunch?: (sandbox: GoldenSandbox) => Promise<void> | void
  }): Promise<BotsFlowSession>
  killAndRelaunch(options?: {
    clearGatewayLogs?: boolean
    beforeRelaunch?: (sandbox: GoldenSandbox) => Promise<void> | void
  }): Promise<BotsFlowSession>
  close(options?: {
    skipOracleAssert?: boolean
    skipDiagnosticsAssert?: boolean
    allowedDiagnosticPatterns?: readonly RegExp[]
    requireDiagnosticsNonEmpty?: boolean
  }): Promise<void>
}

export interface StepEvidenceRecorder {
  record(
    caseId: string,
    stepId: string,
    page: Page,
    action: string,
    result: string,
    subject?: string,
  ): Promise<void>
}

export interface BotsM1FlowResult {
  readonly initialSession: BotsFlowSession
  readonly finalSession: BotsFlowSession
  readonly mainBotId: string
  readonly mainBotSessionId: string
  readonly specialistNames: readonly string[]
  readonly deletedSpecialistName: string
  readonly extraDirFile: string
}

interface ProfileManifest {
  dsh?: {
    profile?: {
      bundles?: unknown
    }
  }
}

export interface BotsSnapshot {
  bots: Array<{
    id: string
    name: string
    role?: string
    model?: string
    permission?: string
    sectionId?: string
    sessionId: string
    workDir?: string
    extraDirs?: string[]
    tasks?: Array<{ id: string; title: string; status?: string; origin?: string; sessionId?: string; workId?: string }>
  }>
  mainBotIds: string[]
  sections: Array<{ id: string; name: string; collapsed?: boolean }>
  ownedSessionIds: string[]
  readOnly?: boolean
  tasks?: Array<{ id: string; botId?: string; title: string; status: string; origin?: string; sessionId?: string; workId?: string }>
  works?: Array<{ workId: string; ref?: number | null; kind?: string; fromBotId?: string | null; toBotId?: string; sessionId?: string | null; status: string }>
  pausedWorks?: Array<{ id: string; ref?: number | null; from?: string | null; to?: string | null; reason?: string; kind?: string; goal?: string }>
  approvals?: Array<{ id: string; sessionId?: string; botId?: string; taskId?: string; taskTitle?: string; toolName?: string; reason?: string }>
}

export function locateActiveProfileManifest(sandbox: GoldenSandbox): { path: string; bundles: string[] } {
  const pkgPaths = findProfilePackageJsons([sandbox.desktopNextHome, sandbox.dshHome])
  for (const pkgPath of pkgPaths) {
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as ProfileManifest
      const bundles = parsed.dsh?.profile?.bundles
      if (Array.isArray(bundles)) {
        return {
          path: pkgPath,
          bundles: bundles.filter((item): item is string => typeof item === 'string'),
        }
      }
    } catch {
      // Ignore unrelated manifests.
    }
  }
  throw new Error(`Unable to locate profile package.json inside ${sandbox.desktopNextHome}`)
}

export function enableBundleInProfileManifest(sandbox: GoldenSandbox, bundleName: string): void {
  const { path } = locateActiveProfileManifest(sandbox)
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  const dsh = (raw.dsh && typeof raw.dsh === 'object' ? raw.dsh : {}) as Record<string, unknown>
  const profile = (dsh.profile && typeof dsh.profile === 'object' ? dsh.profile : {}) as Record<string, unknown>
  const bundles = Array.isArray(profile.bundles)
    ? profile.bundles.filter((item): item is string => typeof item === 'string')
    : []
  if (!bundles.includes(bundleName)) {
    bundles.push(bundleName)
  }
  profile.bundles = bundles
  dsh.profile = profile
  raw.dsh = dsh

  const localPluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..', 'plugins', 'plugins', bundleName)
  if (existsSync(join(localPluginDir, 'package.json'))) {
    const profileModulesDir = join(dirname(path), 'node_modules')
    mkdirSync(profileModulesDir, { recursive: true })
    const pluginLinkPath = join(profileModulesDir, bundleName)
    rmSync(pluginLinkPath, { recursive: true, force: true })
    symlinkSync(localPluginDir, pluginLinkPath, 'junction')
    const dependencies = (raw.dependencies && typeof raw.dependencies === 'object' && !Array.isArray(raw.dependencies)
      ? raw.dependencies
      : {}) as Record<string, unknown>
    dependencies[bundleName] = `file:${localPluginDir}`
    raw.dependencies = dependencies
  }

  writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
}

export function configureFixtureWorkspaceDirectory(sandbox: GoldenSandbox): void {
  const { path } = locateActiveProfileManifest(sandbox)
  const patchPath = join(dirname(path), 'cordis.patch.yml')
  const existing = existsSync(patchPath) ? readFileSync(patchPath, 'utf8').trim() : '[]'
  if (existing.includes('id: workspace-controller')) return
  const entry = [
    '- id: workspace-controller',
    '  config:',
    `    documentsDirectory: ${JSON.stringify(join(sandbox.homeDir, 'Documents'))}`,
    '',
  ].join('\n')
  const next = existing === '' || existing === '[]' ? entry : `${existing}\n${entry}`
  writeFileSync(patchPath, next, 'utf8')
}

export async function completeByokOpenAiOnboarding(page: Page, gateway: ScriptedGateway): Promise<void> {
  const nativeSetup = page.locator('[data-omnimux-native-runtime]')
  await nativeSetup.waitFor({ state: 'visible', timeout: 30_000 })

  const keyAltBtn = page.locator('.omnimux-native-runtime-alternatives button', {
    hasText: /(?:自己的\s*Key|API\s*Key|Own\s*Key)/iu,
  })
  await keyAltBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await keyAltBtn.click()

  const keyPanel = page.locator('[data-omnimux-key-draft]')
  await keyPanel.waitFor({ state: 'visible', timeout: 10_000 })

  await keyPanel.locator('button.omx-key-chip[data-provider="openai"]').click()
  await keyPanel.locator('#omnimux-key-api-key').fill(gateway.apiKey)
  await keyPanel.locator('#omnimux-key-base-url').fill(`${gateway.baseUrl}/v1`)

  const continueBtn = keyPanel.locator('.omx-key-actions button.dshUk-Button-primary')
  await continueBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-omnimux-key-draft] .omx-key-actions button.dshUk-Button-primary')
      return btn instanceof HTMLButtonElement && !btn.disabled
    },
    undefined,
    { timeout: 10_000 },
  )
  const byokPutPromise = page.waitForResponse(
    res => res.url().includes('/omnimux/byok/config') && res.request().method() === 'PUT',
    { timeout: 25_000 },
  )
  const runtimeModePromise = page.waitForResponse(
    res => res.url().includes('/omnimux/runtime/mode') && res.request().method() === 'PUT',
    { timeout: 25_000 },
  )
  await continueBtn.click()
  const [byokPutRes, runtimeModeRes] = await Promise.all([byokPutPromise, runtimeModePromise])
  assert.equal(byokPutRes.status(), 200, `Expected PUT /omnimux/byok/config 200, got ${byokPutRes.status()}`)
  assert.equal(runtimeModeRes.status(), 200, `Expected PUT /omnimux/runtime/mode 200, got ${runtimeModeRes.status()}`)

  await page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 25_000 })
  await nativeSetup.waitFor({ state: 'hidden', timeout: 10_000 })
}

export async function configureSecondaryByokModel(page: Page, gateway: ScriptedGateway, modelId: string): Promise<void> {
  const result = await page.evaluate(
    async ({ endpoint, apiKey, model }) => {
      const getRes = await fetch('/omnimux/byok/config', { credentials: 'same-origin' })
      if (!getRes.ok) {
        return { ok: false, status: getRes.status, detail: await getRes.text() }
      }
      const cfg = (await getRes.json()) as { revision?: number }
      const putRes = await fetch('/omnimux/byok/config', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom',
          endpoint,
          apiKey,
          models: { text: model },
          capabilities: ['text'],
          expectedRevision: cfg.revision,
        }),
      })
      const body = (await putRes.json()) as { saved?: boolean; composerRouteId?: string; error?: string }
      return { ok: putRes.ok && body.saved === true, status: putRes.status, body }
    },
    { endpoint: `${gateway.baseUrl}/v1`, apiKey: gateway.apiKey, model: modelId },
  )
  assert.equal(result.ok, true, `Failed to register secondary BYOK model ${modelId}: ${JSON.stringify(result)}`)
}

async function navigateToPluginsPage(page: Page): Promise<void> {
  const moreBtn = page.locator('[data-omnimux-rail-item="more"]')
  await moreBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await moreBtn.click()

  const pluginsMenuItem = page
    .locator('[role="menu"] [role="menuitem"], #omnimux-nav-rail-more-menu [role="menuitem"]')
    .filter({ hasText: /^(?:浏览更多插件|插件|Browse (?:more|other) plugins|Plugins)$/iu })
    .first()
  await pluginsMenuItem.waitFor({ state: 'visible', timeout: 10_000 })
  await pluginsMenuItem.click()

  const panel = page.locator('[data-plugin-panel]')
  await panel.waitFor({ state: 'visible', timeout: 15_000 })
  const installedTab = panel.locator('[role="tab"], button').filter({ hasText: /^(?:已安装|Installed)$/iu }).first()
  if ((await installedTab.count()) > 0 && (await installedTab.isVisible())) {
    await installedTab.click()
  }
}

export async function selectBotsPluginDetail(page: Page): Promise<Locator> {
  const panel = page.locator('[data-plugin-panel]')
  await panel.getByRole('searchbox').fill('omnimux-bots', { timeout: 15_000 })
  await panel.locator('[data-plugin-package="omnimux-bots"]').getByRole('button').click({ timeout: 15_000 })
  const detail = panel.locator('[data-plugin-detail="omnimux-bots"]')
  await detail.waitFor({ state: 'visible', timeout: 15_000 })
  return detail
}

export async function navigateHome(page: Page): Promise<void> {
  await page.locator('[data-omnimux-rail-item="home"]').click()
  await page.waitForFunction(
    () => document.documentElement.getAttribute('data-omnimux-nav-view') === 'home',
    undefined,
    { timeout: 15_000 },
  )
}

async function readComposerText(page: Page, sessionId?: string): Promise<string> {
  const scope = sessionId ? page.locator(`[data-conversation-session="${sessionId}"][data-content-phase="active"]`) : page
  const editor = scope.locator('[data-composer-card] [contenteditable="true"]').first()
  await editor.waitFor({ state: 'visible', timeout: 20_000 })
  return (await editor.innerText()).trim()
}

async function setComposerText(page: Page, text: string): Promise<void> {
  const editor = page.locator('[data-composer-card] [contenteditable="true"]').first()
  await editor.waitFor({ state: 'visible', timeout: 20_000 })
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await editor.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await page.keyboard.press('Backspace')
    if (text.length > 0) {
      await editor.type(text, { delay: 4 })
    }
    const actual = (await editor.innerText()).trim()
    if (actual === text) {
      return
    }
    await page.waitForTimeout(100)
  }
  assert.equal((await editor.innerText()).trim(), text, 'Composer text mismatch after retries')
}

export async function sendComposerPrompt(page: Page, text: string): Promise<void> {
  await setComposerText(page, text)
  const sendButton = page
    .locator('[data-composer-card] button[aria-label*="发送"], [data-composer-card] button[aria-label*="Send"]')
    .first()
  if ((await sendButton.count()) > 0 && (await sendButton.isEnabled())) {
    await sendButton.click()
  } else {
    await page.keyboard.press('Enter')
  }
}

export async function waitForResponseText(page: Page, expectedText: string, timeoutMs = 25_000): Promise<void> {
  await page.waitForFunction(
    expected => {
      const bubbles = Array.from(document.querySelectorAll('[data-chat-group-part="response"]'))
      return bubbles.some(el => (el.textContent ?? '').includes(expected))
    },
    expectedText,
    { timeout: timeoutMs },
  )
}

export async function ensureLeftSidebarVisible(page: Page): Promise<void> {
  const tree = page.locator('.omx-bots-tree')
  if (await tree.isVisible()) return
  const toggleBtn = page.locator('[data-omnimux-sidebar-toggle-topbar="1"]').first()
  await toggleBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await toggleBtn.click()
  await tree.waitFor({ state: 'visible', timeout: 10_000 })
}

export async function openBotsCreateMenuItem(page: Page, kind: 'bot' | 'group'): Promise<void> {
  await ensureLeftSidebarVisible(page)
  const trigger = page.locator('.omx-bots-tree button[aria-label="新建"], .omx-bots-tree button[aria-label="Create"]').first()
  await trigger.waitFor({ state: 'visible', timeout: 10_000 })
  await trigger.click()
  const itemSelector = kind === 'bot'
    ? '.omx-bot-create-menu [role="menuitem"][aria-label="新建 Bot"], .omx-bot-create-menu [role="menuitem"][aria-label="New bot"]'
    : '.omx-bot-create-menu [role="menuitem"][aria-label="新建群聊"], .omx-bot-create-menu [role="menuitem"][aria-label="New group"]'
  const item = page.locator(itemSelector).first()
  await item.waitFor({ state: 'visible', timeout: 10_000 })
  await item.click()
}

export async function ensureBotInspectorOpen(page: Page, expectedTitle?: string | RegExp): Promise<Locator> {
  const base = expectedTitle
    ? page.locator('.omx-bot-inspector >> visible=true').filter({ hasText: expectedTitle })
    : page.locator('.omx-bot-inspector >> visible=true')
  const inspector = base.first()
  if ((await inspector.count()) > 0 && (await inspector.isVisible())) {
    return inspector
  }
  const detailsBtn = page.locator('button[aria-label="Bot 详情"], button[aria-label="Bot details"]').first()
  await detailsBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await detailsBtn.click()
  await inspector.waitFor({ state: 'visible', timeout: 15_000 })
  return inspector
}

export async function assertBotInspectorTabs(inspector: Locator, hasMultipleParts: boolean): Promise<void> {
  const expectedLabels = [
    /^(?:概览|Overview)$/u,
    /^(?:任务|Tasks)$/u,
    /^(?:记忆|Memory)$/u,
    ...(hasMultipleParts ? [/^(?:分段|Parts)$/u] : []),
    /^(?:设置|Settings)$/u,
  ]
  const tabs = inspector.locator('.omx-bot-tabs').getByRole('tab', { includeHidden: true })
  await tabs.last().waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await tabs.count(), expectedLabels.length, 'Bot Inspector tab count must match the conversation parts')
  for (const [index, expected] of expectedLabels.entries()) {
    const tab = tabs.nth(index)
    await tab.waitFor({ state: 'visible', timeout: 10_000 })
    assert.match(await tab.locator('[data-label]').innerText(), expected, 'Bot Inspector tabs must appear in order')
  }
}

export async function openPermissionMenu(page: Page, scope: Locator): Promise<Locator> {
  const name = /^(?:权限预设|Permission preset)$/iu
  const trigger = scope.getByRole('button', { name })
  // A model save disables and can reposition the picker. Wait for actionability
  // before draining the scroll event that would otherwise dismiss its portal.
  await trigger.click({ trial: true })
  await trigger.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  await trigger.click()
  const menu = page.getByRole('menu', { name })
  await menu.waitFor({ state: 'visible', timeout: 10_000 })
  return menu
}

export async function selectDropdownOption(
  page: Page,
  trigger: Locator,
  optionPattern: RegExp,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      await trigger.waitFor({ state: 'visible', timeout: 5_000 })
      await trigger.click()
      const menu = page.locator('[role="menu"]').last()
      await menu.waitFor({ state: 'visible', timeout: 5_000 })
      const option = menu
        .locator('[role="menuitem"], [role="menuitemradio"], button')
        .filter({ hasText: optionPattern })
        .first()
      if ((await option.count()) > 0) {
        await option.click()
        await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
        return
      }
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {})
    } catch (error) {
      lastError = error
    }
    await page.waitForTimeout(200)
  }
  throw new Error(
    `Timed out selecting dropdown option ${String(optionPattern)}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  )
}

export async function fetchBotsSnapshot(page: Page): Promise<BotsSnapshot> {
  const payload = await page.evaluate(async () => {
    const res = await fetch('/omnimux/bots', { credentials: 'same-origin' })
    return { ok: res.ok, status: res.status, json: await res.json() }
  })
  assert.equal(payload.ok, true, `GET /omnimux/bots failed: ${JSON.stringify(payload)}`)
  return (payload.json as { snapshot: BotsSnapshot }).snapshot
}

export async function callBotsPost<T = unknown>(page: Page, body: Record<string, unknown>): Promise<T> {
  const payload = await page.evaluate(async reqBody => {
    const res = await fetch('/omnimux/bots', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(reqBody),
    })
    return { ok: res.ok, status: res.status, json: await res.json() }
  }, body)
  assert.equal(payload.ok, true, `POST /omnimux/bots failed (${JSON.stringify(body)}): ${JSON.stringify(payload)}`)
  return (payload.json as { result: T }).result
}

async function assertStoredProjectDraft(page: Page, sessionId: string, expected: string, step: string): Promise<void> {
  const matches = await page.evaluate(({ sessionId, expected }) => {
    const raw = localStorage.getItem(`dsh.conversation.${sessionId}`)
    if (!raw) return false
    const { draft } = JSON.parse(raw)
    return (typeof draft === 'string' ? draft : draft?.text) === expected
  }, { sessionId, expected })
  assert.equal(matches, true, `Project draft mismatch ${step}`)
}

async function clickProjectSessionRow(page: Page, sessionId: string): Promise<void> {
  await ensureLeftSidebarVisible(page)
  await page.evaluate(() => {
    const workspaces = document.querySelectorAll('[data-row-key^="workspace:"][aria-expanded="false"]')
    for (const ws of workspaces) {
      if (!ws.closest('.omx-bots-tree') && ws instanceof HTMLElement) ws.click()
    }
  })
  const row = page.locator(`[data-row-key="session:${sessionId}"]`)
  await row.click({ timeout: 10_000 })
  await page.locator(`[data-conversation-session="${sessionId}"][data-content-phase="active"] [contenteditable="true"]`)
    .first().waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await row.getAttribute('aria-selected'), 'true')
}

export async function inspectOverlayAndLayout(page: Page, expectedDark: boolean, viewport: { width: number; height: number }): Promise<void> {
  await page.emulateMedia({ colorScheme: expectedDark ? 'dark' : 'light' })
  await page.setViewportSize(viewport)
  await page.waitForFunction(
    dark => document.body.hasAttribute('data-ds-dark-theme') === dark,
    expectedDark,
    { timeout: 10_000 },
  )
  await page.waitForTimeout(200)

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth,
    `Horizontal overflow detected at ${String(viewport.width)}x${String(viewport.height)} (${expectedDark ? 'dark' : 'light'}): scrollWidth=${String(overflow.scrollWidth)} > innerWidth=${String(overflow.innerWidth)}`,
  )
}

export interface BotsM1FlowOptions {
  readonly recorder?: StepEvidenceRecorder
  readonly fullParity?: boolean
}

export async function runBotsM1ParityFlow(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  recorderOrOptions?: StepEvidenceRecorder | BotsM1FlowOptions,
): Promise<BotsM1FlowResult> {
  const options: BotsM1FlowOptions = recorderOrOptions && 'record' in recorderOrOptions
    ? { recorder: recorderOrOptions }
    : (recorderOrOptions ?? {})
  const recorder = options.recorder
  const fullParity = options.fullParity ?? Boolean(recorder)
  let session = initialSession
  const recordStep = async (
    caseId: string,
    stepId: string,
    action: string,
    result: string,
    subject?: string,
  ): Promise<void> => {
    if (recorder) {
      await recorder.record(caseId, stepId, session.page, action, result, subject)
    }
  }

  // Register scripted rules upfront for deterministic project + Bot turns.
  gateway.addChatRule({
    id: 'first-run-kickoff',
    match: req => req.lastUserText.includes('[First-run kickoff]'),
    chunks: ['你好，请问今天要先处理什么？'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'project-seed-chat',
    match: 'PROJECT_SEED_01',
    chunks: ['PROJECT_SEED_OK'],
  })
  gateway.addChatRule({
    id: 'c16-default-model-check',
    match: 'C16_DEFAULT_MODEL_CHECK',
    chunks: ['C16_DEFAULT_OK'],
  })
  gateway.addChatRule({
    id: 'non-main-tool-check',
    match: 'NON_MAIN_TOOL_CHECK',
    chunks: ['NON_MAIN_READY'],
  })

  // Phase 1 (AC-4): Fresh profile onboarding + default-off beta Plugin Center opt-in verification
  await session.dismissPreviewNoticeIfPresent()
  await completeByokOpenAiOnboarding(session.page, gateway)
  await session.dismissPreviewNoticeIfPresent(500)

  const freshManifest = locateActiveProfileManifest(session.sandbox)
  assert.ok(freshManifest.bundles.includes('omnimux'), 'Fresh profile should include Hub omnimux bundle')
  assert.equal(freshManifest.bundles.includes('omnimux-bots'), false, 'Fresh profile must withhold beta omnimux-bots by default')
  assert.equal(await session.page.locator('.omx-bots-tree').count(), 0, 'Fresh profile must not mount .omx-bots-tree')

  await navigateToPluginsPage(session.page)
  const freshBotsDetail = await selectBotsPluginDetail(session.page)
  assert.equal(await freshBotsDetail.getByRole('switch').first().getAttribute('aria-checked'), 'false')
  assert.match(await freshBotsDetail.innerText(), /(?:内测版|Beta)/u)
  await recordStep(
    'AC-4',
    'fresh-beta-withheld',
    'Complete BYOK onboarding on fresh profile and inspect Home & Plugins UI',
    'omnimux-bots is withheld from fresh dsh.profile.bundles, .omx-bots-tree is absent, and Plugins UI lists it unchecked with Beta marker',
  )

  await navigateHome(session.page)

  // Configure secondary BYOK model (custom / gpt-5.6-sol) for C16 isolation testing.
  await configureSecondaryByokModel(session.page, gateway, 'gpt-5.6-sol')

  // Enable omnimux-bots, then restart to verify the selection persists.
  session = await session.restart({
    clearGatewayLogs: true,
    beforeRelaunch: sandbox => {
      enableBundleInProfileManifest(sandbox, 'omnimux-bots')
      configureFixtureWorkspaceDirectory(sandbox)
    },
  })
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })

  const upgradedManifest = locateActiveProfileManifest(session.sandbox)
  assert.ok(upgradedManifest.bundles.includes('omnimux-bots'), 'omnimux-bots must persist in dsh.profile.bundles across restart/upgrade')
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })
  await ensureWorkspaceComposer(session.page)
  await session.page.locator('[data-composer-card] [contenteditable="true"]').first().waitFor({ state: 'visible', timeout: 25_000 })

  await navigateToPluginsPage(session.page)
  const botsPluginDetail = await selectBotsPluginDetail(session.page)
  const botsPluginRow = session.page.locator('[data-plugin-package="omnimux-bots"]')
  assert.equal(await botsPluginRow.getAttribute('data-plugin-status'), 'running')
  const pluginSwitch = botsPluginDetail.getByRole('switch').first()
  assert.equal(await pluginSwitch.getAttribute('aria-checked'), 'true')
  await recordStep(
    'AC-4',
    'enabled-persists-upgrade',
    'Enable omnimux-bots on profile, restart desktop, and check Home & Plugins UI',
    'omnimux-bots persists across restart, .omx-bots-tree mounts, and Plugins UI shows running/checked switch',
  )
  await navigateHome(session.page)

  // Phase 2 (AC-1 + AC-5): Seed normal project session, retain draft, and inspect empty-state dual CTAs
  await ensureWorkspaceComposer(session.page)
  await sendComposerPrompt(session.page, 'PROJECT_SEED_01')
  const projectSeedReq = await gateway.waitForChatRequest(req => req.lastUserText.includes('PROJECT_SEED_01'), 20_000)
  assert.equal(projectSeedReq.model, 'gpt-6.1-sol')
  await waitForResponseText(session.page, 'PROJECT_SEED_OK', 20_000)

  const projectSessionId = await session.page.locator('[data-conversation-session][data-content-phase="active"]')
    .getAttribute('data-conversation-session')
  assert.ok(projectSessionId, 'Project session must have an identity before editing')
  const projectDraft = 'DRAFT_PROJECT_ISOLATION_AC1'
  await setComposerText(session.page, projectDraft)
  await session.page.waitForTimeout(300)

  await assertStoredProjectDraft(session.page, projectSessionId, projectDraft, 'after input')
  const onboardCard = session.page.locator('.omx-bot-onboard-card')
  await onboardCard.waitFor({ state: 'visible', timeout: 15_000 })
  const createDefaultMainBtn = onboardCard.locator('button', { hasText: /^(?:创建主 Bot|New main bot)$/u })
  const customCreateBtn = onboardCard.locator('button', { hasText: /^(?:自定义|Custom)$/u })
  await createDefaultMainBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await customCreateBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await recordStep(
    'AC-5',
    'empty-state-dual-cta',
    'Inspect Bots empty state while retaining unsent draft in normal project session',
    'Both 创建主 Bot and 自定义 buttons are visible',
  )

  await createDefaultMainBtn.click()
  const mainBotRow = session.page.locator('.omx-bots-tree .omx-bot-session[data-main="true"]', { hasText: /(?:主助理|Coordinator)/u }).first()
  await mainBotRow.waitFor({ state: 'visible', timeout: 20_000 })

  // Wait for the newly created Main Bot session to become active before checking draft isolation.
  const initialMainSnap = await fetchBotsSnapshot(session.page)
  const initialMainBotSessionId = initialMainSnap.bots.find(b => initialMainSnap.mainBotIds.includes(b.id))?.sessionId ?? ''
  assert.ok(initialMainBotSessionId, 'New Main Bot must expose sessionId in snapshot')
  assert.equal(await readComposerText(session.page, initialMainBotSessionId), '', 'New Main Bot composer must start empty')
  const mainBotDraft = 'DRAFT_MAIN_BOT_AC1'
  await setComposerText(session.page, mainBotDraft)
  await session.page.waitForTimeout(300)

  await clickProjectSessionRow(session.page, projectSessionId)
  await session.page.waitForTimeout(200)
  assert.equal(await readComposerText(session.page, projectSessionId), projectDraft, 'Project session draft must remain intact after switching to Main Bot')
  await assertStoredProjectDraft(session.page, projectSessionId, projectDraft, 'after switching back')
  await recordStep(
    'AC-1',
    'draft-switch-isolated',
    'Switch from Main Bot back to normal project session',
    'Project session unsent draft DRAFT_PROJECT_ISOLATION_AC1 remained intact',
  )

  await mainBotRow.click()
  await session.page.waitForTimeout(200)
  assert.equal(await readComposerText(session.page, initialMainBotSessionId), mainBotDraft, 'Main Bot draft must remain intact across switch')

  const mainInspector = await ensureBotInspectorOpen(session.page, /(?:主助理|Coordinator)/u)
  await assertBotInspectorTabs(mainInspector, false)
  await recordStep(
    'AC-5',
    'default-main-bot-inspector',
    'Create default Main Bot and inspect its single-part Bot Inspector',
    'Main Bot created with 主 Bot badge and exactly four tabs (概览/任务/记忆/设置)',
  )

  // Phase 3 (AC-5): Main Bot builds 4 specialists via omnimux_bot_create tool calls under collapsible section
  const specialistSpecs = [
    { name: '策划编辑', role: '策划', instructions: '负责选题与大纲规划', section_id: '内容团队' },
    { name: '视觉导演', role: '导演', instructions: '负责视觉风格与构图', section_id: '内容团队' },
    { name: '分镜师', role: '分镜', instructions: '负责分镜脚本拆解', section_id: '内容团队' },
    { name: '质检员', role: '质检', instructions: '负责成片质量核验', section_id: '内容团队' },
  ] as const

  gateway.addChatRule({
    id: 'main-bot-create-team-turn1',
    match: req => req.lastUserText.includes('BUILD_CONTENT_TEAM_M1') && !req.messages.some(m => m.role === 'tool'),
    chunks: [],
    toolCalls: specialistSpecs.map((spec, idx) => ({
      id: `call_bot_create_${String(idx + 1)}`,
      name: 'omnimux_bot_create',
      arguments: spec,
    })),
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'main-bot-create-team-turn2',
    match: req => req.lastUserText.includes('BUILD_CONTENT_TEAM_M1') && req.messages.some(m => m.role === 'tool'),
    chunks: ['内容团队 4 位成员已创建完成。'],
    finishReason: 'stop',
  })

  await sendComposerPrompt(session.page, 'BUILD_CONTENT_TEAM_M1')
  const mainCreateReq = await gateway.waitForChatRequest(
    req => req.lastUserText.includes('BUILD_CONTENT_TEAM_M1') && !req.messages.some(m => m.role === 'tool'),
    25_000,
  )
  const mainToolNames = (mainCreateReq.tools ?? [])
    .map(tool => {
      if (!tool || typeof tool !== 'object') return ''
      const fn = (tool as { function?: { name?: string }; name?: string }).function
      return fn?.name ?? (tool as { name?: string }).name ?? ''
    })
    .filter(Boolean)
  assert.ok(mainToolNames.includes('omnimux_bot_create'), 'Main Bot must receive omnimux_bot_create tool')
  assert.ok(mainToolNames.includes('omnimux_bot_stop'), 'Main Bot must receive omnimux_bot_stop tool')

  await waitForResponseText(session.page, '内容团队 4 位成员已创建完成。', 30_000)

  await ensureLeftSidebarVisible(session.page)
  const sectionBlock = session.page.locator('.omx-bots-tree .omx-bot-section-block', { hasText: '内容团队' }).first()
  await sectionBlock.waitFor({ state: 'visible', timeout: 15_000 })
  const sectionId = await sectionBlock.getAttribute('data-section-id')
  assert.ok(sectionId, '内容团队 section must expose data-section-id')
  const sectionMembers = session.page.locator(`.omx-bots-tree .omx-bot-folder-member[data-bot-parent-folder="${sectionId}"]`)
  for (const spec of specialistSpecs) {
    await sectionMembers.locator('.omx-bot-session', { hasText: spec.name }).first().waitFor({ state: 'visible', timeout: 15_000 })
  }

  const sectionToggle = sectionBlock.locator('.omx-bot-section-toggle').first()
  assert.equal(await sectionToggle.getAttribute('aria-expanded'), 'true')
  await sectionToggle.click()
  assert.equal(await sectionToggle.getAttribute('aria-expanded'), 'false')
  await sectionToggle.click()
  assert.equal(await sectionToggle.getAttribute('aria-expanded'), 'true')
  await recordStep(
    'AC-5',
    'main-bot-creates-team',
    'Prompt Main Bot to create 4 content-team specialists via omnimux_bot_create',
    '4 specialists mounted under collapsible 内容团队 section in sidebar',
  )

  // Non-Main Bot tool gate check
  const plannerRow = sectionMembers.locator('.omx-bot-session', { hasText: '策划编辑' }).first()
  await plannerRow.click()
  await sendComposerPrompt(session.page, 'NON_MAIN_TOOL_CHECK')
  const nonMainReq = await gateway.waitForChatRequest(req => req.lastUserText.includes('NON_MAIN_TOOL_CHECK'), 20_000)
  await waitForResponseText(session.page, 'NON_MAIN_READY', 20_000)
  const nonMainToolNames = (nonMainReq.tools ?? [])
    .map(tool => {
      if (!tool || typeof tool !== 'object') return ''
      const fn = (tool as { function?: { name?: string }; name?: string }).function
      return fn?.name ?? (tool as { name?: string }).name ?? ''
    })
    .filter(Boolean)
  assert.equal(nonMainToolNames.includes('omnimux_bot_create'), false, 'Non-Main Bot must NOT receive omnimux_bot_create')
  assert.equal(nonMainToolNames.includes('omnimux_bot_stop'), false, 'Non-Main Bot must NOT receive omnimux_bot_stop')
  assert.ok(nonMainToolNames.includes('omnimux_bot_list'), 'Non-Main Bot should receive omnimux_bot_list')
  await recordStep(
    'AC-5',
    'non-main-tool-gate',
    'Send message on non-Main specialist Bot and inspect LLM tools payload',
    'omnimux_bot_create and omnimux_bot_stop are excluded from non-Main Bot tools',
  )

  // Phase 4 (AC-5): C16 model switch + workspace-write + BotFormModal edit + extraDirs auto-approval write + ConfirmModal delete
  const plannerInspector = await ensureBotInspectorOpen(session.page, '策划编辑')
  await plannerInspector.locator('[role="tab"]', { hasText: /^(?:设置|Settings)/u }).click()
  await selectDropdownOption(session.page, plannerInspector.locator('button[aria-label="模型"], button[aria-label="Model"]'), /gpt-5\.6-sol/iu)
  const permissionMenu = await openPermissionMenu(session.page, plannerInspector)
  await permissionMenu.locator('[role="menuitem"][data-value="workspace-write"]').click()
  await permissionMenu.waitFor({ state: 'hidden' })

  const deadline = Date.now() + 10_000
  let plannerBotAfterSwitch: BotsSnapshot['bots'][number] | undefined
  do {
    const snapshot = await fetchBotsSnapshot(session.page)
    plannerBotAfterSwitch = snapshot.bots.find(b => b.name === '策划编辑')
    if (plannerBotAfterSwitch?.model === 'byok-custom/gpt-5.6-sol' && plannerBotAfterSwitch.permission === 'workspace-write') break
    await session.page.waitForTimeout(150)
  } while (Date.now() < deadline)
  assert.equal(plannerBotAfterSwitch?.model, 'byok-custom/gpt-5.6-sol')
  assert.equal(plannerBotAfterSwitch?.permission, 'workspace-write')

  // Verify C16: a new normal project session still uses global default gpt-6.1-sol.
  const startedNewProjectSession = await session.page.evaluate(() => {
    const projectsNew = document.querySelector('[data-sidebar-workspace-header] [data-omnimux-projects-new-session="1"]')
    if (projectsNew instanceof HTMLElement) {
      const rect = projectsNew.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        projectsNew.click()
        return true
      }
    }
    const sidebarRoot =
      document.querySelector('[data-slot="sidebar.workspaces"]')
      ?? document.querySelector('[data-pane="sidebar"]')
      ?? document.querySelector('[role="tree"]')?.parentElement
    if (sidebarRoot) {
      const buttons = Array.from(sidebarRoot.querySelectorAll('button'))
      const wsBtn = buttons.find(btn => {
        if (btn.closest('.omx-bots-tree')) return false
        const label = `${btn.getAttribute('aria-label') ?? ''} ${btn.getAttribute('title') ?? ''}`
        const rect = btn.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && /新(?:建)?(?:对话|会话)|new (?:chat|session|conversation)/iu.test(label)
      })
      if (wsBtn instanceof HTMLElement) {
        wsBtn.click()
        return true
      }
    }
    const topbarNew = document.querySelector('[data-omnimux-topbar-new-session="1"]')
    if (topbarNew instanceof HTMLElement && topbarNew.getBoundingClientRect().width > 0) {
      topbarNew.click()
      return true
    }
    return false
  })
  assert.equal(startedNewProjectSession, true, 'Unable to open a new normal project session for C16 check')
  await ensureWorkspaceComposer(session.page)
  await sendComposerPrompt(session.page, 'C16_DEFAULT_MODEL_CHECK')
  const c16ProjectReq = await gateway.waitForChatRequest(req => req.lastUserText.includes('C16_DEFAULT_MODEL_CHECK'), 20_000)
  assert.equal(c16ProjectReq.model, 'gpt-6.1-sol', 'C16: Bot model switch must NOT pollute global default project model')
  await waitForResponseText(session.page, 'C16_DEFAULT_OK', 20_000)
  await recordStep(
    'AC-5',
    'c16-model-isolation',
    'Switch specialist Bot model to gpt-5.6-sol and run a new project session turn',
    'Project session still sends global default model gpt-6.1-sol without C16 pollution',
  )

  // Edit specialist in BotFormModal + configure extraDir
  await ensureLeftSidebarVisible(session.page)
  await plannerRow.click()
  const plannerEditInspector = await ensureBotInspectorOpen(session.page, '策划编辑')
  await plannerEditInspector.locator('button[aria-label="编辑 Bot"], button[aria-label="Edit bot"]').click()

  const editDialog = session.page.locator('[role="dialog"]').last()
  await editDialog.waitFor({ state: 'visible', timeout: 10_000 })

  const extraDir = join(session.sandbox.tmpDir, 'extra-output-dir')
  mkdirSync(extraDir, { recursive: true })
  const extraTargetFile = join(extraDir, 'deliverable.md')

  const roleInput = editDialog.locator('input[placeholder="例如 主编、编导"], input[placeholder="e.g. Lead, Editor"]')
  await roleInput.fill('首席策划')
  const advToggle = editDialog.locator('.omx-bot-advanced-toggle').first()
  if ((await advToggle.count()) > 0 && (await advToggle.getAttribute('aria-expanded')) !== 'true') {
    await advToggle.click()
  }
  const extraDirInput = editDialog.locator('input[aria-label="附加可读目录"], input[aria-label="Extra directories"]')
  await extraDirInput.fill(extraDir)
  await editDialog.locator('button', { hasText: /^(?:添加目录|Add folder)$/u }).click()
  await editDialog.locator('.omx-bot-dir-chip', { hasText: extraDir }).waitFor({ state: 'visible', timeout: 5_000 })
  await editDialog.locator('button[type="submit"]', { hasText: /^(?:保存|Save)$/u }).click()
  await editDialog.waitFor({ state: 'hidden', timeout: 15_000 })

  await plannerEditInspector.locator('[role="tab"]', { hasText: /^(?:概览|Overview)/u }).click()
  await plannerEditInspector.locator('text=首席策划').first().waitFor({ state: 'visible', timeout: 10_000 })
  await plannerEditInspector.locator('dd', { hasText: extraDir }).first().waitFor({ state: 'visible', timeout: 10_000 })

  // Exercise extraDirs auto-approval write under workspace-write
  gateway.addChatRule({
    id: 'extra-dir-write-turn1',
    match: req => req.lastUserText.includes('EXTRA_DIR_WRITE_M1') && !req.messages.some(m => m.role === 'tool'),
    chunks: [],
    toolCalls: [
      {
        id: 'call_write_extradir_1',
        name: 'write',
        arguments: {
          file_path: extraTargetFile,
          content: 'EXTRA_DIR_OK_M1\n',
          sandbox_permissions: 'danger-full-access',
          justification: 'Write deliverable inside approved extraDirs folder',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'extra-dir-write-turn2',
    match: req => req.lastUserText.includes('EXTRA_DIR_WRITE_M1') && req.messages.some(m => m.role === 'tool'),
    chunks: ['EXTRA_DIR_WRITE_DONE'],
    finishReason: 'stop',
  })

  await sendComposerPrompt(session.page, 'EXTRA_DIR_WRITE_M1')
  const extraWriteReq = await gateway.waitForChatRequest(
    req => req.lastUserText.includes('EXTRA_DIR_WRITE_M1') && !req.messages.some(m => m.role === 'tool'),
    20_000,
  )
  assert.equal(extraWriteReq.model, 'gpt-5.6-sol', 'Specialist Bot must execute on its switched model')
  await waitForResponseText(session.page, 'EXTRA_DIR_WRITE_DONE', 25_000)
  assert.equal(existsSync(extraTargetFile), true, 'extraDirs write must create target file without blocking approval prompt')
  assert.equal(readFileSync(extraTargetFile, 'utf8'), 'EXTRA_DIR_OK_M1\n')
  await recordStep(
    'AC-5',
    'edit-and-extradirs-write',
    'Edit specialist in BotFormModal, add extraDir, and run write under workspace-write',
    'Role & extraDir updated in 概览 and deliverable.md written inside extraDir without approval prompt',
  )

  // Main Bot delete guard + ConfirmModal delete of specialist
  await ensureLeftSidebarVisible(session.page)
  await mainBotRow.click()
  const mainDeleteInspector = await ensureBotInspectorOpen(session.page, /(?:主助理|Coordinator)/u)
  const mainDeleteBtn = mainDeleteInspector.locator('button[aria-label="删除 Bot"], button[aria-label="Delete bot"]')
  assert.equal(await mainDeleteBtn.isDisabled(), true, 'Main Bot delete must be guarded while non-private specialists exist')

  const deletedSpecialistName = '质检员'
  await ensureLeftSidebarVisible(session.page)
  await sectionMembers.locator('.omx-bot-session', { hasText: deletedSpecialistName }).first().click()
  const deleteInspector = await ensureBotInspectorOpen(session.page, deletedSpecialistName)
  await deleteInspector.locator('button[aria-label="删除 Bot"], button[aria-label="Delete bot"]').click()

  const confirmDialog = session.page
    .locator('[role="dialog"]', {
      hasText: new RegExp(`(?:删除 Bot「${deletedSpecialistName}」|Delete bot "${deletedSpecialistName}"\\?)`, 'u'),
    })
    .last()
  await confirmDialog.waitFor({ state: 'visible', timeout: 10_000 })
  await confirmDialog.locator('button', { hasText: /^(?:删除 Bot|Delete bot)$/u }).click()
  await confirmDialog.waitFor({ state: 'hidden', timeout: 15_000 })
  await session.page.waitForFunction(
    deleted => !Array.from(document.querySelectorAll('.omx-bots-tree .omx-bot-session')).some(el => (el.textContent ?? '').includes(deleted)),
    deletedSpecialistName,
    { timeout: 15_000 },
  )
  await recordStep(
    'AC-5',
    'confirm-modal-delete',
    'Verify Main Bot delete guard and delete specialist via ConfirmModal',
    'Main Bot delete disabled while team active; 质检员 deleted via ConfirmModal',
  )

  // Phase 5 (AC-2): Create a Bot task and verify ownership + project search isolation
  await ensureLeftSidebarVisible(session.page)
  const directorRow = sectionMembers.locator('.omx-bot-session', { hasText: '视觉导演' }).first()
  await directorRow.click({ button: 'right' })
  const taskCtxMenu = session.page.locator('.omx-bot-context-menu[role="menu"]').last()
  await taskCtxMenu.waitFor({ state: 'visible', timeout: 10_000 })
  await taskCtxMenu.locator('[role="menuitem"], button', { hasText: /^(?:新建任务|New task)$/u }).first().click()
  const taskDialog = session.page.locator('[role="dialog"]').last()
  await taskDialog.waitFor({ state: 'visible', timeout: 10_000 })
  await taskDialog.locator('input').first().fill('TASK_HIDDEN_AC2')
  await taskDialog.locator('button[type="submit"]').click()
  await taskDialog.waitFor({ state: 'hidden', timeout: 15_000 })

  const snapshotBeforeSearch = await fetchBotsSnapshot(session.page)
  assert.ok(snapshotBeforeSearch.ownedSessionIds.length >= 5, 'Should track Main Bot, specialists, and task session IDs')

  const leakedInProjectsTree = await session.page.evaluate(
    ({ botNames, ownedIds }) => {
      const sidebar =
        document.querySelector('[data-slot="sidebar.workspaces"]')
        ?? document.querySelector('[data-pane="sidebar"]')
        ?? document.body
      const nonBotRows = Array.from(sidebar.querySelectorAll('[data-row-key], [role="treeitem"]')).filter(
        el => !el.closest('.omx-bots-tree'),
      )
      if (nonBotRows.length === 0) return ['missing-projects-tree']
      const leaked: string[] = []
      const text = nonBotRows.map(el => el.textContent ?? '').join('\n')
      for (const name of botNames) {
        if (text.includes(name)) leaked.push(`name:${name}`)
      }
      for (const row of nonBotRows) {
        const key = row.getAttribute('data-row-key') ?? ''
        const sid = key.startsWith('session:') ? key.slice('session:'.length) : ''
        if (sid && ownedIds.includes(sid)) leaked.push(`sessionId:${sid}`)
      }
      return leaked
    },
    {
      botNames: ['主助理', 'Coordinator', '策划编辑', '视觉导演', '分镜师', 'TASK_HIDDEN_AC2'],
      ownedIds: snapshotBeforeSearch.ownedSessionIds,
    },
  )
  assert.deepEqual(leakedInProjectsTree, [], 'No Bot or Bot task names may appear inside Projects tree')

  const searchProjectContent = (query: string) => callBotsPost<{ items: Array<{ sessionId: string }>; hasMore: boolean }>(
    session.page, { action: 'searchProjects', query },
  )
  const searchDeadline = performance.now() + 10_000
  let projectSearch = await searchProjectContent('PROJECT_SEED_01')
  while (!projectSearch.items.some(hit => hit.sessionId === projectSessionId) && performance.now() < searchDeadline) {
    await session.page.waitForTimeout(100)
    projectSearch = await searchProjectContent('PROJECT_SEED_01')
  }
  assert.ok(projectSearch.items.some(hit => hit.sessionId === projectSessionId), 'searchProjects must find the indexed project session')
  for (const hit of projectSearch.items) {
    assert.equal(snapshotBeforeSearch.ownedSessionIds.includes(hit.sessionId), false, 'searchProjects leaked owned Bot sessionId')
  }
  const botNameSearch = await searchProjectContent('EXTRA_DIR_WRITE_DONE')
  assert.deepEqual(botNameSearch.items, [], 'searchProjects must exclude Bot chat sessions')
  await recordStep(
    'AC-2',
    'ownership-search-isolation',
    'Inspect Projects tree and run searchProjects for Bot content vs project content',
    'Zero Bot/task sessions appear in Projects tree or searchProjects; normal project session remains searchable',
  )

  // Phase 6 (AC-3): Idempotent requestId delivery + section collapse persistence + SIGKILL cold recovery
  const idemDir = join(session.sandbox.tmpDir, 'idem-ac3-dir')
  mkdirSync(idemDir, { recursive: true })
  const idemReq = {
    action: 'createBot',
    requestId: 'idem-ac3-bot-1',
    name: '幂等验证Bot',
    role: '验证',
    workDir: idemDir,
  }
  const idemRes1 = await callBotsPost<{ botId?: string; id?: string; sessionId?: string; bot?: { id: string; sessionId: string } }>(session.page, idemReq)
  const idemRes2 = await callBotsPost<{ botId?: string; id?: string; sessionId?: string; bot?: { id: string; sessionId: string } }>(session.page, idemReq)
  const idemId1 = idemRes1.botId ?? idemRes1.bot?.id ?? idemRes1.id
  const idemId2 = idemRes2.botId ?? idemRes2.bot?.id ?? idemRes2.id
  const idemSid1 = idemRes1.sessionId ?? idemRes1.bot?.sessionId
  const idemSid2 = idemRes2.sessionId ?? idemRes2.bot?.sessionId
  assert.ok(idemId1 && idemSid1, `createBot response must include botId and sessionId, got: ${JSON.stringify(idemRes1)}`)
  assert.equal(idemId1, idemId2, 'Duplicate requestId must return identical Bot id')
  assert.equal(idemSid1, idemSid2, 'Duplicate requestId must return identical Session id')

  const snapshotIdem = await fetchBotsSnapshot(session.page)
  assert.equal(
    snapshotIdem.bots.filter(b => b.name === '幂等验证Bot').length,
    1,
    'Duplicate requestId must not create duplicate Bot',
  )

  // Collapse 内容团队 section before SIGKILL so we verify section collapse persistence too.
  await ensureLeftSidebarVisible(session.page)
  await sectionToggle.click()
  assert.equal(await sectionToggle.getAttribute('aria-expanded'), 'false')
  await session.page.waitForTimeout(300)

  await recordStep(
    'AC-3',
    'idempotent-before-sigkill',
    'Replay createBot with identical requestId and collapse 内容团队 section before SIGKILL',
    'Single Bot created for duplicate requestId and section collapsed cleanly',
  )

  await assertStoredProjectDraft(session.page, projectSessionId, projectDraft, 'before SIGKILL')
  session = await session.killAndRelaunch({ clearGatewayLogs: true })
  await assertStoredProjectDraft(session.page, projectSessionId, projectDraft, 'after cold restart before opening the project')
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })
  await session.page.locator('[data-row-key^="session:"]').first().waitFor({ state: 'visible', timeout: 20_000 })

  const recoveredSection = session.page.locator('.omx-bots-tree .omx-bot-section-block', { hasText: '内容团队' }).first()
  await recoveredSection.waitFor({ state: 'visible', timeout: 15_000 })
  const recoveredToggle = recoveredSection.locator('.omx-bot-section-toggle').first()
  assert.equal(await recoveredToggle.getAttribute('aria-expanded'), 'false', 'AC-1/AC-3: Collapsed section state must recover after SIGKILL')
  await recoveredToggle.click()
  assert.equal(await recoveredToggle.getAttribute('aria-expanded'), 'true')

  const snapshotRecovered = await fetchBotsSnapshot(session.page)
  assert.equal(snapshotRecovered.bots.filter(b => b.name === '幂等验证Bot').length, 1)
  assert.equal(snapshotRecovered.bots.some(b => b.name === deletedSpecialistName), false)
  assert.ok(snapshotRecovered.bots.some(b => b.name === '策划编辑'))

  // Verify specialist chat history recovered after SIGKILL
  const recoveredSectionId = await recoveredSection.getAttribute('data-section-id')
  assert.ok(recoveredSectionId, 'recovered 内容团队 section must expose data-section-id')
  await session.page
    .locator(`.omx-bots-tree .omx-bot-folder-member[data-bot-parent-folder="${recoveredSectionId}"] .omx-bot-session`, { hasText: '策划编辑' })
    .first()
    .click()
  await waitForResponseText(session.page, 'EXTRA_DIR_WRITE_DONE', 20_000)

  // Verify AC-1 project draft recovered after SIGKILL
  await clickProjectSessionRow(session.page, projectSessionId)
  await session.page.waitForTimeout(250)
  assert.equal(await readComposerText(session.page, projectSessionId), projectDraft, 'AC-1/AC-3: Unsent project draft must survive SIGKILL cold recovery')
  await recordStep(
    'AC-3',
    'sigkill-cold-recovery',
    'Kill host/Electron with SIGKILL, relaunch, and verify Bots, section collapse, chat history, and project draft',
    'All Bots, collapsed section state, EXTRA_DIR_WRITE_DONE history, and project draft recovered with zero duplicates',
  )

  // Phase 7 (AC-4): Dual themes, open overlays/dropdowns, Escape dismissal, and 390px narrow layout
  // Golden mode keeps one real-Electron dark 1440 modal/dropdown + 390 narrow drawer smoke; packaged acceptance runs both themes.
  const themes: ReadonlyArray<'light' | 'dark'> = fullParity ? ['light', 'dark'] : ['dark']
  for (const theme of themes) {
    const isDark = theme === 'dark'
    await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })

    // Open BotFormModal and Model DropdownSelect menu
    await ensureLeftSidebarVisible(session.page)
    const catalogsLoaded = session.page.waitForResponse(
      res => res.url().includes('/omnimux/bots/catalogs') && res.status() === 200,
      { timeout: 15_000 },
    )
    await openBotsCreateMenuItem(session.page, 'bot')
    const modal = session.page.locator('[role="dialog"]').last()
    await modal.waitFor({ state: 'visible', timeout: 10_000 })
    await catalogsLoaded
    await modal.locator('[role="status"]').waitFor({ state: 'hidden', timeout: 10_000 })

    const modelTrigger = modal.locator('button[aria-label="智能体"], button[aria-label="Agent"]').first()
    await modelTrigger.click()
    const openMenu = session.page.locator('.omx-agent-picker-popover[role="dialog"]').last()
    await openMenu.waitFor({ state: 'visible', timeout: 10_000 })

    const overlayGeometry = await session.page.evaluate(() => {
      const popovers = Array.from(document.querySelectorAll('.omx-agent-picker-popover[role="dialog"]'))
      const surface = popovers.at(-1)
      if (!surface) return null
      const rect = surface.getBoundingClientRect()
      const opaqueBg = getComputedStyle(surface).backgroundColor
      return {
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        bg: opaqueBg,
      }
    })
    assert.ok(overlayGeometry !== null, `Open dropdown menu geometry missing in ${theme} theme`)
    assert.ok(overlayGeometry.width > 80 && overlayGeometry.height > 40)
    assert.ok(overlayGeometry.right <= overlayGeometry.innerWidth)
    assert.ok(overlayGeometry.bottom <= overlayGeometry.innerHeight)
    assert.notEqual(overlayGeometry.bg, '')
    assert.notEqual(overlayGeometry.bg, 'rgba(0, 0, 0, 0)')
    assert.notEqual(overlayGeometry.bg, 'transparent')

    await recordStep(
      'AC-4',
      `${theme}-modal-overlay`,
      `Open BotFormModal and model DropdownSelect menu at 1440x900 (${theme} theme)`,
      `Open menu is opaque (${overlayGeometry.bg}), inside viewport, and free of overflow`,
    )

    await session.page.keyboard.press('Escape')
    await openMenu.waitFor({ state: 'hidden', timeout: 5_000 })
    await session.page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden', timeout: 5_000 })

    // 390px narrow drawer layout check
    await inspectOverlayAndLayout(session.page, isDark, { width: 390, height: 844 })
    const botsVisibleInNarrow = await session.page.locator('.omx-bots-tree').isVisible()
    if (!botsVisibleInNarrow) {
      const toggleDrawerBtn = session.page.locator('[data-omnimux-sidebar-toggle-topbar="1"]').first()
      await toggleDrawerBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await toggleDrawerBtn.click()
      await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 10_000 })
    }
    const narrowOverflow = await session.page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(narrowOverflow.scrollWidth <= 390, `390px overflow in ${theme}: ${JSON.stringify(narrowOverflow)}`)

    await recordStep(
      'AC-4',
      `${theme}-390px-narrow`,
      `Verify 390x844 narrow viewport & sidebar drawer in ${theme} theme`,
      `scrollWidth=${String(narrowOverflow.scrollWidth)} <= 390 with Bots tree accessible`,
    )

    // Restore 1440x900 if drawer was toggled open
    await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })
    if (!(await session.page.locator('.omx-bots-tree').isVisible())) {
      await session.page.locator('[data-omnimux-sidebar-toggle-topbar="1"]').first().click()
      await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 10_000 })
    }
  }

  // Restore light scheme before final close
  await session.page.emulateMedia({ colorScheme: 'light' })

  const mainBotId = snapshotRecovered.mainBotIds[0] ?? ''
  const mainBotObj = snapshotRecovered.bots.find(b => b.id === mainBotId)
  assert.ok(mainBotId.length > 0 && mainBotObj, 'Main Bot must remain recorded in final snapshot')

  return {
    initialSession,
    finalSession: session,
    mainBotId,
    mainBotSessionId: mainBotObj.sessionId,
    specialistNames: specialistSpecs.filter(s => s.name !== deletedSpecialistName).map(s => s.name),
    deletedSpecialistName,
    extraDirFile: extraTargetFile,
  }
}
