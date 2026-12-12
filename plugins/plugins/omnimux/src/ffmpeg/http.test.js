import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { registerFfmpegRoutes } from './http.js'

const HOST = '127.0.0.1:23567'
const ORIGIN = `http://${HOST}`
const OWNER = { principal: { kind: 'owner' } }

function setupFfmpegHttp({
  initialPath = '',
  revision = 3,
  platform = 'win32',
  picker = null,
  resolveResult,
} = {}) {
  const routes = new Map()
  let currentPath = initialPath
  let currentRev = revision
  let invalidated = 0
  const resolveCalls = []

  const settings = {
    describe: () => [{ namespace: 'omnimux', revision: currentRev }],
    get: async () => ({ ffmpegPath: currentPath }),
    update: async (_ns, patch, expectedRevision) => {
      if (expectedRevision !== currentRev) {
        throw Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' })
      }
      currentPath = patch.ffmpegPath
      currentRev += 1
    },
  }

  const ffmpegResolver = {
    invalidate: () => { invalidated += 1 },
    resolveAsync: async (opts) => {
      resolveCalls.push(opts)
      if (resolveResult) return resolveResult(opts, currentPath)
      const target = opts.ffmpegPath ?? (opts.ignoreSettings ? '' : currentPath)
      if (target && target.includes('broken')) {
        return {
          ffmpeg: target,
          ffprobe: 'ffprobe.exe',
          version: null,
          missing: true,
          source: opts.ffmpegPath ? 'explicit' : 'settings',
          configuredPath: target,
          installHint: '安装 FFmpeg（如 winget install Gyan.FFmpeg）',
          error: '指定路径无法运行 ffmpeg 或同目录缺少 ffprobe',
        }
      }
      return {
        ffmpeg: target || 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
        ffprobe: 'C:\\Tools\\ffmpeg\\bin\\ffprobe.exe',
        version: '8.1.2',
        missing: false,
        source: target ? 'settings' : 'fallback',
        configuredPath: target || '',
        installHint: '安装 FFmpeg',
        error: '',
      }
    },
  }

  const dispose = registerFfmpegRoutes({
    register(entry) {
      routes.set(`${entry.kind}:${entry.path}`, entry)
      return () => routes.delete(`${entry.kind}:${entry.path}`)
    },
  }, {
    getSettings: () => settings,
    getFfmpegResolver: () => ffmpegResolver,
    getNativeFilePicker: () => picker,
    getConnection: () => ({ requestRejection: () => 401 }),
    platform,
  })

  async function request({ path, method = 'GET', headers = {}, body, peer = OWNER } = {}) {
    const route = routes.get(`exact:${path}`)
    assert.ok(route, `route registered: ${path}`)
    const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const req = Object.assign(Readable.from(payload), {
      method,
      url: path,
      headers: { host: HOST, ...headers },
      socket: { encrypted: false },
    })
    const resHeaders = {}
    const res = Object.assign(new EventEmitter(), {
      setHeader(k, v) { resHeaders[k.toLowerCase()] = v },
      writeHead(status, fields) {
        this.status = status
        for (const [k, v] of Object.entries(fields || {})) resHeaders[k.toLowerCase()] = v
        this.headers = resHeaders
      },
      end(raw) {
        this.writableEnded = true
        this.body = raw ? JSON.parse(raw) : null
      },
    })
    await route.handler(req, res, peer)
    return res
  }

  return {
    request,
    dispose,
    routes,
    resolveCalls,
    getInvalidated: () => invalidated,
    getCurrentRev: () => currentRev,
  }
}

