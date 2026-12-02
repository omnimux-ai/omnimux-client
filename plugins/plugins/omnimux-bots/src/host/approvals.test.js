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
