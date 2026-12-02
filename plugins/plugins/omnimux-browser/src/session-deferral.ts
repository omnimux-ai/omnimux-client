/**
 * Defer real session creation until the first prompt.
 *
 * The panel calls `session.create` as soon as it connects, but a session that
 * is opened and never used should leave zero trace in the store/GUI. This
 * wrapper answers `session.create` with a provisional id (minted locally,
 * nothing persisted), serves `session.history` for provisional ids as empty,
 * and materializes the real session — same id, original create payload — on
 * the first `session.prompt` for that id. Abandoned provisional ids are
 * pruned after {@link PROVISIONAL_TTL_MS}.
 *
 * Materialization is also exposed on demand, because `session.prompt` is no
 * longer the only Host call that needs a persisted session: pinning a
 * text-generation model requires a live Agent for that session.
 *
 * @module @yuxianglin/dsh-bridge-browser/src/session-deferral
 */

import type { ImageAttachmentLimits } from '@deepseek-ai/dsh-attachment'
import type { BrowserHostApi, HostRpcCall, HostRpcResult } from './host-api.ts'
import { isRecord } from './host-api.ts'

/** Provisional entries older than this are dropped on the next create. */
const PROVISIONAL_TTL_MS = 30 * 60_000

interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

/** One skill entry surfaced before a deferred Session exists on Host. */
export interface ProvisionalSkillEntry {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly modelInvocable: boolean
  readonly path?: string
}

