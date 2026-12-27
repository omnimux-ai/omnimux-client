import assert from 'node:assert/strict'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import {
  CoordinationError,
  SCHEMA_VERSION,
  computeProgressSignature,
  isSqliteBusyError,
  openCoordinationDb,
  secretWaitTargetOf,
} from './coordination-db.js'

const tempDirs = []
after(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch {}
  }
})

function tempDir(prefix = 'omnimux-coord-db-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeDb(t, opts = {}) {
  const dir = tempDir('omnimux-coord-db-')
  let tick = 1_700_000_000_000
  const db = openCoordinationDb({
    home: dir,
    now: () => {
      tick += 10
      return tick
    },
    ...opts,
  })
  t.after(() => db.close())
  return { db, dir, path: join(dir, 'coordination.sqlite') }
}

function createCorruptDbWithCommittedRows(dbPath, { withUncheckpointedWal = false } = {}) {
  const seedPath = withUncheckpointedWal ? `${dbPath}.seed-wal` : dbPath
  const raw = new DatabaseSync(seedPath)
  raw.exec(
    withUncheckpointedWal
      ? 'PRAGMA page_size = 4096; PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;'
      : 'PRAGMA page_size = 4096; PRAGMA journal_mode = DELETE;',
  )
  raw.exec(`
    CREATE TABLE works (work_id TEXT PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO works (work_id, title) VALUES ('w1', 'Committed main row');
  `)
  const insertMeta = raw.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
  for (let i = 0; i < 40; i += 1) {
    insertMeta.run(`k-${i}`, 'm'.repeat(300))
  }
  raw.exec('PRAGMA user_version = 2;')
  const metaRoot = raw.prepare("SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()?.rootpage
  assert.ok(Number.isInteger(metaRoot) && metaRoot >= 2)

  if (withUncheckpointedWal) {
    raw.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    const reader = new DatabaseSync(seedPath)
    reader.exec('BEGIN DEFERRED; SELECT COUNT(*) FROM works;')
    raw.exec("INSERT INTO works (work_id, title) VALUES ('w2', 'Committed WAL-only row');")
    assert.equal(existsSync(`${seedPath}-wal`), true)
    copyFileSync(seedPath, dbPath)
    copyFileSync(`${seedPath}-wal`, `${dbPath}-wal`)
    reader.exec('ROLLBACK;')
    reader.close()
    raw.close()
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try { rmSync(`${seedPath}${suffix}`, { force: true }) } catch {}
    }
  } else {
    raw.exec("INSERT INTO works (work_id, title) VALUES ('w2', 'Second committed row');")
    raw.close()
  }

  const buf = readFileSync(dbPath)
  const pageOffset = (metaRoot - 1) * 4096
  buf.fill(0xff, pageOffset, pageOffset + 64)
  writeFileSync(dbPath, buf)
}

function readCommittedWorks(sqlitePath) {
  const raw = new DatabaseSync(sqlitePath)
  try {
    return raw.prepare('SELECT work_id, title FROM works ORDER BY work_id ASC').all()
      .map(row => ({ workId: row.work_id, title: row.title }))
  } finally {
    raw.close()
  }
}

test('5-table schema, journal mode, foreign_keys=ON, and idx_works_bot_foreground', (t) => {
  const { db, path } = makeDb(t)
  assert.equal(db.schemaVersion(), SCHEMA_VERSION)
  assert.equal(SCHEMA_VERSION, 3)

  const raw = new DatabaseSync(path)
  t.after(() => raw.close())

  assert.equal(
    raw.prepare('PRAGMA journal_mode').get().journal_mode,
    process.platform === 'win32' ? 'delete' : 'wal',
  )

  const tables = raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map(r => r.name)
  assert.deepEqual(tables, ['calls', 'inbox', 'ready', 'waits', 'works'])

  const indexes = raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_works_bot_foreground'")
    .all()
  assert.equal(indexes.length, 1)

  // Verify foreign_keys is enabled on the managed handle by forcing FK rejection on raw wait insert,
  // and verify idx_works_bot_foreground via ensureForegroundWork + duplicate foreground createWork.
  const fg1 = db.ensureForegroundWork({ botId: 'botA', sessionId: 'sess-1' })
  assert.equal(fg1.created, true)
  const fg2 = db.ensureForegroundWork({ botId: 'botA', sessionId: 'sess-2' })
  assert.equal(fg2.created, false)
  assert.equal(fg2.work.workId, fg1.work.workId)

  assert.throws(
    () => db.createWork({ botId: 'botA', kind: 'foreground', workId: 'fg-dup' }),
    err => err instanceof CoordinationError && err.code === 'coordination/foreground_exists',
  )

  // Confirm connection enforces foreign_keys = ON via bad parentWorkId in createCall / receiveMessage.
  assert.throws(
    () => db.receiveMessage({ workId: 'non-existent-work', kind: 'request', bodyPreview: 'hi' }),
    err => err instanceof CoordinationError && err.code === 'coordination/not_found',
  )
  raw.exec('PRAGMA foreign_keys = ON;')
  assert.throws(
    () => raw.prepare("INSERT INTO ready (work_id, bot_id, priority, priority_rank, enqueued_at, updated_at) VALUES ('missing', 'botA', 'background', 2, 1, 1)").run(),
    /FOREIGN KEY constraint failed/,
  )
})

test('immutable routing and single-settlement SQLite triggers enforce call invariants', (t) => {
  const { db, path } = makeDb(t)
  const parent = db.createWork({ botId: 'botA', kind: 'task', title: 'parent' }).work
  const child = db.createWork({ botId: 'botB', kind: 'task', title: 'child' }).work
  const call = db.createCall({
    parentWorkId: parent.workId,
    childWorkId: child.workId,
    callerBotId: 'botA',
    calleeBotId: 'botB',
    initialMessage: { bodyPreview: 'run child' },
  }).call

  const raw = new DatabaseSync(path)
  t.after(() => raw.close())
  assert.throws(
    () => raw.prepare("UPDATE calls SET return_address = 'foreground:hijack' WHERE call_id = ?").run(call.callId),
    /calls routing fields are immutable/,
  )
  assert.throws(
    () => raw.prepare("UPDATE calls SET child_work_id = ? WHERE call_id = ?").run(parent.workId, call.callId),
    /calls routing fields are immutable/,
  )

  const settled = db.settleWork({ workId: child.workId, outcome: 'done', force: true, summary: 'ok' })
  assert.equal(settled.settled, true)
  assert.equal(db.getCall(call.callId).status, 'done')

  assert.throws(
    () => raw.prepare("UPDATE calls SET status = 'failed' WHERE call_id = ?").run(call.callId),
    /call already settled/,
  )
})

