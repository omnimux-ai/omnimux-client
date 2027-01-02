import { afterEach, expect, it, vi } from 'vitest'
import { main, runPostBootGc, shutdownProfile } from '../src/host/index.ts'

const hostProcess = process as unknown as { noAsar?: boolean }

afterEach(() => {
  delete hostProcess.noAsar
  vi.unstubAllEnvs()
})

it('reads user workspaces physically before the Host validates its launch', async () => {
  delete hostProcess.noAsar
  vi.stubEnv('DSH_HOME', '')

  await expect(main()).rejects.toThrow('Next Host requires runtime, profile, home and IPC')

  expect(hostProcess.noAsar).toBe(true)
})

it('queues teardown behind profile reload and holds the transaction until disposal settles', async () => {
  const reload = Promise.withResolvers<void>()
  const cleanup = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const order: string[] = []
  const queue = { async runExclusive(operation: () => Promise<void>) {
    await reload.promise
    order.push('locked')
    await operation()
    order.push('released')
  } }
  const stop = shutdownProfile(queue, async () => {
    order.push('dispose')
    entered.resolve()
    await cleanup.promise
  }, new AbortController().signal)
  expect(order).toEqual([])
  reload.resolve()
  await entered.promise
  expect(order).toEqual(['locked', 'dispose'])
  cleanup.resolve()
  await stop
  expect(order).toEqual(['locked', 'dispose', 'released'])
})

it('starts bounded disposal on IPC loss even with a stalled reload and skips late entry', async () => {
  const disconnected = new AbortController()
  const reload = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  const queue = { async runExclusive(operation: () => Promise<void>) {
    await reload.promise
    await operation()
    late.resolve()
  } }
  const dispose = vi.fn(async () => {})
  const stop = shutdownProfile(queue, dispose, disconnected.signal)
  expect(dispose).not.toHaveBeenCalled()
  disconnected.abort()
  await stop
  reload.resolve()
  await late.promise
  expect(dispose).toHaveBeenCalledTimes(1)
})

it('waits for detached disposal even when a late queue entry completes first', async () => {
  const disconnected = new AbortController()
  const reload = Promise.withResolvers<void>()
  const cleanup = Promise.withResolvers<void>()
  const queue = { runExclusive: (operation: () => Promise<void>) => reload.promise.then(operation) }
  const dispose = vi.fn(() => cleanup.promise)
  const completed = vi.fn()
  const stop = shutdownProfile(queue, dispose, disconnected.signal).then(completed)
  disconnected.abort()
  reload.resolve()
  await new Promise(resolve => setImmediate(resolve))
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(completed).not.toHaveBeenCalled()
  cleanup.resolve()
  await stop
  expect(completed).toHaveBeenCalledTimes(1)
})

it('bypasses the reload queue for an orphaned host or a profile without HMR', async () => {
  const queue = { runExclusive: vi.fn(async () => {}) }
  const dispose = vi.fn(async () => {})
  await shutdownProfile(queue, dispose, AbortSignal.abort())
  await shutdownProfile(undefined, dispose, new AbortController().signal)
  expect(queue.runExclusive).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledTimes(2)
})

it('propagates queue and disposal failures without reporting a completed shutdown', async () => {
  const signal = new AbortController().signal
  const dispose = vi.fn(async () => { throw new Error('disposal failed') })
  await expect(shutdownProfile({ async runExclusive() { throw new Error('reload failed') } }, dispose, signal))
    .rejects.toThrow('reload failed')
  expect(dispose).not.toHaveBeenCalled()
  await expect(shutdownProfile({ runExclusive: operation => operation() }, dispose, signal)).rejects.toThrow('disposal failed')
})

it('runs post-boot GC asynchronously and reports sync or async failures without blocking the caller', async () => {
  const optionsSeen: unknown[] = []
  const errors: unknown[] = []
  expect(() => runPostBootGc(undefined, error => { errors.push(error) })).not.toThrow()
  expect(errors).toEqual([])
  const deferred = Promise.withResolvers<void>()
  runPostBootGc((options) => {
    optionsSeen.push(options)
    return deferred.promise
  }, error => { errors.push(error) })
  expect(optionsSeen).toEqual([{ execution: 'async' }])
  expect(errors).toEqual([])
  const failure = new Error('gc failed')
  deferred.reject(failure)
  await new Promise(resolve => setImmediate(resolve))
  const syncFailure = new Error('sync gc failed')
  runPostBootGc(() => { throw syncFailure }, error => { errors.push(error) })
  expect(errors).toEqual([failure, syncFailure])
})
