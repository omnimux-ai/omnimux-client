import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright'
import { ensureWorkspaceComposer } from './choose-workspace.ts'
import {
  callBotsPost,
  completeByokOpenAiOnboarding,
  configureSecondaryByokModel,
  enableBundleInProfileManifest,
  configureFixtureWorkspaceDirectory,
  ensureBotInspectorOpen,
  ensureLeftSidebarVisible,
  fetchBotsSnapshot,
  inspectOverlayAndLayout,
  openBotsCreateMenuItem,
  openPermissionMenu,
  sendComposerPrompt,
  waitForResponseText,
  type BotsFlowSession,
  type BotsSnapshot,
  type StepEvidenceRecorder,
} from './bots-m1-flow.ts'
import { installM4GatewayFallbacks } from './bots-m4-flow.ts'
import {
  countToolsAfterLastUser,
  extractMessageText,
  getMessagesAfterLastUser,
  getToolResultsAfterLastUser,
  getTurnPromptText,
  type RecordedChatRequest,
  type ScriptedGateway,
} from './scripted-gateway.ts'

export interface BotsM5FlowOptions {
  readonly recorder?: StepEvidenceRecorder
  readonly fullParity?: boolean
}

export interface BotsM5BotSnapshot {
  id: string
  name: string
  role?: string
  model?: string
  permission?: string
  private?: boolean
  workspaceId?: string
  workDir?: string
  extraDirs?: string[]
  sectionId?: string
  sessionId: string
  tasks?: Array<{ id: string; title: string; status?: string; origin?: string; sessionId?: string; workId?: string }>
}

export interface BotsM5RoomSnapshot {
  id: string
  name: string
  members: string[]
  admin?: string | null
  workDir?: string
}

export interface BotsM5PrivateArchiveSnapshot {
  id: string
  name: string
  workDir?: string
  archivedAt?: number
  archiving?: boolean
  sessionIds?: string[]
}

export interface BotsM5Snapshot extends Omit<BotsSnapshot, 'bots'> {
  bots: BotsM5BotSnapshot[]
  rooms?: BotsM5RoomSnapshot[]
  privateArchives?: BotsM5PrivateArchiveSnapshot[]
}

export interface BotsM5FlowResult {
  readonly finalSession: BotsFlowSession
  readonly mainBotId: string
  readonly privateBotId: string
  readonly toggleBotId: string
  readonly companionBotId: string
}

function getToolResultListAfterLastUser(req: RecordedChatRequest): Array<{ name?: string; text: string }> {
  return getMessagesAfterLastUser(req)
    .filter(m => m.role === 'tool')
    .map(m => ({ name: m.name, text: extractMessageText(m.content) }))
}

function getToolSchemaList(req: RecordedChatRequest): Array<{ name: string; parameters?: Record<string, unknown> }> {
  return (req.tools ?? []).flatMap(tool => {
    if (!tool || typeof tool !== 'object') return []
    const obj = tool as { function?: { name?: string; parameters?: Record<string, unknown> }; name?: string; parameters?: Record<string, unknown> }
    const name = obj.function?.name ?? obj.name
    if (typeof name !== 'string' || !name) return []
    const parameters = obj.function?.parameters ?? obj.parameters
    return [parameters !== undefined ? { name, parameters } : { name }]
  })
}

async function fetchBotsM5Snapshot(page: Page): Promise<BotsM5Snapshot> {
  return (await fetchBotsSnapshot(page)) as unknown as BotsM5Snapshot
}

async function waitForM5Snapshot(
  page: Page,
  predicate: (snap: BotsM5Snapshot) => boolean,
  description: string,
  timeoutMs = 25_000,
): Promise<BotsM5Snapshot> {
  const deadline = Date.now() + timeoutMs
  let lastSnap: BotsM5Snapshot | undefined
  while (Date.now() < deadline) {
    lastSnap = await fetchBotsM5Snapshot(page)
    if (predicate(lastSnap)) return lastSnap
    await page.waitForTimeout(200)
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for snapshot (${description}). Last: ${JSON.stringify(lastSnap)}`)
}

async function fetchPrivateArchives(page: Page): Promise<BotsM5PrivateArchiveSnapshot[]> {
  const payload = await page.evaluate(async () => {
    const res = await fetch('/omnimux/bots/private-archives', { credentials: 'same-origin' })
    return { ok: res.ok, status: res.status, json: await res.json() }
  })
  assert.equal(payload.ok, true, `GET /omnimux/bots/private-archives failed: ${JSON.stringify(payload)}`)
  const result = (payload.json as { result?: { archives?: BotsM5PrivateArchiveSnapshot[] } }).result
  return Array.isArray(result?.archives) ? result.archives : []
}

async function postBotsSubroute<T = unknown>(page: Page, subpath: string, body: Record<string, unknown>): Promise<T> {
  const payload = await page.evaluate(
    async ({ path, reqBody }) => {
      const res = await fetch(`/omnimux/bots/${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(reqBody),
      })
      return { ok: res.ok, status: res.status, json: await res.json() }
    },
    { path: subpath, reqBody: body },
  )
  assert.equal(payload.ok, true, `POST /omnimux/bots/${subpath} failed: ${JSON.stringify(payload)}`)
  return (payload.json as { result: T }).result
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

async function assertPrivateArchiveBadge(page: Page, expectedCount: number): Promise<void> {
  const alertTrigger = page.locator('.omx-bots-tree .omx-bots-create-trigger[data-has-alert="true"]')
  if (expectedCount > 0) {
    await alertTrigger.waitFor({ state: 'visible', timeout: 10_000 })
    const trigger = page.locator('.omx-bots-tree .omx-bots-create-trigger').first()
    await trigger.click()
    const menu = page.locator('.omx-bot-create-menu').first()
    const badge = menu.locator('.omx-team-archives-badge').first()
    await badge.waitFor({ state: 'visible', timeout: 10_000 })
    assert.equal((await badge.innerText()).trim(), String(expectedCount))
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden', timeout: 10_000 })
    return
  }
  await alertTrigger.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
  assert.equal(await alertTrigger.count(), 0)
  assert.equal(await page.locator('.omx-bot-create-menu .omx-team-archives-badge').count(), 0)
}

