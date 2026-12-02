/**
 * Bridge WebSocket client (background side): connects to the dsh bridge,
 * authenticates with the bearer token, keeps the connection alive with
 * exponential-backoff reconnects, and answers protocol pings.
 *
 * The reconnect policy mirrors the dsh GUI's own ConnectionController: base
 * 500ms, ×2 per attempt, capped at 10s, jittered 0.5–1×.
 *
 * @module
 */

import type { BridgeCaps, ClientFrame, ServerFrame } from 'omnimux-browser/src/protocol.ts'
import {
  DEFAULT_SNAPSHOT_MAX_CHARS,
  isServerFrame,
  parseBridgeFrame,
} from 'omnimux-browser/src/protocol.ts'

/** Coarse connection state for the UI. */
export type BridgeState = 'connecting' | 'connected' | 'reconnecting' | 'stopped'

/** Identifies a particular authenticated socket, including across worker restarts. */
export interface BridgeConnection {
  id: string
  url: string
}

/** Frame/state sinks owned by the background assembly. */
export interface BridgeSinks {
  onStateChange(state: BridgeState): void
  onFrame(frame: ServerFrame): void
  onHelloOk(caps: BridgeCaps): void
}

/** Resolve whether opening a WebSocket is expected to succeed. */
type BridgeProbe = (url: string) => Promise<boolean>

const BACKOFF_BASE_MS = 500
const BACKOFF_MAX_MS = 10_000
const HELLO_ACK_TIMEOUT_MS = 5_000

/**
 * Owns one WebSocket connection generation and the reconnect loop.
 */
export class BridgeClient {
  private ws: WebSocket | null = null
  private attempt = 0
  private running = false
  /** Per-start generation token: a new start() invalidates any in-flight loop. */
  private generation = 0
  private url = ''
  private token = ''
  private ackTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Number of hello generations this client completed. A write that captured
   * its target under generation N may only ride the socket of generation N —
   * a later generation proves the socket (and possibly the host) changed.
   */
  private helloCount = 0

  constructor(
    readonly sinks: BridgeSinks,
    private readonly probe: BridgeProbe = async () => true,
    /** Whether a disconnected client still has an active user-owned lease. */
    private readonly shouldReconnect: () => boolean = () => true,
    /** Additional runtime capability flags declared in `hello`. */
    private readonly extraCaps: () => Partial<BridgeCaps> = () => ({}),
  ) {}

  /** Current coarse state (mirrors the last emitted sink value). */
  state: BridgeState = 'stopped'
  connection?: BridgeConnection

  /**
   * The bridge handed this client's slot to another browser (close 4000).
   * An evicted client must never reclaim the slot: keepalive and reconnect
   * callers check this flag before starting a new connection attempt.
   */
  evicted = false

  /**
   * Connect (or reconnect) to the bridge. Idempotent: calling again with the
   * same url/token restarts the loop from attempt 0.
   * @param url - bridge WebSocket URL (e.g. ws://127.0.0.1:3080/ext/bridge).
   * @param token - bearer token from settings.
   */
  start(url: string, token: string): void {
    this.stop()
    this.url = url
    this.token = token
    this.evicted = false
    this.running = true
    this.attempt = 0
    this.generation += 1
    // A re-target invalidates every previously completed hello: nothing may
    // ride caps or receipts from a socket aimed at a different host.
    this.helloCount = 0
    void this.loop(this.generation)
  }

  /** Stop the loop and close the current socket. */
  stop(): void {
    this.running = false
    this.clearAckTimer()
    this.ws?.close()
    this.ws = null
    this.emitState('stopped')
  }

  /**
   * Drop an in-progress reconnect when its UI lease disappears, while keeping
   * an authenticated socket alive for background approvals already enabled by
   * the user. A later socket loss will still consult shouldReconnect().
   */
  suspendReconnect(): void {
    if (this.state === 'connected') return
    this.stop()
  }

