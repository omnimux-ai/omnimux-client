import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright'
import {
  assertBotInspectorTabs,
  callBotsPost,
  ensureBotInspectorOpen,
  ensureLeftSidebarVisible,
  fetchBotsSnapshot,
  inspectOverlayAndLayout,
  selectDropdownOption,
  sendComposerPrompt,
  waitForResponseText,
  type BotsFlowSession,
  type BotsSnapshot,
  type StepEvidenceRecorder,
} from './bots-m1-flow.ts'
import type { RecordedChatMessage, RecordedChatRequest, ScriptedGateway } from './scripted-gateway.ts'

export interface BotsM4FlowOptions {
  readonly recorder?: StepEvidenceRecorder
  readonly fullParity?: boolean
}

export interface BotsM4BotSnapshot {
  id: string
  name: string
  role?: string
  model?: string
  sessionId: string
  workDir?: string
  segments?: Array<{ sessionId: string; endedAt?: number; hasNote?: boolean; note?: string }>
}

export interface BotsM4RoomSnapshot {
  id: string
  name: string
  members: string[]
  admin?: string | null
  workDir?: string
}

export interface BotsM4Snapshot extends Omit<BotsSnapshot, 'bots'> {
  bots: BotsM4BotSnapshot[]
  rooms?: BotsM4RoomSnapshot[]
  prefs?: {
    memoryAutoRecall?: boolean
    memoryLimits?: { bot?: number; group?: number; team?: number }
  }
}

export interface BotsM4MemoryEntryView {
  scope: 'own' | 'team' | 'group'
  file: string
  topic: string | null
  text: string
  id: string
  added?: string | null
  pinned?: string | null
  source?: string | null
  by?: string | null
  expired?: boolean
}

export interface BotsM4MemoryView {
  botId?: string
  roomId?: string
  entries: BotsM4MemoryEntryView[]
  sizes: Record<string, number>
  limits: Record<string, number>
  summary: { text: string; at: number } | null
  fresh: boolean
  summarizing: boolean
  tidy?: {
    scope: string
    batch: string
    merged?: number
    moved?: number
    retired?: number
    items?: Array<{ op?: string; text?: string; topic?: string }>
  } | null
  memoryAutoRecall?: boolean
  error?: string | null
}

export interface BotsM4FlowResult {
  readonly finalSession: BotsFlowSession
  readonly mainBotId: string
  readonly groupRoomId: string
  readonly recallBotId: string
  readonly segmentBotId: string
}

const HANDOFF_ACK = 'Handed off cleanly; ready for the next step.'
const OMITTED_ENTRIES_MARKER = 'more entries are saved here; omnimux_bot_recall finds them.'
const RECALL_HEADING = '## Possibly relevant memory'
const REVIEW_FALLBACK_RULE_ID = 'm4-review-system-fallback'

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

function getAllUserText(req: RecordedChatRequest): string {
  return req.messages
    .filter(m => m.role === 'user')
    .map(m => extractMessageText(m.content))
    .join('\n')
}

function stripSystemReminders(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/giu, '')
    .replace(/<ui_context\b[^>]*>[\s\S]*?<\/ui_context>/giu, '')
    .replace(/\[model changed:[^\]]*\]/giu, '')
    .trim()
}

function isInjectedMemoryMessage(text: string): boolean {
  return (
    text.startsWith('## Memory update')
    || text.startsWith('## Your memory (MEMORY.md)')
    || text.startsWith('## Group memory,')
    || text.startsWith('## Possibly relevant memory')
    || text.startsWith('Memory is unavailable until its pending change')
  )
}

function getTurnPromptText(req: RecordedChatRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    const msg = req.messages[i]
    if (msg?.role !== 'user') continue
    const text = stripSystemReminders(extractMessageText(msg.content))
    if (!text || isInjectedMemoryMessage(text)) continue
    return text
  }
  return req.lastUserText
}

function getMessagesAfterLastUser(req: RecordedChatRequest): RecordedChatMessage[] {
  let lastUserIdx = -1
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    const msg = req.messages[i]
    if (msg?.role !== 'user') continue
    const text = stripSystemReminders(extractMessageText(msg.content))
    if (!text || isInjectedMemoryMessage(text)) continue
    lastUserIdx = i
    break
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

export function installM4GatewayFallbacks(gateway: ScriptedGateway): void {
  const existing = (gateway as unknown as { chatRules?: Array<{ id?: string }> }).chatRules
  if (Array.isArray(existing) && existing.some(r => r.id === REVIEW_FALLBACK_RULE_ID)) {
    return
  }
  gateway.addChatRule({
    id: REVIEW_FALLBACK_RULE_ID,
    match: req => {
      const sys = getSystemText(req)
      if (!sys.includes('You keep the long-term memory of')) return false
      return !req.lastUserText.includes('__M4_REVIEW_CAPTURE__')
    },
    chunks: ['{"changes":[]}'],
    finishReason: 'stop',
  })
}

async function fetchBotsM4Snapshot(page: Page): Promise<BotsM4Snapshot> {
  return (await fetchBotsSnapshot(page)) as unknown as BotsM4Snapshot
}

async function waitForM4Snapshot(
  page: Page,
  predicate: (snap: BotsM4Snapshot) => boolean,
  description: string,
  timeoutMs = 30_000,
): Promise<BotsM4Snapshot> {
  const deadline = Date.now() + timeoutMs
  let lastSnap: BotsM4Snapshot | undefined
  while (Date.now() < deadline) {
    lastSnap = await fetchBotsM4Snapshot(page)
    if (predicate(lastSnap)) return lastSnap
    await page.waitForTimeout(250)
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for snapshot (${description}). Last: ${JSON.stringify(lastSnap)}`)
}

async function fetchMemoryView(
  page: Page,
  params: { botId?: string; roomId?: string; summarize?: boolean },
): Promise<BotsM4MemoryView> {
  const qs = new URLSearchParams()
  if (params.botId) qs.set('botId', params.botId)
  if (params.roomId) qs.set('roomId', params.roomId)
  if (params.summarize) qs.set('summarize', '1')
  const payload = await page.evaluate(async query => {
    const res = await fetch(`/omnimux/bots/memory?${query}`, { credentials: 'same-origin' })
    return { ok: res.ok, status: res.status, json: await res.json() }
  }, qs.toString())
  assert.equal(payload.ok, true, `GET /omnimux/bots/memory failed: ${JSON.stringify(payload)}`)
  return (payload.json as { result: BotsM4MemoryView }).result
}

async function postMemorySubroute<T = unknown>(page: Page, subpath: string, body: Record<string, unknown>): Promise<T> {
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

async function waitForMemoryView(
  page: Page,
  params: { botId?: string; roomId?: string },
  predicate: (view: BotsM4MemoryView) => boolean,
  description: string,
  timeoutMs = 25_000,
): Promise<BotsM4MemoryView> {
  const deadline = Date.now() + timeoutMs
  let lastView: BotsM4MemoryView | undefined
  while (Date.now() < deadline) {
    lastView = await fetchMemoryView(page, params)
    if (predicate(lastView)) return lastView
    await page.waitForTimeout(250)
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for memory view (${description}). Last: ${JSON.stringify(lastView)}`)
}

async function clickBotRow(page: Page, namePattern: RegExp): Promise<void> {
  await ensureLeftSidebarVisible(page)
  const row = page.locator('.omx-bots-tree .omx-bot-line > .omx-bot-session', { hasText: namePattern }).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click()
  await page.locator('[data-composer-card] [contenteditable="true"]').first().waitFor({ state: 'visible', timeout: 15_000 })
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
  const sheet = page.locator('.omx-room-drawer-sheet').first()
  if (await sheet.isVisible().catch(() => false)) {
    const sheetClose = sheet.locator('button[aria-label="关闭"], button[aria-label="Close"]').first()
    if (await sheetClose.isVisible().catch(() => false)) {
      await sheetClose.click()
      await sheet.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
      return
    }
  }
  const drawer = page.locator('.omx-room-drawer, .omx-room-drawer-sheet').first()
  if (!(await drawer.isVisible().catch(() => false))) return
  const closeBtn = page.locator(
    'button[aria-label="收起群聊详情"], button[aria-label="Hide group details"]',
  ).first()
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click()
    await drawer.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
  }
}

