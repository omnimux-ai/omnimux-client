import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