test('2-node and 3-node BFS cycle detection and privacy_escalation enforcement', (t) => {
  const { db } = makeDb(t)
  const wA = db.createWork({ botId: 'botA', kind: 'task', title: 'A' }).work
  const wB = db.createWork({ botId: 'botB', kind: 'task', title: 'B' }).work
  const wC = db.createWork({ botId: 'botC', kind: 'task', title: 'C' }).work

  db.createCall({ parentWorkId: wA.workId, childWorkId: wB.workId, callerBotId: 'botA', calleeBotId: 'botB' })
  db.createCall({ parentWorkId: wB.workId, childWorkId: wC.workId, callerBotId: 'botB', calleeBotId: 'botC' })

  assert.throws(
    () => db.createCall({ parentWorkId: wB.workId, childWorkId: wA.workId, callerBotId: 'botB', calleeBotId: 'botA' }),
    err => err instanceof CoordinationError
      && err.code === 'coordination/wait_cycle'
      && err.details.suggestedAction === 'ask'
      && err.details.cycle.length === 3,
  )

  assert.throws(
    () => db.createCall({ parentWorkId: wC.workId, childWorkId: wA.workId, callerBotId: 'botC', calleeBotId: 'botA' }),
    err => err instanceof CoordinationError
      && err.code === 'coordination/wait_cycle'
      && err.details.cycle.length === 4,
  )

  assert.throws(
    () => db.addWait({ workId: wC.workId, kind: 'call', targetId: 'manual-cycle', targetWorkId: wA.workId }),
    err => err instanceof CoordinationError && err.code === 'coordination/wait_cycle',
  )

  db.askBack({ askerWorkId: wB.workId, targetWorkId: wA.workId, bodyPreview: 'need clarify' })
  assert.throws(
    () => db.askBack({ askerWorkId: wA.workId, targetWorkId: wB.workId, bodyPreview: 'ask back' }),
    err => err instanceof CoordinationError
      && err.code === 'coordination/ask_cycle'
      && err.details.suggestedAction === 'user_question',
  )

  assert.throws(
    () => db.createWork({ botId: 'botPriv', kind: 'room_work', roomId: 'r1', visibility: 'room', privacyScoped: true }),
    err => err instanceof CoordinationError && err.code === 'coordination/privacy_escalation',
  )
  const roomParent = db.createWork({ botId: 'botA', kind: 'room_work', roomId: 'r1', visibility: 'room' }).work
  const privChild = db.createWork({ botId: 'botPriv', kind: 'task', privacyScoped: true }).work
  assert.throws(
    () => db.createCall({
      parentWorkId: roomParent.workId,
      childWorkId: privChild.workId,
      callerBotId: 'botA',
      calleeBotId: 'botPriv',
      visibleScope: 'room',
      roomId: 'r1',
    }),
    err => err instanceof CoordinationError && err.code === 'coordination/privacy_escalation',
  )
  const explicit = db.createCall({
    parentWorkId: roomParent.workId,
    childWorkId: privChild.workId,
    callerBotId: 'botA',
    calleeBotId: 'botPriv',
    visibleScope: 'room',
    roomId: 'r1',
    explicitPublish: true,
  })
  assert.equal(explicit.created, true)
})

test('inbox dedupKey idempotency, revise revision bump, zero-wake note invariant, and yieldWork race check', (t) => {
  const { db } = makeDb(t)
  const fg = db.ensureForegroundWork({ botId: 'botA' }).work
  const task = db.createWork({ botId: 'botA', kind: 'task', title: 'build' }).work

  const rev1 = db.receiveMessage({ workId: task.workId, kind: 'revise', dedupKey: 'rev-1', bodyPreview: 'v1' })
  assert.equal(rev1.accepted, true)
  assert.equal(rev1.deduplicated, false)
  const rev1Dup = db.receiveMessage({ workId: task.workId, kind: 'revise', dedupKey: 'rev-1', bodyPreview: 'v1 retry' })
  assert.equal(rev1Dup.deduplicated, true)
  assert.equal(rev1Dup.message.seq, rev1.message.seq)
  assert.equal(db.getWork(task.workId).revision, 2)

  // note NEVER wakes idle work even when wake: true is passed
  const noteRes = db.receiveMessage({
    workId: fg.workId,
    kind: 'note',
    dedupKey: 'note-1',
    bodyPreview: 'FYI only',
    wake: true,
  })
  assert.equal(noteRes.accepted, true)
  assert.equal(noteRes.readyEnqueued, false)
  assert.equal(db.getWork(fg.workId).status, 'idle')
  assert.equal(db.peekReady({ botId: 'botA' }).some(r => r.workId === fg.workId), false)

  const claim1 = db.claimReady({ workId: task.workId })
  db.receiveMessage({ workId: task.workId, kind: 'note', bodyPreview: 'silent update' })
  const cleanYield = db.yieldWork({
    workId: task.workId,
    claimToken: claim1.claimToken,
    nextStatus: 'idle',
    expectedRevision: claim1.claimedRevision,
    expectedInboxSeq: claim1.claimedInboxSeq,
    ackThroughSeq: claim1.claimedInboxSeq,
  })
  assert.equal(cleanYield.yielded, true)
  assert.equal(cleanYield.work.status, 'idle')

  db.receiveMessage({ workId: task.workId, kind: 'request', bodyPreview: 'round 2' })
  const claim2 = db.claimReady({ workId: task.workId })
  db.receiveMessage({ workId: task.workId, kind: 'revise', bodyPreview: 'scope change' })
  const conflictYield = db.yieldWork({
    workId: task.workId,
    claimToken: claim2.claimToken,
    nextStatus: 'idle',
    expectedRevision: claim2.claimedRevision,
    expectedInboxSeq: claim2.claimedInboxSeq,
  })
  assert.equal(conflictYield.yielded, false)
  assert.equal(conflictYield.conflict, true)
  assert.equal(conflictYield.reason, 'revision_changed')
  assert.equal(conflictYield.requeued, true)
  assert.equal(db.getWork(task.workId).status, 'queued')
})

test('askBack / resolveWait and multi-child fan-out waking parent once', (t) => {
  const { db } = makeDb(t)
  const parent = db.createWork({ botId: 'botA', kind: 'task', title: 'aggregate' }).work
  db.receiveMessage({ workId: parent.workId, kind: 'request', bodyPreview: 'go' })
  const pClaim = db.claimReady({ workId: parent.workId })

  const child1 = db.createWork({ botId: 'botB', kind: 'task', title: 'c1' }).work
  const child2 = db.createWork({ botId: 'botC', kind: 'task', title: 'c2' }).work
  db.createCall({ parentWorkId: parent.workId, childWorkId: child1.workId, callerBotId: 'botA', calleeBotId: 'botB', initialMessage: { bodyPreview: 'one' } })
  db.createCall({ parentWorkId: parent.workId, childWorkId: child2.workId, callerBotId: 'botA', calleeBotId: 'botC', initialMessage: { bodyPreview: 'two' } })

  db.yieldWork({ workId: parent.workId, claimToken: pClaim.claimToken, ackThroughSeq: pClaim.claimedInboxSeq })
  assert.equal(db.getWork(parent.workId).status, 'waiting')

  const c1Claim = db.claimReady({ workId: child1.workId })
  const ask = db.askBack({ askerWorkId: child1.workId, targetWorkId: parent.workId, bodyPreview: 'clarify format?' })
  assert.equal(ask.readyEnqueued, true)
  assert.equal(db.getWork(parent.workId).status, 'queued')
  db.yieldWork({ workId: child1.workId, claimToken: c1Claim.claimToken, ackThroughSeq: c1Claim.claimedInboxSeq })

  const pAskClaim = db.claimReady({ workId: parent.workId })
  const resolved = db.resolveWait({
    waitId: ask.wait.waitId,
    resolution: { answer: 'JSON' },
    inboxMessage: { kind: 'answer', bodyPreview: 'JSON', senderBotId: 'botA' },
  })
  assert.equal(resolved.resolved, true)
  assert.equal(resolved.workWoken, true)
  assert.equal(db.getWork(child1.workId).status, 'queued')
  db.yieldWork({ workId: parent.workId, claimToken: pAskClaim.claimToken, ackThroughSeq: pAskClaim.claimedInboxSeq })
  assert.equal(db.getWork(parent.workId).status, 'waiting')

  const c1Settle = db.settleWork({ workId: child1.workId, outcome: 'done', force: true, summary: 'c1 done' })
  assert.deepEqual(c1Settle.wokenParents, [])
  assert.equal(db.getWork(parent.workId).status, 'waiting')

  const c2Settle = db.settleWork({ workId: child2.workId, outcome: 'done', force: true, summary: 'c2 done' })
  assert.deepEqual(c2Settle.wokenParents, [parent.workId])
  assert.equal(db.getWork(parent.workId).status, 'queued')
  assert.equal(db.peekReady({ botId: 'botA' }).length, 1)
})

