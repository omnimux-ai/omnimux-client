/**
 * DSH Host adapter for the supported Gateway generations.
 *
 * Unary calls go directly through TypertGateway. Long-lived Session and
 * forwarded-event streams use the Gateway wire seam, while `$events/result`
 * goes through Connection because it is a Gateway-owned RPC endpoint rather
 * than a Typert Remote method.
 *
 * @module @yuxianglin/dsh-bridge-browser/src/remote-host-api
 */

import { addAbortListener } from 'node:events'
import type { InvokeRemoteRequest, TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import type { ConnectionFetchHandler, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type {
  BrowserHostApi,
  HostEventFrame,
  HostRpcCall,
  HostRpcFailure,
  HostRpcResult,
} from './host-api.ts'
import { hostFailure, isRecord } from './host-api.ts'
import {
  ExtensionSessionRegistry,
  shouldBridgeOwnQuestion,
} from './extension-sessions.ts'
import { NULL_PRODUCED_REGISTRY, type ProducedRegistry } from './produced-registry.ts'
import type { RespondResult } from './protocol.ts'

/** Pinned Gateway methods used by Peer-aware Hosts. */
export type TypertGatewayLike = Pick<TypertGateway, 'wireStream' | 'invoke'>

/** The published 0.1.5 gateway has no Peer or Stream uplink parameters. */
interface LegacyGateway {
  readonly wireStream: {
    open(endpoint: string, payload: unknown, signal: AbortSignal): Promise<AsyncIterable<unknown>>
    failure: TypertGatewayLike['wireStream']['failure']
  }
  invoke(request: Omit<InvokeRemoteRequest, 'peer' | 'uplink' | 'uplinkWindow'>): Promise<unknown>
}

/** Host Gateway services accepted by the bridge. */
export type BrowserHostGateway = TypertGatewayLike | LegacyGateway

/** Connection methods used by the bridge on 0.2.1-rc.3 and later. */
export interface HostConnectionLike extends Pick<HostConnectionHandle, 'browserPeer'> {
  createSharedFetchHandler(channel: '/api'): Pick<ConnectionFetchHandler, 'fetch'>
}

/** The published 0.1.5 connection dispatches without a separate Peer. */
interface LegacyConnection {
  createSharedFetchHandler(channel: '/api'): { fetch(request: Request): Promise<Response> }
}

/** Host Connection services accepted by the bridge. */
export type BrowserHostConnection = HostConnectionLike | LegacyConnection

interface HostTransport {
  readonly gateway: LegacyGateway
  fetch(request: Request): Promise<Response>
}

/** Bind the authenticated bridge to the Gateway and Connection from the same Host generation. */
function bindHostTransport(gateway: BrowserHostGateway, connection: BrowserHostConnection): HostTransport {
  if (!('browserPeer' in connection)) {
    const handler = connection.createSharedFetchHandler('/api')
    return { gateway: gateway as LegacyGateway, fetch: request => handler.fetch(request) }
  }

  // Paired bridge requests run as the browser identity supplied by this Host.
  // Reuse it for the event stream and replies, which must use the identical Peer.
  const peer = connection.browserPeer
  const current = gateway as TypertGatewayLike
  const handler = connection.createSharedFetchHandler('/api')
  return {
    gateway: {
      invoke: request => current.invoke({ ...request, peer }),
      wireStream: {
        open(endpoint, payload, signal) {
          const uplink = (async function* () {})()
          return current.wireStream.open(endpoint, payload, uplink, peer, signal)
        },
        failure: error => current.wireStream.failure(error),
      },
    },
    fetch: request => handler.fetch(request, peer),
  }
}

interface InvokeTarget {
  readonly namespace: string
  readonly method: string
  readonly args: Readonly<Record<string, unknown>>
  readonly adapt?: (value: unknown) => unknown
}

interface SessionSnapshot {
  /** Inclusive Host log tip from session/follow. */
  readonly cursor: number
  readonly records: readonly unknown[]
  readonly hasMore: boolean
  readonly projections?: unknown
  readonly assistantStream?: unknown
  readonly snapshotId?: string
}

interface PendingQuestion {
  readonly sessionId: string
  settled: boolean
}

interface SessionFollower {
  readonly controller: AbortController
  readonly maxMessages: number | undefined
  opening?: Promise<SessionSnapshot>
}

/**
 * Build the Host adapter implementation.
 * @param gateway - Host TypertGateway service.
 * @param connection - Host Connection service ($events/result carrier).
 * @param produced - the produced-media allowlist this adapter feeds from the
 *   event stream and session history; the SAME instance the WebSocket server
 *   serves `omnimux.producedMedia` against. Absent, observation is skipped.
 */
export function createRemoteHostApi(
  gateway: BrowserHostGateway,
  connection: BrowserHostConnection,
  produced?: ProducedRegistry,
): BrowserHostApi {
  return new RemoteHostApi(bindHostTransport(gateway, connection), produced)
}

class RemoteHostApi implements BrowserHostApi {
  private readonly gateway: LegacyGateway
  private readonly fetch: HostTransport['fetch']
  private readonly extensionSessions = new ExtensionSessionRegistry()
  private activeEvents: EventGeneration | undefined

  constructor(
    transport: HostTransport,
    produced?: ProducedRegistry,
  ) {
    this.gateway = transport.gateway
    this.fetch = transport.fetch
    this.produced = produced ?? NULL_PRODUCED_REGISTRY
  }

  private readonly produced: ProducedRegistry

  async call(call: HostRpcCall): Promise<HostRpcResult> {
    if (call.method === 'session.history') return this.sessionHistory(call)
    if (call.method === 'workspace.list') return this.workspaceList(call)
    if (call.method === 'permission.catalog') return this.permissionCatalog(call)
    if (call.method === 'session.permissions') return this.sessionPermissions(call)
    if (call.method === 'session.setPermission') return this.sessionSetPermission(call)
    if (call.method === 'commands.list') return this.commandList(call)
    if (call.method === 'commands.execute') return this.commandExecute(call)
    if (call.method === 'skills.list') return this.skillList(call)

    const target = invokeTarget(call)
    if ('error' in target) return { ok: false, error: target.error }

    try {
      // Deferred Sessions have no history call with which to establish the
      // follower. Open it after materialization and before prompt admission,
      // so the first user/turn events cannot race past the extension.
      if (call.method === 'session.prompt') {
        const sessionId = sessionIdOf(call.payload)
        if (sessionId !== undefined) await this.activeEvents?.ensureSessionFollow(sessionId, call.signal)
      }
      const value = call.method === 'session.modelCatalog'
        ? await this.invokeModelCatalog(call.signal)
        : await this.gateway.invoke({
          namespace: target.namespace,
          method: target.method,
          args: target.args,
          signal: call.signal,
        })
      // Only claim ownership after a successful create/prompt. A failed prompt
      // against a Desktop session must not steal later ask_user_question away
      // from the native waterfall.
      if (call.method === 'session.create' || call.method === 'session.prompt') {
        this.extensionSessions.note(sessionIdOf(call.payload))
        this.extensionSessions.note(sessionIdOf(value))
        if (typeof value === 'string') this.extensionSessions.note(value)
      }
      return { ok: true, value: target.adapt?.(value) ?? value }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  async *events(signal: AbortSignal): AsyncIterable<HostEventFrame> {
    const generation = new EventGeneration(
      this.gateway,
      this.sendRemoteEventResult.bind(this),
      this.extensionSessions,
      signal,
    )
    const previous = this.activeEvents
    this.activeEvents = generation
    await previous?.dispose()
    generation.start()
    try {
      for await (const frame of generation.events()) {
        this.observeProduced(frame)
        yield frame
      }
    } finally {
      if (this.activeEvents === generation) this.activeEvents = undefined
      await generation.dispose()
    }
  }

  /**
   * Feed one outgoing event frame into the produced-media registry. Only
   * `session/event` frames carry session disclosure; the observation must
   * happen at THIS seam (not inside EventGeneration) so the same rules cover
   * events produced by every stream this generation pumps.
   */
  private observeProduced(frame: HostEventFrame): void {
    if (frame.method !== 'session/event' || !isRecord(frame.payload)) return
    const { sessionId, event } = frame.payload
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    this.produced.observeEvent(sessionId, event)
  }

  async respond(rpcId: string, result: RespondResult, signal: AbortSignal): Promise<unknown> {
    const generation = this.activeEvents
    if (generation === undefined) return { accepted: false, reason: 'not-pending' }
    return generation.respond(rpcId, result, signal)
  }

  private async sessionHistory(call: HostRpcCall): Promise<HostRpcResult> {
    const sessionId = sessionIdOf(call.payload)
    if (sessionId === undefined) return badRequest('session.history requires a non-empty sessionId')
    let beforeSeq: number | undefined
    let maxMessages: number | undefined
    try {
      beforeSeq = optionalNonNegativeInteger(call.payload, 'beforeSeq')
      maxMessages = optionalPositiveInteger(call.payload, 'maxMessages')
    } catch (error: unknown) {
      return badRequest(error instanceof Error ? error.message : 'session.history pagination is invalid')
    }
    try {
      if (beforeSeq !== undefined) {
        const page = await this.gateway.invoke({
          namespace: 'session',
          method: 'events',
          args: {
            request: {
              address: { kind: 'session', sessionId },
              beforeSeq,
              ...(maxMessages === undefined ? {} : { maxMessages }),
            },
          },
          signal: call.signal,
        })
        const pageValue = historyPageValue(page)
        this.produced.observeHistory(sessionId, pageValue)
        return { ok: true, value: pageValue }
      }

      const snapshot = this.activeEvents === undefined
        ? await oneShotSessionSnapshot(this.gateway, sessionId, call.signal, maxMessages)
        : await this.activeEvents.openSessionHistory(sessionId, call.signal, maxMessages)
      const value = historyValue(snapshot)
      // Replayed events are the only way the panel learns of media produced
      // before this bridge process started; scan them here so reopened
      // sessions can be served just like live ones.
      this.produced.observeHistory(sessionId, value)
      return { ok: true, value }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  private async workspaceList(call: HostRpcCall): Promise<HostRpcResult> {
    try {
      const controller = new AbortController()
      const signal = AbortSignal.any([call.signal, controller.signal])
      const source = await this.gateway.wireStream.open('workspace/follow', { args: {} }, signal)
      const iterator = source[Symbol.asyncIterator]()
      try {
        const first = await iterator.next()
        if (first.done || !isWorkspaceBaseline(first.value)) {
          throw new TypeError('workspace/follow did not begin with a baseline')
        }
        return { ok: true, value: first.value.value }
      } finally {
        controller.abort(new Error('workspace baseline received'))
        await iterator.return?.()
      }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  /** One session's projection values, or undefined when the Host reports none. */
  private async sessionProjectionValues(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown> | undefined> {
    const projections = await this.gateway.invoke({
      namespace: 'session', method: 'projections', args: { request: { sessionId } }, signal,
    })
    const values = isRecord(projections) ? projections.values : undefined
    return isRecord(values) ? values : undefined
  }

  /** Process-level permission preset directory: the panel's only source of preset names. */
  private async permissionCatalog(call: HostRpcCall): Promise<HostRpcResult> {
    try {
      const catalog = await this.gateway.invoke({
        namespace: 'permissionPresets', method: 'catalog', args: {}, signal: call.signal,
      })
      return { ok: true, value: adaptPermissionCatalog(catalog) }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  /**
   * Combine the process catalog with the Session's current preset.
   * A Session whose `permissions` projection is absent reports the default
   * preset with `routable: false` instead of failing, so the panel can hide
   * the control cleanly.
   */
  private async sessionPermissions(call: HostRpcCall): Promise<HostRpcResult> {
    const sessionId = sessionIdOf(call.payload)
    if (sessionId === undefined) return badRequest('session.permissions requires a non-empty sessionId')
    try {
      const catalog = adaptPermissionCatalog(await this.gateway.invoke({
        namespace: 'permissionPresets', method: 'catalog', args: {}, signal: call.signal,
      }))
      const values = await this.sessionProjectionValues(sessionId, call.signal)
      const current = currentPermissionOf(values?.permissions)
      return {
        ok: true,
        value: {
          current: current ?? catalog.defaultPreset,
          routable: current !== undefined,
          provisional: false,
          options: catalog.options,
          defaultOptions: catalog.defaultOptions,
          defaultPreset: catalog.defaultPreset,
        },
      }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  /**
   * Switch the Session's permission preset through the Host's `/permission`
   * command so the selection and knob events land in the Session log cleanly.
   */
  private async sessionSetPermission(call: HostRpcCall): Promise<HostRpcResult> {
    if (!isRecord(call.payload)) return badRequest('session.setPermission payload must be an object')
    const sessionId = sessionIdOf(call.payload)
    const preset = typeof call.payload.preset === 'string' ? call.payload.preset.trim() : ''
    if (sessionId === undefined) return badRequest('session.setPermission requires a non-empty sessionId')
    if (preset === '') return badRequest('session.setPermission requires a preset')
    try {
      const catalog = adaptPermissionCatalog(await this.gateway.invoke({
        namespace: 'permissionPresets', method: 'catalog', args: {}, signal: call.signal,
      }))
      if (!catalog.options.some((option) => option.value === preset)) {
        return badRequest(`unknown permission preset ${JSON.stringify(preset)}`)
      }
      const executed = await this.runCommand(sessionId, permissionSwitchLine(preset), call)
      if (!executed.ok) return executed
      return { ok: true, value: { preset, ...(executed.value as Record<string, unknown>) } }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  /** Host slash-command directory for one Session's agent scope. */
  private async commandList(call: HostRpcCall): Promise<HostRpcResult> {
    const sessionId = sessionIdOf(call.payload)
    if (sessionId === undefined) return badRequest('commands.list requires a non-empty sessionId')
    try {
      if (isRecord(call.payload) && call.payload.passive === true) {
        const state = await this.gateway.invoke({
          namespace: 'session', method: 'state', args: { request: { sessionId } }, signal: call.signal,
        })
        if (!isRecord(state) || typeof state.active !== 'boolean') {
          throw new TypeError('session/state returned an invalid state')
        }
        if (!state.active) return { ok: true, value: { commands: [], provisional: true } }
      }
      const value = await this.gateway.invoke({
        namespace: 'commands', method: 'list', args: { agentId: sessionId }, signal: call.signal,
      })
      return { ok: true, value: { commands: adaptCommandList(value), provisional: false } }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  /**
   * Run one Host slash command against the Session's agent without injecting it
   * as a model prompt.
   */
  private async commandExecute(call: HostRpcCall): Promise<HostRpcResult> {
    if (!isRecord(call.payload)) return badRequest('commands.execute payload must be an object')
    const sessionId = sessionIdOf(call.payload)
    const line = typeof call.payload.line === 'string' ? call.payload.line : ''
    if (sessionId === undefined) return badRequest('commands.execute requires a non-empty sessionId')
    if (!isCommandLine(line)) return badRequest('commands.execute requires a slash command line')
    return this.runCommand(sessionId, line, call)
  }

  /** User-invocable skill directory for one Session composition. */
  private async skillList(call: HostRpcCall): Promise<HostRpcResult> {
    const sessionId = sessionIdOf(call.payload)
    if (sessionId === undefined) return badRequest('skills.list requires a non-empty sessionId')
    try {
      const value = await this.gateway.invoke({
        namespace: 'skills', method: 'list', args: { request: { sessionId } }, signal: call.signal,
      })
      return { ok: true, value: { skills: adaptSkillList(value), provisional: false } }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  /**
   * Dispatch one command line through `commands/execute`.
   * The Host answers `undefined` for syntactically valid but unknown commands.
   */
  private async runCommand(sessionId: string, line: string, call: HostRpcCall): Promise<HostRpcResult> {
    try {
      const value = await this.gateway.invoke({
        namespace: 'commands',
        method: 'execute',
        args: { agentId: sessionId, line, submittedAttachments: [] },
        signal: call.signal,
      })
      const execution = adaptCommandExecution(value)
      if (execution === undefined) return badRequest(`unknown command line ${JSON.stringify(line)}`)
      return { ok: true, value: execution }
    } catch (error: unknown) {
      return { ok: false, error: this.failure(error) }
    }
  }

  private async invokeModelCatalog(signal: AbortSignal): Promise<unknown> {
    try {
      return await this.gateway.invoke({
        namespace: 'models',
        method: 'catalog',
        args: {},
        signal,
      })
    } catch (error: unknown) {
      if (!isMissingModelsCatalogEndpoint(error)) throw error
      // Pre-0.2.3-alpha.3 Hosts export this read on session/modelCatalog.
      return await this.gateway.invoke({
        namespace: 'session',
        method: 'modelCatalog',
        args: {},
        signal,
      })
    }
  }

  private failure(error: unknown): HostRpcFailure {
    try {
      return this.gateway.wireStream.failure(error)
    } catch {
      return hostFailure(error)
    }
  }

  private async sendRemoteEventResult(
    clientId: string,
    eventId: string,
    outcome: RemoteEventOutcome,
    signal: AbortSignal,
  ): Promise<void> {
    const rpcId = crypto.randomUUID()
    const request = new Request('http://dsh.internal/api/$events/result', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId,
        method: '$events/result',
        payload: { args: { clientId, eventId, outcome } },
      }),
      signal,
    })
    const response = await this.fetch(request)
    if (!response.ok) {
      throw new Error(`$events/result transport failed with HTTP ${String(response.status)}: ${await response.text()}`)
    }
    const envelope = await response.json() as unknown
    if (!isRecord(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== rpcId
      || !isRecord(envelope.result) || typeof envelope.result.ok !== 'boolean') {
      throw new TypeError('$events/result returned an invalid server-response')
    }
    if (envelope.result.ok) return
    const error = isRecord(envelope.result.error) ? envelope.result.error : {}
    const failure = new Error(typeof error.message === 'string' ? error.message : '$events/result was rejected') as Error & {
      code?: string
      details?: unknown
    }
    if (typeof error.code === 'string') failure.code = error.code
    if (error.details !== undefined) failure.details = error.details
    throw failure
  }
}

type SendRemoteEventResult = (
  clientId: string,
  eventId: string,
  outcome: RemoteEventOutcome,
  signal: AbortSignal,
) => Promise<void>

type RemoteEventOutcome =
  | { readonly kind: 'next' }
  | { readonly kind: 'result'; readonly value?: unknown }
  | {
    readonly kind: 'rejected'
    readonly error: {
      readonly name: string
      readonly message: string
      readonly code?: string
      readonly details?: unknown
    }
  }

/** One authenticated extension connection's event streams and independent per-Session followers. */
class EventGeneration {
  private readonly lifetime = new AbortController()
  private readonly signal: AbortSignal
  private readonly queue = new AsyncEventQueue()
  private readonly tasks = new Set<Promise<void>>()
  private readonly pendingQuestions = new Map<string, PendingQuestion>()
  private clientId: string | undefined
  private readonly followers = new Map<string, SessionFollower>()
  private disposed = false

  constructor(
    private readonly gateway: LegacyGateway,
    private readonly sendResult: SendRemoteEventResult,
    private readonly extensionSessions: ExtensionSessionRegistry,
    outerSignal: AbortSignal,
  ) {
    this.signal = AbortSignal.any([outerSignal, this.lifetime.signal])
  }

  start(): void {
    this.track(this.pumpRemoteEvents())
  }

  events(): AsyncIterable<HostEventFrame> {
    return this.queue.iterate(this.signal)
  }

  async openSessionHistory(
    sessionId: string,
    callSignal: AbortSignal,
    maxMessages?: number,
  ): Promise<SessionSnapshot> {
    callSignal.throwIfAborted()
    const current = this.followers.get(sessionId)
    if (current?.opening !== undefined) {
      const snapshot = await withSignal(current.opening, callSignal)
      if (current.maxMessages === maxMessages) return snapshot
      return this.openSessionHistory(sessionId, callSignal, maxMessages)
    }
    const follower: SessionFollower = { controller: new AbortController(), maxMessages }
    current?.controller.abort(new Error('browser bridge Session follower replaced'))
    this.followers.set(sessionId, follower)
    const pending = this.openSessionFollow(sessionId, follower)
    follower.opening = pending
    const opened = (): void => {
      if (follower.opening === pending) delete follower.opening
    }
    void pending.then(opened, opened)
    return withSignal(pending, callSignal)
  }

  async ensureSessionFollow(sessionId: string, callSignal: AbortSignal): Promise<void> {
    for (;;) {
      callSignal.throwIfAborted()
      this.signal.throwIfAborted()
      const follower = this.followers.get(sessionId)
      if (follower === undefined) {
        await this.openSessionHistory(sessionId, callSignal)
        continue
      }
      if (follower.opening !== undefined) await withSignal(follower.opening, callSignal)
      if (this.followers.get(sessionId) === follower) {
        follower.controller.signal.throwIfAborted()
        return
      }
    }
  }

  async respond(rpcId: string, result: RespondResult, signal: AbortSignal): Promise<unknown> {
    const pending = this.pendingQuestions.get(rpcId)
    const clientId = this.clientId
    if (pending === undefined || pending.settled || clientId === undefined) {
      return { accepted: false, reason: 'not-pending' }
    }
    pending.settled = true
    try {
      await this.sendResult(clientId, rpcId, respondOutcome(result), AbortSignal.any([this.signal, signal]))
      return { accepted: true }
    } catch (error: unknown) {
      pending.settled = false
      throw error
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort(new Error('browser bridge event generation closed'))
    this.queue.end()
    await Promise.all(this.tasks)
  }

  private async openSessionFollow(
    sessionId: string,
    follower: SessionFollower,
  ): Promise<SessionSnapshot> {
    const { controller, maxMessages } = follower
    const signal = AbortSignal.any([this.signal, controller.signal])
    const iterators: AsyncIterator<unknown>[] = []
    try {
      // Open projection observation before reading the snapshot baseline so
      // projection deltas committed around snapshot time are never missed.
      const projections = await this.gateway.wireStream.open(
        'session/observeProjections',
        { args: { request: { sessionId } } },
        signal,
      )
      const projectionIterator = projections[Symbol.asyncIterator]()
      iterators.push(projectionIterator)
      const ready = await projectionIterator.next()
      if (ready.done || !isRecord(ready.value) || ready.value.type !== 'ready') {
        throw new TypeError('session/observeProjections did not begin with ready')
      }
      const source = await this.gateway.wireStream.open(
        'session/follow',
        {
          args: {
            request: {
              address: { kind: 'session', sessionId },
              activate: false,
              assistantStream: true,
              ...(maxMessages === undefined ? {} : { maxMessages }),
            },
          },
        },
        signal,
      )
      const iterator = source[Symbol.asyncIterator]()
      iterators.push(iterator)
      const first = await iterator.next()
      if (first.done || !isSessionSnapshot(first.value)) {
        throw new TypeError('session/follow did not begin with a snapshot')
      }
      signal.throwIfAborted()
      const states = await this.gateway.wireStream.open(
        'session/observeState',
        { args: { request: { sessionId } } },
        signal,
      )
      const stateIterator = states[Symbol.asyncIterator]()
      iterators.push(stateIterator)
      signal.throwIfAborted()
      const snapshotId = first.value.assistantStream === undefined ? undefined : crypto.randomUUID()
      const snapshot: SessionSnapshot = {
        cursor: first.value.cursor,
        records: first.value.records,
        hasMore: first.value.hasMore,
        ...(first.value.projections === undefined ? {} : { projections: first.value.projections }),
        ...(first.value.assistantStream === undefined ? {} : { assistantStream: first.value.assistantStream }),
        ...(snapshotId === undefined ? {} : { snapshotId }),
      }
      // Publish the reconnect prefix before any suffix chunks. RPC responses
      // and pushed events can otherwise race, dropping the beginning of an
      // already-running attempt when the panel reopens its history.
      if (first.value.assistantStream !== undefined) {
        this.queue.push({
          rpcId: crypto.randomUUID(),
          method: 'session/assistant-stream',
          payload: {
            sessionId,
            snapshotId,
            history: historyValue(snapshot),
            frame: { type: 'snapshot', baseline: first.value.assistantStream },
          },
        })
      }
      const projectionSeq = isRecord(first.value.projections) && typeof first.value.projections.asOfSeq === 'number'
        ? first.value.projections.asOfSeq
        : first.value.cursor
      this.track(this.pumpSessionObserver(sessionId, follower, projectionIterator, signal, 'projection', projectionSeq))
      this.track(this.pumpSessionObserver(sessionId, follower, stateIterator, signal, 'state'))
      this.track(this.pumpSessionEvents(sessionId, follower, iterator, signal))
      return snapshot
    } catch (error: unknown) {
      controller.abort(error)
      await Promise.all(iterators.map(iterator => iterator.return?.()))
      if (this.followers.get(sessionId) === follower) this.followers.delete(sessionId)
      throw error
    }
  }

  private async pumpSessionEvents(
    sessionId: string,
    follower: SessionFollower,
    iterator: AsyncIterator<unknown>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      while (!signal.aborted) {
        const next = await iterator.next()
        // Abort is advisory to an AsyncIterator: a buffered frame may still
        // resolve after this follower was replaced. Never let that stale
        // generation update the extension's active/recent session state.
        if (signal.aborted || this.followers.get(sessionId) !== follower) break
        if (next.done) break
        if (isRecord(next.value) && next.value.type === 'assistant-stream' && isRecord(next.value.frame)) {
          this.queue.push({
            rpcId: crypto.randomUUID(),
            method: 'session/assistant-stream',
            payload: { sessionId, frame: next.value.frame },
          })
          continue
        }
        if (!isSessionEventEntry(next.value)) {
          throw new TypeError('session/follow emitted an invalid incremental frame')
        }
        this.queue.push({
          rpcId: crypto.randomUUID(),
          method: 'session/event',
          payload: { type: 'session/event', sessionId, event: next.value.event },
        })
      }
      if (!signal.aborted && this.followers.get(sessionId) === follower) {
        throw new Error('session/follow ended unexpectedly')
      }
    } catch (error: unknown) {
      if (!signal.aborted && this.followers.get(sessionId) === follower) this.queue.fail(error)
    } finally {
      await iterator.return?.()
      if (this.followers.get(sessionId) === follower) {
        follower.controller.abort(new Error('browser bridge Session follower ended'))
        this.followers.delete(sessionId)
      }
    }
  }

  private async pumpSessionObserver(
    sessionId: string,
    follower: SessionFollower,
    iterator: AsyncIterator<unknown>,
    signal: AbortSignal,
    kind: 'projection' | 'state',
    baselineSeq = -1,
  ): Promise<void> {
    try {
      while (!signal.aborted) {
        const next = await iterator.next()
        if (signal.aborted || this.followers.get(sessionId) !== follower) return
        if (next.done) throw new Error(`session ${kind} observation ended unexpectedly`)
        const value = next.value
        if (kind === 'projection') {
          if (!isRecord(value) || value.type !== 'projection' || !Number.isSafeInteger(value.seq)
            || !Array.isArray(value.changes)
            || !value.changes.every(change => isRecord(change) && typeof change.key === 'string' && 'val' in change)) {
            throw new TypeError('session/observeProjections emitted an invalid frame')
          }
          if ((value.seq as number) <= baselineSeq) continue
          baselineSeq = value.seq as number
          this.queue.push({ rpcId: crypto.randomUUID(), method: 'session/projection', payload: { sessionId, ...value } })
        } else {
          if (!isRecord(value) || !Number.isSafeInteger(value.cursor)
            || typeof value.active !== 'boolean' || typeof value.running !== 'boolean'
            || (value.queue !== null && !Array.isArray(value.queue)) || !Array.isArray(value.pendingInput)) {
            throw new TypeError('session/observeState emitted an invalid state')
          }
          this.queue.push({ rpcId: crypto.randomUUID(), method: 'session/state', payload: { sessionId, ...value } })
        }
      }
    } catch (error: unknown) {
      if (!signal.aborted && this.followers.get(sessionId) === follower) throw error
    } finally {
      await iterator.return?.()
    }
  }

  private async pumpRemoteEvents(): Promise<void> {
    try {
      const source = await this.gateway.wireStream.open('$events', { args: {} }, this.signal)
      let ready = false
      for await (const value of source) {
        if (!ready) {
          if (!isRemoteEventReady(value)) throw new TypeError('$events did not begin with ready')
          this.clientId = value.clientId
          ready = true
          continue
        }
        await this.handleRemoteEvent(value)
      }
      if (!this.signal.aborted) throw new Error('$events ended unexpectedly')
    } catch (error: unknown) {
      if (!this.signal.aborted) this.queue.fail(error)
    }
  }

  private async handleRemoteEvent(value: unknown): Promise<void> {
    if (!isRecord(value) || typeof value.type !== 'string') {
      throw new TypeError('$events emitted an invalid frame')
    }
    if (value.type === 'emit') return
    if (value.type === 'cancel' && typeof value.eventId === 'string') {
      const pending = this.pendingQuestions.get(value.eventId)
      if (pending === undefined) return
      this.pendingQuestions.delete(value.eventId)
      this.queue.push({
        rpcId: crypto.randomUUID(),
        method: 'question/resolved',
        payload: {
          type: 'question/resolved',
          sessionId: pending.sessionId,
          questionRpcId: value.eventId,
        },
      })
      return
    }
    if (value.type !== 'waterfall'
      || typeof value.event !== 'string'
      || typeof value.eventId !== 'string'
      || typeof value.agentId !== 'string'
      || !isRecord(value.request)) {
      throw new TypeError('$events emitted an invalid waterfall frame')
    }
    if (value.event !== 'user-questions/request' || !Array.isArray(value.request.questions)) {
      const clientId = this.clientId
      if (clientId !== undefined) {
        await this.sendResult(clientId, value.eventId, { kind: 'next' }, this.signal)
      }
      return
    }
    // Desktop-owned sessions keep the native waterfall. Only forward questions
    // for sessions the extension successfully created or prompted.
    if (!shouldBridgeOwnQuestion({
      hasExtensionConnection: true,
      sessionId: value.agentId,
      extensionSessions: this.extensionSessions,
    })) {
      const clientId = this.clientId
      if (clientId !== undefined) {
        await this.sendResult(clientId, value.eventId, { kind: 'next' }, this.signal)
      }
      return
    }
    this.pendingQuestions.set(value.eventId, { sessionId: value.agentId, settled: false })
    this.queue.push({
      rpcId: value.eventId,
      method: 'question/requested',
      payload: {
        type: 'question/requested',
        sessionId: value.agentId,
        questions: value.request.questions,
      },
    })
  }

  private track(task: Promise<void>): void {
    const tracked = task.catch((error: unknown) => {
      if (!this.signal.aborted) this.queue.fail(error)
    })
    this.tasks.add(tracked)
    void tracked.finally(() => { this.tasks.delete(tracked) })
  }
}

/** Reject a caller's wait when its signal aborts while keeping the shared subscriber alive. */
async function withSignal<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let rejectAbort!: (reason: unknown) => void
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  using _listener = addAbortListener(signal, () => { rejectAbort(signal.reason) })
  return await Promise.race([pending, aborted])
}

class AsyncEventQueue {
  private readonly frames: HostEventFrame[] = []
  private wake: (() => void) | undefined
  private failure: unknown
  private closed = false

  push(frame: HostEventFrame): void {
    if (this.closed || this.failure !== undefined) return
    this.frames.push(frame)
    this.wake?.()
  }

  fail(error: unknown): void {
    if (this.closed || this.failure !== undefined) return
    this.failure = error
    this.wake?.()
  }

  end(): void {
    if (this.closed) return
    this.closed = true
    this.wake?.()
  }

  async *iterate(signal: AbortSignal): AsyncGenerator<HostEventFrame> {
    const onAbort = (): void => { this.wake?.() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (true) {
        while (this.frames.length > 0) yield this.frames.shift() as HostEventFrame
        if (this.failure !== undefined) throw this.failure
        if (this.closed || signal.aborted) return
        await new Promise<void>((resolve) => { this.wake = resolve })
        this.wake = undefined
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

function isMissingModelsCatalogEndpoint(error: unknown): boolean {
  if (!isRecord(error)) return false
  return error.code === 'gateway/invocation-unavailable'
    && typeof error.message === 'string'
    && error.message.includes('no active Remote method exports this endpoint')
}

function invokeTarget(call: HostRpcCall): InvokeTarget | { readonly error: HostRpcFailure } {
  // No-argument Host methods are whitelisted before the record check so an
  // absent payload is legal; a present one must still be an object.
  if (call.method === 'session.modelCatalog') {
    if (call.payload !== undefined && !isRecord(call.payload)) {
      return { error: badRequestFailure('session.modelCatalog payload must be an object') }
    }
    return { namespace: 'models', method: 'catalog', args: {} }
  }
  if (!isRecord(call.payload)) return { error: badRequestFailure(`${call.method} payload must be an object`) }
  switch (call.method) {
    case 'session.list':
      return { namespace: 'session', method: 'list', args: { _request: call.payload } }
    case 'session.create':
    case 'session.selectModel':
    case 'session.attachment':
    case 'session.state':
    case 'session.cancel':
    case 'session.updateQueue':
    case 'workspace.create':
    case 'workspace.unarchiveSession':
    case 'workspace.archiveSession': {
      const [namespace, method] = call.method.split('.') as [string, string]
      return { namespace, method, args: { request: call.payload } }
    }
    case 'session.prompt':
      return {
        namespace: 'session',
        method: 'prompt',
        args: { request: { requestId: call.rpcId, ...call.payload } },
      }
    case 'settings.describe':
      return { namespace: 'settings', method: 'describe', args: {} }
    case 'settings.mutate':
      return { namespace: 'settings', method: 'mutate', args: call.payload }
    case 'credentials.describe':
      return {
        namespace: 'credentials',
        method: 'describe',
        args: call.payload,
        adapt: value => ({ credentials: value }),
      }
    case 'credentials.set':
    case 'credentials.unset': {
      const method = call.method.slice('credentials.'.length)
      return { namespace: 'credentials', method, args: call.payload, adapt: () => ({}) }
    }
    case 'llm.discoverModels': {
      const { settingsNs, ...request } = call.payload
      if (typeof settingsNs !== 'string' || settingsNs.length === 0) {
        return { error: badRequestFailure('llm.discoverModels requires settingsNs') }
      }
      return {
        namespace: 'llm',
        method: 'discoverModels',
        args: { settingsNs, request },
        adapt: value => ({ models: value }),
      }
    }
    default:
      return {
        error: {
          code: 'not-found',
          message: `browser bridge Host method ${JSON.stringify(call.method)} is unavailable`,
          details: {},
        },
      }
  }
}

async function oneShotSessionSnapshot(
  gateway: LegacyGateway,
  sessionId: string,
  outerSignal: AbortSignal,
  maxMessages?: number,
): Promise<SessionSnapshot> {
  const controller = new AbortController()
  const signal = AbortSignal.any([outerSignal, controller.signal])
  const source = await gateway.wireStream.open(
    'session/follow',
    {
      args: {
        request: {
          address: { kind: 'session', sessionId },
          activate: false,
          assistantStream: true,
          ...(maxMessages === undefined ? {} : { maxMessages }),
        },
      },
    },
    signal,
  )
  const iterator = source[Symbol.asyncIterator]()
  try {
    const first = await iterator.next()
    if (first.done || !isSessionSnapshot(first.value)) {
      throw new TypeError('session/follow did not begin with a snapshot')
    }
    return {
      cursor: first.value.cursor,
      records: first.value.records,
      hasMore: first.value.hasMore,
      ...(first.value.projections === undefined ? {} : { projections: first.value.projections }),
      ...(first.value.assistantStream === undefined ? {} : { assistantStream: first.value.assistantStream }),
    }
  } finally {
    controller.abort(new Error('Session snapshot received'))
    await iterator.return?.()
  }
}

function historyValue(snapshot: SessionSnapshot): Record<string, unknown> {
  return {
    // V3 records remain durable events with embedded Assistant streams. Keep
    // the legacy chunk-row decoder for older logs/Hosts, without assigning
    // synthetic durable seqs to the new process-local assistant stream.
    events: snapshot.records.flatMap(historyRecordEvents).map(event => ({ event })),
    hasMore: snapshot.hasMore,
    ...(snapshot.projections === undefined ? {} : { projections: snapshot.projections }),
    ...(snapshot.assistantStream === undefined ? {} : { assistantStream: snapshot.assistantStream }),
    ...(snapshot.snapshotId === undefined ? {} : { snapshotId: snapshot.snapshotId }),
  }
}

function historyPageValue(page: unknown): Record<string, unknown> {
  if (!isRecord(page) || !Array.isArray(page.records) || typeof page.hasMore !== 'boolean') {
    throw new TypeError('session/events returned an invalid history page')
  }
  return historyValue({
    cursor: -1,
    records: page.records,
    hasMore: page.hasMore,
    ...(page.projections === undefined ? {} : { projections: page.projections }),
  })
}

function optionalNonNegativeInteger(
  payload: unknown,
  key: string,
): number | undefined {
  if (!isRecord(payload) || !(key in payload) || payload[key] === undefined) return undefined
  const value = payload[key]
  if (!Number.isSafeInteger(value) || (value as number) < 0 || Object.is(value, -0)) {
    throw new TypeError(`${key} must be a non-negative safe integer`)
  }
  return value as number
}

function optionalPositiveInteger(
  payload: unknown,
  key: string,
): number | undefined {
  if (!isRecord(payload) || !(key in payload) || payload[key] === undefined) return undefined
  const value = payload[key]
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new TypeError(`${key} must be a positive safe integer`)
  }
  return value as number
}

function historyRecordEvents(record: unknown): Record<string, unknown>[] {
  if (!isRecord(record)
    || (record.type !== 'event' && record.type !== 'chunks')
    || !isRecord(record.event)) {
    throw new TypeError('session history carried an invalid record')
  }
  const event = record.event
  if (!isChunkRowEvent(event)) {
    if (record.type === 'chunks') {
      throw new TypeError('session history chunks record carried a non-chunk event')
    }
    return [event]
  }

  const data = event.data
  const members = event.type === 'chunkrow/tool-call-chunks' ? data.args : data.texts
  const deltas = data.dt
  if (!Array.isArray(members) || members.length === 0 || members.some(member => typeof member !== 'string')
    || !Array.isArray(deltas) || deltas.length !== members.length - 1
    || deltas.some(delta => !Number.isSafeInteger(delta))) {
    throw new TypeError(`${event.type} carried an invalid compact run`)
  }
  if (members.length - 1 > Number.MAX_SAFE_INTEGER - event.seq) {
    throw new TypeError(`${event.type} sequence range is unsafe`)
  }

  const events: Record<string, unknown>[] = []
  let time = event.time
  for (let index = 0; index < members.length; index += 1) {
    if (index > 0) time += deltas[index - 1] as number
    if (!Number.isSafeInteger(time)) throw new TypeError(`${event.type} timestamp range is unsafe`)
    const chunk = compactChunk(event.type, data, members[index] as string)
    events.push({
      type: 'assistant/chunk',
      seq: event.seq + index,
      time,
      data: { turn: data.turn, step: data.step, chunk },
    })
  }
  return events
}

type ChunkRowEvent = {
  readonly type: 'chunkrow/text-chunks' | 'chunkrow/reasoning-chunks' | 'chunkrow/tool-call-chunks'
  readonly seq: number
  readonly time: number
  readonly data: Record<string, unknown> & {
    readonly turn: number
    readonly step: number
    readonly index: number
    readonly dt: readonly unknown[]
    readonly texts?: readonly unknown[]
    readonly args?: readonly unknown[]
  }
}

function isChunkRowEvent(event: Record<string, unknown>): event is ChunkRowEvent {
  if (event.type !== 'chunkrow/text-chunks'
    && event.type !== 'chunkrow/reasoning-chunks'
    && event.type !== 'chunkrow/tool-call-chunks') return false
  if (!Number.isSafeInteger(event.seq) || (event.seq as number) < 0 || !Number.isSafeInteger(event.time)
    || !isRecord(event.data)) {
    throw new TypeError(`${String(event.type)} carried an invalid compact envelope`)
  }
  const data = event.data
  if (typeof data.turn !== 'number' || typeof data.step !== 'number' || typeof data.index !== 'number') {
    throw new TypeError(`${String(event.type)} carried invalid compact coordinates`)
  }
  if (event.type === 'chunkrow/tool-call-chunks'
    && (typeof data.id !== 'string' || (data.name !== undefined && typeof data.name !== 'string'))) {
    throw new TypeError(`${event.type} carried an invalid tool identity`)
  }
  return true
}

function compactChunk(
  type: ChunkRowEvent['type'],
  data: ChunkRowEvent['data'],
  member: string,
): Record<string, unknown> {
  if (type === 'chunkrow/text-chunks') {
    return { type: 'text-delta', index: data.index, text: member }
  }
  if (type === 'chunkrow/reasoning-chunks') {
    return { type: 'reasoning-delta', index: data.index, text: member }
  }
  return {
    type: 'tool-call-delta',
    index: data.index,
    id: data.id,
    ...(data.name === undefined ? {} : { name: data.name }),
    argumentsDelta: member,
  }
}

function respondOutcome(result: RespondResult): RemoteEventOutcome {
  if (result.ok) {
    const value = isRecord(result.value) && isRecord(result.value.answer)
      ? result.value.answer
      : result.value
    return value === undefined ? { kind: 'result' } : { kind: 'result', value }
  }
  return {
    kind: 'rejected',
    error: {
      name: 'Error',
      message: result.error.message,
      code: result.error.code,
      details: result.error.details,
    },
  }
}

function sessionIdOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined
  return typeof payload.sessionId === 'string' && payload.sessionId.length > 0
    ? payload.sessionId
    : undefined
}

function badRequest(message: string): HostRpcResult {
  return { ok: false, error: badRequestFailure(message) }
}

function badRequestFailure(message: string): HostRpcFailure {
  return { code: 'bad-request', message, details: {} }
}

function isWorkspaceBaseline(value: unknown): value is {
  readonly type: 'baseline'
  readonly value: Record<string, unknown>
} {
  return isRecord(value) && value.type === 'baseline' && isRecord(value.value)
}

function isSessionSnapshot(value: unknown): value is {
  readonly type: 'snapshot'
  readonly cursor: number
  readonly records: readonly unknown[]
  readonly hasMore: boolean
  readonly projections?: unknown
  readonly assistantStream?: unknown
} {
  return isRecord(value)
    && value.type === 'snapshot'
    && Number.isSafeInteger(value.cursor)
    && (value.cursor as number) >= -1
    && (value.cursor as number) !== Number.MAX_SAFE_INTEGER
    && Array.isArray(value.records)
    && typeof value.hasMore === 'boolean'
}

function isSessionEventEntry(value: unknown): value is {
  readonly type: 'event'
  readonly event: Record<string, unknown>
} {
  return isRecord(value) && value.type === 'event' && isRecord(value.event)
}

/** One selectable permission preset as the Host advertises it. */
export interface PermissionCatalogOption {
  readonly value: string
  readonly name: string
  readonly description?: string
}

/** Process-level permission preset directory. */
export interface PermissionCatalog {
  readonly options: readonly PermissionCatalogOption[]
  readonly defaultOptions: readonly PermissionCatalogOption[]
  readonly defaultPreset: string
}

/** Host command line that switches one Session's permission preset. */
export function permissionSwitchLine(preset: string): string {
  return `/permission ${preset}`
}

/**
 * Host command syntax: byte 0 is `/`, then a lowercase name, then end of input
 * or whitespace. Anything else stays a prompt.
 */
export function isCommandLine(line: string): boolean {
  return /^\/[a-z0-9_-]+(?:[ \t]|$)/u.test(line)
}

function adaptPermissionCatalog(value: unknown): PermissionCatalog {
  if (!isRecord(value)) throw new TypeError('permissionPresets.catalog returned an invalid directory')
  const options = adaptPermissionOptions(value.options, 'permissionPresets.catalog options')
  const defaultOptions = adaptPermissionOptions(value.defaultOptions, 'permissionPresets.catalog defaultOptions')
  const defaultPreset = typeof value.defaultPreset === 'string' ? value.defaultPreset.trim() : ''
  if (defaultPreset === '') throw new TypeError('permissionPresets.catalog returned no default preset')
  return { options, defaultOptions, defaultPreset }
}

function adaptPermissionOptions(value: unknown, label: string): PermissionCatalogOption[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} are not an array`)
  return value.map((entry) => {
    if (!isRecord(entry)) throw new TypeError(`${label} carried an invalid entry`)
    const preset = typeof entry.value === 'string' ? entry.value.trim() : ''
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (preset === '' || name === '') throw new TypeError(`${label} carried an invalid entry`)
    return {
      value: preset,
      name,
      ...(typeof entry.description === 'string' && entry.description !== ''
        ? { description: entry.description }
        : {}),
    }
  })
}

/** Read `permissions.currentValue` out of one Session projection payload. */
function currentPermissionOf(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const current = typeof value.currentValue === 'string' ? value.currentValue.trim() : ''
  return current === '' ? undefined : current
}

/** Map the Host command directory into the panel's discovery shape. */
function adaptCommandList(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) throw new TypeError('commands/list returned an invalid directory')
  return value.map((entry) => {
    if (!isRecord(entry)) throw new TypeError('commands/list carried an invalid entry')
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (name === '') throw new TypeError('commands/list carried an unnamed command')
    const input = isRecord(entry.input) ? entry.input : undefined
    const hint = typeof input?.hint === 'string' ? input.hint : undefined
    return {
      name,
      description: typeof entry.description === 'string' ? entry.description : '',
      ...(hint === undefined ? {} : { hint }),
      ...(typeof entry.definitionId === 'string' ? { definitionId: entry.definitionId } : {}),
    }
  })
}

/** Settle the Host command execution envelope; undefined means "unknown command". */
function adaptCommandExecution(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || typeof value.commandId !== 'string') return undefined
  const result = value.result
  if (!isRecord(result) || (result.kind !== 'success' && result.kind !== 'error')) {
    throw new TypeError('commands/execute returned an invalid result')
  }
  const text = typeof result.text === 'string' ? result.text : undefined
  return {
    commandId: value.commandId,
    result: {
      kind: result.kind,
      ...(text === undefined ? {} : { text }),
      ...(Number.isSafeInteger(result.sourceEventSeq) ? { sourceEventSeq: result.sourceEventSeq } : {}),
    },
  }
}

/** Map the Host skill directory into the panel's discovery shape. */
function adaptSkillList(value: unknown): Array<Record<string, unknown>> {
  const raw = isRecord(value) ? value.skills : undefined
  if (!Array.isArray(raw)) throw new TypeError('skills/list returned an invalid directory')
  return raw.map((entry) => {
    if (!isRecord(entry)) throw new TypeError('skills/list carried an invalid entry')
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (name === '') throw new TypeError('skills/list carried an unnamed skill')
    return {
      name,
      description: typeof entry.description === 'string' ? entry.description : '',
      ...(typeof entry.whenToUse === 'string' ? { whenToUse: entry.whenToUse } : {}),
      modelInvocable: entry.modelInvocable === true,
      ...(typeof entry.path === 'string' ? { path: entry.path } : {}),
    }
  })
}

function isRemoteEventReady(value: unknown): value is {
  readonly type: 'ready'
  readonly clientId: string
} {
  return isRecord(value) && value.type === 'ready'
    && typeof value.clientId === 'string' && value.clientId.length > 0
}
