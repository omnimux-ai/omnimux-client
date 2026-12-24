import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { createApprovalsService } from './approvals.js'
import { ESCALATION, installExtraFolders } from './extra-folders.js'

test('approvals intercept hidden Bot task approvals after extraFolders, track coordDb wait, and resolve via Hub', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-appr-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  const extraDir = join(root, 'extra')
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(extraDir, { recursive: true })

  const db = openCoordinationDb({ path: join(root, 'coordination.sqlite') })
  t.after(() => db.close())

  db.createWork({
    workId: 'task:t1',
    botId: 'bot1',
    kind: 'task',
    logicalAddress: 'task:t1',
    status: 'running',
    sessionId: 'sess-task-1',
  })

  const handlers = new Map()
  const events = []
  let stateChanges = 0

  const bot = { id: 'bot1', name: 'Worker', workspaceId: 'ws', extraDirs: [extraDir], sessionId: 'sess-fg', tasks: [{ id: 't1', sessionId: 'sess-task-1', title: 'Audit', status: 'running' }] }
  const owners = new Map([
    ['sess-fg', { bot, foreground: true }],
    ['sess-task-1', { bot, task: bot.tasks[0] }],
  ])
  const state = { bots: { bot1: bot }, rooms: {} }

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => {
        const cur = handlers.get(event) ?? []
        handlers.set(event, cur.filter(x => x !== fn))
      }
    },
    get(name) {
      if (name === 'fs') return { resolve: async (_ctx, p) => p }
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: teamDir }) }
      return undefined
    },
    logger: { warn() {} },
  }

  // Mount approvals BEFORE extraFolders so extraFolders prepends ahead of approvals!
  const approvals = createApprovalsService(ctx, {
    ownerOf: sid => owners.get(sid),
    getCoordDb: () => db,
    getReadOnly: () => false,
    onApprovalEvent: payload => events.push(payload),
    onStateChanged: () => { stateChanges += 1 },
  })
  const extraFolders = installExtraFolders(ctx, {
    getState: () => state,
    ownerOf: sid => owners.get(sid),
    getTeamDir: () => teamDir,
  })
  t.after(() => {
    extraFolders.close()
    approvals.close()
  })

  const runApprovalChain = (req) => {
    const chain = [...(handlers.get('approval/request') ?? [])]
    let nextCalled = false
    const finalNext = () => { nextCalled = true; return Promise.resolve('foreground-next') }
    const res = chain.reduceRight((next, fn) => () => fn(req, next), finalNext)()
    return { promise: res, wasNextCalled: () => nextCalled }
  }

  // 1. Foreground Bot chat passes through untouched via next()
  const fgCheck = runApprovalChain({ agent: { id: 'sess-fg', session: { id: 'sess-fg' } }, request: { kind: 'shell', command: 'echo hi' } })
  assert.equal(await fgCheck.promise, 'foreground-next')
  assert.equal(fgCheck.wasNextCalled(), true)

  // 2. Covered extraDir file escalation on background task is auto-allowed by extraFolders first (never hitting hidden approval card)
  const [onToolsExecute] = handlers.get('tools/execute')
  const taskAgent = { id: 'sess-task-1', session: { id: 'sess-task-1', header: { cwd: teamDir } } }
  let extraRes
  await onToolsExecute({
    agent: taskAgent,
    name: 'write',
    callId: 'call-extra',
    arguments: { file_path: join(extraDir, 'notes.txt'), sandbox_permissions: 'danger-full-access' },
  }, async () => {
    extraRes = await runApprovalChain({ agent: taskAgent, callId: 'call-extra', reason: `${ESCALATION} write file` }).promise
  })
  assert.equal(extraRes, 'allowed-once')
  assert.equal(approvals.approvalsView().length, 0)

  // 3. Uncovered command escalation on hidden background task intercepts cleanly, creates wait (wake: false), emits event, and resolves
  const pendingReq = runApprovalChain({
    agent: taskAgent,
    toolName: 'shell',
    reason: 'Run git status',
  })
  await Promise.resolve()
  const open = approvals.approvalsView()
  assert.equal(open.length, 1)
  assert.equal(open[0].botId, 'bot1')
  assert.equal(open[0].taskId, 't1')
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'opened')
  assert.equal(approvals.waitsForApproval('sess-task-1'), true)
  assert.equal(db.listWaits({ workId: 'task:t1', status: 'open' }).length, 1)

  const resolved = approvals.resolveApproval(open[0].id, 'allow')
  assert.equal(resolved.outcome, 'allowed-once')
  assert.equal(await pendingReq.promise, 'allowed-once')
  assert.equal(approvals.approvalsView().length, 0)
  assert.equal(approvals.waitsForApproval('sess-task-1'), false)
  // No wake injected for approval resolution (wait cleared silently / non-waking)
  assert.equal(db.listInbox('task:t1', { unreadOnly: true }).length, 0)
  assert.ok(stateChanges >= 2)

  // 4. Cancellation on task_stop / stopBot rejects pending approval cleanly
  const cancelledReq = runApprovalChain({
    agent: { id: 'sess-task-1', session: { id: 'sess-task-1' } },
    request: { kind: 'shell', command: 'rm -rf something' },
  })
  assert.equal(approvals.cancelApprovalsForSession('sess-task-1'), 1)
  assert.equal(await cancelledReq.promise, 'cancelled')
})

