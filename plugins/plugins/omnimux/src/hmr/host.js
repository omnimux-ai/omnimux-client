import { randomUUID } from 'node:crypto'
import { isLocalRequest } from '../workbench/http-routes.js'

export const REBUILT_EVENT = 'omnimux:hmr:rebuilt'
export const SNAPSHOT_PATH = '/omnimux/hmr/revisions'

const CORDIS_ORIGINAL = Symbol.for('cordis.original')
const EPOCH_MAP_KEY = Symbol.for('omnimux.hmr.clientModulesEpochs')

function unwrapCordisTarget(service) {
  let target = service
  const seen = new Set()
  while (target && typeof target === 'object' && !seen.has(target)) {
    seen.add(target)
    const original = Reflect.get(target, CORDIS_ORIGINAL)
    if (!original || typeof original !== 'object' || original === target) break
    target = original
  }
  return target
}

function resolveClientModulesEpoch(clientModules) {
  const key = unwrapCordisTarget(clientModules)
  if (!key || typeof key !== 'object') return randomUUID()
  let epochs = globalThis[EPOCH_MAP_KEY]
  if (!(epochs instanceof WeakMap)) {
    epochs = new WeakMap()
    Object.defineProperty(globalThis, EPOCH_MAP_KEY, { value: epochs, configurable: true })
  }
  let epoch = epochs.get(key)
  if (typeof epoch !== 'string') {
    epoch = randomUUID()
    epochs.set(key, epoch)
  }
  return epoch
}

function assertSingleDriver(ctx) {
  if (ctx.clientModules.graph().entries.some(row => row.id === '@deepseek-ai/dsh-client-hmr')) {
    throw new Error('WebSocket HMR requires the official client-hmr row to be disabled')
  }
}

async function loadOfficialWatcher(ctx, config) {
  let disposed = false
  ctx.effect(() => () => { disposed = true }, 'omnimux: pending HMR watcher')
  const { apply } = await ctx.loader.import('@deepseek-ai/dsh-client-hmr')
  if (disposed) return
  assertSingleDriver(ctx)
  return apply(ctx, config)
}

/**
 * Keep the official watcher and publish its notifications on the hub socket.
 * The profile must disable the official client-hmr row to avoid dual HMR activation.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<import('../events/hub-event-bus.js').createHubEventBus>} hubEvents
 * @param {Function} [applyWatcher] Loads and applies the official watcher.
 */
export function mountWebSocketHmr(ctx, hubEvents, applyWatcher = loadOfficialWatcher) {
  assertSingleDriver(ctx)
  const epoch = resolveClientModulesEpoch(ctx.clientModules)
  const authorizeRequest = (req, peer) => {
    const admittedPeer = peer !== undefined && peer !== null && typeof peer === 'object'
    const connection = ctx.get?.('connection') ?? ctx.connection
    const legacyRejection = typeof connection?.requestRejection === 'function'
      ? connection.requestRejection(req)
      : (admittedPeer ? undefined : 503)
    return legacyRejection ?? (isLocalRequest(req) ? undefined : 403)
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SNAPSHOT_PATH,
    auth: 'required',
    handler(req, res, peer) {
      const rejection = authorizeRequest(req, peer)
      if (rejection !== undefined) {
        res.writeHead(rejection)
        res.end()
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405)
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ epoch, entries: ctx.clientModules.graph().entries.map(({ id, rev }) => ({ id, rev })) }))
    },
  }), 'omnimux: HMR revision snapshot')
  ctx.effect(() => ctx.clientModules.onRebuilt((id, rev) => {
    hubEvents.emit({ type: REBUILT_EVENT, payload: { id, rev } })
  }), 'omnimux: HMR notifications')
  // The socket can open while the watcher imports. Publish the snapshot and listener first.
  // Direct apply bypasses Cordis Config parsing, so pass the default explicitly.
  return applyWatcher(ctx, { pollIntervalMs: 500 })
}
