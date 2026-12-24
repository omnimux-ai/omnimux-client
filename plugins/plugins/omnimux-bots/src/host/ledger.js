import { createHash, randomUUID } from 'node:crypto'
import fs, {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { appendFile, lstat, mkdir, open as openFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const LEDGER_MAX_BOOKS = 32
export const LEDGER_MAX_BYTES = 32 * 1024 * 1024
const SEARCH_MAX = 20
export const ROOM_LOG_CACHE_MAX = 200

function roomRowsInOrder(book, records) {
  if (String(book).startsWith('group-') && records.some((row, i) => i > 0 && row.seq < records[i - 1].seq)) {
    records.sort((a, b) => a.seq - b.seq)
  }
  return records
}

const ledgerError = (code, message, cause) => Object.assign(new Error(message, { cause }), { code })

async function lstatOrMissing(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

async function syncDirectory(path) {
  // Node cannot open directory handles for fsync on Windows.
  if (process.platform === 'win32') return
  const handle = await openFile(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export function bookFile(book) {
  const safe = /^[\w-]{1,160}$/.test(String(book ?? ''))
    ? String(book)
    : createHash('sha256').update(String(book ?? '')).digest('hex').slice(0, 32)
  return `${safe}.jsonl`
}

/**
 * Parse a JSONL ledger buffer into valid object records and compute the exact
 * byte offset of the last valid complete newline-terminated JSON line so torn
 * tails after SIGKILL can be self-healed via truncation.
 */
export function parseBookWithTail(bufOrText) {
  const buf = Buffer.isBuffer(bufOrText) ? bufOrText : Buffer.from(String(bufOrText ?? ''), 'utf8')
  const records = []
  let validEndOffset = 0
  let hasTornTail = false
  let offset = 0

  while (offset < buf.length) {
    const nl = buf.indexOf(0x0a, offset)
    const lineEnd = nl === -1 ? buf.length : nl
    const slice = buf.subarray(offset, lineEnd)
    const raw = slice.toString('utf8').replace(/\r$/, '')
    const nextOffset = nl === -1 ? buf.length : nl + 1

    if (raw === '') {
      if (nl !== -1) validEndOffset = nextOffset
      offset = nextOffset
      continue
    }

    let parsed
    let ok = false
    try {
      parsed = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object') ok = true
    } catch {
      ok = false
    }

    if (ok && nl !== -1) {
      records.push(parsed)
      validEndOffset = nextOffset
    } else if (ok && nl === -1) {
      // Valid JSON without trailing newline (if at EOF without newline, keep record but note missing LF)
      records.push(parsed)
      validEndOffset = nextOffset
      hasTornTail = true
    } else {
      // Incomplete / corrupt JSON segment — if it is at the tail, mark torn for truncation
      if (nl === -1 || nextOffset === buf.length) {
        hasTornTail = true
      } else {
        // Middle corrupt line (should not happen in append-only, skip safely without truncating newer valid lines)
        validEndOffset = nextOffset
      }
    }
    offset = nextOffset
  }

  return { records, validEndOffset, hasTornTail }
}

export function parseBook(text) {
  return parseBookWithTail(text).records
}

async function replaceFile(tempPath, targetPath) {
  try {
    await rename(tempPath, targetPath)
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') {
      await new Promise(resolve => setTimeout(resolve, 25))
      await rename(tempPath, targetPath)
      return
    }
    throw err
  }
}

export function createLedgerService({
  dshHome,
  ledgerDir,
  isReadOnly = () => false,
  maxBooks = LEDGER_MAX_BOOKS,
  maxBytes = LEDGER_MAX_BYTES,
  warn = () => {},
  openAppendFile = openFile,
} = {}) {
  const dir = ledgerDir ?? join(dshHome, 'omnimux', 'bots', 'ledger')
  const managedRoot = resolve(ledgerDir ? dirname(dir) : dshHome)
  const managedDirs = relative(managedRoot, resolve(dir)).split(sep).filter(Boolean)
  const pathOf = book => join(dir, bookFile(book))
  const writes = () => !isReadOnly?.()

  /** @type {Map<string, { records: object[], bySeq: Map<number, object>, size: number, bytes: number, ino: number, dev: number, readOnly: boolean, torn: boolean, durable?: boolean, directorySynced?: boolean, view?: object }>} */
  const books = new Map()
  let totalBytes = 0
  const writing = new Map()
  const lastWrite = new Map()
  const dropGen = new Map()
  const activeMerges = new Map()
  const importers = new Map()
  const uncertainBooks = new Set()
  const unpersisted = new WeakSet()
  const persistedGen = new Map()
  const bumpPersistedGen = (book) => {
    persistedGen.set(book, (persistedGen.get(book) ?? 0) + 1)
  }
  let closed = false

  function enqueueWrite(book, write, onFailure, preserveBook = false) {
    const run = (writing.get(book) ?? Promise.resolve()).then(write)
    const current = run.catch(onFailure).finally(() => {
      if (writing.get(book) === current) {
        writing.delete(book)
        evict(preserveBook ? book : undefined)
      }
      if (lastWrite.get(book) === run) lastWrite.delete(book)
    })
    lastWrite.set(book, run)
    writing.set(book, current)
    return run
  }

  const evict = (keepBook) => {
    if (books.size <= maxBooks && totalBytes <= maxBytes) return
    for (const [key, entry] of books) {
      if (books.size <= maxBooks && totalBytes <= maxBytes) break
      if (key === keepBook || writing.has(key)) continue
      books.delete(key)
      totalBytes -= entry.bytes
    }
  }

  const touch = (book, entry) => {
    books.delete(book)
    books.set(book, entry)
  }

  const setBook = (book, entry) => {
    const prev = books.get(book)
    if (prev !== undefined) totalBytes -= prev.bytes
    books.delete(book)
    books.set(book, entry)
    totalBytes += entry.bytes
    evict(book)
  }

  const index = (records) => {
    const bySeq = new Map()
    for (const record of records) {
      if (Number.isInteger(record.seq)) bySeq.set(record.seq, record)
    }
    return bySeq
  }

  const note = (view, record, at) => {
    if (Number.isInteger(record.seq)) {
      if (record.seq <= view.last) view.ascending = false
      view.first = Math.min(view.first, record.seq)
      view.last = Math.max(view.last, record.seq)
    }
    if (typeof record.postKey === 'string' && !view.posts.has(record.postKey)) {
      view.posts.set(record.postKey, record)
    }
    const relayPost = record.openingPost === true && record.from === 'user'
      && typeof record.postKey === 'string' && Array.isArray(record.relayMessageIds)
    if (typeof record.relaySessionId === 'string' && (relayPost || record.event === 'discard-relay-context')) {
      const index = view.relayPosts.get(record.relaySessionId) ?? { posted: new Map(), discardedContext: new Map() }
      for (const id of relayPost ? record.relayMessageIds : []) {
        if (typeof id === 'string' && !index.posted.has(id)) index.posted.set(id, record)
      }
      if (Array.isArray(record.discardedRelayContextIds)) {
        for (const id of record.discardedRelayContextIds) {
          if (typeof id === 'string' && !index.discardedContext.has(id)) index.discardedContext.set(id, record)
        }
      }
      view.relayPosts.set(record.relaySessionId, index)
    }
    if (record.event === 'anchor') {
      if (!view.anchors.has(record.id)) view.anchors.set(record.id, { at, index: view.anchorEntries.length })
      view.anchorEntries.push({ at, id: record.id, from: record.from })
    }
  }

  const viewOf = (entry) => {
    if (entry.view !== undefined) return entry.view
    const view = { ascending: true, first: Infinity, last: -Infinity, anchors: new Map(), anchorEntries: [], posts: new Map(), relayPosts: new Map() }
    entry.records.forEach((record, at) => note(view, record, at))
    entry.view = view
    return view
  }

  function locateBook(book) {
    if (!lstatSync(managedRoot).isDirectory()) throw ledgerError('unavailable', 'Invalid ledger root.')
    let folder = realpathSync(managedRoot)
    for (const segment of managedDirs) {
      folder = join(folder, segment)
      if (!lstatSync(folder).isDirectory()) throw ledgerError('unavailable', 'Invalid ledger directory.')
    }
    if (realpathSync(folder) !== folder) throw ledgerError('unavailable', 'The ledger directory moved.')
    const path = join(folder, bookFile(book))
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.nlink !== 1) throw ledgerError('unavailable', 'Invalid ledger file.')
    return { path, stat }
  }

  const noFollowFlags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const matchesFile = (expected, actual) => actual.isFile() && actual.nlink === 1
    && actual.ino === expected.ino && actual.dev === expected.dev

  const statOf = (book) => {
    try {
      return locateBook(book).stat
    } catch {
      return undefined
    }
  }

  function open(book) {
    const known = books.get(book)
    const canWrite = writes()
    if (known !== undefined && canWrite && !known.readOnly && !known.readError) {
      touch(book, known)
      evict(book)
      return known
    }
    const stat = !canWrite ? statOf(book) : undefined
    if (known !== undefined && !canWrite) {
      const currentSize = stat?.size ?? -1
      const sameFile = stat !== undefined && stat.ino !== 0 && stat.ino === known.ino && stat.dev === known.dev
      if ((stat === undefined && known.size === -1) || (!known.torn && sameFile && currentSize === known.size)) {
        touch(book, known)
        evict(book)
        return known
      }
      if (sameFile && currentSize > known.size && known.size > 0 && !known.torn) {
        let fd
        let validTail = false
        try {
          fd = openSync(locateBook(book).path, constants.O_RDONLY | noFollowFlags)
          const fdStat = fstatSync(fd)
          if (fdStat.ino !== 0 && matchesFile(known, fdStat) && fdStat.size >= known.size) {
            const length = fdStat.size - known.size
            if (length === 0) {
              validTail = true
            } else {
              const tailBuf = Buffer.alloc(length)
              let offset = 0
              while (offset < length) {
                const bytesRead = readSync(fd, tailBuf, offset, length - offset, known.size + offset)
                if (bytesRead === 0) break
                offset += bytesRead
              }
              const chunk = tailBuf.subarray(0, offset)
              const parsedTail = parseBookWithTail(chunk)
              let lastSeq = known.records.at(-1)?.seq
              let reorder = false
              for (const record of parsedTail.records) {
                if (record.seq < lastSeq) reorder = true
                lastSeq = record.seq
                known.records.push(record)
                if (Number.isInteger(record.seq)) known.bySeq.set(record.seq, record)
                if (known.view !== undefined) note(known.view, record, known.records.length - 1)
              }
              if (reorder && String(book).startsWith('group-')) {
                roomRowsInOrder(book, known.records)
                known.bySeq = index(known.records)
                known.view = undefined
              }
              known.size += offset
              known.bytes += offset
              totalBytes += offset
              if (parsedTail.hasTornTail || (offset > 0 && chunk[offset - 1] !== 0x0a)) known.torn = true
              validTail = true
            }
          }
        } catch {
          // Fall back to full read below.
        } finally {
          if (fd !== undefined) try { closeSync(fd) } catch {}
        }
        if (validTail) {
          touch(book, known)
          evict(book)
          return known
        }
      }
    }

    let buf
    let size = -1
    let ino = 0
    let dev = 0
    let fd
    let readError
    try {
      const located = locateBook(book)
      fd = openSync(located.path, constants.O_RDONLY | noFollowFlags)
      const fileStat = fstatSync(fd)
      if (!matchesFile(located.stat, fileStat)) throw ledgerError('unavailable', 'The ledger file moved before reading.')
      ino = fileStat.ino
      dev = fileStat.dev
      buf = readFileSync(fd)
      size = buf.length
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        readError = error
        warn('omnimux-bots: ledger read failed', error)
      }
    } finally {
      if (fd !== undefined) try { closeSync(fd) } catch {}
    }

    let records = []
    let torn = false
    if (buf !== undefined) {
      const parsed = parseBookWithTail(buf)
      records = roomRowsInOrder(book, parsed.records)
      torn = parsed.hasTornTail
      if (parsed.hasTornTail && parsed.validEndOffset < buf.length) {
        // Let a pending writer finish. History reads cannot retry an
        // unconfirmed truncation or rollback on its behalf.
        if (canWrite && !writing.has(book) && !uncertainBooks.has(book)) {
          let writeFd
          let repairing = false
          try {
            const located = locateBook(book)
            writeFd = openSync(located.path, constants.O_RDWR | noFollowFlags)
            const current = fstatSync(writeFd)
            if (!matchesFile({ ino, dev }, current) || current.size !== buf.length || !writes()) {
              throw ledgerError('unavailable', 'The ledger file moved before repair.')
            }
            repairing = true
            fs.ftruncateSync(writeFd, parsed.validEndOffset)
            fs.fsyncSync(writeFd)
            size = parsed.validEndOffset
            torn = false
          } catch (error) {
            if (repairing) uncertainBooks.add(book)
            warn('omnimux-bots: ledger tail-truncation self-heal failed', error)
          } finally {
            if (writeFd !== undefined) {
              try { closeSync(writeFd) } catch (error) { warn('omnimux-bots: ledger close failed', error) }
            }
          }
        }
      }
    } else if (readError === undefined) {
      const prefix = String(book).slice(0, String(book).indexOf('-') + 1)
      const imported = importers.get(prefix)?.(book)
      if (imported !== undefined && imported.length > 0) {
        records = imported
        let importedPersisted = false
        if (canWrite) {
          try {
            mkdirSync(dir, { recursive: true, mode: 0o700 })
            const temp = `${pathOf(book)}.${process.pid}.tmp`
            writeFileSync(temp, records.map(r => `${JSON.stringify(r)}\n`).join(''), { encoding: 'utf8', mode: 0o600 })
            renameSync(temp, pathOf(book))
            try { chmodSync(pathOf(book), 0o600) } catch {}
            const writtenStat = statOf(book)
            size = writtenStat?.size ?? -1
            ino = writtenStat?.ino ?? 0
            dev = writtenStat?.dev ?? 0
            importedPersisted = true
            bumpPersistedGen(book)
          } catch (error) {
            warn('omnimux-bots: ledger import write failed', error)
          }
        }
        if (!importedPersisted) {
          for (const record of records) unpersisted.add(record)
        }
      }
    }

    const entry = {
      records,
      bySeq: index(records),
      readError,
      size,
      bytes: Math.max(size, 0),
      ino,
      dev,
      readOnly: !canWrite,
      torn,
      durable: canWrite && buf !== undefined && !torn,
    }
    setBook(book, entry)
    return entry
  }

  function openForReceipt(book) {
    // The first lookup can itself encounter an uncertain repair in open().
    const entry = open(book)
    if (uncertainBooks.has(book)) throw ledgerError('unknown-delivery', 'The last ledger write could not be verified.')
    return entry
  }

  function append(book, record) {
    if (closed) return record
    const entry = open(book)
    entry.durable = false
    const entryRecord = { ...record }
    if (!Number.isInteger(entryRecord.seq) && entryRecord.event === undefined) {
      const last = viewOf(entry).last
      entryRecord.seq = last > 0 ? last + 1 : 1
    }
    entry.records.push(entryRecord)
    const merging = activeMerges.get(book)
    if (merging !== undefined) {
      for (const bucket of merging) bucket.push(entryRecord)
    }
    if (Number.isInteger(entryRecord.seq)) entry.bySeq.set(entryRecord.seq, entryRecord)
    if (entry.view !== undefined) note(entry.view, entryRecord, entry.records.length - 1)
    unpersisted.add(entryRecord)
    if (!writes()) return entryRecord

    let addedBytes = 0
    enqueueWrite(book, async () => {
      const line = `${entry.torn ? '\n' : ''}${JSON.stringify(entryRecord)}\n`
      entry.torn = false
      addedBytes = Buffer.byteLength(line)
      entry.size = (entry.size < 0 ? 0 : entry.size) + addedBytes
      entry.bytes += addedBytes
      if (books.get(book) === entry) totalBytes += addedBytes
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await appendFile(pathOf(book), line, { encoding: 'utf8', mode: 0o600 })
      try { chmodSync(pathOf(book), 0o600) } catch {}
      unpersisted.delete(entryRecord)
      bumpPersistedGen(book)
    }, (error) => {
      warn('omnimux-bots: ledger append failed', error)
      if (books.get(book) !== entry) return
      entry.records = entry.records.filter(item => item !== entryRecord)
      entry.view = undefined
      if (Number.isInteger(entryRecord.seq) && entry.bySeq.get(entryRecord.seq) === entryRecord) {
        entry.bySeq = index(entry.records)
      }
      entry.torn = true
      entry.size = -1
      const nextBytes = Math.max(0, entry.bytes - addedBytes)
      totalBytes += nextBytes - entry.bytes
      entry.bytes = nextBytes
    })
    evict(book)
    return entryRecord
  }

  async function ensureLedgerDirectory() {
    await mkdir(managedRoot, { recursive: true, mode: 0o700 })
    if (!(await lstat(managedRoot)).isDirectory()) {
      throw ledgerError('unavailable', 'The managed ledger root is not a directory.')
    }
    const root = await realpath(managedRoot)
    let parent = root
    for (const segment of managedDirs) {
      const path = join(parent, segment)
      let folder = await lstatOrMissing(path)
      if (folder === undefined) {
        await mkdir(path, { mode: 0o700 }).catch(error => {
          if (error?.code !== 'EEXIST') throw error
        })
        folder = await lstat(path)
        if (folder.isDirectory()) await syncDirectory(parent)
      }
      if (!folder.isDirectory() || await realpath(path) !== path) {
        throw ledgerError('unavailable', 'The ledger directory is outside its managed location.')
      }
      parent = path
    }
    return parent
  }

  function withDurableBook(book, action) {
    const generation = dropGen.get(book) ?? 0
    const checkWritable = () => {
      if (!writes()) throw ledgerError('readonly', 'The ledger is read-only.')
      if ((dropGen.get(book) ?? 0) !== generation) throw ledgerError('stale', 'The ledger was removed.')
      if (uncertainBooks.has(book)) throw ledgerError('unknown-delivery', 'The last ledger write could not be verified.')
    }
    if (closed) return Promise.reject(ledgerError('closed', 'The ledger is closed.'))

    return enqueueWrite(book, async () => {
      checkWritable()
      const folder = await ensureLedgerDirectory()
      const path = join(folder, basename(pathOf(book)))
      const beforeOpen = await lstatOrMissing(path)
      if (beforeOpen !== undefined && (!beforeOpen.isFile() || beforeOpen.nlink !== 1)) {
        throw ledgerError('unavailable', 'The ledger path is not a managed regular file.')
      }
      const file = await openAppendFile(path, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | noFollowFlags, 0o600)
      try {
        const stat = await file.stat()
        const current = await lstat(path)
        if (!matchesFile(current, stat) || !current.isFile()
            || (beforeOpen !== undefined && !matchesFile(beforeOpen, stat)) || await realpath(path) !== path) {
          throw ledgerError('unavailable', 'The ledger file moved before writing.')
        }

        let entry = books.get(book)
        if (entry?.durable !== true || entry.size !== stat.size || entry.ino !== stat.ino || entry.dev !== stat.dev) {
          const bytes = stat.size > 0 ? await file.readFile() : Buffer.alloc(0)
          const { records, hasTornTail, validEndOffset } = parseBookWithTail(bytes)
          const size = hasTornTail ? validEndOffset : bytes.length
          checkWritable()
          if (size !== bytes.length) {
            try {
              await file.truncate(size)
              await file.sync()
            } catch (error) {
              // A second open can see a shorter file even when sync failed.
              // It cannot prove that the repair reached durable storage.
              uncertainBooks.add(book)
              throw ledgerError('unknown-delivery', 'Could not confirm the ledger tail repair.', error)
            }
            checkWritable()
          }
          roomRowsInOrder(book, records)
          entry = {
            records, bySeq: index(records), size, bytes: size, ino: stat.ino, dev: stat.dev, readOnly: false,
            torn: size > 0 && bytes[size - 1] !== 0x0a, durable: true,
          }
          setBook(book, entry)
        }

        async function persist(rows) {
          if (rows.length === 0) return
          const line = `${entry.torn ? '\n' : ''}${rows.map(row => JSON.stringify(row)).join('\n')}\n`
          // Keep the offset until fsync succeeds. Retry only when the previous
          // contents are restored, with no optimistic record in the read cache.
          const previousSize = entry.size
          checkWritable()
          try {
            await file.writeFile(line, 'utf8')
            await file.sync()
            if (!entry.directorySynced) {
              await syncDirectory(folder)
              entry.directorySynced = true
            }
            checkWritable()
          } catch (error) {
            try {
              if (!writes()) throw error
              await file.truncate(previousSize)
              await file.sync()
            } catch (rollbackError) {
              uncertainBooks.add(book)
              throw ledgerError('unknown-delivery', 'Could not restore the ledger after a failed write.', rollbackError)
            }
            throw error
          }
          const addedBytes = Buffer.byteLength(line)
          entry.size += addedBytes
          entry.bytes += addedBytes
          totalBytes += addedBytes
          entry.torn = false
          const firstNew = entry.records.length
          const needsOrder = firstNew > 0 && rows[0].seq < entry.records[firstNew - 1].seq
          for (const row of rows) {
            entry.records.push(row)
            entry.bySeq.set(row.seq, row)
            if (entry.view !== undefined) note(entry.view, row, entry.records.length - 1)
          }
          if (needsOrder) {
            roomRowsInOrder(book, entry.records)
            entry.view = undefined
          }
          bumpPersistedGen(book)
          touch(book, entry)
        }

        return await action(entry, persist)
      } finally {
        await file.close().catch(error => warn('omnimux-bots: ledger close failed', error))
      }
    }, error => warn('omnimux-bots: durable ledger write failed', error), true)
  }

  const toJsonRecord = row => JSON.parse(JSON.stringify(row))

  async function appendDurable(book, row) {
    if (!Number.isSafeInteger(row?.seq) || row.seq < 0) {
      throw ledgerError('invalid', 'A durable ledger record needs a valid sequence.')
    }
    const record = toJsonRecord(row)
    return withDurableBook(book, async (entry, persist) => {
      const indexed = entry.bySeq.get(record.seq)
      const samePost = record.postKey === undefined ? undefined : viewOf(entry).posts.get(record.postKey)
      if ((indexed !== undefined && !isDeepStrictEqual(indexed, record))
          || (samePost !== undefined && !isDeepStrictEqual(samePost, record))) {
        throw ledgerError('conflict', 'This ledger sequence or post key is already in use.')
      }
      if (indexed !== undefined) return indexed
      await persist([record])
      return record
    })
  }

  function reconcileRoom(book, room) {
    return withDurableBook(book, async (entry, persist) => {
      const missing = new Map()
      const missingPosts = new Map()
      const existingPosts = viewOf(entry).posts
      for (const row of (room?.log ?? []).slice(-ROOM_LOG_CACHE_MAX)) {
        if (!Number.isSafeInteger(row?.seq) || row.seq < 0) continue
        const record = toJsonRecord(row)
        const existing = entry.bySeq.get(row.seq) ?? missing.get(row.seq)
        const samePost = record.postKey === undefined
          ? undefined
          : (existingPosts.get(record.postKey) ?? missingPosts.get(record.postKey))
        if ((existing !== undefined && !isDeepStrictEqual(existing, record))
            || (samePost !== undefined && !isDeepStrictEqual(samePost, record))) {
          throw ledgerError('conflict', 'The room cache and ledger disagree on a sequence or post key.')
        }
        if (existing === undefined) {
          missing.set(row.seq, record)
          if (record.postKey !== undefined) missingPosts.set(record.postKey, record)
        }
      }
      if (missing.size !== 0) {
        await persist([...missing.values()].sort((a, b) => a.seq - b.seq))
      }
      const log = []
      const seen = new Set()
      for (let i = entry.records.length - 1; i >= 0 && log.length < ROOM_LOG_CACHE_MAX; i -= 1) {
        const row = entry.records[i]
        if (!Number.isSafeInteger(row.seq) || seen.has(row.seq)) continue
        log.push(row)
        seen.add(row.seq)
      }
      const seq = Math.max(Number.isSafeInteger(room?.seq) ? room.seq : 0, viewOf(entry).last)
      return { seq, log: log.reverse() }
    })
  }

  const flush = async (book) => {
    if (book !== undefined) return writing.get(book)
    await Promise.all([...writing.values()])
  }

  function prepend(book, records) {
    const entry = open(book)
    const added = []
    const seen = new Set()
    for (const record of records) {
      if (!Number.isInteger(record?.seq) || entry.bySeq.has(record.seq) || seen.has(record.seq)) continue
      seen.add(record.seq)
      added.push(record)
    }
    if (added.length === 0) return 0
    added.sort((a, b) => a.seq - b.seq)
    entry.records = [...added, ...entry.records]
    entry.view = undefined
    for (const record of added) {
      entry.bySeq.set(record.seq, record)
      unpersisted.add(record)
    }
    if (!writes()) return added.length

    const included = new Set(entry.records)
    let wasTorn = false
    let deltaBytes = 0
    const run = (writing.get(book) ?? Promise.resolve()).then(async () => {
      wasTorn = entry.torn
      const snapshot = entry.records.filter(record => included.has(record)).map(record => `${JSON.stringify(record)}\n`).join('')
      entry.torn = false
      const nextBytes = Buffer.byteLength(snapshot)
      deltaBytes = nextBytes - entry.bytes
      if (books.get(book) === entry) totalBytes += deltaBytes
      entry.size = nextBytes
      entry.bytes = nextBytes
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const temp = `${pathOf(book)}.${process.pid}.tmp`
      await writeFile(temp, snapshot, { encoding: 'utf8', mode: 0o600 })
      await replaceFile(temp, pathOf(book))
      try { chmodSync(pathOf(book), 0o600) } catch {}
      for (const record of added) unpersisted.delete(record)
      bumpPersistedGen(book)
    })
    const current = run.catch((error) => {
      warn('omnimux-bots: ledger prepend failed', error)
      if (books.get(book) !== entry) return
      const dropped = new Set(added)
      entry.records = entry.records.filter(record => !dropped.has(record))
      entry.view = undefined
      for (const record of added) if (entry.bySeq.get(record.seq) === record) entry.bySeq.delete(record.seq)
      if (wasTorn) entry.torn = true
      entry.size = -1
      const rolledBytes = Math.max(0, entry.bytes - deltaBytes)
      totalBytes += rolledBytes - entry.bytes
      entry.bytes = rolledBytes
    }).finally(() => {
      if (writing.get(book) === current) {
        writing.delete(book)
        evict()
      }
      if (lastWrite.get(book) === run) lastWrite.delete(book)
    })
    lastWrite.set(book, run)
    writing.set(book, current)
    evict(book)
    return added.length
  }

  async function mergeRecords(book, incoming) {
    if (!writes()) return false
    const list = Array.isArray(incoming) ? incoming.filter(record => record !== null && typeof record === 'object') : []
    if (list.length === 0) return true
    const gen = dropGen.get(book) ?? 0
    const initialKnown = books.get(book)
    const preIncluded = initialKnown !== undefined && !initialKnown.readOnly ? new Set(initialKnown.records) : undefined
    const appendedAfter = []
    let mergeSet = activeMerges.get(book)
    if (mergeSet === undefined) {
      mergeSet = new Set()
      activeMerges.set(book, mergeSet)
    }
    mergeSet.add(appendedAfter)
    const untrack = () => {
      mergeSet.delete(appendedAfter)
      if (mergeSet.size === 0 && activeMerges.get(book) === mergeSet) activeMerges.delete(book)
    }
    const run = (writing.get(book) ?? Promise.resolve()).then(async () => {
      try {
        if (!writes() || (dropGen.get(book) ?? 0) !== gen) return false
        let diskText
        try {
          diskText = readFileSync(pathOf(book), 'utf8')
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        const existingOnDisk = diskText !== undefined
        const current = preIncluded !== undefined
          ? initialKnown.records.filter(record => preIncluded.has(record))
          : (diskText === undefined ? [] : parseBook(diskText))
        const existingIds = new Set()
        for (const record of current) {
          if (record?.event === undefined && typeof record?.id === 'string' && record.id !== '') {
            existingIds.add(record.id)
          }
        }
        const deduped = []
        const seenIncoming = new Map()
        for (const record of list) {
          if (typeof record.id === 'string' && record.id !== '') {
            if (existingIds.has(record.id)) continue
            const prevAt = seenIncoming.get(record.id)
            if (prevAt !== undefined) deduped[prevAt] = record
            else {
              seenIncoming.set(record.id, deduped.length)
              deduped.push(record)
            }
          } else {
            deduped.push(record)
          }
        }
        if (existingOnDisk && deduped.length === 0) return true
        const merged = deduped.length > 0 ? [...deduped, ...current] : [...current]
        if (merged.length === 0) return true
        const snapshot = merged.map(record => `${JSON.stringify(record)}\n`).join('')
        await mkdir(dir, { recursive: true, mode: 0o700 })
        if (!writes() || (dropGen.get(book) ?? 0) !== gen) return false
        const temp = `${pathOf(book)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
        try {
          await writeFile(temp, snapshot, { encoding: 'utf8', mode: 0o600 })
          if (!writes() || (dropGen.get(book) ?? 0) !== gen) {
            await unlink(temp).catch(() => {})
            return false
          }
          await replaceFile(temp, pathOf(book))
          try { chmodSync(pathOf(book), 0o600) } catch {}
        } catch (error) {
          await unlink(temp).catch(() => {})
          throw error
        }
        if ((dropGen.get(book) ?? 0) !== gen) return false
        bumpPersistedGen(book)
        const records = appendedAfter.length > 0 ? [...merged, ...appendedAfter] : merged
        const nextBytes = Buffer.byteLength(snapshot)
        const live = books.get(book)
        if (live !== undefined && !live.readOnly) {
          totalBytes += nextBytes - live.bytes
          live.records = records
          live.bySeq = index(records)
          live.view = undefined
          live.size = nextBytes
          live.bytes = nextBytes
          live.torn = false
          touch(book, live)
          evict(book)
        } else {
          setBook(book, {
            records,
            bySeq: index(records),
            size: nextBytes,
            bytes: nextBytes,
            ino: 0,
            dev: 0,
            readOnly: false,
            torn: false,
          })
        }
        return true
      } finally {
        untrack()
      }
    })
    const current = run.catch((error) => {
      warn('omnimux-bots: ledger merge failed', error)
    }).finally(() => {
      if (writing.get(book) === current) {
        writing.delete(book)
        evict()
      }
      if (lastWrite.get(book) === run) lastWrite.delete(book)
    })
    lastWrite.set(book, run)
    writing.set(book, current)
    try {
      return await run
    } catch {
      return false
    }
  }

  function drop(book) {
    dropGen.set(book, (dropGen.get(book) ?? 0) + 1)
    persistedGen.delete(book)
    const prev = books.get(book)
    if (prev !== undefined) {
      books.delete(book)
      totalBytes -= prev.bytes
    }
    lastWrite.delete(book)
    if (!writes()) return
    const run = (writing.get(book) ?? Promise.resolve()).then(() => rm(pathOf(book), { force: true }))
    const current = run.catch(() => {}).finally(() => {
      if (writing.get(book) === current) {
        writing.delete(book)
        evict()
      }
    })
    writing.set(book, current)
  }

  function range(book, from, to) {
    const entry = open(book)
    const view = viewOf(entry)
    const start = Math.max(Math.ceil(from), view.first)
    const end = to === undefined ? view.last : Math.min(to, view.last)
    if (!view.ascending || end - start > entry.records.length) {
      return entry.records.filter(record => Number.isInteger(record.seq) && record.seq >= from && (to === undefined || record.seq <= to))
    }
    const rows = []
    for (let seq = start; seq <= end; seq += 1) {
      const record = entry.bySeq.get(seq)
      if (record !== undefined) rows.push(record)
    }
    return rows
  }

  function search(book, query, pickOrOptions) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return []
    const pick = typeof pickOrOptions === 'function' ? pickOrOptions : (pickOrOptions?.pick ?? (record => record.text))
    const filter = typeof pickOrOptions === 'object' && typeof pickOrOptions?.filter === 'function' ? pickOrOptions.filter : undefined
    const limit = typeof pickOrOptions === 'object' && Number.isInteger(pickOrOptions?.limit) && pickOrOptions.limit > 0
      ? pickOrOptions.limit
      : SEARCH_MAX
    const records = open(book).records
    const hits = []
    for (let at = records.length - 1; at >= 0; at -= 1) {
      const record = records[at]
      if (filter !== undefined && !filter(record)) continue
      const text = pick(record)
      if (typeof text !== 'string' || text === '') continue
      const value = text.toLowerCase()
      if (words.every(word => value.includes(word))) {
        hits.push(record)
        if (hits.length === limit) break
      }
    }
    return hits
  }

  function read(book, { afterSeq, beforeSeq, limit = 50, query } = {}) {
    const entry = open(book)
    const all = entry.records.filter(r => r && r.event === undefined && Number.isInteger(r.seq))
    const totalSeq = all.length > 0 ? all[all.length - 1].seq : 0
    const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50

    let filtered = all
    if (typeof query === 'string' && query.trim() !== '') {
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
      filtered = all.filter(r => typeof r.text === 'string' && words.every(w => r.text.toLowerCase().includes(w)))
    }

    if (Number.isInteger(afterSeq) && afterSeq >= 0) {
      const after = filtered.filter(r => r.seq > afterSeq)
      const rows = after.slice(0, cap)
      return {
        rows,
        totalSeq,
        hasMoreBefore: rows.length > 0 ? filtered[0].seq < rows[0].seq : filtered.length > 0,
        hasMoreAfter: after.length > rows.length,
      }
    }

    if (Number.isInteger(beforeSeq) && beforeSeq > 0) {
      const before = filtered.filter(r => r.seq < beforeSeq)
      const start = Math.max(0, before.length - cap)
      const rows = before.slice(start)
      return {
        rows,
        totalSeq,
        hasMoreBefore: start > 0,
        hasMoreAfter: rows.length > 0
          ? rows[rows.length - 1].seq < filtered[filtered.length - 1].seq
          : filtered.some(r => r.seq >= beforeSeq),
      }
    }

    const start = Math.max(0, filtered.length - cap)
    const rows = filtered.slice(start)
    return {
      rows,
      totalSeq,
      hasMoreBefore: start > 0,
      hasMoreAfter: false,
    }
  }

  return {
    dir,
    pathOf,
    open,
    hasBook: book => books.has(book) || statOf(book) !== undefined,
    append,
    appendDurable,
    reconcileRoom,
    findByPostKey: (book, postKey) => viewOf(openForReceipt(book)).posts.get(postKey),
    findRelayPosts: (book, sessionId, messageIds, contextIds) => {
      const entry = openForReceipt(book)
      if (entry.readError) throw ledgerError('unknown-delivery', 'The group relay ledger could not be verified.', entry.readError)
      const index = viewOf(entry).relayPosts.get(sessionId)
      const rows = new Map()
      for (const id of messageIds) {
        const row = index?.posted.get(id) ?? (contextIds.has(id) ? index?.discardedContext.get(id) : undefined)
        if (row) rows.set(id, row)
      }
      return rows
    },
    prepend,
    mergeRecords,
    flush,
    written: book => lastWrite.get(book) ?? Promise.resolve(),
    isPersisted: (book, record) => {
      if (!record || typeof record !== 'object') return false
      // Known-unpersisted records (in-flight append/prepend, read-only import)
      // answer from memory without opening the book.
      if (unpersisted.has(record)) return false
      if (uncertainBooks.has(book)) return false
      const entry = open(book)
      if (entry.readError) return false
      if (Number.isInteger(record.seq)) return entry.bySeq.get(record.seq) === record
      return entry.records.includes(record)
    },
    // Reuse one `open(book)` result across a single synchronous scan so each
    // record check is O(1) in memory (`unpersisted` + `bySeq` identity check).
    persistedSnapshot: (book) => {
      if (uncertainBooks.has(book)) return () => false
      const entry = open(book)
      const usable = !entry.readError
      return (record) => {
        if (!usable || !record || typeof record !== 'object' || unpersisted.has(record)) return false
        if (Number.isInteger(record.seq)) return entry.bySeq.get(record.seq) === record
        return entry.records.includes(record)
      }
    },
    persistedGen: book => persistedGen.get(book) ?? 0,
    drop,
    deleteBook: drop,
    records: book => open(book).records,
    record: (book, seq) => open(book).bySeq.get(seq),
    after: (book, since) => (since === undefined ? [...open(book).records] : range(book, Math.floor(since) + 1)),
    range,
    read,
    search,
    anchorAt: (book, id) => viewOf(open(book)).anchors.get(id)?.at ?? -1,
    nextAnchor: (book, from, anchor) => {
      const view = viewOf(open(book))
      if (anchor !== undefined) {
        const hit = view.anchors.get(anchor)
        if (hit !== undefined) return view.anchorEntries[hit.index + 1]?.from
      }
      let min
      for (const entry of view.anchorEntries) {
        if (entry.from > from && (min === undefined || entry.from < min)) min = entry.from
      }
      return min
    },
    firstSeq: (book) => {
      const first = viewOf(open(book)).first
      return first === Infinity ? undefined : first
    },
    lastSeq: (book) => {
      const last = viewOf(open(book)).last
      return last > 0 ? last : 0
    },
    importer: (prefix, readFn) => { importers.set(prefix, readFn) },
    cachedBooks: () => books.size,
    cachedBytes: () => totalBytes,
    async close() {
      if (closed) return
      closed = true
      await flush().catch(() => {})
      books.clear()
      totalBytes = 0
    },
  }
}
