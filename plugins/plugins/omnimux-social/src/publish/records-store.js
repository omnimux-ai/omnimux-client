import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { PUBLISH_STATUSES, PUBLISH_VISIBILITIES, SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'

const STATUS_SET = new Set(PUBLISH_STATUSES)
const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)
const VISIBILITY_SET = new Set(PUBLISH_VISIBILITIES)
const writeTails = new Map()

function summarizeRecordStatus(tasks = []) {
  if (!Array.isArray(tasks) || tasks.length === 0) return 'draft'
  const statuses = new Set(tasks.map((t) => t.status))
  if (statuses.has('uncertain')) return 'uncertain'
  if (statuses.has('submitting')) return 'submitting'
  if (statuses.has('inject')) return 'inject'
  if (statuses.has('queued')) return 'queued'
  if (statuses.has('preflight')) return 'preflight'
  if (statuses.has('needs_human_auth')) return 'needs_human_auth'
  if (statuses.has('awaiting_confirm')) return 'awaiting_confirm'
  if (statuses.size === 1 && statuses.has('published')) return 'published'
  if (statuses.has('published') && statuses.has('failed')) return 'failed'
  if (statuses.has('failed')) return 'failed'
  if (statuses.size === 1 && statuses.has('cancelled')) return 'cancelled'
  return 'draft'
}

/**
 * Atomic 0o600 publish record ledger stored at `$DSH_HOME/omnimux/social/publish-records.json`.
 * @param {{ paths: { publishRecordsFile: string }, now?: () => string }} opts
 */
