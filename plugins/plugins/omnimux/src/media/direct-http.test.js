import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it, beforeEach, afterEach } from 'node:test'
import {
  DIRECT_MEDIA_FILE_ROUTE,
  DIRECT_MEDIA_GENERATE_ROUTE,
  DIRECT_MEDIA_REFERENCES_ROUTE,
  defaultDirectMediaOutputDir,
  registerDirectMediaAssetRoutes,
  registerDirectMediaRoutes,
  resolveDirectMediaDest,
} from './direct-http.js'
import { executeOmnimuxImage } from './image.js'
import {
  createMediaTaskRecord,
  saveMediaTaskRecord,
  getMediaTaskRecord,
} from './task-store.js'

function fixture(overrides = {}) {
  const routes = new Map()
  const webServer = {
    register: (definition) => {
      routes.set(definition.path, definition)
      return () => { routes.delete(definition.path) }
    },
  }
  const calls = []
  const deps = {
    getConnection: () => ({ requestRejection: () => undefined }),
    executeImage: async (req) => {
      calls.push({ kind: 'image', req })
      return { mode: 'live', taskId: 'task_img_123', url: 'https://example.com/test.png' }
    },
    executeVideo: async (req) => {
      calls.push({ kind: 'video', req })
      return { mode: 'live', taskId: 'task_vid_456', url: 'https://example.com/test.mp4' }
    },
    ...overrides,
  }
  const disposeGen = registerDirectMediaRoutes(webServer, deps)
  const disposeAssets = registerDirectMediaAssetRoutes(webServer, deps)
  const dispose = () => {
    disposeGen?.()
    disposeAssets?.()
  }
  return { route: routes.get(DIRECT_MEDIA_GENERATE_ROUTE), routes, dispose, deps, calls }
}

function response() {
  const res = {
    status: 0,
    headers: null,
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers },
    end(text) { this.body = text },
  }
  res.json = () => JSON.parse(res.body)
  return res
}

function post(body, url = DIRECT_MEDIA_GENERATE_ROUTE) {
  const stream = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')])
  stream.method = 'POST'
  stream.url = url
  return stream
}

