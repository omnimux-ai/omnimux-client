import assert from 'node:assert/strict'
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { searchGroupBook } from './group-search.js'
import { createLedgerService, LEDGER_MAX_BOOKS, parseBookWithTail } from './ledger.js'

test('parseBookWithTail preserves complete JSONL rows and flags torn trailing segment', () => {
  const line1 = JSON.stringify({ seq: 1, text: 'hello' })
  const line2 = JSON.stringify({ seq: 2, text: 'world' })
  const raw = `${line1}\n${line2}\n{"seq":3,"text":"incomplete`
  const parsed = parseBookWithTail(raw)
  assert.equal(parsed.records.length, 2)
  assert.deepEqual(parsed.records.map(r => r.seq), [1, 2])
  assert.equal(parsed.hasTornTail, true)
  assert.equal(raw.slice(0, parsed.validEndOffset), `${line1}\n${line2}\n`)
})

test('ledger self-heals torn trailing non-JSON bytes on open without losing prior records', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ledger-heal-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const ledger1 = createLedgerService({ dshHome })
  ledger1.append('group-r1', { seq: 1, text: 'alpha' })
  ledger1.append('group-r1', { seq: 2, text: 'beta' })
  await ledger1.close()

  const filePath = ledger1.pathOf('group-r1')
  appendFileSync(filePath, '{"seq":3,"text":"crash-mid-write')

  const ledger2 = createLedgerService({ dshHome })
  const records = ledger2.records('group-r1')
  assert.equal(records.length, 2)
  assert.deepEqual(records.map(r => r.seq), [1, 2])

  // Disk file must have been truncated to clean JSONL boundary
  const healedRaw = readFileSync(filePath, 'utf8')
  assert.equal(healedRaw.endsWith('\n'), true)
  assert.equal(healedRaw.includes('crash-mid-write'), false)

  // Appending new record after self-heal succeeds cleanly
  ledger2.append('group-r1', { seq: 3, text: 'gamma' })
  await ledger2.flush()
  await ledger2.close()

  const ledger3 = createLedgerService({ dshHome })
  assert.deepEqual(ledger3.records('group-r1').map(r => r.text), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(ledger3.read('group-r1', { limit: 2 }).rows.map(r => r.seq), [2, 3])
  await ledger3.close()
})

test('ledger enforces 32-book and maxBytes LRU eviction while transparently reloading evicted books', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ledger-lru-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  // Test byte-limit eviction with small custom byte cap and default book cap (32)
  const smallCapLedger = createLedgerService({ dshHome, maxBooks: LEDGER_MAX_BOOKS, maxBytes: 1024 })
  for (let i = 1; i <= 10; i += 1) {
    smallCapLedger.append(`group-b${i}`, { seq: 1, text: 'x'.repeat(220), tag: `b${i}` })
  }
  await smallCapLedger.flush()
  assert.ok(smallCapLedger.cachedBytes() <= 1024, `expected <=1024 bytes cached, got ${smallCapLedger.cachedBytes()}`)
  assert.ok(smallCapLedger.cachedBooks() < 10)

  // Evicted early book transparently reloads from JSONL disk file
  const first = smallCapLedger.records('group-b1')
  assert.equal(first.length, 1)
  assert.equal(first[0].tag, 'b1')
  await smallCapLedger.close()

  // Also check maxBooks = 32 eviction
  const countLedger = createLedgerService({ dshHome: join(rootDir, 'dsh2') })
  for (let i = 1; i <= 35; i += 1) {
    countLedger.append(`group-cnt-${i}`, { seq: 1, text: `item-${i}` })
  }
  await countLedger.flush()
  assert.ok(countLedger.cachedBooks() <= LEDGER_MAX_BOOKS)
  assert.equal(countLedger.records('group-cnt-1')[0].text, 'item-1')
  await countLedger.close()
})

