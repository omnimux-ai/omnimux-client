import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { truncateUtf8Bytes, utf8Bytes } from '../vendor/handoff-budget.js'
import { headOf } from './delivery.js'

export const TERMINAL_STATUSES = new Set(['done', 'failed', 'stopped'])
export const TEXT_KEPT = 2000
export const MESSAGE_INLINE_MAX = 20_000

export function createHandoffsReceipts({
  ctx,
  resultsDir,
  coordDb,
  hasCoordDb,
  writes,
  isDisposed,
  warn,
}) {
  const activePrunes = new Set()

  const resultPath = name => join(resultsDir, name)
  const resultName = (id) => {
    const text = String(id)
    return `${/^[A-Za-z0-9_-]{1,80}$/.test(text) ? text : createHash('sha256').update(text).digest('hex')}.txt`
  }
  const keptName = (file) => {
    if (typeof file !== 'string') return undefined
    const base = file.startsWith('handoff-results/') ? file.slice('handoff-results/'.length) : file
    return /^[A-Za-z0-9_-]+\.txt$/.test(base) ? base : undefined
  }

  function keepResultFile(id, text) {
    const body = String(text ?? '')
    if (body.length <= TEXT_KEPT || !writes()) return undefined
    const name = resultName(id)
    const path = resultPath(name)
    const temp = `${path}.${process.pid}.tmp`
    try {
      mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, body, { encoding: 'utf8', mode: 0o600 })
      try { chmodSync(temp, 0o600) } catch {}
      renameSync(temp, path)
      try { chmodSync(path, 0o600) } catch {}
      return name
    } catch (error) {
      warn('omnimux-bots: result file write failed', error)
      try { rmSync(temp, { force: true }) } catch {}
      return undefined
    }
  }

  function readResultFile(refOrName) {
    const name = keptName(refOrName)
    if (name === undefined) return undefined
    try {
      return readFileSync(resultPath(name), 'utf8')
    } catch {
      return undefined
    }
  }

  async function spillLongMessage(body, filenameHint = 'message.txt') {
    const str = String(body ?? '')
    if (utf8Bytes(str) <= MESSAGE_INLINE_MAX) {
      return { text: str, spilled: false, length: str.length }
    }
    const attachments = ctx.get?.('attachments')
    if (typeof attachments?.saveFile === 'function') {
      try {
        const saved = await attachments.saveFile({
          name: filenameHint,
          content: Buffer.from(str, 'utf8'),
          mimeType: 'text/plain',
        })
        if (saved) {
          const preview = truncateUtf8Bytes(str, TEXT_KEPT)
          return {
            text: `${preview}\n\n[Full message (${str.length} chars) saved as attachment ${saved.id ?? saved.path ?? filenameHint}]`,
            files: [saved],
            spilled: true,
            length: str.length,
          }
        }
      } catch {}
    }
    const spillId = `msg_${randomUUID()}`
    const file = keepResultFile(spillId, str)
    const preview = truncateUtf8Bytes(str, TEXT_KEPT)
    const fullPath = file ? resultPath(file) : undefined
    return {
      text: fullPath
        ? `${preview}\n\n[Full message (${str.length} chars) saved at ${fullPath}]`
        : preview,
      ...(file ? { bodyRef: file } : {}),
      spilled: true,
      length: str.length,
    }
  }

  function readResultReceipt(db, parent, call, child, length) {
    if (!Number.isSafeInteger(length) || length <= TEXT_KEPT || TERMINAL_STATUSES.has(parent.status)) return undefined
    if (call.status !== 'done' || call.deliveryStatus !== 'delivered' || call.parentWorkId !== parent.workId
      || child?.status !== 'done' || call.childWorkId !== child.workId || call.calleeBotId !== child.botId
      || call.targetRevision !== child.revision) return undefined

    // Settlement writes this key and the receipt in the same transaction as the call result.
    const receipt = db.getInboxByDedupKey(parent.workId, `call:${call.callId}:result`)
    if (receipt?.kind !== 'result' || receipt.workId !== parent.workId || receipt.callId !== call.callId
      || receipt.senderBotId !== child.botId || receipt.targetRevision !== call.targetRevision
      || receipt.createdAt !== call.settledAt || receipt.bodyPreview !== call.resultSummary) return undefined

    const { payload } = receipt
    if (payload?.outcome !== 'done' || payload.role !== 'reply' || payload.replyTo !== child.workId
      || payload.source?.replyTo !== child.workId || typeof payload.renderedText !== 'string') return undefined

    const headerEnd = payload.renderedText.indexOf('\n')
    if (headerEnd < 0) return undefined
    const text = payload.renderedText.slice(headerEnd + 1)
    // SQLite stores previews as UTF-8, replacing any surrogate split by legacy slice().
    // Accept both surrogate-safe `headOf` and legacy `slice().toWellFormed()` summaries.
    if (text.length === length && (headOf(text, TEXT_KEPT) === call.resultSummary || text.slice(0, TEXT_KEPT).toWellFormed() === call.resultSummary)) return text
    return undefined
  }

  function pruneOrphanResultFiles() {
    const run = (async () => {
      if (isDisposed() || !writes()) return
      let entries
      try {
        entries = await readdir(resultsDir)
      } catch {
        return
      }
      if (entries.length === 0 || isDisposed() || !writes() || !hasCoordDb()) return
      const db = coordDb()
      const used = new Set()
      const activeNonFg = new Set()
      try {
        for (const work of db.listWorks({ limit: 5000 })) {
          const isActive = !TERMINAL_STATUSES.has(work.status)
          if (isActive && work.kind !== 'foreground') activeNonFg.add(work.workId)
          if (isActive || work.parentWorkId === null) {
            const name = keptName(work.resultRef)
            if (name !== undefined) used.add(name)
          }
        }
        for (const call of db.listCalls({ limit: 5000 })) {
          if (!activeNonFg.has(call.parentWorkId)) continue
          const name = keptName(call.resultRef)
          if (name !== undefined) used.add(name)
        }
      } catch {
        return
      }
      for (const file of entries) {
        if (isDisposed() || !writes()) return
        const name = keptName(file)
        if (name === undefined || used.has(name) || name.startsWith('msg_')) continue
        try { unlinkSync(resultPath(name)) } catch {}
      }
    })()
    activePrunes.add(run)
    run.then(() => activePrunes.delete(run), () => activePrunes.delete(run))
    return run
  }

  return {
    resultName,
    keptName,
    keepResultFile,
    readResultFile,
    spillLongMessage,
    readResultReceipt,
    pruneOrphanResultFiles,
  }
}
