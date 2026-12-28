import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright'
import {
  callBotsPost,
  ensureLeftSidebarVisible,
  fetchBotsSnapshot,
  inspectOverlayAndLayout,
  openBotsCreateMenuItem,
  selectDropdownOption,
  sendComposerPrompt,
  waitForResponseText,
  type BotsFlowSession,
  type BotsSnapshot,
  type StepEvidenceRecorder,
} from './bots-m1-flow.ts'
import type { RecordedChatMessage, RecordedChatRequest, ScriptedGateway } from './scripted-gateway.ts'

export interface BotsM3FlowOptions {
  readonly recorder?: StepEvidenceRecorder
  readonly fullParity?: boolean
}

export interface BotsM3RoomSnapshot {
  id: string
  name: string
  members: string[]
  admin?: string | null
  mode?: string
  notice?: string
  permission?: string
  workDir?: string
  extraDirs?: string[]
  sectionId?: string
  seq?: number
  sessions?: Record<string, string>
  segments?: Record<string, Array<{ sessionId: string }>>
  tasks?: Record<string, { id: string; botId: string; goal: string; status: string; progress?: string; result?: string; notes?: Array<{ text: string }> }>
  todos?: Array<{ id: string; text: string; done?: boolean }>
  goal?: { id?: string; title?: string; objective?: string; status: string; current?: number; stages?: Array<{ id?: string; title: string; status: string }> }
}

export interface BotsM3Snapshot extends BotsSnapshot {
  rooms?: BotsM3RoomSnapshot[]
  roomRows?: Array<{ id: string; name: string; seq?: number; activeSpeakers?: Array<{ botId: string }> }>
  roomSpeakers?: Record<string, Array<{ botId: string }>>
}

export interface BotsM3FlowResult {
  readonly finalSession: BotsFlowSession
  readonly mainBotId: string
  readonly roomId: string
  readonly roomName: string
  readonly outsideRoomAllowFile: string
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') return part.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function getSystemText(req: RecordedChatRequest): string {
  return req.messages
    .filter(m => m.role === 'system')
    .map(m => extractMessageText(m.content))
    .join('\n')
}

function isGroupMemberReq(req: RecordedChatRequest, botName?: string): boolean {
  const sys = getSystemText(req)
  if (!sys.includes('participating in the group chat')) return false
  if (!req.lastUserText.includes('<group_context')) return false
  return botName ? sys.includes(`You are ${botName},`) : true
}

function isMainBotReq(req: RecordedChatRequest): boolean {
  return !getSystemText(req).includes('participating in the group chat')
}

function groupTriggerText(req: RecordedChatRequest): string {
  const text = req.lastUserText
  const endUpdates = text.lastIndexOf('</group_updates>')
  if (endUpdates !== -1) return text.slice(endUpdates + '</group_updates>'.length)
  const ctxIdx = text.lastIndexOf('<group_context')
  if (ctxIdx !== -1) return text.slice(ctxIdx)
  return text
}

function getMessagesAfterLastUser(req: RecordedChatRequest): RecordedChatMessage[] {
  let lastUserIdx = -1
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    if (req.messages[i]?.role === 'user') {
      lastUserIdx = i
      break
    }
  }
  return lastUserIdx >= 0 ? req.messages.slice(lastUserIdx + 1) : req.messages
}

function countToolsAfterLastUser(req: RecordedChatRequest): number {
  return getMessagesAfterLastUser(req).filter(m => m.role === 'tool').length
}

function getToolResultsAfterLastUser(req: RecordedChatRequest): string {
  return getMessagesAfterLastUser(req)
    .filter(m => m.role === 'tool')
    .map(m => extractMessageText(m.content))
    .join('\n')
}

async function fetchBotsM3Snapshot(page: Page): Promise<BotsM3Snapshot> {
  return (await fetchBotsSnapshot(page)) as BotsM3Snapshot
}

