/**
 * Pure task record partitioning, multi-view parent-child resolution, and safe metadata readers.
 */

export function taskKey(task) {
  return String(task?.task_id || task?.id || '')
}

export function isTerminalStatus(status) {
  const s = String(status || '').toUpperCase()
  return ['SUCCESS', 'SUCCEEDED', 'FAILURE', 'FAILED', 'CANCELLED', 'CANCELED'].includes(s)
}

export function isSuccessStatus(task) {
  const s = String(task?.status || '').toUpperCase()
  return s === 'SUCCESS' || s === 'SUCCEEDED'
}

export function parseTaskMeta(task) {
  const raw = task?.properties?.input
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (err) {
    console.warn('omnimux-influencer: parseTaskMeta failed', err?.message)
    return {}
  }
}

export function parentTaskId(task) {
  if (task?.parent_task_id) return String(task.parent_task_id)
  const meta = parseTaskMeta(task)
  return typeof meta.parent_task_id === 'string' ? meta.parent_task_id : ''
}

export function canDeriveMultiView(task) {
  if (!task || !isSuccessStatus(task)) return false
  if (task.kind !== 'sheet') return false
  const meta = parseTaskMeta(task)
  return meta.image_mode !== 'edit' && meta.image_mode !== 'masked_edit'
}

export function multiViewState(child) {
  if (!child) return 'absent'
  const s = String(child.status || '').toUpperCase()
  if (s === 'SUCCESS' || s === 'SUCCEEDED') return 'ready'
  if (s === 'FAILURE' || s === 'FAILED') return 'failed'
  if (s === 'WAITING' || s === 'QUEUED' || s === 'SUBMITTED' || s === 'NOT_START') return 'queued'
  return 'generating'
}

export function multiViewProgress(child) {
  const parsed = Number.parseInt(String(child?.progress || ''), 10)
  if (!Number.isFinite(parsed)) return 0
  return Math.min(Math.max(parsed, 0), 100)
}

/**
 * Splits flat task list into top-level gallery cards and newest derived multiview child per root.
 */
export function partitionTasks(tasks = []) {
  const roots = []
  const childByParent = new Map()

  for (const task of tasks) {
    const parent = parentTaskId(task)
    if (!parent) {
      roots.push(task)
      continue
    }
    const existing = childByParent.get(parent)
    if (!existing || (task.id || 0) > (existing.id || 0)) {
      childByParent.set(parent, task)
    }
  }

  const rootKeys = new Set(roots.map(taskKey))
  for (const parent of [...childByParent.keys()]) {
    if (!rootKeys.has(parent)) childByParent.delete(parent)
  }

  return { roots, childByParent }
}
