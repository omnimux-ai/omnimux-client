import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { describe, it } from 'node:test'
import { apply as applyInfluencer, INFLUENCER_TOOL_NAMES } from './index.js'
import { pruneCacheDir } from './media-security.js'

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function createHttpRes() {
  const chunks = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      callback()
    },
  })
  stream.statusCode = 200
  stream.headers = {}
  stream.bodyChunks = chunks
  stream.writeHead = (status, headers = {}) => {
    stream.statusCode = status
    stream.headers = headers
  }
  return stream
}

function createReq(method, url, bodyObj, headers = {}) {
  const payload = bodyObj === undefined ? [] : [Buffer.from(typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj))]
  const req = Readable.from(payload)
  req.method = method
  req.url = url
  req.headers = headers
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

describe('omnimux-influencer thin cloud service, 10 tools, and HTTP routes', () => {
  it('registers exact 10 tools, enforces strict cloud fields, uploads local/asset inputs, emits hubEvents, and serves HTTP routes', async (t) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'inf-tools-http-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const localPhoto = join(tmpDir, 'ref.png')
    const localVideo = join(tmpDir, 'clip.mp4')
    writeFileSync(localPhoto, PNG_BYTES)
    writeFileSync(localVideo, Buffer.from('00000018667479706d70343200000000', 'hex'))

    const calls = []
    const emitted = []
    const routes = []
    const promptSections = []
    const tools = new Map()
    const savedAssets = new Map()
    let taskStatusCalls = 0

    savedAssets.set('asset_Vault1', {
      id: 'asset_Vault1',
      type: 'character',
      name: 'Vault Hero',
      source: 'influencer:seed',
      files: [{ id: 'file_1', real_path: localPhoto, original_name: 'ref.png' }],
    })
    savedAssets.get('asset_Vault1').cover = savedAssets.get('asset_Vault1').files[0]

    const serviceMap = new Map([
      ['identity', {
        status: async () => ({ logged_in: true, base_url: 'https://omnimux.ai', id: 88 }),
      }],
      ['hubEvents', {
        emit: (ev) => emitted.push(ev),
      }],
      ['assetLibrary', {
        getAsset: (id) => savedAssets.get(id) || null,
        findBySource: (src) => [...savedAssets.values()].find((a) => a.source === src) || null,
        saveTypedAsset: async (input) => {
          const rec = {
            id: `asset_${savedAssets.size + 1}`,
            ...input,
            files: input.files.map((f, i) => ({ id: `f_${i}`, ...f })),
          }
          rec.cover = rec.files[0]
          savedAssets.set(rec.id, rec)
          return { asset: rec, filesAttached: true }
        },
        attachFiles: async ({ assetId, files }) => {
          const rec = savedAssets.get(assetId)
          rec.files = rec.files.concat(files.map((f, i) => ({ id: `f_${rec.files.length + i}`, ...f })))
          return { asset: rec }
        },
      }],
      ['omnimuxInfluencer', {
        getSiteBaseUrl: () => 'https://omnimux.ai',
        getOptions: async () => ({ character_models: ['gpt-image-2.6'] }),
        getTaxonomy: async (q) => ({ categories: [{ id: 'gender' }], q }),
        getStyles: async () => ({ categories: [] }),
        listTasks: async (q) => {
          calls.push({ op: 'listTasks', q })
          return { items: [{ task_id: 't_1', kind: 'character' }], q }
        },
        getCharacter: async (parentId) => {
          calls.push({ op: 'getCharacter', parentId })
          return {
            task_id: parentId,
            kind: 'character',
            multiviews: [{ task_id: 't_mv_1', parent_task_id: parentId, kind: 'multiview', status: 'succeeded' }],
          }
        },
        getTask: async (taskId) => {
          taskStatusCalls += 1
          const isVideo = taskId.includes('vid')
          return {
            task_id: taskId,
            kind: taskId.includes('mv') ? 'multiview' : taskId.includes('style') ? 'styling' : isVideo ? 'video' : 'character',
            parent_task_id: taskId.includes('mv') ? 't_char_1' : undefined,
            status: 'succeeded',
            artifacts: [{
              key: isVideo ? 'video' : 'image',
              type: isVideo ? 'video' : 'image',
              mime_type: isVideo ? 'video/mp4' : 'image/png',
              content_url: `https://cdn.example/${taskId}.${isVideo ? 'mp4' : 'png'}`,
            }],
          }
        },
        getTaskArtifacts: async (taskId) => ({
          artifacts: [{ key: 'image', type: 'image', mime_type: 'image/png', content_url: `https://cdn.example/${taskId}.png` }],
        }),
        createCharacter: async (body) => {
          calls.push({ op: 'createCharacter', body })
          return { task_id: 't_char_1', status: 'queued', request_id: body.request_id }
        },
        createMultiView: async (parentId, body) => {
          calls.push({ op: 'createMultiView', parentId, body })
          return { task_id: 't_mv_1', status: 'queued', request_id: body.request_id }
        },
        createStyling: async (body) => {
          calls.push({ op: 'createStyling', body })
          return { task_id: 't_style_1', status: 'queued', request_id: body.request_id }
        },
        analyzeRecreate: async (body) => {
          calls.push({ op: 'analyzeRecreate', body })
          return { task_id: 't_rec_1', status: 'queued' }
        },
        getRecreateAnalysis: async (taskId) => ({ task_id: taskId, status: 'success', prompt: 'compiled prompt @image 1' }),
        inspectVideo: async (body) => {
          calls.push({ op: 'inspectVideo', body })
          return { ok: true, duration_sec: 8 }
        },
        createVideo: async (body) => {
          calls.push({ op: 'createVideo', body })
          return { task_id: 't_vid_1', status: 'queued', request_id: body.request_id }
        },
        createUpscale: async (body) => {
          calls.push({ op: 'createUpscale', body })
          return { task_id: 't_up_1', status: 'queued', request_id: body.request_id }
        },
        uploadLocalFile: async (path, opts) => {
          calls.push({ op: 'uploadLocalFile', path, opts })
          return { file_url: `https://cdn.example/uploads/${opts.uploadPath}/${Date.now()}.bin` }
        },
        downloadArtifact: async () => ({
          buffer: PNG_BYTES,
          contentType: 'image/png',
          fileName: 'downloaded.png',
        }),
      }],
    ])

    const ctx = {
      get: (name) => serviceMap.get(name),
      provide: (name, val) => { serviceMap.set(name, val) },
      inject: (_deps, cb) => cb({
        webServer: {
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
        get: (name) => serviceMap.get(name),
      }),
      tools: {
        register(def) {
          tools.set(def.name, def)
          return () => tools.delete(def.name)
        },
      },
      systemPrompt: {
        section(section) {
          if (typeof section?.name !== 'string' || section.name.trim().length === 0) {
            throw new TypeError(`prompt section name must be a non-empty string, got ${JSON.stringify(section?.name)}`)
          }
          if (typeof section?.order !== 'number' || !Number.isFinite(section.order)) {
            throw new TypeError(`prompt section "${section.name}" order must be a finite number`)
          }
          const resolvedText = typeof section?.text === 'function' ? section.text() : section?.text
          if (typeof resolvedText !== 'string' || resolvedText.trim().length === 0) {
            throw new TypeError(`prompt section "${section.name}" text must be a non-empty string or provider`)
          }
          promptSections.push(section)
          return () => {}
        },
      },
      effect: (fn) => (typeof fn === 'function' ? fn() : () => {}),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    }

    const homeDir = join(tmpDir, 'dsh-home')
    const { service } = applyInfluencer(ctx, { home: homeDir, pollIntervalMs: 5 })

    // 0. System prompt section uses DSH Host { name, order, text } contract
    assert.equal(promptSections.length, 1)
    assert.equal(promptSections[0].name, 'influencer:ops')
    assert.equal(promptSections[0].order, 65)
    const promptText = typeof promptSections[0].text === 'function' ? promptSections[0].text() : promptSections[0].text
    assert.match(promptText, /omnimux-influencer/)

    // 1. Exact 10 tools
    assert.deepEqual([...tools.keys()], [...INFLUENCER_TOOL_NAMES])

    // 2. Character creation strips unknown keys, uploads asset:<id> & local path, emits hubEvents, auto-ingests
    const charRes = await tools.get('influencer_generate_character').execute({
      tier: 'normal',
      brief: 'Studio Model',
      image_url: 'asset:asset_Vault1',
      unknownExtraKey: 'should-never-forward',
      wait: true,
    })
    assert.equal(charRes.task.task_id, 't_char_1')
    assert.ok(charRes.task.assetId)
    const charCall = calls.find((c) => c.op === 'createCharacter')
    assert.ok(charCall.body.request_id)
    assert.equal(charCall.body.unknownExtraKey, undefined)
    assert.match(charCall.body.image_url, /^https:\/\/cdn\.example\/uploads\/photos\//)
    assert.ok(emitted.some((e) => e.type === 'omnimux:influencer:task-created' && e.payload.taskId === 't_char_1'))
    assert.ok(emitted.some((e) => e.type === 'omnimux:influencer:task-updated' && e.payload.taskId === 't_char_1'))

    // 3. Path traversal in preview URL rejected
    await assert.rejects(
      () => tools.get('influencer_generate_character').execute({
        image_url: '/omnimux/assets/library/preview?id=asset_Vault1&path=../../etc/passwd',
      }),
      { code: 'invalid-input' },
    )

    // 4. Styling, multiview, recreate, inspect, motion (wait=false), upscale, overview, listTasks
    const styleRes = await tools.get('influencer_generate_styling').execute({
      subject_images: [localPhoto],
      references: [{ slot: 'costume', url: '/api/reference-templates/tpl_1/asset' }],
      prompt: 'Streetwear look',
    })
    assert.equal(styleRes.task.task_id, 't_style_1')
    assert.ok(calls.find((c) => c.op === 'createStyling').body.references[0].url === '/api/reference-templates/tpl_1/asset')

    const mvRes = await tools.get('influencer_generate_multiview').execute({ parentTaskId: 't_char_1' })
    assert.equal(mvRes.task.task_id, 't_mv_1')

    const recreateRes = await tools.get('influencer_plan_recreate').execute({
      video_url: localVideo,
      image_urls: ['https://cdn.example/c.png'],
    })
    assert.equal(recreateRes.analysis.prompt, 'compiled prompt @image 1')

    const inspectRes = await tools.get('influencer_inspect_video').execute({ mode: 'motion', video_url: localVideo })
    assert.equal(inspectRes.duration_sec, 8)

    const motionRes = await tools.get('influencer_generate_motion').execute({
      mode: 'motion',
      image_urls: ['https://cdn.example/c.png'],
      video_url: localVideo,
      wait: false,
    })
    assert.equal(motionRes.waited, false)
    assert.equal(motionRes.task.task_id, 't_vid_1')

    const upRes = await tools.get('influencer_upscale').execute({
      media_type: 'image',
      model: 'nano-banana-3',
      image_url: localPhoto,
      resolution: '4K',
      wait: false,
    })
    assert.equal(upRes.task.task_id, 't_up_1')

    const overview = await tools.get('influencer_get_overview').execute({})
    assert.deepEqual(overview.options.character_models, ['gpt-image-2.6'])
    assert.ok(taskStatusCalls > 0)

    const parentTasks = await tools.get('influencer_list_tasks').execute({ parentTaskId: 't_char_1' })
    assert.equal(parentTasks.items.length, 1)
    assert.equal(parentTasks.items.at(0).task_id, 't_mv_1')
    assert.ok(calls.some((c) => c.op === 'getCharacter' && c.parentId === 't_char_1'))

    const runningList = await tools.get('influencer_list_tasks').execute({ status: 'in_progress', kind: 'video' })
    assert.equal(runningList.q.status, 'running')
    assert.equal(runningList.q.parent_task_id, undefined)

    // 5. HTTP routes: DSH prefix contract (no trailing slash), config, sync-cloud, chat-handoff, cache retrieval + traversal rejection
    assert.equal(routes.length, 1)
    assert.equal(routes[0].kind, 'prefix')
    assert.equal(routes[0].path, '/omnimux/influencer')
    assert.equal(routes[0].auth, 'required')
    const matchesDshPrefix = (pathname) => pathname === routes[0].path || pathname.startsWith(`${routes[0].path}/`)
    assert.equal(matchesDshPrefix('/omnimux/influencer'), true)
    assert.equal(matchesDshPrefix('/omnimux/influencer/config'), true)
    assert.equal(matchesDshPrefix('/omnimux/influencer/assets/sync-cloud'), true)
    assert.equal(matchesDshPrefix('/omnimux/influencer/chat-handoff'), true)
    assert.equal(matchesDshPrefix('/omnimux/influencer/cache/good-card.png'), true)
    assert.equal(matchesDshPrefix('/omnimux/influencer-other'), false)
    const prefixHandler = routes[0].handler

    const cfgRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/config'), cfgRes, { signal: {} })
    assert.equal(cfgRes.statusCode, 200)
    const cfgJson = JSON.parse(Buffer.concat(cfgRes.bodyChunks).toString('utf8'))
    assert.equal(cfgJson.embedUrl, 'https://omnimux.ai/influencer?embed=desktop')
    assert.equal(cfgJson.userId, 88)

    const handoffRes = createHttpRes()
    await prefixHandler(createReq('POST', '/omnimux/influencer/chat-handoff', {
      kind: 'image',
      url: 'https://cdn.example/out.png',
      taskId: 't_char_1',
      title: 'Hero Card',
    }), handoffRes, { signal: {} })
    assert.equal(handoffRes.statusCode, 200)
    const handoffJson = JSON.parse(Buffer.concat(handoffRes.bodyChunks).toString('utf8'))
    assert.equal(handoffJson.ok, true)
    assert.equal(existsSync(handoffJson.localPath), true)
    assert.deepEqual(readFileSync(handoffJson.localPath), PNG_BYTES)

    // Cache traversal & malformed URL encoding rejected cleanly (400 invalid-input)
    const travRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/cache/..%2Fsecret.json'), travRes, { signal: {} })
    assert.equal(travRes.statusCode, 400)

    const badPctRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/cache/%E0%A4%A'), badPctRes, { signal: {} })
    assert.equal(badPctRes.statusCode, 400)
    assert.equal(JSON.parse(Buffer.concat(badPctRes.bodyChunks).toString('utf8')).code, 'invalid-input')

    assert.ok(service.cacheDir)
  })

  it('enforces CSRF/origin requestRejection, fail-closed 503, cache security headers, secret redaction, 413 body cap, fake PNG/symlink/origin checks, and LRU cache pruning', async (t) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'inf-sec-http-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const realPng = join(tmpDir, 'valid.png')
    writeFileSync(realPng, PNG_BYTES)
    const linkPng = join(tmpDir, 'sym.png')
    symlinkSync(realPng, linkPng)
    const envImg = join(tmpDir, '.env')
    writeFileSync(envImg, PNG_BYTES)

    let nextDownloadBytes = Buffer.from('<svg><script>alert(1)</script></svg>')
    let leakedSecretMode = false

    const serviceMap = new Map([
      ['identity', {
        status: async () => ({ logged_in: true, base_url: 'http://127.0.0.1:3000', id: 12 }),
      }],
      ['assetLibrary', {
        saveTypedAsset: async () => ({ asset: { id: 'a_1', files: [] }, filesAttached: true }),
      }],
      ['omnimuxInfluencer', {
        getSiteBaseUrl: () => 'http://127.0.0.1:3000',
        listTasks: async () => ({
          items: [{ task_id: 't_1', note: leakedSecretMode ? 'sk-proj-1234567890abcdef123456' : 'safe' }],
        }),
        uploadLocalFile: async () => ({ file_url: 'https://cdn.example/up.png' }),
        downloadArtifact: async () => ({ buffer: nextDownloadBytes, contentType: 'image/png', fileName: 'out.png' }),
        createCharacter: async () => ({ task_id: 't_1', status: 'queued' }),
      }],
    ])

    const routes = []
    const ctx = {
      get: (name) => serviceMap.get(name),
      provide: () => {},
      inject: (_deps, cb) => cb({
        webServer: {
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
        get: (name) => serviceMap.get(name),
      }),
      tools: { register: () => () => {} },
      systemPrompt: { section: () => () => {} },
      effect: (fn) => (typeof fn === 'function' ? fn() : () => {}),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    }

    const homeDir = join(tmpDir, 'dsh-home')
    const { service } = applyInfluencer(ctx, { home: homeDir, pollIntervalMs: 5 })
    const prefixHandler = routes.find((r) => r.kind === 'prefix').handler

    // requestRejection blocks cross-site/same-site/evil origin and fails closed 503 when connection missing without peer
    const csRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/config', undefined, { 'sec-fetch-site': 'cross-site' }), csRes, { signal: {} })
    assert.equal(csRes.statusCode, 403)

    const ssRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/config', undefined, { 'sec-fetch-site': 'same-site' }), ssRes, { signal: {} })
    assert.equal(ssRes.statusCode, 403)

    const badOriginRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/config', undefined, {
      origin: 'https://evil.example',
      host: '127.0.0.1:18080',
    }), badOriginRes, { signal: {} })
    assert.equal(badOriginRes.statusCode, 403)

    const failClosedRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/config'), failClosedRes, undefined)
    assert.equal(failClosedRes.statusCode, 503)

    // GET /cache/* security headers on valid PNG and attachment downgrade on unknown/legacy SVG file
    const cachedPng = join(service.cacheDir, 'good-card.png')
    const cachedSvg = join(service.cacheDir, 'legacy.svg')
    writeFileSync(cachedPng, PNG_BYTES)
    writeFileSync(cachedSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')

    const pngCacheRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/cache/good-card.png'), pngCacheRes, { signal: {} })
    await new Promise((resolve) => pngCacheRes.once('finish', resolve))
    assert.equal(pngCacheRes.statusCode, 200)
    assert.equal(pngCacheRes.headers['content-type'], 'image/png')
    assert.equal(pngCacheRes.headers['X-Content-Type-Options'], 'nosniff')
    assert.equal(pngCacheRes.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal(pngCacheRes.headers['Cross-Origin-Resource-Policy'], 'same-origin')
    assert.deepEqual(Buffer.concat(pngCacheRes.bodyChunks), PNG_BYTES)

    const svgCacheRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/cache/legacy.svg'), svgCacheRes, { signal: {} })
    await new Promise((resolve) => svgCacheRes.once('finish', resolve))
    assert.equal(svgCacheRes.statusCode, 200)
    assert.equal(svgCacheRes.headers['content-type'], 'application/octet-stream')
    assert.equal(svgCacheRes.headers['content-disposition'], 'attachment')
    assert.equal(svgCacheRes.headers['X-Content-Type-Options'], 'nosniff')
    assert.equal(svgCacheRes.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal(svgCacheRes.headers['Cross-Origin-Resource-Policy'], 'same-origin')

    // secretGuard redacts leaked bearer/sk tokens in HTTP responses
    leakedSecretMode = true
    const secretRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/tasks'), secretRes, { signal: {} })
    assert.equal(secretRes.statusCode, 500)
    const secretBody = JSON.parse(Buffer.concat(secretRes.bodyChunks).toString('utf8'))
    assert.equal(secretBody.code, 'secret-redacted')
    assert.equal(JSON.stringify(secretBody).includes('sk-proj-'), false)
    leakedSecretMode = false

    // Public HTTPS domain media URL is allowed, while mismatched loopback port is blocked
    await service.generateCharacter({ brief: 'public-ok', image_url: 'https://cdn.example/c.png', wait: false })

    // Upfront Content-Length overflow -> 413
    const hugeRes = createHttpRes()
    await prefixHandler(createReq('POST', '/omnimux/influencer/chat-handoff', { kind: 'image', url: 'https://cdn.example/a.png' }, {
      'content-length': '2000000',
    }), hugeRes, { signal: {} })
    assert.equal(hugeRes.statusCode, 413)
    assert.equal(JSON.parse(Buffer.concat(hugeRes.bodyChunks).toString('utf8')).code, 'payload-too-large')

    // Magic-byte sniffing blocks SVG masquerading as PNG in both chat-handoff & sync-cloud
    nextDownloadBytes = Buffer.from('<svg><script>alert(1)</script></svg>')
    await assert.rejects(
      () => service.prepareChatHandoff({ kind: 'image', url: 'https://cdn.example/evil.png' }),
      { code: 'unsupported-media-type' },
    )
    await assert.rejects(
      () => service.syncCloudArtifact({ taskId: 't_evil', kind: 'sheet', imageUrl: 'https://cdn.example/evil.png' }),
      { code: 'unsupported-media-type' },
    )

    // Symlink, .env credential file, and port-mismatched loopback URL rejected
    await assert.rejects(
      () => service.generateCharacter({ brief: 'test', image_url: linkPng, wait: false }),
      { code: 'forbidden-path' },
    )
    await assert.rejects(
      () => service.generateCharacter({ brief: 'test', image_url: envImg, wait: false }),
      { code: 'forbidden-path' },
    )
    await assert.rejects(
      () => service.generateCharacter({ brief: 'test', image_url: 'http://127.0.0.1:30009/x.png', wait: false }),
      { code: 'ssrf-blocked' },
    )

    // LRU cache eviction keeps at most maxEntries files, deleting oldest mtime first
    const lruDir = join(tmpDir, 'lru')
    mkdirSync(lruDir, { recursive: true })
    const p1 = join(lruDir, 'a.png')
    const p2 = join(lruDir, 'b.png')
    const p3 = join(lruDir, 'c.png')
    writeFileSync(p1, PNG_BYTES)
    writeFileSync(p2, PNG_BYTES)
    writeFileSync(p3, PNG_BYTES)
    utimesSync(p1, 1000, 1000)
    utimesSync(p2, 2000, 2000)
    utimesSync(p3, 3000, 3000)
    pruneCacheDir(lruDir, { maxEntries: 2 })
    assert.equal(existsSync(p1), false)
    assert.equal(existsSync(p2), true)
    assert.equal(existsSync(p3), true)
  })

  it('stores chat handoff in durable outputsDir surviving cache prune, serves /outputs/:name with O_NOFOLLOW symlink rejection, and rejects kind mismatch with 415', async (t) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'inf-outputs-http-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    let downloadBuffer = PNG_BYTES
    const routes = []
    const ctx = {
      get: (name) => (name === 'omnimuxInfluencer'
        ? {
            getSiteBaseUrl: () => 'https://omnimux.ai',
            downloadArtifact: async () => ({ buffer: downloadBuffer, contentType: 'image/png', fileName: 'out.png' }),
          }
        : undefined),
      provide: () => {},
      inject: (_deps, cb) => cb({
        webServer: {
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
        get: () => undefined,
      }),
      tools: { register: () => () => {} },
      systemPrompt: { section: () => () => {} },
      effect: (fn) => (typeof fn === 'function' ? fn() : () => {}),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    }

    const { service } = applyInfluencer(ctx, { home: join(tmpDir, 'dsh-home'), pollIntervalMs: 5 })
    const prefixHandler = routes.find((r) => r.kind === 'prefix').handler

    // 1. Handoff writes to outputsDir and survives pruning cacheDir to zero entries
    const handoffRes = createHttpRes()
    await prefixHandler(createReq('POST', '/omnimux/influencer/chat-handoff', {
      kind: 'image',
      url: 'https://cdn.example/hero.png',
      taskId: 't_out_1',
      title: 'Durable Hero',
    }), handoffRes, { signal: {} })
    assert.equal(handoffRes.statusCode, 200)
    const handoff = JSON.parse(Buffer.concat(handoffRes.bodyChunks).toString('utf8'))
    assert.equal(handoff.ok, true)
    assert.ok(handoff.localPath.startsWith(service.outputsDir))
    assert.match(handoff.fileName, /^handoff-t_out_1-\d+-[0-9a-f]{8}\.png$/)
    assert.equal(handoff.previewUrl, `/omnimux/influencer/outputs/${encodeURIComponent(handoff.fileName)}`)

    writeFileSync(join(service.cacheDir, 'ephemeral.png'), PNG_BYTES)
    pruneCacheDir(service.cacheDir, { maxEntries: 0 })
    assert.equal(existsSync(join(service.cacheDir, 'ephemeral.png')), false)
    assert.equal(existsSync(handoff.localPath), true)

    // 2. GET /outputs/:name serves durable handoff with strict security headers
    const getOutRes = createHttpRes()
    await prefixHandler(createReq('GET', handoff.previewUrl), getOutRes, { signal: {} })
    await new Promise((resolve) => getOutRes.once('finish', resolve))
    assert.equal(getOutRes.statusCode, 200)
    assert.equal(getOutRes.headers['content-type'], 'image/png')
    assert.equal(getOutRes.headers['X-Content-Type-Options'], 'nosniff')
    assert.equal(getOutRes.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal(getOutRes.headers['Cross-Origin-Resource-Policy'], 'same-origin')
    assert.deepEqual(Buffer.concat(getOutRes.bodyChunks), PNG_BYTES)

    // 3. Symlink inside outputsDir (pointing to sibling or outside) rejected as 404 via O_NOFOLLOW
    const insideLink = join(service.outputsDir, 'sym-inside.png')
    symlinkSync(handoff.localPath, insideLink)
    const outsideTarget = join(tmpDir, 'outside.png')
    writeFileSync(outsideTarget, PNG_BYTES)
    const outsideLink = join(service.outputsDir, 'sym-outside.png')
    symlinkSync(outsideTarget, outsideLink)

    const insideLinkRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/outputs/sym-inside.png'), insideLinkRes, { signal: {} })
    assert.equal(insideLinkRes.statusCode, 404)

    const outsideLinkRes = createHttpRes()
    await prefixHandler(createReq('GET', '/omnimux/influencer/outputs/sym-outside.png'), outsideLinkRes, { signal: {} })
    assert.equal(outsideLinkRes.statusCode, 404)

    // 4. Kind mismatch in prepareChatHandoff -> 415
    downloadBuffer = PNG_BYTES
    const mismatchRes = createHttpRes()
    await prefixHandler(createReq('POST', '/omnimux/influencer/chat-handoff', {
      kind: 'video',
      url: 'https://cdn.example/not-a-video.mp4',
      taskId: 't_bad_kind',
    }), mismatchRes, { signal: {} })
    assert.equal(mismatchRes.statusCode, 415)
    assert.equal(JSON.parse(Buffer.concat(mismatchRes.bodyChunks).toString('utf8')).code, 'unsupported-media-type')
  })
})
