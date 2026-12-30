/**
 * Read-only archive table-of-contents inspector. NEVER extracts entries to disk.
 * Pure-TS bounded parsers for ZIP/JAR and TAR/TGZ/TAR.GZ/GZ; safe list-only CLI
 * probe (`bsdtar`/`7z`, no shell) for 7z/rar/bz2/xz/zst.
 * @module omnimux-viewer/sidebar-archive
 */

import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import { createGunzip } from 'node:zlib'

const runFile = promisify(execFile)

export const ARCHIVE_MAX_ENTRIES = 2000
export const ARCHIVE_MAX_CD_BYTES = 16 * 1024 * 1024
export const ARCHIVE_MAX_GUNZIP_BYTES = 64 * 1024 * 1024
export const ARCHIVE_CLI_TIMEOUT_MS = 10_000
export const ARCHIVE_CLI_MAX_BUFFER = 2 * 1024 * 1024

export interface ArchiveEntry {
  readonly path: string
  readonly isDir: boolean
  readonly size: number
  readonly compressedSize?: number
  readonly mtime?: string
  readonly encrypted?: boolean
  readonly unsafePath: boolean
}

export interface ArchiveListingResult {
  readonly supported: true
  readonly format: string
  readonly entries: readonly ArchiveEntry[]
  readonly totalUncompressedBytes: number
  readonly truncated: boolean
  readonly unsafeCount: number
}

export interface ArchiveUnsupportedResult {
  readonly supported: false
  readonly code: 'inspector-unavailable' | 'invalid-archive' | 'archive-too-large'
  readonly message: string
}

export type ArchiveInspectResult = ArchiveListingResult | ArchiveUnsupportedResult

export function isUnsafeArchivePath(entryPath: string): boolean {
  const normalized = entryPath.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return true
  const segments = normalized.split('/')
  return segments.includes('..')
}

function dosDateTimeToIso(dosDate: number, dosTime: number): string | undefined {
  const day = dosDate & 0x1f
  const month = (dosDate >> 5) & 0x0f
  const year = ((dosDate >> 9) & 0x7f) + 1980
  const sec = (dosTime & 0x1f) * 2
  const min = (dosTime >> 5) & 0x3f
  const hour = (dosTime >> 11) & 0x1f
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const d = new Date(Date.UTC(year, month - 1, day, hour, min, sec))
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

async function readZipEntries(filePath: string, format: string): Promise<ArchiveInspectResult> {
  let handle: FileHandle | undefined
  try {
    handle = await open(filePath, 'r')
    const st = await handle.stat()
    const fileSize = st.size
    if (fileSize < 22) {
      return { supported: false, code: 'invalid-archive', message: 'ZIP archive is too small' }
    }
    const tailLen = Math.min(fileSize, 65_557)
    const tail = Buffer.alloc(tailLen)
    await handle.read(tail, 0, tailLen, fileSize - tailLen)

    let eocdPos = -1
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tail.readUInt16LE(i + 20)
        if (i + 22 + commentLen <= tailLen) {
          eocdPos = i
          break
        }
      }
    }
    if (eocdPos < 0) {
      return { supported: false, code: 'invalid-archive', message: 'ZIP End-of-Central-Directory not found' }
    }

    const totalEntriesReported = tail.readUInt16LE(eocdPos + 10)
    const cdSize = tail.readUInt32LE(eocdPos + 12)
    const cdOffset = tail.readUInt32LE(eocdPos + 16)
    if (cdSize > ARCHIVE_MAX_CD_BYTES) {
      return { supported: false, code: 'archive-too-large', message: 'ZIP central directory exceeds 16 MB limit' }
    }
    if (cdOffset + cdSize > fileSize) {
      return { supported: false, code: 'invalid-archive', message: 'ZIP central directory is out of bounds' }
    }

    const cdBuf = Buffer.alloc(cdSize)
    await handle.read(cdBuf, 0, cdSize, cdOffset)

    const entries: ArchiveEntry[] = []
    let pos = 0
    let totalBytes = 0
    let unsafeCount = 0
    let truncated = totalEntriesReported > ARCHIVE_MAX_ENTRIES

    while (pos + 46 <= cdSize && entries.length < ARCHIVE_MAX_ENTRIES) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break
      const flags = cdBuf.readUInt16LE(pos + 8)
      const dosTime = cdBuf.readUInt16LE(pos + 12)
      const dosDate = cdBuf.readUInt16LE(pos + 14)
      const compressedSize = cdBuf.readUInt32LE(pos + 20)
      const uncompressedSize = cdBuf.readUInt32LE(pos + 24)
      const nameLen = cdBuf.readUInt16LE(pos + 28)
      const extraLen = cdBuf.readUInt16LE(pos + 30)
      const commentLen = cdBuf.readUInt16LE(pos + 32)
      const headerEnd = pos + 46 + nameLen + extraLen + commentLen
      if (headerEnd > cdSize) break

      const rawName = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
      const isDir = rawName.endsWith('/') || rawName.endsWith('\\')
      const unsafePath = isUnsafeArchivePath(rawName)
      if (unsafePath) unsafeCount++
      totalBytes += uncompressedSize
      const mtime = dosDateTimeToIso(dosDate, dosTime)
      entries.push({
        path: rawName,
        isDir,
        size: uncompressedSize,
        compressedSize,
        ...(mtime ? { mtime } : {}),
        encrypted: (flags & 0x01) !== 0,
        unsafePath,
      })
      pos = headerEnd
    }
    if (pos + 46 <= cdSize && cdBuf.readUInt32LE(pos) === 0x02014b50) {
      truncated = true
    }

    return {
      supported: true,
      format,
      entries,
      totalUncompressedBytes: totalBytes,
      truncated,
      unsafeCount,
    }
  } catch (err) {
    return {
      supported: false,
      code: 'invalid-archive',
      message: err instanceof Error ? err.message : 'Failed to read ZIP archive',
    }
  } finally {
    await handle?.close().catch(() => {})
  }
}