test('ledger prepend, mergeRecords, range, searchGroupBook, and drop work cleanly', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ledger-ops-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const ledger = createLedgerService({ dshHome })
  ledger.append('group-s1', { seq: 2, fromName: 'Alice', text: 'Shipped auth token fix' })
  ledger.append('group-s1', { seq: 3, fromName: 'Bob', text: 'Verified auth token suite' })
  await ledger.prepend('group-s1', [{ seq: 1, fromName: 'User', text: 'Investigate login issue' }])
  await ledger.mergeRecords('group-s1', [
    { seq: 0, fromName: 'User', text: 'Pre-history auth check' },
  ])

  assert.deepEqual(ledger.records('group-s1').map(r => r.seq), [0, 1, 2, 3])
  assert.deepEqual(ledger.range('group-s1', 2, 3).map(r => r.seq), [2, 3])
  const searchHits = searchGroupBook(ledger.records('group-s1'), 'auth token')
  assert.equal(searchHits.results.length, 2)
  assert.deepEqual(searchHits.results.map(h => h.seq), [3, 2])

  await ledger.drop('group-s1')
  await ledger.flush()
  assert.equal(ledger.hasBook('group-s1'), false)
  assert.deepEqual(ledger.records('group-s1'), [])
  await ledger.close()

  // Read-only ledger skips disk truncation when tail is torn
  const roDir = join(rootDir, 'ro')
  mkdirSync(join(roDir, 'omnimux', 'bots', 'ledger'), { recursive: true })
  const roPath = join(roDir, 'omnimux', 'bots', 'ledger', 'group-ro.jsonl')
  writeFileSync(roPath, `${JSON.stringify({ seq: 1, text: 'ok' })}\n{"seq":2,"torn`)
  const roLedger = createLedgerService({ dshHome: roDir, isReadOnly: () => true })
  assert.deepEqual(roLedger.records('group-ro').map(r => r.seq), [1])
  assert.equal(readFileSync(roPath, 'utf8').includes('"torn'), true)
  await roLedger.close()
})

test('searchGroupBook aligns with groups.js row fields, excludes [PASS], honors limit, and ledger.read beforeSeq reports hasMoreAfter', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ledger-search-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const ts1 = 1700000001000
  const ts2 = 1700000002000
  const ts3 = 1700000003000
  const records = [
    { seq: 1, ts: ts1, from: 'b1', fromName: 'Alice', text: 'Investigate auth timeout' },
    { seq: 2, ts: ts2, from: 'b2', fromName: 'Bob', text: '[PASS]', passed: true },
    { seq: 3, ts: ts3, from: 'b3', fromName: 'Carol', text: 'Patched auth timeout retry' },
  ]

  // [PASS] row must be excluded even if query matches text, and fields must map ts/from/fromName
  const passSearch = searchGroupBook(records, 'PASS')
  assert.equal(passSearch.results.length, 0)

  const limited = searchGroupBook(records, 'auth timeout', { limit: 1 })
  assert.equal(limited.results.length, 1)
  assert.equal(limited.hasMore, true)
  assert.equal(limited.results[0].name, 'Carol')
  assert.equal(limited.results[0].botId, 'b3')
  assert.equal(limited.results[0].time, ts3)

  const oneMatch = searchGroupBook(records, 'Patched', { limit: 1 })
  assert.equal(oneMatch.results.length, 1)
  assert.equal(oneMatch.hasMore, false)

  // ledger.read({ beforeSeq: 1 }) when records 1..10 exist must return hasMoreAfter: true
  const ledger = createLedgerService({ dshHome })
  for (let i = 1; i <= 10; i += 1) {
    ledger.append('group-page', { seq: i, from: 'b1', fromName: 'Alice', text: `msg ${i}` })
  }
  const page = ledger.read('group-page', { beforeSeq: 1, limit: 2 })
  assert.deepEqual(page.rows, [])
  assert.equal(page.hasMoreBefore, false)
  assert.equal(page.hasMoreAfter, true)
  await ledger.close()
})

// Exercise the old publishing behavior when checking these regressions on the base revision.
const appendDurable = async (ledger, book, row) => {
  if (ledger.appendDurable) return ledger.appendDurable(book, row)
  const appended = ledger.append(book, row)
  await ledger.flush(book)
  return appended
}
const reconcileRoom = (ledger, book, room) => ledger.reconcileRoom?.(book, room) ?? room

test('durable room append rejects a real write failure without publishing or losing the prior post', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-durable-'))
  const book = 'group-durable'
  const ledger = createLedgerService({ dshHome })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })

  mkdirSync(ledger.pathOf(book), { recursive: true })
  const first = { seq: 1, text: 'alpha', postKey: 'post-one' }
  await assert.rejects(appendDurable(ledger, book, first))
  assert.deepEqual(ledger.records(book), [])

  rmSync(ledger.pathOf(book), { recursive: true })
  // When the write fails, the stable post key must remain usable.
  assert.deepEqual(await appendDurable(ledger, book, first), first)
  assert.deepEqual(ledger.findByPostKey?.(book, first.postKey), first)
  assert.equal(readFileSync(ledger.pathOf(book), 'utf8'), `${JSON.stringify(first)}\n`)
  await assert.rejects(appendDurable(ledger, book, { ...first, text: 'different' }))
  assert.deepEqual(await appendDurable(ledger, book, first), first)

  await ledger.close()
  const reopened = createLedgerService({ dshHome })
  t.after(() => reopened.close())
  assert.deepEqual(reopened.records(book), [first])
  assert.deepEqual(reopened.findByPostKey?.(book, first.postKey), first)
})

