import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { withDefaults } from '../config-store.js'
import {
  cancelPluginInstall,
  progress,
  publicInstallStatus,
  runDshPlugin,
} from '../dsh-cli.js'
import { HttpError, fetchBytes } from '../http.js'
import { MAX_ICON_BYTES } from '../icon-guard.js'
import { installSkill, uninstallSkill } from '../install.js'
import { MUTATING_METHODS, handleApi, saveAvatarDiskCache } from '../local-api.js'
import { MARKETPLACE_ICON_SCHEME, resolveMarketplaceIconFile } from '../marketplace-connectors.js'
import { makeDeflatedZip } from './helpers/zip.js'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

function mockApiReq(method: string, url: string, headers: Record<string, string> = {}, body?: unknown): IncomingMessage {
  const bodyStr = body !== undefined ? JSON.stringify(body) : ''
  const stream = new Readable({
    read() {
      if (bodyStr) this.push(Buffer.from(bodyStr))
      this.push(null)
    },
  }) as unknown as IncomingMessage
  stream.method = method
  stream.url = url
  stream.headers = headers
  return stream
}

function mockApiRes() {
  const out = { status: 0, body: '' }
  const res = {
    statusCode: 0,
    setHeader() {},
    end(chunk?: string | Buffer) {
      out.status = this.statusCode
      out.body = chunk ? String(chunk) : ''
    },
  }
  return { res: res as unknown as ServerResponse, out }
}

test('dsh-cli cancelPluginInstall aborts active run and publicInstallStatus exposes lastCompletedTarget', async () => {
  progress.lastCompletedTarget = ''
  assert.equal(cancelPluginInstall(), false)

  let receivedSignal: AbortSignal | undefined
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => { markStarted = resolve })

  const pending = runDshPlugin('web', ['add', 'github:org/repo#1234567'], {
    runCommand: async (_file, _args, opts) => {
      receivedSignal = opts.signal
      markStarted()
      await new Promise<void>((_, reject) => {
        opts.signal?.addEventListener('abort', () => reject(new Error('命令已取消')), { once: true })
      })
      return 'unreachable'
    },
    dshArgv: () => ({ file: 'dsh', args: [], cwd: '/tmp', viaShell: false }),
    profileDir: '/tmp/no-workspace',
  })

  await started
  assert.equal(publicInstallStatus().active, true)
  assert.equal(cancelPluginInstall(), true)
  assert.equal(receivedSignal?.aborted, true)
  await assert.rejects(() => pending, /命令已取消/)
  assert.equal(publicInstallStatus().active, false)
  assert.equal(publicInstallStatus().error, '命令已取消')
  assert.equal(publicInstallStatus().lastCompletedTarget, '')

  await runDshPlugin('web', ['add', 'github:org/done#abcdef0'], {
    runCommand: async () => 'ok',
    dshArgv: () => ({ file: 'dsh', args: [], cwd: '/tmp', viaShell: false }),
    profileDir: '/tmp/no-workspace',
  })
  assert.equal(publicInstallStatus().lastCompletedTarget, 'github:org/done#abcdef0')

  // Reinstalling the previously succeeded target and cancelling or failing must clear lastCompletedTarget
  // and surface the cancellation/failure error instead of reusing stale completion state.
  let markReinstallStarted!: () => void
  const reinstallStarted = new Promise<void>((resolve) => { markReinstallStarted = resolve })
  const reinstallPending = runDshPlugin('web', ['add', 'github:org/done#abcdef0'], {
    runCommand: async (_file, _args, opts) => {
      markReinstallStarted()
      await new Promise<void>((_, reject) => {
        opts.signal?.addEventListener('abort', () => reject(new Error('命令已取消')), { once: true })
      })
      return 'unreachable'
    },
    dshArgv: () => ({ file: 'dsh', args: [], cwd: '/tmp', viaShell: false }),
    profileDir: '/tmp/no-workspace',
  })
  await reinstallStarted
  assert.equal(publicInstallStatus().lastCompletedTarget, '')
  assert.equal(cancelPluginInstall(), true)
  await assert.rejects(() => reinstallPending, /命令已取消/)
  assert.equal(publicInstallStatus().lastCompletedTarget, '')
  assert.equal(publicInstallStatus().error, '命令已取消')

  await runDshPlugin('web', ['add', 'github:org/done#abcdef0'], {
    runCommand: async () => 'ok',
    dshArgv: () => ({ file: 'dsh', args: [], cwd: '/tmp', viaShell: false }),
    profileDir: '/tmp/no-workspace',
  })
  assert.equal(publicInstallStatus().lastCompletedTarget, 'github:org/done#abcdef0')
  await assert.rejects(
    () => runDshPlugin('web', ['add', 'github:org/done#abcdef0'], {
      runCommand: async () => { throw new Error('network down') },
      dshArgv: () => ({ file: 'dsh', args: [], cwd: '/tmp', viaShell: false }),
      profileDir: '/tmp/no-workspace',
    }),
    /network down/,
  )
  assert.equal(publicInstallStatus().lastCompletedTarget, '')
  assert.equal(publicInstallStatus().error, 'network down')

  assert.equal(MUTATING_METHODS.has('pluginInstallCancel'), true)
  const cfg = withDefaults({})

  const getMock = mockApiRes()
  await handleApi(
    mockApiReq('GET', '/?method=pluginInstallCancel', { host: '127.0.0.1:8080' }),
    getMock.res,
    cfg,
  )
  assert.equal(getMock.out.status, 405)

  const crossOriginMock = mockApiRes()
  await handleApi(
    mockApiReq('POST', '/?method=pluginInstallCancel', {
      host: '127.0.0.1:8080',
      origin: 'https://evil.example',
    }, { method: 'pluginInstallCancel' }),
    crossOriginMock.res,
    cfg,
  )
  assert.equal(crossOriginMock.out.status, 403)

  const sameOriginMock = mockApiRes()
  await handleApi(
    mockApiReq('POST', '/?method=pluginInstallCancel', {
      host: '127.0.0.1:8080',
      origin: 'http://127.0.0.1:8080',
    }, { method: 'pluginInstallCancel' }),
    sameOriginMock.res,
    cfg,
  )
  assert.equal(sameOriginMock.out.status, 200)
  assert.deepEqual(JSON.parse(sameOriginMock.out.body), { ok: true, cancelled: false })
})