describe('Direct Media Generate HTTP Route', () => {
  it('registers an exact POST route on /omnimux/api/media/generate', () => {
    const { route } = fixture()
    assert.equal(route.kind, 'exact')
    assert.equal(route.path, DIRECT_MEDIA_GENERATE_ROUTE)
  })

  it('rejects non-POST requests with 405', async () => {
    const { route } = fixture()
    const req = { method: 'GET', url: DIRECT_MEDIA_GENERATE_ROUTE }
    const res = response()
    await route.handler(req, res)
    assert.equal(res.status, 405)
    assert.equal(res.json().error, 'method-not-allowed')
  })

  it('rejects empty prompt with 400', async () => {
    const { route } = fixture({
      executeImage: (req) => executeOmnimuxImage({
        ...req,
        env: {},
        fetcher: () => assert.fail('missing required prompt must fail before network access'),
      }),
    })
    const req = post({ prompt: '' })
    const res = response()
    await route.handler(req, res)
    assert.equal(res.status, 400)
    assert.equal(res.json().error, 'prompt-required')
  })

  it('dispatches promptless H3 lip-sync to the same video executor', async () => {
    const { route, calls } = fixture()
    const res = response()
    await route.handler(post({
      kind: 'video',
      model: 'minimax-h3-video',
      operation: 'digital_human',
      references: [
        { type: 'image', role: 'reference', targetSlot: 'reference_image', pathOrUrl: 'https://example.test/photo.png' },
        { type: 'audio', role: 'reference', targetSlot: 'reference_audio', pathOrUrl: 'https://example.test/driver.wav' },
      ],
    }), res)
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].req.prompt, '')
    assert.equal(calls[0].req.operation, 'digital_human')
    assert.equal(calls[0].req.references.length, 2)
  })

  it('retains the prompt requirement for external endpoints', async () => {
    const { route, calls } = fixture({
      runtimeSettings: {
        byokProviders: [{
          provider: 'openai',
          endpoint: 'https://provider.example.test/v1',
          models: { video: 'external-video' },
          capabilities: ['video'],
        }],
      },
    })
    const res = response()
    await route.handler(post({
      kind: 'video',
      provider: 'openai',
      model: 'minimax-h3-video',
      operation: 'digital_human',
    }), res)
    assert.equal(res.status, 400)
    assert.equal(res.json().error, 'prompt-required')
    assert.equal(calls.length, 0)
  })

  it('successfully dispatches image generation and returns result', async () => {
    const { route, calls } = fixture()
    const req = post({
      kind: 'image',
      prompt: 'a cinematic portrait of a cyberpunk girl',
      model: 'gpt-image-2.5',
      aspectRatio: '16:9',
    })
    const res = response()
    await route.handler(req, res)

    assert.equal(res.status, 200)
    const data = res.json()
    assert.equal(data.ok, true)
    assert.equal(data.mode, 'live')
    assert.equal(data.taskId, 'task_img_123')
    assert.equal(data.url, 'https://example.com/test.png')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].kind, 'image')
    assert.equal(calls[0].req.prompt, 'a cinematic portrait of a cyberpunk girl')
    assert.equal(calls[0].req.model, 'gpt-image-2.5')
    assert.equal(calls[0].req.aspectRatio, '16:9')
  })

  it('forwards a known operation id and drops a malformed one', async () => {
    const { route, calls } = fixture()
    const ok = response()
    await route.handler(post({
      kind: 'image',
      prompt: 'edit this',
      model: 'gpt-image-2.5',
      operation: 'image_edit',
    }), ok)
    assert.equal(calls[0].req.operation, 'image_edit')

    const bad = response()
    await route.handler(post({
      kind: 'image',
      prompt: 'edit this',
      operation: 'Image Edit!',
    }), bad)
    assert.equal(bad.status, 200)
    assert.equal(calls[1].req.operation, undefined)
  })

  it('successfully dispatches video generation and returns result', async () => {
    const { route, calls } = fixture()
    const req = post({
      kind: 'video',
      prompt: 'a running horse in slow motion',
      model: 'kling-v2',
      duration: 5,
    })
    const res = response()
    await route.handler(req, res)

    assert.equal(res.status, 200)
    const data = res.json()
    assert.equal(data.ok, true)
    assert.equal(data.kind, 'video')
    assert.equal(data.url, 'https://example.com/test.mp4')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].kind, 'video')
    assert.equal(calls[0].req.duration, 5)
  })

  it('forwards a boolean sound flag and drops non-boolean values', async () => {
    const { route, calls } = fixture()
    await route.handler(post({
      kind: 'video',
      prompt: 'mute video',
      model: 'kling-v2',
      sound: false,
    }), response())
    assert.equal(calls[0].req.sound, false)

    await route.handler(post({
      kind: 'video',
      prompt: 'loud video',
      model: 'kling-v2',
      sound: 'yes',
    }), response())
    assert.equal(calls[1].req.sound, undefined)
  })
})

