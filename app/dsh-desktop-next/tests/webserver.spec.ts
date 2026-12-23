import { lstat, mkdtemp, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { WebAuthRequest } from '@deepseek-ai/dsh-host-webserver'
import { configureNextBrowserAccess } from '../src/desktop-browser-access.ts'
import NextWebServer from '../src/webserver.ts'
import type { WebRegistration } from '../src/upstream-family.ts'
import { removeTemporaryDirectory } from './support/temporary-directory.ts'

const RENDERER_TOKEN = Buffer.alloc(32, 9).toString('base64url')
const contexts: Context[] = []

function cookieHeader(headers: WebAuthRequest['headers']): string | readonly string[] | undefined {
  return headers instanceof Headers ? (headers.get('cookie') ?? undefined) : headers.cookie
}

afterEach(async () => {
  configureNextBrowserAccess(undefined, false)
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function startNextWebServer(options: {
  ordinaryBrowserEnabled?: boolean
  authorize?: (request: WebAuthRequest, policy: string) =>
    | { kind: 'allow'; peer: { principal: { kind: string }; signal: AbortSignal } }
    | { kind: 'deny'; status: 401 | 403 }
    | undefined
} = {}): Promise<NextWebServer> {
  configureNextBrowserAccess(RENDERER_TOKEN, options.ordinaryBrowserEnabled ?? true)
  const context = new Context()
  contexts.push(context)
  await context.plugin(NextWebServer, { host: '127.0.0.1', port: 0 })
  const server = context.get('webServer')
  if (!(server instanceof NextWebServer)) throw new Error('NextWebServer did not start')
  if (options.authorize !== undefined) {
    context.on('webserver/authorize', (request, policy) => options.authorize!(request, policy) as never)
  }
  return server
}

async function requestUpgrade(port: number, path: string, headers: Readonly<Record<string, string>> = {}): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1')
    let response = ''
    socket.setTimeout(2_000)
    socket.once('connect', () => {
      socket.write([
        `GET ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${String(port)}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
        '',
        '',
      ].join('\r\n'))
    })
    socket.on('data', chunk => { response += chunk.toString('utf8') })
    socket.once('end', () => resolve(response))
    socket.once('error', reject)
    socket.once('timeout', () => { socket.destroy(); reject(new Error('upgrade timed out')) })
  })
}

const ownerPeer = () => ({ principal: { kind: 'owner' }, signal: new AbortController().signal })

it('offers selected file identities once and only to authenticated native requests', async () => {
  const server = await startNextWebServer({ authorize: () => ({ kind: 'allow', peer: ownerPeer() }) })
  const directory = await mkdtemp(join(tmpdir(), 'desktop-file-selection-'))
  try {
    const first = join(directory, 'photo.png')
    const second = join(directory, 'notes.txt')
    await Promise.all([writeFile(first, 'fixture image'), writeFile(second, 'fixture text')])
    const info = await lstat(first)

    server.register({
      kind: 'exact',
      path: '/omnimux/test-selection',
      auth: 'required',
      async handler(req, res) {
        const paths = req.url?.includes('both=1') ? [first, second] : [first]
        const files = await server.takeSelectedFiles(req, paths)
        res.writeHead(files ? 200 : 403, { 'content-type': 'application/json' })
        res.end(JSON.stringify(files))
      },
    } as WebRegistration)

    const url = new URL(`http://127.0.0.1:${server.port}/omnimux/test-selection`)
    const native = { headers: { 'x-dsh-desktop-renderer': RENDERER_TOKEN } }
    expect((await fetch(url, native)).status).toBe(403)
    const remembered = server.rememberSelectedFiles([first])
    expect((await fetch(url)).status).toBe(403)
    url.searchParams.set('both', '1')
    expect((await fetch(url, native)).status).toBe(403)
    url.searchParams.delete('both')
    const attempts = await Promise.all([fetch(url, native), fetch(url, native)])
    expect(attempts.map(response => response.status).sort()).toEqual([200, 403])
    const granted = attempts.find(response => response.ok)!
    expect(await granted.json()).toEqual([{ path: first, dev: info.dev, ino: info.ino }])
    await remembered

    const now = vi.spyOn(performance, 'now').mockReturnValue(10)
    try {
      await server.rememberSelectedFiles([first])
      now.mockReturnValue(20 * 60_000)
      expect((await fetch(url, native)).status).toBe(403)
    } finally { now.mockRestore() }
  } finally {
    await removeTemporaryDirectory(directory)
  }
})

describe('NextWebServer route.auth enforcement', () => {
  it('enforces webserver/authorize and forwards Peer for routes declaring auth: required', async () => {
    let calls = 0
    let seenPeer: unknown
    const server = await startNextWebServer({
      ordinaryBrowserEnabled: true,
      authorize: req => cookieHeader(req.headers) === 'dsh=valid'
        ? { kind: 'allow', peer: ownerPeer() }
        : { kind: 'deny', status: 401 },
    })
    server.register({
      kind: 'exact',
      path: '/omnimux/protected',
      auth: 'required',
      handler: (_req, res, peer) => {
        calls += 1
        seenPeer = peer
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('ok')
      },
    } as WebRegistration)

    const unauth = await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/protected`, { method: 'POST' })
    expect(unauth.status).toBe(401)
    expect(calls).toBe(0)

    const authed = await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/protected`, {
      method: 'POST',
      headers: { cookie: 'dsh=valid' },
    })
    expect(authed.status).toBe(200)
    expect(await authed.text()).toBe('ok')
    expect(calls).toBe(1)
    expect(seenPeer).toMatchObject({ principal: { kind: 'owner' } })
  })

  it('fails closed with 503 on auth: required and unannotated routes when no auth provider answers', async () => {
    const server = await startNextWebServer({ ordinaryBrowserEnabled: true })
    server.register({
      kind: 'exact',
      path: '/omnimux/no-conn',
      auth: 'required',
      handler: (_req, res) => { res.end('should-not-run') },
    } as WebRegistration)
    server.register({
      kind: 'exact',
      path: '/omnimux/default-required',
      handler: (_req, res) => { res.end('should-not-run') },
    })

    expect((await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/no-conn`)).status).toBe(503)
    expect((await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/default-required`)).status).toBe(503)
  })

  it('rejects auth: deny routes with 403 even with valid session credentials', async () => {
    const server = await startNextWebServer({
      ordinaryBrowserEnabled: true,
      authorize: () => ({ kind: 'allow', peer: ownerPeer() }),
    })
    server.register({
      kind: 'exact',
      path: '/omnimux/denied',
      auth: 'deny',
      handler: (_req, res) => { res.end('should-not-run') },
    } as WebRegistration)

    const response = await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/denied`)
    expect(response.status).toBe(403)
  })

  it('allows auth: anonymous without credentials while unannotated routes require auth in 0.2.3+', async () => {
    const server = await startNextWebServer({
      ordinaryBrowserEnabled: true,
      authorize: (req, policy) => policy === 'anonymous'
        ? { kind: 'allow', peer: ownerPeer() }
        : cookieHeader(req.headers) === 'dsh=valid'
          ? { kind: 'allow', peer: ownerPeer() }
          : { kind: 'deny', status: 401 },
    })
    server.register({
      kind: 'exact',
      path: '/ext/public',
      auth: 'anonymous',
      handler: (_req, res) => { res.end('anon-ok') },
    } as WebRegistration)
    server.register({
      kind: 'exact',
      path: '/default-protected',
      handler: (_req, res) => { res.end('default-ok') },
    })

    const anon = await fetch(`http://127.0.0.1:${String(server.port)}/ext/public`)
    expect(anon.status).toBe(200)
    expect(await anon.text()).toBe('anon-ok')

    const unauthDefault = await fetch(`http://127.0.0.1:${String(server.port)}/default-protected`)
    expect(unauthDefault.status).toBe(401)
  })

  it('enforces auth: required on resource routes and upgrade routes and forwards Peer', async () => {
    let upgradePeer: unknown
    const server = await startNextWebServer({
      ordinaryBrowserEnabled: true,
      authorize: req => cookieHeader(req.headers) === 'dsh=valid'
        ? { kind: 'allow', peer: ownerPeer() }
        : { kind: 'deny', status: 401 },
    })
    server.register({
      kind: 'exact',
      path: '/omnimux/resource',
      auth: 'required',
      resource: async () => new Response('resource-ok', { status: 200 }),
    } as WebRegistration)
    server.registerUpgrade({
      path: '/omnimux/ws',
      auth: 'required',
      handler: (_req, socket, _head, peer) => {
        upgradePeer = peer
        socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
      },
    } as Parameters<NextWebServer['registerUpgrade']>[0])

    const unauthRes = await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/resource`)
    expect(unauthRes.status).toBe(401)

    const authedRes = await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/resource`, {
      headers: { cookie: 'dsh=valid' },
    })
    expect(authedRes.status).toBe(200)
    expect(await authedRes.text()).toBe('resource-ok')

    const unauthWs = await requestUpgrade(server.port!, '/omnimux/ws')
    expect(unauthWs).toMatch(/^HTTP\/1\.1 401 Unauthorized/u)

    const authedWs = await requestUpgrade(server.port!, '/omnimux/ws', { Cookie: 'dsh=valid' })
    expect(authedWs).toMatch(/^HTTP\/1\.1 101 Switching Protocols/u)
    expect(upgradePeer).toMatchObject({ principal: { kind: 'owner' } })
  })

  it('fails closed on unrecognized route.auth values', async () => {
    const server = await startNextWebServer({
      ordinaryBrowserEnabled: true,
      authorize: () => ({ kind: 'allow', peer: ownerPeer() }),
    })
    server.register({
      kind: 'exact',
      path: '/omnimux/typo-auth',
      auth: 'require',
      handler: (_req: unknown, res: { end: (body: string) => void }) => { res.end('should-not-run') },
    } as unknown as WebRegistration)

    expect((await fetch(`http://127.0.0.1:${String(server.port)}/omnimux/typo-auth`)).status).toBe(403)
  })
})
