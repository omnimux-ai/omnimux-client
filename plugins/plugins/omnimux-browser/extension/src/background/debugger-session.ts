/**
 * Chrome debugger (CDP) session for one controlled tab.
 * One attachment per tab; every command is bounded by a timeout and settles
 * on detach so a tool call never hangs on a closed or navigated page.
 *
 * @module
 */

export type DevToolsErrorCode =
  | 'devtools-unavailable'
  | 'devtools-conflict'
  | 'devtools-detached'
  | 'devtools-timeout'
  | 'devtools-command-failed'

export class DevToolsError extends Error {
  constructor(
    readonly code: DevToolsErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'DevToolsError'
  }
}

export type SendCommand = (
  target: { tabId: number; sessionId?: string },
  method: string,
  params?: Record<string, unknown>,
) => Promise<unknown>

export interface FrameExecutionContext {
  frameId: string
  uniqueId: string
  client: CdpClient
}

export interface CdpClient {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  executionContexts?(): Promise<readonly FrameExecutionContext[]>
}

export interface DebuggerApi {
  attach(target: { tabId: number }, version: string): Promise<void>
  detach(target: { tabId: number }): Promise<void>
  sendCommand: SendCommand
  onEvent: {
    addListener(listener: (source: { tabId?: number; sessionId?: string }, method: string, params?: unknown) => void): void
    removeListener(listener: (source: { tabId?: number; sessionId?: string }, method: string, params?: unknown) => void): void
  }
  onDetach: {
    addListener(listener: (source: { tabId?: number }, reason: string) => void): void
    removeListener(listener: (source: { tabId?: number }, reason: string) => void): void
  }
}

const CDP_VERSION = '1.3'
const DEFAULT_COMMAND_TIMEOUT_MS = 10_000
const NETWORK_BUFFERS = { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000, maxPostDataSize: 1_000_000 }

export type CdpDomain = 'DOM' | 'CSS' | 'Runtime' | 'Network'
export const DEVTOOLS_DOMAINS: readonly CdpDomain[] = ['DOM', 'CSS', 'Runtime', 'Network']

export interface DevToolsSessionListeners {
  onCdpEvent?(method: string, params: unknown): void
  onDetached?(reason: string): void
}

interface PendingCommand {
  settle(error?: DevToolsError, value?: unknown): void
  timer: ReturnType<typeof setTimeout>
}

export function debuggerApi(): DebuggerApi | undefined {
  const candidate = (globalThis as { chrome?: { debugger?: unknown } }).chrome?.debugger as DebuggerApi | undefined
  if (candidate === undefined) return undefined
  return typeof candidate.attach === 'function' && typeof candidate.sendCommand === 'function' ? candidate : undefined
}

export function devToolsSupported(): boolean {
  return debuggerApi() !== undefined
}

export class DebuggerSession implements CdpClient {
  private pending = new Set<PendingCommand>()
  private attached = false
  private paused = false
  private disposeEvents: (() => void) | undefined
  private enabled: CdpDomain[] = []
  private frameContexts = new Map<string, FrameExecutionContext>()
  private childSessions = new Map<string, Promise<void>>()
  private autoAttach: Promise<void> | undefined

  constructor(
    readonly tabId: number,
    private readonly api: DebuggerApi,
    private readonly listeners: DevToolsSessionListeners = {},
    private readonly commandTimeoutMs: number = DEFAULT_COMMAND_TIMEOUT_MS,
  ) {}