function readTarString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len)
  const nul = slice.indexOf(0)
  return slice.subarray(0, nul >= 0 ? nul : len).toString('utf8')
}

function readTarOctal(buf: Buffer, start: number, len: number): number {
  const raw = readTarString(buf, start, len).trim()
  if (!raw) return 0
  const parsed = parseInt(raw, 8)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function parseTarBuffer(buf: Buffer, format: string): ArchiveListingResult {
  const entries: ArchiveEntry[] = []
  let pos = 0
  let totalBytes = 0
  let unsafeCount = 0
  let truncated = false
  let pendingPaxPath: string | undefined
  let pendingGnuLongName: string | undefined

  while (pos + 512 <= buf.length) {
    const header = buf.subarray(pos, pos + 512)
    pos += 512
    if (header.every(b => b === 0)) break

    const rawName = readTarString(header, 0, 100)
    const prefix = readTarString(header, 345, 155)
    const size = readTarOctal(header, 124, 12)
    const mtimeSec = readTarOctal(header, 136, 12)
    const typeFlag = String.fromCharCode(header[156]!)
    const paddedSize = Math.ceil(size / 512) * 512

    if (typeFlag === 'x') {
      const paxRaw = buf.subarray(pos, Math.min(pos + size, buf.length)).toString('utf8')
      const match = /path=([^\n]+)\n/.exec(paxRaw)
      if (match?.[1]) pendingPaxPath = match[1]
      pos += paddedSize
      continue
    }

    if (typeFlag === 'L') {
      const longRaw = buf.subarray(pos, Math.min(pos + size, buf.length)).toString('utf8').replace(/\0+$/, '')
      if (longRaw) pendingGnuLongName = longRaw
      pos += paddedSize
      continue
    }

    if (typeFlag !== 'g') {
      if (entries.length >= ARCHIVE_MAX_ENTRIES) {
        truncated = true
        break
      }
      const entryPath = pendingPaxPath ?? pendingGnuLongName ?? (prefix ? `${prefix}/${rawName}` : rawName)
      pendingPaxPath = undefined
      pendingGnuLongName = undefined
      if (entryPath) {
        const isDir = typeFlag === '5' || entryPath.endsWith('/')
        const unsafePath = isUnsafeArchivePath(entryPath)
        if (unsafePath) unsafeCount++
        totalBytes += size
        const mtime = mtimeSec > 0 ? new Date(mtimeSec * 1000).toISOString() : undefined
        entries.push({
          path: entryPath,
          isDir,
          size,
          ...(mtime ? { mtime } : {}),
          unsafePath,
        })
      }
    }
    pos += paddedSize
  }

  return {
    supported: true,
    format,
    entries,
    totalUncompressedBytes: totalBytes,
    truncated,
    unsafeCount,
  }
}

async function readGunzippedPrefix(filePath: string): Promise<{ buffer: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let truncated = false
    const src = createReadStream(filePath)
    const gunzip = createGunzip({ maxOutputLength: ARCHIVE_MAX_GUNZIP_BYTES })
    let settled = false
    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      src.destroy()
      gunzip.destroy()
      if (err) reject(err)
      else resolve({ buffer: Buffer.concat(chunks, total), truncated })
    }
    gunzip.on('data', (chunk: Buffer) => {
      const remaining = ARCHIVE_MAX_GUNZIP_BYTES - total
      if (remaining <= 0) {
        truncated = true
        finish()
        return
      }
      if (chunk.byteLength > remaining) {
        chunks.push(chunk.subarray(0, remaining))
        total += remaining
        truncated = true
        finish()
        return
      }
      chunks.push(chunk)
      total += chunk.byteLength
    })
    gunzip.on('end', () => finish())
    gunzip.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
        truncated = true
        finish()
        return
      }
      finish(err)
    })
    src.on('error', err => finish(err))
    src.pipe(gunzip)
  })
}

