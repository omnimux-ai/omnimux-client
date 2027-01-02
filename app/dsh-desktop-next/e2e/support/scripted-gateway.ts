import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { resolve } from 'node:path'

export type DeviceTokenOutcome = 'pending' | 'approved' | 'denied' | 'expired'

export interface RecordedGatewayRequest {
  method: string
  url: string
  pathname: string
  headers: Record<string, string | string[] | undefined>
  bodyText: string
  bodyJson: unknown
}

export interface RecordedChatMessage {
  role?: string
  content?: unknown
  tool_call_id?: string
  tool_calls?: unknown[]
  name?: string
}

export interface RecordedChatRequest {
  time: number
  model: string
  stream: boolean
  messages: RecordedChatMessage[]
  lastUserText: string
  tools?: unknown[]
}

export interface ScriptedToolCall {
  id: string
  name: string
  arguments: string | Record<string, unknown>
}

export interface ChatScriptRule {
  id?: string
  match: string | RegExp | ((request: RecordedChatRequest) => boolean)
  chunks: readonly string[]
  toolCalls?: readonly ScriptedToolCall[]
  finishReason?: 'stop' | 'tool_calls'
  chunkDelayMs?: number
  holdAfterFirstChunk?: boolean
  holdKey?: string
  nonStreamText?: string
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens?: number
  }
  status?: number
  errorBody?: unknown
}

interface Deferred {
  promise: Promise<void>
  resolve: () => void
}

interface DeviceSessionRecord {
  deviceCode: string
  userCode: string
  pollCount: number
  outcome: DeviceTokenOutcome
  autoApproveAfterPolls?: number
  accessToken: string
  userId: number
  username: string
}

interface RouteFailureOverride {
  status: number
  body: unknown
}

export interface ScriptedGatewayOptions {
  apiKey?: string
  username?: string
  userId?: number
  pollIntervalSeconds?: number
}

const DEFAULT_API_KEY = ['sk', '-', 'e2egolden', '0'.repeat(39)].join('')

function createDeferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>(res => {
    resolve = res
  })
  return { promise, resolve }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

export function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') return part.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

export function stripSystemReminders(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/giu, '')
    .replace(/<ui_context\b[^>]*>[\s\S]*?<\/ui_context>/giu, '')
    .replace(/\[model changed:[^\]]*\]/giu, '')
    .trim()
}

export function isInjectedMemoryMessage(text: string): boolean {
  return (
    text.startsWith('## Memory update')
    || text.startsWith('## Your memory (MEMORY.md)')
    || text.startsWith('## Group memory,')
    || text.startsWith('## Possibly relevant memory')
    || text.startsWith('Memory is unavailable until its pending change')
  )
}

export function getTurnPromptText(req: RecordedChatRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    const msg = req.messages[i]
    if (msg?.role !== 'user') continue
    const text = stripSystemReminders(extractMessageText(msg.content))
    if (!text || isInjectedMemoryMessage(text)) continue
    return text
  }
  return req.lastUserText
}

export function getMessagesAfterLastUser(req: RecordedChatRequest): RecordedChatMessage[] {
  let lastUserIdx = -1
  for (let i = req.messages.length - 1; i >= 0; i -= 1) {
    const msg = req.messages[i]
    if (msg?.role !== 'user') continue
    const text = stripSystemReminders(extractMessageText(msg.content))
    if (!text || isInjectedMemoryMessage(text)) continue
    lastUserIdx = i
    break
  }
  return lastUserIdx >= 0 ? req.messages.slice(lastUserIdx + 1) : req.messages
}

export function countToolsAfterLastUser(req: RecordedChatRequest): number {
  return getMessagesAfterLastUser(req).filter(m => m.role === 'tool').length
}

export function getToolResultsAfterLastUser(req: RecordedChatRequest): string {
  return getMessagesAfterLastUser(req)
    .filter(m => m.role === 'tool')
    .map(m => extractMessageText(m.content))
    .join('\n')
}

function extractLastUserText(messages: Array<{ role?: string; content?: unknown }>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg?.role !== 'user') continue
    const cleaned = stripSystemReminders(extractMessageText(msg.content))
    if (cleaned.length > 0) return cleaned
  }
  return ''
}