  get isAttached(): boolean {
    return this.attached
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  async attach(domains: readonly CdpDomain[] = DEVTOOLS_DOMAINS): Promise<void> {
    if (this.attached) {
      await this.enableDomains(domains)
      return
    }
    try {
      await this.api.attach({ tabId: this.tabId }, CDP_VERSION)
    } catch (error: unknown) {
      throw mapAttachFailure(error)
    }
    this.attached = true
    this.paused = false
    this.bindEvents()
    this.enabled = []
    try {
      await this.enableDomains(domains)
    } catch (error: unknown) {
      await this.detach()
      throw error
    }
  }

  async enableDomains(domains: readonly CdpDomain[]): Promise<void> {
    for (const domain of domains) {
      if (this.enabled.includes(domain)) continue
      if (domain === 'Network') await this.send('Network.enable', NETWORK_BUFFERS)
      else await this.send(`${domain}.enable`, {})
      this.enabled.push(domain)
    }
  }

  get domains(): readonly string[] {
    return [...this.enabled]
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return this.sendToSession(undefined, method, params)
  }

  async executionContexts(): Promise<readonly FrameExecutionContext[]> {
    await this.enableDomains(['Runtime'])
    this.autoAttach ??= this.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: 'iframe', exclude: false }],
    }).then(() => undefined)
    await this.autoAttach
    let count = -1
    while (count !== this.childSessions.size) {
      count = this.childSessions.size
      await Promise.all(this.childSessions.values())
    }
    return [...this.frameContexts.values()]
  }

  private sendToSession(
    sessionId: string | undefined,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    if (!this.attached || this.paused) {
      return Promise.reject(new DevToolsError('devtools-detached', 'The developer-tools session is not attached to the page.'))
    }
    return new Promise<unknown>((resolve, reject) => {
      let settled = false
      const settle = (error?: DevToolsError, value?: unknown): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.pending.delete(entry)
        if (error === undefined) resolve(value)
        else reject(error)
      }
      const timer = setTimeout(() => {
        settle(new DevToolsError(
          'devtools-timeout',
          `Developer-tools command ${method} did not answer within ${this.commandTimeoutMs}ms.`,
        ))
      }, this.commandTimeoutMs)
      const entry: PendingCommand = { settle, timer }
      this.pending.add(entry)
      let invocation: Promise<unknown>
      try {
        invocation = this.api.sendCommand(
          { tabId: this.tabId, ...(sessionId === undefined ? {} : { sessionId }) },
          method,
          params,
        ) as Promise<unknown>
      } catch (error: unknown) {
        settle(toDevToolsError(error, method))
        return
      }
      if (invocation === undefined || typeof invocation.then !== 'function') {
        settle(new DevToolsError('devtools-command-failed', `Developer-tools command ${method} could not be dispatched.`))
        return
      }
      invocation.then(
        (value) => { settle(undefined, value) },
        (error: unknown) => { settle(toDevToolsError(error, method)) },
      )
    })
  }

  async detach(): Promise<void> {
    if (!this.attached) return
    this.attached = false
    this.releasePending('The developer-tools session detached from the page.')
    this.releaseEvents()
    try {
      await this.api.detach({ tabId: this.tabId })
    } catch {
      // Already detached (tab closed or reclaimed by browser).
    }
  }

  private releasePending(reason: string): void {
    const failure = new DevToolsError('devtools-detached', reason)
    for (const entry of [...this.pending]) entry.settle(failure)
  }

  private bindEvents(): void {
    const onEvent = (source: { tabId?: number; sessionId?: string }, method: string, params?: unknown): void => {
      if (source.tabId !== this.tabId) return
      const prefix = `${source.sessionId ?? ''}:`
      if (method === 'Runtime.executionContextCreated') {
        const context = (params as {
          context: { id: number; uniqueId: string; auxData?: { frameId?: string; isDefault?: boolean } }
        }).context
        if (context.auxData?.isDefault && context.auxData.frameId !== undefined) {
          this.frameContexts.set(`${prefix}${context.id}`, {
            frameId: context.auxData.frameId,
            uniqueId: context.uniqueId,
            client: { send: (name, args) => this.sendToSession(source.sessionId, name, args) },
          })
        }
      } else if (method === 'Runtime.executionContextDestroyed') {
        this.frameContexts.delete(`${prefix}${(params as { executionContextId: number }).executionContextId}`)
      } else if (method === 'Runtime.executionContextsCleared') {
        for (const key of this.frameContexts.keys()) {
          if (key.startsWith(prefix)) this.frameContexts.delete(key)
        }
      } else if (method === 'Target.attachedToTarget') {
        const { sessionId } = params as { sessionId: string }
        const ready = this.sendToSession(sessionId, 'Runtime.enable').then(async () => {
          await this.sendToSession(sessionId, 'Target.setAutoAttach', {
            autoAttach: true,
            waitForDebuggerOnStart: false,
            flatten: true,
            filter: [{ type: 'iframe', exclude: false }],
          })
        })
        this.childSessions.set(sessionId, ready)
      } else if (method === 'Target.detachedFromTarget') {
        const { sessionId } = params as { sessionId: string }
        this.childSessions.delete(sessionId)
        for (const key of this.frameContexts.keys()) {
          if (key.startsWith(`${sessionId}:`)) this.frameContexts.delete(key)
        }
      }
      if (source.sessionId === undefined) this.listeners.onCdpEvent?.(method, params)
    }
    const onDetach = (source: { tabId?: number }, reason: string): void => {
      if (source.tabId !== this.tabId) return
      this.attached = false
      this.releasePending(`The developer-tools session detached from the page (${reason}).`)
      this.releaseEvents()
      this.listeners.onDetached?.(reason)
    }
    this.api.onEvent.addListener(onEvent)
    this.api.onDetach.addListener(onDetach)
    this.disposeEvents = () => {
      this.api.onEvent.removeListener(onEvent)
      this.api.onDetach.removeListener(onDetach)
    }
  }

  private releaseEvents(): void {
    this.frameContexts.clear()
    this.childSessions.clear()
    this.autoAttach = undefined
    this.disposeEvents?.()
    this.disposeEvents = undefined
  }
}

export function mapAttachFailure(error: unknown): DevToolsError {
  const detail = error instanceof Error ? error.message : String(error)
  if (/another debugger|already attached|debugger is already/i.test(detail)) {
    return new DevToolsError(
      'devtools-conflict',
      'Chrome DevTools (or another debugger) is currently attached to this tab. '
      + 'Close DevTools for this tab and retry, because a page can only be debugged by one client at a time.',
    )
  }
  return new DevToolsError('devtools-command-failed', `The debugger could not attach to this tab: ${detail}`)
}

export function toDevToolsError(error: unknown, method: string): DevToolsError {
  const detail = error instanceof Error ? error.message : String(error)
  return new DevToolsError('devtools-command-failed', `Developer-tools command ${method} failed: ${detail}`)
}
