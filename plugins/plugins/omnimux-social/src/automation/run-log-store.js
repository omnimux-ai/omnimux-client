import { randomUUID } from 'node:crypto'
import {
  AUTOMATION_ERROR_CODES,
  AUTOMATION_LIMITS,
  AUTOMATION_RUN_STATUSES,
  AUTOMATION_TASK_STATUSES,
} from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'
import { createSerializedQueue } from './store-utils.js'

const MAX_TASK_LOG_LINES = 200
const ACTIVE_STATUSES = new Set(['queued', 'running'])
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled'])

function summarizeTasks(tasks = []) {
  const counts = {
    totalTasks: tasks.length,
    succeededTasks: 0,
    failedTasks: 0,
    cancelledTasks: 0,
    needsHumanAuthTasks: 0,
    skippedTasks: 0,
  }
  let running = 0
  let queued = 0
  for (const task of tasks) {
    if (task.status === 'succeeded') counts.succeededTasks += 1
    else if (task.status === 'failed') counts.failedTasks += 1
    else if (task.status === 'cancelled') counts.cancelledTasks += 1
    else if (task.status === 'needs_human_auth') counts.needsHumanAuthTasks += 1
    else if (task.status === 'skipped') counts.skippedTasks += 1
    else if (task.status === 'running') running += 1
    else if (task.status === 'queued') queued += 1
  }
  return { counts, running, queued }
}

/**
 * Derive overall RunStatus from task states while preserving explicit terminal overrides.
 */
export function deriveRunStatusFromTasks(tasks = []) {
  if (tasks.length === 0) return 'succeeded'
  const { counts, running, queued } = summarizeTasks(tasks)
  if (running > 0) return 'running'
  if (queued > 0) return 'queued'
  if (counts.needsHumanAuthTasks > 0) return 'needs_human_auth'
  if (counts.failedTasks > 0) return 'failed'
  if (counts.cancelledTasks > 0 && counts.succeededTasks === 0) return 'cancelled'
  return 'succeeded'
}

/**
 * Persistent store for automation execution runs and per-account/per-device task logs.
 */
