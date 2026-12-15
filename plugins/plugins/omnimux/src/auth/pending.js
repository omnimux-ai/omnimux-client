import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * 设备登录挂起流存储。未传 `filePath` 时维持纯内存语义；提供 `filePath` 时启动加载并串行异步 `0600` 原子落盘，
 * 使 Host 短暂重启仍可恢复等待中的授权会话，且不阻塞 HTTP 主线程（不引入同步写 I/O）。
 *
 * @param {{ filePath?: string }} [options]
 */
export function createPendingStore(options = {}) {
  const filePath = typeof options?.filePath === 'string' && options.filePath.trim()
    ? options.filePath.trim()
    : undefined

  /** @type {Map<string, { deviceCode: string, expiresAt: number, intervalMs: number, siteBaseUrl: string }>} */
  const flows = new Map()
  let writeChain = Promise.resolve()

  function hydrate() {
    if (!filePath || !existsSync(filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      const entries = Array.isArray(parsed?.flows) ? parsed.flows : []
      const now = Date.now()
      for (const item of entries) {
        if (
          item
          && typeof item.flowId === 'string'
          && item.record
          && typeof item.record.deviceCode === 'string'
          && typeof item.record.expiresAt === 'number'
          && item.record.expiresAt > now
        ) {
          flows.set(item.flowId, item.record)
        }
      }
    } catch (err) {
      console.warn('[auth-pending] failed to parse persisted auth flows:', err instanceof Error ? err.message : String(err))
    }
  }

  hydrate()

  function schedulePersist() {
    if (!filePath) return
    const now = Date.now()
    const snapshot = []
    for (const [flowId, record] of flows.entries()) {
      if (record.expiresAt > now) {
        snapshot.push({ flowId, record })
      } else {
        flows.delete(flowId)
      }
    }
    writeChain = writeChain.then(async () => {
      if (snapshot.length === 0) {
        await rm(filePath, { force: true })
        return
      }
      const dir = dirname(filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const tmp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
      await writeFile(tmp, JSON.stringify({ version: 1, flows: snapshot }, null, 2), { mode: 0o600 })
      await rename(tmp, filePath)
    }).catch((err) => {
      console.warn('[auth-pending] persist failed:', err instanceof Error ? err.message : String(err))
    })
  }

  /**
   * @param {{ deviceCode: string, expiresAt: number, intervalMs: number, siteBaseUrl: string }} record
   */
  function save(record) {
    const flowId = randomBytes(16).toString('hex')
    flows.set(flowId, record)
    schedulePersist()
    return flowId
  }

  /**
   * @param {string} flowId
   */
  function get(flowId) {
    const record = flows.get(flowId)
    if (!record) return undefined
    if (Date.now() > record.expiresAt) {
      flows.delete(flowId)
      schedulePersist()
      return undefined
    }
    return record
  }

  /**
   * @param {string} flowId
   */
  function remove(flowId) {
    if (flows.delete(flowId)) {
      schedulePersist()
    }
  }

  function clear() {
    flows.clear()
    schedulePersist()
  }

  function flush() {
    return writeChain
  }

  return { save, get, remove, clear, flush }
}