/** Optional Host-backed catalog hooks for provisional Sessions. */
export interface SessionDeferralOptions {
  readonly listProvisionalSkills?: (
    createPayload: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<readonly ProvisionalSkillEntry[]>
}

interface ProvisionalEntry {
  /** The original create payload, replayed at materialization (keeps cwd/workspaceId). */
  payload: Record<string, unknown>
  createdAt: number
  /** Keep failed model selections retryable after the Host Session was created. */
  materialized?: boolean
  /** Composer switch chosen before the session exists on the Host. */
  selection?: ModelSelection
  /** Composer permission preset chosen before the session exists on the Host. */
  permissionPreset?: string
}

/** On-demand materialization seam for sessions this wrapper minted provisionally. */
export interface SessionDeferral {
  /** Wrapped API: provisional creates, synthetic history, materialize-on-prompt. */
  readonly api: BrowserHostApi
  /** Whether `sessionId` is a provisional id minted by this wrapper. */
  isProvisional(sessionId: string): boolean
  /**
   * Materialize one provisional session by replaying its stored create payload,
   * so a Host RPC that needs a persisted session (e.g. `session.selectModel`)
   * can address it. A no-op for ids this wrapper never minted; concurrent
   * callers share one admission.
   * @param sessionId - id the panel is about to address.
   * @throws when the create replay fails, so the caller can surface the cause.
   */
  materialize(sessionId: string): Promise<void>
}

/**
 * Wrap the gateway sessions API so `session.create` returns a provisional id
 * without creating anything, and expose the on-demand materialization seam.
 *
 * @param api - Gateway API implementation.
 * @param enabled - Whether deferral is active; false means real creates already
 *   ran, so there is nothing to materialize and no wrapper to return.
 * @param imageLimits - actual host image capability, used for the synthetic
 *   empty history before the deferred Session exists.
 * @returns the wrapper, or `undefined` when deferral is disabled.
 */
export function createSessionDeferral(
  api: BrowserHostApi,
  enabled: boolean,
  imageLimits?: ImageAttachmentLimits,
  options?: SessionDeferralOptions,
): SessionDeferral | undefined {
  if (!enabled) return undefined

  const provisional = new Map<string, ProvisionalEntry>()
  const materializing = new Map<string, Promise<HostRpcResult>>()

  const prune = (): void => {
    const cutoff = Date.now() - PROVISIONAL_TTL_MS
    for (const [id, entry] of provisional) {
      if (entry.createdAt < cutoff && !entry.materialized && !materializing.has(id)) provisional.delete(id)
    }
  }

  const mintedId = (payload: Record<string, unknown>): string =>
    typeof payload.sessionId === 'string' ? payload.sessionId : `session-${crypto.randomUUID()}`

  const waitMaterializing = async (sessionId: string): Promise<void> => {
    while (true) {
      const inflight = materializing.get(sessionId)
      if (inflight === undefined) return
      await inflight.catch(() => undefined)
    }
  }

  const readPermissionCatalog = async (
    signal: AbortSignal,
  ): Promise<{ ok: true; value: ParsedPermissionCatalog } | Extract<HostRpcResult, { ok: false }>> => {
    const catalogRes = await api.call({
      rpcId: crypto.randomUUID(),
      method: 'permission.catalog',
      payload: {},
      signal,
    })
    if (!catalogRes.ok) return catalogRes
    const catalog = permissionCatalogOf(catalogRes.value)
    if (catalog === undefined) {
      return {
        ok: false,
        error: { code: 'internal', message: 'permission.catalog returned an invalid directory', details: {} },
      }
    }
    return { ok: true, value: catalog }
  }

  /**
   * Replay one provisional create and any pending model/permission selections.
   * Concurrent callers share a single admission, so a pin and the prompt that
   * follows it cannot create the session twice.
   */
  const materializeEntry = (
    sessionId: string,
    entry: ProvisionalEntry,
    signal: AbortSignal,
  ): Promise<HostRpcResult> => {
    const existing = materializing.get(sessionId)
    if (existing !== undefined) return existing
    const pending = (async (): Promise<HostRpcResult> => {
      if (!entry.materialized) {
        const created = await api.call({
          rpcId: crypto.randomUUID(),
          method: 'session.create',
          payload: { ...entry.payload, sessionId },
          signal,
        })
        if (!created.ok) return created
        entry.materialized = true
      }
      while (entry.selection !== undefined) {
        const selection = entry.selection
        const selected = await api.call({
          rpcId: crypto.randomUUID(),
          method: 'session.selectModel',
          payload: { sessionId, ...selection },
          signal,
        })
        if (!selected.ok) return selected
        if (entry.selection === selection) delete entry.selection
      }
      while (entry.permissionPreset !== undefined) {
        const preset = entry.permissionPreset
        const switched = await api.call({
          rpcId: crypto.randomUUID(),
          method: 'session.setPermission',
          payload: { sessionId, preset },
          signal,
        })
        if (!switched.ok) return switched
        const errText = permissionErrorText(switched.value)
        if (errText !== undefined) {
          return {
            ok: false,
            error: { code: 'bad-request', message: errText, details: {} },
          }
        }
        if (entry.permissionPreset === preset) delete entry.permissionPreset
      }
      provisional.delete(sessionId)
      return { ok: true, value: { sessionId } }
    })()
    materializing.set(sessionId, pending)
    void pending.then(
      () => { materializing.delete(sessionId) },
      () => { materializing.delete(sessionId) },
    )
    return pending
  }

  const materialize = async (sessionId: string): Promise<void> => {
    const entry = provisional.get(sessionId)
    if (entry === undefined) return
    const created = await materializeEntry(sessionId, entry, new AbortController().signal)
    if (!created.ok) {
      throw new Error(`browser bridge: could not materialize session ${sessionId}: ${created.error.message}`)
    }
  }

  const wrapped: BrowserHostApi = {
    async call(call: HostRpcCall): Promise<HostRpcResult> {
      if (call.method === 'session.create') {
        if (!isRecord(call.payload)) {
          return { ok: false, error: { code: 'bad-request', message: 'session.create payload must be an object', details: {} } }
        }
        prune()
        const sessionId = mintedId(call.payload)
        provisional.set(sessionId, { payload: { ...call.payload }, createdAt: Date.now() })
        return { ok: true, value: { sessionId } }
      }
      if (call.method === 'session.history') {
        const sessionId = sessionIdOf(call.payload)
        const entry = sessionId === undefined ? undefined : provisional.get(sessionId)
        if (sessionId === undefined || entry === undefined || entry.materialized) return api.call(call)
        return {
          ok: true,
          value: {
            provisional: true,
            events: [],
            hasMore: false,
            ...(imageLimits === undefined
              ? {}
              : { projections: { asOfSeq: -1, values: { imageLimits } } }),
          },
        }
      }
      if (call.method === 'session.selectModel') {
        const sessionId = sessionIdOf(call.payload)
        if (sessionId === undefined || !provisional.has(sessionId)) return api.call(call)
        const entry = provisional.get(sessionId)!
        const selected = selectionOf(call.payload)
        if (selected === undefined) {
          return {
            ok: false,
            error: {
              code: 'bad-request',
              message: 'session.selectModel requires provider and model',
              details: {},
            },
          }
        }
        entry.selection = selected
        return { ok: true, value: { selected: { ...selected } } }
      }
      if (call.method === 'session.permissions') {
        const sessionId = sessionIdOf(call.payload)
        if (sessionId === undefined) return api.call(call)
        await waitMaterializing(sessionId)
        const entry = provisional.get(sessionId)
        if (entry === undefined || entry.materialized) return api.call(call)
        const catalog = await readPermissionCatalog(call.signal)
        if (!catalog.ok) return catalog
        await waitMaterializing(sessionId)
        const latest = provisional.get(sessionId)
        if (latest !== entry || entry.materialized) return api.call(call)
        return {
          ok: true,
          value: {
            current: entry.permissionPreset ?? catalog.value.defaultPreset,
            routable: true,
            provisional: true,
            options: catalog.value.options,
            defaultOptions: catalog.value.defaultOptions,
            defaultPreset: catalog.value.defaultPreset,
          },
        }
      }
      if (call.method === 'session.setPermission') {
        const sessionId = sessionIdOf(call.payload)
        if (sessionId === undefined) return api.call(call)
        const forwardMaterializedPermission = async (targetEntry?: ProvisionalEntry): Promise<HostRpcResult> => {
          const res = await api.call(call)
          if (res.ok && targetEntry !== undefined && permissionErrorText(res.value) === undefined) {
            delete targetEntry.permissionPreset
          }
          return res
        }
        await waitMaterializing(sessionId)
        const entry = provisional.get(sessionId)
        if (entry === undefined) return api.call(call)
        if (entry.materialized) return forwardMaterializedPermission(entry)
        const preset = isRecord(call.payload) && typeof call.payload.preset === 'string'
          ? call.payload.preset.trim()
          : ''
        if (preset === '') {
          return {
            ok: false,
            error: { code: 'bad-request', message: 'session.setPermission requires a preset', details: {} },
          }
        }
        const catalog = await readPermissionCatalog(call.signal)
        if (!catalog.ok) return catalog
        await waitMaterializing(sessionId)
        const latest = provisional.get(sessionId)
        if (latest !== entry) return forwardMaterializedPermission()
        if (entry.materialized) return forwardMaterializedPermission(entry)
        if (!catalog.value.options.some((option) => option.value === preset)) {
          return {
            ok: false,
            error: { code: 'bad-request', message: `unknown permission preset ${JSON.stringify(preset)}`, details: {} },
          }
        }
        entry.permissionPreset = preset
        return {
          ok: true,
          value: { preset, commandId: 'provisional', result: { kind: 'success', text: '' } },
        }
      }
      if (call.method === 'commands.list') {
        const sessionId = sessionIdOf(call.payload)
        const entry = sessionId === undefined ? undefined : provisional.get(sessionId)
        if (sessionId === undefined || entry === undefined || entry.materialized) return api.call(call)
        return { ok: true, value: { commands: [], provisional: true } }
      }
      if (call.method === 'skills.list') {
        const sessionId = sessionIdOf(call.payload)
        const entry = sessionId === undefined ? undefined : provisional.get(sessionId)
        if (sessionId === undefined || entry === undefined || entry.materialized) return api.call(call)
        if (options?.listProvisionalSkills === undefined) {
          return { ok: true, value: { skills: [], provisional: true } }
        }
        try {
          const skills = await options.listProvisionalSkills(entry.payload, call.signal)
          return { ok: true, value: { skills: [...skills], provisional: false } }
        } catch (error: unknown) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: error instanceof Error ? error.message : String(error),
              details: {},
            },
          }
        }
      }
      if (call.method !== 'session.prompt') return api.call(call)
      const sessionId = sessionIdOf(call.payload)
      if (sessionId === undefined) return api.call(call)
      const entry = provisional.get(sessionId)
      if (entry === undefined) return api.call(call)
      if (!entry.materialized && isRecord(call.payload) && Array.isArray(call.payload.content) && call.payload.content.length === 0) {
        return {
          ok: false,
          error: { code: 'provisional-session', message: 'this session has no generation to continue', details: {} },
        }
      }
      // The prompt path and the on-demand seam share one replay.
      const created = await materializeEntry(sessionId, entry, call.signal)
      if (!created.ok) return created
      return api.call(call)
    },
    events: signal => api.events(signal),
    respond: (rpcId, result, signal) => api.respond(rpcId, result, signal),
  }

  return {
    api: wrapped,
    isProvisional: sessionId => provisional.has(sessionId),
    materialize,
  }
}

