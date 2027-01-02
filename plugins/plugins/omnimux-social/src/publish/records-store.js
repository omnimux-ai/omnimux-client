import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { PUBLISH_ACTIONS, PUBLISH_STATUSES, PUBLISH_VISIBILITIES, SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'

const STATUS_SET = new Set(PUBLISH_STATUSES)
const ACTION_SET = new Set(PUBLISH_ACTIONS)
const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)
const VISIBILITY_SET = new Set(PUBLISH_VISIBILITIES)
const PROTECTED_CLEAR_STATUSES = new Set(['preflight', 'queued', 'inject', 'submitting', 'awaiting_confirm', 'scheduled', 'paused_schedule'])
const ORPHAN_FAIL_STATUSES = new Set(['preflight', 'queued', 'inject'])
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
  if (statuses.has('scheduled')) return 'scheduled'
  if (statuses.has('paused_schedule')) return 'paused_schedule'
  if (statuses.has('missed')) return 'missed'
  if (statuses.size === 1 && statuses.has('published')) return 'published'
  if (statuses.size === 1 && statuses.has('saved_to_platform_draft')) return 'saved_to_platform_draft'
  if (
    !statuses.has('failed') &&
    !statuses.has('cancelled') &&
    !statuses.has('draft') &&
    statuses.has('published') &&
    statuses.has('saved_to_platform_draft')
  ) {
    return 'published'
  }
  if ((statuses.has('published') || statuses.has('saved_to_platform_draft')) && statuses.has('failed')) return 'failed'
  if (statuses.has('failed')) return 'failed'
  if (statuses.size === 1 && statuses.has('cancelled')) return 'cancelled'
  return 'draft'
}

