import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { ensureInfluencerDirs } from './paths.js'

function atomicWriteJson(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch (err) {
    console.warn('omnimux-influencer: chmod tasks temp file failed', err?.message)
  }
  renameSync(tmp, filePath)
}

export function createTaskStore(options = {}) {
  const dirs = ensureInfluencerDirs(options)
  const logger = options.logger
  let nextSeqId = 1
  const tasks = new Map()

  function load() {
    if (!existsSync(dirs.tasksFile)) return
    try {
      const parsed = JSON.parse(readFileSync(dirs.tasksFile, 'utf8'))
      const rows = Array.isArray(parsed?.tasks) ? parsed.tasks : []
      for (const row of rows) {
        if (!row || !row.task_id) continue
        if (typeof row.id === 'number' && row.id >= nextSeqId) {
          nextSeqId = row.id + 1
        }
        tasks.set(row.task_id, row)
      }
    } catch (err) {
      logger?.warn?.('omnimux-influencer: failed reading tasks.json, starting fresh', { error: err?.message })
    }
  }

  function flush() {
    const sorted = [...tasks.values()].sort((a, b) => (b.id || 0) - (a.id || 0))
    atomicWriteJson(dirs.tasksFile, { version: 1, nextSeqId, tasks: sorted })
  }

  load()

  function createTask(fields = {}) {
    const now = Date.now()
    const taskId = fields.task_id || `inf_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const record = {
      id: nextSeqId++,
      task_id: taskId,
      ...(fields.parent_task_id ? { parent_task_id: fields.parent_task_id } : {}),
      kind: fields.kind || 'sheet',
      status: fields.status || 'QUEUED',
      progress: fields.progress || '0%',
      model: fields.model || '',
      group: fields.group || '',
      prompt: fields.prompt || '',
      outputUrl: fields.outputUrl || '',
      outputPath: fields.outputPath || '',
      thumbUrl: fields.thumbUrl || '',
      fail_reason: fields.fail_reason || '',
      hubTaskId: fields.hubTaskId || '',
      hubTaskRef: fields.hubTaskRef || '',
      assetId: fields.assetId || '',
      properties: {
        input: typeof fields.inputJson === 'string'
          ? fields.inputJson
          : JSON.stringify(fields.inputMeta || {}),
      },
      created_at: now,
      updated_at: now,
    }
    tasks.set(taskId, record)
    flush()
    return record
  }

  function updateTask(taskId, patch = {}) {
    const existing = tasks.get(taskId)
    if (!existing) return null
    const updated = {
      ...existing,
      ...patch,
      properties: patch.properties
        ? { ...existing.properties, ...patch.properties }
        : existing.properties,
      updated_at: Date.now(),
    }
    tasks.set(taskId, updated)
    flush()
    return updated
  }

  function getTask(taskId) {
    return tasks.get(taskId) || null
  }

  function listTasks({ kind, parentTaskId, limit = 100 } = {}) {
    let rows = [...tasks.values()]
    if (kind) rows = rows.filter((r) => r.kind === kind)
    if (parentTaskId) rows = rows.filter((r) => r.parent_task_id === parentTaskId)
    rows.sort((a, b) => (b.id || 0) - (a.id || 0))
    return rows.slice(0, Math.max(1, Number(limit) || 100))
  }

  function listNonTerminalTasks() {
    const terminal = new Set(['SUCCESS', 'SUCCEEDED', 'FAILURE', 'FAILED', 'CANCELLED', 'CANCELED'])
    return [...tasks.values()].filter((r) => !terminal.has(String(r.status || '').toUpperCase()))
  }

  function deleteTask(taskId) {
    const target = tasks.get(taskId)
    if (!target) return false
    tasks.delete(taskId)
    // Remove derived children if deleting a root task
    for (const [childId, row] of tasks.entries()) {
      if (row.parent_task_id === taskId) tasks.delete(childId)
    }
    flush()
    return true
  }

  return {
    dirs,
    createTask,
    updateTask,
    getTask,
    listTasks,
    listNonTerminalTasks,
    deleteTask,
  }
}