test('room reconciliation keeps the sequence ahead of large persisted histories', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-reconcile-'))
  const book = 'group-historical'
  const ledger = createLedgerService({ dshHome })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })
  const row = seq => ({ seq, text: seq === 150_000 ? '[PASS]' : `line ${seq}`, postKey: `key-${seq}` })
  mkdirSync(ledger.dir, { recursive: true })
  writeFileSync(ledger.pathOf(book), Array.from({ length: 150_000 }, (_, i) => JSON.stringify(row(i + 1))).join('\n') + '\n')

  for (const storedSeq of [0, 3, 149_999, 150_001]) {
    const room = { seq: storedSeq, log: storedSeq === 0 ? [] : [row(storedSeq)] }
    const before = structuredClone(room)
    const reconciled = await reconcileRoom(ledger, book, room)
    assert.deepEqual(room, before)
    assert.equal(reconciled.seq, Math.max(storedSeq, 150_000))
    assert.equal(reconciled.log.length, 200)
    assert.deepEqual(reconciled.log.at(-1), row(reconciled.seq))
  }
  const last = row(150_002)
  await appendDurable(ledger, book, last)
  await ledger.close()
  const reopened = createLedgerService({ dshHome })
  t.after(() => reopened.close())
  assert.deepEqual(reopened.record(book, 1), row(1))
  assert.deepEqual(reopened.record(book, 150_001), row(150_001))
  assert.deepEqual(reopened.findByPostKey?.(book, last.postKey), last)
  assert.equal(reopened.records(book).length, 150_002)
})

test('room reconciliation durably fills cache-only gaps and rejects conflicting sequences', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-backfill-'))
  const book = 'group-gap'
  const ledger = createLedgerService({ dshHome })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })
  const rows = [1, 2, 3, 4].map(seq => ({ seq, text: `line ${seq}` }))
  await Promise.all([appendDurable(ledger, book, rows[0]), appendDurable(ledger, book, rows[2])])
  assert.deepEqual(await reconcileRoom(ledger, book, { seq: 4, log: [rows[1], rows[3]] }), { seq: 4, log: rows })
  await assert.rejects(
    Promise.resolve().then(() => reconcileRoom(ledger, book, { seq: 4, log: [{ seq: 3, text: 'collision' }] })),
    { code: 'conflict' },
  )
  await ledger.close()
  const reopened = createLedgerService({ dshHome })
  t.after(() => reopened.close())
  assert.deepEqual(reopened.records(book), rows)
})

test('durable room append rejects an unmanaged target and a read-only ledger', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-managed-'))
  const book = 'group-managed'
  let readOnly = false
  const ledger = createLedgerService({ dshHome, isReadOnly: () => readOnly })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })
  mkdirSync(ledger.dir, { recursive: true })
  const outsideFile = join(dshHome, 'outside')
  writeFileSync(outsideFile, 'leave this intact')
  symlinkSync(outsideFile, ledger.pathOf(book), 'file')

  const row = { seq: 1, text: 'would modify the target' }
  await assert.rejects(appendDurable(ledger, book, row))
  assert.deepEqual(ledger.records(book), [])
  assert.equal(readFileSync(outsideFile, 'utf8'), 'leave this intact')
  rmSync(ledger.pathOf(book))
  readOnly = true
  await assert.rejects(appendDurable(ledger, book, row), { code: 'readonly' })
})

