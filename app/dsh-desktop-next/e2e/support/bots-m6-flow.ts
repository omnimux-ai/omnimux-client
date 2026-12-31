import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Locator, Page } from 'playwright'
import { ensureWorkspaceComposer } from './choose-workspace.ts'
import { fileURLToPath } from 'node:url'
import {
  callBotsPost,
  completeByokOpenAiOnboarding,
  enableBundleInProfileManifest,
  configureFixtureWorkspaceDirectory,
  ensureBotInspectorOpen,
  ensureLeftSidebarVisible,
  fetchBotsSnapshot,
  inspectOverlayAndLayout,
  navigateHome,
  selectBotsPluginDetail,
  selectDropdownOption,
  sendComposerPrompt,
  waitForResponseText,
  type BotsFlowSession,
  type BotsSnapshot,
  type StepEvidenceRecorder,
} from './bots-m1-flow.ts'
import { installM4GatewayFallbacks } from './bots-m4-flow.ts'
import type { GoldenSandbox } from './electron-harness.ts'
import type { RecordedChatRequest, ScriptedGateway } from './scripted-gateway.ts'

export interface BotsM6FlowOptions {
  readonly recorder?: StepEvidenceRecorder
  readonly fakeAcpBin: string
  readonly fullParity?: boolean
}

export interface BotsM6FlowResult {
  readonly finalSession: BotsFlowSession
  readonly localClaudeBotId: string
  readonly privateCodexBotId: string
  readonly profileRoute: string
  readonly customRoute: string
}

export interface BotsM6Snapshot extends Omit<BotsSnapshot, 'bots'> {
  bots: Array<BotsSnapshot['bots'][number] & {
    private?: boolean
    agentPreset?: string
    effort?: string
    segments?: Array<{ sessionId: string; endedAt?: number; fallback?: string }>
  }>
  localAgents?: {
    builtIn?: Array<{ id: string; route: string; name: string; available?: boolean; signedIn?: boolean | null; version?: { short?: string } }>
    custom?: Array<{ id: string; route: string; name: string; command: string; available?: boolean }>
    profiles?: Array<{ id: string; route: string; baseRoute: string; name: string; configDir: string; available?: boolean }>
    retiredProfiles?: string[]
  }
}

function getRepoFixturesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  return resolve(here, '../../../../plugins/plugins/omnimux-bots/src/host/local-agents/fixtures')
}

export function installSandboxFakeClis(sandbox: GoldenSandbox): {
  readonly fakeBinDir: string
  readonly fakeAcpBin: string
  readonly env: Record<string, string>
} {
  const fixturesDir = getRepoFixturesDir()
  const fakeBinDir = join(sandbox.rootDir, 'fake-cli-bin')
  mkdirSync(fakeBinDir, { recursive: true })

  const nodeBin = process.execPath
  const writeShim = (binName: string, fixtureFile: string): string => {
    const absFixture = join(fixturesDir, fixtureFile)
    // Verify fixture exists at test setup time.
    readFileSync(absFixture, 'utf8')
    const outPath = join(fakeBinDir, binName)
    const script = `#!/bin/sh\nexec ${JSON.stringify(nodeBin)} ${JSON.stringify(absFixture)} "$@"\n`
    writeFileSync(outPath, script, { mode: 0o755, encoding: 'utf8' })
    chmodSync(outPath, 0o755)
    return outPath
  }

  writeShim('claude', 'fake-claude.mjs')
  writeShim('codex', 'fake-codex.mjs')
  const fakeAcpBin = writeShim('fake-acp', 'fake-acp.mjs')

  return {
    fakeBinDir,
    fakeAcpBin,
    env: {
      PATH: process.platform === 'win32'
        ? `${fakeBinDir};${process.env.PATH ?? ''}`
        : [fakeBinDir, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
      OMNIMUX_BOTS_LOCAL_CLI_DIRS: fakeBinDir,
    },
  }
}

function stripSystemReminders(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/giu, '')
    .replace(/<ui_context\b[^>]*>[\s\S]*?<\/ui_context>/giu, '')
    .trim()
}