describe('Direct Media Generate · requestKey/taskRef 账本契约（Issue #3011）', () => {
  let tempDir
  let cacheDir

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'omx-direct-http-ledger-'))
    cacheDir = mkdtempSync(join(tmpdir(), 'omx-direct-http-cache-'))
  })

  afterEach(() => {
    for (const dir of [tempDir, cacheDir]) {
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
  })

  const makeRecord = (overrides = {}) => {
    const record = createMediaTaskRecord({
      capability: 'image',
      model: 'gpt-image-2.5',
      providerId: 'omnimux',
      protocol: 'openai-media',
      baseUrl: 'https://api.omnimux.ai/v1',
      wireModel: 'gpt-image-2.5',
      taskPath: 'images/generations',
      requestKey: 'req-key-1',
      ...overrides,
    })
    saveMediaTaskRecord(record, { storageDir: tempDir })
    return record
  }

  it('提交请求透传 requestKey 与 wait:false，并把响应中的 taskRef 返回给前端', async () => {
    const { route, calls } = fixture({
      storageDir: tempDir,
      executeImage: async (req) => {
        calls.push({ kind: 'image', req })
        return { mode: 'submitted', taskId: 'upstream_abc', taskRef: 'mtask_ref12345', url: null }
      },
    })
    const res = response()
    await route.handler(post({
      kind: 'image',
      prompt: 'a cyberpunk cat',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      wait: false,
    }), res)

    assert.equal(res.status, 200)
    const data = res.json()
    assert.equal(data.ok, true)
    assert.equal(data.mode, 'submitted')
    assert.equal(data.taskRef, 'mtask_ref12345')
    assert.equal(data.url, null)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].req.requestKey, 'req-key-1')
    assert.equal(calls[0].req.wait, false)
    assert.equal(calls[0].req.taskRef, undefined)
  })

  it('执行器抛出带 code/status 的错误时，500 响应携带 code 与 status', async () => {
    const { route } = fixture({
      storageDir: tempDir,
      executeImage: async () => {
        const err = new Error('quota exceeded for this key')
        err.code = 'quota-exceeded'
        err.status = 429
        throw err
      },
    })
    const res = response()
    await route.handler(post({ kind: 'image', prompt: 'x', model: 'gpt-image-2.5' }), res)

    assert.equal(res.status, 500)
    const data = res.json()
    assert.equal(data.ok, false)
    assert.equal(data.error, 'quota exceeded for this key')
    assert.equal(data.code, 'quota-exceeded')
    assert.equal(data.status, 429)
  })

  it('执行器抛出无 code 的普通错误时，500 响应不带 code/status', async () => {
    const { route } = fixture({
      storageDir: tempDir,
      executeImage: async () => { throw new Error('plain failure') },
    })
    const res = response()
    await route.handler(post({ kind: 'image', prompt: 'x', model: 'gpt-image-2.5' }), res)

    assert.equal(res.status, 500)
    const data = res.json()
    assert.equal(data.ok, false)
    assert.equal(data.error, 'plain failure')
    assert.equal(data.code, undefined)
    assert.equal(data.status, undefined)
  })

  it('取回：ready 记录且产物文件存在时直接返回 cachePath，不再轮询上游', async () => {
    const cacheFile = join(cacheDir, 'artifact.png')
    writeFileSync(cacheFile, 'png-bytes')
    const record = makeRecord()
    record.status = 'ready'
    record.upstreamTaskId = 'upstream_done'
    record.artifact = { cachePath: cacheFile, mimeType: 'image/png', sizeBytes: 9 }
    saveMediaTaskRecord(record, { storageDir: tempDir })

    const { route, calls } = fixture({
      storageDir: tempDir,
      executeImage: async () => { throw new Error('should never be called') },
    })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: record.taskRef,
      wait: true,
    }), res)

    assert.equal(res.status, 200)
    const data = res.json()
    assert.equal(data.ok, true)
    assert.equal(data.mode, 'live')
    assert.equal(data.url, cacheFile)
    assert.equal(data.dest, cacheFile)
    assert.equal(data.taskRef, record.taskRef)
    assert.equal(calls.length, 0)
  })

  it('取回：ready 记录但产物文件已被清理时，继续走执行器轮询', async () => {
    const record = makeRecord()
    record.status = 'ready'
    record.upstreamTaskId = 'upstream_done'
    record.artifact = { cachePath: join(cacheDir, 'gone.png'), mimeType: 'image/png', sizeBytes: 9 }
    saveMediaTaskRecord(record, { storageDir: tempDir })

    const { route, calls } = fixture({
      storageDir: tempDir,
      executeImage: async (req) => {
        calls.push({ kind: 'image', req })
        return { mode: 'live', taskId: 'upstream_done', taskRef: record.taskRef, url: 'https://example.com/redone.png' }
      },
    })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: record.taskRef,
      wait: true,
    }), res)

    assert.equal(res.status, 200)
    assert.equal(res.json().url, 'https://example.com/redone.png')
    assert.equal(calls.length, 1)
  })

  it('取回：旧 transport failed 记录恢复同一上游任务，不新提交', async () => {
    const record = makeRecord()
    record.status = 'failed'
    record.upstreamTaskId = 'upstream_recoverable'
    record.error = '生成服务暂时不可用，请稍后重试'
    record.errorCode = 'omnimux-request-failed'
    saveMediaTaskRecord(record, { storageDir: tempDir })

    const { route, calls } = fixture({
      storageDir: tempDir,
      executeImage: async (req) => {
        calls.push({ kind: 'image', req })
        assert.equal(req.taskRef, record.taskRef)
        assert.equal(req.taskId, 'upstream_recoverable')
        assert.equal(req.prompt, '')
        return { mode: 'live', taskId: req.taskId, taskRef: req.taskRef, url: 'https://example.com/recovered.png' }
      },
    })
    const res = response()
    await route.handler(post({
      kind: 'image', model: 'gpt-image-2.5', requestKey: 'req-key-1', taskRef: record.taskRef, wait: true,
    }), res)

    assert.equal(res.status, 200)
    assert.equal(res.json().ok, true)
    assert.equal(res.json().mode, 'live')
    assert.equal(res.json().taskRef, record.taskRef)
    assert.equal(res.json().taskId, 'upstream_recoverable')
    assert.equal(calls.length, 1)
    assert.equal(calls.filter(({ req }) => !req.taskRef && !req.taskId).length, 0)
  })

  it('取回：明确上游 failed 记录返回原终态错误，不再轮询', async () => {
    const record = makeRecord()
    Object.assign(record, { status: 'failed', upstreamTaskId: 'upstream_bad', error: 'upstream task failed: nsfw', errorCode: 'omnimux-failed' })
    saveMediaTaskRecord(record, { storageDir: tempDir })
    const { route, calls } = fixture({ storageDir: tempDir, executeImage: async (req) => {
      calls.push({ kind: 'image', req })
      throw new Error('terminal task must not execute')
    } })
    const res = response()
    await route.handler(post({ kind: 'image', model: 'gpt-image-2.5', requestKey: 'req-key-1', taskRef: record.taskRef, wait: true }), res)
    assert.equal(res.status, 500)
    assert.equal(res.json().ok, false)
    assert.equal(res.json().error, 'upstream task failed: nsfw')
    assert.equal(res.json().code, 'omnimux-failed')
    assert.equal(calls.length, 0)
  })

  it('取回：failed 记录缺 errorCode 时回落 omnimux-failed', async () => {
    const record = makeRecord()
    record.status = 'failed'
    record.error = 'raw provider error'
    saveMediaTaskRecord(record, { storageDir: tempDir })

    const { route } = fixture({ storageDir: tempDir })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: record.taskRef,
      wait: true,
    }), res)

    assert.equal(res.status, 500)
    assert.equal(res.json().code, 'omnimux-failed')
    assert.equal(res.json().error, 'raw provider error')
  })

  it('取回：taskRef 对应记录不存在时返回 500 omnimux-task-not-found', async () => {
    const { route, calls } = fixture({ storageDir: tempDir })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: 'mtask_missing001',
      wait: true,
    }), res)

    assert.equal(res.status, 500)
    const data = res.json()
    assert.equal(data.ok, false)
    assert.equal(data.code, 'omnimux-task-not-found')
    assert.equal(data.error, '未找到对应的媒体任务记录，请重新提交生成')
    assert.equal(calls.length, 0)
  })

  it('取回：记录仍是 submitting 且无 upstreamTaskId 时返回 omnimux-task-interrupted', async () => {
    const record = makeRecord() // status: 'submitting', upstreamTaskId: undefined

    const { route, calls } = fixture({ storageDir: tempDir })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: record.taskRef,
      wait: true,
    }), res)

    assert.equal(res.status, 500)
    const data = res.json()
    assert.equal(data.ok, false)
    assert.equal(data.code, 'omnimux-task-interrupted')
    assert.equal(data.error, '任务已中断，请重新提交')
    assert.equal(calls.length, 0)
  })

  it('取回：submitted 记录交给执行器轮询，成功后把同一 taskRef 返回', async () => {
    const record = makeRecord()
    record.status = 'submitted'
    record.upstreamTaskId = 'upstream_poll'
    saveMediaTaskRecord(record, { storageDir: tempDir })

    const { route, calls } = fixture({
      storageDir: tempDir,
      executeImage: async (req) => {
        calls.push({ kind: 'image', req })
        return { mode: 'live', taskId: 'upstream_poll', taskRef: record.taskRef, url: 'https://example.com/final.png' }
      },
    })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: record.taskRef,
      wait: true,
    }), res)

    assert.equal(res.status, 200)
    const data = res.json()
    assert.equal(data.ok, true)
    assert.equal(data.mode, 'live')
    assert.equal(data.taskRef, record.taskRef)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].req.taskRef, record.taskRef)
  })

  it('取回上游明确终态失败时持久化 failed 和原错误，后续不执行', async () => {
    const record = makeRecord()
    record.status = 'submitted'
    record.upstreamTaskId = 'upstream_will_fail'
    saveMediaTaskRecord(record, { storageDir: tempDir })
    let collections = 0
    const { route } = fixture({
      storageDir: tempDir,
      executeImage: async () => {
        collections += 1
        const err = new Error('upstream task failed: nsfw')
        err.code = 'omnimux-failed'
        throw err
      },
    })
    const res = response()
    await route.handler(post({
      kind: 'image',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      taskRef: record.taskRef,
      wait: true,
    }), res)

    assert.equal(res.status, 500)
    assert.equal(res.json().code, 'omnimux-failed')
    assert.equal(res.json().recoverable, false)
    const stored = getMediaTaskRecord(record.taskRef, { storageDir: tempDir })
    assert.equal(stored.status, 'failed')
    assert.equal(stored.error, 'upstream task failed: nsfw')
    assert.equal(stored.errorCode, 'omnimux-failed')
    const again = response()
    await route.handler(post({ kind: 'image', taskRef: record.taskRef, wait: true }), again)
    assert.equal(again.status, 500)
    assert.equal(again.json().code, 'omnimux-failed')
    assert.equal(again.json().error, stored.error)
    assert.equal(collections, 1)
  })

  it('收取暂时 transport 失败保留同一任务，随后恢复不新提交', async () => {
    const record = makeRecord()
    Object.assign(record, { status: 'submitted', upstreamTaskId: 'upstream_transport' })
    saveMediaTaskRecord(record, { storageDir: tempDir })
    const collected = []
    const { route } = fixture({ storageDir: tempDir, executeImage: async (req) => {
      collected.push(req)
      assert.equal(req.taskRef, record.taskRef)
      assert.equal(req.taskId, 'upstream_transport')
      if (collected.length === 1) throw Object.assign(new Error('temporary transport interruption'), { code: 'omnimux-request-failed', status: 503 })
      return { mode: 'live', taskId: req.taskId, taskRef: req.taskRef, url: 'https://example.com/recovered.png' }
    } })
    const body = { kind: 'image', taskRef: record.taskRef, requestKey: 'req-key-1', wait: true }
    const interrupted = response()
    await route.handler(post(body), interrupted)
    assert.equal(interrupted.status, 500)
    assert.equal(interrupted.json().error, 'temporary transport interruption')
    assert.equal(interrupted.json().code, 'omnimux-request-failed')
    assert.equal(interrupted.json().status, 503)
    assert.equal(interrupted.json().recoverable, true)
    assert.equal(interrupted.json().taskRef, record.taskRef)
    const stored = getMediaTaskRecord(record.taskRef, { storageDir: tempDir })
    assert.equal(stored.status, 'submitted')
    assert.equal(stored.upstreamTaskId, 'upstream_transport')
    assert.equal(stored.error, undefined)
    assert.equal(stored.errorCode, undefined)
    assert.equal(stored.collectionError, 'temporary transport interruption')
    assert.equal(stored.collectionErrorCode, 'omnimux-request-failed')
    const recovered = response()
    await route.handler(post(body), recovered)
    assert.equal(recovered.status, 200)
    assert.equal(recovered.json().mode, 'live')
    assert.equal(recovered.json().taskRef, record.taskRef)
    assert.equal(collected.length, 2)
    assert.equal(collected.filter((req) => !req.taskRef && !req.taskId).length, 0)
  })

  it('带 requestKey 提交且执行器返回 taskRef 缺省时，从账本回捞 taskRef 返回前端', async () => {
    const record = makeRecord()
    record.status = 'submitted'
    record.upstreamTaskId = 'upstream_known'
    saveMediaTaskRecord(record, { storageDir: tempDir })

    const { route } = fixture({
      storageDir: tempDir,
      executeImage: async () => ({ mode: 'submitted', taskId: 'upstream_known', url: null }),
    })
    const res = response()
    await route.handler(post({
      kind: 'image',
      prompt: 'a cyberpunk cat',
      model: 'gpt-image-2.5',
      requestKey: 'req-key-1',
      wait: false,
    }), res)

    assert.equal(res.status, 200)
    assert.equal(res.json().taskRef, record.taskRef)
  })

  it('鉴权 fail-closed：未提供 getConnection/peer 拒 503，拒绝 401 与跨站 Origin 403，放行合法 peer/connection', async () => {
    const unconfigured = fixture({ getConnection: undefined })
    const res503 = response()
    await unconfigured.route.handler(post({ kind: 'image', prompt: 'cat' }), res503)
    assert.equal(res503.status, 503)
    assert.equal(res503.json().error, 'request-not-authorized')
    assert.equal(unconfigured.calls.length, 0)

    const unauth = fixture({ getConnection: () => ({ requestRejection: () => 401 }) })
    const res401 = response()
    await unauth.route.handler(post({ kind: 'image', prompt: 'cat' }), res401)
    assert.equal(res401.status, 401)
    assert.equal(unauth.calls.length, 0)

    const crossSite = fixture()
    const reqForeign = post({ kind: 'image', prompt: 'cat' })
    reqForeign.headers = { host: '127.0.0.1:12345', origin: 'https://evil.example' }
    const res403 = response()
    await crossSite.route.handler(reqForeign, res403)
    assert.equal(res403.status, 403)
    assert.equal(crossSite.calls.length, 0)

    const reqCrossFetch = post({ kind: 'image', prompt: 'cat' })
    reqCrossFetch.headers = { host: '127.0.0.1:12345', 'sec-fetch-site': 'cross-site' }
    const resFetch403 = response()
    await crossSite.route.handler(reqCrossFetch, resFetch403)
    assert.equal(resFetch403.status, 403)
    assert.equal(crossSite.calls.length, 0)

    const resPeer = response()
    await unconfigured.route.handler(post({ kind: 'image', prompt: 'cat' }), resPeer, { id: 'admitted-peer' })
    assert.equal(resPeer.status, 200)
    assert.equal(unconfigured.calls.length, 1)
  })

  it('body.dest 路径收口：放行受管目录内相对/绝对路径，拦截 ../ 越狱、外部绝对路径、空字节、目录与符号链接逃逸', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'omx-dest-root-'))
    const outside = mkdtempSync(join(tmpdir(), 'omx-dest-out-'))
    t.after(() => {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    })
    const realRoot = realpathSync(root)
    mkdirSync(join(root, 'nested'), { recursive: true })
    symlinkSync(outside, join(root, 'linked-dir'))
    symlinkSync(join(outside, 'target.png'), join(root, 'leaf-link.png'))
    symlinkSync(join(outside, 'nonexistent-dir'), join(root, 'dangling-dir'))

    const { route, calls } = fixture({ outputDir: root })

    // 允许受管根目录下的相对路径与真实子路径
    const okRel = response()
    await route.handler(post({ kind: 'image', prompt: 'ok', dest: 'nested/out.png' }), okRel)
    assert.equal(okRel.status, 200)
    assert.equal(okRel.json().dest, join(realRoot, 'nested', 'out.png'))
    assert.equal(calls.length, 1)

    // 允许省略 dest 自动分配到受管根目录
    const okAuto = response()
    await route.handler(post({ kind: 'image', prompt: 'ok auto' }), okAuto)
    assert.equal(okAuto.status, 200)
    assert.equal(okAuto.json().dest.startsWith(realRoot + '/'), true)
    assert.equal(calls.length, 2)

    const maliciousDests = [
      '..',
      '../outside.png',
      'nested/../../outside.png',
      join(outside, 'escape.png'),
      '/etc/passwd',
      'bad\0name.png',
      '   ',
      12345,
      'nested',
      'linked-dir/escape.png',
      'leaf-link.png',
      'dangling-dir/escape.png',
    ]
    for (const badDest of maliciousDests) {
      const res = response()
      await route.handler(post({ kind: 'image', prompt: 'bad', dest: badDest }), res)
      assert.equal(res.status, 400, `Expected 400 invalid-dest for ${String(badDest)}`)
      assert.equal(res.json().code, 'invalid-dest')
    }
    assert.equal(calls.length, 2, '任何非法 dest 都不得触发执行器')
    assert.equal(resolveDirectMediaDest('.', root, 'image').ok, false)

    // 允许受管目录内以 .. 开头的合法文件名，不与父目录遍历混淆
    const okLeadingDots = response()
    await route.handler(post({ kind: 'image', prompt: 'ok dots', dest: '..leading-dots.png' }), okLeadingDots)
    assert.equal(okLeadingDots.status, 200)
    assert.equal(okLeadingDots.json().dest, join(realRoot, '..leading-dots.png'))
    assert.equal(calls.length, 3)
  })

  it('defaults direct media outputDir to durable hub home directory instead of tmpdir', () => {
    const dir = defaultDirectMediaOutputDir('/tmp/fake-dsh-home')
    assert.equal(dir, join('/tmp/fake-dsh-home', 'omnimux', 'generations'))
    assert.notEqual(defaultDirectMediaOutputDir(), join(tmpdir(), 'omnimux-generations'))
  })

  it('persists raster reference images, rejects SVG/traversal/symlinks, and streams managed files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'omx-direct-refs-'))
    const outside = mkdtempSync(join(tmpdir(), 'omx-direct-refs-out-'))
    try {
      writeFileSync(join(outside, 'secret.png'), Buffer.from('secret'))
      symlinkSync(join(outside, 'secret.png'), join(root, 'escape.png'))
      const { routes } = fixture({ outputDir: root })
      const refRoute = routes.get(DIRECT_MEDIA_REFERENCES_ROUTE)
      const fileRoute = routes.get(DIRECT_MEDIA_FILE_ROUTE)
      assert.ok(refRoute, 'references route must register')
      assert.ok(fileRoute, 'file route must register')

      // Reject SVG MIME (415) and spoofed image/png carrying SVG bytes (415)
      const svgRes = response()
      await refRoute.handler(post({
        dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      }, DIRECT_MEDIA_REFERENCES_ROUTE), svgRes)
      assert.equal(svgRes.status, 415)
      assert.equal(svgRes.json().error, 'unsupported-image-mime')

      const spoofRes = response()
      await refRoute.handler(post({
        dataUrl: `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')}`,
      }, DIRECT_MEDIA_REFERENCES_ROUTE), spoofRes)
      assert.equal(spoofRes.status, 415)
      assert.equal(spoofRes.json().error, 'unsupported-image-mime')

      // Auth fail-closed checks (401/503) on both new routes
      const unauthRefs = fixture({ outputDir: root, getConnection: () => ({ requestRejection: () => 401 }) })
      const unauthRefRes = response()
      await unauthRefs.routes.get(DIRECT_MEDIA_REFERENCES_ROUTE).handler(post({ dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }, DIRECT_MEDIA_REFERENCES_ROUTE), unauthRefRes)
      assert.equal(unauthRefRes.status, 401)
      const noConnRefs = fixture({ outputDir: root, getConnection: () => undefined })
      const noConnFileRes = response()
      await noConnRefs.routes.get(DIRECT_MEDIA_FILE_ROUTE).handler({ method: 'GET', url: `${DIRECT_MEDIA_FILE_ROUTE}?name=refs%2Fmissing.png`, headers: {} }, noConnFileRes)
      assert.equal(noConnFileRes.status, 503)

      // Persist PNG and deduplicate by SHA-256
      const pngDataUrl = 'data:image/png;base64,iVBORw0KGgo='
      const okRes1 = response()
      await refRoute.handler(post({ dataUrl: pngDataUrl, filename: 'ref.png' }, DIRECT_MEDIA_REFERENCES_ROUTE), okRes1)
      assert.equal(okRes1.status, 200)
      const json1 = okRes1.json()
      assert.equal(json1.ok, true)
      assert.ok(json1.url.startsWith(`${DIRECT_MEDIA_FILE_ROUTE}?name=refs%2F`))
      assert.equal(existsSync(json1.path), true)

      const okRes2 = response()
      await refRoute.handler(post({ dataUrl: pngDataUrl }, DIRECT_MEDIA_REFERENCES_ROUTE), okRes2)
      assert.equal(okRes2.json().name, json1.name)

      // Stream file back via HEAD
      const headRes = response()
      await fileRoute.handler({ method: 'HEAD', url: json1.url, headers: {} }, headRes)
      assert.equal(headRes.status, 200)
      assert.equal(headRes.headers['Content-Type'], 'image/png')
      assert.equal(headRes.headers['X-Content-Type-Options'], 'nosniff')

      // Reject traversal and symlink escape
      const travRes = response()
      await fileRoute.handler({ method: 'GET', url: `${DIRECT_MEDIA_FILE_ROUTE}?name=${encodeURIComponent('../escape.png')}`, headers: {} }, travRes)
      assert.equal(travRes.status, 400)

      const symRes = response()
      await fileRoute.handler({ method: 'GET', url: `${DIRECT_MEDIA_FILE_ROUTE}?name=escape.png`, headers: {} }, symRes)
      assert.equal(symRes.status, 403)

      // Reject symlinked refs/ directory pointing inside managed root
      const symRoot = mkdtempSync(join(tmpdir(), 'omx-direct-symrefs-'))
      try {
        mkdirSync(join(symRoot, 'real-sub'), { recursive: true })
        symlinkSync(join(symRoot, 'real-sub'), join(symRoot, 'refs'))
        const symRefsFixture = fixture({ outputDir: symRoot })
        const symRefsRes = response()
        await symRefsFixture.routes.get(DIRECT_MEDIA_REFERENCES_ROUTE).handler(post({ dataUrl: pngDataUrl }, DIRECT_MEDIA_REFERENCES_ROUTE), symRefsRes)
        assert.equal(symRefsRes.status, 403)
      } finally {
        rmSync(symRoot, { recursive: true, force: true })
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
})
