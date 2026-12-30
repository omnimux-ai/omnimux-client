import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createSidebarRoutes, SIDEBAR_READ_TEXT_ROUTE, SIDEBAR_WRITE_TEXT_ROUTE, SIDEBAR_MEDIA_ROUTE } from '../src/sidebar-routes.ts'
import { isSensitiveFilePath } from '../src/sidebar-security.ts'

async function withServer(
  opts: {
    workspaceDir: string
    dshHomeDir: string
    connection?: { requestRejection?: (req: unknown) => number | undefined }
    secret?: Buffer
  },
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const routes = createSidebarRoutes({
    secret: () => opts.secret ?? randomBytes(32),
    cacheDir: join(opts.dshHomeDir, '.dsh-viewer-cache'),
    dshHomeDir: opts.dshHomeDir,
    getConnection: () => opts.connection,
    getWorkspaceFiles: () => ({
      scopeOf: async (sid: string) => sid === 'sess-ok'
        ? { roots: [{ host: { kind: 'local' }, rootDir: opts.workspaceDir }] }
        : undefined,
    }),
  })
  const map = new Map(routes.map(r => [r.path, r.handler]))
  const server: Server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?', 1)[0]
    const handler = map.get(pathname)
    if (!handler) {
      res.writeHead(404).end()
      return
    }
    void handler(req, res)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  try {
    await fn(`http://127.0.0.1:${addr.port}`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

test('sidebar routes fail-closed: 503 missing connection, 401 unauthorized, 403 CSRF, 413 oversized', async () => {
  const root = mkdtempSync(join(tmpdir(), 'omxsv-sec-'))
  try {
    const ws = join(root, 'ws')
    const home = join(root, 'dsh')
    mkdirSync(ws, { recursive: true })
    mkdirSync(home, { recursive: true })
    const note = join(ws, 'note.txt')
    writeFileSync(note, 'hello')

    // Missing connection service -> 503
    await withServer({ workspaceDir: ws, dshHomeDir: home, connection: undefined }, async (base) => {
      const res = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: note }),
      })
      assert.equal(res.status, 503)
    })

    // Unauthorized request -> 401
    await withServer({ workspaceDir: ws, dshHomeDir: home, connection: { requestRejection: () => 401 } }, async (base) => {
      const res = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: note }),
      })
      assert.equal(res.status, 401)
    })

    // Cross-site / same-site CSRF -> 403 & body overflow -> 413
    await withServer({ workspaceDir: ws, dshHomeDir: home, connection: { requestRejection: () => undefined } }, async (base) => {
      for (const site of ['cross-site', 'same-site']) {
        const res = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'sec-fetch-site': site },
          body: JSON.stringify({ sessionId: 'sess-ok', path: note }),
        })
        assert.equal(res.status, 403, `must reject sec-fetch-site=${site}`)
      }
      const mismatch = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: note }),
      })
      assert.equal(mismatch.status, 403)

      const huge = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: note, content: 'x'.repeat(9 * 1024 * 1024) }),
      })
      assert.equal(huge.status, 413)

      // Oversized chunked stream without Content-Length returns HTTP 413 cleanly (no socket EPIPE)
      const chunkedStatus = await new Promise<number>((resolve, reject) => {
        const target = new URL(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`)
        const req = httpRequest({
          hostname: target.hostname,
          port: target.port,
          path: target.pathname,
          method: 'POST',
          headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        }, (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        })
        req.on('error', (err) => {
          // Allow benign reset only after server already responded 413 with Connection: close
          reject(err)
        })
        const chunk = Buffer.alloc(1024 * 1024, 0x61)
        let sent = 0
        const pushNext = () => {
          if (sent >= 10) {
            req.end()
            return
          }
          sent++
          if (!req.writableEnded && !req.destroyed) {
            req.write(chunk, () => setImmediate(pushNext))
          }
        }
        pushNext()
      })
      assert.equal(chunkedStatus, 413)
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidebar security blocks sensitive files, symlinks, remote hosts, outside writes, and enforces 409 conflict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'omxsv-auth-'))
  try {
    const ws = join(root, 'ws')
    const outside = join(root, 'outside')
    const home = join(root, 'dsh')
    mkdirSync(ws, { recursive: true })
    mkdirSync(outside, { recursive: true })
    mkdirSync(home, { recursive: true })

    const okFile = join(ws, 'doc.md')
    writeFileSync(okFile, '# Initial\n')
    const envFile = join(ws, '.env')
    writeFileSync(envFile, 'TOKEN=secret\n')
    const outFile = join(outside, 'external.txt')
    writeFileSync(outFile, 'external content')
    const linkFile = join(ws, 'link.md')
    symlinkSync(okFile, linkFile)
    const linkDir = join(ws, 'linked-dir')
    symlinkSync(outside, linkDir)
    const keyFile = join(home, '.dsh-viewer-asset-key')
    writeFileSync(keyFile, 'dummy')
    const stateFile = join(home, 'config.yaml')
    writeFileSync(stateFile, 'secret: state\n')
    const execScript = join(ws, 'run.sh')
    writeFileSync(execScript, '#!/bin/sh\necho hi\n')
    chmodSync(execScript, 0o755)

    assert.equal(isSensitiveFilePath('/Users/demo/.ssh/id_rsa'), true)
    assert.equal(isSensitiveFilePath('/Users/demo/project/.env.production'), true)
    assert.equal(isSensitiveFilePath('/Users/demo/project/.env.example'), false)
    assert.equal(isSensitiveFilePath('/Users/demo/project/cert.pem'), true)
    assert.equal(isSensitiveFilePath('/Users/demo/project/credentials.json'), true)
    assert.equal(isSensitiveFilePath(keyFile, home), true)
    assert.equal(isSensitiveFilePath(stateFile, home), true)

    await withServer({ workspaceDir: ws, dshHomeDir: home, connection: { requestRejection: () => undefined } }, async (base) => {
      // Sensitive .env blocked
      const envRes = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: envFile }),
      })
      assert.equal(envRes.status, 403)

      // Non-dotfile state under $DSH_HOME blocked
      const dshStateRes = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: stateFile }),
      })
      assert.equal(dshStateRes.status, 403)

      // Spoofed x-forwarded-host cannot bypass Origin vs Host check
      const fwdRes = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://evil.example',
          'x-forwarded-host': 'evil.example',
        },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile }),
      })
      assert.equal(fwdRes.status, 403)

      // Non-string hostId rejected with 400 (never silently dropped)
      const badHostIdRes = await fetch(`${base}${SIDEBAR_MEDIA_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile, hostId: 123 }),
      })
      assert.equal(badHostIdRes.status, 400)

      // Symlink target blocked
      const symRes = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: linkFile }),
      })
      assert.equal(symRes.status, 403)

      // Remote host blocked
      const remoteRes = await fetch(`${base}${SIDEBAR_MEDIA_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile, hostId: 'ssh-01' }),
      })
      assert.equal(remoteRes.status, 400)

      // Write outside workspace root blocked (403)
      const outsideWrite = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: outFile, content: 'hacked', expectedHash: 'x' }),
      })
      assert.equal(outsideWrite.status, 403)

      // Write through symlink ancestor blocked (403)
      const ancestorWrite = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: join(linkDir, 'external.txt'), content: 'hacked', expectedHash: 'x' }),
      })
      assert.equal(ancestorWrite.status, 403)

      // Normal read -> missing expectedHash rejected (400) -> save -> external modify -> 409 conflict -> force overwrite
      const read1 = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile }),
      })
      assert.equal(read1.status, 200)
      const r1 = (await read1.json()) as { hash: string; writable: boolean; content: string }
      assert.equal(r1.writable, true)
      assert.equal(r1.content, '# Initial\n')

      const missingHash = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile, content: '# Silent Overwrite\n' }),
      })
      assert.equal(missingHash.status, 400)

      const save1 = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile, content: '# Updated\n', expectedHash: r1.hash }),
      })
      assert.equal(save1.status, 200)
      assert.equal(readFileSync(okFile, 'utf8'), '# Updated\n')

      // Preserves executable mode bits on atomic write
      const scriptRead = await fetch(`${base}${SIDEBAR_READ_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: execScript }),
      })
      const s1 = (await scriptRead.json()) as { hash: string }
      const scriptSave = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: execScript, content: '#!/bin/sh\necho ok\n', expectedHash: s1.hash }),
      })
      assert.equal(scriptSave.status, 200)
      if (process.platform !== 'win32') {
        assert.equal(statSync(execScript).mode & 0o777, 0o755)
      }

      // External update causes 409
      writeFileSync(okFile, '# External\n')
      const conflict = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile, content: '# Mine\n', expectedHash: r1.hash }),
      })
      assert.equal(conflict.status, 409)
      const cBody = (await conflict.json()) as { code: string; currentContent: string }
      assert.equal(cBody.code, 'version-conflict')
      assert.equal(cBody.currentContent, '# External\n')

      // Force overwrite succeeds
      const forced = await fetch(`${base}${SIDEBAR_WRITE_TEXT_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-ok', path: okFile, content: '# Forced\n', expectedHash: r1.hash, force: true }),
      })
      assert.equal(forced.status, 200)
      assert.equal(readFileSync(okFile, 'utf8'), '# Forced\n')
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