export function createRunLogStore({
  paths,
  now = () => Date.now(),
  maxRunsRetained = AUTOMATION_LIMITS.MAX_RUNS_RETAINED,
} = {}) {
  if (!paths?.automationRunsFile) {
    throw new SocialError('invalid-input', 'paths.automationRunsFile is required')
  }

  const serialize = createSerializedQueue()

  async function readAll() {
    const data = await readJsonFile(paths.automationRunsFile, { runs: [] })
    const list = Array.isArray(data?.runs) ? data.runs : []
    return list.filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
  }

  async function writeAll(runs) {
    let next = runs
    if (next.length > maxRunsRetained) {
      const keepActive = []
      const terminal = []
      for (const run of next) {
        if (ACTIVE_STATUSES.has(run.status) || run.status === 'needs_human_auth') {
          keepActive.push(run)
        } else {
          terminal.push(run)
        }
      }
      const allowedTerminal = Math.max(0, maxRunsRetained - keepActive.length)
      next = [...keepActive, ...terminal.slice(0, allowedTerminal)]
        .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
    }
    await writeJsonFileAtomic(paths.automationRunsFile, { runs: next }, 0o600)
  }

  async function listRuns({ planId, scriptId, status, limit = 50, offset = 0 } = {}) {
    const runs = await readAll()
    const filtered = runs.filter((run) => {
      if (planId && run.planId !== planId) return false
      if (scriptId && run.scriptId !== scriptId) return false
      if (status && run.status !== status) return false
      return true
    })
    const safeOffset = Math.max(0, Number(offset) || 0)
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50))
    return {
      total: filtered.length,
      runs: structuredClone(filtered.slice(safeOffset, safeOffset + safeLimit)),
    }
  }

  async function getRunById(runId) {
    if (typeof runId !== 'string' || !runId.trim()) {
      throw new SocialError('invalid-input', 'runId is required')
    }
    const runs = await readAll()
    const found = runs.find((run) => run.id === runId.trim())
    if (!found) {
      throw new SocialError('not-found', `运行记录不存在：${runId}`, { runId })
    }
    return structuredClone(found)
  }

  async function findByIdempotencyKey(idempotencyKey) {
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) return null
    const runs = await readAll()
    const found = runs.find((run) => run.idempotencyKey === idempotencyKey.trim())
    return found ? structuredClone(found) : null
  }

  async function createRun(input = {}) {
    const ts = new Date(now()).toISOString()
    const tasks = Array.isArray(input.tasks)
      ? input.tasks.map((t) => ({
          id: t.id || `task_${randomUUID()}`,
          accountId: t.accountId,
          deviceId: t.deviceId ?? null,
          status: AUTOMATION_TASK_STATUSES.includes(t.status) ? t.status : 'queued',
          autoRetriesUsed: Number(t.autoRetriesUsed ?? 0),
          manualRetryCount: Number(t.manualRetryCount ?? 0),
          errorCode: t.errorCode ?? null,
          errorMessage: t.errorMessage ?? null,
          stepsCompleted: Array.isArray(t.stepsCompleted) ? [...t.stepsCompleted] : [],
          stats: t.stats ? structuredClone(t.stats) : {
            videosWatched: 0,
            likes: 0,
            collects: 0,
            follows: 0,
            commentsOpened: 0,
            searchQueries: [],
          },
          startedAt: t.startedAt ?? null,
          finishedAt: t.finishedAt ?? null,
          updatedAt: ts,
          logs: Array.isArray(t.logs) ? structuredClone(t.logs.slice(-MAX_TASK_LOG_LINES)) : [],
        }))
      : []

    const { counts } = summarizeTasks(tasks)
    const initialStatus = AUTOMATION_RUN_STATUSES.includes(input.status)
      ? input.status
      : deriveRunStatusFromTasks(tasks)

    const record = {
      id: input.id || `run_${randomUUID()}`,
      planId: input.planId ?? null,
      scriptId: input.scriptId,
      trigger: input.trigger || 'manual',
      idempotencyKey: input.idempotencyKey ? String(input.idempotencyKey).trim() : null,
      dryRun: Boolean(input.dryRun),
      status: initialStatus,
      manualRetryCount: Number(input.manualRetryCount ?? 0),
      manualRetriesTriggered: Number(input.manualRetriesTriggered ?? 0),
      parentRunId: input.parentRunId ?? null,
      params: input.params ? structuredClone(input.params) : {},
      stagger: input.stagger ? structuredClone(input.stagger) : { mode: 'none', fixedSeconds: 0, minSeconds: 0, maxSeconds: 0 },
      retryPolicy: input.retryPolicy ? structuredClone(input.retryPolicy) : { maxAutoRetries: 0, backoffMs: 5000 },
      ...counts,
      tasks,
      startedAt: input.startedAt ?? ts,
      finishedAt: TERMINAL_STATUSES.has(initialStatus) ? ts : null,
      createdAt: ts,
      updatedAt: ts,
    }

    return serialize(async () => {
      const runs = await readAll()
      if (record.idempotencyKey) {
        const existing = runs.find((r) => r.idempotencyKey === record.idempotencyKey)
        if (existing) {
          return { deduplicated: true, run: structuredClone(existing) }
        }
      }
      runs.unshift(record)
      await writeAll(runs)
      return { deduplicated: false, run: structuredClone(record) }
    })
  }

  async function updateRun(runId, updater) {
    if (typeof runId !== 'string' || !runId.trim()) {
      throw new SocialError('invalid-input', 'runId is required')
    }
    const targetId = runId.trim()
    return serialize(async () => {
      const runs = await readAll()
      const idx = runs.findIndex((r) => r.id === targetId)
      if (idx === -1) {
        throw new SocialError('not-found', `运行记录不存在：${targetId}`, { runId: targetId })
      }
      const current = structuredClone(runs[idx])
      const ts = new Date(now()).toISOString()
      const patch = typeof updater === 'function' ? await updater(current) : updater || {}
      const nextTasks = Array.isArray(patch.tasks) ? patch.tasks : current.tasks
      const { counts } = summarizeTasks(nextTasks)
      const nextStatus = patch.status !== undefined ? patch.status : deriveRunStatusFromTasks(nextTasks)
      if (!AUTOMATION_RUN_STATUSES.includes(nextStatus)) {
        throw new SocialError('invalid-input', `Invalid run status "${nextStatus}"`)
      }
      const updated = {
        ...current,
        ...patch,
        ...counts,
        tasks: nextTasks,
        status: nextStatus,
        finishedAt:
          patch.finishedAt !== undefined
            ? patch.finishedAt
            : TERMINAL_STATUSES.has(nextStatus)
              ? current.finishedAt || ts
              : null,
        updatedAt: ts,
      }
      runs[idx] = updated
      await writeAll(runs)
      return structuredClone(updated)
    })
  }

  async function updateTask(runId, taskId, updater) {
    return updateRun(runId, (run) => {
      const ts = new Date(now()).toISOString()
      const idx = run.tasks.findIndex((t) => t.id === taskId)
      if (idx === -1) {
        throw new SocialError('not-found', `子任务不存在：${taskId}`, { runId, taskId })
      }
      const currentTask = run.tasks[idx]
      const patch = typeof updater === 'function' ? updater(structuredClone(currentTask)) : updater || {}
      const mergedLogs = Array.isArray(patch.logs)
        ? patch.logs.slice(-MAX_TASK_LOG_LINES)
        : currentTask.logs
      const nextStatus = patch.status !== undefined ? patch.status : currentTask.status
      if (!AUTOMATION_TASK_STATUSES.includes(nextStatus)) {
        throw new SocialError('invalid-input', `Invalid task status "${nextStatus}"`)
      }
      const nextTask = {
        ...currentTask,
        ...patch,
        status: nextStatus,
        logs: mergedLogs,
        updatedAt: ts,
      }
      const tasks = [...run.tasks]
      tasks[idx] = nextTask
      return { tasks }
    })
  }

  async function appendTaskLog(runId, taskId, entry) {
    const logItem = {
      ts: entry?.ts || new Date(now()).toISOString(),
      level: entry?.level || 'info',
      stage: entry?.stage || 'run',
      message: String(entry?.message || ''),
      ...(entry?.detail !== undefined ? { detail: entry.detail } : {}),
    }
    return updateTask(runId, taskId, (task) => ({
      logs: [...(task.logs || []), logItem].slice(-MAX_TASK_LOG_LINES),
    }))
  }

  /**
   * Mark leftover queued/running runs as failed with 20002 after an unexpected process exit.
   */
  async function reconcileOrphanedRuns({
    reason = '进程重启恢复：中断未完成的自动化任务',
  } = {}) {
    return serialize(async () => {
      const runs = await readAll()
      const ts = new Date(now()).toISOString()
      const reconciledIds = []
      const nextRuns = runs.map((run) => {
        if (!ACTIVE_STATUSES.has(run.status) && !run.tasks.some((t) => ACTIVE_STATUSES.has(t.status))) {
          return run
        }
        reconciledIds.push(run.id)
        const nextTasks = run.tasks.map((task) => {
          if (!ACTIVE_STATUSES.has(task.status)) return task
          return {
            ...task,
            status: 'failed',
            errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
            errorMessage: reason,
            finishedAt: task.finishedAt || ts,
            updatedAt: ts,
            logs: [
              ...(task.logs || []),
              {
                ts,
                level: 'warn',
                stage: 'reconcile',
                message: reason,
              },
            ].slice(-MAX_TASK_LOG_LINES),
          }
        })
        const { counts } = summarizeTasks(nextTasks)
        return {
          ...run,
          ...counts,
          tasks: nextTasks,
          status: deriveRunStatusFromTasks(nextTasks),
          finishedAt: run.finishedAt || ts,
          updatedAt: ts,
        }
      })
      if (reconciledIds.length > 0) {
        await writeAll(nextRuns)
      }
      return { reconciledCount: reconciledIds.length, reconciledIds }
    })
  }

  return {
    listRuns,
    getRunById,
    findByIdempotencyKey,
    createRun,
    updateRun,
    updateTask,
    appendTaskLog,
    reconcileOrphanedRuns,
  }
}