async function waitForM3Snapshot(
  page: Page,
  predicate: (snap: BotsM3Snapshot) => boolean,
  description: string,
  timeoutMs = 25_000,
): Promise<BotsM3Snapshot> {
  const deadline = Date.now() + timeoutMs
  let lastSnap: BotsM3Snapshot | undefined
  while (Date.now() < deadline) {
    lastSnap = await fetchBotsM3Snapshot(page)
    if (predicate(lastSnap)) return lastSnap
    await page.waitForTimeout(200)
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for snapshot (${description}). Last: ${JSON.stringify(lastSnap)}`)
}

async function clickBotRow(page: Page, namePattern: RegExp): Promise<void> {
  await ensureLeftSidebarVisible(page)
  const botsToggle = page.locator('.omx-bots-tree > .omx-bot-line > .omx-bot-group').first()
  if ((await botsToggle.getAttribute('aria-expanded')) === 'false') {
    await botsToggle.click()
  }
  const row = page.locator('.omx-bots-tree .omx-bot-session[data-row-kind="bot"]', { hasText: namePattern }).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click()
  await page.waitForTimeout(150)
}

async function clickGroupRow(page: Page, namePattern: RegExp): Promise<void> {
  await ensureLeftSidebarVisible(page)
  const botsToggle = page.locator('.omx-bots-tree > .omx-bot-line > .omx-bot-group').first()
  if ((await botsToggle.getAttribute('aria-expanded')) === 'false') {
    await botsToggle.click()
  }
  const row = page.locator('.omx-bots-tree .omx-bot-session[data-row-kind="group"]', { hasText: namePattern }).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click()
  await page.locator('.omx-room-stage[data-panel-id="omnimux-bots:room"]').waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForTimeout(150)
}

async function sendGroupMessage(page: Page, text: string): Promise<void> {
  const stage = page.locator('.omx-room-stage[data-panel-id="omnimux-bots:room"]')
  const editor = stage.locator('[data-composer-card] [contenteditable="true"]').first()
  await editor.waitFor({ state: 'visible', timeout: 15_000 })
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await editor.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await page.keyboard.press('Backspace')
    if (text.length > 0) {
      await editor.type(text, { delay: 4 })
    }
    const actual = (await editor.innerText()).trim()
    if (actual === text) break
    await page.waitForTimeout(100)
  }
  const sendBtn = stage
    .locator('[data-composer-card] button[aria-label*="发送"], [data-composer-card] button[aria-label*="Send"]')
    .first()
  if ((await sendBtn.count()) > 0 && (await sendBtn.isEnabled())) {
    await sendBtn.click()
  } else {
    await page.keyboard.press('Enter')
  }
}

async function waitForRoomMessageText(page: Page, expected: string, timeoutMs = 25_000): Promise<Locator> {
  const msg = page.locator('.omx-room-stage ol.omx-room-messages li.omx-room-msg', { hasText: expected }).first()
  await msg.waitFor({ state: 'visible', timeout: timeoutMs })
  return msg
}

async function ensureGroupDrawerOpen(page: Page): Promise<Locator> {
  const drawer = page.locator('.omx-room-drawer, .omx-room-drawer-sheet').first()
  if (await drawer.isVisible().catch(() => false)) return drawer
  const toggle = page.locator(
    '.omx-room-stage button[aria-label="展开群聊详情"], .omx-room-stage button[aria-label="Show group details"]',
  ).first()
  await toggle.waitFor({ state: 'visible', timeout: 10_000 })
  await toggle.click()
  await drawer.waitFor({ state: 'visible', timeout: 10_000 })
  return drawer
}

async function closeGroupDrawerIfOpen(page: Page): Promise<void> {
  const drawer = page.locator('.omx-room-drawer, .omx-room-drawer-sheet').first()
  if (!(await drawer.isVisible().catch(() => false))) return
  const closeBtn = page.locator(
    'button[aria-label="收起群聊详情"], button[aria-label="Hide group details"], .omx-room-drawer-sheet button[aria-label="关闭"], .omx-room-drawer-sheet button[aria-label="Close"]',
  ).first()
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click()
    await drawer.waitFor({ state: 'hidden', timeout: 10_000 })
  }
}

async function assertIconSpriteHealthy(page: Page, scopeSelector: string): Promise<number> {
  const report = await page.evaluate(async (selector) => {
    const sprite = document.querySelector('svg[data-dsh-icon-sprite]')
    if (!sprite) return { ok: false, reason: 'missing svg[data-dsh-icon-sprite]', checked: 0 }
    const symbolIds = new Set(Array.from(sprite.querySelectorAll('symbol[id]')).map(el => el.id))
    const icons = document.querySelectorAll(`:is(${selector}) svg`)
    const broken: string[] = []
    let checked = 0
    for (const svg of icons) {
      const useEl = svg.querySelector('use')
      if (!useEl) continue
      const href = useEl.getAttribute('href') || useEl.getAttribute('xlink:href') || ''
      const id = href.startsWith('#') ? href.slice(1) : href
      if (!id || !symbolIds.has(id)) {
        broken.push(`missing-symbol:${href}`)
        continue
      }
      // The compact composer masks the native model glyph on its parent.
      if (!svg.checkVisibility({ visibilityProperty: true })) {
        if (id === 'dsw-icon-data-outline-regular' && svg.matches(
          '[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"] > [class*="triggerIcon"] > svg',
        ) && getComputedStyle(svg).display === 'none') {
          const icon = svg.parentElement!
          const button = icon.closest('button')!
          const iconRect = icon.getBoundingClientRect()
          const style = getComputedStyle(icon)
          const mask = /^url\("(data:image\/svg\+xml[^"]+)"\)$/u.exec(style.maskImage)
          const hasVisibleMask = mask && icon.checkVisibility({ visibilityProperty: true, opacityProperty: true })
            && iconRect.width > 0 && iconRect.height > 0 && style.maskSize === 'contain'
            && style.backgroundColor === style.color && style.backgroundColor !== 'rgba(0, 0, 0, 0)'
          const hit = document.elementFromPoint(iconRect.left + iconRect.width / 2, iconRect.top + iconRect.height / 2)
          if (hasVisibleMask && !button.disabled && button.getAttribute('aria-disabled') !== 'true' && button.contains(hit)) {
            const image = new Image()
            image.src = mask[1]!
            if (await image.decode().then(() => true, () => false)) {
              checked += 1
              continue
            }
          }
          broken.push(`hidden-model-mask:${href}`)
          continue
        }
        // A collapsed control can retain its SVG in the DOM.
        let hiddenByContainer = false
        for (let ancestor = svg.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor)
          if (style.display === 'none' || style.visibility === 'hidden' || style.contentVisibility === 'hidden') {
            hiddenByContainer = true
            break
          }
        }
        const compactModelChevron = id === 'dsw-icon-chevron-down-outline-regular'
          && svg.matches('[data-composer-card] [class*="trailing"] button[aria-haspopup="menu"]:has([class*="triggerLabel"]) svg[class*="chevron"]')
          && getComputedStyle(svg).display === 'none'
        if (hiddenByContainer || compactModelChevron) continue
        broken.push(`hidden-icon:${href}`)
        continue
      }
      checked += 1
      const rect = svg.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        const control = svg.closest('button')?.getAttribute('aria-label') ?? svg.getAttribute('class') ?? ''
        broken.push(`zero-box:${href}:${String(rect.width)}x${String(rect.height)}:${control}`)
      }
    }
    return { ok: broken.length === 0 && checked > 0, broken, checked }
  }, scopeSelector)
  assert.equal(report.ok, true, `ICON_SYMBOLS sprite health check failed for "${scopeSelector}": ${JSON.stringify(report)}`)
  return report.checked
}

export async function runBotsM3ParityFlow(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  options: BotsM3FlowOptions = {},
): Promise<BotsM3FlowResult> {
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

  const initialSnap = await fetchBotsM3Snapshot(session.page)
  const mainBotId = initialSnap.mainBotIds[0] ?? ''
  const mainBot = initialSnap.bots.find(b => b.id === mainBotId)
  const planner = initialSnap.bots.find(b => b.name === '策划编辑')
  const director = initialSnap.bots.find(b => b.name === '视觉导演')
  const storyboard = initialSnap.bots.find(b => b.name === '分镜师')
  assert.ok(mainBot && planner && director && storyboard, 'M3 flow requires Main Bot + 策划编辑 + 视觉导演 + 分镜师')
  assert.equal(planner.permission, 'workspace-write', '策划编辑 must keep workspace-write permission for hidden room approval tests')

  const outsideDir = join(session.sandbox.tmpDir, 'm3-outside-dir')
  mkdirSync(outsideDir, { recursive: true })
  const outsideRoomAllowFile = join(outsideDir, 'room-allow.md')
  const groupName = '内容制作群'
  const tempGroupName = '临时测试群'
  const interruptedPost = 'M3_SIGKILL_ACTIVE_HOLD'
  const isInterruptedPostRequest = (req: RecordedChatRequest) =>
    isGroupMemberReq(req) && groupTriggerText(req).includes(interruptedPost)

  // Register deterministic ScriptedGateway rules upfront.
  // Specific rules first; group [PASS] fallback LAST.
  gateway.addChatRule({
    id: 'm3-main-create-group-t1',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_MAIN_CREATE_GROUP') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_group_create',
        name: 'omnimux_bot_group_create',
        arguments: {
          name: groupName,
          members: ['策划编辑', '视觉导演', '分镜师'],
          admin: '策划编辑',
          reply_mode: 'admin',
          notice: 'M3_GROUP_NOTICE_RULE',
          section: '内容团队',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-main-create-group-t2',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_MAIN_CREATE_GROUP') && countToolsAfterLastUser(req) > 0,
    chunks: ['M3_MAIN_CREATED_GROUP_OK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm3-admin-mode-ping',
    match: req => isGroupMemberReq(req, '策划编辑') && groupTriggerText(req).includes('M3_ADMIN_MODE_PING'),
    chunks: ['M3_ADMIN_MODE_REPLY_OK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm3-everyone-mode-admin',
    match: req => isGroupMemberReq(req, '策划编辑') && groupTriggerText(req).includes('M3_EVERYONE_MODE_PING'),
    chunks: ['M3_EVERYONE_ADMIN_ACK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm3-zero-echo-reply',
    match: req => isGroupMemberReq(req, '策划编辑') && groupTriggerText(req).includes('M3_ZERO_ECHO_TRIGGER'),
    chunks: ['M3_ZERO_ECHO_BODY: FYI @视觉导演 no delegation yet.'],
    finishReason: 'stop',
  })

  // Main Bot group_post(request, report_back: true) + in-room >15s delegate + hidden approval
  gateway.addChatRule({
    id: 'm3-main-post-and-report-t1',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_POST_AND_DELEGATE') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_group_post_report',
        name: 'omnimux_bot_group_post',
        arguments: {
          group: groupName,
          text: 'M3_KICKOFF_WORK @策划编辑',
          intent: 'request',
          report_back: true,
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-main-post-and-report-t2',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_POST_AND_DELEGATE') && countToolsAfterLastUser(req) > 0,
    chunks: ['M3_POST_SENT_ACK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm3-planner-kickoff-delegate-t1',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_KICKOFF_WORK')
      && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_in_room_delegate',
        name: 'omnimux_bot_delegate',
        arguments: {
          to: '视觉导演',
          goal: 'M3_GROUP_SUBTASK_LONG',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  // When callInGroup completes in <15s (Golden !fullParity mode), result returns inline in the same turn.
  gateway.addChatRule({
    id: 'm3-planner-kickoff-inline-approval-t2',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_KICKOFF_WORK')
      && countToolsAfterLastUser(req) === 1
      && getToolResultsAfterLastUser(req).includes('M3_GROUP_SUBTASK_DONE'),
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_room_outside_write',
        name: 'write',
        arguments: {
          file_path: outsideRoomAllowFile,
          content: 'M3_ROOM_APPROVED_WRITE_OK\n',
          sandbox_permissions: 'danger-full-access',
          justification: 'M3 hidden room member outside write approval test',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-planner-kickoff-inline-approval-t3',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_KICKOFF_WORK')
      && countToolsAfterLastUser(req) >= 2,
    chunks: ['M3_ROOM_SYNTHESIS_COMPLETE'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm3-planner-kickoff-delegate-t2',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_KICKOFF_WORK')
      && countToolsAfterLastUser(req) > 0,
    chunks: ['M3_DELEGATE_YIELDED_WAIT'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm3-director-subtask-hold',
    match: req => isGroupMemberReq(req, '视觉导演') && groupTriggerText(req).includes('M3_GROUP_SUBTASK_LONG'),
    chunks: ['M3_GROUP_SUBTASK_DONE'],
    holdKey: 'm3DelegateHold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm3-planner-result-approval-t1',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('Delegation results received in group')
      && groupTriggerText(req).includes('M3_GROUP_SUBTASK_DONE')
      && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_room_outside_write',
        name: 'write',
        arguments: {
          file_path: outsideRoomAllowFile,
          content: 'M3_ROOM_APPROVED_WRITE_OK\n',
          sandbox_permissions: 'danger-full-access',
          justification: 'M3 hidden room member outside write approval test',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-planner-result-approval-t2',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('Delegation results received in group')
      && groupTriggerText(req).includes('M3_GROUP_SUBTASK_DONE')
      && countToolsAfterLastUser(req) > 0,
    chunks: ['M3_ROOM_SYNTHESIS_COMPLETE'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm3-main-room-report-delivered',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_ROOM_SYNTHESIS_COMPLETE'),
    chunks: ['M3_ROOM_REPORT_DELIVERED_OK'],
    finishReason: 'stop',
  })

  // Group task / todo / goal coordination tools
  gateway.addChatRule({
    id: 'm3-coord-tools-t1',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_COORD_TOOLS_FLOW')
      && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_task_open',
        name: 'omnimux_bot_group_task',
        arguments: { action: 'open', goal: 'M3_BOARD_TASK_1' },
      },
      {
        id: 'call_m3_todo_add_1',
        name: 'omnimux_bot_group_todo',
        arguments: { action: 'add', text: 'M3_SHARED_TODO_1' },
      },
      {
        id: 'call_m3_goal_draft',
        name: 'omnimux_bot_group_goal',
        arguments: { action: 'draft', title: 'M3_GOAL_TITLE', brief: 'M3_GOAL_BRIEF' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-coord-tools-t2',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_COORD_TOOLS_FLOW')
      && countToolsAfterLastUser(req) === 3,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_task_update',
        name: 'omnimux_bot_group_task',
        arguments: { action: 'update', status: 'review', progress: 'M3_BOARD_TASK_REVIEW' },
      },
      {
        id: 'call_m3_todo_add_2',
        name: 'omnimux_bot_group_todo',
        arguments: { action: 'add', text: 'M3_SHARED_TODO_2' },
      },
      {
        id: 'call_m3_goal_start',
        name: 'omnimux_bot_group_goal',
        arguments: {
          action: 'start',
          title: 'M3_GOAL_TITLE',
          objective: 'M3_GOAL_OBJ',
          acceptance: 'M3_GOAL_ACC',
          stages: [
            {
              title: 'Stage 1',
              acceptance: 'Pass S1',
              tasks: [{ bot: '策划编辑', task: 'Lead S1' }],
            },
          ],
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-coord-tools-t3',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_COORD_TOOLS_FLOW')
      && countToolsAfterLastUser(req) >= 6,
    chunks: ['M3_COORD_TOOLS_STARTED_OK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm3-coord-finish-t1',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_COORD_FINISH')
      && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_task_complete',
        name: 'omnimux_bot_group_task',
        arguments: { action: 'complete', result: 'M3_BOARD_TASK_DONE' },
      },
      {
        id: 'call_m3_goal_pass',
        name: 'omnimux_bot_group_goal',
        arguments: { action: 'pass', evidence: 'S1 verified' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-coord-finish-t2',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_COORD_FINISH')
      && countToolsAfterLastUser(req) === 2,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_goal_complete',
        name: 'omnimux_bot_group_goal',
        arguments: { action: 'complete', summary: 'M3_GOAL_DONE', evidence: 'All verified' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-coord-finish-t3',
    match: req =>
      isGroupMemberReq(req, '策划编辑')
      && groupTriggerText(req).includes('M3_COORD_FINISH')
      && countToolsAfterLastUser(req) >= 3,
    chunks: ['M3_COORD_FINISHED_OK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm3-main-goal-outcome',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_GOAL_TITLE') && req.lastUserText.includes('M3_GOAL_DONE'),
    chunks: ['M3_MAIN_GOAL_OUTCOME_ACK'],
    finishReason: 'stop',
  })

  // Delete guard + read_own_chat fallback
  gateway.addChatRule({
    id: 'm3-delete-read-t1',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_DELETE_AND_READ_TEST') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_del_guard',
        name: 'omnimux_bot_group_delete',
        arguments: { group: tempGroupName, confirm: false },
      },
      {
        id: 'call_m3_read_own_private',
        name: 'omnimux_bot_read_own_chat',
        arguments: { query: 'M3_POST_SENT_ACK' },
      },
      {
        id: 'call_m3_read_own_group',
        name: 'omnimux_bot_read_own_chat',
        arguments: { group: groupName, query: 'M3_ZERO_ECHO_BODY' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-delete-read-t2',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_DELETE_AND_READ_TEST') && countToolsAfterLastUser(req) === 3,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m3_del_confirm',
        name: 'omnimux_bot_group_delete',
        arguments: { group: tempGroupName, confirm: true },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm3-delete-read-t3',
    match: req => isMainBotReq(req) && req.lastUserText.includes('M3_DELETE_AND_READ_TEST') && countToolsAfterLastUser(req) >= 4,
    chunks: ['M3_DELETE_AND_READ_OK'],
    finishReason: 'stop',
  })

  // Stop All & SIGKILL holds
  gateway.addChatRule({
    id: 'm3-stop-all-hold',
    match: req => isGroupMemberReq(req, '策划编辑') && groupTriggerText(req).includes('M3_STOP_ALL_HOLD'),
    chunks: ['M3_STOP_ALL_PART1 ', 'M3_STOP_ALL_UNREACHED'],
    holdKey: 'm3StopAllHold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm3-sigkill-active-hold',
    match: req => isGroupMemberReq(req, '策划编辑') && groupTriggerText(req).includes(interruptedPost),
    chunks: ['M3_SIGKILL_PART1 ', 'M3_SIGKILL_UNREACHED'],
    holdKey: 'm3SigkillHold',
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm3-stop-after-restart',
    match: req => isGroupMemberReq(req, '视觉导演') && groupTriggerText(req).includes('M3_COLD_STOP_HOLD'),
    chunks: ['M3_COLD_STOP_PENDING ', 'M3_COLD_STOP_UNREACHED'],
    holdKey: 'm3ColdStopHold',
    finishReason: 'stop',
  })
  const isFreshPost = (req: RecordedChatRequest) =>
    isGroupMemberReq(req, '策划编辑') && groupTriggerText(req).includes('M3_FRESH_AFTER_STOP')
  gateway.addChatRule({
    id: 'm3-fresh-after-stop',
    match: isFreshPost,
    chunks: ['M3_FRESH_REPLY_OK'],
    finishReason: 'stop',
  })

  // Fallback [PASS] rule for idle invited members (registered LAST)
  gateway.addChatRule({
    id: 'm3-group-invite-pass-fallback',
    match: req => isGroupMemberReq(req) && groupTriggerText(req).includes('If you have nothing to add, reply strictly with [PASS].'),
    chunks: ['[PASS]'],
    finishReason: 'stop',
  })

  // ── Clause 1: Main Bot creates group, switch into omnimux-bots:room, HOME_SCOPED_MAIN_PANELS, admin & everyone modes ──
  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await sendComposerPrompt(session.page, 'M3_MAIN_CREATE_GROUP')
  await waitForResponseText(session.page, 'M3_MAIN_CREATED_GROUP_OK', 25_000)

  const snapAfterCreate = await waitForM3Snapshot(
    session.page,
    snap => Boolean(snap.rooms?.some(r => r.name === groupName)),
    'group created by Main Bot',
  )
  const roomObj = snapAfterCreate.rooms!.find(r => r.name === groupName)!
  const roomId = roomObj.id

  await clickGroupRow(session.page, new RegExp(groupName, 'u'))

  // Assert HOME_SCOPED_MAIN_PANELS: main stage mounted, nav view === 'home', sidebar visible, aria-current on group row only
  const shellState = await session.page.evaluate((targetName) => {
    const stage = document.querySelector('.omx-room-stage[data-panel-id="omnimux-bots:room"]')
    const navView = document.documentElement.getAttribute('data-omnimux-nav-view')
    const botsTree = document.querySelector('.omx-bots-tree')
    const groupsTreeCount = document.querySelectorAll('.omx-groups-tree').length
    const projectsTree = document.querySelector('[data-row-key^="workspace:"]') ?? document.querySelector('[data-pane="sidebar"]')
    const activeGroup = Array.from(document.querySelectorAll('.omx-bots-tree .omx-bot-session[data-row-kind="group"][aria-current="page"]'))
      .map(el => (el.textContent ?? '').trim())
    const activeBots = Array.from(document.querySelectorAll('.omx-bots-tree .omx-bot-session[data-row-kind="bot"][aria-current="page"]'))
      .map(el => (el.textContent ?? '').trim())
    const groupRow = document.querySelector('.omx-bots-tree .omx-bot-session[data-row-kind="group"]')
    return {
      stageVisible: stage instanceof HTMLElement && stage.getBoundingClientRect().width > 0,
      navView,
      botsVisible: botsTree instanceof HTMLElement && botsTree.getBoundingClientRect().width > 0,
      groupsTreeCount,
      groupInsideBots: Boolean(botsTree && groupRow && botsTree.contains(groupRow)),
      projectsVisible: projectsTree instanceof HTMLElement && projectsTree.getBoundingClientRect().width > 0,
      activeGroup,
      activeBots,
      matchesTarget: activeGroup.some(t => t.includes(targetName)),
    }
  }, groupName)
  assert.equal(shellState.stageVisible, true, 'GroupChatView stage must render in main slot')
  assert.equal(shellState.navView, 'home', 'HOME_SCOPED_MAIN_PANELS must keep data-omnimux-nav-view="home"')
  assert.equal(shellState.botsVisible && shellState.projectsVisible, true, 'Left Bots and Projects sidebar must stay expanded')
  assert.equal(shellState.groupsTreeCount, 0, 'Separate .omx-groups-tree section must not exist')
  assert.equal(shellState.groupInsideBots, true, 'Group rows must live inside unified Bots section')
  assert.equal(shellState.matchesTarget, true, 'Active group row must carry aria-current="page"')
  assert.deepEqual(shellState.activeBots, [], 'Bot rows must clear aria-current="page" when group room is active')

  // Verify top-level collapse for Bots (cascades unified Group rows) and Projects (with Search auto-expand)
  const botsToggleBtn = session.page.locator('.omx-bots-tree > .omx-bot-line > .omx-bot-group').first()
  const unifiedGroupRow = session.page.locator('.omx-bots-tree .omx-bot-session[data-row-kind="group"]').first()
  assert.equal(await botsToggleBtn.getAttribute('aria-expanded'), 'true')
  await botsToggleBtn.click()
  assert.equal(await botsToggleBtn.getAttribute('aria-expanded'), 'false')
  await unifiedGroupRow.waitFor({ state: 'hidden', timeout: 10_000 })
  assert.equal(await unifiedGroupRow.isVisible(), false, 'Collapsing Bots must hide unified group rows')
  await botsToggleBtn.click()
  assert.equal(await botsToggleBtn.getAttribute('aria-expanded'), 'true')
  await unifiedGroupRow.waitFor({ state: 'visible', timeout: 10_000 })

  const projectsToggleBtn = session.page.locator('[data-sidebar-workspace-header] [data-omnimux-projects-toggle="1"]').first()
  const projectsNewSessionBtn = session.page.locator('[data-sidebar-workspace-header] [data-omnimux-projects-new-session="1"]').first()
  const projectsListArea = session.page.locator('[data-sidebar-list-area]').first()
  await projectsToggleBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await projectsNewSessionBtn.waitFor({ state: 'visible', timeout: 10_000 })
  const headerGeometry = await session.page.evaluate(() => {
    const topRow = document.querySelector('[data-pane="sidebar"] [class*="newSessionRow"], [class*="sidebarCol"] [class*="newSessionRow"]')
    const actionsBtns = Array.from(document.querySelectorAll('[data-sidebar-workspace-header] [class*="headerActions"] button'))
    const lastAction = actionsBtns[actionsBtns.length - 1]
    const newBtn = document.querySelector('[data-sidebar-workspace-header] [data-omnimux-projects-new-session="1"]')
    const topStyle = topRow ? getComputedStyle(topRow) : null
    const topRect = topRow ? topRow.getBoundingClientRect() : null
    const addRect = lastAction ? lastAction.getBoundingClientRect() : null
    const newRect = newBtn ? newBtn.getBoundingClientRect() : null
    return {
      topDisplay: topStyle?.display ?? null,
      topHeight: topRect ? Math.round(topRect.height) : null,
      addRight: addRect ? addRect.right : null,
      addTop: addRect ? addRect.top : null,
      newLeft: newRect ? newRect.left : null,
      newTop: newRect ? newRect.top : null,
      newWidth: newRect ? newRect.width : null,
    }
  })
  assert.equal(headerGeometry.topDisplay, 'none', 'Top newSessionRow must be hidden when expanded')
  assert.equal(headerGeometry.topHeight, 0, 'Hidden top newSessionRow must occupy 0px height')
  assert.ok(headerGeometry.addRight !== null && headerGeometry.newLeft !== null)
  assert.ok(headerGeometry.newLeft >= headerGeometry.addRight - 1, `Projects new-session (${headerGeometry.newLeft}) must sit to the right of add-workspace (${headerGeometry.addRight})`)
  assert.ok(Math.abs((headerGeometry.newTop ?? 0) - (headerGeometry.addTop ?? 0)) <= 2, 'Projects new-session must align vertically with header actions')

  assert.equal(await projectsToggleBtn.getAttribute('aria-expanded'), 'true')
  await projectsToggleBtn.click()
  assert.equal(await projectsToggleBtn.getAttribute('aria-expanded'), 'false')
  await projectsListArea.waitFor({ state: 'hidden', timeout: 10_000 })
  assert.equal(await projectsListArea.isVisible(), false, 'Collapsing Projects must hide sidebar workspace list')
  await projectsToggleBtn.click()
  assert.equal(await projectsToggleBtn.getAttribute('aria-expanded'), 'true')
  await projectsListArea.waitFor({ state: 'visible', timeout: 10_000 })

  await projectsToggleBtn.click()
  assert.equal(await projectsToggleBtn.getAttribute('aria-expanded'), 'false')
  const projectSearchBtn = session.page.locator('[data-sidebar-workspace-header] button[class*="searchButton"]').first()
  await projectSearchBtn.click()
  await session.page.waitForFunction(
    () => document.querySelector('[data-sidebar-workspace-header] [data-omnimux-projects-toggle="1"]')?.getAttribute('aria-expanded') === 'true',
    undefined,
    { timeout: 10_000 },
  )
  await projectsListArea.waitFor({ state: 'visible', timeout: 10_000 })
  await session.page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-sidebar-workspace-header] [data-omnimux-projects-new-session="1"]')
      if (!(btn instanceof HTMLElement)) return false
      return getComputedStyle(btn).visibility === 'hidden' || btn.getBoundingClientRect().width <= 1
    },
    undefined,
    { timeout: 10_000 },
  )
  await session.page.keyboard.press('Escape')
  const clearSearchBtn = session.page.locator('[data-sidebar-workspace-header] button[class*="clearButton"]').first()
  if (await clearSearchBtn.isVisible().catch(() => false)) {
    await clearSearchBtn.click()
  }
  await session.page.waitForFunction(
    () => !document.querySelector('[data-sidebar-workspace-header] [class*="searchExpanded"]'),
    undefined,
    { timeout: 10_000 },
  ).catch(() => {})
  await session.page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-sidebar-workspace-header] [data-omnimux-projects-new-session="1"]')
      return btn instanceof HTMLElement && getComputedStyle(btn).visibility === 'visible' && btn.getBoundingClientRect().width >= 20
    },
    undefined,
    { timeout: 10_000 },
  )

  // Clicking Projects header new-session leaves group room stage and activates a fresh conversation
  await projectsNewSessionBtn.click()
  await session.page.waitForFunction(
    () => {
      const room = document.querySelector('[data-panel-id="omnimux-bots:room"]')
      const roomHidden = !(room instanceof HTMLElement) || getComputedStyle(room).display === 'none' || room.getBoundingClientRect().width === 0
      const conv = document.querySelector('[data-conversation-content][data-content-phase="hero"], [data-phase="hero"], [data-conversation-content], [data-slot="conversation"]')
      return roomHidden && conv instanceof HTMLElement && conv.getBoundingClientRect().width > 0
    },
    undefined,
    { timeout: 10_000 },
  )
  await clickGroupRow(session.page, new RegExp(groupName, 'u'))
  await session.page.locator('[data-panel-id="omnimux-bots:room"]').first().waitFor({ state: 'visible', timeout: 10_000 })

  // Verify pinned notice toggle
  const noticeBarBtn = session.page.locator('.omx-room-notice-bar button').first()
  await noticeBarBtn.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await noticeBarBtn.getAttribute('aria-expanded'), 'false')
  await noticeBarBtn.click()
  assert.equal(await noticeBarBtn.getAttribute('aria-expanded'), 'true')

  // Test admin reply mode: plain message wakes ONLY admin (策划编辑)
  await sendGroupMessage(session.page, 'M3_ADMIN_MODE_PING')
  await waitForRoomMessageText(session.page, 'M3_ADMIN_MODE_REPLY_OK', 25_000)
  const adminModeReqs = gateway.getChatRequests().filter(
    req => isGroupMemberReq(req) && groupTriggerText(req).includes('M3_ADMIN_MODE_PING'),
  )
  assert.equal(adminModeReqs.length, 1, 'admin reply_mode must wake ONLY the admin Bot')
  assert.equal(isGroupMemberReq(adminModeReqs[0]!, '策划编辑'), true)

  await recordStep(
    'AC-7',
    'group-create-and-home-sidebar',
    'Main Bot creates 内容制作群, open omnimux-bots:room main stage, and verify admin mode',
    'omnimux-bots:room mounted with home sidebar expanded, aria-current on group row, and admin-only wake verified',
  )

  const roomStage = session.page.locator('.omx-room-stage[data-panel-id="omnimux-bots:room"]')

  // Switch reply mode to everyone via GroupDrawer and verify all members wake (fullParity; unit-tested in groups.test.js)
  if (fullParity) {
    const drawerForMode = await ensureGroupDrawerOpen(session.page)
    await drawerForMode.locator('[role="tab"]', { hasText: /^(?:成员与设置|Settings)/u }).click()
    await selectDropdownOption(
      session.page,
      drawerForMode.locator('button[aria-label="回复策略"], button[aria-label="Reply mode"]').first(),
      /^(?:全员并行|Everyone)$/u,
    )
    await waitForM3Snapshot(
      session.page,
      snap => snap.rooms?.find(room => room.id === roomId)?.mode === 'everyone',
      'group reply mode auto-saved',
    )
    await drawerForMode.locator('.omx-room-drawer-summary', { hasText: /(?:全员并行|Everyone)/u }).waitFor({ state: 'visible', timeout: 15_000 })

    const everyonePrompt = 'M3_EVERYONE_MODE_PING'
    await sendGroupMessage(session.page, everyonePrompt)
    await waitForRoomMessageText(session.page, everyonePrompt, 15_000)
    await waitForRoomMessageText(session.page, 'M3_EVERYONE_ADMIN_ACK', 25_000)
    const everyoneRequests = () => gateway.getChatRequests().filter(
      req => isGroupMemberReq(req) && groupTriggerText(req).includes(everyonePrompt),
    )
    await waitForM3Snapshot(
      session.page,
      snap => (snap.roomSpeakers?.[roomId]?.length ?? 0) === 0 && everyoneRequests().length >= 3,
      'all 3 members woken in everyone mode',
    )
    const wakes = everyoneRequests()
    assert.equal(wakes.length, 3, 'everyone mode must wake each of the 3 members only once')
    for (const member of [planner, director, storyboard]) {
      assert.equal(wakes.filter(req => isGroupMemberReq(req, member.name)).length, 1, `${member.name} must wake exactly once`)
    }

    // Adjacent passes collapse into one summary. A reply can also separate them into two visible rows.
    const passRows = roomStage.locator('li.omx-room-event[data-room-event="pass"][data-role="bot"]')
    const expandPasses = roomStage.locator('li[data-room-event="pass-group"]').getByRole('button', { name: /^2\s/u })
    await expandPasses.or(passRows.nth(1)).first().waitFor({ state: 'visible', timeout: 15_000 })
    if (await expandPasses.isVisible()) {
      assert.equal(await expandPasses.getAttribute('aria-expanded'), 'false')
      await expandPasses.click()
      assert.equal(await expandPasses.getAttribute('aria-expanded'), 'true')
    }
    for (const skipped of [director, storyboard]) {
      await passRows.filter({ hasText: skipped.name }).waitFor({ state: 'visible', timeout: 10_000 })
    }
    assert.equal(await passRows.count(), 2, 'only the two non-admin members should have passed')
    await recordStep(
      'AC-7',
      'everyone-mode-passes',
      'Send a group message in everyone mode and open the skip summary when shown',
      'All three Bots woke once and both non-admin skip records were visible with their names',
    )
  }

  // ── Clause 2: @ Mention popover (opaque anchored trigger menu) + resolveUserInvite + Zero-Echo Bot @Name ──
  const mentionBtn = roomStage.locator('[data-composer-card] [data-omx-room-mention="true"]').first()
  await mentionBtn.click()
  const mentionPopover = roomStage.locator('[data-trigger-menu]').filter({ has: session.page.locator('[role="listbox"]') }).first()
  await mentionPopover.waitFor({ state: 'visible', timeout: 10_000 })
  const mentionGeom = await mentionPopover.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const surfaceCandidates = [
      el,
      el.querySelector('[role="listbox"]'),
      el.querySelector('[class*="material"]'),
      el.nextElementSibling?.matches?.('[data-menu-backing]') ? el.nextElementSibling : null,
    ].filter((node): node is Element => Boolean(node))
    const surfaceBackgrounds = surfaceCandidates.map(node => getComputedStyle(node).backgroundColor)
    const opaqueBg = surfaceBackgrounds.find(bg => bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') ?? surfaceBackgrounds[0] ?? ''
    return {
      width: rect.width,
      height: rect.height,
      bg: opaqueBg,
    }
  })
  assert.ok(mentionGeom.width > 100 && mentionGeom.height > 40)
  assert.notEqual(mentionGeom.bg, '')
  assert.notEqual(mentionGeom.bg, 'rgba(0, 0, 0, 0)')
  assert.notEqual(mentionGeom.bg, 'transparent')

  await mentionPopover.locator('[role="option"]', { hasText: '策划编辑' }).first().click()
  await mentionPopover.waitFor({ state: 'hidden', timeout: 5_000 })

  const roomEditor = roomStage.locator('[data-composer-card] [contenteditable="true"]').first()
  await session.page.waitForFunction(
    () => {
      const ed = document.querySelector('.omx-room-stage[data-panel-id="omnimux-bots:room"] [data-composer-card] [contenteditable="true"]')
      return Boolean(ed && (ed.textContent ?? '').includes('@策划编辑'))
    },
    undefined,
    { timeout: 5_000 },
  )
  await roomEditor.focus()
  await session.page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await session.page.keyboard.type('M3_ZERO_ECHO_TRIGGER', { delay: 4 })
  const zeroEchoSendBtn = roomStage
    .locator('[data-composer-card] button[aria-label*="发送"], [data-composer-card] button[aria-label*="Send"]')
    .first()
  if ((await zeroEchoSendBtn.count()) > 0 && (await zeroEchoSendBtn.isEnabled())) {
    await zeroEchoSendBtn.click()
  } else {
    await session.page.keyboard.press('Enter')
  }

  const zeroEchoRow = await waitForRoomMessageText(session.page, 'M3_ZERO_ECHO_BODY', 25_000)
  const zeroEchoMention = zeroEchoRow.locator('mark.omx-room-mention[data-zero-echo="true"]', { hasText: '@视觉导演' }).first()
  await zeroEchoMention.waitFor({ state: 'visible', timeout: 10_000 })
  assert.ok((await zeroEchoMention.getAttribute('title'))?.trim(), 'Zero-echo mention must expose tooltip title')
  assert.equal(await zeroEchoRow.locator('.omx-room-zero-echo').count(), 0)

  // Zero-echo assertion: M3_ZERO_ECHO_TRIGGER woke ONLY 策划编辑, and Bot reply @视觉导演 incurred 0 wakes!
  await session.page.waitForTimeout(400)
  const zeroEchoWakeReqs = gateway.getChatRequests().filter(
    req => isGroupMemberReq(req) && (groupTriggerText(req).includes('M3_ZERO_ECHO_TRIGGER') || groupTriggerText(req).includes('M3_ZERO_ECHO_BODY')),
  )
  assert.equal(zeroEchoWakeReqs.length, 1, 'Bot reply body @视觉导演 must NOT wake 视觉导演 (0 auto-wakes)')
  assert.equal(isGroupMemberReq(zeroEchoWakeReqs[0]!, '策划编辑'), true)

  await recordStep(
    'AC-7',
    'mention-popover-and-zero-echo',
    'Pick @策划编辑 from anchored native [data-trigger-menu] and verify Bot reply @视觉导演 zero-echo tooltip',
    'Native [data-trigger-menu] surface opaque; Bot @视觉导演 highlighted with data-zero-echo tooltip and 0 LLM wakes',
  )

  // ── Clause 3 & 6 (part 1): group_post(request, report_back: true) + >15s delegate barrier + hidden member approval ──
  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await sendComposerPrompt(session.page, 'M3_POST_AND_DELEGATE')
  await waitForResponseText(session.page, 'M3_POST_SENT_ACK', 25_000)

  await clickGroupRow(session.page, new RegExp(groupName, 'u'))
  await gateway.waitForChatHold('m3DelegateHold', 25_000)

  // The live status names the held member and keeps the Stop all control available.
  await roomStage.locator('.omx-room-live-speaker[role="status"]', { hasText: /视觉导演.*(?:正在回复|replying)/u })
    .waitFor({ state: 'visible', timeout: 10_000 })
  const composerStopAll = session.page.locator('[data-omx-room-stop="true"]').and(
    session.page.getByRole('button', { name: /^(?:全部停止|Stop all)$/u }),
  )
  await composerStopAll.waitFor({ state: 'visible', timeout: 10_000 })

  // Wait past ROOM_WORK_GRACE_MS (15,000 ms) only in fullParity; unit-tested with graceMs: 25 in groups.test.js.
  if (fullParity) {
    await session.page.waitForTimeout(15_800)
    await waitForRoomMessageText(session.page, 'M3_DELEGATE_YIELDED_WAIT', 25_000)

    // Verify room-report has NOT settled prematurely while room delegation is still pending
    const prematureReports = gateway.getChatRequests().filter(
      req => isMainBotReq(req) && req.lastUserText.includes('M3_DELEGATE_YIELDED_WAIT'),
    )
    assert.equal(prematureReports.length, 0, 'room-report must wait until room delegation and approvals settle')
  }

  // Release m3DelegateHold -> 视觉导演 finishes -> 策划编辑 wakes with Delegation results -> attempts outside write -> hidden approval card
  assert.equal(gateway.releaseChatHold('m3DelegateHold'), true, 'Expected m3DelegateHold to be active')

  const roomApprovalCard = roomStage.locator('[data-omx-room-approval-dock="true"] .omx-approval-card', { hasText: planner.name })
  await roomApprovalCard.waitFor({ state: 'visible', timeout: 25_000 })
  assert.equal(existsSync(outsideRoomAllowFile), false, 'The write must wait for room approval')
  const membersTrigger = roomStage.locator('button.omx-room-members-trigger[aria-haspopup="dialog"]')
  await membersTrigger.click()
  const membersPopover = session.page.getByRole('dialog', { name: /^(?:群成员|Members)$/u })
  await membersPopover.locator('.omx-room-members-pop-row', { hasText: '策划编辑' })
    .getByText(/^(?:待确认|Needs confirmation)$/u)
    .waitFor({ state: 'visible', timeout: 10_000 })

  // Verify room-report STILL waits while hidden room approval is open
  const duringApprovalReports = gateway.getChatRequests().filter(
    req => isMainBotReq(req) && req.lastUserText.includes('M3_GROUP_SUBTASK_DONE'),
  )
  assert.equal(duringApprovalReports.length, 0, 'room-report must stay parked while room member approval is open')

  await recordStep(
    'AC-7',
    'room-approval-card-and-delegate-barrier',
    'Trigger >15s group delegation barrier and hidden workspace-write member approval card',
    'Delegation yielded past 15s, resumed on result, and surfaced inline .omx-approval-card and 策划编辑 pending status in the member list while room-report remained parked',
  )

  await membersTrigger.click()
  await membersPopover.waitFor({ state: 'hidden', timeout: 10_000 })

  // Click Allow once -> write succeeds on disk -> room synthesis completes -> room-report delivers atomically to Main Bot
  await roomApprovalCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
  await waitForRoomMessageText(session.page, 'M3_ROOM_SYNTHESIS_COMPLETE', 25_000)
  assert.equal(existsSync(outsideRoomAllowFile), true, 'Allowed-once room approval must write outside file')
  assert.equal(readFileSync(outsideRoomAllowFile, 'utf8'), 'M3_ROOM_APPROVED_WRITE_OK\n')

  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await waitForResponseText(session.page, 'M3_ROOM_REPORT_DELIVERED_OK', 30_000)
  const finalReportReqs = gateway.getChatRequests().filter(
    req => isMainBotReq(req) && req.lastUserText.includes('M3_ROOM_SYNTHESIS_COMPLETE'),
  )
  assert.equal(finalReportReqs.length, 1, 'Expected single atomic room-report delivery to Main Bot after room settled')

  await recordStep(
    'AC-7',
    'room-report-settled-main-bot',
    'Approve room write and verify atomic room-report wake on Main Bot',
    'Outside write succeeded on disk and Main Bot received single consolidated room-report reply',
  )

  // ── Clause 4: group_task, group_todo, group_goal live updates in GroupChatView & all 4 GroupDrawer tabs ──
  await clickGroupRow(session.page, new RegExp(groupName, 'u'))
  const drawer = await ensureGroupDrawerOpen(session.page)

  await sendGroupMessage(session.page, '@策划编辑 M3_COORD_TOOLS_FLOW')
  await waitForRoomMessageText(session.page, 'M3_COORD_TOOLS_STARTED_OK', 25_000)

  // Header goal pill & Settings tab goal card
  const goalPill = session.page.locator('.omx-room-stage .omx-room-goal-pill').first()
  await goalPill.waitFor({ state: 'visible', timeout: 15_000 })
  assert.ok((await goalPill.innerText()).includes('M3_GOAL_TITLE'))

  await drawer.locator('[role="tab"]', { hasText: /^(?:成员与设置|Settings)/u }).click()
  await drawer.locator('.omx-room-goal-card', { hasText: 'M3_GOAL_TITLE' }).waitFor({ state: 'visible', timeout: 10_000 })
  const permSelect = drawer.locator('[aria-label="权限预设"], [aria-label="Permission preset"]').first()
  await permSelect.waitFor({ state: 'visible', timeout: 10_000 })
  const permLabel = (await permSelect.innerText()).trim()
  assert.match(permLabel, /(?:跟随默认权限|Follow default)/u, `GroupDrawer permission preset must render localized default label, got: ${permLabel}`)
  assert.notEqual(permLabel.toLowerCase(), 'default', `GroupDrawer permission preset must not render raw "default": ${permLabel}`)

  // Tasks tab: verify board task & add UI note
  await drawer.locator('[role="tab"]', { hasText: /^(?:群任务板|Tasks)/u }).click()
  const taskCard = drawer.locator('.omx-task-card', { hasText: 'M3_BOARD_TASK_1' }).first()
  await taskCard.waitFor({ state: 'visible', timeout: 10_000 })
  const noteInput = taskCard.locator('input[placeholder="输入任务补充说明"], input[placeholder="Add a note"]').first()
  await noteInput.fill('M3_UI_TASK_NOTE')
  await taskCard.locator('button', { hasText: /^(?:补充备注|Add note)$/u }).click()
  await taskCard.locator('.omx-room-note-list', { hasText: 'M3_UI_TASK_NOTE' }).waitFor({ state: 'visible', timeout: 10_000 })

  // Todos tab: verify tool-added todos + UI add & check
  await drawer.locator('[role="tab"]', { hasText: /^(?:共享待办|Todos)/u }).click()
  await drawer.locator('.omx-room-todo-row', { hasText: 'M3_SHARED_TODO_1' }).waitFor({ state: 'visible', timeout: 10_000 })
  const todo2Row = drawer.locator('.omx-room-todo-row', { hasText: 'M3_SHARED_TODO_2' }).first()
  await todo2Row.waitFor({ state: 'visible', timeout: 10_000 })
  await todo2Row.locator('input[type="checkbox"]').click()
  const todoAddInput = drawer.locator('input[placeholder="新增共享待办…"], input[placeholder="Add a shared todo…"]').first()
  await todoAddInput.fill('M3_UI_TODO_3')
  await drawer.locator('button[type="submit"]', { hasText: /^(?:添加|Add)$/u }).click()
  await drawer.locator('.omx-room-todo-row', { hasText: 'M3_UI_TODO_3' }).waitFor({ state: 'visible', timeout: 10_000 })

  await recordStep(
    'AC-7',
    'group-task-todo-goal-drawer',
    'Exercise omnimux_bot_group_task, group_todo, and group_goal across GroupChatView & GroupDrawer tabs',
    'Goal pill updated live; Tasks, Todos, Settings, and Memory tabs reflect live tool and UI mutations',
  )

  // Memory tab check (M4 replaced M3 placeholder with real MemoryPanel)
  await drawer.locator('[role="tab"]', { hasText: /^(?:群记忆|Memory)/u }).click()
  await drawer.locator('.omx-bot-tab-panel .omx-mem-panel').first().waitFor({ state: 'visible', timeout: 10_000 })

  // Complete task and goal so room settles cleanly
  await sendGroupMessage(session.page, '@策划编辑 M3_COORD_FINISH')
  await waitForRoomMessageText(session.page, 'M3_COORD_FINISHED_OK', 25_000)
  await waitForM3Snapshot(
    session.page,
    snap => snap.rooms?.find(r => r.id === roomId)?.goal?.status === 'complete',
    'group goal completed',
  )

  // ── Clause 5: UI create temp group + omnimux_bot_group_delete confirm:false guard -> confirm:true + read_own_chat ──
  // (fullParity only; delete confirm guard & read_own_chat unit-tested in groups.test.js & tools.test.js)
  if (fullParity) {
    await openBotsCreateMenuItem(session.page, 'group')
    const groupModal = session.page.locator('[role="dialog"]').last()
    await groupModal.waitFor({ state: 'visible', timeout: 10_000 })
    const groupNameInput = groupModal.locator('input[placeholder="留空则按成员自动命名"], input[placeholder="Leave blank to auto-name from members"]').first()
    await groupNameInput.fill(tempGroupName)
    await groupModal.locator('button[type="submit"]', { hasText: /^(?:新建群聊|New group)$/u }).click()
    await groupModal.waitFor({ state: 'hidden', timeout: 15_000 })
    await session.page.locator('.omx-bots-tree .omx-bot-session[data-row-kind="group"]', { hasText: tempGroupName }).waitFor({ state: 'visible', timeout: 15_000 })

    await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
    await waitForResponseText(session.page, 'M3_MAIN_GOAL_OUTCOME_ACK', 25_000)
    await sendComposerPrompt(session.page, 'M3_DELETE_AND_READ_TEST')

    const delTurn2 = await gateway.waitForChatRequest(
      req => isMainBotReq(req) && req.lastUserText.includes('M3_DELETE_AND_READ_TEST') && countToolsAfterLastUser(req) === 3,
      25_000,
    )
    const delGuardOut = getToolResultsAfterLastUser(delTurn2)
    assert.ok(delGuardOut.includes('"confirmation-required"'), `Expected confirmation-required for confirm:false, got: ${delGuardOut}`)
    assert.ok(
      (delGuardOut.includes('"scope":"private"') || delGuardOut.includes('Your own chat')) && delGuardOut.includes('M3_POST_SENT_ACK'),
      `read_own_chat private fallback must return Main Bot history, got: ${delGuardOut}`,
    )
    assert.ok(delGuardOut.includes('"scope":"group"') && delGuardOut.includes('M3_ZERO_ECHO_BODY'), 'read_own_chat group scope must return group transcript')

    await waitForResponseText(session.page, 'M3_DELETE_AND_READ_OK', 25_000)
    const snapAfterDelete = await waitForM3Snapshot(
      session.page,
      snap => !snap.rooms?.some(r => r.name === tempGroupName) && Boolean(snap.rooms?.some(r => r.name === groupName)),
      'temporary group deleted after confirm:true',
    )
    assert.equal(snapAfterDelete.rooms?.some(r => r.name === tempGroupName), false)

    await recordStep(
      'AC-7',
      'group-delete-guard-and-read-own-chat',
      'Create temporary group via UI, test confirm:false guard -> confirm:true delete, and test read_own_chat private+group',
      'confirm:false returned confirmation-required; confirm:true deleted 临时测试群; read_own_chat returned private & group histories',
    )
  } else {
    await gateway.waitForChatRequest(
      req => isMainBotReq(req) && req.lastUserText.includes('M3_GOAL_TITLE') && req.lastUserText.includes('M3_GOAL_DONE'),
      25_000,
    )
  }

  // ── Clause 6: Stop All + Projects isolation (AC-2) + torn JSONL & SIGKILL recovery (AC-3) ──
  await clickGroupRow(session.page, new RegExp(groupName, 'u'))
  await sendGroupMessage(session.page, '@策划编辑 M3_STOP_ALL_HOLD')
  await gateway.waitForChatHold('m3StopAllHold', 25_000)

  await composerStopAll.waitFor({ state: 'visible', timeout: 10_000 })
  await composerStopAll.click()
  await waitForRoomMessageText(session.page, 'Group work stopped', 20_000)
  await waitForM3Snapshot(
    session.page,
    snap => (snap.roomSpeakers?.[roomId]?.length ?? 0) === 0,
    'Stop All cleared active room speakers',
  )

  // AC-2 Projects isolation: all group member sessions in ownedSessionIds, 0 leaks in Projects tree & searchProjects
  const snapForIsolation = await fetchBotsM3Snapshot(session.page)
  const currentRoomSnap = snapForIsolation.rooms?.find(r => r.id === roomId)
  assert.ok(currentRoomSnap, 'Main group room missing from snapshot')
  const roomMemberSids = Object.values(currentRoomSnap.sessions ?? {})
  assert.ok(roomMemberSids.length >= 2, `Expected >=2 lazy group member sessions, got: ${JSON.stringify(currentRoomSnap.sessions)}`)
  for (const sid of roomMemberSids) {
    assert.equal(snapForIsolation.ownedSessionIds.includes(sid), true, `Group member session ${sid} missing from ownedSessionIds`)
  }

  const projectsSidebar = session.page.locator('[data-slot="sidebar.workspaces"]')
  await projectsSidebar.locator('[data-row-key^="workspace:"]').first().waitFor({ state: 'visible', timeout: 10_000 })
  const leakedInProjects = await projectsSidebar.evaluate(
    (sidebar, { forbiddenNames, ownedIds }) => {
      const nonBotRows = Array.from(sidebar.querySelectorAll('[data-row-key], [role="treeitem"]')).filter(
        el => !el.closest('.omx-bots-tree'),
      )
      const leaks: string[] = []
      const text = nonBotRows.map(el => el.textContent ?? '').join('\n')
      for (const name of forbiddenNames) {
        if (text.includes(name)) leaks.push(`name:${name}`)
      }
      for (const row of nonBotRows) {
        const key = row.getAttribute('data-row-key') ?? ''
        const sid = key.startsWith('session:') ? key.slice('session:'.length) : ''
        if (sid && ownedIds.includes(sid)) leaks.push(`sid:${sid}`)
      }
      return leaks
    },
    { forbiddenNames: [groupName, tempGroupName], ownedIds: roomMemberSids },
  )
  assert.deepEqual(leakedInProjects, [], 'Group rooms/sessions must NOT appear in Projects tree')

  const groupFtsLeak = await callBotsPost<{ items: Array<{ sessionId: string }> }>(session.page, {
    action: 'searchProjects',
    query: 'M3_ZERO_ECHO_BODY',
  })
  assert.deepEqual(groupFtsLeak.items, [], 'searchProjects must exclude group member sessions')

  // AC-3 SIGKILL recovery of torn group ledger JSONL + active room_work
  await sendGroupMessage(session.page, `@策划编辑 ${interruptedPost}`)
  await gateway.waitForChatHold('m3SigkillHold', 25_000)
  assert.equal(gateway.getChatRequests().filter(isInterruptedPostRequest).length, 1)

  const ledgerCandidates = [
    join(session.sandbox.desktopNextHome, 'omnimux', 'bots', 'ledger', `group-${roomId}.jsonl`),
    join(session.sandbox.dshHome, 'omnimux', 'bots', 'ledger', `group-${roomId}.jsonl`),
  ]
  const ledgerFile = ledgerCandidates.find(p => existsSync(p))
  assert.ok(ledgerFile, `Expected group ledger file in ${ledgerCandidates.join(' or ')}`)

  session = await session.killAndRelaunch({
    clearGatewayLogs: true,
    beforeRelaunch: () => {
      appendFileSync(ledgerFile, '{"seq":9999,"broken":', 'utf8')
    },
  })
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })

  await clickGroupRow(session.page, new RegExp(groupName, 'u'))
  await waitForRoomMessageText(session.page, 'M3_ZERO_ECHO_BODY', 25_000)
  await waitForRoomMessageText(session.page, 'M3_ROOM_SYNTHESIS_COMPLETE', 25_000)
  await waitForRoomMessageText(session.page, interruptedPost, 25_000)

  const healedLedgerText = readFileSync(ledgerFile, 'utf8')
  assert.equal(healedLedgerText.includes('"seq":9999'), false, 'Torn trailing ledger bytes must be truncated on recovery')
  const healedRows = healedLedgerText.split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.equal(
    healedRows.filter(row => row.from === 'user' && typeof row.text === 'string' && row.text.includes(interruptedPost)).length,
    1,
    'The interrupted group post must still appear exactly once in the ledger after restart',
  )
  const snapPostSigkill = await fetchBotsM3Snapshot(session.page)
  assert.equal(snapPostSigkill.roomSpeakers?.[roomId]?.length ?? 0, 0, 'Interrupted room_work must be reconciled on startup')
  assert.ok(snapPostSigkill.pausedWorks?.some(work =>
    work.reason === 'room_delivery_unknown' && work.to === planner.id && 'roomId' in work && work.roomId === roomId
  ), 'The interrupted delivery must remain available for verification in the originating group')
  await session.page.locator('.omx-room-stage .omx-pause-card')
    .getByRole('button', { name: /^(?:核对投递|Check delivery)$/u })
    .waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(gateway.getChatRequests().filter(isInterruptedPostRequest).length, 0, 'Startup must not replay a partially executed group post')

  // ── Clause 7: Dual themes (light/dark), open overlays, 390px narrow drawer & mention popover, ICON_SYMBOLS sprite ──
  // (fullParity only; Golden mode relies on M1 smoke + group-chat-ui.e2e.test.js)
  if (fullParity) {
    const iconScope = '.omx-bots-tree, .omx-room-stage, .omx-room-drawer, .omx-room-drawer-sheet, [data-trigger-menu]'

    for (const theme of ['light', 'dark'] as const) {
      const isDark = theme === 'dark'
      await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })
      await ensureGroupDrawerOpen(session.page)
      await session.page.locator('.omx-room-stage[data-panel-id="omnimux-bots:room"] [data-composer-card] [data-omx-room-mention="true"]').first().click()
      const themePopover = session.page
        .locator('.omx-room-stage[data-panel-id="omnimux-bots:room"] [data-trigger-menu]')
        .filter({ has: session.page.locator('[role="listbox"]') })
        .first()
      await themePopover.waitFor({ state: 'visible', timeout: 10_000 })

      const popGeom = await themePopover.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const surfaceCandidates = [
          el,
          el.querySelector('[role="listbox"]'),
          el.querySelector('[class*="material"]'),
          el.nextElementSibling?.matches?.('[data-menu-backing]') ? el.nextElementSibling : null,
        ].filter((node): node is Element => Boolean(node))
        const surfaceBackgrounds = surfaceCandidates.map(node => getComputedStyle(node).backgroundColor)
        const opaqueBg = surfaceBackgrounds.find(bg => bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') ?? surfaceBackgrounds[0] ?? ''
        return {
          left: rect.left,
          right: rect.right,
          bottom: rect.bottom,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          bg: opaqueBg,
        }
      })
      assert.ok(popGeom.left >= 0 && popGeom.right <= popGeom.innerWidth && popGeom.bottom <= popGeom.innerHeight)
      assert.notEqual(popGeom.bg, '')
      assert.notEqual(popGeom.bg, 'rgba(0, 0, 0, 0)')
      assert.notEqual(popGeom.bg, 'transparent')
      await assertIconSpriteHealthy(session.page, iconScope)

      await recordStep(
        'AC-7',
        `room-overlay-${theme}-1440`,
        `Inspect GroupChatView + GroupDrawer + anchored [data-trigger-menu] at 1440x900 (${theme} theme)`,
        `Stage, drawer, ICON_SYMBOLS sprites, and opaque mention trigger menu (${popGeom.bg}) verified`,
      )
      await session.page.keyboard.press('Escape')
      await themePopover.waitFor({ state: 'hidden', timeout: 5_000 })
    }

    // Narrow 390px check (dark theme): anchored mention menu + .omx-room-drawer-sheet
    await closeGroupDrawerIfOpen(session.page)
    await inspectOverlayAndLayout(session.page, true, { width: 390, height: 844 })
    if (await session.page.locator('.omx-bots-tree').isVisible().catch(() => false)) {
      const toggleSidebar = session.page.locator('[data-omnimux-sidebar-toggle-topbar="1"]').first()
      if (await toggleSidebar.isVisible().catch(() => false)) {
        await toggleSidebar.click()
      }
    }
    await session.page.waitForTimeout(200)

    await session.page.locator('.omx-room-stage[data-panel-id="omnimux-bots:room"] [data-composer-card] [data-omx-room-mention="true"]').first().click()
    const narrowMention = session.page
      .locator('.omx-room-stage[data-panel-id="omnimux-bots:room"] [data-trigger-menu]')
      .filter({ has: session.page.locator('[role="listbox"]') })
      .first()
    await narrowMention.waitFor({ state: 'visible', timeout: 10_000 })
    const narrowMentionGeom = await narrowMention.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const box = (node: Element | null) => {
        if (!(node instanceof HTMLElement)) return null
        const r = node.getBoundingClientRect()
        return { left: r.left, right: r.right, width: r.width, height: r.height }
      }
      const msgs = Array.from(document.querySelectorAll('.omx-room-msg'))
      const stageRoot = document.querySelector('.omx-room-stage[data-panel-id="omnimux-bots:room"]')
      const sendBtn = stageRoot?.querySelector('[data-composer-card] button[aria-label*="发送"], [data-composer-card] button[aria-label*="Send"]') ?? null
      return {
        left: rect.left,
        right: rect.right,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        stage: box(document.querySelector('.omx-room-stage')),
        header: box(document.querySelector('.omx-room-header')),
        headerTop: box(document.querySelector('.omx-room-header-top')),
        goalPill: box(document.querySelector('.omx-room-goal-pill')),
        noticeBar: box(document.querySelector('.omx-room-notice-bar')),
        membersTrigger: box(stageRoot?.querySelector('button.omx-room-members-trigger') ?? null),
        firstMsg: box(msgs[0] ?? null),
        lastMsg: box(msgs.at(-1) ?? null),
        composer: box(stageRoot?.querySelector('[data-composer-card]') ?? null),
        textarea: box(stageRoot?.querySelector('[data-composer-card] [contenteditable="true"]') ?? null),
        sendBtn: box(sendBtn),
      }
    })
    assert.ok(narrowMentionGeom.left >= 0 && narrowMentionGeom.right <= 390, `Narrow mention popover clipped: ${JSON.stringify(narrowMentionGeom)}`)
    assert.ok(narrowMentionGeom.scrollWidth <= 390, `Narrow 390px overflow: ${JSON.stringify(narrowMentionGeom)}`)
    for (const key of ['stage', 'header', 'headerTop', 'membersTrigger', 'firstMsg', 'lastMsg', 'composer', 'textarea', 'sendBtn'] as const) {
      const geom = narrowMentionGeom[key]
      assert.ok(geom && geom.width > 0, `Expected visible 390px geometry for ${key}: ${JSON.stringify(narrowMentionGeom)}`)
      assert.ok(
        geom.left >= 0 && geom.right <= narrowMentionGeom.innerWidth,
        `390px horizontal overflow/clipping on ${key}: ${JSON.stringify(geom)} (innerWidth=${narrowMentionGeom.innerWidth})`,
      )
    }
    if (narrowMentionGeom.goalPill && narrowMentionGeom.goalPill.width > 0) {
      assert.ok(
        narrowMentionGeom.goalPill.left >= 0 && narrowMentionGeom.goalPill.right <= narrowMentionGeom.innerWidth,
        `390px goalPill overflow/clipping: ${JSON.stringify(narrowMentionGeom.goalPill)}`,
      )
    }
    if (narrowMentionGeom.noticeBar && narrowMentionGeom.noticeBar.width > 0 && narrowMentionGeom.stage) {
      assert.ok(
        narrowMentionGeom.noticeBar.left >= 0 && narrowMentionGeom.noticeBar.right <= narrowMentionGeom.innerWidth,
        `390px noticeBar overflow/clipping: ${JSON.stringify(narrowMentionGeom.noticeBar)}`,
      )
      assert.ok(
        narrowMentionGeom.noticeBar.left - narrowMentionGeom.stage.left <= 24,
        `noticeBar must not be indented by frame leading clearance: ${JSON.stringify({ noticeBar: narrowMentionGeom.noticeBar, stage: narrowMentionGeom.stage })}`,
      )
    }
    await recordStep(
      'AC-7',
      'room-mention-narrow-390',
      'Inspect GroupChatView + anchored [data-trigger-menu] at 390x844 narrow viewport (dark theme)',
      `Stage/header/composer/messages/sendBtn all within 0..${narrowMentionGeom.innerWidth}px; popover ${narrowMentionGeom.left}..${narrowMentionGeom.right}px`,
    )
    await session.page.keyboard.press('Escape')
    await narrowMention.waitFor({ state: 'hidden', timeout: 5_000 })

    const narrowDrawerBtn = session.page.locator(
      '.omx-room-stage button[aria-label="展开群聊详情"], .omx-room-stage button[aria-label="Show group details"]',
    ).first()
    await narrowDrawerBtn.click()
    const narrowSheet = session.page.locator('.omx-room-drawer-sheet').first()
    await narrowSheet.waitFor({ state: 'visible', timeout: 10_000 })
    await session.page.waitForFunction(() => {
      const el = document.querySelector('.omx-room-drawer-sheet')
      if (!el) return false
      const rect = el.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= 391 && rect.width > 200
    }, undefined, { timeout: 10_000 })
    const sheetGeom = await narrowSheet.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return {
        left: rect.left,
        right: rect.right,
        width: rect.width,
        scrollWidth: document.documentElement.scrollWidth,
      }
    })
    assert.ok(sheetGeom.left >= 0 && sheetGeom.right <= 391 && sheetGeom.width > 200, `Narrow drawer sheet geometry invalid: ${JSON.stringify(sheetGeom)}`)
    assert.ok(sheetGeom.scrollWidth <= 390)
    await assertIconSpriteHealthy(session.page, '.omx-room-drawer-sheet')
    await recordStep(
      'AC-7',
      'room-drawer-narrow-390',
      'Inspect .omx-room-drawer-sheet at 390x844 narrow viewport (dark theme)',
      `Drawer sheet rendered at ${sheetGeom.width}px inside 390px viewport with valid ICON_SYMBOLS sprites`,
    )
    await session.page.keyboard.press('Escape')
    await narrowSheet.waitFor({ state: 'hidden', timeout: 5_000 })

    // Restore 1440x900 light mode cleanly
    await inspectOverlayAndLayout(session.page, false, { width: 1440, height: 900 })
    await session.page.emulateMedia({ colorScheme: 'light' })
  }

  // Gateway logs were cleared at SIGKILL. Include all requests made while reopening
  // the room, recovering state and exercising its controls.
  const replayedRequests = gateway.getChatRequests().filter(isInterruptedPostRequest)
  assert.equal(replayedRequests.length, 0, 'Restart must not replay a partially executed group post')
  await recordStep(
    'AC-3',
    'room-crash-does-not-repeat-post',
    'Kill Electron during a room response, append a torn ledger line and reopen the room',
    'The ledger retained one copy of the user post. Its delivery verification card appeared and no member received another model request.',
  )

  // Stop a live speaker while another member still has an interrupted cold delivery.
  await sendGroupMessage(session.page, '@视觉导演 M3_COLD_STOP_HOLD')
  await gateway.waitForChatHold('m3ColdStopHold', 25_000)
  const hasInterruptedWork = (snap: BotsM3Snapshot) => snap.pausedWorks?.some(work =>
    work.reason === 'room_delivery_unknown' && work.to === planner.id && 'roomId' in work && work.roomId === roomId
  )
  assert.ok(hasInterruptedWork(await fetchBotsM3Snapshot(session.page)))
  const [stopResponse] = await Promise.all([
    session.page.waitForResponse(response =>
      response.request().method() === 'POST' && response.url().endsWith('/groups/' + roomId + '/stop'),
    ),
    session.page.locator('[data-omx-room-stop="true"]').click(),
  ])
  assert.equal(stopResponse.ok(), true, 'Stop All must succeed for a mix of live and cold members')
  assert.equal((await stopResponse.json()).result?.stopped, true)
  await waitForM3Snapshot(
    session.page,
    snap => !hasInterruptedWork(snap) && (snap.roomSpeakers?.[roomId]?.length ?? 0) === 0,
    'Stop All settled the cold work and the live speaker',
  )
  await sendGroupMessage(session.page, '@策划编辑 M3_FRESH_AFTER_STOP')
  await waitForRoomMessageText(session.page, 'M3_FRESH_REPLY_OK', 25_000)
  assert.equal(gateway.getChatRequests().filter(isFreshPost).length, 1)
  assert.equal(gateway.getChatRequests().filter(isInterruptedPostRequest).length, 0)
  await recordStep(
    'AC-3',
    'room-stop-after-restart',
    'Stop a live speaker and a cold pending delivery, then address the previously interrupted member',
    'The pending work cleared and only the fresh post ran once.',
  )

  return {
    finalSession: session,
    mainBotId,
    roomId,
    roomName: groupName,
    outsideRoomAllowFile,
  }
}