function isLikelyHelperPrompt(messages: Array<{ role?: string; content?: unknown }>): boolean {
  const combined = messages.map(m => extractMessageText(m.content)).join('\n')
  return /(?:generate|suggest|write|create)\s+(?:a\s+)?(?:short\s+)?title|生成.*标题|对话标题|session title/iu.test(combined)
}

function isLikelyMemoryReviewPrompt(messages: Array<{ role?: string; content?: unknown }>): boolean {
  return messages.some(
    m => m?.role === 'system' && extractMessageText(m.content).includes('You keep the long-term memory of '),
  )
}

function readPricingFixture(): string {
  const fixturePath = resolve(
    import.meta.dirname,
    '../../../../plugins/plugins/omnimux/src/catalog/cloud/fixtures/pricing-anonymous.json',
  )
  return readFileSync(fixturePath, 'utf8')
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export class ScriptedGateway {
  readonly baseUrl: string
  readonly apiKey: string
  readonly username: string
  readonly userId: number
  readonly pollIntervalSeconds: number

  private readonly server: Server
  private readonly pricingJson: string
  private readonly deviceSessions = new Map<string, DeviceSessionRecord>()
  private readonly deviceOrder: string[] = []
  private readonly issuedTokens = new Map<string, { userId: number; username: string }>()
  private readonly requests: RecordedGatewayRequest[] = []
  private readonly unexpectedRequests: RecordedGatewayRequest[] = []
  private readonly chatRequests: RecordedChatRequest[] = []
  private readonly chatRules: ChatScriptRule[] = []
  private readonly routeFailures = new Map<string, RouteFailureOverride>()
  private readonly pendingHolds: Deferred[] = []
  private readonly keyedHolds = new Map<string, Deferred>()
  private readonly keyedHoldWaiters = new Map<string, Array<() => void>>()
  private readonly deviceCodeWaiters: Array<(record: DeviceSessionRecord) => void> = []
  private readonly tokenPollWaiters: Array<(record: DeviceSessionRecord) => void> = []
  private readonly chatWaiters: Array<(req: RecordedChatRequest) => void> = []

  private nextDeviceOutcome: DeviceTokenOutcome = 'pending'
  private nextAutoApproveAfterPolls: number | undefined
  private sequence = 0

  private constructor(
    server: Server,
    port: number,
    options: Required<ScriptedGatewayOptions>,
  ) {
    this.server = server
    this.baseUrl = `http://127.0.0.1:${String(port)}`
    this.apiKey = options.apiKey
    this.username = options.username
    this.userId = options.userId
    this.pollIntervalSeconds = options.pollIntervalSeconds
    this.pricingJson = readPricingFixture()
  }

  static async start(options: ScriptedGatewayOptions = {}): Promise<ScriptedGateway> {
    const resolvedOptions: Required<ScriptedGatewayOptions> = {
      apiKey: options.apiKey ?? DEFAULT_API_KEY,
      username: options.username ?? 'e2e_tester',
      userId: options.userId ?? 1001,
      pollIntervalSeconds: options.pollIntervalSeconds ?? 1,
    }

    let instance!: ScriptedGateway
    const server = createServer((req, res) => {
      void instance.handleHttpRequest(req, res).catch((error: unknown) => {
        if (!res.headersSent && !res.destroyed) {
          sendJson(res, 500, {
            success: false,
            error: { message: error instanceof Error ? error.message : String(error) },
          })
          return
        }
        res.destroy()
      })
    })

    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', rejectListen)
        resolveListen()
      })
    })

    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve ScriptedGateway listen address')
    }

    instance = new ScriptedGateway(server, address.port, resolvedOptions)
    return instance
  }

  setNextDeviceFlow(config: { outcome?: DeviceTokenOutcome; autoApproveAfterPolls?: number }): void {
    this.nextDeviceOutcome = config.outcome ?? 'pending'
    this.nextAutoApproveAfterPolls = config.autoApproveAfterPolls
  }

  setDeviceOutcome(deviceCode: string, outcome: DeviceTokenOutcome): void {
    const record = this.deviceSessions.get(deviceCode)
    if (!record) throw new Error(`Unknown device_code: ${deviceCode}`)
    record.outcome = outcome
  }

  authorizeLatestDeviceCode(): DeviceSessionRecord {
    const latest = this.getLatestDeviceSession()
    if (!latest) throw new Error('No device session has been created yet')
    latest.outcome = 'approved'
    return latest
  }

  denyLatestDeviceCode(): DeviceSessionRecord {
    const latest = this.getLatestDeviceSession()
    if (!latest) throw new Error('No device session has been created yet')
    latest.outcome = 'denied'
    return latest
  }

  expireLatestDeviceCode(): DeviceSessionRecord {
    const latest = this.getLatestDeviceSession()
    if (!latest) throw new Error('No device session has been created yet')
    latest.outcome = 'expired'
    return latest
  }

  getLatestDeviceSession(): DeviceSessionRecord | undefined {
    const lastCode = this.deviceOrder.at(-1)
    return lastCode ? this.deviceSessions.get(lastCode) : undefined
  }

  addChatRule(rule: ChatScriptRule): void {
    this.chatRules.push(rule)
  }

  clearChatRules(): void {
    this.chatRules.length = 0
  }

  releaseNextChatHold(): boolean {
    const next = this.pendingHolds.shift()
    if (!next) return false
    next.resolve()
    return true
  }

  releaseChatHold(key: string): boolean {
    const gate = this.keyedHolds.get(key)
    if (!gate) return false
    this.keyedHolds.delete(key)
    gate.resolve()
    return true
  }

  async waitForChatHold(key: string, timeoutMs = 15_000): Promise<void> {
    if (this.keyedHolds.has(key)) return
    return await new Promise<void>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        const waiters = this.keyedHoldWaiters.get(key)
        if (waiters) {
          const idx = waiters.indexOf(onHeld)
          if (idx >= 0) waiters.splice(idx, 1)
          if (waiters.length === 0) this.keyedHoldWaiters.delete(key)
        }
        rejectWait(new Error(`Timed out after ${String(timeoutMs)}ms waiting for SSE holdKey "${key}"`))
      }, timeoutMs)
      const onHeld = () => {
        clearTimeout(timer)
        resolveWait()
      }
      const list = this.keyedHoldWaiters.get(key) ?? []
      list.push(onHeld)
      this.keyedHoldWaiters.set(key, list)
    })
  }

  releaseAllChatHolds(): void {
    while (this.pendingHolds.length > 0) {
      this.pendingHolds.shift()?.resolve()
    }
    for (const [key, gate] of this.keyedHolds.entries()) {
      this.keyedHolds.delete(key)
      gate.resolve()
    }
  }

  setRouteFailure(pathnamePrefix: string, status: number, body: unknown): void {
    this.routeFailures.set(pathnamePrefix, { status, body })
  }

  clearRouteFailure(pathnamePrefix: string): void {
    this.routeFailures.delete(pathnamePrefix)
  }

  getRequests(): readonly RecordedGatewayRequest[] {
    return this.requests
  }

  getUnexpectedRequests(): readonly RecordedGatewayRequest[] {
    return this.unexpectedRequests
  }

  getChatRequests(): readonly RecordedChatRequest[] {
    return this.chatRequests
  }

  clearLogs(): void {
    this.requests.length = 0
    this.unexpectedRequests.length = 0
    this.chatRequests.length = 0
  }

  async waitForDeviceCode(timeoutMs = 15_000): Promise<DeviceSessionRecord> {
    const existing = this.getLatestDeviceSession()
    if (existing) return existing
    return await new Promise<DeviceSessionRecord>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        const index = this.deviceCodeWaiters.indexOf(onCreated)
        if (index >= 0) this.deviceCodeWaiters.splice(index, 1)
        rejectWait(new Error(`Timed out after ${String(timeoutMs)}ms waiting for POST /api/user/device/code`))
      }, timeoutMs)
      const onCreated = (record: DeviceSessionRecord) => {
        clearTimeout(timer)
        resolveWait(record)
      }
      this.deviceCodeWaiters.push(onCreated)
    })
  }

  async waitForDeviceTokenPoll(minPolls = 1, timeoutMs = 15_000): Promise<DeviceSessionRecord> {
    const current = this.getLatestDeviceSession()
    if (current && current.pollCount >= minPolls) return current
    return await new Promise<DeviceSessionRecord>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        const index = this.tokenPollWaiters.indexOf(onPolled)
        if (index >= 0) this.tokenPollWaiters.splice(index, 1)
        rejectWait(new Error(`Timed out after ${String(timeoutMs)}ms waiting for ${String(minPolls)} device token poll(s)`))
      }, timeoutMs)
      const onPolled = (record: DeviceSessionRecord) => {
        if (record.pollCount < minPolls) return
        const index = this.tokenPollWaiters.indexOf(onPolled)
        if (index >= 0) this.tokenPollWaiters.splice(index, 1)
        clearTimeout(timer)
        resolveWait(record)
      }
      this.tokenPollWaiters.push(onPolled)
    })
  }

  async waitForChatRequest(
    predicate: (req: RecordedChatRequest) => boolean = () => true,
    timeoutMs = 15_000,
  ): Promise<RecordedChatRequest> {
    const existing = this.chatRequests.find(predicate)
    if (existing) return existing
    const callerFrame = (new Error().stack ?? '').split('\n').slice(1, 5).map(line => line.trim()).join(' | ')
    return await new Promise<RecordedChatRequest>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        const index = this.chatWaiters.indexOf(onChat)
        if (index >= 0) this.chatWaiters.splice(index, 1)
        const recent = this.chatRequests.slice(-8).map(r => `[${r.model}] ${r.lastUserText.slice(0, 80)}`)
        rejectWait(
          new Error(
            `Timed out after ${String(timeoutMs)}ms waiting for matching /v1/chat/completions request (${callerFrame}). Recent requests: ${JSON.stringify(recent)}`,
          ),
        )
      }, timeoutMs)
      const onChat = (req: RecordedChatRequest) => {
        if (!predicate(req)) return
        const index = this.chatWaiters.indexOf(onChat)
        if (index >= 0) this.chatWaiters.splice(index, 1)
        clearTimeout(timer)
        resolveWait(req)
      }
      this.chatWaiters.push(onChat)
    })
  }

  async close(): Promise<void> {
    this.releaseAllChatHolds()
    this.server.closeAllConnections?.()
    await new Promise<void>((resolveClose, rejectClose) => {
      this.server.close(err => {
        if (err) rejectClose(err)
        else resolveClose()
      })
    })
  }

  private authenticateBearer(req: IncomingMessage): { userId: number; username: string } | null {
    const header = req.headers.authorization
    if (typeof header !== 'string') return null
    const match = /^Bearer\s+(.+)$/iu.exec(header.trim())
    const token = match?.[1]?.trim()
    if (!token) return null
    return this.issuedTokens.get(token) ?? null
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase()
    const urlString = req.url ?? '/'
    const parsedUrl = new URL(urlString, this.baseUrl)
    const pathname = parsedUrl.pathname
    const bodyText = await readBody(req)
    let bodyJson: unknown = null
    if (bodyText.trim().length > 0) {
      try {
        bodyJson = JSON.parse(bodyText)
      } catch {
        bodyJson = null
      }
    }

    const record: RecordedGatewayRequest = {
      method,
      url: urlString,
      pathname,
      headers: req.headers,
      bodyText,
      bodyJson,
    }
    this.requests.push(record)

    for (const [prefix, failure] of this.routeFailures.entries()) {
      if (pathname.startsWith(prefix)) {
        sendJson(res, failure.status, failure.body)
        return
      }
    }

    if (method === 'POST' && pathname === '/api/user/device/code') {
      this.handleDeviceCode(res)
      return
    }

    if (method === 'POST' && pathname === '/api/user/device/token') {
      this.handleDeviceToken(bodyJson, res)
      return
    }

    if (method === 'GET' && pathname === '/api/user/self') {
      const user = this.authenticateBearer(req)
      if (!user) {
        sendJson(res, 401, { success: false, message: 'unauthorized' })
        return
      }
      sendJson(res, 200, {
        success: true,
        data: {
          id: user.userId,
          username: user.username,
          display_name: 'E2E Tester',
          group: 'default',
          quota: 5_000_000,
          used_quota: 0,
          role: 1,
        },
      })
      return
    }

    if (method === 'GET' && (pathname === '/api/token/' || pathname === '/api/token')) {
      const user = this.authenticateBearer(req)
      if (!user) {
        sendJson(res, 401, { success: false, message: 'unauthorized' })
        return
      }
      sendJson(res, 200, {
        success: true,
        data: {
          items: [
            {
              id: 1,
              name: 'Default Desktop Key',
              expired_time: -1,
              remain_quota: 5_000_000,
              unlimited_quota: false,
              status: 1,
            },
          ],
          total: 1,
        },
      })
      return
    }

    if (method === 'GET' && /^\/api\/token\/\d+$/u.test(pathname)) {
      const user = this.authenticateBearer(req)
      if (!user) {
        sendJson(res, 401, { success: false, message: 'unauthorized' })
        return
      }
      const tokenId = Number(pathname.split('/').at(-1) ?? 1)
      sendJson(res, 200, {
        success: true,
        data: {
          id: tokenId,
          name: 'Default Desktop Key',
          expired_time: -1,
          remain_quota: 5_000_000,
          unlimited_quota: false,
          status: 1,
        },
      })
      return
    }

    if (method === 'POST' && /^\/api\/token\/\d+\/key$/u.test(pathname)) {
      const user = this.authenticateBearer(req)
      if (!user) {
        sendJson(res, 401, { success: false, message: 'unauthorized' })
        return
      }
      sendJson(res, 200, {
        success: true,
        data: {
          key: this.apiKey,
        },
      })
      return
    }

    if (method === 'GET' && pathname === '/api/pricing') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(this.pricingJson)
      return
    }

    if (method === 'GET' && pathname === '/api/inspiration/v1/inspirations') {
      const user = this.authenticateBearer(req)
      if (!user) {
        sendJson(res, 401, { success: false, message: 'unauthorized' })
        return
      }
      const page = Number(parsedUrl.searchParams.get('page') ?? 1)
      const pageSize = Number(parsedUrl.searchParams.get('page_size') ?? 48)
      sendJson(res, 200, {
        items: [],
        total: 0,
        page: Number.isFinite(page) && page > 0 ? page : 1,
        page_size: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 48,
      })
      return
    }

    if (method === 'GET' && pathname === '/api/social/v1/accounts') {
      const user = this.authenticateBearer(req)
      if (!user) {
        sendJson(res, 401, { success: false, message: 'unauthorized' })
        return
      }
      sendJson(res, 200, { success: true, accounts: [] })
      return
    }

    if (method === 'GET' && pathname === '/apps/catalog.json') {
      sendJson(res, 200, { version: 1, apps: [] })
      return
    }

    if (method === 'GET' && pathname === '/inspiration-catalog/manifest.json') {
      sendJson(res, 200, {
        version: 1,
        generatedAt: '2026-01-01T00:00:00.000Z',
        pageSize: 48,
        total: 2,
        zones: [
          {
            id: 'gpt-image-2.5',
            label: 'GPT Image 2.5',
            mediaType: 'image',
            count: 1,
            pages: 1,
            styles: ['cinematic-realistic'],
            subjects: ['product-marketing'],
            categories: ['product'],
          },
          {
            id: 'seedance-2.5',
            label: 'Seedance 2.5',
            mediaType: 'video',
            count: 1,
            pages: 1,
            styles: ['cyberpunk-scifi'],
            subjects: ['cityscape-urban'],
            categories: ['cityscape'],
          },
        ],
      })
      return
    }

    if (method === 'GET' && pathname === '/inspiration-catalog/gpt-image-2.5/page-0001.json') {
      const sampleUrl = `${this.baseUrl}/inspiration-catalog/assets/sample.png`
      sendJson(res, 200, {
        zone: 'gpt-image-2.5',
        page: 1,
        pageSize: 48,
        total: 1,
        totalPages: 1,
        items: [
          {
            id: 'e2e-img-1',
            modelKey: 'gpt-image-2.5',
            modelLabel: 'GPT Image 2.5',
            mediaType: 'image',
            title: 'Golden Prompt Image',
            titleEn: 'Golden Prompt Image',
            description: 'Scripted image prompt fixture',
            descriptionEn: 'Scripted image prompt fixture',
            prompt: 'A minimalist glass bottle on warm stone lighting',
            category: 'product',
            styles: ['cinematic-realistic'],
            tags: ['product-marketing'],
            previewImageUrl: sampleUrl,
            posterUrl: sampleUrl,
            aspectRatio: '4:5',
            sourceUrl: `${this.baseUrl}/inspiration`,
          },
        ],
      })
      return
    }

    if (method === 'GET' && pathname === '/inspiration-catalog/seedance-2.5/page-0001.json') {
      const sampleUrl = `${this.baseUrl}/inspiration-catalog/assets/sample.png`
      sendJson(res, 200, {
        zone: 'seedance-2.5',
        page: 1,
        pageSize: 48,
        total: 1,
        totalPages: 1,
        items: [
          {
            id: 'e2e-vid-1',
            modelKey: 'seedance-2.5',
            modelLabel: 'Seedance 2.5',
            mediaType: 'video',
            title: 'Golden Prompt Video',
            titleEn: 'Golden Prompt Video',
            description: 'Scripted video prompt fixture',
            descriptionEn: 'Scripted video prompt fixture',
            prompt: 'Slow dolly across a sunlit botanical studio',
            category: 'cityscape',
            styles: ['cyberpunk-scifi'],
            tags: ['cityscape-urban'],
            previewImageUrl: sampleUrl,
            posterUrl: sampleUrl,
            aspectRatio: '16:9',
            sourceUrl: `${this.baseUrl}/inspiration`,
          },
        ],
      })
      return
    }

    if (method === 'GET' && pathname === '/inspiration-catalog/assets/sample.png') {
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      )
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(png.byteLength) })
      res.end(png)
      return
    }

    if (method === 'GET' && pathname === '/device') {
      const code = parsedUrl.searchParams.get('user_code') ?? ''
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><html><body>Scripted Device Auth ${code}</body></html>`)
      return
    }

    if (method === 'GET' && (pathname === '/influencer' || pathname.startsWith('/influencer/'))) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><head><link rel="icon" href="data:,"></head><body>Scripted Influencer Workbench</body></html>')
      return
    }

    if (method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }

    if (method === 'GET' && pathname === '/v1/models') {
      sendJson(res, 200, {
        object: 'list',
        data: [
          {
            id: 'gpt-6.1-sol',
            object: 'model',
            created: 1_700_000_000,
            owned_by: 'scripted-gateway',
          },
          {
            id: 'gpt-5.6-sol',
            object: 'model',
            created: 1_700_000_000,
            owned_by: 'scripted-gateway',
          },
        ],
      })
      return
    }

    if (method === 'POST' && pathname === '/v1/chat/completions') {
      await this.handleChatCompletion(bodyJson, res)
      return
    }

    this.unexpectedRequests.push(record)
    sendJson(res, 404, {
      success: false,
      error: { message: `Unhandled scripted gateway route: ${method} ${pathname}` },
    })
  }

  private handleDeviceCode(res: ServerResponse): void {
    this.sequence += 1
    const seq = String(this.sequence)
    const deviceCode = `dev-e2e-${seq}`
    const userCode = `E2E-${seq.padStart(4, '0')}`
    const accessToken = `oat-e2e-${seq}`
    const record: DeviceSessionRecord = {
      deviceCode,
      userCode,
      pollCount: 0,
      outcome: this.nextDeviceOutcome,
      autoApproveAfterPolls: this.nextAutoApproveAfterPolls,
      accessToken,
      userId: this.userId,
      username: this.username,
    }
    this.deviceSessions.set(deviceCode, record)
    this.deviceOrder.push(deviceCode)
    this.deviceCodeWaiters.splice(0).forEach(waiter => {
      waiter(record)
    })

    sendJson(res, 200, {
      success: true,
      data: {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: `${this.baseUrl}/device`,
        verification_uri_complete: `${this.baseUrl}/device?user_code=${userCode}`,
        expires_in: 600,
        interval: this.pollIntervalSeconds,
      },
    })
  }

  private handleDeviceToken(bodyJson: unknown, res: ServerResponse): void {
    const body = bodyJson && typeof bodyJson === 'object' ? (bodyJson as Record<string, unknown>) : {}
    const deviceCode = typeof body.device_code === 'string' ? body.device_code : ''
    const grantType = typeof body.grant_type === 'string' ? body.grant_type : ''
    if (grantType !== 'urn:ietf:params:oauth:grant-type:device_code') {
      sendJson(res, 400, { success: false, code: 'unsupported_grant_type', message: 'Unsupported grant_type' })
      return
    }
    const record = this.deviceSessions.get(deviceCode)
    if (!record) {
      sendJson(res, 400, { success: false, code: 'expired_token', message: 'Unknown or expired device_code' })
      return
    }

    record.pollCount += 1
    if (
      record.outcome === 'pending' &&
      record.autoApproveAfterPolls !== undefined &&
      record.pollCount >= record.autoApproveAfterPolls
    ) {
      record.outcome = 'approved'
    }

    for (const waiter of [...this.tokenPollWaiters]) {
      waiter(record)
    }

    if (record.outcome === 'pending') {
      sendJson(res, 200, {
        success: false,
        code: 'authorization_pending',
        interval: this.pollIntervalSeconds,
      })
      return
    }
    if (record.outcome === 'denied') {
      sendJson(res, 200, {
        success: false,
        code: 'access_denied',
        message: 'Authorization denied by user',
      })
      return
    }
    if (record.outcome === 'expired') {
      sendJson(res, 200, {
        success: false,
        code: 'expired_token',
        message: 'Device code expired',
      })
      return
    }

    this.issuedTokens.set(record.accessToken, { userId: record.userId, username: record.username })
    sendJson(res, 200, {
      success: true,
      data: {
        access_token: record.accessToken,
        user_id: record.userId,
        username: record.username,
      },
    })
  }

  private async handleChatCompletion(bodyJson: unknown, res: ServerResponse): Promise<void> {
    const body = bodyJson && typeof bodyJson === 'object' ? (bodyJson as Record<string, unknown>) : {}
    const model = typeof body.model === 'string' && body.model.length > 0 ? body.model : 'gpt-6.1-sol'
    const stream = body.stream !== false
    const messages = Array.isArray(body.messages)
      ? (body.messages as RecordedChatMessage[])
      : []
    const tools = Array.isArray(body.tools) ? body.tools : undefined
    const lastUserText = extractLastUserText(messages)

    const chatRequest: RecordedChatRequest = {
      time: Date.now(),
      model,
      stream,
      messages,
      lastUserText,
      ...(tools !== undefined ? { tools } : {}),
    }
    this.chatRequests.push(chatRequest)
    for (const waiter of [...this.chatWaiters]) {
      waiter(chatRequest)
    }

    const isMemoryReview = isLikelyMemoryReviewPrompt(messages)
    const candidateRules = isMemoryReview
      ? this.chatRules.filter(rule => rule.id?.includes('memory-review'))
      : this.chatRules

    const matchedRule = candidateRules.find(rule => {
      if (typeof rule.match === 'string') return lastUserText.includes(rule.match)
      if (rule.match instanceof RegExp) return rule.match.test(lastUserText)
      return rule.match(chatRequest)
    })

    if (!matchedRule) {
      if (isMemoryReview) {
        const emptyReview = '{"changes":[]}'
        if (!stream) {
          sendJson(res, 200, {
            id: `chatcmpl-review-${String(Date.now())}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: emptyReview }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
          })
          return
        }
        await this.writeSseChunks(res, model, [emptyReview], 0, false)
        return
      }
      if (isLikelyHelperPrompt(messages)) {
        const helperText = 'Golden E2E Session'
        if (!stream) {
          sendJson(res, 200, {
            id: `chatcmpl-helper-${String(Date.now())}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: helperText }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
          })
          return
        }
        await this.writeSseChunks(res, model, [helperText], 0, false)
        return
      }
      sendJson(res, 400, {
        error: {
          message: `No scripted chat rule matched prompt: ${lastUserText.slice(0, 120)}`,
          type: 'invalid_request_error',
        },
      })
      return
    }

    if (matchedRule.status && matchedRule.status >= 400) {
      sendJson(res, matchedRule.status, matchedRule.errorBody ?? { error: { message: 'Scripted chat error' } })
      return
    }

    const toolCalls = matchedRule.toolCalls ?? []
    const chunks = matchedRule.chunks.length > 0 ? matchedRule.chunks : (toolCalls.length > 0 ? [] : [''])
    const finishReason = matchedRule.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop')
    const usage = matchedRule.usage
      ? {
          prompt_tokens: matchedRule.usage.prompt_tokens,
          completion_tokens: matchedRule.usage.completion_tokens,
          total_tokens: matchedRule.usage.total_tokens ?? (matchedRule.usage.prompt_tokens + matchedRule.usage.completion_tokens),
        }
      : { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
    if (!stream) {
      const text = matchedRule.nonStreamText ?? chunks.join('')
      const serializedToolCalls = toolCalls.map(tc => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.name,
          arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments),
        },
      }))
      sendJson(res, 200, {
        id: `chatcmpl-${String(Date.now())}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: text || (serializedToolCalls.length > 0 ? null : ''),
              ...(serializedToolCalls.length > 0 ? { tool_calls: serializedToolCalls } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      })
      return
    }

    await this.writeSseChunks(
      res,
      model,
      chunks,
      matchedRule.chunkDelayMs ?? 15,
      matchedRule.holdAfterFirstChunk ?? false,
      toolCalls,
      finishReason,
      matchedRule.holdKey,
      usage,
    )
  }

  private async writeSseChunks(
    res: ServerResponse,
    model: string,
    chunks: readonly string[],
    chunkDelayMs: number,
    holdAfterFirstChunk: boolean,
    toolCalls: readonly ScriptedToolCall[] = [],
    finishReason: 'stop' | 'tool_calls' = 'stop',
    holdKey?: string,
    usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } = {
      prompt_tokens: 12,
      completion_tokens: 8,
      total_tokens: 20,
    },
  ): Promise<void> {
    const id = `chatcmpl-e2e-${String(Date.now())}`
    const created = Math.floor(Date.now() / 1000)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    res.flushHeaders?.()

    let sentAssistantRole = false
    for (let i = 0; i < chunks.length; i += 1) {
      if (res.writableEnded || res.destroyed) return
      const piece = chunks[i] ?? ''
      const delta = !sentAssistantRole ? { role: 'assistant', content: piece } : { content: piece }
      sentAssistantRole = true
      res.write(`data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: null }],
      })}\n\n`)

      if (i === 0 && (holdAfterFirstChunk || holdKey !== undefined)) {
        const gate = createDeferred()
        const onAbortClose = () => {
          if (holdKey !== undefined) {
            if (this.keyedHolds.get(holdKey) === gate) {
              this.keyedHolds.delete(holdKey)
            }
          } else {
            const idx = this.pendingHolds.indexOf(gate)
            if (idx >= 0) this.pendingHolds.splice(idx, 1)
          }
          gate.resolve()
        }
        res.once('close', onAbortClose)
        if (holdKey !== undefined) {
          this.keyedHolds.set(holdKey, gate)
          const waiters = this.keyedHoldWaiters.get(holdKey)
          if (waiters) {
            this.keyedHoldWaiters.delete(holdKey)
            for (const notify of waiters) notify()
          }
        } else {
          this.pendingHolds.push(gate)
        }
        await gate.promise
        res.off('close', onAbortClose)
      } else if ((i < chunks.length - 1 || toolCalls.length > 0) && chunkDelayMs > 0) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, chunkDelayMs))
      }
    }

    for (let idx = 0; idx < toolCalls.length; idx += 1) {
      if (res.writableEnded || res.destroyed) return
      const tc = toolCalls[idx]!
      const argsJson = typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments)
      const startDelta: Record<string, unknown> = {
        ...(!sentAssistantRole ? { role: 'assistant' } : {}),
        tool_calls: [{
          index: idx,
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: '' },
        }],
      }
      sentAssistantRole = true
      res.write(`data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: startDelta, finish_reason: null }],
      })}\n\n`)

      if (argsJson.length > 0) {
        const midpoint = Math.floor(argsJson.length / 2)
        const parts = midpoint > 0 ? [argsJson.slice(0, midpoint), argsJson.slice(midpoint)] : [argsJson]
        for (const part of parts) {
          if (res.writableEnded || res.destroyed) return
          res.write(`data: ${JSON.stringify({
            id,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [{
              index: 0,
              delta: {
                tool_calls: [{
                  index: idx,
                  function: { arguments: part },
                }],
              },
              finish_reason: null,
            }],
          })}\n\n`)
        }
      }

      if (idx < toolCalls.length - 1 && chunkDelayMs > 0) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, chunkDelayMs))
      }
    }

    if (res.writableEnded || res.destroyed) return
    res.write(`data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage,
    })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }
}