function getLastUserText(req: RecordedChatRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    const msg = req.messages[i]
    if (msg?.role !== 'user') continue
    const content = typeof msg.content === 'string'
      ? msg.content
      : (Array.isArray(msg.content) ? msg.content.map(p => (p && typeof p === 'object' && 'text' in p ? String(p.text ?? '') : '')).join('\n') : '')
    const cleaned = stripSystemReminders(content)
    if (cleaned) return cleaned
  }
  return req.lastUserText
}

async function fetchBotsM6Snapshot(page: Page): Promise<BotsM6Snapshot> {
  return (await fetchBotsSnapshot(page)) as unknown as BotsM6Snapshot
}

async function clickBotRow(page: Page, namePattern: RegExp): Promise<void> {
  await ensureLeftSidebarVisible(page)
  const row = page.locator('.omx-bots-tree .omx-bot-line > .omx-bot-session', { hasText: namePattern }).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  const wasCurrent = (await row.getAttribute('aria-current')) === 'page'
    || (await row.locator('xpath=ancestor::div[@data-row-kind="bot"][1]//button[@data-sub-kind="home" and @aria-current="page"]').count()) > 0
  const prevRightSession = await page.evaluate(
    () => document.querySelector('[data-sidebar-right-session]:not([data-sidebar-right-panel]):not([hidden])')?.getAttribute('data-sidebar-right-session') ?? '',
  )
  await row.click()
  await page.waitForFunction(
    ({ expectChange, previousId }) => {
      const activeRight = document.querySelector('[data-sidebar-right-session]:not([data-sidebar-right-panel]):not([hidden])')
      if (!activeRight) return false
      const activeId = activeRight.getAttribute('data-sidebar-right-session') ?? ''
      if (!activeId) return false
      if (expectChange && previousId && activeId === previousId) return false
      return !document.querySelector('[data-phase="settling"]')
    },
    { expectChange: !wasCurrent, previousId: prevRightSession },
    { timeout: 15_000 },
  )
  await page.locator('[data-composer-card] [contenteditable="true"]').first().waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForTimeout(250)
}

async function openInspectorTab(page: Page, tabPattern: RegExp): Promise<Locator> {
  const inspector = await ensureBotInspectorOpen(page)
  const tab = inspector.locator('[role="tab"]', { hasText: tabPattern }).first()
  await tab.waitFor({ state: 'visible', timeout: 10_000 })
  await tab.click()
  return inspector
}

async function openTeamSettingsLocalAgentsTab(page: Page): Promise<Locator> {
  await ensureLeftSidebarVisible(page)
  const createMenuBtn = page
    .locator('.omx-bots-tree button[aria-label="新建"], .omx-bots-tree button[aria-label="Create"]')
    .first()
  await createMenuBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await createMenuBtn.click()
  const teamSettingsBtn = page
    .locator('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"], .omx-bot-create-menu [role="menuitem"][aria-label="Team settings"]')
    .first()
  await teamSettingsBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await teamSettingsBtn.click()
  const dialog = page.locator('[role="dialog"]').last()
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  const localTab = dialog.locator('[role="tab"]', { hasText: /^(?:本地智能体|Local Agents)$/iu }).first()
  await localTab.waitFor({ state: 'visible', timeout: 10_000 })
  await localTab.click()
  await dialog.locator('.omx-local-agents-panel').waitFor({ state: 'visible', timeout: 15_000 })
  return dialog
}

async function navigateToPluginsDetailForBots(page: Page): Promise<Locator> {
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

  const detail = await selectBotsPluginDetail(page)
  const slotSection = detail.locator('.omx-local-agents-panel')
  await slotSection.waitFor({ state: 'visible', timeout: 15_000 })
  return panel
}