/**
 * Wrap the gateway sessions API so `session.create` returns a provisional id
 * without creating anything; the real session materializes on the first
 * `session.prompt` for that id.
 *
 * @param api - Gateway API implementation.
 * @param enabled - Whether deferral is active; false returns the API untouched.
 * @param imageLimits - actual host image capability, used for the synthetic
 *   empty history before the deferred Session exists.
 * @returns the original API when disabled, otherwise the wrapped API.
 */
export function withSessionDeferral(
  api: BrowserHostApi,
  enabled: boolean,
  imageLimits?: ImageAttachmentLimits,
  options?: SessionDeferralOptions,
): BrowserHostApi {
  return createSessionDeferral(api, enabled, imageLimits, options)?.api ?? api
}

interface ParsedPermissionCatalog {
  options: Array<{ value: string; name: string; description?: string }>
  defaultOptions: Array<{ value: string; name: string; description?: string }>
  defaultPreset: string
}

function permissionErrorText(value: unknown): string | undefined {
  if (!isRecord(value) || !isRecord(value.result) || value.result.kind !== 'error') return undefined
  return typeof value.result.text === 'string' && value.result.text.trim() !== ''
    ? value.result.text.trim()
    : 'permission preset could not be applied'
}

function permissionCatalogOf(value: unknown): ParsedPermissionCatalog | undefined {
  if (!isRecord(value) || !Array.isArray(value.options) || !Array.isArray(value.defaultOptions)) return undefined
  const defaultPreset = typeof value.defaultPreset === 'string' ? value.defaultPreset.trim() : ''
  if (defaultPreset === '') return undefined
  const parseOpts = (raw: unknown[]) => {
    const out: Array<{ value: string; name: string; description?: string }> = []
    for (const item of raw) {
      if (!isRecord(item)) return undefined
      const preset = typeof item.value === 'string' ? item.value.trim() : ''
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      if (preset === '' || name === '') return undefined
      out.push({
        value: preset,
        name,
        ...(typeof item.description === 'string' && item.description !== '' ? { description: item.description } : {}),
      })
    }
    return out
  }
  const options = parseOpts(value.options)
  const defaultOptions = parseOpts(value.defaultOptions)
  if (options === undefined || defaultOptions === undefined) return undefined
  return { options, defaultOptions, defaultPreset }
}

function sessionIdOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined
  return typeof payload.sessionId === 'string' ? payload.sessionId : undefined
}

function selectionOf(payload: unknown): ModelSelection | undefined {
  if (!isRecord(payload)) return undefined
  const provider = typeof payload.provider === 'string' ? payload.provider.trim() : ''
  const model = typeof payload.model === 'string' ? payload.model.trim() : ''
  if (provider === '' || model === '') return undefined
  const reasoningEffort = typeof payload.reasoningEffort === 'string' && payload.reasoningEffort.trim() !== ''
    ? payload.reasoningEffort.trim()
    : undefined
  return {
    provider,
    model,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  }
}