test('approvals ignore archived, blocked, and switching segments, resolve active subagents, and guard onApprovalRejected', async () => {
  const handlers = new Map()
  const rejectedCalls = []
  const events = []
  const state = { switching: { 'sess-switching-key': true } }
  const owners = new Map([
    ['sess-archived', { bot: { id: 'b1' }, task: { id: 't1', title: 'Archived' }, archived: true }],
    ['sess-blocked', { bot: { id: 'b1' }, task: { id: 't2', title: 'Blocked' }, blocked: true }],
    ['sess-switching', { bot: { id: 'b1' }, task: { id: 't3', title: 'Switching' }, switching: true }],
    ['sess-switching-key', { bot: { id: 'b1' }, task: { id: 't4', title: 'Switching Key' } }],
    ['sess-parent', { bot: { id: 'b1' }, task: { id: 't5', title: 'Parent Task' } }],
  ])

  const ctx = {
    on(event, fn) {
      const list = handlers.get(event) ?? []
      list.push(fn)
      handlers.set(event, list)
      return () => {}
    },
    agents: {
      get: id => (id === 'sess-parent'
        ? { id: 'sess-parent', session: { id: 'sess-parent', header: { id: 'sess-parent', origin: 'primary' } } }
        : undefined),
    },
  }
  const approvals = createApprovalsService(ctx, {
    ownerOf: sid => owners.get(sid),
    getState: () => state,
    onApprovalEvent: ev => events.push(ev),
    onApprovalRejected: payload => rejectedCalls.push(payload),
  })

  const chain = [...(handlers.get('approval/request') ?? [])]
  const runChain = payload => chain.reduceRight((next, fn) => () => fn(payload, next), () => Promise.resolve('fallback'))()

  for (const sid of ['sess-archived', 'sess-blocked', 'sess-switching', 'sess-switching-key']) {
    const out = await runChain({
      agent: { id: sid, session: { id: sid } },
      request: { kind: 'shell', command: 'echo test' },
    })
    assert.equal(out, 'fallback')
    assert.equal(approvals.approvalsView().length, 0)
  }

  // Subagent inherits active parent task owner:
  // 1) Rejection while parent is active notifies `onApprovalRejected` via `ownerSessionId`.
  const activeSubPromise = runChain({
    agent: {
      id: 'sess-sub-active',
      session: { id: 'sess-sub-active', header: { id: 'sess-sub-active', origin: 'subagent', parentSession: 'sess-parent' } },
    },
    request: { kind: 'shell', command: 'echo sub active' },
  })
  assert.equal(approvals.approvalsView().length, 1)
  const activeItem = approvals.approvalsView()[0]
  assert.equal(activeItem.botId, 'b1')
  assert.equal(activeItem.taskId, 't5')
  assert.equal(activeItem.ownerSessionId, undefined)
  await approvals.resolveApproval(activeItem.id, 'reject', { reason: 'denied while active' })
  assert.equal(await activeSubPromise, 'rejected')
  assert.equal(rejectedCalls.length, 1)
  assert.equal(rejectedCalls[0].approval.botId, 'b1')
  assert.equal(rejectedCalls[0].approval.taskId, 't5')
  assert.equal(rejectedCalls[0].approval.ownerSessionId, undefined)
  assert.equal(rejectedCalls[0].ownerSessionId, 'sess-parent')
  assert.equal(rejectedCalls[0].reason, 'denied while active')

  // 2) If parent turns blocked before rejection settles, `onApprovalRejected` is suppressed.
  const subPromise = runChain({
    agent: {
      id: 'sess-sub',
      session: { id: 'sess-sub', header: { id: 'sess-sub', origin: 'subagent', parentSession: 'sess-parent' } },
    },
    request: { kind: 'shell', command: 'echo sub' },
  })
  assert.equal(approvals.approvalsView().length, 1)
  const item = approvals.approvalsView()[0]
  assert.equal(item.botId, 'b1')
  assert.equal(item.taskId, 't5')

  owners.set('sess-parent', { ...owners.get('sess-parent'), blocked: true })
  await approvals.resolveApproval(item.id, 'reject', { reason: 'denied after block' })
  assert.equal(await subPromise, 'rejected')
  assert.equal(rejectedCalls.length, 1)
  approvals.close()
})