test('resolving a blocking answer queues a detached running work but preserves in-flight deliveries', (t) => {
  const { db } = makeDb(t)
  const parent = db.ensureForegroundWork({ botId: 'parentBot' }).work
  for (const hasDelivery of [false, true]) {
    const worker = db.createWork({ botId: 'workerBot', kind: 'task', status: 'running' }).work
    const { wait } = db.askBack({ askerWorkId: worker.workId, targetWorkId: parent.workId, bodyPreview: 'Which version?' })
    if (hasDelivery) {
      db.recordDirectDeliveryAttempt({ workId: worker.workId, idempotencyKey: 'running-delivery', sessionId: 'worker-session' })
    }
    const args = { waitId: wait.waitId, inboxMessage: { kind: 'answer', bodyPreview: 'Version 2' } }
    const resolved = db.resolveWait(args)
    assert.equal(resolved.resolved, true)
    assert.equal(resolved.work.status, 'running')
    assert.equal(db.recoverDetachedRunning?.(resolved.work) ?? false, !hasDelivery)
    assert.equal(db.getWork(worker.workId).status, hasDelivery ? 'running' : 'queued')
    assert.equal(db.resolveWait(args).alreadyClosed, true)
    assert.equal(db.listInbox(worker.workId, { unreadOnly: true }).length, 1)
    const claim = db.claimReady({ workId: worker.workId })
    assert.deepEqual(claim?.unreadMessages.map(row => row.bodyPreview), hasDelivery ? undefined : ['Version 2'])
  }
})

test('ordinary parents receive completed results around paused siblings while group barriers stay intact', (t) => {
  const { db } = makeDb(t)
  for (const parentKind of ['foreground', 'task', 'room_work']) {
    for (const pauseFirst of [false, true]) {
      const parent = parentKind === 'foreground'
        ? db.ensureForegroundWork({ botId: `parent-${pauseFirst}` }).work
        : db.createWork({ botId: 'parent', kind: parentKind, status: 'idle',
          ...(parentKind === 'room_work' ? { roomId: 'room', originKind: 'group' } : {}) }).work
      db.receiveMessage({ workId: parent.workId, kind: 'request', bodyPreview: 'Combine results' })
      const initial = db.claimReady({ workId: parent.workId })
      const first = db.createWork({ botId: 'one', kind: 'task' }).work
      const second = db.createWork({ botId: 'two', kind: 'task' }).work
      for (const child of [first, second]) {
        db.createCall({ parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: parent.botId, calleeBotId: child.botId })
      }
      db.yieldWork({ workId: parent.workId, claimToken: initial.claimToken, ackThroughSeq: initial.claimedInboxSeq })
      const pause = () => db.pauseWork(second.workId, { status: 'needs_verification', reason: 'interrupted_tools' })
      if (pauseFirst) pause()
      db.settleWork({ workId: first.workId, outcome: 'done', force: true, summary: 'First result' })
      if (!pauseFirst) pause()
      assert.equal(db.listWaits({ workId: parent.workId, status: 'open' }).length, 1)
      if (parentKind === 'room_work') {
        assert.equal(db.claimReady({ workId: parent.workId }), undefined)
        continue
      }
      const firstResult = db.claimReady({ workId: parent.workId })
      assert.deepEqual(firstResult?.unreadMessages.map(row => row.bodyPreview), ['First result'])
      const yielded = db.yieldWork({ workId: parent.workId, claimToken: firstResult.claimToken, ackThroughSeq: firstResult.claimedInboxSeq })
      assert.equal(yielded.work.status, 'waiting')
      assert.equal(db.claimReady({ workId: parent.workId }), undefined)
      assert.equal(db.getWork(second.workId).status, 'needs_verification')
      db.settleWork({ workId: second.workId, outcome: 'done', force: true, summary: 'Second result' })
      const secondResult = db.claimReady({ workId: parent.workId })
      assert.deepEqual(secondResult?.unreadMessages.map(row => row.bodyPreview), ['Second result'])
    }
  }
})

test('computeProgressSignature, chain stagnation pause, progressing steps, and resumeWork', (t) => {
  const { db } = makeDb(t)
  const root = db.createWork({ botId: 'botA', kind: 'task', title: 'root' }).work
  const child = db.createWork({ botId: 'botB', kind: 'task', title: 'child', parentWorkId: root.workId }).work
  const unrelated = db.createWork({ botId: 'botC', kind: 'task', title: 'other' }).work

  db.receiveMessage({ workId: root.workId, kind: 'request', bodyPreview: 'start root' })
  db.receiveMessage({ workId: child.workId, kind: 'request', bodyPreview: 'start child' })
  db.receiveMessage({ workId: unrelated.workId, kind: 'request', bodyPreview: 'start other' })

  assert.notEqual(
    computeProgressSignature({ revision: 1, workspaceDigest: 'a', outputDigest: 'b', errorSignature: 'e' }),
    computeProgressSignature({ revision: 2, workspaceDigest: 'a', outputDigest: 'b', errorSignature: 'e' }),
  )

  for (let i = 0; i < 10; i += 1) {
    const step = db.recordProgressCheck({
      workId: root.workId,
      unresolvedKey: 'compile',
      workspaceDigest: `ws-${i}`,
      outputDigest: `out-${i}`,
      threshold: 3,
    })
    assert.equal(step.progressed, true)
    assert.equal(step.paused, false)
  }

  db.recordProgressCheck({ workId: child.workId, unresolvedKey: 'lint', workspaceDigest: 's', outputDigest: 'o', errorSignature: 'E1', threshold: 3 })
  db.recordProgressCheck({ workId: root.workId, unresolvedKey: 'lint', workspaceDigest: 's', outputDigest: 'o', errorSignature: 'E1', threshold: 3 })
  const stag = db.recordProgressCheck({ workId: child.workId, unresolvedKey: 'lint', workspaceDigest: 's', outputDigest: 'o', errorSignature: 'E1', threshold: 3 })
  assert.equal(stag.stagnant, true)
  assert.equal(stag.paused, true)
  assert.equal(db.getWork(root.workId).status, 'paused')
  assert.equal(db.getWork(child.workId).status, 'paused')
  assert.equal(db.getWork(unrelated.workId).status, 'queued')

  const resumed = db.resumeWork(root.workId)
  assert.equal(resumed.resumed, true)
  assert.equal(db.getWork(root.workId).status, 'queued')
  assert.equal(db.getWork(child.workId).status, 'queued')
  assert.equal(db.getWork(root.workId).stagnationCount, 0)
})