describe('omnimux/ffmpeg HTTP routes', () => {
  it('enforces auth, origin check, and private no-store caching headers', async () => {
    const qa = setupFfmpegHttp()
    const unauth = await qa.request({ path: '/omnimux/ffmpeg/config', peer: null })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers['cache-control'], 'private, no-store')

    const crossOrigin = await qa.request({
      path: '/omnimux/ffmpeg/config',
      method: 'PUT',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: { ffmpegPath: 'C:\\ffmpeg\\bin\\ffmpeg.exe', expectedRevision: 3 },
    })
    assert.equal(crossOrigin.status, 403)
    qa.dispose()
  })

  it('reads, saves with revision guard, invalidates cache, and detects candidates', async () => {
    const qa = setupFfmpegHttp()
    const initial = await qa.request({ path: '/omnimux/ffmpeg/config' })
    assert.equal(initial.status, 200)
    assert.equal(initial.headers['cache-control'], 'private, no-store')
    assert.equal(initial.body.revision, 3)
    assert.equal(initial.body.platform, 'win32')
    assert.equal(initial.body.detected.version, '8.1.2')

    const conflict = await qa.request({
      path: '/omnimux/ffmpeg/config',
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: 'C:\\ffmpeg\\bin\\ffmpeg.exe', expectedRevision: 999 },
    })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.code, 'SETTINGS_CONFLICT')

    const invalidCtrl = await qa.request({
      path: '/omnimux/ffmpeg/config',
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: 'C:\\ffmpeg\nbin', expectedRevision: 3 },
    })
    assert.equal(invalidCtrl.status, 400)

    const unknownField = await qa.request({
      path: '/omnimux/ffmpeg/config',
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: '', expectedRevision: 3, extra: true },
    })
    assert.equal(unknownField.status, 400)

    const saved = await qa.request({
      path: '/omnimux/ffmpeg/config',
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: '  "D:\\Tools\\ffmpeg\\bin\\ffmpeg.exe" ', expectedRevision: 3 },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.ffmpegPath, 'D:\\Tools\\ffmpeg\\bin\\ffmpeg.exe')
    assert.equal(saved.body.revision, 4)
    assert.equal(qa.getInvalidated(), 1)

    const probed = await qa.request({
      path: '/omnimux/ffmpeg/detect',
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: 'C:\\broken\\ffmpeg.exe' },
    })
    assert.equal(probed.status, 200)
    assert.equal(probed.body.detected.missing, true)

    const autoPreview = await qa.request({
      path: '/omnimux/ffmpeg/detect',
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: '' },
    })
    assert.equal(autoPreview.status, 200)
    assert.equal(qa.resolveCalls.at(-1).ignoreSettings, true)
    qa.dispose()
  })

  it('handles native file picker unavailable (503) and picked path (200)', async () => {
    const noPicker = setupFfmpegHttp({ picker: null })
    const res503 = await noPicker.request({
      path: '/omnimux/ffmpeg/pick',
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: {},
    })
    assert.equal(res503.status, 503)
    assert.equal(res503.body.code, 'picker-unsupported')
    noPicker.dispose()

    const withPicker = setupFfmpegHttp({
      picker: {
        pick: async () => ({ path: 'C:\\Portable\\ffmpeg\\bin\\ffmpeg.exe', paths: ['C:\\Portable\\ffmpeg\\bin\\ffmpeg.exe'] }),
      },
    })
    const res200 = await withPicker.request({
      path: '/omnimux/ffmpeg/pick',
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: {},
    })
    assert.equal(res200.status, 200)
    assert.equal(res200.body.path, 'C:\\Portable\\ffmpeg\\bin\\ffmpeg.exe')
    withPicker.dispose()
  })

  it('supports DSH SettingsForms (describe value + update without get()) and returns 503 when connection is missing', async () => {
    const routes = new Map()
    let storedPath = 'C:\\Forms\\ffmpeg\\bin\\ffmpeg.exe'
    let rev = 10
    const formsSettings = {
      describe: () => [{ ns: 'omnimux', value: { ffmpegPath: storedPath }, revision: rev }],
      update: async (_ns, patch, expectedRevision) => {
        if (expectedRevision !== rev) throw Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' })
        storedPath = patch.ffmpegPath
        rev += 1
      },
    }
    const dispose = registerFfmpegRoutes({
      register(entry) {
        routes.set(entry.path, entry)
        return () => routes.delete(entry.path)
      },
    }, {
      getSettings: () => formsSettings,
      getFfmpegResolver: () => ({
        invalidate() {},
        resolveAsync: async (opts) => ({
          ffmpeg: opts?.settings?.ffmpegPath || 'C:\\Auto\\ffmpeg.exe',
          ffprobe: 'ffprobe.exe',
          version: '8.1.2',
          missing: false,
          source: opts?.settings?.ffmpegPath ? 'settings' : 'fallback',
          configuredPath: opts?.settings?.ffmpegPath || '',
          installHint: '',
          error: '',
        }),
      }),
      getConnection: () => undefined,
      platform: 'win32',
    })

    const send = async ({ method = 'GET', headers = {}, body, peer = OWNER } = {}) => {
      const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
      const req = Object.assign(Readable.from(payload), {
        method,
        url: '/omnimux/ffmpeg/config',
        headers: { host: HOST, ...headers },
        socket: { encrypted: false },
      })
      const resHeaders = {}
      const res = Object.assign(new EventEmitter(), {
        setHeader(k, v) { resHeaders[k.toLowerCase()] = v },
        writeHead(status, fields) {
          this.status = status
          for (const [k, v] of Object.entries(fields || {})) resHeaders[k.toLowerCase()] = v
          this.headers = resHeaders
        },
        end(raw) {
          this.writableEnded = true
          this.body = raw ? JSON.parse(raw) : null
        },
      })
      await routes.get('/omnimux/ffmpeg/config').handler(req, res, peer)
      return res
    }

    const noConn = await send({ peer: null })
    assert.equal(noConn.status, 503)

    const got = await send({ method: 'GET' })
    assert.equal(got.status, 200)
    assert.equal(got.body.ffmpegPath, 'C:\\Forms\\ffmpeg\\bin\\ffmpeg.exe')
    assert.equal(got.body.revision, 10)

    const updated = await send({
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: { ffmpegPath: 'D:\\Next\\ffmpeg.exe', expectedRevision: 10 },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.body.ffmpegPath, 'D:\\Next\\ffmpeg.exe')
    assert.equal(updated.body.revision, 11)
    dispose()
  })
})