function classifyClearBucket(record = {}) {
  const tasks = Array.isArray(record.tasks) ? record.tasks : []
  const hasActive = PROTECTED_CLEAR_STATUSES.has(record.status) || tasks.some((t) => PROTECTED_CLEAR_STATUSES.has(t.status))
  if (hasActive) return 'protected_active'
  const hasUncertain = record.status === 'uncertain' || tasks.some((t) => t.status === 'uncertain' || t.ambiguousAfterSubmit === true)
  if (hasUncertain) return 'protected_uncertain'
  if (record.status === 'published' || record.status === 'saved_to_platform_draft' || record.status === 'cancelled') return 'finished'
  if (record.status === 'failed') return 'failed'
  return 'other'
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
    const publishAction = input.publishAction === undefined ? 'publish' : String(input.publishAction).trim().toLowerCase()
    if (!ACTION_SET.has(publishAction)) {
      throw new SocialError('invalid-input', `Unsupported publishAction "${input.publishAction}". Allowed: ${PUBLISH_ACTIONS.join(', ')}`)
    }
    const coverModeRaw = input.coverMode === undefined ? 'default' : String(input.coverMode).trim().toLowerCase()
    if (coverModeRaw !== 'default' && coverModeRaw !== 'custom') {
      throw new SocialError('invalid-input', `Unsupported coverMode "${input.coverMode}". Allowed: default, custom`)
    }
    const accounts = Array.isArray(input.accounts) ? input.accounts : []
    if (accounts.length === 0) {
      throw new SocialError('invalid-input', 'Select at least one target social account')
    }
    const isOfficialRecord = accounts.every((acc) => acc.runtimeKind === 'official_api')
    const hasMedia = Array.isArray(input.media) && input.media.length > 0
    const title = String(input.title || '').trim()
    const caption = String(input.caption || '').trim()
    const description = String(input.description || '').trim()
    if (!title && !caption && !description && !(isOfficialRecord && hasMedia)) {
      throw new SocialError('invalid-input', 'Publish draft requires a title or caption')
    }

    const ts = now()
    const tasks = accounts.map((acc) => ({
      id: `pt_${randomUUID().slice(0, 12)}`,
      accountId: acc.id,
      remoteAccountId: acc.remoteAccountId || null,
      handle: acc.handle,
      platform: acc.platform,
      runtimeKind: acc.runtimeKind === 'device' ? 'device' : acc.runtimeKind === 'official_api' ? 'official_api' : 'browser',
      profileId: acc.profileId || null,
      deviceId: acc.deviceId || null,
      proxyId: acc.proxyId || null,
      exitKey: acc.exitKey || null,
      status: 'draft',
      officialStage: null,
      remotePostId: null,
      ambiguousAfterSubmit: false,
      humanResolution: null,
      studioUrl: acc.studioUrl || null,
      reasonCode: null,
      message: null,
      progress: null,
      publishedUrl: null,
      scheduledAt: acc.scheduledAt || null,
      effectiveRunAt: acc.effectiveRunAt || null,
      staggerMinutes: Number.isFinite(acc.staggerMinutes) ? acc.staggerMinutes : null,
      jitterMinutes: Number.isFinite(acc.jitterMinutes) ? acc.jitterMinutes : null,
      missedGraceMinutes: Number.isFinite(acc.missedGraceMinutes) ? acc.missedGraceMinutes : null,
      evidenceImage: null,
      stageHistory: [{ stage: 'draft', at: ts, detail: 'created' }],
      createdAt: ts,
      updatedAt: ts,
    }))

    const effectiveMode = input.mode || (Array.isArray(input.media) && input.media.some((m) => m.kind === 'video') ? 'video' : Array.isArray(input.media) && input.media.length > 0 ? 'image' : 'text')

    const record = {
      id: `pub_${randomUUID().slice(0, 12)}`,
      title: title || caption.slice(0, 48) || description.slice(0, 48) || (isOfficialRecord ? 'TikTok Official Post' : ''),
      caption,
      ...(description ? { description } : {}),
      tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).trim()).filter(Boolean) : [],
      platform,
      visibility,
      publishAction,
      headless: input.headless !== false,
      autoClose: input.autoClose !== false,
      mode: effectiveMode,
      media: Array.isArray(input.media) ? input.media : [],
      coverMode: effectiveMode === 'video' ? coverModeRaw : 'default',
      cover: effectiveMode === 'video' && input.cover ? input.cover : null,
      scheduleMeta: input.scheduleMeta && typeof input.scheduleMeta === 'object' ? { ...input.scheduleMeta } : null,
      overrideColdStartLock: input.overrideColdStartLock === true,
      ...(isOfficialRecord ? {
        runtimeKind: 'official_api',
        tiktokOptions: input.tiktokOptions && typeof input.tiktokOptions === 'object' ? { ...input.tiktokOptions } : null,
        isAigc: input.isAigc === true,
        photoCoverIndex: Number.isInteger(input.photoCoverIndex) && input.photoCoverIndex >= 0 ? input.photoCoverIndex : null,
        videoDurationSec: typeof input.videoDurationSec === 'number' && Number.isFinite(input.videoDurationSec) ? input.videoDurationSec : null,
      } : {}),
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

  function computeClearStatsFromRecords(all = []) {
    let finished = 0
    let failed = 0
    let other = 0
    let protectedActive = 0
    let protectedUncertain = 0
    for (const rec of all) {
      const bucket = classifyClearBucket(rec)
      if (bucket === 'finished') finished += 1
      else if (bucket === 'failed') failed += 1
      else if (bucket === 'protected_active') protectedActive += 1
      else if (bucket === 'protected_uncertain') protectedUncertain += 1
      else other += 1
    }
    return {
      total: all.length,
      finished,
      failed,
      all_removable: finished + failed + other,
      protectedActive,
      protectedUncertain,
    }
  }

  async function getClearStats() {
    const all = await readAll()
    return computeClearStatsFromRecords(all)
  }

  async function clearByScope(scope) {
    const normalized = String(scope || '').trim().toLowerCase()
    if (normalized !== 'finished' && normalized !== 'failed' && normalized !== 'all_removable') {
      throw new SocialError('invalid-input', `Invalid clear scope "${scope}". Allowed: finished, failed, all_removable`)
    }
    return mutate((all) => {
      const kept = []
      let removedCount = 0
      for (const rec of all) {
        const bucket = classifyClearBucket(rec)
        const protectedRecord = bucket === 'protected_active' || bucket === 'protected_uncertain'
        const shouldRemove = !protectedRecord && (
          normalized === 'all_removable' ||
          (normalized === 'finished' && bucket === 'finished') ||
          (normalized === 'failed' && bucket === 'failed')
        )
        if (shouldRemove) {
          removedCount += 1
        } else {
          kept.push(rec)
        }
      }
      all.splice(0, all.length, ...kept)
      const stats = computeClearStatsFromRecords(all)
      return {
        ok: true,
        scope: normalized,
        removedCount,
        remainingCount: all.length,
        protectedActive: stats.protectedActive,
        protectedUncertain: stats.protectedUncertain,
        stats,
      }
    })
  }

  async function reconcileOrphanedTasks({
    reasonCode = 'interrupted_by_restart',
    message = 'Task interrupted by process restart; inspect Creator Studio before retrying.',
  } = {}) {
    const snapshot = await readAll()
    const hasOrphan = snapshot.some((rec) =>
      Array.isArray(rec?.tasks) && rec.tasks.some((t) => ORPHAN_FAIL_STATUSES.has(t.status) || t.status === 'submitting'),
    )
    if (!hasOrphan) {
      return { recoveredCount: 0, failedCount: 0, uncertainCount: 0, recordIds: [] }
    }
    return mutate((all) => {
      const ts = now()
      let failedCount = 0
      let uncertainCount = 0
      const recordIds = []
      for (let i = 0; i < all.length; i += 1) {
        const rec = all[i]
        if (!Array.isArray(rec?.tasks)) continue
        let changed = false
        const nextTasks = rec.tasks.map((task) => {
          if (ORPHAN_FAIL_STATUSES.has(task.status)) {
            changed = true
            failedCount += 1
            const history = Array.isArray(task.stageHistory) ? [...task.stageHistory] : []
            history.push({ stage: 'failed', at: ts, detail: reasonCode })
            return {
              ...task,
              status: 'failed',
              reasonCode,
              message,
              progress: null,
              stageHistory: history,
              updatedAt: ts,
            }
          }
          if (task.status === 'submitting') {
            changed = true
            uncertainCount += 1
            const history = Array.isArray(task.stageHistory) ? [...task.stageHistory] : []
            history.push({ stage: 'uncertain', at: ts, detail: reasonCode })
            return {
              ...task,
              status: 'uncertain',
              ambiguousAfterSubmit: true,
              reasonCode,
              message,
              progress: null,
              stageHistory: history,
              updatedAt: ts,
            }
          }
          return task
        })
        if (changed) {
          recordIds.push(rec.id)
          all[i] = {
            ...rec,
            tasks: nextTasks,
            status: summarizeRecordStatus(nextTasks),
            updatedAt: ts,
          }
        }
      }
      return {
        recoveredCount: failedCount + uncertainCount,
        failedCount,
        uncertainCount,
        recordIds,
      }
    })
  }

  return {
    list,
    getById,
    create,
    updateTask,
    remove,
    getClearStats,
    clearByScope,
    reconcileOrphanedTasks,
  }
}