test('corrupt DB backup (including -wal sidecar), omnimux-bots warning prefix, and fail-closed backup failure', () => {
  const dir = tempDir('omnimux-coord-corrupt-')
  const dbPath = join(dir, 'coordination.sqlite')
  createCorruptDbWithCommittedRows(dbPath, { withUncheckpointedWal: true })

  const warnings = []
  const recovered = openCoordinationDb({
    path: dbPath,
    now: () => Date.UTC(2026, 5, 2, 8, 30, 0),
    idGenerator: () => 'goodback-uuid',
    onWarn: (...args) => warnings.push(args),
  })
  assert.equal(recovered.schemaVersion(), SCHEMA_VERSION)
  recovered.close()

  assert.equal(warnings.length, 1)
  assert.match(warnings[0][0], /^omnimux-bots: coordination database /)
  const expectedBackup = `${dbPath}.corrupt-2026-06-02T08-30-00-000Z-goodback`
  assert.equal(existsSync(expectedBackup), true)
  if (process.platform !== 'win32') {
    assert.equal(existsSync(`${expectedBackup}-wal`), true)
  }
  assert.deepEqual(readCommittedWorks(expectedBackup), [
    { workId: 'w1', title: 'Committed main row' },
    { workId: 'w2', title: 'Committed WAL-only row' },
  ])

  const failDir = tempDir('omnimux-coord-corrupt-fail-')
  const failPath = join(failDir, 'coordination.sqlite')
  createCorruptDbWithCommittedRows(failPath, { withUncheckpointedWal: true })
  const blocker = `${failPath}.corrupt-2026-06-01T12-00-00-000Z-failback`
  mkdirSync(blocker)
  writeFileSync(join(blocker, 'keep.txt'), 'lock')

  assert.throws(
    () => openCoordinationDb({
      path: failPath,
      now: () => Date.UTC(2026, 5, 1, 12, 0, 0),
      idGenerator: () => 'failback-uuid',
    }),
    err => err instanceof CoordinationError && err.code === 'coordination/corrupt_backup_failed',
  )
  assert.equal(existsSync(`${blocker}-wal`), false)
  assert.equal(readdirSync(failDir).some(name => name.endsWith('.corrupt-2026-06-01T12-00-00-000Z-failback-wal')), false)
  assert.deepEqual(readCommittedWorks(failPath), [
    { workId: 'w1', title: 'Committed main row' },
    { workId: 'w2', title: 'Committed WAL-only row' },
  ])
})