async function readTarOrGzipEntries(filePath: string, lowerName: string): Promise<ArchiveInspectResult> {
  try {
    const isGzip = lowerName.endsWith('.tgz') || lowerName.endsWith('.tar.gz') || lowerName.endsWith('.gz')
    const isTar = lowerName.endsWith('.tar') || lowerName.endsWith('.tgz') || lowerName.endsWith('.tar.gz')
    if (isGzip && !isTar) {
      // Single-file gzip: inspect header without inflating unbounded payload.
      const handle = await open(filePath, 'r')
      try {
        const st = await handle.stat()
        const head = Buffer.alloc(Math.min(st.size, 256))
        await handle.read(head, 0, head.length, 0)
        if (head.length < 10 || head[0] !== 0x1f || head[1] !== 0x8b) {
          return { supported: false, code: 'invalid-archive', message: 'Invalid gzip header' }
        }
        const flags = head[3]!
        const mtimeSec = head.readUInt32LE(4)
        let pos = 10
        if (flags & 0x04 && pos + 2 <= head.length) {
          pos += 2 + head.readUInt16LE(pos)
        }
        let innerName = basename(filePath).replace(/\.gz$/i, '') || 'file'
        if (flags & 0x08 && pos < head.length) {
          const nul = head.indexOf(0, pos)
          if (nul > pos) innerName = head.subarray(pos, nul).toString('utf8')
        }
        const unsafePath = isUnsafeArchivePath(innerName)
        return {
          supported: true,
          format: 'GZ',
          entries: [{
            path: innerName,
            isDir: false,
            size: st.size,
            compressedSize: st.size,
            ...(mtimeSec > 0 ? { mtime: new Date(mtimeSec * 1000).toISOString() } : {}),
            unsafePath,
          }],
          totalUncompressedBytes: st.size,
          truncated: false,
          unsafeCount: unsafePath ? 1 : 0,
        }
      } finally {
        await handle.close().catch(() => {})
      }
    }

    if (isGzip) {
      const { buffer, truncated } = await readGunzippedPrefix(filePath)
      const parsed = parseTarBuffer(buffer, lowerName.endsWith('.tgz') ? 'TGZ' : 'TAR.GZ')
      return { ...parsed, truncated: parsed.truncated || truncated }
    }

    const handle = await open(filePath, 'r')
    try {
      const st = await handle.stat()
      const readSize = Math.min(st.size, ARCHIVE_MAX_GUNZIP_BYTES)
      const buf = Buffer.alloc(readSize)
      await handle.read(buf, 0, readSize, 0)
      const parsed = parseTarBuffer(buf, 'TAR')
      return { ...parsed, truncated: parsed.truncated || st.size > readSize }
    } finally {
      await handle.close().catch(() => {})
    }
  } catch (err) {
    return {
      supported: false,
      code: 'invalid-archive',
      message: err instanceof Error ? err.message : 'Failed to inspect archive',
    }
  }
}