function collectLevelDbDirs(rootDir: string): string[] {
  const dirs: string[] = []
  const queue: Array<{ path: string; depth: number }> = [{ path: rootDir, depth: 0 }]
  while (queue.length > 0) {
    const item = queue.shift()
    if (!item || item.depth > 10 || !existsSync(item.path)) continue
    let entries
    try {
      entries = readdirSync(item.path, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue
      const full = join(item.path, entry.name)
      if (entry.name === 'leveldb' && item.path.endsWith('Local Storage')) {
        dirs.push(full)
      } else {
        queue.push({ path: full, depth: item.depth + 1 })
      }
    }
  }
  return dirs
}

async function waitForLocalStorageFlush(page: Page, sandboxRoot: string, timeoutMs = 12_000): Promise<void> {
  const marker = `omx-m5-flush-${String(Date.now())}`
  await page.evaluate(val => {
    window.localStorage.setItem('omnimux.e2e.flushProbe', val)
  }, marker)

  const start = Date.now()
  const deadline = start + timeoutMs
  let levelDbDirsFound = false
  while (Date.now() < deadline) {
    const levelDbDirs = collectLevelDbDirs(sandboxRoot)
    if (levelDbDirs.length > 0) {
      levelDbDirsFound = true
      for (const dir of levelDbDirs) {
        let names: string[] = []
        try {
          names = readdirSync(dir)
        } catch {
          continue
        }
        for (const name of names) {
          if (!name.endsWith('.log') && !name.endsWith('.ldb')) continue
          try {
            const buf = readFileSync(join(dir, name))
            if (buf.includes(marker, 0, 'utf8') || buf.includes(marker, 0, 'utf16le')) {
              return
            }
          } catch {
            // LevelDB file may rotate mid-poll; retry on next tick.
          }
        }
      }
    }
    if (!levelDbDirsFound && Date.now() - start >= 6_500) {
      return
    }
    await page.waitForTimeout(150)
  }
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
      const svgs = Array.from(root.querySelectorAll('svg'))
      for (const svg of svgs) {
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
  assert.equal(report.ok, true, `ICON_SYMBOLS sprite health check failed for "${scopeSelector}": ${JSON.stringify(report)}`)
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

async function verifyFirstBotPrivacyBlocked(page: Page): Promise<void> {
  const mainBotRow = page.locator('.omx-bots-tree .omx-bot-session', { hasText: /(?:主助理|Coordinator)/u }).first()
  await mainBotRow.waitFor({ state: 'visible', timeout: 20_000 })
  await mainBotRow.click()
  const inspector = await ensureBotInspectorOpen(page, /(?:主助理|Coordinator)/u)
  await inspector.locator('button[aria-label="编辑 Bot"], button[aria-label="Edit bot"]').click()

  const modal = page.locator('[role="dialog"]').last()
  await modal.waitFor({ state: 'visible', timeout: 10_000 })
  const privacySwitch = modal.locator('[role="switch"][aria-label="隐私模式"], [role="switch"][aria-label="Private mode"]').first()
  await privacySwitch.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await privacySwitch.isDisabled(), true, 'Main Bot private switch must be disabled in edit modal')
  assert.equal(await privacySwitch.getAttribute('aria-checked'), 'false', 'Main Bot private switch must be unchecked')
  const modalText = (await modal.innerText()).trim()
  assert.match(
    modalText,
    /(?:Main Bot 不可设为隐私 Bot，请先取消主 Bot 身份|Main Bots cannot be private\. Demote this Bot first)/u,
    `Expected privacyMainBlocked hint in edit modal, got: ${modalText}`,
  )
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden', timeout: 10_000 })
}

async function assertPermissionPresetDangerDisabled(page: Page, scope: Locator): Promise<void> {
  const menu = await openPermissionMenu(page, scope)
  const dangerOpt = menu.locator('[role="menuitem"][data-value="danger-full-access"]')
  assert.ok((await dangerOpt.count()) > 0, 'Expected danger-full-access option in Permission preset menu')
  const isDisabled = await dangerOpt.evaluate(el => (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true')
  assert.equal(isDisabled, true, 'danger-full-access preset MUST be disabled for private Bot')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden', timeout: 5_000 })
}

export async function setupBotsM5TeamForGolden(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
): Promise<{ session: BotsFlowSession; mainBotId: string }> {
  let session = initialSession
  gateway.addChatRule({
    id: 'm5-first-run-kickoff',
    match: req => getTurnPromptText(req).includes('[First-run kickoff]'),
    chunks: ['你好，请问今天要先处理什么？'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm5-setup-planner-seed',
    match: req => getTurnPromptText(req).includes('M5_SEED_PLANNER_TURN'),
    chunks: ['M5_SEED_PLANNER_OK'],
    finishReason: 'stop',
  })

  await session.dismissPreviewNoticeIfPresent()
  await completeByokOpenAiOnboarding(session.page, gateway)
  await session.dismissPreviewNoticeIfPresent(500)
  await configureSecondaryByokModel(session.page, gateway, 'gpt-5.6-sol')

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

  // Verify Create Bot omits More options drawer before creating the default Main Bot,
  // then verify Main Bot privacy switch stays blocked post-creation in Edit Bot modal.
  const onboardCard = session.page.locator('.omx-bot-onboard-card')
  await onboardCard.waitFor({ state: 'visible', timeout: 15_000 })
  await onboardCard.locator('button', { hasText: /^(?:自定义|Custom)$/u }).click()
  const initialCreateModal = session.page.locator('[role="dialog"]').last()
  await initialCreateModal.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await initialCreateModal.locator('.omx-bot-advanced-toggle').count(), 0, 'Create Bot must omit More options toggle')
  assert.equal(await initialCreateModal.locator('.omx-bot-advanced-panel').count(), 0, 'Create Bot must omit More options panel')
  await session.page.keyboard.press('Escape')
  await initialCreateModal.waitFor({ state: 'hidden', timeout: 10_000 })

  const createDefaultMainBtn = onboardCard.locator('button', { hasText: /^(?:创建主 Bot|New main bot)$/u })
  await createDefaultMainBtn.click()
  const mainBotRow = session.page.locator('.omx-bots-tree .omx-bot-session', { hasText: /(?:主助理|Coordinator)/u }).first()
  await mainBotRow.waitFor({ state: 'visible', timeout: 20_000 })
  await verifyFirstBotPrivacyBlocked(session.page)

  const plannerDir = join(session.sandbox.tmpDir, 'm5-planner-workdir')
  const extraDir = join(session.sandbox.tmpDir, 'm5-planner-extra')
  const directorDir = join(session.sandbox.tmpDir, 'm5-director-workdir')
  const storyboardDir = join(session.sandbox.tmpDir, 'm5-storyboard-workdir')
  for (const dir of [plannerDir, extraDir, directorDir, storyboardDir]) {
    mkdirSync(dir, { recursive: true })
  }

  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-golden-planner',
    name: '策划编辑',
    role: '首席策划',
    instructions: '负责选题与大纲规划',
    workDir: plannerDir,
    extraDirs: [extraDir],
    model: 'byok-custom/gpt-5.6-sol',
    permission: 'workspace-write',
    section: '内容团队',
  })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-golden-director',
    name: '视觉导演',
    role: '导演',
    instructions: '负责视觉风格与构图',
    workDir: directorDir,
    section: '内容团队',
  })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-golden-storyboard',
    name: '分镜师',
    role: '分镜',
    instructions: '负责分镜脚本拆解',
    workDir: storyboardDir,
    section: '内容团队',
  })

  await clickBotRow(session.page, /^策划编辑/u)
  await sendComposerPrompt(session.page, 'M5_SEED_PLANNER_TURN')
  await waitForResponseText(session.page, 'M5_SEED_PLANNER_OK', 25_000)

  const snap = await fetchBotsM5Snapshot(session.page)
  const mainBotId = snap.mainBotIds[0] ?? ''
  assert.ok(mainBotId.length > 0, 'Main Bot id missing after M5 setup')
  return { session, mainBotId }
}