test('cold ledger does not confirm posts when synchronous tail repair fails on the first read', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-sync-'))
  const ledger = createLedgerService({ dshHome })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })
  mkdirSync(ledger.dir, { recursive: true })
  for (const stage of ['sync', 'truncate']) {
    for (const entry of ['post', 'relay', 'history']) {
      const book = 'group-' + stage + '-' + entry
      const row = { seq: 1, openingPost: true, from: 'user', postKey: 'pending', relaySessionId: 'relay', relayMessageIds: ['message'] }
      writeFileSync(ledger.pathOf(book), JSON.stringify(row) + '\n{"seq":2')
      const truncate = fs.ftruncateSync
      let attempts = 0
      const fault = () => {
        attempts++
        throw Object.assign(new Error('Uncertain tail repair'), { code: 'EIO' })
      }
      const lookup = () => ledger.findByPostKey(book, 'pending')
      const relay = () => ledger.findRelayPosts(book, 'relay', ['message'], [])
      try {
        if (stage === 'sync') t.mock.method(fs, 'fsyncSync', fault)
        else t.mock.method(fs, 'ftruncateSync', (fd, size) => {
          truncate(fd, size)
          fault()
        })
        if (entry === 'history') assert.deepEqual(ledger.records(book), [row])
        else assert.throws(entry === 'post' ? lookup : relay, { code: 'unknown-delivery' })
        assert.equal(attempts, 1)
      } finally {
        t.mock.restoreAll()
      }
      assert.throws(lookup, { code: 'unknown-delivery' })
      assert.throws(relay, { code: 'unknown-delivery' })
      await assert.rejects(ledger.reconcileRoom(book, { seq: 0, log: [] }), { code: 'unknown-delivery' })
    }
  }
})

test('cold ledger keeps the confirmed view after a failed append and rollback', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-history-'))
  const book = 'group-history'
  let fail = false
  const ledger = createLedgerService({
    dshHome,
    async openAppendFile(path, flags, mode) {
      const file = await open(path, flags, mode)
      if (!fail) return file
      const fault = async () => { throw Object.assign(new Error('Uncertain write'), { code: 'EIO' }) }
      file.sync = fault
      file.truncate = fault
      return file
    },
  })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })
  await ledger.appendDurable(book, { seq: 1, text: 'confirmed' })
  fail = true
  await assert.rejects(ledger.appendDurable(book, { seq: 2, text: 'unconfirmed' }), { code: 'unknown-delivery' })
  assert.deepEqual(ledger.records(book).map(row => row.seq), [1])
})

test('cold ledger history reads leave a torn file to the pending durable repair', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-read-'))
  const book = 'group-repair'
  const complete = '{"seq":1,"text":"saved"}\n'
  const torn = complete + '{"seq":2'
  let duringRead
  const ledger = createLedgerService({
    dshHome,
    async openAppendFile(path, flags, mode) {
      assert.deepEqual(ledger.records(book).map(row => row.seq), [1])
      duringRead = readFileSync(path, 'utf8')
      return open(path, flags, mode)
    },
  })
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })
  mkdirSync(ledger.dir, { recursive: true })
  writeFileSync(ledger.pathOf(book), torn)
  const restored = await ledger.reconcileRoom(book, { seq: 0, log: [] })
  assert.equal(duringRead, torn)
  assert.equal(restored.seq, 1)
  assert.equal(readFileSync(ledger.pathOf(book), 'utf8'), complete)
})

test('durable room append rolls back a short write or failed fsync before retrying the post', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-rollback-'))
  const book = 'group-rollback'
  let fault
  const ioError = message => Object.assign(new Error(message), { code: 'EIO' })
  const ledger = createLedgerService({
    dshHome,
    async openAppendFile(path, flags, mode) {
      const file = await open(path, flags, mode)
      let failSync = fault === 'sync'
      return {
        stat: () => file.stat(),
        readFile: () => file.readFile(),
        close: () => file.close(),
        async writeFile(line, encoding) {
          if (fault === 'write' || fault === 'rollback') {
            await file.writeFile(line.slice(0, 8), encoding)
            throw ioError('Fixture short write')
          }
          await file.writeFile(line, encoding)
        },
        async truncate(size) {
          if (fault === 'rollback') throw ioError('Fixture truncate failure')
          await file.truncate(size)
        },
        async sync() {
          if (failSync) {
            failSync = false
            throw ioError('Fixture sync failure')
          }
          await file.sync()
        },
      }
    },
  })
  const path = ledger.pathOf(book)
  t.after(async () => {
    await ledger.close()
    rmSync(dshHome, { recursive: true, force: true })
  })

  const first = { seq: 1, text: 'saved before failure', postKey: 'initial-post' }
  await appendDurable(ledger, book, first)
  for (const [index, stage] of ['write', 'sync'].entries()) {
    const row = { seq: index + 2, text: 'retry safely', postKey: `key-${stage}` }
    const original = readFileSync(path, 'utf8')
    fault = stage
    await assert.rejects(appendDurable(ledger, book, row), { code: 'EIO' })
    assert.equal(readFileSync(path, 'utf8'), original)
    assert.equal(ledger.record(book, row.seq), undefined)
    assert.equal(ledger.findByPostKey?.(book, row.postKey), undefined)
    fault = undefined
    assert.deepEqual(await appendDurable(ledger, book, row), row)
  }
  assert.deepEqual(ledger.records(book).map(row => row.seq), [1, 2, 3])

  const uncertain = { seq: 4, text: 'unconfirmed', postKey: 'uncertain-post' }
  fault = 'rollback'
  await assert.rejects(appendDurable(ledger, book, uncertain), { code: 'unknown-delivery' })
  assert.throws(() => ledger.findByPostKey(book, uncertain.postKey), { code: 'unknown-delivery' })
  await assert.rejects(appendDurable(ledger, book, uncertain), { code: 'unknown-delivery' })

  fault = undefined
  await ledger.close()
  const reopened = createLedgerService({ dshHome })
  try {
    assert.deepEqual(await reconcileRoom(reopened, book, { seq: 3, log: [] }), {
      seq: 3, log: reopened.records(book),
    })
    assert.equal(reopened.findByPostKey(book, uncertain.postKey), undefined)
    assert.deepEqual(await appendDurable(reopened, book, uncertain), uncertain)
  } finally {
    await reopened.close()
  }
})

