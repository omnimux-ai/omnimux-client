import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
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
  sendComposerPrompt,
  waitForResponseText,
  type BotsFlowSession,
  type BotsSnapshot,
  type StepEvidenceRecorder,
} from './bots-m1-flow.ts'
import type { RecordedChatMessage, RecordedChatRequest, ScriptedGateway } from './scripted-gateway.ts'

export interface BotsM2FlowOptions {
  readonly recorder?: StepEvidenceRecorder
  readonly fullParity?: boolean
}

export interface BotsM2SetupOptions {
  readonly seedPlannerTurn?: boolean
}

export interface BotsM2FlowResult {
  readonly finalSession: BotsFlowSession
  readonly mainBotId: string
  readonly plannerId: string
  readonly directorId: string
  readonly storyboardId: string
  readonly outsideAllowFile: string
  readonly outsideDenyFile: string
  readonly outsideCrashFile: string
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

async function clickBotRow(page: Page, namePattern: RegExp): Promise<void> {
  await ensureLeftSidebarVisible(page)
  const row = page.locator('.omx-bots-tree .omx-bot-line > .omx-bot-session', { hasText: namePattern }).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click()
  await page.waitForTimeout(150)
}

async function waitForSnapshot(
  page: Page,
  predicate: (snap: BotsSnapshot) => boolean,
  description: string,
  timeoutMs = 25_000,
): Promise<BotsSnapshot> {
  const deadline = Date.now() + timeoutMs
  let lastSnap: BotsSnapshot | undefined
  while (Date.now() < deadline) {
    lastSnap = await fetchBotsSnapshot(page)
    if (predicate(lastSnap)) return lastSnap
    await page.waitForTimeout(200)
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for snapshot condition (${description}). Last snapshot: ${JSON.stringify(lastSnap)}`)
}

async function waitForTaskPill(page: Page, timeoutMs = 20_000): Promise<Locator> {
  const pill = page.locator('.omx-task-header-actions button.omx-task-pill').first()
  await pill.waitFor({ state: 'visible', timeout: timeoutMs })
  return pill
}

async function openTaskPopover(page: Page): Promise<Locator> {
  const existing = page.locator('body > .omx-task-popover[role="dialog"]').first()
  if (await existing.isVisible().catch(() => false)) return existing
  const pill = await waitForTaskPill(page)
  await pill.click()
  await existing.waitFor({ state: 'visible', timeout: 10_000 })
  return existing
}

export async function setupBotsM2TeamForGolden(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  options: BotsM2SetupOptions = {},
): Promise<{ session: BotsFlowSession; mainBotId: string }> {
  const seedPlannerTurn = options.seedPlannerTurn ?? true
  let session = initialSession
  if (seedPlannerTurn) {
    gateway.addChatRule({
      id: 'm2-setup-planner-seed',
      match: req => req.lastUserText.includes('M2_SEED_PLANNER_TURN'),
      chunks: ['M2_SEED_PLANNER_OK'],
      finishReason: 'stop',
    })
  }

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

  const onboardCard = session.page.locator('.omx-bot-onboard-card')
  await onboardCard.waitFor({ state: 'visible', timeout: 15_000 })
  const createDefaultMainBtn = onboardCard.locator('button', { hasText: /^(?:创建默认主 Bot|Create default Main Bot)$/u })
  await createDefaultMainBtn.click()
  const mainBotRow = session.page.locator('.omx-bots-tree .omx-bot-session', { hasText: /(?:主助理|Coordinator)/u }).first()
  await mainBotRow.waitFor({ state: 'visible', timeout: 20_000 })

  const plannerDir = join(session.sandbox.tmpDir, 'm2-planner-workdir')
  const extraDir = join(session.sandbox.tmpDir, 'm2-planner-extra')
  const directorDir = join(session.sandbox.tmpDir, 'm2-director-workdir')
  const storyboardDir = join(session.sandbox.tmpDir, 'm2-storyboard-workdir')
  for (const dir of [plannerDir, extraDir, directorDir, storyboardDir]) {
    mkdirSync(dir, { recursive: true })
  }

  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm2-golden-planner',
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
    requestId: 'm2-golden-director',
    name: '视觉导演',
    role: '导演',
    instructions: '负责视觉风格与构图',
    workDir: directorDir,
    section: '内容团队',
  })
  await callBotsPost(session.page, {
    action: 'createBot',
    requestId: 'm2-golden-storyboard',
    name: '分镜师',
    role: '分镜',
    instructions: '负责分镜脚本拆解',
    workDir: storyboardDir,
    section: '内容团队',
  })

  // Ensure 策划编辑 has at least one completed turn so shouldForkTask forks when <= 60% context.
  if (seedPlannerTurn) {
    await clickBotRow(session.page, /^策划编辑/u)
    await sendComposerPrompt(session.page, 'M2_SEED_PLANNER_TURN')
    await waitForResponseText(session.page, 'M2_SEED_PLANNER_OK', 25_000)
  }

  const snap = await fetchBotsSnapshot(session.page)
  const mainBotId = snap.mainBotIds[0] ?? ''
  assert.ok(mainBotId.length > 0, 'Main Bot id missing after M2 setup')
  return { session, mainBotId }
}

export async function runBotsM2ParityFlow(
  initialSession: BotsFlowSession,
  gateway: ScriptedGateway,
  options: BotsM2FlowOptions = {},
): Promise<BotsM2FlowResult> {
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

  const initialSnap = await fetchBotsSnapshot(session.page)
  const mainBotId = initialSnap.mainBotIds[0] ?? ''
  const mainBot = initialSnap.bots.find(b => b.id === mainBotId)
  const planner = initialSnap.bots.find(b => b.name === '策划编辑')
  const director = initialSnap.bots.find(b => b.name === '视觉导演')
  const storyboard = initialSnap.bots.find(b => b.name === '分镜师')
  assert.ok(mainBot && planner && director && storyboard, 'M2 flow requires Main Bot + 策划编辑 + 视觉导演 + 分镜师')
  assert.equal(planner.permission, 'workspace-write', '策划编辑 must be configured with workspace-write for hidden approval tests')

  // Give 视觉导演 a non-overlapping workDir so #W1 and #W2 run concurrently without D3 workspace write lock serialization.
  const directorWorkDir = join(session.sandbox.tmpDir, 'm2-director-workdir')
  mkdirSync(directorWorkDir, { recursive: true })
  if (director.workDir !== directorWorkDir) {
    await callBotsPost(session.page, {
      action: 'updateBot',
      requestId: 'm2-director-workdir-set',
      botId: director.id,
      workDir: directorWorkDir,
    })
  }

  const taskWorkdir = join(session.sandbox.tmpDir, 'm2-task-workdir')
  const outsideApprovalDir = join(session.sandbox.tmpDir, 'm2-outside-approval-dir')
  mkdirSync(taskWorkdir, { recursive: true })
  mkdirSync(outsideApprovalDir, { recursive: true })
  const outsideDenyFile = join(outsideApprovalDir, 'deny.md')
  const outsideAllowFile = join(outsideApprovalDir, 'allow.md')
  const outsideCrashFile = join(outsideApprovalDir, 'crash.md')

  // Register deterministic M2 ScriptedGateway rules using disjoint markers & post-last-user tool counts.
  gateway.addChatRule({
    id: 'm2-delegate-team-turn1',
    match: req => req.lastUserText.includes('M2_DELEGATE_TEAM') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_delegate_w1',
        name: 'omnimux_bot_delegate',
        arguments: { to: '策划编辑', goal: '[M2_W1_GOAL] Draft editorial outline', deliver_to: 'me', request_id: 'm2-req-w1' },
      },
      {
        id: 'call_m2_delegate_w2',
        name: 'omnimux_bot_delegate',
        arguments: { to: '视觉导演', goal: '[M2_W2_GOAL] Design visual palette', deliver_to: 'me', request_id: 'm2-req-w2' },
      },
      {
        id: 'call_m2_note_d1',
        name: 'omnimux_bot_note',
        arguments: { to: '分镜师', note: 'M2_D1_SILENT_NOTE_TOKEN: keep 16:9 framing' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-delegate-team-turn2',
    match: req => req.lastUserText.includes('M2_DELEGATE_TEAM') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_DELEGATE_DISPATCHED_OK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-w1-ask-back',
    match: req => req.lastUserText.includes('M2_W1_GOAL') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_ask_back_1',
        name: 'omnimux_bot_ask_back',
        arguments: { question: 'M2_ASK_BACK_TONE: Formal or casual?' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-w2-concurrent-hold',
    match: req => req.lastUserText.includes('M2_W2_GOAL'),
    chunks: ['M2_W2_PART1 ', 'M2_W2_FINAL_RESULT: Visual palette ready.'],
    holdKey: 'm2-w2-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-answer-ask-back-turn1',
    match: req =>
      req.lastUserText.includes('M2_ASK_BACK_TONE')
      && !req.lastUserText.includes('M2_ANSWER_FORMAL_TONE')
      && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_answer_work_1',
        name: 'omnimux_bot_answer_work',
        arguments: { answer: 'M2_ANSWER_FORMAL_TONE' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-answer-ask-back-turn2',
    match: req =>
      req.lastUserText.includes('M2_ASK_BACK_TONE')
      && !req.lastUserText.includes('M2_ANSWER_FORMAL_TONE')
      && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_ANSWERED_W1_OK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-w1-resumed-finish',
    match: req =>
      req.lastUserText.includes('M2_ANSWER_FORMAL_TONE')
      && req.lastUserText.includes('M2_ASK_BACK_TONE'),
    chunks: ['M2_W1_FINAL_RESULT: Editorial outline in formal tone.'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-barrier-summary',
    match: req => req.lastUserText.includes('M2_W1_FINAL_RESULT') && req.lastUserText.includes('M2_W2_FINAL_RESULT'),
    chunks: ['M2_DELEGATE_BARRIER_SUMMARY: W1 and W2 completed.'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-wake-storyboard-note',
    match: req =>
      req.lastUserText.includes('M2_WAKE_STORYBOARD_NOTE')
      && req.messages.some(m => m.role === 'user' && extractMessageText(m.content).includes('M2_D1_SILENT_NOTE_TOKEN')),
    chunks: ['M2_STORYBOARD_NOTE_ACKED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-director-busy-fg',
    match: req => req.lastUserText.includes('M2_DIRECTOR_BUSY_FG'),
    chunks: ['M2_DIRECTOR_FG_WORKING ', 'M2_DIRECTOR_FG_DONE'],
    holdKey: 'm2-director-busy-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-trigger-bot-handoff-turn1',
    match: req => req.lastUserText.includes('M2_TRIGGER_BOT_HANDOFF') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_bot_handoff_1',
        name: 'omnimux_bot_delegate',
        arguments: { to: '视觉导演', goal: '[M2_BOT_HANDOFF_WORK] Urgent visual check', deliver_to: 'me', when: 'now' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-trigger-bot-handoff-turn2',
    match: req => req.lastUserText.includes('M2_TRIGGER_BOT_HANDOFF') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_BOT_HANDOFF_DISPATCHED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-bot-handoff-work',
    match: req => req.lastUserText.includes('M2_BOT_HANDOFF_WORK'),
    chunks: ['M2_BOT_HANDOFF_PART1 ', 'M2_BOT_HANDOFF_RESULT: Urgent visual check passed.'],
    holdKey: 'm2-bot-handoff-work-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-bot-handoff-reply',
    match: req => req.lastUserText.includes('M2_BOT_HANDOFF_RESULT'),
    chunks: ['M2_BOT_HANDOFF_COMPLETED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-fg-handoff-stream',
    match: req => req.lastUserText.includes('M2_STORYBOARD_FG_HANDOFF'),
    chunks: ['M2_FG_HANDOFF_STREAMING ', 'M2_FG_HANDOFF_FINISHED'],
    holdKey: 'm2-fg-handoff-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-fg-handoff-reply',
    match: req => req.lastUserText.includes('M2_FG_HANDOFF_FINISHED'),
    chunks: ['M2_FG_HANDOFF_RESULT_DELIVERED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-start-fork-task-turn1',
    match: req => req.lastUserText.includes('M2_START_FORK_TASK') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_fork_task_1',
        name: 'omnimux_bot_start_task',
        arguments: { title: 'M2 Fork Task', brief: '[M2_FORK_TASK_BRIEF] Summarize editorial work' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-start-fork-task-turn2',
    match: req => req.lastUserText.includes('M2_START_FORK_TASK') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_FORK_TASK_STARTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-fork-task-exec',
    match: req => req.lastUserText.includes('M2_FORK_TASK_BRIEF'),
    chunks: ['M2_FORK_TASK_REPORT_BODY: Forked summary completed.'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-fork-task-reply',
    match: req => req.lastUserText.includes('M2_FORK_TASK_REPORT_BODY'),
    chunks: ['M2_FORK_TASK_DELIVERED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-start-workdir-task-turn1',
    match: req => req.lastUserText.includes('M2_START_WORKDIR_TASK') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_workdir_task_1',
        name: 'omnimux_bot_start_task',
        arguments: {
          title: 'M2 Workdir Task',
          brief: '[M2_WORKDIR_TASK_BRIEF] Inspect external directory',
          workdir: taskWorkdir,
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-start-workdir-task-turn2',
    match: req => req.lastUserText.includes('M2_START_WORKDIR_TASK') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_WORKDIR_TASK_STARTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-workdir-task-exec',
    match: req => req.lastUserText.includes('M2_WORKDIR_TASK_BRIEF'),
    chunks: ['M2_WORKDIR_PART1 ', 'M2_WORKDIR_INITIAL_END'],
    holdKey: 'm2-workdir-task-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-workdir-task-steer',
    match: req => req.lastUserText.includes('M2_UI_FOLLOWUP_STEER'),
    chunks: ['M2_WORKDIR_AFTER_STEER_REPORT: Workdir report with UI follow-up steer.'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-workdir-task-reply',
    match: req => req.lastUserText.includes('M2_WORKDIR_AFTER_STEER_REPORT'),
    chunks: ['M2_WORKDIR_TASK_DELIVERED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-start-stop-task-turn1',
    match: req => req.lastUserText.includes('M2_START_STOP_TASK') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_stop_task_start_1',
        name: 'omnimux_bot_start_task',
        arguments: { title: 'M2 Stoppable Task', brief: '[M2_STOP_TASK_BRIEF] Long background check' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-start-stop-task-turn2',
    match: req => req.lastUserText.includes('M2_START_STOP_TASK') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_STOP_TASK_STARTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-stop-task-exec',
    match: req => req.lastUserText.includes('M2_STOP_TASK_BRIEF'),
    chunks: ['M2_STOP_TASK_PART1 ', 'M2_STOP_TASK_UNREACHED'],
    holdKey: 'm2-stop-task-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-stop-task-steer',
    match: req => req.lastUserText.includes('M2_TOOL_STEER_PING'),
    chunks: ['M2_TOOL_STEER_ACK ', 'M2_TOOL_STEER_END'],
    holdKey: 'm2-stop-task-hold-2',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-task-tools-control-turn1',
    match: req => req.lastUserText.includes('M2_TASK_TOOLS_CONTROL') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      { id: 'call_m2_task_list_1', name: 'omnimux_bot_task_list', arguments: {} },
      { id: 'call_m2_task_read_1', name: 'omnimux_bot_task_read', arguments: { task: 'M2 Workdir Task' } },
      {
        id: 'call_m2_task_send_1',
        name: 'omnimux_bot_task_send',
        arguments: { task: 'M2 Stoppable Task', text: 'M2_TOOL_STEER_PING' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-task-tools-control-turn2',
    match: req => req.lastUserText.includes('M2_TASK_TOOLS_CONTROL') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_TASK_TOOLS_SENT_AND_READ'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-task-tools-stop-turn1',
    match: req => req.lastUserText.includes('M2_TASK_TOOL_STOP') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      { id: 'call_m2_task_stop_1', name: 'omnimux_bot_task_stop', arguments: { task: 'M2 Stoppable Task' } },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-task-tools-stop-turn2',
    match: req => req.lastUserText.includes('M2_TASK_TOOL_STOP') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_TASK_STOPPED_OK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-hidden-deny-start-turn1',
    match: req => req.lastUserText.includes('M2_START_HIDDEN_DENY') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_hidden_deny_start',
        name: 'omnimux_bot_start_task',
        arguments: { title: 'M2 Hidden Deny', brief: '[M2_HIDDEN_DENY_BRIEF] Attempt outside write' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-hidden-deny-start-turn2',
    match: req => req.lastUserText.includes('M2_START_HIDDEN_DENY') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_HIDDEN_DENY_STARTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-hidden-deny-exec-turn1',
    match: req => req.lastUserText.includes('M2_HIDDEN_DENY_BRIEF') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_write_deny',
        name: 'write',
        arguments: {
          file_path: outsideDenyFile,
          content: 'SHOULD_NOT_WRITE\n',
          sandbox_permissions: 'danger-full-access',
          justification: 'E2E hidden approval deny test',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-hidden-deny-exec-turn2',
    match: req => req.lastUserText.includes('M2_HIDDEN_DENY_BRIEF') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_HIDDEN_DENY_COMPLETE'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-hidden-deny-reply',
    match: req => req.lastUserText.includes('M2_HIDDEN_DENY_COMPLETE'),
    chunks: ['M2_HIDDEN_DENY_REPORTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-hidden-allow-start-turn1',
    match: req => req.lastUserText.includes('M2_START_HIDDEN_ALLOW') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_hidden_allow_start',
        name: 'omnimux_bot_start_task',
        arguments: { title: 'M2 Hidden Allow', brief: '[M2_HIDDEN_ALLOW_BRIEF] Approved outside write' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-hidden-allow-start-turn2',
    match: req => req.lastUserText.includes('M2_START_HIDDEN_ALLOW') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_HIDDEN_ALLOW_STARTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-hidden-allow-exec-turn1',
    match: req => req.lastUserText.includes('M2_HIDDEN_ALLOW_BRIEF') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_write_allow',
        name: 'write',
        arguments: {
          file_path: outsideAllowFile,
          content: 'M2_APPROVED_WRITE_OK\n',
          sandbox_permissions: 'danger-full-access',
          justification: 'E2E hidden approval allow test',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-hidden-allow-exec-turn2',
    match: req => req.lastUserText.includes('M2_HIDDEN_ALLOW_BRIEF') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_HIDDEN_ALLOW_COMPLETE'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-hidden-allow-reply',
    match: req => req.lastUserText.includes('M2_HIDDEN_ALLOW_COMPLETE'),
    chunks: ['M2_HIDDEN_ALLOW_REPORTED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-planner-busy-crash',
    match: req => req.lastUserText.includes('M2_PLANNER_BUSY_FOR_CRASH'),
    chunks: ['M2_PLANNER_BUSY_PART1 ', 'M2_PLANNER_BUSY_DONE'],
    holdKey: 'm2-planner-busy-crash-hold',
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-crash-delegate-turn1',
    match: req => req.lastUserText.includes('M2_DELEGATE_CRASH_WORK') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_delegate_crash',
        name: 'omnimux_bot_delegate',
        arguments: { to: '策划编辑', goal: '[M2_CRASH_WORK_GOAL] Write crash artifact', deliver_to: 'me', request_id: 'm2-req-crash' },
      },
    ],
    finishReason: 'tool_calls',
  })
  gateway.addChatRule({
    id: 'm2-crash-delegate-turn2',
    match: req => req.lastUserText.includes('M2_DELEGATE_CRASH_WORK') && countToolsAfterLastUser(req) > 0,
    chunks: ['M2_CRASH_WORK_DISPATCHED'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-crash-work-exec-turn1',
    match: req => req.lastUserText.includes('M2_CRASH_WORK_GOAL') && countToolsAfterLastUser(req) === 0,
    chunks: [],
    toolCalls: [
      {
        id: 'call_m2_write_crash',
        name: 'write',
        arguments: {
          file_path: outsideCrashFile,
          content: 'M2_CRASH_RECOVERED\n',
          sandbox_permissions: 'danger-full-access',
          justification: 'E2E SIGKILL interrupted tool test',
        },
      },
    ],
    finishReason: 'tool_calls',
  })
  // Memory reviews quote the transcript, including this notice and its reply.
  const noticeHeader = /^\[Work #W\d+ needs verification\]/u
  const verificationNotice = (req: RecordedChatRequest) =>
    noticeHeader.test(req.lastUserText) && req.lastUserText.includes('omnimux_bot_cancel_work')
  gateway.addChatRule({
    id: 'm2-crash-verification-notice',
    match: verificationNotice,
    chunks: ['M2_CRASH_VERIFICATION_ACK'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-crash-resume-turn',
    match: req => req.lastUserText.includes('(continue work)'),
    chunks: ['M2_CRASH_WORK_FINAL_RESULT: Crash work completed after resume.'],
    finishReason: 'stop',
  })
  gateway.addChatRule({
    id: 'm2-crash-final-reply',
    match: req => req.lastUserText.includes('M2_CRASH_WORK_FINAL_RESULT'),
    chunks: ['M2_CRASH_RECOVERY_SUMMARY: W_CRASH delivered once.'],
    finishReason: 'stop',
  })

  // Step 6.1: Concurrent delegate (#W1, #W2) + D4 ask_back/answer_work + D1 zero-wake note
  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await sendComposerPrompt(session.page, 'M2_DELEGATE_TEAM')
  await waitForResponseText(session.page, 'M2_DELEGATE_DISPATCHED_OK', 25_000)

  // Verify #W2 is held concurrently while #W1 hits ask_back and wakes Main Bot immediately (bypassing openReqWaits).
  await gateway.waitForChatHold('m2-w2-hold', 25_000)
  await gateway.waitForChatRequest(req => req.lastUserText.includes('M2_ASK_BACK_TONE'), 25_000)

  // D4 assertion: ask_back yielded without issuing a 2nd LLM turn on #W1.
  const w1ExtraCalls = gateway.getChatRequests().filter(
    req => req.lastUserText.includes('M2_W1_GOAL') && countToolsAfterLastUser(req) > 0,
  )
  assert.equal(w1ExtraCalls.length, 0, 'D4 ask_back must yield turn without a 2nd LLM request')

  // Main Bot answered #W1 and #W1 completed; verify Main Bot does NOT summarize early before #W2 releases.
  await gateway.waitForChatRequest(req => req.lastUserText.includes('M2_ANSWER_FORMAL_TONE'), 25_000)
  await waitForResponseText(session.page, 'M2_ANSWERED_W1_OK', 25_000)
  const earlyBarrier = gateway.getChatRequests().filter(
    req => req.lastUserText.includes('M2_W1_FINAL_RESULT') && req.lastUserText.includes('M2_W2_FINAL_RESULT'),
  )
  assert.equal(earlyBarrier.length, 0, 'Barrier must hold #W1 result until #W2 completes')

  // Release #W2 hold -> barrier opens -> Main Bot receives both #W1 and #W2 results once.
  assert.equal(gateway.releaseChatHold('m2-w2-hold'), true, 'Expected m2-w2-hold to be active')
  await waitForResponseText(session.page, 'M2_DELEGATE_BARRIER_SUMMARY: W1 and W2 completed.', 30_000)
  const barrierDeliveries = gateway.getChatRequests().filter(
    req => req.lastUserText.includes('M2_W1_FINAL_RESULT') && req.lastUserText.includes('M2_W2_FINAL_RESULT'),
  )
  assert.equal(barrierDeliveries.length, 1, 'Expected single barrier summary delivery for #W1 + #W2')

  // D1 zero-wake note check: 0 gateway requests containing M2_D1_SILENT_NOTE_TOKEN before 分镜师 wakes.
  const preWakeNoteHits = gateway.getChatRequests().filter(req =>
    req.messages.some(m => extractMessageText(m.content).includes('M2_D1_SILENT_NOTE_TOKEN')),
  )
  assert.equal(preWakeNoteHits.length, 0, 'D1 note must NOT wake target Bot before next user turn')

  await recordStep(
    'AC-6',
    'concurrent-delegate-askback-d1-zero-wake',
    'Delegate #W1/#W2 concurrently, exercise D4 ask_back/answer_work, and leave D1 note for 分镜师',
    'Concurrent #W1/#W2 barrier resolved once after ask_back resume; D1 note incurred 0 wake requests',
  )

  // Wake 分镜师 with normal user turn and verify D1 note prepended in req.messages on step 1.
  await clickBotRow(session.page, /^分镜师/u)
  await sendComposerPrompt(session.page, 'M2_WAKE_STORYBOARD_NOTE')
  const wakeReq = await gateway.waitForChatRequest(req => req.lastUserText.includes('M2_WAKE_STORYBOARD_NOTE'), 25_000)
  const prependedNoteMsg = wakeReq.messages.find(
    m => m.role === 'user' && extractMessageText(m.content).includes('M2_D1_SILENT_NOTE_TOKEN'),
  )
  assert.ok(prependedNoteMsg, 'D1 note must be prepended in req.messages on target Bot next waking turn')
  assert.ok(
    extractMessageText(prependedNoteMsg.content).includes('[Note from'),
    'Prepended D1 note must carry [Note from ...] header',
  )
  await waitForResponseText(session.page, 'M2_STORYBOARD_NOTE_ACKED', 25_000)

  // Step 6.2: Busy-foreground auto bot-handoff & manual fg-handoff
  await clickBotRow(session.page, /^视觉导演/u)
  await sendComposerPrompt(session.page, 'M2_DIRECTOR_BUSY_FG')
  await gateway.waitForChatHold('m2-director-busy-hold', 20_000)

  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await sendComposerPrompt(session.page, 'M2_TRIGGER_BOT_HANDOFF')
  const botHandoffControlReq = await gateway.waitForChatRequest(
    req => req.lastUserText.includes('M2_TRIGGER_BOT_HANDOFF') && countToolsAfterLastUser(req) > 0,
    25_000,
  )
  assert.ok(
    getToolResultsAfterLastUser(botHandoffControlReq).includes('in background task'),
    'Busy foreground delegation must spawn a bot-handoff background task',
  )
  await gateway.waitForChatHold('m2-bot-handoff-work-hold', 25_000)
  const snapDuringBotHandoff = await waitForSnapshot(
    session.page,
    snap => Boolean(snap.tasks?.some(t => t.botId === director.id && t.origin === 'bot-handoff' && t.status === 'running')),
    'bot-handoff running task in snapshot',
  )
  assert.ok(snapDuringBotHandoff.tasks?.some(t => t.botId === director.id && t.origin === 'bot-handoff'))

  assert.equal(gateway.releaseChatHold('m2-bot-handoff-work-hold'), true)
  await waitForResponseText(session.page, 'M2_BOT_HANDOFF_COMPLETED', 25_000)
  assert.equal(gateway.releaseChatHold('m2-director-busy-hold'), true)
  await clickBotRow(session.page, /^视觉导演/u)
  await waitForResponseText(session.page, 'M2_DIRECTOR_FG_DONE', 25_000)

  // Manual fg-handoff on 分镜师
  await clickBotRow(session.page, /^分镜师/u)
  const storyboardFgBefore = (await fetchBotsSnapshot(session.page)).bots.find(b => b.id === storyboard.id)?.sessionId
  await sendComposerPrompt(session.page, 'M2_STORYBOARD_FG_HANDOFF')
  await gateway.waitForChatHold('m2-fg-handoff-hold', 20_000)

  const moveBgBtn = session.page
    .locator('.omx-task-header-actions button', { hasText: /^(?:转入后台|Move to background)$/u })
    .first()
  await moveBgBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await recordStep(
    'AC-6',
    'busy-fg-and-bot-handoff',
    'Hold foreground Bot turn, confirm auto bot-handoff, and reveal manual fg-handoff header action',
    'bot-handoff completed without interrupting foreground; 转入后台/Move to background button visible',
  )
  await moveBgBtn.click()

  const snapAfterFgHandoff = await waitForSnapshot(
    session.page,
    snap => {
      const sb = snap.bots.find(b => b.id === storyboard.id)
      const movedTask = snap.tasks?.find(t => t.botId === storyboard.id && t.origin === 'fg-handoff')
      return Boolean(sb && sb.sessionId !== storyboardFgBefore && movedTask)
    },
    'fg-handoff session rotation and task creation',
  )
  assert.ok(snapAfterFgHandoff.tasks?.some(t => t.botId === storyboard.id && t.origin === 'fg-handoff'))
  assert.equal(gateway.releaseChatHold('m2-fg-handoff-hold'), true)
  await waitForResponseText(session.page, 'M2_FG_HANDOFF_RESULT_DELIVERED', 25_000)

  // Step 6.3: omnimux_bot_start_task (<=60% fork + workdir fresh) & task_send/list/read/stop + UI popover/report/inspector
  await clickBotRow(session.page, /^策划编辑/u)
  await sendComposerPrompt(session.page, 'M2_START_FORK_TASK')
  const forkToolTurn2 = await gateway.waitForChatRequest(
    req => req.lastUserText.includes('M2_START_FORK_TASK') && countToolsAfterLastUser(req) > 0,
    25_000,
  )
  assert.ok(
    getToolResultsAfterLastUser(forkToolTurn2).includes('with forked chat context'),
    'Low-context start_task without workdir must fork context',
  )
  await waitForResponseText(session.page, 'M2_FORK_TASK_DELIVERED', 25_000)

  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await sendComposerPrompt(session.page, 'M2_START_WORKDIR_TASK')
  const workdirApproveBtn = session.page.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).first()
  try {
    await workdirApproveBtn.waitFor({ state: 'visible', timeout: 8_000 })
    await workdirApproveBtn.click()
  } catch {
    // No foreground folder approval needed when Bot uses danger-full-access or workdir is inside teamDir.
  }
  const workdirToolTurn2 = await gateway.waitForChatRequest(
    req => req.lastUserText.includes('M2_START_WORKDIR_TASK') && countToolsAfterLastUser(req) > 0,
    25_000,
  )
  assert.ok(
    getToolResultsAfterLastUser(workdirToolTurn2).includes('in a fresh session with recent summary'),
    'start_task with separate workdir must open fresh session with recent summary',
  )
  await gateway.waitForChatHold('m2-workdir-task-hold', 25_000)

  // UI follow-up steer in .omx-task-popover
  const popover = await openTaskPopover(session.page)
  const workdirCard = popover.locator('.omx-task-card', { hasText: 'M2 Workdir Task' }).first()
  await workdirCard.waitFor({ state: 'visible', timeout: 10_000 })
  const followUpInput = workdirCard.locator('input[placeholder="输入追问或纠偏指令"], input[placeholder="Send follow-up instruction"]').first()
  await followUpInput.fill('M2_UI_FOLLOWUP_STEER')
  await workdirCard.locator('button', { hasText: /^(?:发送指令|Send)$/u }).click()
  await session.page.waitForTimeout(250)
  assert.equal(gateway.releaseChatHold('m2-workdir-task-hold'), true)
  await waitForResponseText(session.page, 'M2_WORKDIR_TASK_DELIVERED', 25_000)

  // Open TaskReportModal from .omx-task-popover
  const reportPopover = await openTaskPopover(session.page)
  const completedWorkdirCard = reportPopover.locator('.omx-task-card', { hasText: 'M2 Workdir Task' }).first()
  await completedWorkdirCard.locator('button', { hasText: /^(?:查看报告|View report)$/u }).click()
  const reportPre = session.page.locator('[role="dialog"] .omx-report-pre').first()
  await reportPre.waitFor({ state: 'visible', timeout: 15_000 })
  assert.ok((await reportPre.innerText()).includes('M2_WORKDIR_AFTER_STEER_REPORT'))
  await recordStep(
    'AC-6',
    'start-task-popover-and-report',
    'Run forked & +workdir start_task, UI follow-up send, and inspect TaskReportModal',
    'Both fork and fresh workdir modes verified; TaskReportModal displays steered report content',
  )
  await session.page.locator('[role="dialog"]').last().locator('button', { hasText: /^(?:关闭|Close)$/u }).click()
  await reportPre.waitFor({ state: 'hidden', timeout: 10_000 })

  // BotInspector Tasks tab check
  const mainInspector = await ensureBotInspectorOpen(session.page, /(?:主助理|Coordinator)/u)
  await mainInspector.locator('[role="tab"]', { hasText: /^(?:任务|Tasks)/u }).click()
  await mainInspector.locator('.omx-task-card', { hasText: 'M2 Workdir Task' }).first().waitFor({ state: 'visible', timeout: 10_000 })

  // Agent tools: task_list, task_read, task_send, task_stop (full parity; unit-tested in bot-tasks.test.js & tools.test.js)
  if (fullParity) {
    await sendComposerPrompt(session.page, 'M2_START_STOP_TASK')
    await gateway.waitForChatHold('m2-stop-task-hold', 25_000)
    await waitForResponseText(session.page, 'M2_STOP_TASK_STARTED', 25_000)

    await sendComposerPrompt(session.page, 'M2_TASK_TOOLS_CONTROL')
    const toolsControlTurn2 = await gateway.waitForChatRequest(
      req => req.lastUserText.includes('M2_TASK_TOOLS_CONTROL') && countToolsAfterLastUser(req) > 0,
      25_000,
    )
    const toolsOutputText = getToolResultsAfterLastUser(toolsControlTurn2)
    assert.ok(toolsOutputText.includes('M2 Stoppable Task'), 'task_list must include M2 Stoppable Task')
    assert.ok(toolsOutputText.includes('M2_WORKDIR_AFTER_STEER_REPORT'), 'task_read must return M2 Workdir Task report')
    assert.ok(toolsOutputText.includes('Sent follow-up'), 'task_send must acknowledge steer delivery')
    await waitForResponseText(session.page, 'M2_TASK_TOOLS_SENT_AND_READ', 25_000)

    assert.equal(gateway.releaseChatHold('m2-stop-task-hold'), true)
    await gateway.waitForChatHold('m2-stop-task-hold-2', 25_000)

    await sendComposerPrompt(session.page, 'M2_TASK_TOOL_STOP')
    await waitForResponseText(session.page, 'M2_TASK_STOPPED_OK', 25_000)
    await waitForSnapshot(
      session.page,
      snap => Boolean(snap.tasks?.some(t => t.title === 'M2 Stoppable Task' && t.status === 'stopped')),
      'M2 Stoppable Task status === stopped',
    )
  }

  // Step 6.4: Hidden background task approval (rejected in fullParity; allowed-once always verified) on workspace-write 策划编辑
  await clickBotRow(session.page, /^策划编辑/u)
  const dock = session.page.locator('section.omx-task-dock').first()
  if (fullParity) {
    await sendComposerPrompt(session.page, 'M2_START_HIDDEN_DENY')
    await waitForResponseText(session.page, 'M2_HIDDEN_DENY_STARTED', 25_000)

    await dock.waitFor({ state: 'visible', timeout: 25_000 })
    const denyCard = dock.locator('.omx-approval-card').first()
    await denyCard.waitFor({ state: 'visible', timeout: 20_000 })
    await denyCard.locator('button', { hasText: /^(?:驳回|拒绝|Reject)$/u }).click()
    const rejectEditor = denyCard.locator('.omx-reject-editor').first()
    await rejectEditor.waitFor({ state: 'visible', timeout: 10_000 })
    await rejectEditor.locator('button', { hasText: /^(?:确认驳回|Confirm reject)$/u }).click()
    await waitForResponseText(session.page, 'M2_HIDDEN_DENY_REPORTED', 25_000)
    assert.equal(existsSync(outsideDenyFile), false, 'Rejected hidden approval must NOT write outside file')
  }

  await sendComposerPrompt(session.page, 'M2_START_HIDDEN_ALLOW')
  await waitForResponseText(session.page, 'M2_HIDDEN_ALLOW_STARTED', 25_000)
  await dock.waitFor({ state: 'visible', timeout: 25_000 })
  const allowCard = dock.locator('.omx-approval-card').first()
  await allowCard.waitFor({ state: 'visible', timeout: 20_000 })
  await recordStep(
    'AC-6',
    'hidden-approval-card',
    'Trigger hidden workspace-write outside write approval card in TaskActionDock',
    'Approval card surfaced for hidden background task; Reject blocked write and Allow once is ready',
  )
  await allowCard.locator('button', { hasText: /^(?:允许一次|Allow once)$/u }).click()
  await waitForResponseText(session.page, 'M2_HIDDEN_ALLOW_REPORTED', 25_000)
  assert.equal(existsSync(outsideAllowFile), true, 'Allowed-once hidden approval must write outside file')
  assert.equal(readFileSync(outsideAllowFile, 'utf8'), 'M2_APPROVED_WRITE_OK\n')

  // Step 6.5: SIGKILL recovery -> adoptLiveWork() needs_verification -> .omx-pause-card Continue -> (continue work) -> single delivery
  await clickBotRow(session.page, /^策划编辑/u)
  await sendComposerPrompt(session.page, 'M2_PLANNER_BUSY_FOR_CRASH')
  await gateway.waitForChatHold('m2-planner-busy-crash-hold', 20_000)

  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  await sendComposerPrompt(session.page, 'M2_DELEGATE_CRASH_WORK')
  await waitForResponseText(session.page, 'M2_CRASH_WORK_DISPATCHED', 25_000)

  // Wait until hidden bot-handoff work #W_CRASH reaches approval/request (tool/call persisted + ackInboxSeq committed).
  await clickBotRow(session.page, /^策划编辑/u)
  const crashApprCard = session.page.locator('section.omx-task-dock .omx-approval-card').first()
  await crashApprCard.waitFor({ state: 'visible', timeout: 25_000 })

  // Finish foreground busy turn cleanly before SIGKILL so only #W_CRASH is interrupted mid-tool.
  assert.equal(gateway.releaseChatHold('m2-planner-busy-crash-hold'), true)
  await waitForResponseText(session.page, 'M2_PLANNER_BUSY_DONE', 25_000)
  assert.equal(await crashApprCard.isVisible(), true, '#W_CRASH approval card must still be pending before SIGKILL')

  session = await session.killAndRelaunch({ clearGatewayLogs: true })
  await session.dismissPreviewNoticeIfPresent(500)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })
  await session.page.locator('.omx-bots-tree').waitFor({ state: 'visible', timeout: 20_000 })

  await clickBotRow(session.page, /(?:主助理|Coordinator)/u)
  const snapPostSigkill = await waitForSnapshot(
    session.page,
    snap => Boolean(snap.pausedWorks?.some(w => w.reason === 'interrupted_tools')),
    'needs_verification pausedWork after SIGKILL',
  )
  assert.ok(snapPostSigkill.pausedWorks?.some(w => w.reason === 'interrupted_tools'))

  await waitForResponseText(session.page, 'M2_CRASH_VERIFICATION_ACK', 25_000)
  assert.equal(gateway.getChatRequests().some(r => r.lastUserText.includes('(continue work)')), false)

  const pauseCard = session.page.locator('section.omx-task-dock .omx-pause-card').first()
  await pauseCard.waitFor({ state: 'visible', timeout: 15_000 })
  await recordStep(
    'AC-6',
    'sigkill-needs-verification-pause-card',
    'SIGKILL during active hidden tool/call and inspect TaskActionDock after relaunch',
    'coordination.sqlite cold-recovered interrupted work into needs_verification pause card',
  )

  await pauseCard.locator('button', { hasText: /^(?:继续执行|Continue)$/u }).click()
  const continueReq = await gateway.waitForChatRequest(req => req.lastUserText.includes('(continue work)'), 25_000)
  assert.ok(continueReq.lastUserText.includes('(continue work)'))
  await waitForResponseText(session.page, 'M2_CRASH_RECOVERY_SUMMARY: W_CRASH delivered once.', 30_000)

  const postCrashReqs = gateway.getChatRequests()
  assert.equal(postCrashReqs.filter(verificationNotice).length, 1, 'Notify the caller once per interrupted delivery')
  const finalTurn = postCrashReqs.find(r => r.lastUserText.includes('M2_CRASH_WORK_FINAL_RESULT'))
  assert.equal(
    finalTurn?.messages.filter(m => m.role === 'user' && extractMessageText(m.content).includes('needs verification]')).length,
    1,
    'The caller history must contain one verification notice',
  )
  assert.equal(postCrashReqs.filter(r => r.lastUserText.includes('M2_CRASH_WORK_GOAL')).length, 0, 'Do not replay the interrupted request')
  assert.equal(
    postCrashReqs.filter(r => r.lastUserText.includes('(continue work)')).length,
    1,
    'Resumed work must send (continue work) exactly once',
  )
  assert.equal(
    postCrashReqs.filter(r => r.lastUserText.includes('M2_CRASH_WORK_FINAL_RESULT')).length,
    1,
    'Resumed work must deliver final result to Main Bot exactly once',
  )
  assert.equal(
    postCrashReqs.filter(r => r.lastUserText.includes('M2_W1_FINAL_RESULT') || r.lastUserText.includes('M2_W2_FINAL_RESULT')).length,
    0,
    'Prior completed #W1/#W2 must NEVER double-deliver after SIGKILL restart',
  )

  // Step 6.6: Dual-theme, portaled .omx-task-popover & TaskReportModal, and 390px narrow layout matrix
  // (fullParity only; Golden mode relies on M1 smoke + bot-team-ui.e2e.test.js)
  if (fullParity) {
    for (const theme of ['light', 'dark'] as const) {
      const isDark = theme === 'dark'
      await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })
      const themePopover = await openTaskPopover(session.page)
      const popGeom = await themePopover.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return {
          parentTag: el.parentElement?.tagName ?? '',
          width: rect.width,
          height: rect.height,
          right: rect.right,
          bottom: rect.bottom,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          bg: style.backgroundColor,
        }
      })
      assert.equal(popGeom.parentTag, 'BODY', '.omx-task-popover must portal to document.body')
      assert.ok(popGeom.right <= popGeom.innerWidth && popGeom.bottom <= popGeom.innerHeight)
      assert.notEqual(popGeom.bg, 'rgba(0, 0, 0, 0)')
      assert.notEqual(popGeom.bg, 'transparent')
      await recordStep(
        'AC-6',
        `task-popover-${theme}-1440`,
        `Inspect portaled .omx-task-popover at 1440x900 (${theme} theme)`,
        `Portaled to BODY, opaque bg (${popGeom.bg}), inside viewport`,
      )
      if (theme === 'dark') {
        const darkReportBtn = themePopover.locator('button', { hasText: /^(?:查看报告|View report)$/u }).first()
        await darkReportBtn.click()
        const darkReportPre = session.page.locator('[role="dialog"] .omx-report-pre').first()
        await darkReportPre.waitFor({ state: 'visible', timeout: 10_000 })
        await recordStep(
          'AC-6',
          'task-report-dark-1440',
          'Inspect TaskReportModal at 1440x900 (dark theme)',
          'TaskReportModal renders with opaque surface and report content in dark theme',
        )
        await session.page.locator('[role="dialog"]').last().locator('button', { hasText: /^(?:关闭|Close)$/u }).click()
        await darkReportPre.waitFor({ state: 'hidden', timeout: 10_000 })
      } else {
        await session.page.keyboard.press('Escape')
        await themePopover.waitFor({ state: 'hidden', timeout: 5_000 })
      }

      // Narrow 390px viewport check with open portaled .omx-task-popover
      await inspectOverlayAndLayout(session.page, isDark, { width: 390, height: 844 })
      const narrowPopover = await openTaskPopover(session.page)
      const narrowGeom = await narrowPopover.evaluate(el => {
        const rect = el.getBoundingClientRect()
        return {
          left: rect.left,
          right: rect.right,
          width: rect.width,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }
      })
      assert.ok(narrowGeom.left >= 0 && narrowGeom.right <= 390, `Narrow popover out of bounds: ${JSON.stringify(narrowGeom)}`)
      assert.ok(narrowGeom.scrollWidth <= 390, `Narrow 390px horizontal overflow: ${JSON.stringify(narrowGeom)}`)
      await recordStep(
        'AC-6',
        `task-popover-${theme}-390`,
        `Inspect portaled .omx-task-popover at 390x844 narrow viewport (${theme} theme)`,
        `Popover clamped within 390px (${narrowGeom.left}..${narrowGeom.right}), scrollWidth=${narrowGeom.scrollWidth}`,
      )
      await session.page.keyboard.press('Escape')
      await narrowPopover.waitFor({ state: 'hidden', timeout: 5_000 })

      await inspectOverlayAndLayout(session.page, isDark, { width: 1440, height: 900 })
    }

    await session.page.emulateMedia({ colorScheme: 'light' })
  }

  return {
    finalSession: session,
    mainBotId,
    plannerId: planner.id,
    directorId: director.id,
    storyboardId: storyboard.id,
    outsideAllowFile,
    outsideDenyFile,
    outsideCrashFile,
  }
}