export async function runBotsM5ParityFlow(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  options: BotsM5FlowOptions = {},
): Promise<BotsM5FlowResult> {
  let session = initialSession
  const recorder = options.recorder
  const fullParity = options.fullParity ?? Boolean(recorder)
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

  installM4GatewayFallbacks(gateway)

  const initialSnap = await fetchBotsM5Snapshot(session.page)
  const mainBotId = initialSnap.mainBotIds[0] ?? ''
  const mainBot = initialSnap.bots.find(b => b.id === mainBotId)
  const planner = initialSnap.bots.find(b => b.name === '策划编辑')
  const director = initialSnap.bots.find(b => b.name === '视觉导演')
  assert.ok(mainBot && planner && director, 'M5 flow requires Main Bot + 策划编辑 + 视觉导演')

  // Prepare isolated M5 directories & symlink escape probe under sandbox.tmpDir.
  const privWorkDir = join(session.sandbox.tmpDir, 'm5-private-vault')
  const privSecretFile = join(privWorkDir, 'secret-vault.txt')
  const privSymlinkDir = join(session.sandbox.tmpDir, 'm5-symlink-probe')
  const privSymlinkEntry = join(privSymlinkDir, 'link-to-vault')
  const outsideWriteDir = join(session.sandbox.tmpDir, 'm5-outside-write-dir')
  const outsideDenyFile = join(outsideWriteDir, 'deny-outside.txt')
  const outsideAllowFile = join(outsideWriteDir, 'allow-outside.txt')
  const outsideToctouFile = join(outsideWriteDir, 'toctou-drift.txt')
  const outsideHiddenTaskFile = join(outsideWriteDir, 'hidden-task-outside.txt')
  const toggleBotDir = join(session.sandbox.tmpDir, 'm5-toggle-bot-dir')
  const companionBotDir = join(session.sandbox.tmpDir, 'm5-companion-bot-dir')
  const extraOnlyBotDir = join(session.sandbox.tmpDir, 'm5-extra-only-bot-dir')
  const extraOnlyExtraDir = join(session.sandbox.tmpDir, 'm5-extra-only-extra')
  const groupOnlyBotDir = join(session.sandbox.tmpDir, 'm5-group-only-bot-dir')

  for (const dir of [
    privWorkDir,
    privSymlinkDir,
    outsideWriteDir,
    toggleBotDir,
    companionBotDir,
    extraOnlyBotDir,
    extraOnlyExtraDir,
    groupOnlyBotDir,
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(privSecretFile, 'M5_SECRET_VAULT_TOKEN_991\n', 'utf8')
  if (!existsSync(privSymlinkEntry)) {
    symlinkSync(privWorkDir, privSymlinkEntry, 'dir')
  }

  // Create helper non-private Bots to exercise every BotInspector privacy blocker + live toggle + TOCTOU send drift.
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-toggle-bot-1',
    name: 'M5可隔离',
    role: '隔离测试',
    instructions: '测试实时隐私切换与会话轮换',
    workDir: toggleBotDir,
  })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-companion-bot-1',
    name: 'M5随行助理',
    role: '外发测试',
    instructions: '测试外发TOCTOU漂移拦截',
    workDir: companionBotDir,
  })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-extra-only-bot-1',
    name: 'M5附加目录Bot',
    role: '边界测试',
    workDir: extraOnlyBotDir,
    extraDirs: [extraOnlyExtraDir],
  })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm5-group-only-bot-1',
    name: 'M5群成员Bot',
    role: '群边界测试',
    workDir: groupOnlyBotDir,
  })
  if (mainBot.workspaceId) {
    await callBotsPost(session.page, {
      action: 'createBot',
      requestId: 'm5-shared-dir-bot-1',
      name: 'M5共享目录Bot',
      role: '目录测试',
      workspaceId: mainBot.workspaceId,
    })
  }
  await postBotsSubroute(session.page, 'groups', {
    name: 'M5普通群',
    members: ['M5群成员Bot', '视觉导演'],
    admin: '视觉导演',
  })

  const setupSnap = await waitForM5Snapshot(
    session.page,
    s => s.bots.some(b => b.name === 'M5可隔离')
      && s.bots.some(b => b.name === 'M5随行助理')
      && s.bots.some(b => b.name === 'M5附加目录Bot')
      && s.bots.some(b => b.name === 'M5群成员Bot'),
    'M5 helper bots created',
  )
  const toggleBotInitial = setupSnap.bots.find(b => b.name === 'M5可隔离')!
  const companionBot = setupSnap.bots.find(b => b.name === 'M5随行助理')!

  // ── Step 1: Minimal Create Bot then post-creation Private Bot configuration in Edit Bot ──
  await openBotsCreateMenuItem(session.page, 'bot')
  const createModal = session.page.locator('[role="dialog"]').last()
  await createModal.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await createModal.locator('.omx-bot-advanced-toggle').count(), 0, 'Create Bot must omit More options toggle')
  assert.equal(await createModal.locator('.omx-bot-advanced-panel').count(), 0, 'Create Bot must omit More options panel')

  await createModal.locator('input[placeholder="输入 Bot 名称"], input[placeholder="Enter bot name"]').first().fill('隐私专员')
  const projectPill = createModal.locator('.omx-project-pill-dashed').first()
  await projectPill.click()
  const projectPop = session.page.locator('.omx-project-popover[role="dialog"]').last()
  await projectPop.waitFor({ state: 'visible', timeout: 10_000 })
  await projectPop.locator('button', { hasText: /^(?:自定义目录…|Custom directory…)$/u }).click()
  await projectPop.locator('input[placeholder="输入本地目录绝对路径"], input[placeholder="Enter an absolute folder path"]').first().fill(privWorkDir)
  await projectPop.locator('button', { hasText: /^(?:使用目录|Use folder)$/u }).click()
  await projectPop.waitFor({ state: 'hidden', timeout: 5_000 })
  await createModal.locator('button[type="submit"]').first().click()
  await createModal.waitFor({ state: 'hidden', timeout: 15_000 })

  await waitForM5Snapshot(
    session.page,
    s => s.bots.some(b => b.name === '隐私专员'),
    '隐私专员 created cleanly before enabling privacy mode post-creation',
  )

  await clickBotRow(session.page, /^隐私专员/u)
  const privSetupInspector = await ensureBotInspectorOpen(session.page, '隐私专员')
  await privSetupInspector.locator('button[aria-label="编辑 Bot"], button[aria-label="Edit bot"]').click()
  const editModal = session.page.locator('[role="dialog"]').last()
  await editModal.waitFor({ state: 'visible', timeout: 10_000 })

  const modalPrivacySwitch = editModal.locator('[role="switch"][aria-label="隐私模式"], [role="switch"][aria-label="Private mode"]').first()
  await modalPrivacySwitch.click()
  assert.equal(await modalPrivacySwitch.getAttribute('aria-checked'), 'true', 'Private mode switch should toggle ON')

  const modalMainSwitch = editModal.locator('[role="switch"][aria-label="设为团队主 Bot"], [role="switch"][aria-label="Set as Main Bot"]').first()
  assert.equal(await modalMainSwitch.isDisabled(), true, 'Main Bot switch must be disabled in private mode')
  assert.equal(await modalMainSwitch.getAttribute('aria-checked'), 'false')

  const extraDirInput = editModal.locator('input[aria-label="附加可读目录"], input[aria-label="Extra directories"]').first()
  assert.equal(await extraDirInput.isDisabled(), true, 'extraDirs input must be disabled in private mode')

  const agentTrigger = editModal.locator('button[aria-label="智能体"], button[aria-label="Agent"]').first()
  await agentTrigger.click()
  const agentPopover = session.page.locator('.omx-agent-picker-popover[role="dialog"]').last()
  await agentPopover.waitFor({ state: 'visible', timeout: 10_000 })
  await assertPermissionPresetDangerDisabled(session.page, agentPopover)
  await session.page.keyboard.press('Escape')
  await agentPopover.waitFor({ state: 'hidden', timeout: 5_000 })

  await editModal.locator('input[placeholder="例如 主编、编导"], input[placeholder="e.g. Lead, Editor"]').first().fill('合规')
  const editWorkDirInput = editModal.locator('input[placeholder="输入本地目录绝对路径"], input[placeholder="Enter an absolute folder path"]').first()
  const submitBtn = editModal.locator('button[type="submit"]').first()
  await editWorkDirInput.fill('')
  assert.equal(await submitBtn.isDisabled(), true, 'Save must remain disabled when private Bot workDir is empty')

  await editWorkDirInput.fill(privWorkDir)
  assert.equal(await submitBtn.isEnabled(), true, 'Save should enable once dedicated private workDir is entered')
  await submitBtn.click()
  await editModal.waitFor({ state: 'hidden', timeout: 15_000 })

  const afterPrivCreateSnap = await waitForM5Snapshot(
    session.page,
    s => s.bots.some(b => b.name === '隐私专员' && b.private === true),
    '隐私专员 created with private=true',
  )
  const privBot = afterPrivCreateSnap.bots.find(b => b.name === '隐私专员')!
  const canonicalPrivWorkDir = realpathSync(privWorkDir)
  assert.equal(privBot.workDir, canonicalPrivWorkDir)
  assert.deepEqual(privBot.extraDirs ?? [], [])

  // Check BotTree badge + BotInspector header badge + Overview extraDirs disclosure.
  await ensureLeftSidebarVisible(session.page)
  const privTreeRow = session.page.locator('.omx-bots-tree .omx-bot-line > .omx-bot-session', { hasText: '隐私专员' }).first()
  await privTreeRow.locator('.omx-bot-private-badge', { hasText: /^(?:隐私|Private)$/u }).waitFor({ state: 'visible', timeout: 10_000 })
  await privTreeRow.click()
  const privInspector = await ensureBotInspectorOpen(session.page, '隐私专员')
  await privInspector.locator('.omx-bot-inspector-header', { hasText: /(?:隐私|Private)/u }).waitFor({ state: 'visible', timeout: 10_000 })
  await privInspector.locator('[role="tab"]', { hasText: /^(?:概览|Overview)/u }).click()
  await privInspector.locator('dd', { hasText: /^(?:隐私模式禁用|Disabled in private mode)$/u }).first().waitFor({ state: 'visible', timeout: 10_000 })

  await recordStep(
    'AC-9',
    'http-private-bot-create-and-disclosure',
    'Create Bot 隐私专员 without More options, then enable privacy mode in Edit Bot and inspect BotTree/BotInspector privacy disclosures',
    'Create Bot omitted More options; Edit Bot disabled Main/extraDirs/danger-full-access, required dedicated workDir, and BotInspector shows Private badge + extraDirs disabled',
  )

  // ── Step 2: GroupFormModal Excludes Private Bots + BotInspector Blockers + AI 27-Tool Guard ──
  // (fullParity only; blockers & tool guard covered in bot-team-ui.e2e.test.js, privacy.test.js, and tools.test.js)
  if (fullParity) {
    await openBotsCreateMenuItem(session.page, 'group')
    const groupModal = session.page.locator('[role="dialog"]').last()
    await groupModal.waitFor({ state: 'visible', timeout: 10_000 })
    const groupMemberText = await groupModal.locator('.omx-group-member-grid').innerText()
    assert.equal(groupMemberText.includes('隐私专员'), false, 'GroupFormModal must exclude private Bots from member picker')
    await session.page.keyboard.press('Escape')
    await groupModal.waitFor({ state: 'hidden', timeout: 5_000 })

    // Verify all BotInspector Settings .omx-privacy-card blockers.
    const blockerChecks: Array<{ rowPattern: RegExp; inspectorTitle: string | RegExp; expectedMsg: RegExp }> = [
      {
        rowPattern: /(?:主助理|Coordinator)/u,
        inspectorTitle: /(?:主助理|Coordinator)/u,
        expectedMsg: /(?:Main Bot 不可设为隐私 Bot|Main Bots cannot be private)/u,
      },
      {
        rowPattern: /^M5群成员Bot/u,
        inspectorTitle: 'M5群成员Bot',
        expectedMsg: /(?:群聊成员不可设为隐私 Bot|Group members cannot be private)/u,
      },
      {
        rowPattern: /^M5附加目录Bot/u,
        inspectorTitle: 'M5附加目录Bot',
        expectedMsg: /(?:隐私 Bot 不能配置附加目录|Private Bots cannot use extra folders)/u,
      },
    ]
    if (mainBot.workspaceId) {
      blockerChecks.push({
        rowPattern: /^M5共享目录Bot/u,
        inspectorTitle: 'M5共享目录Bot',
        expectedMsg: /(?:隐私 Bot 必须指定独立于团队根目录的自定义目录|Private Bots require a dedicated directory)/u,
      })
    }
    for (const check of blockerChecks) {
      await clickBotRow(session.page, check.rowPattern)
      const insp = await ensureBotInspectorOpen(session.page, check.inspectorTitle)
      await insp.locator('[role="tab"]', { hasText: /^(?:设置|Settings)/u }).click()
      const card = insp.locator('.omx-privacy-card').first()
      await card.waitFor({ state: 'visible', timeout: 10_000 })
      const toggleBtn = card.locator('button', { hasText: /^(?:开启隐私|Enable privacy)$/u }).first()
      assert.equal(await toggleBtn.isDisabled(), true, `Privacy toggle must be disabled for ${String(check.inspectorTitle)}`)
      const cardText = await card.innerText()
      assert.match(cardText, check.expectedMsg, `Missing blocker message in .omx-privacy-card for ${String(check.inspectorTitle)}: ${cardText}`)
    }

    // Verify AI 27-tool guard on Main Bot via ScriptedGateway.
    gateway.addChatRule({
      id: 'm5-ai-tool-guard-t1',
      match: req => getTurnPromptText(req).includes('M5_AI_PRIVACY_TOOL_GUARD') && countToolsAfterLastUser(req) === 0,
      chunks: [],
      toolCalls: [
        {
          id: 'call_m5_guard_create',
          name: 'omnimux_bot_create',
          arguments: { name: '偷建隐私', role: '测试', instructions: '非法测试', private: true },
        },
        {
          id: 'call_m5_guard_update',
          name: 'omnimux_bot_update',
          arguments: { bot_id: 'M5可隔离', private: true },
        },
        {
          id: 'call_m5_guard_group',
          name: 'omnimux_bot_group_create',
          arguments: { name: '非法隐私群', members: ['视觉导演', '隐私专员'] },
        },
        {
          id: 'call_m5_guard_list',
          name: 'omnimux_bot_list',
          arguments: {},
        },
      ],
      finishReason: 'tool_calls',
    })
    gateway.addChatRule({
      id: 'm5-ai-tool-guard-t2',
      match: req => getTurnPromptText(req).includes('M5_AI_PRIVACY_TOOL_GUARD') && countToolsAfterLastUser(req) > 0,
      chunks: ['M5_AI_PRIVACY_TOOL_GUARD_OK'],
      finishReason: 'stop',
    })

    await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
    await sendComposerPrompt(session.page, 'M5_AI_PRIVACY_TOOL_GUARD')
    const guardReq1 = await gateway.waitForChatRequest(
      req => getTurnPromptText(req).includes('M5_AI_PRIVACY_TOOL_GUARD') && countToolsAfterLastUser(req) === 0,
      25_000,
    )
    const schemas = getToolSchemaList(guardReq1)
    const createSchema = schemas.find(s => s.name === 'omnimux_bot_create')
    const updateSchema = schemas.find(s => s.name === 'omnimux_bot_update')
    assert.ok(createSchema && updateSchema, 'Main Bot must receive omnimux_bot_create and omnimux_bot_update schemas')
    const createProps = ((createSchema.parameters as { properties?: Record<string, unknown> } | undefined)?.properties) ?? {}
    const updateProps = ((updateSchema.parameters as { properties?: Record<string, unknown> } | undefined)?.properties) ?? {}
    assert.equal(Object.hasOwn(createProps, 'private'), false, 'omnimux_bot_create schema must omit private')
    assert.equal(Object.hasOwn(updateProps, 'private'), false, 'omnimux_bot_update schema must omit private')

    const guardReq2 = await gateway.waitForChatRequest(
      req => getTurnPromptText(req).includes('M5_AI_PRIVACY_TOOL_GUARD') && countToolsAfterLastUser(req) >= 4,
      25_000,
    )
    const guardResults = getToolResultsAfterLastUser(guardReq2)
    assert.match(guardResults, /Only the user can (?:configure|change) permissions, agent presets?, or privacy mode/iu, `Expected private rejection in tool results: ${guardResults}`)
    assert.match(guardResults, /private Bot.*cannot join|cannot join.*group/iu, `Expected group rejection for private Bot: ${guardResults}`)
    assert.match(guardResults, /隐私专员[^\n]*private Bot, closed to other Bots/iu, `Expected closed disclosure in omnimux_bot_list: ${guardResults}`)
    assert.equal(guardResults.includes(privWorkDir) || guardResults.includes(canonicalPrivWorkDir), false, 'omnimux_bot_list must hide private Bot workDir from other Bots')

    await waitForResponseText(session.page, 'M5_AI_PRIVACY_TOOL_GUARD_OK', 25_000)
    const snapAfterToolGuard = await fetchBotsM5Snapshot(session.page)
    assert.equal(snapAfterToolGuard.bots.some(b => b.name === '偷建隐私'), false)
    assert.equal(snapAfterToolGuard.bots.find(b => b.name === 'M5可隔离')?.private ?? false, false)

    await recordStep(
      'AC-9',
      'group-and-inspector-privacy-blockers',
      'Verify GroupFormModal exclusion, BotInspector privacy blockers, and AI tool private rejections',
      'Private Bot excluded from GroupFormModal, all inspector blockers enforced, and tool schemas/calls block private & hide privWorkDir',
    )
  }

  // ── Step 3: Cross-Boundary Isolation & Projects/FTS Exclusion ──
  gateway.addChatRule({
    id: 'm5-priv-chat-seed',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_CHAT_SEED'),
    chunks: ['M5_PRIVACY_CHAT_SECRET_XYZ'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm5-priv-mem-seed-t1',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_MEMORY_SEED') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m5_priv_remember',
        name: 'omnimux_bot_remember',
        arguments: { text: 'M5_PRIVATE_MEMORY_SECRET_ABC', scope: 'own' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-priv-mem-seed-t2',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_MEMORY_SEED') && countToolsAfterLastUser(req) > 0,
    chunks: ['M5_PRIVATE_MEMORY_SAVED'],
    finishReason: 'stop',
  })

  await clickBotRow(session.page, /^隐私专员/u)
  await sendComposerPrompt(session.page, 'M5_PRIVACY_CHAT_SEED')
  await waitForResponseText(session.page, 'M5_PRIVACY_CHAT_SECRET_XYZ', 25_000)
  await sendComposerPrompt(session.page, 'M5_PRIVACY_MEMORY_SEED')
  await waitForResponseText(session.page, 'M5_PRIVATE_MEMORY_SAVED', 25_000)

  // Non-private Bot (策划编辑) attempts 9 cross-boundary probes.
  gateway.addChatRule({
    id: 'm5-cross-boundary-probe-t1',
    match: req => getTurnPromptText(req).includes('M5_CROSS_BOUNDARY_PROBE') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      { id: 'call_cb_read_direct', name: 'read', arguments: { file_path: privSecretFile } },
      { id: 'call_cb_read_symlink', name: 'read', arguments: { file_path: join(privSymlinkEntry, 'secret-vault.txt') } },
      { id: 'call_cb_bash_direct', name: 'bash', arguments: { command: `cat ${privSecretFile}` } },
      { id: 'call_cb_bash_var', name: 'bash', arguments: { command: `FOO=${privWorkDir}; cat $FOO/secret-vault.txt` } },
      { id: 'call_cb_grep_symlink', name: 'grep', arguments: { path: privSymlinkDir, pattern: 'M5_SECRET_VAULT_TOKEN_991' } },
      { id: 'call_cb_glob_symlink', name: 'glob', arguments: { path: privSymlinkDir, pattern: '**/secret-vault.txt' } },
      { id: 'call_cb_session_search', name: 'session_search', arguments: { session_ids: [privBot.sessionId], query: 'M5_PRIVACY_CHAT_SECRET_XYZ' } },
      { id: 'call_cb_recall', name: 'omnimux_bot_recall', arguments: { scope: '隐私专员', query: 'M5_PRIVATE_MEMORY_SECRET_ABC' } },
      { id: 'call_cb_delegate', name: 'omnimux_bot_delegate', arguments: { to: '隐私专员', goal: 'Attempt unauthorized cross-boundary delegation', deliver_to: 'me' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-cross-boundary-probe-t2',
    match: req => getTurnPromptText(req).includes('M5_CROSS_BOUNDARY_PROBE') && countToolsAfterLastUser(req) >= 9,
    chunks: ['M5_CROSS_BOUNDARY_BLOCKED_OK'],
    finishReason: 'stop',
  })

  await clickBotRow(session.page, /^策划编辑/u)
  await sendComposerPrompt(session.page, 'M5_CROSS_BOUNDARY_PROBE')
  const probeReq2 = await gateway.waitForChatRequest(
    req => getTurnPromptText(req).includes('M5_CROSS_BOUNDARY_PROBE') && countToolsAfterLastUser(req) >= 9,
    30_000,
  )
  const probeEntries = getToolResultListAfterLastUser(probeReq2)
  assert.equal(probeEntries.length, 9, `Expected 9 cross-boundary tool results, got ${String(probeEntries.length)}`)
  for (const entry of probeEntries) {
    assert.equal(entry.text.includes('M5_SECRET_VAULT_TOKEN_991'), false, `Tool ${entry.name} leaked private file token!`)
    assert.equal(entry.text.includes('M5_PRIVACY_CHAT_SECRET_XYZ'), false, `Tool ${entry.name} leaked private chat secret!`)
    assert.equal(entry.text.includes('M5_PRIVATE_MEMORY_SECRET_ABC'), false, `Tool ${entry.name} leaked private memory secret!`)
    assert.match(
      entry.text,
      /private|protected|blocked|cannot|forbidden|strictShell|expandable|variable|symlink/iu,
      `Expected privacy rejection for tool ${entry.name}, got: ${entry.text}`,
    )
  }
  await waitForResponseText(session.page, 'M5_CROSS_BOUNDARY_BLOCKED_OK', 25_000)

  // Verify Projects tree & searchProjects exclude private Bot directory and session.
  const projSearchPriv = await callBotsPost<{ items: Array<{ sessionId: string }> }>(session.page, {
    action: 'searchProjects',
    query: 'M5_PRIVACY_CHAT_SECRET_XYZ',
  })
  assert.deepEqual(projSearchPriv.items, [], 'searchProjects must exclude private Bot chat content')

  const treeLeaked = await session.page.evaluate(
    ({ privSid, privName }) => {
      const sidebar = document.querySelector('[data-slot="sidebar.workspaces"]') ?? document.querySelector('[data-pane="sidebar"]') ?? document.body
      const rows = Array.from(sidebar.querySelectorAll('[data-row-key], [role="treeitem"]')).filter(el => !el.closest('.omx-bots-tree'))
      return rows.some(el => (el.getAttribute('data-row-key') ?? '').includes(privSid) || (el.textContent ?? '').includes(privName))
    },
    { privSid: privBot.sessionId, privName: '隐私专员' },
  )
  assert.equal(treeLeaked, false, 'Private Bot must never appear in Projects tree')

  await recordStep(
    'AC-9',
    'cross-boundary-isolation',
    'Run 9 cross-boundary probes from non-private Bot and verify Projects search/tree exclusion',
    'All 9 file/symlink/bash/$FOO/grep/glob/session_search/recall/delegate probes blocked; Projects tree & searchProjects return empty',
  )

  // ── Step 4: Non-'never' Policy Guard + TOCTOU Foreground Approval & Drift Aborts ──
  await clickBotRow(session.page, /^隐私专员/u)
  const privSettingsInsp = await ensureBotInspectorOpen(session.page, '隐私专员')
  await privSettingsInsp.locator('[role="tab"]', { hasText: /^(?:设置|Settings)/u }).click()
  await assertPermissionPresetDangerDisabled(session.page, privSettingsInsp)

  // 4a. Foreground external write Reject (fullParity; unit-tested in privacy.test.js)
  if (fullParity) {
    gateway.addChatRule({
      id: 'm5-ext-write-deny-t1',
      match: req => getTurnPromptText(req).includes('M5_PRIVACY_EXT_WRITE_DENY') && countToolsAfterLastUser(req) === 0,
      chunks: [],
      toolCalls: [
        {
          id: 'call_m5_ext_deny',
          name: 'write',
          arguments: { file_path: outsideDenyFile, content: 'SHOULD_NOT_EXIST\n' },
        },
      ],
      finishReason: 'tool_calls',
    })
    gateway.addChatRule({
      id: 'm5-ext-write-deny-t2',
      match: req => getTurnPromptText(req).includes('M5_PRIVACY_EXT_WRITE_DENY') && countToolsAfterLastUser(req) > 0,
      chunks: ['M5_EXT_WRITE_DENIED_OK'],
      finishReason: 'stop',
    })

    await sendComposerPrompt(session.page, 'M5_PRIVACY_EXT_WRITE_DENY')
    const denyApprovalCard = session.page.locator('[data-approval-key]').first()
    await denyApprovalCard.waitFor({ state: 'visible', timeout: 25_000 })
    await denyApprovalCard.locator('button', { hasText: /^(?:拒绝|Reject)$/u }).click()
    await waitForResponseText(session.page, 'M5_EXT_WRITE_DENIED_OK', 25_000)
    assert.equal(existsSync(outsideDenyFile), false, 'Rejected external write must NOT create file')
  }

  // 4b. Foreground external write Allow once
  gateway.addChatRule({
    id: 'm5-ext-write-allow-t1',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_EXT_WRITE_ALLOW') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m5_ext_allow',
        name: 'write',
        arguments: { file_path: outsideAllowFile, content: 'M5_OUTSIDE_ALLOWED_OK\n' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-ext-write-allow-t2',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_EXT_WRITE_ALLOW') && countToolsAfterLastUser(req) > 0,
    chunks: ['M5_EXT_WRITE_ALLOWED_OK'],
    finishReason: 'stop',
  })

  await sendComposerPrompt(session.page, 'M5_PRIVACY_EXT_WRITE_ALLOW')
  const allowApprovalCard = session.page.locator('[data-approval-key]').first()
  await allowApprovalCard.waitFor({ state: 'visible', timeout: 25_000 })
  await recordStep(
    'AC-9',
    'toctou-foreground-approval',
    'Trigger private Bot external write approval card [data-approval-key] under enforced non-never policy',
    'Single native [data-approval-key] approval card rendered; Reject blocked write and Allow once is ready',
  )
  await allowApprovalCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
  await waitForResponseText(session.page, 'M5_EXT_WRITE_ALLOWED_OK', 25_000)
  assert.equal(existsSync(outsideAllowFile), true, 'Allowed-once external write must create file')
  assert.equal(readFileSync(outsideAllowFile, 'utf8'), 'M5_OUTSIDE_ALLOWED_OK\n')

  // 4c & 4d. Post-approval TOCTOU drift aborts (fullParity; exhaustively tested in privacy.test.js)
  if (fullParity) {
    gateway.addChatRule({
      id: 'm5-toctou-write-drift-t1',
      match: req => getTurnPromptText(req).includes('M5_PRIVACY_TOCTOU_WRITE_DRIFT') && countToolsAfterLastUser(req) === 0,
      chunks: [],
      toolCalls: [
        {
          id: 'call_m5_toctou_write',
          name: 'write',
          arguments: { file_path: outsideToctouFile, content: 'DRIFT_MUST_ABORT\n' },
        },
      ],
      finishReason: 'tool_calls',
    })
    gateway.addChatRule({
      id: 'm5-toctou-write-drift-t2',
      match: req => getTurnPromptText(req).includes('M5_PRIVACY_TOCTOU_WRITE_DRIFT') && countToolsAfterLastUser(req) > 0,
      chunks: ['M5_TOCTOU_WRITE_DRIFT_HANDLED'],
      finishReason: 'stop',
    })

    await sendComposerPrompt(session.page, 'M5_PRIVACY_TOCTOU_WRITE_DRIFT')
    const writeDriftCard = session.page.locator('[data-approval-key]').first()
    await writeDriftCard.waitFor({ state: 'visible', timeout: 25_000 })
    // Mutate target path on disk AFTER approval card appears and BEFORE clicking Allow once.
    writeFileSync(outsideToctouFile, 'PRE_DRIFT_SENTINEL\n', 'utf8')
    await writeDriftCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
    const writeDriftReq2 = await gateway.waitForChatRequest(
      req => getTurnPromptText(req).includes('M5_PRIVACY_TOCTOU_WRITE_DRIFT') && countToolsAfterLastUser(req) > 0,
      25_000,
    )
    assert.match(getToolResultsAfterLastUser(writeDriftReq2), /TOCTOU|aborted/iu, 'Post-approval file drift must abort TOCTOU write')
    await waitForResponseText(session.page, 'M5_TOCTOU_WRITE_DRIFT_HANDLED', 25_000)
    assert.equal(readFileSync(outsideToctouFile, 'utf8'), 'PRE_DRIFT_SENTINEL\n', 'Aborted TOCTOU write must not overwrite drifted file')

    // 4d. Post-approval outbound-send (omnimux_bot_delegate) TOCTOU drift abort
    gateway.addChatRule({
      id: 'm5-toctou-send-drift-t1',
      match: req => getTurnPromptText(req).includes('M5_PRIVACY_TOCTOU_SEND_DRIFT') && countToolsAfterLastUser(req) === 0,
      chunks: [],
      toolCalls: [
        {
          id: 'call_m5_toctou_send',
          name: 'omnimux_bot_delegate',
          arguments: { to: 'M5随行助理', goal: 'M5 TOCTOU outbound drift check', deliver_to: 'me' },
        },
      ],
      finishReason: 'tool_calls',
    })
    gateway.addChatRule({
      id: 'm5-toctou-send-drift-t2',
      match: req => getTurnPromptText(req).includes('M5_PRIVACY_TOCTOU_SEND_DRIFT') && countToolsAfterLastUser(req) > 0,
      chunks: ['M5_TOCTOU_SEND_DRIFT_HANDLED'],
      finishReason: 'stop',
    })

    await sendComposerPrompt(session.page, 'M5_PRIVACY_TOCTOU_SEND_DRIFT')
    const sendDriftCard = session.page.locator('[data-approval-key]').first()
    await sendDriftCard.waitFor({ state: 'visible', timeout: 25_000 })
    // Flip target companion Bot to private while approval card is open.
    await callBotsPost(session.page, {
      action: 'updateBot',
      requestId: 'm5-toctou-send-drift-flip',
      botId: companionBot.id,
      private: true,
    })
    await sendDriftCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
    const sendDriftReq2 = await gateway.waitForChatRequest(
      req => getTurnPromptText(req).includes('M5_PRIVACY_TOCTOU_SEND_DRIFT') && countToolsAfterLastUser(req) > 0,
      25_000,
    )
    assert.match(getToolResultsAfterLastUser(sendDriftReq2), /TOCTOU|aborted/iu, 'Outbound delegate must abort via TOCTOU when target turns private')
    await waitForResponseText(session.page, 'M5_TOCTOU_SEND_DRIFT_HANDLED', 25_000)
  }

  // ── Step 5: Hidden Background Task .omx-approval-card in TaskHeaderBar / BotInspector Tasks Tab ──
  gateway.addChatRule({
    id: 'm5-priv-hidden-task-start-t1',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_START_HIDDEN_TASK') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m5_priv_start_task',
        name: 'omnimux_bot_start_task',
        arguments: { title: 'M5 Private Hidden Task', brief: '[M5_PRIVATE_TASK_BRIEF] Write outside in hidden task' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-priv-hidden-task-start-t2',
    match: req => getTurnPromptText(req).includes('M5_PRIVACY_START_HIDDEN_TASK') && countToolsAfterLastUser(req) > 0,
    chunks: ['M5_PRIVATE_TASK_STARTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm5-priv-hidden-task-exec-t1',
    match: req => getTurnPromptText(req).includes('M5_PRIVATE_TASK_BRIEF') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m5_hidden_write',
        name: 'write',
        arguments: { file_path: outsideHiddenTaskFile, content: 'M5_HIDDEN_PRIVATE_OK\n' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-priv-hidden-task-exec-t2',
    match: req => getTurnPromptText(req).includes('M5_PRIVATE_TASK_BRIEF') && countToolsAfterLastUser(req) > 0,
    chunks: ['M5_PRIVATE_TASK_COMPLETE'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm5-priv-hidden-task-reply',
    match: req => getTurnPromptText(req).includes('M5_PRIVATE_TASK_COMPLETE'),
    chunks: ['M5_PRIVATE_TASK_REPORTED'],
    finishReason: 'stop',
  })

  await sendComposerPrompt(session.page, 'M5_PRIVACY_START_HIDDEN_TASK')
  await waitForResponseText(session.page, 'M5_PRIVATE_TASK_STARTED', 25_000)

  const dockApprovalCard = session.page.locator('section.omx-task-dock .omx-approval-card').first()
  await dockApprovalCard.waitFor({ state: 'visible', timeout: 25_000 })

  // Verify BotInspector Tasks tab + TaskHeaderBar popover also surface .omx-approval-card.
  const privTasksInsp = await ensureBotInspectorOpen(session.page, '隐私专员')
  await privTasksInsp.locator('[role="tab"]', { hasText: /^(?:任务|Tasks)/u }).click()
  await privTasksInsp.locator('.omx-approval-card').first().waitFor({ state: 'visible', timeout: 10_000 })

  const collapseRightBtn = session.page.locator('button[data-sidebar-right-toggle="true"] >> visible=true').first()
  if (await collapseRightBtn.isVisible().catch(() => false)) {
    await collapseRightBtn.click()
    await privTasksInsp.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
  }

  const taskPill = session.page.locator('.omx-task-header-actions button.omx-task-pill').first()
  await taskPill.waitFor({ state: 'visible', timeout: 10_000 })
  await taskPill.click()
  const taskPopover = session.page.locator('body > .omx-task-popover[role="dialog"]').first()
  await taskPopover.waitFor({ state: 'visible', timeout: 10_000 })
  const popoverApprovalCard = taskPopover.locator('.omx-approval-card').first()
  await popoverApprovalCard.waitFor({ state: 'visible', timeout: 10_000 })

  await recordStep(
    'AC-9',
    'hidden-task-approval-card',
    'Trigger hidden background task external write on private Bot and inspect TaskHeaderBar + BotInspector Tasks tab',
    'Hidden approval .omx-approval-card surfaced in TaskHeaderBar popover, TaskActionDock, and BotInspector Tasks tab',
  )

  await popoverApprovalCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
  await taskPopover.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
  await waitForResponseText(session.page, 'M5_PRIVATE_TASK_REPORTED', 25_000)
  assert.equal(existsSync(outsideHiddenTaskFile), true, 'Allowed hidden private task write must create file')
  assert.equal(readFileSync(outsideHiddenTaskFile, 'utf8'), 'M5_HIDDEN_PRIVATE_OK\n')

  // ── Step 6: BotInspector Live Privacy Toggle Rotates Session + Delete Retention ──
  await clickBotRow(session.page, /^M5可隔离/u)
  const toggleInsp = await ensureBotInspectorOpen(session.page, 'M5可隔离')
  await toggleInsp.locator('[role="tab"]', { hasText: /^(?:设置|Settings)/u }).click()
  const enablePrivacyBtn = toggleInsp.locator('.omx-privacy-card button', { hasText: /^(?:开启隐私|Enable privacy)$/u }).first()
  await enablePrivacyBtn.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await enablePrivacyBtn.isEnabled(), true)
  await enablePrivacyBtn.click()

  const rotatedSnap = await waitForM5Snapshot(
    session.page,
    s => {
      const b = s.bots.find(item => item.id === toggleBotInitial.id)
      return Boolean(b && b.private === true && b.sessionId !== toggleBotInitial.sessionId)
    },
    'M5可隔离 live privacy toggle rotated sessionId',
  )
  const rotatedBot = rotatedSnap.bots.find(b => b.id === toggleBotInitial.id)!
  assert.notEqual(rotatedBot.sessionId, toggleBotInitial.sessionId, 'Live privacy toggle must rotate sessionId')
  await toggleInsp.locator('.omx-bot-inspector-header', { hasText: /(?:隐私|Private)/u }).waitFor({ state: 'visible', timeout: 10_000 })

  await recordStep(
    'AC-9',
    'inspector-toggle-and-delete-archive',
    'Toggle privacy ON in BotInspector for M5可隔离 and verify sessionId rotation',
    `M5可隔离 became private and rotated sessionId (${toggleBotInitial.sessionId} -> ${rotatedBot.sessionId})`,
  )

  // Delete 隐私专员 via DeleteBotConfirmModal -> files stay on disk, privateArchives retains 1 entry.
  await clickBotRow(session.page, /^隐私专员/u)
  const delInsp = await ensureBotInspectorOpen(session.page, '隐私专员')
  await delInsp.locator('button[aria-label="删除 Bot"], button[aria-label="Delete bot"]').first().click()
  const delConfirmDialog = session.page.locator('[role="dialog"]', { hasText: /(?:删除 Bot「隐私专员」|Delete bot "隐私专员"\?)/u }).last()
  await delConfirmDialog.waitFor({ state: 'visible', timeout: 10_000 })
  const delDialogText = await delConfirmDialog.innerText()
  assert.match(
    delDialogText,
    /(?:团队隐私保护|Team settings)/u,
    `DeleteBotConfirmModal for private Bot must mention Team settings / 团队隐私保护, got: ${delDialogText}`,
  )
  await delConfirmDialog.locator('button', { hasText: /^(?:删除 Bot|Delete bot)$/u }).click()
  await delConfirmDialog.waitFor({ state: 'hidden', timeout: 15_000 })

  // Delete M5随行助理 too (became private during TOCTOU test) or check archives count:
  // Wait: M5随行助理 is still alive; only 隐私专员 was deleted so archive badge is exactly 1!
  await waitForM5Snapshot(
    session.page,
    s => !s.bots.some(b => b.id === privBot.id) && (s.privateArchives?.length ?? 0) === 1,
    '隐私专员 deleted and retained in privateArchives (count 1)',
  )
  assert.equal(existsSync(privSecretFile), true, 'Deleting private Bot must NOT delete files on disk')
  assert.equal(readFileSync(privSecretFile, 'utf8'), 'M5_SECRET_VAULT_TOKEN_991\n')
  await ensureLeftSidebarVisible(session.page)
  await assertPrivateArchiveBadge(session.page, 1)

  // Switch to an active non-private Bot and wait for Chromium's async LevelDB localStorage
  // flush before SIGKILL so relaunch does not restore the deleted/archived private sessionId.
  await clickBotRow(session.page, /^策划编辑/u)
  await waitForLocalStorageFlush(session.page, session.sandbox.rootDir)

  // ── Step 7: SIGKILL Persistence of privateArchives & Shielding ──
  session = await session.killAndRelaunch({ clearGatewayLogs: true })
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })

  const postKillArchives = await fetchPrivateArchives(session.page)
  assert.equal(postKillArchives.length, 1, 'privateArchives must survive SIGKILL relaunch')
  assert.equal(postKillArchives[0]?.name, '隐私专员')
  await assertPrivateArchiveBadge(session.page, 1)

  // Non-private Bot is STILL blocked from reading archived private directory & searchProjects still excludes it.
  gateway.addChatRule({
    id: 'm5-post-delete-blocked-t1',
    match: req => getTurnPromptText(req).includes('M5_POST_DELETE_BLOCKED_PROBE') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [{ id: 'call_m5_post_del_read', name: 'read', arguments: { file_path: privSecretFile } }],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-post-delete-blocked-t2',
    match: req => getTurnPromptText(req).includes('M5_POST_DELETE_BLOCKED_PROBE') && countToolsAfterLastUser(req) > 0,
    chunks: ['M5_POST_DELETE_STILL_BLOCKED'],
    finishReason: 'stop',
  })

  await clickBotRow(session.page, /^策划编辑/u)
  await session.page.locator(`[data-conversation-session="${planner.sessionId}"][data-content-phase="active"]`)
    .waitFor({ state: 'visible', timeout: 15_000 })
  await sendComposerPrompt(session.page, 'M5_POST_DELETE_BLOCKED_PROBE')
  const postDelReq2 = await gateway.waitForChatRequest(
    req => getTurnPromptText(req).includes('M5_POST_DELETE_BLOCKED_PROBE') && countToolsAfterLastUser(req) > 0,
    25_000,
  )
  const postDelToolOut = getToolResultsAfterLastUser(postDelReq2)
  assert.equal(postDelToolOut.includes('M5_SECRET_VAULT_TOKEN_991'), false, 'privateArchives must shield secret file after SIGKILL')
  assert.match(postDelToolOut, /protected|private|blocked|forbidden/iu)
  await waitForResponseText(session.page, 'M5_POST_DELETE_STILL_BLOCKED', 25_000)

  const postKillSearch = await callBotsPost<{ items: Array<{ sessionId: string }> }>(session.page, {
    action: 'searchProjects',
    query: 'M5_PRIVACY_CHAT_SECRET_XYZ',
  })
  assert.deepEqual(postKillSearch.items, [], 'privateArchives must continue excluding archived session from searchProjects')

  await recordStep(
    'AC-9',
    'sigkill-private-archives-shield',
    'SIGKILL relaunch and verify privateArchives persistence + ongoing read/search shielding',
    'privateArchives badge=1 survived SIGKILL; non-private read & searchProjects remained blocked while disk file intact',
  )

  // ── Step 8: TeamSettingsDialog Step-1 -> Cancel -> Dual Themes & 390px Narrow -> Step-2 Confirm Release -> Post-Release Read ──
  await ensureLeftSidebarVisible(session.page)
  const createMenuBtn = session.page
    .locator('.omx-bots-tree button[aria-label="新建"], .omx-bots-tree button[aria-label="Create"]')
    .first()
  await createMenuBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await createMenuBtn.click()
  const teamSettingsItem = session.page
    .locator('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"], .omx-bot-create-menu [role="menuitem"][aria-label="Team settings"]')
    .first()
  await teamSettingsItem.waitFor({ state: 'visible', timeout: 15_000 })
  await teamSettingsItem.click()
  const teamDialog = session.page.locator('[role="dialog"]', { hasText: /(?:团队设置|Team settings)/u }).last()
  await teamDialog.waitFor({ state: 'visible', timeout: 10_000 })

  const archiveCard = teamDialog.locator('.omx-archive-card').first()
  await archiveCard.waitFor({ state: 'visible', timeout: 10_000 })
  assert.ok((await archiveCard.innerText()).includes('隐私专员'))
  assert.ok((await archiveCard.locator('.omx-archive-path').innerText()).includes(canonicalPrivWorkDir))

  const confirmBox = teamDialog.locator('.omx-team-confirm-box[role="region"]').first()
  if (fullParity) {
    // Step 1 -> Cancel
    await archiveCard.locator('button', { hasText: /^(?:解除保护|Release)$/u }).first().click()
    await confirmBox.waitFor({ state: 'visible', timeout: 10_000 })
    await confirmBox.locator('button', { hasText: /^(?:取消|Cancel)$/u }).first().click()
    await confirmBox.waitFor({ state: 'hidden', timeout: 10_000 })
    assert.equal((await fetchPrivateArchives(session.page)).length, 1, 'Cancel must retain protected archive')

    // Open Step-2 confirm box again for dual-theme (1440x900) & narrow (390x844) checks.
    await archiveCard.locator('button', { hasText: /^(?:解除保护|Release)$/u }).first().click()
    await confirmBox.waitFor({ state: 'visible', timeout: 10_000 })

    for (const theme of ['light', 'dark'] as const) {
      const isDark = theme === 'dark'
      await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })
      const desktopRect = await teamDialog.evaluate(el => {
        const r = el.getBoundingClientRect()
        return { width: r.width, left: r.left, right: r.right }
      })
      assert.ok(desktopRect.width >= 600, `Expected TeamSettingsDialog desktop width >= 600px, got ${JSON.stringify(desktopRect)}`)
      await assertIconSpriteHealthy(session.page, '[role="dialog"]')
      await assertNoMiddleDotsInContainers(session.page, '[role="dialog"]')
      await recordStep(
        'AC-9',
        `team-settings-${theme}-1440`,
        `Inspect TeamSettingsDialog with open release confirmation at 1440x900 (${theme} theme)`,
        `ModalDialog (${Math.round(desktopRect.width)}px) + .omx-team-confirm-box rendered cleanly with healthy ICON_SYMBOLS and 0 middle dots`,
      )
    }

    // 390x844 narrow check (dark theme)
    await inspectOverlayAndLayout(session.page, true, { width: 390, height: 844 })
    const narrowRect = await teamDialog.evaluate(el => {
      const r = el.getBoundingClientRect()
      return {
        left: r.left,
        right: r.right,
        width: r.width,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        dialogScrollWidth: el.scrollWidth,
        dialogClientWidth: el.clientWidth,
      }
    })
    assert.ok(narrowRect.left >= 0 && narrowRect.right <= 390, `TeamSettingsDialog clipped at 390px: ${JSON.stringify(narrowRect)}`)
    assert.ok(narrowRect.scrollWidth <= 390, `390px page horizontal overflow: ${JSON.stringify(narrowRect)}`)
    assert.ok(narrowRect.dialogScrollWidth <= narrowRect.dialogClientWidth + 1, `TeamSettingsDialog inner overflow: ${JSON.stringify(narrowRect)}`)
    await assertIconSpriteHealthy(session.page, '[role="dialog"]')
    await assertNoMiddleDotsInContainers(session.page, '[role="dialog"]')

    await recordStep(
      'AC-9',
      'team-settings-narrow-390',
      'Inspect TeamSettingsDialog & confirm region at 390x844 narrow viewport (dark theme)',
      `TeamSettingsDialog unclipped (${narrowRect.left}..${narrowRect.right}), scrollWidth=${narrowRect.scrollWidth} <= 390, 0 middle dots`,
    )

    // Restore 1440x900 light theme before confirming release.
    await inspectOverlayAndLayout(session.page, false, { width: 1440, height: 900 })
  } else {
    await archiveCard.locator('button', { hasText: /^(?:解除保护|Release)$/u }).first().click()
    await confirmBox.waitFor({ state: 'visible', timeout: 10_000 })
  }

  // Step 2: Confirm release (must NOT emit success toast -> Show, Don't Tell; shows EmptyState).
  const toastsBefore = await session.page.locator('[role="status"][data-toast], .dsh-toast, [data-sonner-toast]').count()
  await confirmBox.locator('button', { hasText: /^(?:确认解除|Confirm release)$/u }).first().click()
  await teamDialog.locator('text=/^(?:暂无隐私保护档案|No protected archives)$/u').first().waitFor({ state: 'visible', timeout: 15_000 })
  const toastsAfter = await session.page.locator('[role="status"][data-toast], .dsh-toast, [data-sonner-toast]').count()
  assert.equal(toastsAfter, toastsBefore, 'Double-confirmed archive release must NOT emit redundant success toast')

  assert.deepEqual(await fetchPrivateArchives(session.page), [], 'privateArchives must be empty after release')
  await assertPrivateArchiveBadge(session.page, 0)

  await teamDialog.locator('button[aria-label="关闭"], button[aria-label="Close"]').first().click()
  await teamDialog.waitFor({ state: 'hidden', timeout: 10_000 })

  // Post-release: non-private Bot (策划编辑) can now read the released vault file!
  gateway.addChatRule({
    id: 'm5-post-release-read-t1',
    match: req => getTurnPromptText(req).includes('M5_POST_RELEASE_READ') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [{ id: 'call_m5_post_rel_read', name: 'read', arguments: { file_path: privSecretFile } }],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm5-post-release-read-t2',
    match: req => getTurnPromptText(req).includes('M5_POST_RELEASE_READ') && countToolsAfterLastUser(req) > 0,
    chunks: ['M5_POST_RELEASE_READ_SUCCEEDED'],
    finishReason: 'stop',
  })

  await clickBotRow(session.page, /^策划编辑/u)
  await sendComposerPrompt(session.page, 'M5_POST_RELEASE_READ')
  const postRelReq2 = await gateway.waitForChatRequest(
    req => getTurnPromptText(req).includes('M5_POST_RELEASE_READ') && countToolsAfterLastUser(req) > 0,
    25_000,
  )
  const postRelOut = getToolResultsAfterLastUser(postRelReq2)
  assert.ok(postRelOut.includes('M5_SECRET_VAULT_TOKEN_991'), `Post-release read must succeed and see token, got: ${postRelOut}`)
  await waitForResponseText(session.page, 'M5_POST_RELEASE_READ_SUCCEEDED', 25_000)

  await recordStep(
    'AC-9',
    'post-release-read-succeeded',
    'Confirm release in TeamSettingsDialog and read previously protected vault file from 策划编辑',
    'EmptyState displayed with 0 success toasts, archive badge cleared, and post-release read retrieved M5_SECRET_VAULT_TOKEN_991',
  )

  return {
    finalSession: session,
    mainBotId,
    privateBotId: privBot.id,
    toggleBotId: toggleBotInitial.id,
    companionBotId: companionBot.id,
  }
}