async function clickTabAvoidingResizeHandle(page: Page, tab: Locator): Promise<void> {
  await tab.waitFor({ state: 'visible', timeout: 10_000 })
  await tab.scrollIntoViewIfNeeded()
  const coords = await tab.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const handle = document.querySelector('[data-side="rightbar"]')
    const hr = handle?.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    if (!hr || cx < hr.left - 1 || cx > hr.right + 1 || cy < hr.top || cy > hr.bottom) {
      return { x: cx, y: cy }
    }
    const rightSpace = r.right - hr.right
    const leftSpace = hr.left - r.left
    const x = rightSpace >= leftSpace
      ? Math.min(r.right - 4, hr.right + rightSpace / 2)
      : Math.max(r.left + 4, hr.left - leftSpace / 2)
    return { x, y: cy }
  })
  await page.mouse.click(coords.x, coords.y)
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

export async function runBotsM4ParityFlow(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  options: BotsM4FlowOptions = {},
): Promise<BotsM4FlowResult> {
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

  // Register M4 deterministic gateway rules (with non-shadowing reviewSystem fallback).
  installM4GatewayFallbacks(gateway)

  const secretRememberFixture = ['sk', '-', 'live', '1234567890abcdef1234567890'].join('')
  const secretReviewFixture = ['sk', '-', 'live', '999988887777666655554444'].join('')

  gateway.addChatRule({
    id: 'm4-memory-review-capture-rule',
    match: req => (
      getSystemText(req).includes('You keep the long-term memory of')
      && req.lastUserText.includes('__M4_REVIEW_CAPTURE__')
    ),
    chunks: [JSON.stringify({
      changes: [
        { op: 'add', scope: 'own', text: 'M4_REVIEWED_PREF: captured by idle review' },
        { op: 'add', scope: 'own', text: `Bad secret ${secretReviewFixture}` },
      ],
    })],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-summary-rule',
    match: req => getSystemText(req).includes('You write the memory summary that a user reads in the memory panel'),
    chunks: ['## Overview\n\nM4 memory summary generated cleanly.\n\n## Details\n\nTeam and scope entries are tracked.'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-ask-bot-rule',
    match: req => (
      getSystemText(req).includes('You keep the memory of one Bot in OmniMux Bots')
      && req.lastUserText.includes('M4_ASK_ADD_PREF')
    ),
    chunks: [JSON.stringify({
      reply: 'M4_ASK_MEMORY_APPLIED: Added pnpm workspace preference.',
      changes: [{ op: 'add', text: 'M4_ASK_FACT_PNPM: prefer pnpm workspace' }],
    })],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-ask-group-rule',
    match: req => (
      getSystemText(req).includes('You keep the memory of one group chat in OmniMux Bots')
      && req.lastUserText.includes('M4_GROUP_ASK_ADD')
    ),
    chunks: [JSON.stringify({
      reply: 'M4_GROUP_ASK_APPLIED: Added group review policy.',
      changes: [{ op: 'add', text: 'M4_GROUP_ASK_FACT: run AC checks on every PR' }],
    })],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-tidy-rule',
    match: req => getSystemText(req).includes('You tidy the long-term memory of '),
    chunks: [JSON.stringify({
      changes: [
        { op: 'move', entry: 1, topic: 'workflow' },
        { op: 'retire', entry: 2, why: 'superseded in M4 tidy test' },
      ],
    })],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-steward-rule',
    match: req => getSystemText(req).includes('You are the context steward of an AI assistant'),
    chunks: ['{"action":"compact","reason":"Summarize part 1 before clean part switch."}'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-checkpoint-rule',
    match: req => getSystemText(req).includes('concise internal checkpoint summary for this conversation'),
    chunks: ['Part 1 checkpoint: completed M4_PART1_TOOL_TURN with call_m4_part1_alpha.'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-handoff-note-rule',
    match: req => getSystemText(req).includes('You are writing a concise internal handoff note for this conversation.'),
    chunks: [
      '## Goals\nVerify part switch and cross-part FTS5 search in part 2.\n\n'
      + '## Progress\nCompleted M4_PART1_TOOL_TURN and checkpoint compaction.\n\n'
      + '## Next step\nRun omnimux_bot_read_own_chat with query, part 1, and call_id.',
    ],
    finishReason: 'stop',
  })

  // Tool-calling rules for omnimux_bot_remember secret + 14-day guard
  gateway.addChatRule({
    id: 'm4-remember-guard-step1',
    match: req => getTurnPromptText(req).includes('M4_REMEMBER_SECRET_AND_READD_TEST') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      { id: 'call_m4_secret', name: 'omnimux_bot_remember', arguments: { text: secretRememberFixture, scope: 'own' } },
      { id: 'call_m4_add_14d', name: 'omnimux_bot_remember', arguments: { text: 'M4_14D_GUARD_TARGET_ENTRY', scope: 'own' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm4-remember-guard-step2',
    match: req => getTurnPromptText(req).includes('M4_REMEMBER_SECRET_AND_READD_TEST') && countToolsAfterLastUser(req) === 2,
    chunks: [],
    toolCalls: [
      { id: 'call_m4_forget_14d', name: 'omnimux_bot_forget', arguments: { entry: 'M4_14D_GUARD_TARGET_ENTRY', scope: 'own' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm4-remember-guard-step3',
    match: req => getTurnPromptText(req).includes('M4_REMEMBER_SECRET_AND_READD_TEST') && countToolsAfterLastUser(req) === 3,
    chunks: [],
    toolCalls: [
      { id: 'call_m4_readd_14d', name: 'omnimux_bot_remember', arguments: { text: 'M4_14D_GUARD_TARGET_ENTRY', scope: 'own' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm4-remember-guard-done',
    match: req => getTurnPromptText(req).includes('M4_REMEMBER_SECRET_AND_READD_TEST') && countToolsAfterLastUser(req) >= 4,
    chunks: ['M4_REMEMBER_GUARD_VERIFIED'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-review-capture-chat-reply',
    match: req => getTurnPromptText(req).includes('__M4_REVIEW_CAPTURE__') && !getSystemText(req).includes('You keep the long-term memory of'),
    chunks: ['M4_REVIEW_CHAT_OK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-recall-turn1',
    match: req => getTurnPromptText(req).includes('星云配额甲'),
    chunks: ['M4_RECALL_TURN1_OK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm4-recall-turn2',
    match: req => getTurnPromptText(req).includes('M4_RECALL_OFF_PROBE'),
    chunks: ['M4_RECALL_TURN2_OK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm4-recall-turn3',
    match: req => getTurnPromptText(req).includes('M4_RECALL_ON_PROBE'),
    chunks: ['M4_RECALL_TURN3_OK'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-part1-tool-call',
    match: req => getTurnPromptText(req).includes('M4_PART1_TOOL_TURN') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      { id: 'call_m4_part1_alpha', name: 'omnimux_bot_recall', arguments: { query: 'M4_TEAM_SHARED_RULE' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm4-part1-tool-done',
    match: req => getTurnPromptText(req).includes('M4_PART1_TOOL_TURN') && countToolsAfterLastUser(req) >= 1,
    chunks: ['M4_PART1_DONE'],
    finishReason: 'stop',
  })

  gateway.addChatRule({
    id: 'm4-part1-heavy-usage',
    match: req => getTurnPromptText(req).includes('M4_PART1_TRIGGER_SWITCH'),
    chunks: ['M4_PART1_HEAVY_REPLY'],
    finishReason: 'stop',
    usage: { prompt_tokens: 850_000, completion_tokens: 10_000, total_tokens: 860_000 },
  })

  gateway.addChatRule({
    id: 'm4-part2-fts5-call',
    match: req => getTurnPromptText(req).includes('M4_PART2_FTS5_RECALL') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      { id: 'call_m4_read_query', name: 'omnimux_bot_read_own_chat', arguments: { query: 'M4_PART1_TOOL_TURN' } },
      { id: 'call_m4_read_part', name: 'omnimux_bot_read_own_chat', arguments: { part: 1 } },
      { id: 'call_m4_read_callid', name: 'omnimux_bot_read_own_chat', arguments: { call_id: 'call_m4_part1_alpha' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm4-part2-fts5-done',
    match: req => getTurnPromptText(req).includes('M4_PART2_FTS5_RECALL') && countToolsAfterLastUser(req) >= 3,
    chunks: ['M4_PART2_FTS5_DONE'],
    finishReason: 'stop',
  })

  await inspectOverlayAndLayout(session.page, false, { width: 1440, height: 900 })
  await closeGroupDrawerIfOpen(session.page)

  const initialSnap = await fetchBotsM4Snapshot(session.page)
  const mainBotId = initialSnap.mainBotIds[0] ?? ''
  const mainBot = initialSnap.bots.find(b => b.id === mainBotId)
  assert.ok(mainBot, 'M4 flow requires an existing Main Bot')

  // ── Step Group A: BotInspector 3-Scope Memory CRUD, Layer, Pin, Portaled MoveMenu, 2-Click Forget, Summary+Stale, Ask, History 2-Click Undo ──
  await clickBotRow(session.page, new RegExp(`^${mainBot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'))
  const inspector = await ensureBotInspectorOpen(session.page)
  const memoryTabBtn = inspector.locator('[role="tab"]', { hasText: /^(?:记忆|Memory)$/u }).first()
  await memoryTabBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await memoryTabBtn.click()

  const memPanel = inspector.locator('.omx-mem-panel').first()
  await memPanel.waitFor({ state: 'visible', timeout: 10_000 })

  // Verify 4 sub-tabs
  for (const label of [/^(?:摘要|Summary)$/u, /^(?:条目|Entries)(?:\s*\d+)?$/u, /^(?:变更|History)$/u, /^(?:配置|Config)$/u]) {
    await memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: label }).first().waitFor({ state: 'visible', timeout: 8_000 })
  }

  // Switch to Entries
  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
  const addInput = memPanel.locator('.omx-mem-add-form input[aria-label="输入一条待保存的记忆…"], .omx-mem-add-form input[aria-label="Enter a memory entry to save…"]').first()
  const saveEntryBtn = memPanel.locator('.omx-mem-add-form button[type="submit"]').first()

  await addInput.fill('M4_OWN_CORE_RULE: prefer concise bullet logs')
  await saveEntryBtn.click()
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_OWN_CORE_RULE: prefer concise bullet logs' }).first().waitFor({ state: 'visible', timeout: 10_000 })

  // Switch scope picker to team and add team entry
  const scopeTrigger = memPanel.locator('.omx-mem-scope-picker button[aria-label="写入范围"], .omx-mem-scope-picker button[aria-label="Target scope"]').first()
  await selectDropdownOption(session.page, scopeTrigger, /^(?:团队共享|Team memory)$/u)
  await addInput.fill('M4_TEAM_SHARED_RULE: ship vertical PRs')
  await saveEntryBtn.click()
  const teamRow = memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TEAM_SHARED_RULE: ship vertical PRs' }).first()
  await teamRow.waitFor({ state: 'visible', timeout: 10_000 })

  // Toggle team layer Every chat <-> On demand <-> Every chat
  const layerBtn = teamRow.locator('.omx-mem-entry-actions button', { hasText: /^(?:常驻加载|Every chat)$/u }).first()
  await layerBtn.waitFor({ state: 'visible', timeout: 8_000 })
  await layerBtn.click()
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TEAM_SHARED_RULE: ship vertical PRs' })
    .locator('.omx-mem-entry-actions button', { hasText: /^(?:按需加载|On demand)$/u })
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TEAM_SHARED_RULE: ship vertical PRs' })
    .locator('.omx-mem-entry-actions button', { hasText: /^(?:按需加载|On demand)$/u })
    .first()
    .click()
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TEAM_SHARED_RULE: ship vertical PRs' })
    .locator('.omx-mem-entry-actions button', { hasText: /^(?:常驻加载|Every chat)$/u })
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })

  // Edit own entry
  const ownRow = memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_OWN_CORE_RULE: prefer concise bullet logs' }).first()
  await ownRow.locator('button[aria-label="编辑条目"], button[aria-label="Edit entry"]').first().click()
  const editForm = memPanel.locator('.omx-mem-edit-form').first()
  await editForm.waitFor({ state: 'visible', timeout: 8_000 })
  await editForm.locator('input').first().fill('M4_OWN_CORE_RULE_EDITED: prefer crisp logs')
  await editForm.locator('button[type="submit"]').first().click()
  const editedRow = memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_OWN_CORE_RULE_EDITED: prefer crisp logs' }).first()
  await editedRow.waitFor({ state: 'visible', timeout: 10_000 })

  // Pin edited own entry
  await editedRow.locator('button[aria-label="置顶条目"], button[aria-label="Pin entry"]').first().click()
  await editedRow.locator('button[aria-label="取消置顶"], button[aria-label="Unpin entry"]').first().waitFor({ state: 'visible', timeout: 10_000 })

  // Switch scope picker back to own, add M4_MOVE_ME_ENTRY, open portaled MoveMenu, move to team
  await selectDropdownOption(session.page, scopeTrigger, new RegExp(`^${mainBot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'))
  await addInput.fill('M4_MOVE_ME_ENTRY: move to team')
  await saveEntryBtn.click()
  const moveRow = memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_MOVE_ME_ENTRY: move to team' }).first()
  await moveRow.waitFor({ state: 'visible', timeout: 10_000 })
  await moveRow.locator('button[aria-label="移动至"], button[aria-label="Move to"]').first().click()
  const moveMenu = session.page.locator('body > .omx-mem-move-menu[role="menu"]').first()
  await moveMenu.waitFor({ state: 'visible', timeout: 8_000 })
  await moveMenu.locator('button[role="menuitem"]', { hasText: /^(?:团队共享|Team memory)$/u }).first().click()
  await moveMenu.waitFor({ state: 'hidden', timeout: 8_000 })

  // Verify Summary generation + [data-stale] + Regenerate
  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:摘要|Summary)$/u }).first())
  await memPanel.locator('.omx-mem-summary-body').waitFor({ state: 'visible', timeout: 20_000 })
  await assert.doesNotReject(async () => {
    const text = await memPanel.locator('.omx-mem-summary-body').innerText()
    assert.ok(text.includes('M4 memory summary generated cleanly.'), `Unexpected summary body: ${text}`)
  })

  // Add another entry via Entries to force stale summary, then Regenerate
  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
  await addInput.fill('M4_STALE_CHECK_ENTRY: triggers stale badge')
  await saveEntryBtn.click()
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_STALE_CHECK_ENTRY: triggers stale badge' }).first().waitFor({ state: 'visible', timeout: 10_000 })
  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:摘要|Summary)$/u }).first())
  const staleCard = memPanel.locator('.omx-mem-summary-card[data-stale="true"]').first()
  await staleCard.waitFor({ state: 'visible', timeout: 10_000 })
  await staleCard.locator('button', { hasText: /^(?:重新生成|Regenerate)$/u }).first().click()
  await session.page.waitForFunction(
    () => {
      const card = document.querySelector('.omx-bot-inspector .omx-mem-summary-card')
      return card !== null && !card.hasAttribute('data-stale')
    },
    undefined,
    { timeout: 20_000 },
  )

  // Ask bar
  const askInput = memPanel.locator('.omx-mem-ask-form input').first()
  await askInput.fill('M4_ASK_ADD_PREF: add pnpm workspace rule')
  await memPanel.locator('.omx-mem-ask-form button[type="submit"]').first().click()
  await memPanel.locator('.omx-mem-ask-card .omx-mem-ask-reply').waitFor({ state: 'visible', timeout: 15_000 })
  await memPanel.locator('.omx-mem-ask-card .omx-mem-ask-changes li[data-ok="1"]').first().waitFor({ state: 'visible', timeout: 10_000 })

  // 2-click Forget + History 2-click Undo
  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_ASK_FACT_PNPM: prefer pnpm workspace' }).first().waitFor({ state: 'visible', timeout: 10_000 })
  await addInput.fill('M4_TEMP_UNDO_ENTRY: reversible fact')
  await saveEntryBtn.click()
  const undoTargetRow = memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TEMP_UNDO_ENTRY: reversible fact' }).first()
  await undoTargetRow.waitFor({ state: 'visible', timeout: 10_000 })
  await undoTargetRow.locator('button[aria-label="移除条目"], button[aria-label="Remove entry"]').first().click()
  await undoTargetRow.locator('button', { hasText: /^(?:确认移除|Confirm remove)$/u }).first().click()
  await undoTargetRow.waitFor({ state: 'hidden', timeout: 10_000 })

  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:变更|History)$/u }).first())
  const histRow = memPanel
    .locator('.omx-mem-history-row', { hasText: 'M4_TEMP_UNDO_ENTRY: reversible fact' })
    .filter({ hasText: /(?:移除|Removed)/u })
    .first()
  await histRow.waitFor({ state: 'visible', timeout: 10_000 })
  await histRow.locator('button', { hasText: /^(?:撤销|Undo)$/u }).first().click()
  await histRow.locator('button', { hasText: /^(?:确认撤销|Confirm undo)$/u }).first().click()
  await histRow.locator('*', { hasText: /^(?:已撤销|Undone)$/u }).first().waitFor({ state: 'visible', timeout: 10_000 })

  await clickTabAvoidingResizeHandle(session.page, memPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
  await memPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TEMP_UNDO_ENTRY: reversible fact' }).first().waitFor({ state: 'visible', timeout: 10_000 })
  await assertNoMiddleDotsInContainers(session.page, '.omx-bot-inspector .omx-mem-panel')

  await recordStep(
    'AC-8',
    'memory-panel-crud-undo',
    'Exercise BotInspector MemoryPanel 3-scope CRUD, team layer toggle, pin, portaled move, summary/stale, ask bar, 2-click forget & history undo',
    'All MemoryPanel subtabs, team layer, portaled MoveMenu, stale summary regen, ask bar, and 2-click undo verified',
  )

  // ── Step Group B1: GroupDrawer 4th Tab (Group Memory) ──
  const m4GroupDir = join(session.sandbox.tmpDir, 'm4-group-workdir')
  mkdirSync(m4GroupDir, { recursive: true })
  let snapNow = await fetchBotsM4Snapshot(session.page)
  const directorBot = snapNow.bots.find(b => b.name === '视觉导演') ?? snapNow.bots.find(b => b.id !== mainBotId)
  assert.ok(directorBot, 'M4 flow requires at least 2 Bots to form a group')
  let m4Group = (snapNow.rooms ?? []).find(r => r.name === 'M4记忆群')
  if (!m4Group) {
    await postMemorySubroute(session.page, 'groups', {
      name: 'M4记忆群',
      members: [mainBotId, directorBot.id],
      admin: mainBotId,
      mode: 'admin',
      workDir: m4GroupDir,
    })
    snapNow = await waitForM4Snapshot(
      session.page,
      s => Boolean((s.rooms ?? []).find(r => r.name === 'M4记忆群')),
      'M4记忆群 created',
    )
    m4Group = snapNow.rooms!.find(r => r.name === 'M4记忆群')!
  }
  const groupRoomId = m4Group.id

  await clickGroupRow(session.page, /^M4记忆群/u)
  const groupDrawer = await ensureGroupDrawerOpen(session.page)
  await groupDrawer.locator('[role="tab"]', { hasText: /^(?:群记忆|Memory)$/u }).first().click()
  const grpMemPanel = groupDrawer.locator('.omx-mem-panel').first()
  await grpMemPanel.waitFor({ state: 'visible', timeout: 10_000 })

  await clickTabAvoidingResizeHandle(session.page, grpMemPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
  const grpAddInput = grpMemPanel.locator('.omx-mem-add-form input[aria-label="输入一条待保存的记忆…"], .omx-mem-add-form input[aria-label="Enter a memory entry to save…"]').first()
  await grpAddInput.fill('M4_GROUP_RULE: verify memory panel in group drawer')
  await grpMemPanel.locator('.omx-mem-add-form button[type="submit"]').first().click()
  await grpMemPanel.locator('.omx-mem-entry-row', { hasText: 'M4_GROUP_RULE: verify memory panel in group drawer' }).first().waitFor({ state: 'visible', timeout: 10_000 })

  await grpMemPanel.locator('.omx-mem-ask-form input').first().fill('M4_GROUP_ASK_ADD: track PR gates')
  await grpMemPanel.locator('.omx-mem-ask-form button[type="submit"]').first().click()
  await grpMemPanel.locator('.omx-mem-ask-card .omx-mem-ask-reply').waitFor({ state: 'visible', timeout: 15_000 })
  await grpMemPanel.locator('.omx-mem-entry-row', { hasText: 'M4_GROUP_ASK_FACT: run AC checks on every PR' }).first().waitFor({ state: 'visible', timeout: 10_000 })

  await clickTabAvoidingResizeHandle(session.page, grpMemPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:摘要|Summary)$/u }).first())
  await grpMemPanel.locator('.omx-mem-summary-body').waitFor({ state: 'visible', timeout: 20_000 })
  await assertNoMiddleDotsInContainers(session.page, '.omx-room-drawer .omx-mem-panel')

  await recordStep(
    'AC-8',
    'group-drawer-memory',
    'Open GroupDrawer 4th tab (群记忆/Memory), add group memory, run Ask update, and verify Summary',
    'Group MemoryPanel renders cleanly in GroupDrawer with working entry creation, Ask bar, and Summary',
  )
  await closeGroupDrawerIfOpen(session.page)

  // ── Step Group B2 & B3: secret/14d guard + idle memoryReview + 8-entry Tidy/Undo (fullParity; unit-tested in memory.test.js) ──
  if (fullParity) {
    await clickBotRow(session.page, new RegExp(`^${mainBot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'))
    await sendComposerPrompt(session.page, 'M4_REMEMBER_SECRET_AND_READD_TEST')
    await waitForResponseText(session.page, 'M4_REMEMBER_GUARD_VERIFIED', 30_000)

    const guardReqs = gateway.getChatRequests().filter(r => getTurnPromptText(r).includes('M4_REMEMBER_SECRET_AND_READD_TEST'))
    const lastGuardReq = guardReqs.at(-1)
    assert.ok(lastGuardReq, 'Expected recorded chat requests for M4_REMEMBER_SECRET_AND_READD_TEST')
    const guardToolText = getToolResultsAfterLastUser(lastGuardReq)
    assert.ok(
      guardToolText.includes('memory/refused') || guardToolText.includes('key, token, password'),
      `Expected secret refusal in tool result, got: ${guardToolText}`,
    )
    assert.ok(
      guardToolText.includes('memory/recent-removal') || guardToolText.includes('14 days') || guardToolText.includes('removed'),
      `Expected 14-day recent-removal refusal in tool result, got: ${guardToolText}`,
    )
    const mainMemAfterGuard = await fetchMemoryView(pageOrThrow(session), { botId: mainBotId })
    assert.equal(
      mainMemAfterGuard.entries.some(e => e.text.includes(secretRememberFixture)),
      false,
      'Secret string must never be saved to memory',
    )

    // Idle memoryReview capture (2s debounce -> adds valid entry, drops secret)
    await sendComposerPrompt(session.page, '__M4_REVIEW_CAPTURE__ remember nightly release rule')
    await waitForResponseText(session.page, 'M4_REVIEW_CHAT_OK', 25_000)
    const reviewedView = await waitForMemoryView(
      session.page,
      { botId: mainBotId },
      v => v.entries.some(e => e.text.includes('M4_REVIEWED_PREF: captured by idle review')),
      'idle memoryReview adds M4_REVIEWED_PREF',
      20_000,
    ).catch((cause: unknown) => {
      const requests = gateway.getChatRequests()
      const isReviewMessage = (message: RecordedChatMessage) => extractMessageText(message.content).includes('You keep the long-term memory of')
      const reviews = requests.filter(req => req.messages.some(isReviewMessage))
      const captures = reviews.filter(req => req.lastUserText.includes('__M4_REVIEW_CAPTURE__'))
      const roles = [...new Set(reviews.flatMap(req => req.messages.filter(isReviewMessage).map(message => message.role)))]
      const reports = { reviews: reviews.length, captures: captures.length, roles }
      throw new Error(`Expected an idle memory capture. Gateway evidence: ${JSON.stringify(reports)}.`, { cause })
    })
    assert.equal(
      reviewedView.entries.some(e => e.text.includes(secretReviewFixture)),
      false,
      'Idle memoryReview must refuse secret entry even when returned by model',
    )

    // ── Step Group B3: Tidy now (>= 8 unpinned entries) + TidyNote + Undo batch ──
    const tidyDir = join(session.sandbox.tmpDir, 'm4-tidy-workdir')
    mkdirSync(tidyDir, { recursive: true })
    await callBotsPost(session.page, {
      action: 'createBot',
      requestId: 'm4-tidy-bot-1',
      name: 'M4整理Bot',
      role: '整理验证',
      workDir: tidyDir,
    })
    const snapTidy = await waitForM4Snapshot(
      session.page,
      s => s.bots.some(b => b.name === 'M4整理Bot'),
      'M4整理Bot created',
    )
    const tidyBot = snapTidy.bots.find(b => b.name === 'M4整理Bot')!
    for (let idx = 1; idx <= 10; idx += 1) {
      const label = String(idx).padStart(2, '0')
      await postMemorySubroute(session.page, 'memory/add', {
        botId: tidyBot.id,
        scope: 'own',
        text: `M4_TIDY_ITEM_${label}: daily workflow note number ${label}`,
      })
    }

    await clickBotRow(session.page, /^M4整理Bot/u)
    const tidyInspector = await ensureBotInspectorOpen(session.page)
    await tidyInspector.locator('[role="tab"]', { hasText: /^(?:记忆|Memory)$/u }).first().click()
    const tidyPanel = tidyInspector.locator('.omx-mem-panel').first()
    await clickTabAvoidingResizeHandle(session.page, tidyPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
    await tidyPanel.locator('.omx-mem-entry-row', { hasText: 'M4_TIDY_ITEM_10' }).first().waitFor({ state: 'visible', timeout: 10_000 })

    const tidyNowBtn = tidyPanel.locator('.omx-mem-toolbar button', { hasText: /^(?:立即整理|Tidy now)$/u }).first()
    await tidyNowBtn.click()
    const tidyCard = tidyPanel.locator('.omx-mem-tidy-card').first()
    await tidyCard.waitFor({ state: 'visible', timeout: 20_000 })
    const tidyDetails = tidyCard.locator('details.omx-mem-tidy-details').first()
    await tidyDetails.locator('summary').first().click()
    await tidyDetails.locator('ul.omx-mem-tidy-list li').first().waitFor({ state: 'visible', timeout: 8_000 })
    const tidyText = await tidyCard.innerText()
    assert.ok(tidyText.includes('[[workflow]]'), `Expected [[workflow]] move item in TidyNote, got: ${tidyText}`)

    await recordStep(
      'AC-8',
      'memory-tidy-details',
      'Run Tidy now on >= 10 entries in M4整理Bot and expand TidyNote details',
      'TidyNote card displays moved/retired badges and expanded [[workflow]] change details',
    )

    await tidyCard.locator('button', { hasText: /^(?:整批撤销|Undo batch)$/u }).first().click()
    await tidyCard.waitFor({ state: 'hidden', timeout: 15_000 })
    const postUndoTidyView = await fetchMemoryView(session.page, { botId: tidyBot.id })
    for (let idx = 1; idx <= 10; idx += 1) {
      const label = String(idx).padStart(2, '0')
      assert.ok(
        postUndoTidyView.entries.some(e => e.text.includes(`M4_TIDY_ITEM_${label}`)),
        `Entry M4_TIDY_ITEM_${label} missing after Undo batch`,
      )
    }

    await clickTabAvoidingResizeHandle(session.page, tidyPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:配置|Config)$/u }).first())
    const botLimitInput = tidyPanel.locator('.omx-mem-config-form input[type="number"]').first()
    await botLimitInput.fill('80000')
    await tidyPanel.locator('.omx-mem-config-form button[type="submit"]').first().click()
  } else {
    await postMemorySubroute(session.page, 'memory/config', { limits: { bot: 80_000 } })
  }

  // ── Step Group C: Config limit 80000 + WINDOW_SHARE=0.02 cap + 4-layer agent/pre-step BM25 recall (+ toggle in fullParity) ──
  await waitForM4Snapshot(
    session.page,
    s => s.prefs?.memoryLimits?.bot === 80_000,
    'memoryLimits.bot updated to 80000',
  )

  const recallDir = join(session.sandbox.tmpDir, 'm4-recall-workdir')
  mkdirSync(recallDir, { recursive: true })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm4-recall-bot-1',
    name: 'M4召回Bot',
    role: '召回测试',
    workDir: recallDir,
  })
  const snapRecall = await waitForM4Snapshot(
    session.page,
    s => s.bots.some(b => b.name === 'M4召回Bot'),
    'M4召回Bot created',
  )
  const recallBot = snapRecall.bots.find(b => b.name === 'M4召回Bot')!
  const cjkFiller = '记忆容量测试文本甲乙丙丁戊己庚辛壬癸'.repeat(16) // 256 CJK chars
  await postMemorySubroute(session.page, 'memory/add', {
    botId: recallBot.id,
    scope: 'own',
    text: `星云配额甲 ${cjkFiller}`,
  })
  await postMemorySubroute(session.page, 'memory/add', {
    botId: recallBot.id,
    scope: 'own',
    text: `天穹审计乙 ${cjkFiller}`,
  })
  for (let i = 3; i <= 70; i += 1) {
    await postMemorySubroute(session.page, 'memory/add', {
      botId: recallBot.id,
      scope: 'own',
      text: `常驻占位条目编号${String(i).padStart(2, '0')} ${cjkFiller}`,
    })
  }

  await clickBotRow(session.page, /^M4召回Bot/u)
  await sendComposerPrompt(session.page, '请确认星云配额甲')
  await waitForResponseText(session.page, 'M4_RECALL_TURN1_OK', 30_000)

  const recallReq1 = gateway.getChatRequests().findLast(r => getTurnPromptText(r).includes('星云配额甲'))
  assert.ok(recallReq1, 'Expected recorded request for recall turn 1')
  const recallUserTexts1 = getAllUserText(recallReq1)
  assert.ok(
    recallUserTexts1.includes(OMITTED_ENTRIES_MARKER),
    `Expected WINDOW_SHARE=0.02 truncation marker "${OMITTED_ENTRIES_MARKER}" in pre-step messages`,
  )
  assert.ok(
    recallUserTexts1.includes(RECALL_HEADING) && recallUserTexts1.includes('星云配额甲'),
    'Expected BM25 auto-recall (## Possibly relevant memory) for omitted oldest entry 星云配额甲',
  )

  // Toggle autoRecall OFF -> ON (fullParity; unit-tested in memory.test.js)
  if (fullParity) {
    const recallInspector = await ensureBotInspectorOpen(session.page)
    await recallInspector.locator('[role="tab"]', { hasText: /^(?:记忆|Memory)$/u }).first().click()
    const recallPanel = recallInspector.locator('.omx-mem-panel').first()
    await clickTabAvoidingResizeHandle(session.page, recallPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:配置|Config)$/u }).first())
    const autoRecallSwitch = recallPanel.locator('[role="switch"]').first()
    await autoRecallSwitch.waitFor({ state: 'visible', timeout: 8_000 })
    await autoRecallSwitch.click()
    await waitForM4Snapshot(session.page, s => s.prefs?.memoryAutoRecall === false, 'memoryAutoRecall toggled false')

    await sendComposerPrompt(session.page, 'M4_RECALL_OFF_PROBE 天穹审计乙')
    await waitForResponseText(session.page, 'M4_RECALL_TURN2_OK', 25_000)
    const recallReq2 = gateway.getChatRequests().findLast(r => getTurnPromptText(r).includes('M4_RECALL_OFF_PROBE'))
    assert.ok(recallReq2, 'Expected recorded request for recall turn 2')
    const recallTurn2Delta = recallReq2.messages
      .slice(recallReq1.messages.length)
      .filter(m => m.role === 'user')
      .map(m => extractMessageText(m.content))
      .join('\n')
    assert.equal(
      recallTurn2Delta.includes(RECALL_HEADING),
      false,
      'Auto-recall must not inject ## Possibly relevant memory when memoryAutoRecall=false',
    )

    // Toggle autoRecall back ON -> send probe for 天穹审计乙 -> assert ## Possibly relevant memory injected
    await autoRecallSwitch.click()
    await waitForM4Snapshot(session.page, s => s.prefs?.memoryAutoRecall !== false, 'memoryAutoRecall toggled true')
    await sendComposerPrompt(session.page, 'M4_RECALL_ON_PROBE 天穹审计乙')
    await waitForResponseText(session.page, 'M4_RECALL_TURN3_OK', 25_000)
    const recallReq3 = gateway.getChatRequests().findLast(r => getTurnPromptText(r).includes('M4_RECALL_ON_PROBE'))
    assert.ok(recallReq3, 'Expected recorded request for recall turn 3')
    const recallTurn3Delta = recallReq3.messages
      .slice(recallReq2.messages.length)
      .filter(m => m.role === 'user')
      .map(m => extractMessageText(m.content))
      .join('\n')
    assert.ok(
      recallTurn3Delta.includes(RECALL_HEADING) && recallTurn3Delta.includes('天穹审计乙'),
      'Expected BM25 auto-recall after re-enabling memoryAutoRecall',
    )

    await recordStep(
      'AC-8',
      'prestep-4layer-recall-cap',
      'Verify Config limit 80000, WINDOW_SHARE=0.02 snapshot cap, BM25 auto-recall, and autoRecall toggle',
      'agent/pre-step enforced 2% window cap marker, injected BM25 recall on enabled turns, and suppressed recall when toggled off',
    )
  }

  // ── Step Group D: [Checkpoint 1] + [Handoff] Zero-LLM Confirmation + FTS5 omnimux_bot_read_own_chat ──
  const segDir = join(session.sandbox.tmpDir, 'm4-segment-workdir')
  mkdirSync(segDir, { recursive: true })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm4-segment-bot-1',
    name: 'M4分段Bot',
    role: '分段检索验证',
    workDir: segDir,
  })
  const snapSeg0 = await waitForM4Snapshot(
    session.page,
    s => s.bots.some(b => b.name === 'M4分段Bot'),
    'M4分段Bot created',
  )
  const segBot = snapSeg0.bots.find(b => b.name === 'M4分段Bot')!
  const part1SessionId = segBot.sessionId

  await clickBotRow(session.page, /^M4分段Bot/u)
  await sendComposerPrompt(session.page, 'M4_PART1_TOOL_TURN')
  await waitForResponseText(session.page, 'M4_PART1_DONE', 30_000)

  const preSwitchGatewayCount = gateway.getChatRequests().length
  await sendComposerPrompt(session.page, 'M4_PART1_TRIGGER_SWITCH')
  await waitForResponseText(session.page, 'M4_PART1_HEAVY_REPLY', 30_000)

  // Wait for checkContext -> compactNow ([Checkpoint 1]) -> startSwitch (Part 2) + zero-LLM HANDOFF_ACK
  let snapAfterSwitch: BotsM4Snapshot
  try {
    snapAfterSwitch = await waitForM4Snapshot(
      session.page,
      s => {
        const b = s.bots.find(item => item.id === segBot.id)
        return Boolean(b && (b.segments?.length ?? 0) >= 1 && b.sessionId !== part1SessionId)
      },
      'M4分段Bot switched to Part 2 via checkContext',
      40_000,
    )
  } catch (err) {
    const reqDiag = gateway.getChatRequests().slice(preSwitchGatewayCount).map(r => ({
      sys: getSystemText(r).slice(0, 120),
      user: r.lastUserText.slice(0, 120),
    }))
    const curSnap = await fetchBotsM4Snapshot(session.page).catch(() => null)
    const curBot = curSnap?.bots.find(item => item.id === segBot.id)
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}\npostSwitchReqs=${JSON.stringify(reqDiag)}\nsegBot=${JSON.stringify(curBot)}`,
    )
  }
  const switchedBot = snapAfterSwitch.bots.find(b => b.id === segBot.id)!
  assert.ok((switchedBot.segments?.length ?? 0) >= 1, 'Expected Part 1 recorded in bot.segments')

  // Open Part 2 session in UI and verify zero-LLM HANDOFF_ACK
  await clickBotRow(session.page, /^M4分段Bot/u)
  await waitForResponseText(session.page, HANDOFF_ACK, 25_000)

  const segmentInspector = await ensureBotInspectorOpen(session.page, 'M4分段Bot')
  await assertBotInspectorTabs(segmentInspector, true)
  const segmentsTab = segmentInspector.getByRole('tab', { name: /^(?:分段|Parts)\s*2$/u })
  await segmentsTab.click()
  const segmentsPanel = segmentInspector.getByRole('tabpanel', { name: /^(?:分段|Parts)$/u })
  await segmentsPanel.getByRole('button', { name: /^(?:第 1 段|Part 1)$/u }).waitFor({ state: 'visible', timeout: 10_000 })
  const activePart = segmentsPanel.getByRole('button', { name: /^(?:第 2 段|Part 2)$/u })
  await activePart.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await activePart.getAttribute('aria-current'), 'page', 'Part 2 must be marked as the current conversation')

  const postSwitchReqs = gateway.getChatRequests().slice(preSwitchGatewayCount)
  assert.ok(
    postSwitchReqs.some(r => getSystemText(r).includes('You are the context steward')),
    'Expected context steward auxiliary call before switch',
  )
  assert.ok(
    postSwitchReqs.some(r => getSystemText(r).includes('concise internal checkpoint summary')),
    'Expected checkpoint summary auxiliary call',
  )
  assert.ok(
    postSwitchReqs.some(r => getSystemText(r).includes('concise internal handoff note')),
    'Expected handoff note auxiliary call',
  )
  const offendingHandoffReqs = postSwitchReqs.filter((r) => {
    const sys = getSystemText(r)
    if (
      sys.includes('You keep the long-term memory of')
      || sys.includes('concise internal checkpoint summary')
      || sys.includes('concise internal handoff note')
      || sys.includes('You are the context steward')
    ) {
      return false
    }
    return r.lastUserText.includes('[Handoff')
  })
  assert.equal(
    offendingHandoffReqs.length,
    0,
    `Zero-LLM interceptor must handle [Handoff] without sending it to ScriptedGateway; saw=${JSON.stringify(offendingHandoffReqs.map(r => ({ sys: getSystemText(r).slice(0, 140), user: r.lastUserText.slice(0, 140) })))}`,
  )

  await recordStep(
    'AC-8',
    'part-switch-zero-llm-handoff',
    'Trigger the checkpoint and part switch, verify zero-LLM HANDOFF_ACK, then open the Parts tab',
    `Part 1 archived (${switchedBot.segments!.length} segment), Part 2 shows "${HANDOFF_ACK}" with 0 gateway LLM calls for [Handoff], and the Parts tab lists both parts with Part 2 current`,
  )

  // Part 2 FTS5 omnimux_bot_read_own_chat (query, part: 1, call_id)
  await sendComposerPrompt(session.page, 'M4_PART2_FTS5_RECALL')
  await waitForResponseText(session.page, 'M4_PART2_FTS5_DONE', 30_000)

  const ftsReq = gateway.getChatRequests().findLast(r => getTurnPromptText(r).includes('M4_PART2_FTS5_RECALL') && countToolsAfterLastUser(r) >= 3)
  assert.ok(ftsReq, 'Expected follow-up gateway request containing 3 omnimux_bot_read_own_chat tool results')
  const ftsToolOut = getToolResultsAfterLastUser(ftsReq)
  assert.ok(ftsToolOut.includes('part 1 #') && ftsToolOut.includes('M4_PART1_TOOL_TURN'), `Expected Part 1 FTS5 query hit in: ${ftsToolOut}`)
  assert.ok(ftsToolOut.includes('Completed M4_PART1_TOOL_TURN and checkpoint compaction.'), `Expected Part 1 handoff note in: ${ftsToolOut}`)
  assert.ok(ftsToolOut.includes('call_m4_part1_alpha') && ftsToolOut.includes('M4_TEAM_SHARED_RULE'), `Expected call_id output recall in: ${ftsToolOut}`)

  await recordStep(
    'AC-8',
    'fts5-read-own-chat',
    'Invoke omnimux_bot_read_own_chat in Part 2 with query, part: 1, and call_id',
    'FTS5 chat-index returned Part 1 message match, Part 1 handoff note, and call_m4_part1_alpha tool output',
  )

  // ── Step Group E: Dual Themes 1440x900 + Portaled MoveMenu + 390x844 Narrow Drawer (fullParity; covered by M1 smoke + group-chat-ui.e2e.test.js) ──
  if (fullParity) {
    await clickBotRow(session.page, new RegExp(`^${mainBot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'))
    const dualInspector = await ensureBotInspectorOpen(session.page)
    await dualInspector.locator('[role="tab"]', { hasText: /^(?:记忆|Memory)$/u }).first().click()
    const dualPanel = dualInspector.locator('.omx-mem-panel').first()
    await clickTabAvoidingResizeHandle(session.page, dualPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())

    const iconScope = '.omx-bot-inspector .omx-mem-panel, .omx-room-drawer .omx-mem-panel, .omx-room-drawer-sheet .omx-mem-panel'
    for (const theme of ['light', 'dark'] as const) {
      const isDark = theme === 'dark'
      await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })
      const moveBtn = dualPanel.locator('.omx-mem-entry-row button[aria-label="移动至"], .omx-mem-entry-row button[aria-label="Move to"]').first()
      await moveBtn.click()
      const pop = session.page.locator('body > .omx-mem-move-menu[role="menu"]').first()
      await pop.waitFor({ state: 'visible', timeout: 8_000 })
      const geom = await pop.evaluate(el => {
        const r = el.getBoundingClientRect()
        return {
          parentTag: el.parentElement?.tagName ?? '',
          left: r.left,
          right: r.right,
          bottom: r.bottom,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          bg: getComputedStyle(el).backgroundColor,
        }
      })
      assert.equal(geom.parentTag, 'BODY')
      assert.ok(geom.left >= 0 && geom.right <= geom.innerWidth && geom.bottom <= geom.innerHeight)
      assert.notEqual(geom.bg, 'rgba(0, 0, 0, 0)')
      assert.notEqual(geom.bg, 'transparent')
      await assertIconSpriteHealthy(session.page, '.omx-bot-inspector .omx-mem-panel')

      await recordStep(
        'AC-8',
        `memory-overlay-${theme}-1440`,
        `Inspect BotInspector MemoryPanel & portaled MoveMenu at 1440x900 (${theme} theme)`,
        `Opaque MoveMenu (${geom.bg}) in body, ICON_SYMBOLS healthy, 0 overflow`,
      )
      await session.page.keyboard.press('Escape')
      await pop.waitFor({ state: 'hidden', timeout: 5_000 })
    }

    // 390x844 narrow GroupDrawer Memory tab + portaled MoveMenu (dark theme)
    await clickGroupRow(session.page, /^M4记忆群/u)
    await inspectOverlayAndLayout(session.page, true, { width: 390, height: 844 })
    if (await session.page.locator('.omx-bots-tree').isVisible().catch(() => false)) {
      const toggleSidebar = session.page.locator('[data-omnimux-sidebar-toggle-topbar="1"]').first()
      if (await toggleSidebar.isVisible().catch(() => false)) {
        await toggleSidebar.click()
      }
    }
    await session.page.waitForTimeout(200)

    const narrowDrawer = await ensureGroupDrawerOpen(session.page)
    await narrowDrawer.locator('[role="tab"]', { hasText: /^(?:群记忆|Memory)$/u }).first().click()
    const narrowMemPanel = narrowDrawer.locator('.omx-mem-panel').first()
    await clickTabAvoidingResizeHandle(session.page, narrowMemPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
    const narrowMoveBtn = narrowMemPanel.locator('.omx-mem-entry-row button[aria-label="移动至"], .omx-mem-entry-row button[aria-label="Move to"]').first()
    await narrowMoveBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await narrowMoveBtn.click()
    const narrowPop = session.page.locator('body > .omx-mem-move-menu[role="menu"]').first()
    await narrowPop.waitFor({ state: 'visible', timeout: 8_000 })
    const narrowGeom = await narrowPop.evaluate(el => {
      const r = el.getBoundingClientRect()
      const sheet = document.querySelector('.omx-room-drawer-sheet')
      const sr = sheet?.getBoundingClientRect()
      return {
        left: r.left,
        right: r.right,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        sheetLeft: sr?.left ?? -1,
        sheetRight: sr?.right ?? 9999,
        sheetScrollWidth: sheet instanceof HTMLElement ? sheet.scrollWidth : 9999,
        sheetClientWidth: sheet instanceof HTMLElement ? sheet.clientWidth : 0,
      }
    })
    assert.ok(narrowGeom.left >= 0 && narrowGeom.right <= 390, `Narrow MoveMenu clipped: ${JSON.stringify(narrowGeom)}`)
    assert.ok(narrowGeom.scrollWidth <= 390, `390px horizontal overflow: ${JSON.stringify(narrowGeom)}`)
    assert.ok(narrowGeom.sheetLeft >= 0 && narrowGeom.sheetRight <= 391, `Narrow sheet clipped: ${JSON.stringify(narrowGeom)}`)
    assert.ok(narrowGeom.sheetScrollWidth <= narrowGeom.sheetClientWidth + 1, `Narrow sheet inner overflow: ${JSON.stringify(narrowGeom)}`)
    await assertIconSpriteHealthy(session.page, iconScope)
    await assertNoMiddleDotsInContainers(session.page, '.omx-room-drawer-sheet .omx-mem-panel')

    await recordStep(
      'AC-8',
      'memory-drawer-narrow-390',
      'Inspect GroupDrawer sheet MemoryPanel & portaled MoveMenu at 390x844 (dark theme)',
      `Sheet and portaled MoveMenu fit within 0..390px with healthy ICON_SYMBOLS and zero middle dots`,
    )
    await session.page.keyboard.press('Escape')
    await narrowPop.waitFor({ state: 'hidden', timeout: 5_000 })
    await closeGroupDrawerIfOpen(session.page)
    await inspectOverlayAndLayout(session.page, false, { width: 1440, height: 900 })
  }

  // SIGKILL + pending.json WAL crash recovery
  const memRootCandidates = [
    join(session.sandbox.desktopNextHome, 'omnimux', 'bots', 'memory'),
    join(session.sandbox.dshHome, 'omnimux', 'bots', 'memory'),
  ]
  const memRootDir = memRootCandidates.find(p => existsSync(join(p, 'journal.jsonl')) || existsSync(p))
  assert.ok(memRootDir, `Expected omnimux-bots memory root in ${memRootCandidates.join(' or ')}`)
  const pendingFile = join(memRootDir, 'pending.json')
  const teamMemFile = join(memRootDir, 'team', 'MEMORY.md')
  const walRowId = 'wal-m4-recover-1'
  const walSentinelText = 'M4_WAL_RECOVERY_SENTINEL: recovered after SIGKILL'
  const walEntryLine = `- ${walSentinelText} [id: wal999; added: 2026-12-03; by: user]`

  session = await session.killAndRelaunch({
    clearGatewayLogs: true,
    beforeRelaunch: () => {
      const existingTeam = existsSync(teamMemFile)
        ? readFileSync(teamMemFile, 'utf8')
        : '# Memory\n\n## Index\n'
      const indexMarker = existingTeam.indexOf('\n## Index')
      const nextTeam = indexMarker >= 0
        ? `${existingTeam.slice(0, indexMarker).trimEnd()}\n${walEntryLine}\n${existingTeam.slice(indexMarker)}`
        : (existingTeam.endsWith('\n')
            ? `${existingTeam}${walEntryLine}\n`
            : `${existingTeam}\n${walEntryLine}\n`)
      const nowIso = new Date().toISOString()
      const walPayload = {
        id: walRowId,
        time: nowIso,
        op: 'add',
        scope: 'team',
        steps: [{ action: 'write', path: 'team/MEMORY.md', text: nextTeam }],
        row: {
          id: walRowId,
          time: nowIso,
          op: 'add',
          scope: 'team',
          file: 'MEMORY.md',
          actor: 'user',
          actorName: 'user',
          after: walEntryLine,
        },
      }
      mkdirSync(memRootDir, { recursive: true })
      writeFileSync(pendingFile, JSON.stringify(walPayload), 'utf8')
    },
  })
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })

  let postWalView: BotsM4MemoryView
  try {
    postWalView = await waitForMemoryView(
      session.page,
      { botId: mainBotId },
      v => v.entries.some(e => e.text.includes(walSentinelText)),
      'pending.json WAL recovery applied sentinel entry on startup',
      25_000,
    )
  } catch (err) {
    const diag = {
      memRootDir,
      candidates: memRootCandidates.map(p => ({
        dir: p,
        exists: existsSync(p),
        hasPending: existsSync(join(p, 'pending.json')),
        hasJournal: existsSync(join(p, 'journal.jsonl')),
        teamExists: existsSync(join(p, 'team', 'MEMORY.md')),
      })),
      pendingStillExists: existsSync(pendingFile),
      teamText: existsSync(teamMemFile) ? readFileSync(teamMemFile, 'utf8') : null,
      hostLockDesktop: existsSync(join(session.sandbox.desktopNextHome, 'omnimux', 'bots', 'host.lock'))
        ? readFileSync(join(session.sandbox.desktopNextHome, 'omnimux', 'bots', 'host.lock'), 'utf8')
        : null,
      hostLockDsh: existsSync(join(session.sandbox.dshHome, 'omnimux', 'bots', 'host.lock'))
        ? readFileSync(join(session.sandbox.dshHome, 'omnimux', 'bots', 'host.lock'), 'utf8')
        : null,
    }
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nwalDiag=${JSON.stringify(diag)}`)
  }
  assert.equal(existsSync(pendingFile), false, 'pending.json must be deleted after WAL recovery')
  assert.equal(postWalView.limits.own, 80_000, 'Persisted memoryLimits.bot=80000 (view limits.own) must survive SIGKILL')
  const postWalSnap = await fetchBotsM4Snapshot(session.page)
  assert.equal(postWalSnap.prefs?.memoryLimits?.bot, 80_000, 'Persisted prefs.memoryLimits.bot=80000 must survive SIGKILL')
  const journalText = readFileSync(join(memRootDir, 'journal.jsonl'), 'utf8')
  assert.ok(journalText.includes(walRowId), 'WAL recovery row must be appended to journal.jsonl')

  await clickBotRow(session.page, new RegExp(`^${mainBot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'))
  const recoveredInspector = await ensureBotInspectorOpen(session.page)
  await recoveredInspector.locator('[role="tab"]', { hasText: /^(?:记忆|Memory)$/u }).first().click()
  const recoveredPanel = recoveredInspector.locator('.omx-mem-panel').first()
  await clickTabAvoidingResizeHandle(session.page, recoveredPanel.locator('.omx-mem-nav [role="tab"]', { hasText: /^(?:条目|Entries)(?:\s*\d+)?$/u }).first())
  await recoveredPanel.locator('.omx-mem-entry-row', { hasText: walSentinelText }).first().waitFor({ state: 'visible', timeout: 10_000 })

  await recordStep(
    'AC-8',
    'sigkill-pending-wal-recovery',
    'Inject uncommitted pending.json WAL before SIGKILL relaunch and verify startup replay + Config persistence',
    'pending.json replayed cleanly into team/MEMORY.md & journal.jsonl, sentinel visible in UI, limits.bot=80000 intact',
  )

  return {
    finalSession: session,
    mainBotId,
    groupRoomId,
    recallBotId: recallBot.id,
    segmentBotId: segBot.id,
  }
}

function pageOrThrow(session: BotsFlowSession): Page {
  return session.page
}
