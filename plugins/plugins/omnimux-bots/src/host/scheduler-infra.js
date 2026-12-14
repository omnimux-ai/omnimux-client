import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'

export const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped'])
export const TEXT_KEPT = 2000

// Keep work within a session ordered while letting independent sessions progress.
export function sessionQueue(limit) {
  const active = new Set()
  const pending = []
  function drain() {
    while (active.size < limit) {
      const index = pending.findIndex(item => !active.has(item.key))
      if (index < 0) return
      const [{ key, run, resolve, reject }] = pending.splice(index, 1)
      active.add(key)
      Promise.resolve().then(run).then(resolve, reject).finally(() => {
        active.delete(key)
        drain()
      })
    }
  }
  return (key, run) => new Promise((resolve, reject) => {
    pending.push({ key, run, resolve, reject })
    drain()
  })
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

const heldLocks = new Set()
process.once('exit', () => {
  for (const release of heldLocks) {
    try { release() } catch {}
  }
})

export function acquireHostLock(lockPath, {
  staleMs = 60_000,
  beatMs = 5_000,
  host = hostname(),
  pid = process.pid,
  isAlive = pidAlive,
  now = Date.now,
} = {}) {
  const token = randomUUID()
  let timer

  const read = () => {
    try {
      return JSON.parse(readFileSync(lockPath, 'utf8'))
    } catch (error) {
      return error?.code === 'ENOENT' ? undefined : null
    }
  }
  const age = () => {
    try {
      const mtime = statSync(lockPath).mtimeMs
      const parsed = read()
      const ts = typeof parsed?.updatedAt === 'number' ? Math.max(mtime, parsed.updatedAt) : mtime
      return now() - ts
    } catch {
      return Infinity
    }
  }
  const live = (holder) => {
    if (holder === undefined) return false
    if (holder === null) return age() < staleMs
    if (holder.host === host) {
      return holder.pid !== pid && isAlive(holder.pid) && age() < staleMs
    }
    return age() < staleMs
  }
  const owns = () => read()?.token === token

  const beat = () => {
    if (!owns()) {
      stop()
      return
    }
    const ts = now()
    try {
      const current = read()
      if (current && current.token === token) {
        writeFileSync(lockPath, JSON.stringify({ ...current, updatedAt: ts }), { mode: 0o600 })
        try { chmodSync(lockPath, 0o600) } catch {}
      }
      const time = new Date(ts)
      utimesSync(lockPath, time, time)
    } catch {}
  }

  const stop = () => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }

  function release() {
    stop()
    heldLocks.delete(release)
    if (owns()) {
      try { unlinkSync(lockPath) } catch {}
    }
  }

  function claim() {
    if (owns()) return undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const ts = now()
        writeFileSync(lockPath, JSON.stringify({ pid, host, token, updatedAt: ts }), { flag: 'wx', mode: 0o600 })
        try { chmodSync(lockPath, 0o600) } catch {}
        stop()
        timer = setInterval(beat, beatMs)
        timer.unref?.()
        heldLocks.add(release)
        return undefined
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
      const holder = read()
      if (live(holder)) return holder ?? {}
      const current = read()
      const unchanged = holder === null
        ? current === null
        : holder?.token !== undefined
          ? current?.token === holder.token
          : JSON.stringify(current) === JSON.stringify(holder)
      if (unchanged) {
        try { unlinkSync(lockPath) } catch {}
      }
    }
    return read() ?? {}
  }

  return { claim, owns, release, read }
}

export function enforceSecureDbPermissions(dbPath) {
  if (typeof dbPath !== 'string' || dbPath === '' || dbPath === ':memory:') return
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    try {
      if (existsSync(file)) chmodSync(file, 0o600)
    } catch {}
  }
}

export function canonicalDir(dirPath) {
  if (typeof dirPath !== 'string' || dirPath.trim() === '') return undefined
  try {
    return realpathSync(dirPath)
  } catch {
    return dirPath
  }
}