test('ledger.persistedSnapshot opens once and verifies records in O(1) while rejecting unpersisted, non-member, and uncertain rows', async t => {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-ledger-snap-'))
  t.after(() => rmSync(dshHome, { recursive: true, force: true }))

  let readOnly = false
  let roChecks = 0
  const ledger = createLedgerService({
    dshHome,
    isReadOnly: () => {
      roChecks += 1
      return readOnly
    },
  })
  t.after(() => ledger.close())

  const book = 'group-snap'
  const confirmed = []
  for (let i = 1; i <= 200; i += 1) {
    confirmed.push(ledger.append(book, { seq: i, text: `row-${i}` }))
  }
  await ledger.flush(book)
  const genAfterFlush = ledger.persistedGen(book)
  assert.ok(genAfterFlush >= 200)

  const pending = ledger.append(book, { seq: 201, text: 'in-flight' })
  roChecks = 0
  assert.equal(ledger.isPersisted(book, pending), false, 'known-unpersisted record short-circuits without open(book)')
  assert.equal(roChecks, 0)

  const beforeWrite = ledger.persistedSnapshot(book)
  assert.equal(roChecks, 1, 'persistedSnapshot opens book once')
  assert.equal(confirmed.every(rec => beforeWrite(rec)), true)
  assert.equal(beforeWrite(pending), false)
  assert.equal(beforeWrite({ seq: 1, text: 'row-1' }), false, 'same seq with different object identity is rejected')
  assert.equal(beforeWrite(null), false)
  assert.equal(beforeWrite({ text: 'no-seq' }), false)
  assert.equal(roChecks, 1, 'per-record checks must not re-open the book')

  await ledger.flush(book)
  assert.ok(ledger.persistedGen(book) > genAfterFlush)
  const afterWrite = ledger.persistedSnapshot(book)
  assert.equal(afterWrite(pending), true)

  // Read-only importer records stay unpersisted until written to disk.
  readOnly = true
  ledger.importer('pair-', () => [{ seq: 1, text: 'imported-ro' }])
  const importedEntry = ledger.open('pair-ro')
  const roSnap = ledger.persistedSnapshot('pair-ro')
  assert.equal(roSnap(importedEntry.records[0]), false)

  // Failed tail repair marks book uncertain so persistedSnapshot returns false.
  readOnly = false
  const tornBook = 'group-snap-uncertain'
  mkdirSync(ledger.dir, { recursive: true })
  writeFileSync(ledger.pathOf(tornBook), `${JSON.stringify({ seq: 1, text: 'ok' })}\n{"seq":2`)
  t.mock.method(fs, 'fsyncSync', () => {
    throw Object.assign(new Error('disk error'), { code: 'EIO' })
  })
  try {
    ledger.records(tornBook)
  } finally {
    t.mock.restoreAll()
  }
  const uncertainSnap = ledger.persistedSnapshot(tornBook)
  assert.equal(uncertainSnap({ seq: 1, text: 'ok' }), false)

  await ledger.drop(book)
  await ledger.flush()
  assert.equal(ledger.persistedGen(book), 0)
})
