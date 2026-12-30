import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { inspectArchive, isUnsafeArchivePath } from '../src/sidebar-archive.ts'
import { decodePsdToPngBuffer } from '../src/sidebar-psd.ts'
import { extractRtfText } from '../src/sidebar-rtf.ts'
import { inspectSqliteSchema, querySqliteRows } from '../src/sidebar-sqlite.ts'
import { parseDelimited, serializeDelimited } from '../src/sidebar/csv.ts'

function makeMinimalZip(entries: { name: string; content: string }[]): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const dataBuf = Buffer.from(entry.content, 'utf8')
    const lfh = Buffer.alloc(30 + nameBuf.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt32LE(dataBuf.length, 18)
    lfh.writeUInt32LE(dataBuf.length, 22)
    lfh.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(lfh, 30)
    localParts.push(lfh, dataBuf)

    const cd = Buffer.alloc(46 + nameBuf.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt32LE(dataBuf.length, 20)
    cd.writeUInt32LE(dataBuf.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    nameBuf.copy(cd, 46)
    cdParts.push(cd)
    offset += lfh.length + dataBuf.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

function makeMinimalTar(entries: { name: string; content: string }[]): Buffer {
  const parts: Buffer[] = []
  for (const entry of entries) {
    const hdr = Buffer.alloc(512)
    hdr.write(entry.name, 0, 'utf8')
    hdr.write('0000644\0', 100, 'ascii')
    const data = Buffer.from(entry.content, 'utf8')
    hdr.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
    hdr[156] = '0'.charCodeAt(0)
    parts.push(hdr)
    if (data.length > 0) {
      const padLen = Math.ceil(data.length / 512) * 512
      const padded = Buffer.alloc(padLen)
      data.copy(padded)
      parts.push(padded)
    }
  }
  parts.push(Buffer.alloc(1024))
  return Buffer.concat(parts)
}

function makeMinimalRgbPsd(width: number, height: number): Buffer {
  const header = Buffer.alloc(26)
  header.write('8BPS', 0, 'ascii')
  header.writeUInt16BE(1, 4) // version 1
  header.writeUInt16BE(3, 12) // RGB channels
  header.writeUInt32BE(height, 14)
  header.writeUInt32BE(width, 18)
  header.writeUInt16BE(8, 22) // 8-bit
  header.writeUInt16BE(3, 24) // RGB mode
  const emptySections = Buffer.alloc(12) // 3 uint32 lengths = 0
  const compression = Buffer.alloc(2) // raw = 0
  const pixels = Buffer.alloc(width * height * 3)
  pixels.fill(200)
  return Buffer.concat([header, emptySections, compression, pixels])
}

test('pure-TS PSD composite decoder produces valid PNG buffer and rejects invalid inputs', () => {
  const psd = makeMinimalRgbPsd(4, 3)
  const png = decodePsdToPngBuffer(psd)
  assert.ok(png !== null)
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  assert.equal(decodePsdToPngBuffer(Buffer.from('not-a-psd')), null)
})

test('archive inspector reads ZIP and TAR.GZ read-only and flags path traversal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omxsv-arch-'))
  try {
    const zipPath = join(dir, 'sample.zip')
    writeFileSync(zipPath, makeMinimalZip([
      { name: 'docs/readme.txt', content: 'hello' },
      { name: '../evil.sh', content: 'echo bad' },
    ]))
    const zipRes = await inspectArchive(zipPath)
    assert.equal(zipRes.supported, true)
    if (zipRes.supported) {
      assert.equal(zipRes.entries.length, 2)
      assert.equal(zipRes.unsafeCount, 1)
      assert.equal(zipRes.entries[1]?.unsafePath, true)
    }

    const tgzPath = join(dir, 'bundle.tar.gz')
    writeFileSync(tgzPath, gzipSync(makeMinimalTar([
      { name: 'pkg/a.txt', content: 'alpha' },
      { name: '/abs/escape', content: 'beta' },
    ])))
    const tgzRes = await inspectArchive(tgzPath)
    assert.equal(tgzRes.supported, true)
    if (tgzRes.supported) {
      assert.equal(tgzRes.format, 'TAR.GZ')
      assert.equal(tgzRes.entries.length, 2)
      assert.equal(tgzRes.unsafeCount, 1)
    }
    assert.equal(isUnsafeArchivePath('C:\\windows\\win.ini'), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SQLite browser validates magic header, lists schema, paginates, searches, and blocks injection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omxsv-sql-'))
  try {
    const badDb = join(dir, 'fake.db')
    writeFileSync(badDb, 'this is not sqlite')
    const badRes = await inspectSqliteSchema(badDb)
    assert.equal(badRes.isSqlite, false)
    if (!badRes.isSqlite) assert.equal(badRes.code, 'not-sqlite')

    const { DatabaseSync } = await import('node:sqlite')
    const dbPath = join(dir, 'sample.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, payload BLOB);')
    const ins = db.prepare('INSERT INTO items (name, payload) VALUES (?, ?)')
    ins.run('alpha', new Uint8Array([1, 2, 3, 4]))
    ins.run('beta', null)
    db.close()

    const schema = await inspectSqliteSchema(dbPath)
    assert.equal(schema.isSqlite, true)
    if (schema.isSqlite) {
      assert.equal(schema.tables.length, 1)
      assert.equal(schema.tables[0]?.name, 'items')
      assert.equal(schema.tables[0]?.rowCount, 2)
    }

    const rows = await querySqliteRows(dbPath, { table: 'items', search: 'alpha', limit: 10, offset: 0 })
    assert.equal(rows.isSqlite, true)
    if (rows.isSqlite) {
      assert.equal(rows.rows.length, 1)
      assert.equal(rows.rows[0]?.[1], 'alpha')
      assert.deepEqual(rows.rows[0]?.[2], { __blob: true, bytes: 4 })
    }

    const inject = await querySqliteRows(dbPath, { table: 'items; DROP TABLE items;--' })
    assert.equal(inject.isSqlite, false)
    if (!inject.isSqlite) assert.equal(inject.code, 'invalid-table')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('RTF extractor strips control groups and CSV helper round-trips quoted fields', () => {
  const rtf = Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello \\b world\\b0\\par Second line}')
  const res = extractRtfText(rtf)
  assert.equal(res.truncated, false)
  assert.match(res.text, /Hello world/)
  assert.match(res.text, /Second line/)

  const csvText = 'name,note\n"a,b","say ""hi"""\n'
  const parsed = parseDelimited(csvText, ',')
  assert.equal(parsed.rows[1]?.[0], 'a,b')
  assert.equal(parsed.rows[1]?.[1], 'say "hi"')
  assert.equal(serializeDelimited(parsed), csvText)
})