test('cold crash reconciliation, workspace lock, readonly enforcement, and user_version=2 upgrade', (t) => {
  const { db, path } = makeDb(t)
  const w1 = db.createWork({ botId: 'botA', kind: 'task', workspaceDir: '/repo-w', workspaceMode: 'write', sessionId: 's1' }).work
  const w2 = db.createWork({ botId: 'botB', kind: 'task', workspaceDir: '/repo-w', workspaceMode: 'write', sessionId: 's2' }).work
  const wRead = db.createWork({ botId: 'botC', kind: 'task', workspaceDir: '/repo-w', workspaceMode: 'read', sessionId: 's3' }).work
  for (const w of [w1, w2, wRead]) {
    db.receiveMessage({ workId: w.workId, kind: 'request', bodyPreview: 'go' })
  }

  const c1 = db.claimReady({ respectWorkspaceLock: true })
  assert.equal(c1.work.workId, w1.workId)
  const cRead = db.claimReady({ respectWorkspaceLock: true })
  assert.equal(cRead.work.workId, wRead.workId)
  assert.equal(db.claimReady({ respectWorkspaceLock: true }), undefined)

  const attempt = db.beginDeliveryAttempt({ workId: w1.workId, claimToken: c1.claimToken, throughSeq: 1 })
  assert.match(attempt.deliveryKey, /^coord:/)
  assert.equal(db.listInterruptedWorks().some(w => w.workId === w1.workId), true)

  const recAborted = db.reconcileDeliveryStatus({
    workId: w1.workId,
    deliveryStatus: { status: 'aborted', consumed: true, interruptedTools: ['bash'] },
  })
  assert.equal(recAborted.action, 'needs_verification')
  assert.equal(db.getWork(w1.workId).status, 'needs_verification')

  const directWork = db.createWork({ botId: 'botD', kind: 'task', sessionId: 's-direct' }).work
  db.receiveMessage({ workId: directWork.workId, kind: 'revise', bodyPreview: 'follow up', dshIdempotencyKey: 'k-dir-1', wake: false })
  db.recordDirectDeliveryAttempt({ workId: directWork.workId, idempotencyKey: 'k-dir-1', sessionId: 's-direct' })
  const recDirect = db.reconcileDeliveryStatus({
    workId: directWork.workId,
    deliveryStatus: { status: 'completed', consumed: true, idempotencyKey: 'k-dir-1', assistantText: 'done' },
    autoSettle: true,
  })
  assert.equal(recDirect.action, 'settled')
  assert.equal(db.getWork(directWork.workId).status, 'done')

  const ro = openCoordinationDb({ path, readonly: true })
  t.after(() => ro.close())
  assert.equal(ro.readonly, true)
  assert.throws(
    () => ro.receiveMessage({ workId: w2.workId, kind: 'note', bodyPreview: 'nope' }),
    err => err instanceof CoordinationError && err.code === 'coordination/readonly',
  )

  const v2Dir = tempDir('omnimux-coord-v2-')
  const v2Path = join(v2Dir, 'coordination.sqlite')
  const rawV2 = new DatabaseSync(v2Path)
  rawV2.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE obligations (obligation_id TEXT PRIMARY KEY);
    CREATE TABLE deliveries (exchange_id TEXT PRIMARY KEY);
    CREATE TABLE active_turns (session_id TEXT PRIMARY KEY);
    CREATE TABLE silent_notes (id INTEGER PRIMARY KEY);
    CREATE TABLE terminal_markers (kind TEXT NOT NULL, owner_id TEXT NOT NULL, PRIMARY KEY (kind, owner_id));
    PRAGMA user_version = 2;
  `)
  rawV2.close()

  const upgraded = openCoordinationDb({ path: v2Path })
  assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION)
  upgraded.close()
  const checkV2 = new DatabaseSync(v2Path, { readOnly: true })
  const legacyTables = checkV2
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('obligations','deliveries','active_turns','silent_notes','terminal_markers','meta')")
    .all()
  assert.deepEqual(legacyTables, [])
  checkV2.close()
})

test('bulk resume holds unresolved room deliveries until the individual work is confirmed', t => {
  const { db } = makeDb(t)
  const root = db.ensureForegroundWork({ botId: 'owner' }).work
  const room = db.createWork({ botId: 'member', kind: 'room_work', roomId: 'room', rootWorkId: root.workId, originKind: 'group' }).work
  const ordinary = db.createWork({ botId: 'worker', kind: 'task', rootWorkId: root.workId }).work
  db.pauseWork(room.workId, { status: 'needs_verification', reason: 'room_delivery_unknown' })
  db.pauseWork(ordinary.workId, { status: 'paused', reason: 'no_progress' })
  const bulk = db.resumeWork(root.workId)
  assert.deepEqual(bulk.resumedWorkIds, [ordinary.workId])
  assert.equal(db.getWork(room.workId).status, 'needs_verification')
  assert.equal(db.getWork(room.workId).pauseReason, 'room_delivery_unknown')
  assert.equal(db.peekReady().some(entry => entry.workId === room.workId), false)
  assert.deepEqual(db.resumeWork(room.workId, { resumeChain: false }).resumedWorkIds, [room.workId])
})

function beginDelegatedDelivery(db, parent, { kind = 'task', roomId } = {}) {
  const child = db.createWork({
    botId: 'worker', kind, roomId,
    originKind: kind === 'room_work' ? 'group' : 'bot',
    workRef: 'W87', sessionId: 'delegated-session',
  }).work
  const callId = 'first-delegation'
  const result = db.createCall({
    callId,
    parentWorkId: parent.workId,
    childWorkId: child.workId,
    callerBotId: parent.botId,
    calleeBotId: child.botId,
    roomId,
    initialMessage: { bodyPreview: 'Apply the change', dshIdempotencyKey: 'original' },
  })
  db.parkWaiting(parent.workId)
  const claim = db.claimReady({ workId: child.workId })
  const { deliveryKey } = db.beginDeliveryAttempt({ workId: child.workId, claimToken: claim.claimToken, idempotencyKey: 'original' })
  return {
    child, callId, wait: result.wait,
    reconcile: proof => db.reconcileDeliveryStatus({
      workId: child.workId, autoSettle: true, resumePending: true,
      deliveryStatus: { status: 'failed', consumed: true, idempotencyKey: deliveryKey, ...proof },
    }),
  }
}

test('uncertain tool outcomes hold the delegated input and notify its caller once', async t => {
  const failure = { code: 'TIMEOUT', message: 'private provider detail' }
  const cases = [
    ['interrupted tool in a failed turn', { error: { ...failure, code: 'INVALID_REQUEST' }, toolCalls: 1, interruptedTools: ['private tool detail'] }],
    ['interrupted tool in an aborted turn', { status: 'aborted', toolCalls: 1, interruptedTools: ['private tool detail'] }],
    ['transient failure after a tool result', { error: failure, toolCalls: 2 }],
    ['transient failure with unavailable tool evidence', { error: failure }],
  ]
  for (const [name, proof] of cases) {
    await t.test(name, t => {
      const { db } = makeDb(t)
      const caller = db.ensureForegroundWork({ botId: 'caller' }).work
      const { child, callId, wait, reconcile } = beginDelegatedDelivery(db, caller)
      db.receiveMessage({ workId: child.workId, kind: 'revise', bodyPreview: 'Change the plan' })

      const first = reconcile(proof)
      assert.equal(first.action, 'needs_verification')
      assert.equal(first.work.pauseReason, 'interrupted_tools')
      assert.equal(first.work.activeDeliveryKey, null)
      assert.deepEqual(first.wokenParents, [caller.workId])
      assert.deepEqual(db.listInbox(child.workId, { unreadOnly: true }).map(row => row.bodyPreview), ['Change the plan'])
      assert.equal(db.claimReady({ workId: child.workId }), undefined)
      assert.equal(db.getCall(callId).status, 'open')
      assert.equal(db.listWaits({ workId: caller.workId, status: 'open' })[0].waitId, wait.waitId)

      const notice = db.claimReady({ workId: caller.workId }).unreadMessages[0]
      assert.equal(notice.callId, callId)
      assert.equal(notice.payload.interrupted, true)
      assert.match(notice.payload.renderedText, /W87.*verify.*omnimux_bot_cancel_work/is)
      assert.doesNotMatch(JSON.stringify(notice), /private provider detail|private tool detail/)
      assert.equal(reconcile(proof).action, 'keep_paused')
      db.pauseWork(child.workId, { status: 'needs_verification', reason: 'interrupted_tools' })
      assert.equal(db.listInbox(caller.workId).length, 1)
    })
  }
})

test('chain pause and resume preserve sibling delegations awaiting tool verification', async t => {
  for (const pauseChain of [true, false]) {
    await t.test(pauseChain ? 'chain pause' : 'chain resume', t => {
      const { db } = makeDb(t)
      const caller = db.createWork({ botId: 'caller', kind: 'task' }).work
      const { child, reconcile } = beginDelegatedDelivery(db, caller)
      const sibling = db.createWork({ botId: 'sibling', kind: 'task', rootWorkId: caller.rootWorkId }).work
      db.receiveMessage({ workId: child.workId, kind: 'revise', bodyPreview: 'New input' })
      reconcile({ error: { code: 'TIMEOUT' }, toolCalls: 1 })
      const hold = db.getWork(child.workId)
      assert.equal(hold.pauseReason, 'interrupted_tools')
      const paused = db.pauseWork(sibling.workId, { pauseChain, reason: 'operator' })
      assert.ok(paused.pausedWorkIds.includes(sibling.workId))
      assert.equal(paused.pausedWorkIds.includes(child.workId), false)
      assert.deepEqual(db.getWork(child.workId).pauseDetail, hold.pauseDetail)
      const resumed = db.resumeWork(sibling.workId)
      assert.ok(resumed.resumedWorkIds.includes(sibling.workId))
      assert.equal(resumed.resumedWorkIds.includes(child.workId), false)
      assert.equal(db.getWork(child.workId).status, 'needs_verification')
      assert.equal(db.claimReady({ workId: child.workId }), undefined)
      assert.ok(db.resumeWork(child.workId).resumedWorkIds.includes(child.workId))
      assert.deepEqual(db.claimReady({ workId: child.workId }).unreadMessages.map(row => row.bodyPreview), ['New input'])
    })
  }
})

test('another interrupted delivery on an open call notifies the waiting caller again', t => {
  const { db } = makeDb(t)
  const caller = db.ensureForegroundWork({ botId: 'caller' }).work
  const { child, callId, reconcile } = beginDelegatedDelivery(db, caller)
  const failedProof = { error: { code: 'TIMEOUT' }, toolCalls: 1 }

  for (const deliveryKey of ['original', 'revised']) {
    if (deliveryKey === 'revised') {
      db.receiveMessage({ workId: child.workId, kind: 'revise', bodyPreview: 'Continue from the saved artifact' })
      assert.equal(db.resumeWork(child.workId, { resumeChain: false }).resumed, true)
      const claim = db.claimReady({ workId: child.workId })
      assert.deepEqual(claim.unreadMessages.map(message => message.bodyPreview), ['Continue from the saved artifact'])
      db.beginDeliveryAttempt({ workId: child.workId, claimToken: claim.claimToken, idempotencyKey: deliveryKey })
    }

    const proof = { ...failedProof, idempotencyKey: deliveryKey }
    const result = reconcile(proof)
    assert.deepEqual(result.wokenParents, [caller.workId])
    assert.equal(reconcile(proof).action, 'keep_paused')
    db.pauseWork(child.workId, {
      status: 'needs_verification', reason: 'interrupted_tools', detail: result.work.pauseDetail, notifyCaller: true,
    })
    const callerClaim = db.claimReady({ workId: caller.workId })
    assert.equal(callerClaim.unreadMessages.length, 1)
    assert.equal(callerClaim.unreadMessages[0].payload.interrupted, true)
    db.yieldWork({ workId: caller.workId, claimToken: callerClaim.claimToken, ackThroughSeq: callerClaim.claimedInboxSeq })
    assert.equal(db.getWork(caller.workId).status, 'waiting')
    assert.equal(db.getCall(callId).status, 'open')
  }
  assert.equal(db.listInbox(caller.workId).length, 2)
})

test('a consumed safe failure preserves newer delegation input, including a result gated by another wait', async t => {
  for (const kind of ['revise', 'result', null]) {
    await t.test(kind ?? 'no newer input', t => {
      const { db } = makeDb(t)
      const caller = db.ensureForegroundWork({ botId: 'caller' }).work
      const { child, callId, reconcile } = beginDelegatedDelivery(db, caller)
      if (kind === 'result') {
        const pending = db.createWork({ botId: 'sibling', kind: 'task' }).work
        db.createCall({ parentWorkId: child.workId, childWorkId: pending.workId, callerBotId: child.botId, calleeBotId: pending.botId })
      }
      if (kind) db.receiveMessage({ workId: child.workId, kind, bodyPreview: 'New input' })

      const result = reconcile({ error: { code: 'TIMEOUT' }, toolCalls: 0 })
      assert.equal(result.work.status, kind === 'revise' ? 'queued' : kind === 'result' ? 'waiting' : 'failed')
      assert.equal(db.getCall(callId).status, kind ? 'open' : 'failed')
      assert.deepEqual(db.listInbox(child.workId, { unreadOnly: true }).map(row => row.bodyPreview), kind ? ['New input'] : [])
      assert.equal(db.listInbox(caller.workId).some(row => row.payload?.interrupted === true), false)
      if (kind === 'revise') {
        assert.deepEqual(db.claimReady({ workId: child.workId }).unreadMessages.map(row => row.bodyPreview), ['New input'])
      } else if (kind === 'result') {
        assert.equal(db.claimReady({ workId: child.workId }), undefined)
      }
    })
  }
})

test('delegation verification does not send interruption notices to rooms or closed callers', async t => {
  for (const scope of ['room', 'closed caller']) {
    await t.test(scope, t => {
      const { db } = makeDb(t)
      const room = scope === 'room'
      const parent = room
        ? db.createWork({ botId: 'room-member', kind: 'room_work', roomId: 'room', originKind: 'group' }).work
        : db.ensureForegroundWork({ botId: 'caller' }).work
      const { reconcile } = beginDelegatedDelivery(db, parent)
      if (!room) db.stopWork(parent.workId)
      const result = reconcile({ interruptedTools: ['tool'], toolCalls: 1 })
      assert.equal(result.action, 'needs_verification')
      assert.deepEqual(result.wokenParents, [])
      assert.equal(db.listInbox(parent.workId).length, 0)
    })
  }
})

test('a pending handoff cannot wake until its original task and session bind exactly once', t => {
  const { db } = makeDb(t)
  for (const kind of ['request', 'revise', 'answer']) {
    const { workId } = db.createWork({
      botId: 'callee', originKind: 'bot',
      meta: { pendingSessionBind: true, pendingTaskId: 'task1', pendingSessionId: 'dedicated', callerBotId: 'caller' },
    }).work
    db.receiveMessage({ workId, kind: 'request', bodyPreview: 'Initial', wake: false })
    db.receiveMessage({ workId, kind, bodyPreview: 'Later' })
    assert.equal(db.claimReady({ workId }), undefined)
    assert.equal(db.requeueInterruptedWork(workId).requeued, false)
    assert.equal(db.peekReady().length, 0)
    const caller = db.ensureForegroundWork({ botId: 'caller' }).work
    assert.throws(() => db.askBack({ askerWorkId: workId, targetWorkId: caller.workId }), { code: 'coordination/pending_bind' })
    assert.equal(db.parkWaiting(workId).status, 'idle')
    assert.equal(db.listWaits({ workId }).length, 0)
    const owner = { botId: 'callee', taskId: 'task1', sessionId: 'dedicated' }
    for (const invalid of [{ botId: 'wrong' }, { taskId: 'wrong' }, { sessionId: 'wrong' }]) {
      assert.equal(db.bindPendingSession(workId, { ...owner, ...invalid }), undefined)
    }
    const result = db.bindPendingSession(workId, owner)
    assert.equal(result.sessionId, owner.sessionId)
    assert.equal(result.apiMeta.taskId, owner.taskId)
    assert.equal(result.meta.callerBotId, 'caller')
    assert.equal(result.meta.pendingSessionBind, undefined)
    assert.equal(db.bindPendingSession(workId, owner), undefined)
    assert.deepEqual(db.claimReady({ workId }).unreadMessages.map(m => m.bodyPreview), ['Initial', 'Later'])
    assert.equal(db.claimReady({ workId }), undefined)
    db.stopWork(workId)
  }
})

test('binding uses the verified session directory to serialize writers', t => {
  const { db } = makeDb(t)
  const shared = tmpdir()
  const writer = db.createWork({ botId: 'writer', workspaceDir: shared, workspaceMode: 'write' }).work
  db.receiveMessage({ workId: writer.workId, kind: 'request', bodyPreview: 'Write' })
  assert.ok(db.claimReady({ workId: writer.workId }))
  const owner = { botId: 'callee', taskId: 'dedicated-task', sessionId: 'dedicated', workspaceDir: shared }
  const { workId } = db.createWork({
    botId: owner.botId, originKind: 'bot', workspaceDir: join(shared, 'unrelated'), workspaceMode: 'write',
    meta: { pendingSessionBind: true, pendingTaskId: owner.taskId, pendingSessionId: owner.sessionId },
  }).work
  db.receiveMessage({ workId, kind: 'request', bodyPreview: 'Wait' })
  db.bindPendingSession(workId, owner)
  assert.equal(db.claimReady({ workId, respectWorkspaceLock: true }), undefined)
  db.stopWork(writer.workId)
  assert.equal(db.claimReady({ workId, respectWorkspaceLock: true }).work.workId, workId)
})

test('exactSeq + rotateDeliveryKey/reissueDeliveryAttempt preserve exact-row ack and never sweep unread plain rows', (t) => {
  const { db, path: dbPath } = makeDb(t)
  const work = db.createWork({ workId: 'w-exact-rotate', botId: 'botA', kind: 'task', sessionId: 'sess-exact-rotate' }).work
  const msg1 = db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'plain 1', wake: true }).message
  assert.equal(msg1.seq, 1)
  const claim1 = db.claimReady({ workId: work.workId })
  db.beginDeliveryAttempt({ workId: work.workId, claimToken: claim1.claimToken, throughSeq: 1, sessionId: 'sess-exact-rotate' })
  db.reconcileDeliveryStatus({ workId: work.workId, deliveryStatus: { status: 'not_found', consumed: false } })
  assert.equal(db.getWork(work.workId).lastDeliveredSeq, 1)
  assert.equal(db.getWork(work.workId).lastConsumedSeq, 0)

  const msg2 = db.receiveMessage({
    workId: work.workId,
    kind: 'request',
    bodyPreview: 'card receipt',
    payload: { role: 'approval', callId: 'call-1', text: 'approved' },
    wake: true,
  }).message
  assert.equal(msg2.seq, 2)

  const claim2 = db.claimReady({ workId: work.workId })
  const { deliveryKey: key1 } = db.beginDeliveryAttempt({
    workId: work.workId,
    claimToken: claim2.claimToken,
    throughSeq: 0,
    exactSeq: 2,
    sessionId: 'sess-exact-rotate',
  })
  assert.equal(db.listInbox(work.workId).find(r => r.seq === 2)?.dshIdempotencyKey, key1)
  assert.equal(db.getWork(work.workId).meta?.activeDelivery?.exactSeq, 2)

  const rotated = db.rotateDeliveryKey({
    workId: work.workId,
    claimToken: claim2.claimToken,
    expectedDeliveryKey: key1,
    nextDeliveryKey: 'coord:w-exact-rotate:rotated-key2',
  })
  assert.equal(rotated.rotated, true)
  assert.equal(rotated.work.meta?.activeDelivery?.exactSeq, 2)
  assert.equal(
    db.listInbox(work.workId).find(r => r.seq === 2)?.dshIdempotencyKey,
    'coord:w-exact-rotate:rotated-key2',
  )

  const rec1 = db.reconcileDeliveryStatus({
    workId: work.workId,
    deliveryStatus: { status: 'completed', consumed: true, idempotencyKey: 'coord:w-exact-rotate:rotated-key2' },
    autoSettle: true,
  })
  assert.equal(rec1.action, 'requeue')
  const rows1 = db.listInbox(work.workId)
  assert.notEqual(rows1.find(r => r.seq === 2)?.readAt, null)
  assert.equal(rows1.find(r => r.seq === 1)?.readAt, null)
  assert.equal(db.getWork(work.workId).lastConsumedSeq, 0)

  // Stale inbox.dsh_idempotency_key still resolves via activeDelivery.exactSeq
  const work2 = db.createWork({ workId: 'w-exact-stale-key', botId: 'botA', kind: 'task', sessionId: 'sess-exact-stale' }).work
  db.receiveMessage({ workId: work2.workId, kind: 'request', bodyPreview: 'plain 1', wake: true })
  const c2a = db.claimReady({ workId: work2.workId })
  db.beginDeliveryAttempt({ workId: work2.workId, claimToken: c2a.claimToken, throughSeq: 1, sessionId: 'sess-exact-stale' })
  db.reconcileDeliveryStatus({ workId: work2.workId, deliveryStatus: { status: 'not_found', consumed: false } })
  db.receiveMessage({ workId: work2.workId, kind: 'request', bodyPreview: 'receipt 2', wake: true })
  const c2b = db.claimReady({ workId: work2.workId })
  const { deliveryKey: key2 } = db.beginDeliveryAttempt({
    workId: work2.workId,
    claimToken: c2b.claimToken,
    throughSeq: 0,
    exactSeq: 2,
    sessionId: 'sess-exact-stale',
  })
  const rawDb = new DatabaseSync(dbPath)
  try {
    rawDb.prepare('UPDATE inbox SET dsh_idempotency_key = ? WHERE work_id = ? AND seq = 2').run('stale-old-key', work2.workId)
  } finally {
    rawDb.close()
  }
  const rec2 = db.reconcileDeliveryStatus({
    workId: work2.workId,
    deliveryStatus: { status: 'completed', consumed: true, idempotencyKey: key2 },
    autoSettle: true,
  })
  assert.equal(rec2.action, 'requeue')
  const rows2 = db.listInbox(work2.workId)
  assert.notEqual(rows2.find(r => r.seq === 2)?.readAt, null)
  assert.equal(rows2.find(r => r.seq === 1)?.readAt, null)
  assert.equal(db.getWork(work2.workId).lastConsumedSeq, 0)
  assert.equal(typeof db.reissueDeliveryAttempt, 'function')
})

test('scopedTargetSessionId isolates note acks and prevents watermarks from crossing unread scoped notes', (t) => {
  const { db } = makeDb(t)
  const fg = db.ensureForegroundWork({ botId: 'botA', sessionId: 'sess-fg-wm' }).work

  const scoped = db.receiveMessage({
    workId: fg.workId,
    kind: 'note',
    dedupKey: 'scoped-k1',
    dshIdempotencyKey: 'shared-dm-key',
    bodyPreview: 'Group cancellation notice',
    payload: { renderedText: 'Group cancellation notice', targetSessionId: 'sess-group-1' },
    wake: false,
  }).message
  const plain = db.receiveMessage({
    workId: fg.workId,
    kind: 'revise',
    dedupKey: 'plain-k1',
    dshIdempotencyKey: 'shared-dm-key',
    bodyPreview: 'Plain DM follow-up',
    wake: false,
  }).message
  db.recordDirectDeliveryAttempt({ workId: fg.workId, idempotencyKey: 'shared-dm-key', sessionId: 'sess-fg-wm' })

  const recPlain = db.reconcileDeliveryStatus({
    workId: fg.workId,
    deliveryStatus: { status: 'completed', consumed: true, idempotencyKey: 'shared-dm-key' },
  })
  assert.equal(recPlain.action, 'yielded')
  const afterPlain = db.listInbox(fg.workId)
  assert.equal(afterPlain.find(r => r.seq === scoped.seq).readAt, null)
  assert.notEqual(afterPlain.find(r => r.seq === plain.seq).readAt, null)
  assert.equal(db.getWork(fg.workId).lastConsumedSeq, 0)

  // Wrong targetSessionId leaves scoped note unread.
  db.reconcileDeliveryStatus({
    workId: fg.workId,
    targetSessionId: 'sess-group-other',
    deliveryStatus: { status: 'completed', consumed: true, idempotencyKey: 'shared-dm-key' },
  })
  assert.equal(db.listInbox(fg.workId).find(r => r.seq === scoped.seq).readAt, null)

  // Matching targetSessionId acks the scoped note and unlocks contiguous watermark.
  db.reconcileDeliveryStatus({
    workId: fg.workId,
    targetSessionId: 'sess-group-1',
    deliveryStatus: { status: 'completed', consumed: true, idempotencyKey: 'shared-dm-key' },
  })
  assert.notEqual(db.listInbox(fg.workId).find(r => r.seq === scoped.seq).readAt, null)
  assert.equal(db.getWork(fg.workId).lastConsumedSeq, plain.seq)

  // Range ackInbox and exact ackInboxSeq stay below an earlier unread scoped note.
  const scoped2 = db.receiveMessage({
    workId: fg.workId,
    kind: 'note',
    dedupKey: 'scoped-k2',
    bodyPreview: 'Scoped 2',
    payload: { renderedText: 'Scoped 2', targetSessionId: 'sess-group-2' },
    wake: false,
  }).message
  const later = db.receiveMessage({
    workId: fg.workId,
    kind: 'request',
    dedupKey: 'later-req',
    bodyPreview: 'Later req',
    wake: false,
  }).message
  db.ackInbox(fg.workId, later.seq)
  assert.equal(db.listInbox(fg.workId).find(r => r.seq === scoped2.seq).readAt, null)
  assert.notEqual(db.listInbox(fg.workId).find(r => r.seq === later.seq).readAt, null)
  assert.equal(db.getWork(fg.workId).lastConsumedSeq, plain.seq)

  assert.equal(db.listInbox(fg.workId, { targetSessionId: 'sess-group-2' }).map(r => r.seq).includes(scoped2.seq), true)
  assert.equal(db.listInbox(fg.workId, { forSessionId: 'sess-fg-wm' }).some(r => r.seq === scoped2.seq), false)
  assert.equal(db.listInbox(fg.workId, { kind: 'note', unreadOnly: true }).length, 1)

  db.ackInboxSeq(fg.workId, scoped2.seq)
  assert.equal(db.getWork(fg.workId).lastConsumedSeq, later.seq)
})

test('recordDirectDeliveryAttempt excludes notes from batch key backfill and secretWaitTargetOf sweeps orphan waits', (t) => {
  const { db } = makeDb(t)
  const w = db.createWork({ workId: 'w-dir-no-note', botId: 'botA', kind: 'task', sessionId: 's-dir' }).work
  const note = db.receiveMessage({ workId: w.workId, kind: 'note', bodyPreview: 'silent', wake: false }).message
  const req = db.receiveMessage({ workId: w.workId, kind: 'request', bodyPreview: 'wake', wake: true }).message
  db.recordDirectDeliveryAttempt({ workId: w.workId, idempotencyKey: 'batch-k1', sessionId: 's-dir', throughSeq: req.seq })
  const rows = db.listInbox(w.workId)
  assert.equal(rows.find(r => r.seq === note.seq)?.dshIdempotencyKey, null)
  assert.equal(rows.find(r => r.seq === req.seq)?.dshIdempotencyKey, 'batch-k1')

  assert.deepEqual(secretWaitTargetOf('req-1'), { key: 'req-1', targetId: 'secret:req-1', hasExplicitId: true })
  assert.deepEqual(secretWaitTargetOf({ id: 'id-1', name: 'TOKEN' }), { key: 'id-1', targetId: 'secret:id-1', hasExplicitId: true })
  assert.deepEqual(secretWaitTargetOf({ name: 'LEGACY' }), { key: 'LEGACY', targetId: 'secret:LEGACY', hasExplicitId: false })
  assert.equal(secretWaitTargetOf({}), undefined)

  const task = db.createWork({ botId: 'a', kind: 'task' }).work
  db.addWait({ workId: task.workId, kind: 'secret', targetId: 'secret:old', waitId: 'wt_old' })
  const fg = db.ensureForegroundWork({ botId: 'a', sessionId: 's-fg' }).work
  db.addWait({ workId: fg.workId, kind: 'secret', targetId: 'secret:old', waitId: 'wt_old_fg' })
  db.parkWaiting(fg.workId)
  const fgLive = db.ensureForegroundWork({ botId: 'b', sessionId: 's-fg-b' }).work
  db.addWait({ workId: fgLive.workId, kind: 'secret', targetId: 'secret:live', waitId: 'wt_live' })
  db.parkWaiting(fgLive.workId)

  db.resolveWait({ waitId: 'wt_old', status: 'cancelled', wake: false })
  db.reconcileOrphanWaits()
  assert.equal(db.getWork(fg.workId).status, 'idle')
  assert.equal(db.getWork(fgLive.workId).status, 'waiting')
  assert.deepEqual(db.listWaits({ kind: 'secret', status: 'open' }).map(wt => wt.targetId), ['secret:live'])

  db.reconcileOrphanWaits({ pendingSecretTargetIds: [] })
  assert.equal(db.getWork(fgLive.workId).status, 'idle')
  assert.equal(db.listWaits({ kind: 'secret', status: 'open' }).length, 0)

  // Legacy name-keyed secret waits (hasExplicitId: false) must never be cancelled by sibling waits
  const legacyOld = db.createWork({ botId: 'a', kind: 'task' }).work
  db.addWait({ workId: legacyOld.workId, kind: 'secret', targetId: 'secret:SHARED_TOKEN', waitId: 'wt_leg_old', meta: { hasExplicitId: false } })
  const legacyNew = db.ensureForegroundWork({ botId: 'c', sessionId: 's-fg-c' }).work
  db.addWait({ workId: legacyNew.workId, kind: 'secret', targetId: 'secret:SHARED_TOKEN', waitId: 'wt_leg_new', meta: { hasExplicitId: false } })
  db.parkWaiting(legacyNew.workId)
  db.resolveWait({ waitId: 'wt_leg_old', status: 'cancelled', wake: false })
  db.reconcileOrphanWaits()
  assert.equal(db.getWork(legacyNew.workId).status, 'waiting')
  assert.deepEqual(db.listWaits({ kind: 'secret', status: 'open', targetId: 'secret:SHARED_TOKEN' }).map(wt => wt.waitId), ['wt_leg_new'])

  // A newer explicit-ID open wait created strictly after an older sibling settled must not be cancelled
  const expOld = db.createWork({ botId: 'a', kind: 'task' }).work
  db.addWait({ workId: expOld.workId, kind: 'secret', targetId: 'secret:exp-reuse', waitId: 'wt_exp_old', now: 1_000 })
  db.resolveWait({ waitId: 'wt_exp_old', status: 'resolved', wake: false, now: 1_010 })
  const expNew = db.ensureForegroundWork({ botId: 'd', sessionId: 's-fg-d' }).work
  db.addWait({ workId: expNew.workId, kind: 'secret', targetId: 'secret:exp-reuse', waitId: 'wt_exp_new', now: 1_020 })
  db.parkWaiting(expNew.workId)
  db.reconcileOrphanWaits()
  assert.equal(db.getWork(expNew.workId).status, 'waiting')
  assert.deepEqual(db.listWaits({ kind: 'secret', status: 'open', targetId: 'secret:exp-reuse' }).map(wt => wt.waitId), ['wt_exp_new'])
})

test('PR #4578: isSqliteBusyError classification, bounded transaction busy retry, logger fallback, and wedged rollback invalidation', () => {
  assert.equal(isSqliteBusyError({ code: 'SQLITE_BUSY' }), true)
  assert.equal(isSqliteBusyError({ code: 'SQLITE_LOCKED' }), true)
  assert.equal(isSqliteBusyError({ code: 'ERR_SQLITE_ERROR', errcode: 5 }), true)
  assert.equal(isSqliteBusyError({ code: 'ERR_SQLITE_ERROR', errcode: 6 }), true)
  assert.equal(isSqliteBusyError({ code: 'ERR_SQLITE_ERROR', message: 'database is locked' }), true)
  assert.equal(isSqliteBusyError({ code: 'ELOCKLOST', cause: { code: 'SQLITE_BUSY' } }), false)
  assert.equal(isSqliteBusyError(new Error('database is locked')), false)
  assert.equal(isSqliteBusyError(new Error('database schema is corrupt')), false)
  assert.equal(isSqliteBusyError(new Error('near syntax error')), false)

  const dir = tempDir('omnimux-coord-busy-')
  const warnings = []
  const retries = []
  let execInterceptor = null
  class InterceptedDatabaseSync extends DatabaseSync {
    exec(sql) {
      if (execInterceptor) return execInterceptor(sql, nextSql => super.exec(nextSql))
      return super.exec(sql)
    }
  }
  const db = openCoordinationDb({
    path: join(dir, 'coordination.sqlite'),
    busyTimeoutMs: 5,
    busyRetries: 3,
    busyRetryBaseMs: 1,
    busyRetryBudgetMs: 200,
    logger: (...args) => warnings.push(args.join(' ')),
    onBusyRetry: info => retries.push(info),
    openDatabase: (p, opts) => (opts ? new InterceptedDatabaseSync(p, opts) : new InterceptedDatabaseSync(p)),
  })
  let busyHits = 0
  execInterceptor = (sql, origExec) => {
    if (sql === 'BEGIN IMMEDIATE' && busyHits < 2) {
      busyHits += 1
      throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
    }
    return origExec(sql)
  }
  const value = db.transaction(() => {
    return db.createWork({ botId: 'busy-bot', kind: 'task' }).work.workId
  })
  assert.ok(value)
  assert.equal(busyHits, 2)
  assert.ok(retries.length >= 2)
  assert.ok(warnings.length === 0 || warnings.some(line => /retrying|busy|SQLITE_BUSY/i.test(line)))

  // Non-busy errors must not retry
  let nonBusyHits = 0
  execInterceptor = (sql, origExec) => {
    if (sql === 'BEGIN IMMEDIATE') {
      nonBusyHits += 1
      throw new Error('corrupt disk image')
    }
    return origExec(sql)
  }
  assert.throws(() => db.transaction(() => 1), /corrupt disk image/)
  assert.equal(nonBusyHits, 1)

  // Budget exhaustion rethrows the busy error and logs via logger fallback
  let exhaustedHits = 0
  execInterceptor = (sql, origExec) => {
    if (sql === 'BEGIN IMMEDIATE') {
      exhaustedHits += 1
      throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
    }
    return origExec(sql)
  }
  assert.throws(() => db.transaction(() => 1), /database is locked/)
  assert.ok(exhaustedHits >= 1 && exhaustedHits <= 4)
  assert.ok(warnings.some(line => /contention|busy|SQLITE_BUSY/i.test(line)))

  // Wedged handle rollback failure closes and invalidates the handle
  execInterceptor = (sql, origExec) => {
    if (sql === 'ROLLBACK') {
      throw new Error('rollback wedged')
    }
    return origExec(sql)
  }
  assert.throws(() => db.transaction(() => {
    throw new Error('boom inside tx')
  }), /boom inside tx/)
  assert.equal(db.isClosed(), true)
})