test('installSkill deduplicates concurrent same-slug installs and serializes uninstall', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-singleflight-'))
  try {
    const cfg = withDefaults({ skillsDir: dir, timeoutMs: 5000, userAgent: 'test' })
    const zip = makeDeflatedZip({
      'SKILL.md': '---\nname: singleflight-demo\nversion: 1.0.0\n---\n# Demo\n',
    })
    let fetchCalls = 0
    let releaseDownload!: () => void
    const downloadGate = new Promise<void>((resolve) => { releaseDownload = resolve })
    const deps = {
      fetchBytes: async () => {
        fetchCalls += 1
        await downloadGate
        return { body: zip, contentType: 'application/zip' }
      },
    }

    const p1 = installSkill('singleflight-demo', cfg, deps)
    const p2 = installSkill('singleflight-demo', cfg, deps)
    const pUninstall = uninstallSkill('singleflight-demo', dir)
    releaseDownload()
    const [r1, r2, removed] = await Promise.all([p1, p2, pUninstall])

    assert.equal(fetchCalls, 1)
    assert.deepEqual(r1, r2)
    assert.equal(removed.slug, 'singleflight-demo')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('saveAvatarDiskCache rejects symlink targets and symlinked cache directories', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'market-avatar-symlink-'))
  const outsideDir = mkdtempSync(join(tmpdir(), 'market-avatar-outside-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmpHome
  try {
    const cacheDir = join(tmpHome, 'cache', 'market-avatars')
    mkdirSync(cacheDir, { recursive: true })
    const targetUrl = 'https://cdn.example.net/avatar-sym.png'
    const hash = createHash('sha256').update(targetUrl).digest('hex')
    const outsideFile = join(outsideDir, 'secret.txt')
    writeFileSync(outsideFile, 'do-not-overwrite')
    symlinkSync(outsideFile, join(cacheDir, `${hash}.bin`))

    const fileResult = saveAvatarDiskCache(targetUrl, VALID_PNG, 'image/png')
    assert.equal(fileResult, false)
    assert.equal(readFileSync(outsideFile, 'utf8'), 'do-not-overwrite')

    const symHome = mkdtempSync(join(tmpdir(), 'market-avatar-home-sym-'))
    process.env.DSH_HOME = symHome
    mkdirSync(join(symHome, 'cache'), { recursive: true })
    symlinkSync(outsideDir, join(symHome, 'cache', 'market-avatars'))
    const dirResult = saveAvatarDiskCache('https://cdn.example.net/avatar-dir-sym.png', VALID_PNG, 'image/png')
    assert.equal(dirResult, false)
    assert.equal(readFileSync(outsideFile, 'utf8'), 'do-not-overwrite')
    rmSync(symHome, { recursive: true, force: true })
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tmpHome, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
  }
})

test('resolveMarketplaceIconFile rejects symlinked and oversized icons', () => {
  const root = mkdtempSync(join(tmpdir(), 'market-conn-sym-'))
  const outside = mkdtempSync(join(tmpdir(), 'market-conn-out-'))
  try {
    const iconsDir = join(root, 'icons')
    mkdirSync(iconsDir, { recursive: true })
    const secret = join(outside, 'secret.png')
    writeFileSync(secret, VALID_PNG)
    symlinkSync(secret, join(iconsDir, 'escape.png'))
    assert.equal(resolveMarketplaceIconFile(`${MARKETPLACE_ICON_SCHEME}escape`, root), null)

    writeFileSync(join(iconsDir, 'huge.png'), Buffer.alloc(MAX_ICON_BYTES + 1))
    assert.equal(resolveMarketplaceIconFile(`${MARKETPLACE_ICON_SCHEME}huge`, root), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('fetchBytes aborts chunked stream without content-length once running bytes exceed maxBytes', async () => {
  const orig = globalThis.fetch
  let pulls = 0
  let cancelled = false
  globalThis.fetch = async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        controller.enqueue(new Uint8Array(64))
      },
      cancel() {
        cancelled = true
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    })
  }
  try {
    await assert.rejects(
      () => fetchBytes('https://example.test/chunked.bin', { timeoutMs: 2000, userAgent: 't', maxBytes: 100 }),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 413)
        return true
      },
    )
    assert.equal(cancelled, true)
    assert.ok(pulls <= 3, `expected early abort after exceeding maxBytes, got ${pulls} pulls`)
  } finally {
    globalThis.fetch = orig
  }
})