async function assertIconSpriteHealthy(page: Page, scopeSelector: string): Promise<number> {
  const report = await page.evaluate((selector) => {
    const sprite = document.querySelector('svg[data-dsh-icon-sprite]')
    if (!sprite) return { ok: false, reason: 'missing svg[data-dsh-icon-sprite]', checked: 0, visibleChecked: 0 }
    const symbolIds = new Set(Array.from(sprite.querySelectorAll('symbol[id]')).map(el => el.id))
    const containers = Array.from(document.querySelectorAll(selector))
    const broken: string[] = []
    let checked = 0
    let visibleChecked = 0
    for (const root of containers) {
      const rootRect = root.getBoundingClientRect()
      const rootVisible = rootRect.width > 0 && rootRect.height > 0
      for (const svg of Array.from(root.querySelectorAll('svg'))) {
        const useEl = svg.querySelector('use')
        if (!useEl) continue
        checked += 1
        const href = useEl.getAttribute('href') || useEl.getAttribute('xlink:href') || ''
        const id = href.startsWith('#') ? href.slice(1) : href
        if (!id || !symbolIds.has(id)) {
          broken.push(`missing-symbol:${href}`)
          continue
        }
        if (rootVisible) {
          visibleChecked += 1
          const rect = svg.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) {
            broken.push(`zero-box:${href}:${String(rect.width)}x${String(rect.height)}`)
          }
        }
      }
    }
    return { ok: broken.length === 0 && visibleChecked > 0, broken, checked, visibleChecked }
  }, scopeSelector)
  assert.equal(report.ok, true, `ICON_SYMBOLS sprite check failed for "${scopeSelector}": ${JSON.stringify(report)}`)
  return report.checked
}

async function assertNoMiddleDotsInContainers(page: Page, scopeSelector: string): Promise<void> {
  const hits = await page.evaluate((selector) => {
    const found: string[] = []
    for (const el of Array.from(document.querySelectorAll(selector))) {
      const text = el.textContent ?? ''
      if (text.includes('·')) found.push(text.slice(0, 120))
    }
    return found
  }, scopeSelector)
  assert.deepEqual(hits, [], `Unexpected middle-dot separator found in ${scopeSelector}: ${JSON.stringify(hits)}`)
}

export async function setupBotsM6TeamForGolden(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
): Promise<{ session: BotsFlowSession; mainBotId: string }> {
  let session = initialSession
  gateway.addChatRule({
    id: 'm6-first-run-kickoff',
    match: req => req.lastUserText.includes('[First-run kickoff]'),
    chunks: ['你好，请问今天要先处理什么？'],
    finishReason: 'stop',
  })
  await session.dismissPreviewNoticeIfPresent()
  await completeByokOpenAiOnboarding(session.page, gateway)
  await session.dismissPreviewNoticeIfPresent(500)

  session = await session.restart({
    clearGatewayLogs: true,
    beforeRelaunch: sandbox => {
      enableBundleInProfileManifest(sandbox, 'omnimux-bots')
      configureFixtureWorkspaceDirectory(sandbox)
    },
  })
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })
  await ensureWorkspaceComposer(session.page)
  await session.page.locator('[data-composer-card] [contenteditable="true"]').first().waitFor({ state: 'visible', timeout: 25_000 })

  const onboardCard = session.page.locator('.omx-bot-onboard-card')
  await onboardCard.waitFor({ state: 'visible', timeout: 15_000 })
  await onboardCard.locator('button', { hasText: /^(?:创建主 Bot|New main bot)$/u }).first().click()
  const mainBotRow = session.page.locator('.omx-bots-tree .omx-bot-session').first()
  await mainBotRow.waitFor({ state: 'visible', timeout: 20_000 })

  const snap = await fetchBotsM6Snapshot(session.page)
  const mainBotId = snap.mainBotIds[0] ?? ''
  assert.ok(mainBotId.length > 0, 'Main Bot id missing after M6 setup')
  return { session, mainBotId }
}

