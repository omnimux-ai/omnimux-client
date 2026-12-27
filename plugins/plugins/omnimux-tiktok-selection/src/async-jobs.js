import { randomBytes } from 'node:crypto'
import { readJsonFile, writeJsonAtomic } from './paths.js'

export const ACTIVE_JOB_STATUSES = Object.freeze(new Set(['queued', 'running']))
export const TERMINAL_JOB_STATUSES = Object.freeze(new Set(['completed', 'partial', 'failed']))
export const DEFAULT_RESTART_ERROR = '任务因服务重启中断，请重试'
const MAX_JOBS = 200

function nowIso() {
  return new Date().toISOString()
}

function makeJobId() {
  return `job_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

function trimJobs(jobs) {
  if (jobs.length <= MAX_JOBS) return jobs
  const active = jobs.filter((job) => ACTIVE_JOB_STATUSES.has(job.status))
  const terminal = jobs.filter((job) => !ACTIVE_JOB_STATUSES.has(job.status))
  const keepTerminal = Math.max(0, MAX_JOBS - active.length)
  return [...active, ...terminal.slice(0, keepTerminal)]
}

/**
 * Persisted host async job registry backed by `jobs.json`.
 * Reconciles orphaned queued/running jobs, generating asset slots, and running
 * schedule records on startup so restarts never leave dangling spinners.
 */
export function createAsyncJobRegistry({ store, logger, reconcileOnInit = true }) {
  function readFromDisk() {
    const data = readJsonFile(store.paths.jobsFile, { items: [] })
    return Array.isArray(data?.items) ? data.items : []
  }

  let jobs = readFromDisk()

  function persist() {
    jobs = trimJobs(jobs)
    writeJsonAtomic(store.paths.jobsFile, {
      version: 1,
      updatedAt: nowIso(),
      items: jobs,
    })
  }

  function cloneJob(job) {
    if (!job) return null
    return {
      ...job,
      targetIds: Array.isArray(job.targetIds) ? [...job.targetIds] : [],
      progress: job.progress ? { ...job.progress } : { completed: 0, total: 0, failed: 0 },
      items: Array.isArray(job.items) ? job.items.map((item) => ({ ...item })) : [],
    }
  }

  function reconcileOnStartup(reason = DEFAULT_RESTART_ERROR) {
    const stamp = nowIso()
    let reconciledJobs = 0
    jobs = jobs.map((job) => {
      if (!ACTIVE_JOB_STATUSES.has(job?.status)) return job
      reconciledJobs += 1
      const nextItems = Array.isArray(job.items)
        ? job.items.map((entry) =>
            entry?.status === 'queued' || entry?.status === 'running' || entry?.status === 'generating'
              ? { ...entry, status: 'failed', error: entry.error || reason }
              : entry
          )
        : []
      const failedCount = nextItems.length > 0
        ? nextItems.filter((entry) => entry.status === 'failed').length
        : Math.max(1, Number(job.progress?.failed || 0))
      const totalCount = Math.max(Number(job.progress?.total || 0), nextItems.length)
      return {
        ...job,
        status: 'failed',
        error: reason,
        items: nextItems,
        progress: {
          completed: Number(job.progress?.completed || 0),
          total: totalCount,
          failed: failedCount,
        },
        updatedAt: stamp,
        finishedAt: stamp,
      }
    })
    if (reconciledJobs > 0) {
      persist()
    }
    const storeStats = typeof store.reconcileOrphanState === 'function'
      ? store.reconcileOrphanState(reason)
      : { slots: 0, runs: 0 }
    if (reconciledJobs > 0 || storeStats.slots > 0 || storeStats.runs > 0) {
      logger?.warn?.('omnimux-tiktok-selection: reconciled orphaned async state after restart', {
        jobs: reconciledJobs,
        slots: storeStats.slots,
        runs: storeStats.runs,
      })
    }
    return { jobs: reconciledJobs, ...storeStats }
  }

  if (reconcileOnInit) {
    reconcileOnStartup()
  }

  function createJob({
    kind,
    title = '',
    targetId = '',
    targetIds = [],
    total = 0,
    items = [],
    status = 'queued',
  }) {
    const stamp = nowIso()
    const normalizedItems = Array.isArray(items) ? items.map((entry) => ({ ...entry })) : []
    const job = {
      id: makeJobId(),
      kind: String(kind || 'unknown'),
      status: ACTIVE_JOB_STATUSES.has(status) ? status : 'queued',
      title: String(title || kind || ''),
      targetId: String(targetId || ''),
      targetIds: Array.isArray(targetIds) ? targetIds.map((v) => String(v)) : [],
      progress: {
        completed: 0,
        total: Math.max(0, Number(total) || normalizedItems.length),
        failed: 0,
      },
      items: normalizedItems,
      result: null,
      error: '',
      createdAt: stamp,
      updatedAt: stamp,
      finishedAt: '',
    }
    jobs = [job, ...jobs]
    persist()
    return cloneJob(job)
  }

  function updateJob(id, mutator) {
    const idx = jobs.findIndex((job) => job.id === id)
    if (idx === -1) return null
    const current = cloneJob(jobs[idx])
    const next = typeof mutator === 'function' ? mutator(current) : { ...current, ...mutator }
    next.id = current.id
    next.updatedAt = nowIso()
    jobs = [...jobs]
    jobs[idx] = next
    persist()
    return cloneJob(next)
  }

  function listJobs(filter = {}) {
    let list = jobs
    if (filter.activeOnly === true || filter.activeOnly === 'true') {
      list = list.filter((job) => ACTIVE_JOB_STATUSES.has(job.status))
    }
    if (filter.kind && filter.kind !== 'all') {
      list = list.filter((job) => job.kind === filter.kind)
    }
    if (filter.status && filter.status !== 'all') {
      list = list.filter((job) => job.status === filter.status)
    }
    const limit = Number.parseInt(String(filter.limit ?? ''), 10)
    const sliced = Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list
    return sliced.map(cloneJob)
  }

  function getJob(id) {
    const found = jobs.find((job) => job.id === id)
    return found ? cloneJob(found) : null
  }

  function getActiveTargetIds(kind) {
    const out = new Set()
    for (const job of jobs) {
      if (!ACTIVE_JOB_STATUSES.has(job.status)) continue
      if (kind && job.kind !== kind) continue
      if (job.targetId) out.add(job.targetId)
      for (const tid of job.targetIds || []) {
        if (tid) out.add(tid)
      }
    }
    return out
  }

  function markItem(jobId, matcher, patch) {
    return updateJob(jobId, (job) => {
      let matched = false
      const nextItems = (job.items || []).map((entry) => {
        if (!matched && matcher(entry)) {
          matched = true
          return { ...entry, ...patch }
        }
        return entry
      })
      if (!matched && patch) {
        nextItems.push({ ...patch })
      }
      const completed = nextItems.filter((entry) => entry.status === 'completed' || entry.status === 'ready').length
      const failed = nextItems.filter((entry) => entry.status === 'failed').length
      const total = Math.max(job.progress?.total || 0, nextItems.length)
      return {
        ...job,
        items: nextItems,
        progress: { completed, total, failed },
      }
    })
  }

  function completeJob(id, { status, result = null, error = '', items, progress } = {}) {
    const stamp = nowIso()
    return updateJob(id, (job) => {
      const nextItems = Array.isArray(items) ? items.map((entry) => ({ ...entry })) : job.items
      const completed = progress?.completed ?? nextItems.filter((entry) => entry.status === 'completed' || entry.status === 'ready').length
      const failed = progress?.failed ?? nextItems.filter((entry) => entry.status === 'failed').length
      const total = progress?.total ?? Math.max(job.progress?.total || 0, nextItems.length)
      let finalStatus = status
      if (!TERMINAL_JOB_STATUSES.has(finalStatus)) {
        if (error && completed === 0) finalStatus = 'failed'
        else if (failed > 0 && completed > 0) finalStatus = 'partial'
        else if (failed > 0) finalStatus = 'failed'
        else finalStatus = 'completed'
      }
      return {
        ...job,
        status: finalStatus,
        result,
        error: String(error || ''),
        items: nextItems,
        progress: { completed, total, failed },
        finishedAt: stamp,
      }
    })
  }

  return {
    reconcileOnStartup,
    createJob,
    updateJob,
    markItem,
    completeJob,
    listJobs,
    getJob,
    getActiveTargetIds,
  }
}