export function createPublishRecordsStore(opts) {
  const filePath = resolve(opts.paths.publishRecordsFile)
  const now = typeof opts.now === 'function' ? opts.now : () => new Date().toISOString()

  async function readAll() {
    const parsed = await readJsonFile(filePath, [])
    return Array.isArray(parsed) ? parsed : []
  }

  async function mutate(update) {
    // A rename protects readers from partial JSON, but all Store instances for
    // this ledger must also agree on the order of their read-modify-write windows.
    const write = (writeTails.get(filePath) ?? Promise.resolve()).then(async () => {
      const records = await readAll()
      const result = update(records)
      await writeJsonFileAtomic(filePath, records, 0o600)
      return result
    })
    const tail = write.then(() => undefined, () => undefined)
    writeTails.set(filePath, tail)
    try {
      return await write
    } finally {
      if (writeTails.get(filePath) === tail) writeTails.delete(filePath)
    }
  }

  async function list({ status, platform, accountId } = {}) {
    const all = await readAll()
    const normalizedPlatform = platform && platform !== 'all' ? normalizePlatformId(platform) : platform
    return all.filter((rec) => {
      if (status && status !== 'all' && rec.status !== status && !rec.tasks?.some((t) => t.status === status)) {
        return false
      }
      if (normalizedPlatform && normalizedPlatform !== 'all' && rec.platform !== normalizedPlatform) return false
      if (accountId && !rec.tasks?.some((t) => t.accountId === accountId)) return false
      return true
    })
  }

  async function getById(recordId) {
    if (!recordId) return null
    const all = await readAll()
    return all.find((r) => r.id === recordId) || null
  }

  async function create(input = {}) {
    const platform = normalizePlatformId(input.platform || '')
    if (!PLATFORM_SET.has(platform)) {
      throw new SocialError('platform-unsupported', `Unsupported platform "${input.platform}"`)
    }
    const visibility = input.visibility === undefined ? 'public' : String(input.visibility).trim().toLowerCase()
    if (!VISIBILITY_SET.has(visibility)) {
      throw new SocialError('invalid-input', `Unsupported visibility "${input.visibility}". Allowed: ${PUBLISH_VISIBILITIES.join(', ')}`)
    }
    const coverModeRaw = input.coverMode === undefined ? 'default' : String(input.coverMode).trim().toLowerCase()
    if (coverModeRaw !== 'default' && coverModeRaw !== 'custom') {
      throw new SocialError('invalid-input', `Unsupported coverMode "${input.coverMode}". Allowed: default, custom`)
    }
    const title = String(input.title || '').trim()
    const caption = String(input.caption || '').trim()
    if (!title && !caption) {
      throw new SocialError('invalid-input', 'Publish draft requires a title or caption')
    }
    const accounts = Array.isArray(input.accounts) ? input.accounts : []
    if (accounts.length === 0) {
      throw new SocialError('invalid-input', 'Select at least one target social account')
    }

    const ts = now()
    const tasks = accounts.map((acc) => ({
      id: `pt_${randomUUID().slice(0, 12)}`,
      accountId: acc.id,
      handle: acc.handle,
      platform: acc.platform,
      runtimeKind: acc.runtimeKind === 'device' ? 'device' : 'browser',
      profileId: acc.profileId || null,
      deviceId: acc.deviceId || null,
      proxyId: acc.proxyId || null,
      exitKey: acc.exitKey || null,
      status: 'draft',
      ambiguousAfterSubmit: false,
      humanResolution: null,
      studioUrl: acc.studioUrl || null,
      reasonCode: null,
      message: null,
      publishedUrl: null,
      stageHistory: [{ stage: 'draft', at: ts, detail: 'created' }],
      createdAt: ts,
      updatedAt: ts,
    }))

    const effectiveMode = input.mode || (Array.isArray(input.media) && input.media.some((m) => m.kind === 'video') ? 'video' : Array.isArray(input.media) && input.media.length > 0 ? 'image' : 'text')

    const record = {
      id: `pub_${randomUUID().slice(0, 12)}`,
      title: title || caption.slice(0, 48),
      caption,
      tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).trim()).filter(Boolean) : [],
      platform,
      visibility,
      headless: input.headless !== false,
      autoClose: input.autoClose !== false,
      mode: effectiveMode,
      media: Array.isArray(input.media) ? input.media : [],
      coverMode: effectiveMode === 'video' ? coverModeRaw : 'default',
      cover: effectiveMode === 'video' && input.cover ? input.cover : null,
      status: 'draft',
      tasks,
      createdAt: ts,
      updatedAt: ts,
    }

    return mutate((all) => {
      all.unshift(record)
      return record
    })
  }

  async function updateTask(recordId, taskId, updater) {
    return mutate((all) => {
      const idx = all.findIndex((r) => r.id === recordId)
      if (idx === -1) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
      const rec = { ...all[idx], tasks: [...all[idx].tasks] }
      const tIdx = rec.tasks.findIndex((t) => t.id === taskId)
      if (tIdx === -1) throw new SocialError('not-found', `Publish task "${taskId}" not found`)

      const prevTask = rec.tasks[tIdx]
      const patch = typeof updater === 'function' ? updater(prevTask) : updater
      const nextStatus = patch.status ?? prevTask.status
      if (!STATUS_SET.has(nextStatus)) {
        throw new SocialError('invalid-input', `Invalid publish task status "${nextStatus}"`)
      }
      const ts = now()
      const history = Array.isArray(prevTask.stageHistory) ? [...prevTask.stageHistory] : []
      if (nextStatus !== prevTask.status || patch.historyDetail) {
        history.push({
          stage: nextStatus,
          at: ts,
          detail: patch.historyDetail || patch.reasonCode || patch.message || nextStatus,
        })
      }
      const nextTask = {
        ...prevTask,
        ...patch,
        status: nextStatus,
        stageHistory: history,
        updatedAt: ts,
      }
      delete nextTask.historyDetail
      rec.tasks[tIdx] = nextTask
      rec.status = summarizeRecordStatus(rec.tasks)
      rec.updatedAt = ts
      all[idx] = rec
      return { record: rec, task: nextTask }
    })
  }

  async function remove(recordId) {
    return mutate((all) => {
      const idx = all.findIndex((r) => r.id === recordId)
      if (idx === -1) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
      const [removed] = all.splice(idx, 1)
      return removed
    })
  }

  return {
    list,
    getById,
    create,
    updateTask,
    remove,
  }
}