async function probeWithCli(filePath: string, format: string): Promise<ArchiveInspectResult> {
  const candidates: { bin: string; args: string[]; kind: 'tar' | '7z' }[] = [
    { bin: 'bsdtar', args: ['-tvf', filePath], kind: 'tar' },
    { bin: '7z', args: ['l', '-slt', '-p', '--', filePath], kind: '7z' },
    { bin: '7zz', args: ['l', '-slt', '-p', '--', filePath], kind: '7z' },
  ]
  let lastError: string | undefined
  for (const candidate of candidates) {
    try {
      const { stdout } = await runFile(candidate.bin, candidate.args, {
        timeout: ARCHIVE_CLI_TIMEOUT_MS,
        maxBuffer: ARCHIVE_CLI_MAX_BUFFER,
      })
      const entries: ArchiveEntry[] = []
      let totalBytes = 0
      let unsafeCount = 0
      let truncated = false
      if (candidate.kind === 'tar') {
        const lines = stdout.split(/\r?\n/).filter(Boolean)
        for (const line of lines) {
          if (entries.length >= ARCHIVE_MAX_ENTRIES) { truncated = true; break }
          const m = /^([d\-l])\S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line)
          if (!m) continue
          const isDir = m[1] === 'd'
          const size = Number(m[2]) || 0
          const rawEntryPath = m[3]!.trim()
          const arrowIdx = m[1] === 'l' ? rawEntryPath.indexOf(' -> ') : -1
          const entryPath = arrowIdx >= 0 ? rawEntryPath.slice(0, arrowIdx) : rawEntryPath
          const linkTarget = arrowIdx >= 0 ? rawEntryPath.slice(arrowIdx + 4) : ''
          const unsafePath = isUnsafeArchivePath(entryPath) || (linkTarget.length > 0 && isUnsafeArchivePath(linkTarget))
          if (unsafePath) unsafeCount++
          totalBytes += size
          entries.push({ path: entryPath, isDir, size, unsafePath })
        }
      } else {
        const blocks = stdout.split(/\r?\n\r?\n/)
        for (const block of blocks) {
          const pathMatch = /^Path = (.+)$/m.exec(block)
          if (!pathMatch || pathMatch[1] === filePath) continue
          if (entries.length >= ARCHIVE_MAX_ENTRIES) { truncated = true; break }
          const entryPath = pathMatch[1]!.trim()
          const sizeMatch = /^Size = (\d+)$/m.exec(block)
          const attrMatch = /^Attributes = (.*)$/m.exec(block)
          const isDir = Boolean(attrMatch?.[1]?.includes('D')) || entryPath.endsWith('/')
          const size = sizeMatch ? Number(sizeMatch[1]) || 0 : 0
          const unsafePath = isUnsafeArchivePath(entryPath)
          if (unsafePath) unsafeCount++
          totalBytes += size
          entries.push({ path: entryPath, isDir, size, unsafePath })
        }
      }
      return { supported: true, format, entries, totalUncompressedBytes: totalBytes, truncated, unsafeCount }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  return {
    supported: false,
    code: 'inspector-unavailable',
    message: lastError
      ? `No local list-only inspector available for ${format} archives (${lastError})`
      : `No local list-only inspector available for ${format} archives`,
  }
}

/**
 * Inspect an archive's contents read-only without extracting files.
 */
export async function inspectArchive(filePath: string): Promise<ArchiveInspectResult> {
  const lower = basename(filePath).toLowerCase()
  if (lower.endsWith('.zip') || lower.endsWith('.jar')) {
    return readZipEntries(filePath, lower.endsWith('.jar') ? 'JAR' : 'ZIP')
  }
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar') || lower.endsWith('.gz')) {
    return readTarOrGzipEntries(filePath, lower)
  }
  if (lower.endsWith('.7z')) return probeWithCli(filePath, '7Z')
  if (lower.endsWith('.rar')) return probeWithCli(filePath, 'RAR')
  if (lower.endsWith('.bz2')) return probeWithCli(filePath, 'BZ2')
  if (lower.endsWith('.xz')) return probeWithCli(filePath, 'XZ')
  if (lower.endsWith('.zst')) return probeWithCli(filePath, 'ZST')
  return { supported: false, code: 'inspector-unavailable', message: 'Unsupported archive format' }
}