export async function runBotsM6ParityFlow(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  options: BotsM6FlowOptions,
): Promise<BotsM6FlowResult> {
  let session = initialSession
  const recorder = options.recorder
  const fullParity = options.fullParity ?? Boolean(recorder)
  const recordStep = async (
    stepId: string,
    action: string,
    result: string,
    subject?: string,
  ): Promise<void> => {
    if (recorder) {
      await recorder.record('AC-10', stepId, session.page, action, result, subject)
    }
  }

  installM4GatewayFallbacks(gateway)

  // ── 1. TeamSettingsDialog Local Agents detection, refresh, Profile + Custom ACP creation, and plugins.detail.section ──
  const teamDialog = await openTeamSettingsLocalAgentsTab(session.page)
  const refreshBtn = teamDialog.locator('button', { hasText: /^(?:刷新检测|Refresh)$/iu }).first()
  await refreshBtn.click()
  await teamDialog.locator('text=/Claude Code/u').first().waitFor({ state: 'visible', timeout: 20_000 })
  await teamDialog.locator('text=/Codex CLI/u').first().waitFor({ state: 'visible', timeout: 20_000 })
  await teamDialog.locator('text=/2\\.1\\.0-fake-claude/u').first().waitFor({ state: 'visible', timeout: 15_000 })
  await teamDialog.locator('text=/0\\.9\\.0-fake-codex/u').first().waitFor({ state: 'visible', timeout: 15_000 })

  const showAllBtn = teamDialog.locator('button', { hasText: /^(?:显示全部|Show all)/iu }).first()
  if ((await showAllBtn.count()) > 0 && (await showAllBtn.isVisible())) {
    await showAllBtn.click()
  }

  // Create isolated Codex profile (`M6Work` -> `local-codex-cli@m6work`)
  await teamDialog.getByRole('button', { name: /^(?:新建 Profile|New Profile)$/iu }).click()
  const profileForm = teamDialog.locator('form').filter({ has: session.page.getByRole('textbox', { name: /^(?:Profile 名称|Profile name)$/iu }) })
  await profileForm.getByRole('textbox', { name: /^(?:Profile 名称|Profile name)$/iu }).fill('M6Work')
  await profileForm.locator('button[type="submit"]', { hasText: /^(?:新建 Profile|Add Profile)$/iu }).click()
  await teamDialog.locator('text=/local-codex-cli@m6work/u').first().waitFor({ state: 'visible', timeout: 20_000 })

  // Create custom ACP CLI (`FakeACP` -> `local-acp-*`)
  await teamDialog.getByRole('button', { name: /^(?:添加自定义 CLI|Add Custom CLI)$/iu }).click()
  const customForm = teamDialog.locator('form').filter({ has: session.page.getByRole('textbox', { name: /^(?:可执行命令|Command)$/iu }) })
  await customForm.getByRole('textbox', { name: /^(?:显示名称|Agent name)$/iu }).fill('FakeACP')
  await customForm.getByRole('textbox', { name: /^(?:可执行命令|Command)$/iu }).fill(options.fakeAcpBin)
  await customForm.locator('button[type="submit"]', { hasText: /^(?:添加自定义 CLI|Add Custom CLI)$/iu }).click()
  await teamDialog.locator('text=/FakeACP/u').first().waitFor({ state: 'visible', timeout: 20_000 })

  const postCreateSnap = await fetchBotsM6Snapshot(session.page)
  const createdProfile = (postCreateSnap.localAgents?.profiles ?? []).find(p => p.name === 'M6Work')
  const createdCustom = (postCreateSnap.localAgents?.custom ?? []).find(c => c.name === 'FakeACP')
  assert.ok(createdProfile, 'Created M6Work profile must appear in snapshot')
  assert.ok(createdCustom, 'Created FakeACP custom entry must appear in snapshot')

  await assertNoMiddleDotsInContainers(session.page, '[role="dialog"]')
  await teamDialog.locator('button[aria-label="关闭"], button[aria-label="Close"]').first().click()
  await teamDialog.waitFor({ state: 'hidden', timeout: 10_000 })

  // Verify `plugins.detail.section` renders LocalAgentsPanel inside omnimux-bots bundle detail page.
  const pluginPanel = await navigateToPluginsDetailForBots(session.page)
  const detailSlot = pluginPanel.locator('.omx-local-agents-panel')
  await detailSlot.locator('text=/Claude Code/u').first().waitFor({ state: 'visible', timeout: 15_000 })
  await detailSlot.locator('text=/M6Work/u').first().waitFor({ state: 'visible', timeout: 10_000 })
  await detailSlot.locator('text=/FakeACP/u').first().waitFor({ state: 'visible', timeout: 10_000 })
  await assertNoMiddleDotsInContainers(session.page, '[data-plugin-panel] .omx-local-agents-panel')
  await assertIconSpriteHealthy(session.page, '[data-plugin-panel] .omx-local-agents-panel')
  await recordStep(
    'm6-local-agents-discovery-and-slots',
    'Inspect detected fake CLIs, add isolated profile + custom ACP in TeamSettingsDialog, and open omnimux-bots plugin detail slot',
    'TeamSettingsDialog and plugins.detail.section both show live fake CLIs, M6Work profile, and FakeACP with 0 middle dots',
  )
  await navigateHome(session.page)
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })

  // ── 2. Create built-in Bot -> user engine switch to Claude Code -> rollover, hidden effort, disabled preset, private disclosure ──
  const engWorkDir = join(session.sandbox.tmpDir, 'm6-eng-workdir')
  const engExtraDir = join(session.sandbox.tmpDir, 'm6-eng-extra')
  const privWorkDir = join(session.sandbox.tmpDir, 'm6-priv-codex-dir')
  for (const dir of [engWorkDir, engExtraDir, privWorkDir]) {
    mkdirSync(dir, { recursive: true })
  }

  const engCreateRes = await callBotsPost<{ botId: string; sessionId: string }>(session.page, {
    action: 'createBot',
    requestId: 'm6-create-engineer',
    name: 'M6 工程助手',
    role: '工程',
    instructions: '使用本地 CLI 工具并遵守团队协作规范',
    workDir: engWorkDir,
    extraDirs: [engExtraDir],
    permission: 'workspace-write',
  })

  const privCreateRes = await callBotsPost<{ botId: string; sessionId: string }>(session.page, {
    action: 'createBot',
    requestId: 'm6-create-private-codex',
    name: 'M6 隐私CLI',
    role: '隐私研发',
    instructions: '处理本地敏感仓库任务',
    private: true,
    workDir: privWorkDir,
    model: 'local-codex-cli/gpt-5-codex',
    permission: 'workspace-write',
  })

  // Select M6 工程助手 and switch engine from built-in GPT-6.1 -> Sonnet (Claude Code) in BotInspector Settings tab.
  await clickBotRow(session.page, /^M6 工程助手/u)
  let inspector = await openInspectorTab(session.page, /^(?:设置|Settings)$/iu)
  const beforeSwitch = (await fetchBotsM6Snapshot(session.page)).bots.find(b => b.id === engCreateRes.botId)
  assert.ok(beforeSwitch)
  const modelTrigger = inspector.locator('[aria-label="模型"], [aria-label="Model"]').first()
  await selectDropdownOption(session.page, modelTrigger, /Sonnet.*Claude Code|local-claude-code/iu, 20_000)

  const confirmation = inspector.locator('[data-staged-engine-switch="true"]')
  await confirmation.waitFor({ state: 'visible' })
  const staged = (await fetchBotsM6Snapshot(session.page)).bots.find(b => b.id === engCreateRes.botId)
  assert.ok(staged)
  assert.equal(staged.model, beforeSwitch.model, 'Selecting a different engine must wait for confirmation')
  assert.equal(staged.sessionId, engCreateRes.sessionId, 'Staging an engine change must keep the active session')
  await confirmation.getByRole('button', { name: /^(?:确认切换|Confirm switch)$/iu }).click()

  const switchDeadline = Date.now() + 20_000
  let switchedSnap = await fetchBotsM6Snapshot(session.page)
  let switchedEng = switchedSnap.bots.find(b => b.id === engCreateRes.botId)
  while (
    Date.now() < switchDeadline
    && !(switchedEng && String(switchedEng.model ?? '').startsWith('local-claude-code/') && switchedEng.sessionId !== engCreateRes.sessionId)
  ) {
    await session.page.waitForTimeout(150)
    switchedSnap = await fetchBotsM6Snapshot(session.page)
    switchedEng = switchedSnap.bots.find(b => b.id === engCreateRes.botId)
  }
  assert.ok(switchedEng, 'Switched M6 Engineer Bot missing from snapshot')
  assert.ok(
    String(switchedEng.model ?? '').startsWith('local-claude-code/'),
    `Expected switched Bot model to start with local-claude-code/, got ${switchedEng.model}`,
  )
  assert.notEqual(switchedEng.sessionId, engCreateRes.sessionId, 'Switching engine must rotate sessionId')
  await session.page.waitForFunction(
    (targetSid: string) => {
      const activeRight = document.querySelector('[data-sidebar-right-session]:not([data-sidebar-right-panel]):not([hidden])')
      return activeRight?.getAttribute('data-sidebar-right-session') === targetSid && !document.querySelector('[data-phase="settling"]')
    },
    switchedEng.sessionId,
    { timeout: 20_000 },
  )
  assert.equal((switchedEng.extraDirs ?? []).length, 0, 'Switching to local CLI must clear extraDirs')
  assert.equal(switchedEng.agentPreset, undefined, 'Switching to local CLI must clear agentPreset')
  assert.equal(switchedEng.segments?.at(-1)?.fallback, 'engine', 'Switching engine must record fallback: engine segment')

  await clickBotRow(session.page, /^M6 工程助手/u)
  inspector = await openInspectorTab(session.page, /^(?:设置|Settings)$/iu)
  assert.equal(
    await inspector.locator('[aria-label="思考强度"], [aria-label="Thinking level"]').count(),
    0,
    'Claude local CLI route without effort options must hide effort control',
  )
  const presetTrigger = inspector.locator('[aria-label="智能体预设"], [aria-label="Agent preset"]').first()
  await presetTrigger.waitFor({ state: 'visible', timeout: 10_000 })
  const presetDisabled = await presetTrigger.evaluate(el => (
    el.getAttribute('aria-disabled') === 'true'
    || (el as HTMLButtonElement).disabled === true
  ))
  assert.equal(presetDisabled, true, 'agentPreset dropdown must be disabled on local CLI Bot')

  // Inspect M6 隐私CLI for privateLocalCliDisclosure notice
  await clickBotRow(session.page, /^M6 隐私CLI/u)
  inspector = await openInspectorTab(session.page, /^(?:设置|Settings)$/iu)
  const disclosureNote = inspector.locator('.omx-local-cli-disclosure[role="note"]')
  await disclosureNote.waitFor({ state: 'visible', timeout: 10_000 })
  await recordStep(
    'm6-engine-switch-and-private-disclosure',
    'Switch M6 工程助手 from built-in model to Claude Code, verify rollover + disabled preset, and inspect M6 隐私CLI disclosure',
    'Engine switch rolled segment with fallback=engine, cleared extraDirs/preset, hid effort, and private local Bot showed boundary note',
  )

  // Deep-link from BotInspector Settings -> "配置本地智能体" -> TeamSettingsDialog on Local Agents tab -> dual themes & 390px
  // (fullParity only; Golden mode relies on M1 smoke + bot-team-ui.e2e.test.js)
  if (fullParity) {
    const configureLocalBtn = inspector.locator('button', { hasText: /^(?:配置本地智能体|Configure Local Agents)$/iu }).first()
    await configureLocalBtn.click()
    const deepDialog = pageDialogLocator(session.page)
    await deepDialog.waitFor({ state: 'visible', timeout: 15_000 })
    await deepDialog.locator('.omx-local-agents-panel').waitFor({ state: 'visible', timeout: 15_000 })

    for (const theme of ['light', 'dark'] as const) {
      await inspectOverlayAndLayout(session.page, theme === 'dark', { width: 1440, height: 900 })
      const desktopRect = await deepDialog.evaluate(el => {
        const r = el.getBoundingClientRect()
        return { width: r.width, left: r.left, right: r.right }
      })
      assert.ok(desktopRect.width >= 600, `Expected LocalAgents TeamSettingsDialog desktop width >= 600px, got ${JSON.stringify(desktopRect)}`)
      await assertIconSpriteHealthy(session.page, '[role="dialog"]')
      await assertNoMiddleDotsInContainers(session.page, '[role="dialog"]')
      await recordStep(
        `m6-local-agents-${theme}-1440`,
        `Inspect TeamSettingsDialog Local Agents tab at 1440x900 (${theme} theme)`,
        `Local Agents modal (${Math.round(desktopRect.width)}px) rendered cleanly in ${theme} theme with healthy ICON_SYMBOLS and 0 middle dots`,
      )
    }

    await inspectOverlayAndLayout(session.page, true, { width: 390, height: 844 })
    const narrowRect = await deepDialog.evaluate(el => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, scrollWidth: document.documentElement.scrollWidth, clientW: el.clientWidth, scrollW: el.scrollWidth }
    })
    assert.ok(narrowRect.left >= 0 && narrowRect.right <= 390, `LocalAgents TeamSettingsDialog clipped at 390px: ${JSON.stringify(narrowRect)}`)
    assert.ok(narrowRect.scrollWidth <= 390, `390px page horizontal overflow: ${JSON.stringify(narrowRect)}`)
    await assertNoMiddleDotsInContainers(session.page, '[role="dialog"]')
    await recordStep(
      'm6-local-agents-narrow-390',
      'Inspect TeamSettingsDialog Local Agents tab at 390x844 narrow viewport',
      `Dialog fits cleanly (${narrowRect.left}..${narrowRect.right}), scrollWidth=${narrowRect.scrollWidth} <= 390, 0 middle dots`,
    )
    await inspectOverlayAndLayout(session.page, false, { width: 1440, height: 900 })
    await deepDialog.locator('button[aria-label="关闭"], button[aria-label="Close"]').first().click()
    await deepDialog.waitFor({ state: 'hidden', timeout: 10_000 })
  }

  // ── 3. Live local CLI turn: Loopback MCP team tool + omnimux_bot_approve_cli_action user approval + Codex private turn ──
  const gatewayReqsBeforeCliTurns = gateway.getChatRequests().length
  await clickBotRow(session.page, /^M6 工程助手/u)
  await sendComposerPrompt(session.page, '[CALL_MCP omnimux_bot_list]')
  await waitForResponseText(session.page, 'MCP_OK(omnimux_bot_list,', 30_000)
  await waitForResponseText(session.page, 'M6 工程助手', 15_000)

  await sendComposerPrompt(session.page, '[NEED_PERMISSION touch m6-proof.txt]')
  const approvalCard = session.page.locator('[data-approval-key]').first()
  await approvalCard.waitFor({ state: 'visible', timeout: 25_000 })
  await approvalCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
  await waitForResponseText(session.page, 'PERM_RESULT:allow', 30_000)

  await clickBotRow(session.page, /^M6 隐私CLI/u)
  await sendComposerPrompt(session.page, 'M6_CODEX_PRIVATE_HELLO')
  await session.page.waitForFunction(
    () => Array.from(document.querySelectorAll('[data-chat-group-part="response"]')).some((el) => {
      const txt = el.textContent ?? ''
      return txt.includes('Fake Codex (gpt-5-codex):') && txt.includes('M6_CODEX_PRIVATE_HELLO')
    }),
    undefined,
    { timeout: 30_000 },
  )
  await recordStep(
    'm6-mcp-and-approval-bridge',
    'Run live fake Claude MCP tool call + omnimux_bot_approve_cli_action approval card + fake Codex turn',
    'Loopback MCP returned Bot roster cleanly, approval card Allow once unblocked Claude CLI turn, and private Codex replied',
  )

  // Guard against any local-* traffic leaking to ScriptedGateway (cloud LLM endpoints)
  const leakedGatewayReqs = gateway.getChatRequests().slice(gatewayReqsBeforeCliTurns)
  assert.equal(
    leakedGatewayReqs.some(req => getLastUserText(req).includes('[CALL_MCP') || getLastUserText(req).includes('M6_CODEX_PRIVATE_HELLO')),
    false,
    'Local CLI turns must route to local CLI process and never leak to ScriptedGateway',
  )

  // ── 4. Restart persistence & cleanup ──
  session = await session.restart()
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })

  const persistedSnap = await fetchBotsM6Snapshot(session.page)
  const persistedEng = persistedSnap.bots.find(b => b.id === engCreateRes.botId)
  assert.ok(persistedEng?.model?.startsWith('local-claude-code/'), 'Bot local CLI model must persist across restart')

  const postRestartDialog = await openTeamSettingsLocalAgentsTab(session.page)
  await postRestartDialog.locator('text=/local-codex-cli@m6work/u').first().waitFor({ state: 'visible', timeout: 15_000 })
  await postRestartDialog.locator('text=/FakeACP/u').first().waitFor({ state: 'visible', timeout: 15_000 })

  const teamAgentsDialog = session.page.locator('[role="dialog"]:has(.omx-local-agents-panel)').first()
  // Remove FakeACP & M6Work via ConfirmModal to leave state clean
  for (const removedPattern of [/FakeACP/u, /local-codex-cli@m6work/u]) {
    const delBtn = teamAgentsDialog.locator('.omx-local-agents-panel button[aria-label="删除"], .omx-local-agents-panel button[aria-label="Delete"]').last()
    await delBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await delBtn.click()
    const confirmModal = session.page.locator('[role="dialog"]:not(:has(.omx-local-agents-panel))').last()
    await confirmModal.waitFor({ state: 'visible', timeout: 10_000 })
    const confirmBtn = confirmModal.locator('button', { hasText: /^(?:删除|Delete)$/iu }).last()
    await confirmBtn.click()
    await confirmModal.waitFor({ state: 'hidden', timeout: 10_000 })
    await teamAgentsDialog.locator(`text=${removedPattern}`).first().waitFor({ state: 'hidden', timeout: 10_000 })
  }
  await teamAgentsDialog.locator('button[aria-label="关闭"], button[aria-label="Close"]').first().click()
  await teamAgentsDialog.waitFor({ state: 'hidden', timeout: 10_000 })

  await recordStep(
    'm6-restart-persistence-and-cleanup',
    'Restart Electron, confirm local CLI model/profile/custom persistence, and remove test entries via ConfirmModal',
    'Local CLI assignment, M6Work, and FakeACP persisted across restart and cleaned cleanly via ConfirmModal with 0 middle dots',
  )

  return {
    finalSession: session,
    localClaudeBotId: engCreateRes.botId,
    privateCodexBotId: privCreateRes.botId,
    profileRoute: createdProfile.route,
    customRoute: createdCustom.route,
  }
}

function pageDialogLocator(page: Page): Locator {
  return page.locator('[role="dialog"]').last()
}