  /** Whether a frame can be sent right now. */
  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }

  /** Hello generation of the current target (0 before the first hello.ok). */
  get helloGeneration(): number {
    return this.helloCount
  }

  /**
   * The local target bound at the current hello generation: the socket that
   * completed hello, its url, and the generation it negotiated under. `null`
   * whenever no authenticated socket is live, so a caller capturing this can
   * never ride stale capabilities or a different host.
   */
  get localTarget(): { generation: number; url: string } | null {
    if (this.helloCount === 0 || this.ws === null || this.ws.readyState !== WebSocket.OPEN) {
      return null
    }
    return { generation: this.helloCount, url: this.url }
  }

  /**
   * Send one client frame.
   * @param frame - frame to send.
   * @returns false when no live socket exists.
   */
  send(frame: ClientFrame): boolean {
    const socket = this.ws
    if (socket === null || socket.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(frame))
    return true
  }

  /** Push updated client capabilities (e.g. DevTools opt-in toggle) without reconnecting. */
  sendCapsUpdate(caps: BridgeCaps): boolean {
    return this.send({ t: 'caps.update', caps })
  }

  private async loop(generation: number): Promise<void> {
    while (this.running && generation === this.generation) {
      if (!this.retryAllowed()) return
      const reachable = await this.probe(this.url).catch(() => false)
      if (!this.running || generation !== this.generation) return
      if (!this.retryAllowed()) return
      if (!reachable) {
        this.emitState('reconnecting')
        await this.waitBeforeRetry()
        continue
      }

      try {
        console.log(`[OmniMux Bridge] 尝试连接: ${this.url}`)
      } catch {}
      const socket = new WebSocket(this.url)
      this.ws = socket
      socket.addEventListener('open', () => {
        try { console.log(`[OmniMux Bridge] WebSocket 已连接成功: ${this.url}`) } catch {}
      })
      socket.addEventListener('error', (err) => {
        try { console.warn(`[OmniMux Bridge] WebSocket 连接异常: ${this.url}`, err) } catch {}
      })
      // A replacement is an ownership handoff, not a transient transport
      // failure. Yield permanently so two open profiles cannot reconnect in a
      // tight loop and repeatedly evict one another.
      socket.addEventListener('close', (event) => {
        try { console.warn(`[OmniMux Bridge] WebSocket 已关闭: code=${event.code}, reason=${event.reason || '无'}`) } catch {}
        if (event.code === 4000) this.evicted = true
        if (event.code !== 4000 || this.ws !== socket || !this.running) return
        this.running = false
        this.clearAckTimer()
        this.ws = null
        this.emitState('stopped')
      }, { once: true })
      this.emitState('connecting')

      await new Promise<void>((resolve) => {
        socket.addEventListener('open', () => { resolve() }, { once: true })
        socket.addEventListener('close', () => { resolve() }, { once: true })
        socket.addEventListener('error', () => { resolve() }, { once: true })
      })
      if (!this.running || generation !== this.generation) {
        socket.close()
        return
      }
      if (socket.readyState !== WebSocket.OPEN) {
        await this.fail(socket)
        continue
      }

      // Authenticate: hello must be accepted before any other traffic.
      socket.send(JSON.stringify({
        t: 'hello',
        token: this.token,
        caps: {
          textOnly: true,
          snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS,
          maxInteractiveItems: 60,
          ...(typeof chrome !== 'undefined' && typeof chrome.tabs?.captureVisibleTab === 'function' ? { screenshot: true } : {}),
          ...this.extraCaps(),
        },
      } satisfies ClientFrame))

      let authed = false
      const accepted = await new Promise<boolean>((resolve) => {
        const onMessage = (event: MessageEvent): void => {
          if (this.ws !== socket || this.generation !== generation) return
          const frame = parseBridgeFrame(String(event.data))
          if (frame === undefined) return
          if (!authed) {
            if (frame.t === 'hello.ok') {
              authed = true
              this.clearAckTimer()
              // A hello.ok on a socket a newer start() already replaced does
              // not advance the live generation.
              if (this.generation === generation && this.ws === socket) {
                this.helloCount += 1
              }
              try { console.log(`[OmniMux Bridge] 握手成功，服务通道已就绪！`, frame.caps) } catch {}
              resolve(true)
              this.sinks.onHelloOk(frame.caps)
            } else if (frame.t === 'error' || frame.t === 'rpc.result' || frame.t === 'event') {
              try { console.error(`[OmniMux Bridge] 握手失败被拒:`, frame) } catch {}
              this.sinks.onFrame(frame)
            }
            return
          }
          if (frame.t === 'ping') {
            socket.send(JSON.stringify({ t: 'pong' } satisfies ClientFrame))
            return
          }
          if (isServerFrame(frame)) this.sinks.onFrame(frame)
        }
        socket.addEventListener('message', onMessage)
        socket.addEventListener('close', () => {
          this.clearAckTimer()
          resolve(false)
        }, { once: true })
        this.ackTimer = setTimeout(() => resolve(false), HELLO_ACK_TIMEOUT_MS)
      })
      if (!this.running || generation !== this.generation) return
      if (!accepted) {
        await this.fail(socket)
        continue
      }

      this.attempt = 0
      const endpoint = new URL(this.url)
      this.connection = { id: crypto.randomUUID(), url: endpoint.origin + endpoint.pathname }
      this.emitState('connected')

      await new Promise<void>((resolve) => {
        socket.addEventListener('close', () => resolve(), { once: true })
        socket.addEventListener('error', () => resolve(), { once: true })
      })
      if (!this.running || generation !== this.generation) {
        socket.close()
        return
      }
      await this.fail(socket)
    }
  }

  private async fail(socket: WebSocket): Promise<void> {
    if (this.ws === socket) this.ws = null
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close()
    }
    if (!this.running) return
    if (!this.retryAllowed()) return
    this.emitState('reconnecting')
    await this.waitBeforeRetry()
  }

  private retryAllowed(): boolean {
    if (this.shouldReconnect()) return true
    this.running = false
    this.emitState('stopped')
    return false
  }

  private async waitBeforeRetry(): Promise<void> {
    this.attempt += 1
    const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, this.attempt - 1))
    const delay = cap / 2 + Math.random() * (cap / 2)
    await new Promise<void>((resolve) => { setTimeout(resolve, delay) })
  }

  private clearAckTimer(): void {
    if (this.ackTimer !== undefined) {
      clearTimeout(this.ackTimer)
      this.ackTimer = undefined
    }
  }

  private emitState(state: BridgeState): void {
    if (state !== 'connected') this.connection = undefined
    this.state = state
    this.sinks.onStateChange(state)
  }
}
