import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { apply as applyInfluencer, INFLUENCER_TOOL_NAMES } from './index.js'
import { httpStatusForError } from './errors.js'
import { assertLocalWrite, createHttpHandler, readJsonBody } from './http-routes.js'
import { isDisallowedIp, resolvePublicTarget, sniffMediaFormat } from './uploads.js'

const VALID_PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const VALID_MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom\x00\x00\x02\x00isomiso2', 'latin1'),
])

function createMockHub(home, overrides = {}) {
  const registeredTools = new Map()
  const registeredRoutes = []
  const savedAssets = []
  const mediaCalls = []
  let authState = overrides.authState || { logged_in: true, verified: true, base_url: 'https://omnimux.ai' }
  let pickerResult = overrides.pickerResult || { path: null, paths: [] }

  const catalog = {
    defaults: { image: 'gpt-image-2.5', video: 'seedance-2-5', text: 'gemini-3.8-flash', analysis: 'gemini-3.8-flash' },
    defaultsByOperation: { text_to_image: 'gpt-image-2.5', text_to_video: 'seedance-2-5' },
    image: [
      {
        id: 'gpt-image-2.5',
        label: 'GPT Image 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 4 } },
        operations: [
          { id: 'text_to_image', listed: true, parameters: { aspectRatio: { values: ['3:4', '16:9'] } } },
          { id: 'image_to_image', listed: true, inputs: [{ type: 'image', max: 4 }] },
        ],
        channelGroups: [{ id: 'default', wireGroup: 'default', label: 'Default', default: true, enabled: true }],
      },
    ],
    video: [
      {
        id: 'seedance-2-5',
        label: 'Seedance 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { max: 4 }, referenceVideos: { max: 1 } },
        operations: [
          {
            id: 'video_reference',
            listed: true,
            inputs: [{ type: 'image', max: 4 }, { type: 'video', max: 1 }],
            parameters: { aspectRatio: { values: ['9:16', '16:9'] }, resolution: { values: ['720p'] }, duration: { values: [5, 10] }, sound: { type: 'boolean' } },
          },
        ],
        channelGroups: [{ id: 'seedance-720p', wireGroup: 'seedance-720p', label: '720p', default: true, enabled: true }],
      },
    ],
    text: [
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini Flash',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'] },
        operations: [{ id: 'vision_chat', listed: true }],
        channelGroups: [{ id: 'default', wireGroup: 'default', label: 'Default', default: true, enabled: true }],
      },
    ],
  }

  const services = {
    modelCatalog: { list: () => catalog },
    identity: { status: async () => authState },
    hubEvents: { emit: () => {}, subscribe: () => () => {} },
    nativeFilePicker: { pick: async () => pickerResult },
    imageGenerate: {
      execute: async (req) => {
        mediaCalls.push({ kind: 'image', req })
        writeFileSync(req.dest, VALID_PNG_BYTES)
        return { mode: 'live', taskId: `img_${mediaCalls.length}`, dest: req.dest }
      },
    },
    videoGenerate: {
      execute: async (req) => {
        mediaCalls.push({ kind: 'video', req })
        writeFileSync(req.dest, VALID_MP4_BYTES)
        return { mode: 'live', taskId: `vid_${mediaCalls.length}`, dest: req.dest }
      },
    },
    headlessSkill: {
      run: async ({ skillName, input, reasoning, group }) => {
        assert.equal(typeof input, 'string')
        assert.ok(input.trim().length > 0)
        assert.equal(group, undefined)
        assert.ok(reasoning === undefined || reasoning === 'inherit' || reasoning === 'minimal')
        return {
          model: 'gemini-3.8-flash',
          data: skillName === 'influencer-recreate-analysis'
            ? {
                environment: 'Street',
                lighting: 'Neon',
                cameraPlan: 'Dolly',
                choreography: 'Wave',
                redrawSlots: [{ slotIndex: 1, imagePrompt: 'Portrait in neon alley' }],
              }
            : { prompt: '@image 1 waves in a clean borderless full-frame cinema shot.' },
        }
      },
    },
    assetLibrary: {
      listAssets: async () => [],
      saveTypedAsset: async (payload) => {
        assert.ok(payload.name.length <= 40, `asset name too long: ${payload.name.length}`)
        assert.equal(/[/\u0000-\u001f]/.test(payload.name), false, `illegal char in name: ${payload.name}`)
        const asset = { id: `asset_${savedAssets.length + 1}`, ...payload }
        savedAssets.push(asset)
        return { asset }
      },
    },
  }

  const ctx = {
    tools: {
      register: (def) => {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    webServer: {
      register: (route) => {
        registeredRoutes.push(route)
        return () => {}
      },
    },
    systemPrompt: { section: () => () => {} },
    skills: { registerProvider: () => () => {} },
    get: (name) => services[name],
    inject: (names, cb) => {
      if (names.includes('webServer')) cb(ctx)
      if (names.includes('skills')) cb(ctx)
    },
    effect: (fn) => {
      const dispose = fn?.()
      if (typeof dispose === 'function') return dispose
      return () => {}
    },
  }

  const { service } = applyInfluencer(ctx, { home, releaseChannel: 'development' })
  return {
    registeredTools,
    registeredRoutes,
    savedAssets,
    mediaCalls,
    service,
    setAuthState: (next) => { authState = next },
    setPickerResult: (next) => { pickerResult = next },
  }
}

describe('omnimux-influencer host service, HTTP guards & Agent tools', () => {
  it('registers all 10 tools and skips in production release channel', () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-tools-'))
    try {
      const hub = createMockHub(home)
      assert.deepEqual([...hub.registeredTools.keys()], [...INFLUENCER_TOOL_NAMES])
      assert.equal(hub.registeredRoutes[0].auth, 'required')

      const prodRes = applyInfluencer({ logger: { info: () => {} } }, { home, releaseChannel: 'production' })
      assert.equal(prodRes.disabled, true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('blocks private SSRF URLs, embedded credentials, custom ports, expanded IPv6 private ranges, and SVG/HTML signatures', async () => {
    await assert.rejects(() => resolvePublicTarget('http://127.0.0.1/secret.png'), { code: 'ssrf-blocked' })
    await assert.rejects(() => resolvePublicTarget('http://169.254.169.254/latest/meta-data/'), { code: 'ssrf-blocked' })
    await assert.rejects(() => resolvePublicTarget('https://user:pass@example.com/a.png'), { code: 'ssrf-blocked' })
    await assert.rejects(() => resolvePublicTarget('https://example.com:8080/a.png'), { code: 'ssrf-blocked' })
    await assert.rejects(() => resolvePublicTarget('http://[::127.0.0.1]/a.png'), { code: 'ssrf-blocked' })
    await assert.rejects(
      () => resolvePublicTarget('https://evil.example/video.mp4', async () => [{ address: '10.0.0.5', family: 4 }]),
      { code: 'ssrf-blocked' },
    )
    for (const badIp of ['::127.0.0.1', '64:ff9b::127.0.0.1', '2002:7f00:1::', 'fec0::1', '2001:0::1', 'ff02::1']) {
      assert.equal(isDisallowedIp(badIp), true, `Expected ${badIp} to be disallowed`)
    }
    assert.equal(isDisallowedIp('93.184.216.34'), false)
    assert.equal(isDisallowedIp('2606:2800:220:1:248:1893:25c8:1946'), false)
    assert.equal(sniffMediaFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null)
    assert.equal(sniffMediaFormat(VALID_PNG_BYTES)?.mime, 'image/png')
    assert.equal(sniffMediaFormat(VALID_MP4_BYTES)?.mime, 'video/mp4')
    assert.equal(httpStatusForError({ code: 'name-conflict' }), 409)
    assert.equal(httpStatusForError({ code: 'picker-unsupported' }), 501)
    assert.equal(httpStatusForError({ code: 'picker-failed' }), 502)
  })

  it('enforces auth logged_in=false, HTTP local-write + payload limits, nativeFilePicker {path,paths}, delisted guards, and safe assetLibrary saves', async () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-contracts-'))
    try {
      const { service, setAuthState, setPickerResult } = createMockHub(home)
      const handler = createHttpHandler(service)

      // 1. Canonical logged_in: false blocks generation and surfaces in overview
      setAuthState({ logged_in: false, verified: null, base_url: 'https://omnimux.ai' })
      const signedOutOverview = await service.getOverview()
      assert.equal(signedOutOverview.auth.logged_in, false)
      assert.equal(signedOutOverview.auth.authenticated, false)
      await assert.rejects(
        () => service.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] } }),
        { code: 'auth-required', status: 401 },
      )
      setAuthState({ logged_in: true, verified: true, base_url: 'https://omnimux.ai' })

      // 2. HTTP write guards: same-site, host-port mismatch, credentials, non-root origin
      assert.throws(() => assertLocalWrite({ secFetchSite: 'same-site' }), { code: 'not-local' })
      assert.throws(() => assertLocalWrite({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:9999' }), { code: 'not-local' })
      assert.throws(() => assertLocalWrite({ origin: 'http://user:pass@127.0.0.1:3000' }), { code: 'not-local' })
      assert.throws(() => assertLocalWrite({ origin: 'http://127.0.0.1:3000/subpath' }), { code: 'not-local' })
      assert.doesNotThrow(() => assertLocalWrite({ secFetchSite: 'same-origin', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }))

      // 3. readJsonBody enforces upfront Content-Length and streaming caps with 413
      const lenReq = Readable.from([Buffer.from('{"ok":true}')])
      lenReq.headers = { 'content-length': '99999999' }
      await assert.rejects(() => readJsonBody(lenReq, 1024), { code: 'payload-too-large', status: 413 })
      const streamReq = Readable.from([Buffer.alloc(700, 'a'), Buffer.alloc(700, 'a')])
      streamReq.headers = {}
      await assert.rejects(() => readJsonBody(streamReq, 1024), { code: 'payload-too-large', status: 413 })

      // 4. SVG upload rejected with 415 unsupported-media-type; PNG upload accepted
      const svgUpload = await handler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/upload',
        origin: 'http://127.0.0.1:3000',
        body: {
          dataUrlOrBase64: `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
          filename: 'bad.svg',
          kind: 'image',
        },
      })
      assert.equal(svgUpload.status, 415)

      const validSamplePath = join(home, 'picked-sample.png')
      writeFileSync(validSamplePath, VALID_PNG_BYTES)
      setPickerResult({ path: validSamplePath, paths: [validSamplePath] })
      const pickedOk = await service.pickNativeFile({ kind: 'image' })
      assert.equal(pickedOk.cancelled, false)
      assert.match(pickedOk.item.url, /^\/omnimux\/influencer\/media\/uploads\//)

      setPickerResult({ path: null, paths: [] })
      const pickedCancel = await service.pickNativeFile({ kind: 'image' })
      assert.equal(pickedCancel.cancelled, true)

      // 5. HTTP POST /assets/save rejects arbitrary filePath with 403
      const arbSave = await handler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/assets/save',
        origin: 'http://127.0.0.1:3000',
        body: { filePath: validSamplePath, name: 'External/Forbidden' },
      })
      assert.equal(arbSave.status, 403)

      // 6. delisted sheetImage blocks multiview and delisted recreateImage blocks non-text recreate
      const sheet = await service.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] }, brief: 'hero/one/long/name/that/exceeds/forty/chars/limit/by/far' })
      service.configStore.updateConfig({ roles: { sheetImage: { model: 'removed-image-model' } } })
      await assert.rejects(() => service.generateMultiView({ parentTaskId: sheet.task_id }), { code: 'model-delisted', status: 409 })
      service.configStore.resetRoles(['sheetImage'])

      service.configStore.updateConfig({ roles: { recreateImage: { model: 'removed-redraw-model' } } })
      await assert.rejects(() => service.planRecreate({ characterUrls: [sheet.outputUrl], onlyText: false }), { code: 'model-delisted', status: 409 })
      service.configStore.resetRoles(['recreateImage'])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('rejects cross-origin writes, executes character -> multiview -> assetLibrary save -> confirm delete', async () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-e2e-'))
    try {
      const { registeredTools, service, savedAssets, mediaCalls } = createMockHub(home)
      const handler = createHttpHandler(service)

      const crossSite = await handler.dispatch({
        method: 'PUT',
        url: '/omnimux/influencer/model-config',
        origin: 'https://evil.example',
        body: {},
      })
      assert.equal(crossSite.status, 403)

      const modelPut = await handler.dispatch({
        method: 'PUT',
        url: '/omnimux/influencer/model-config',
        origin: 'http://127.0.0.1:3000',
        body: { roles: { motionVideo: { model: 'seedance-2-5', group: 'seedance-720p' } } },
      })
      assert.equal(modelPut.status, 200)
      assert.equal(modelPut.body.roles.motionVideo.effectiveModel, 'seedance-2-5')

      const overviewRes = await registeredTools.get('influencer_get_overview').execute({})
      assert.equal(
        overviewRes.presets.items.every((item) => item && typeof item === 'object' && typeof item.id === 'string' && !Object.hasOwn(item, '0')),
        true,
        'overview presets must exclude non-object additions strings',
      )

      const sheetRes = await registeredTools.get('influencer_generate_character').execute({
        tier: 'normal',
        selection: { gender: ['female'] },
        brief: 'studio test',
      })
      assert.equal(sheetRes.task.status, 'SUCCESS')

      const bucketStream = await service.uploads.openBucketStream('outputs', basename(sheetRes.task.outputPath))
      assert.equal(bucketStream.size > 0, true)
      assert.equal(bucketStream.fileHandle, undefined, 'openBucketStream must not leave unclosed FileHandle')
      const drained = []
      await new Promise((resolve, reject) => {
        const rs = bucketStream.createStream()
        rs.on('data', (chunk) => drained.push(chunk))
        rs.on('end', resolve)
        rs.on('error', reject)
      })
      assert.equal(Buffer.concat(drained).length, bucketStream.size)

      const mvRes = await registeredTools.get('influencer_generate_multiview').execute({
        parentTaskId: sheetRes.task.task_id,
      })
      assert.equal(mvRes.task.status, 'SUCCESS')
      assert.equal(mvRes.task.parent_task_id, sheetRes.task.task_id)

      const saveAssetRes = await registeredTools.get('influencer_save_asset').execute({
        target: 'asset_library',
        taskId: sheetRes.task.task_id,
        name: 'Studio Star / Very Long Character Name That Exceeds Forty Characters',
      })
      assert.equal(saveAssetRes.ok, true)
      assert.equal(saveAssetRes.asset.id, 'asset_1')
      assert.equal(savedAssets[0].type, 'character')
      assert.ok(savedAssets[0].name.length <= 40)
      assert.equal(savedAssets[0].files.length, 2, 'saves both root portrait and multiview turnaround')

      // Recreate video generation MUST NOT send video reference to Hub videoGenerate
      const recreateVid = await registeredTools.get('influencer_generate_motion').execute({
        mode: 'recreate',
        characterUrls: [sheetRes.task.outputUrl],
        videoUrl: 'https://files.omnimux.ai/influencer/motion/ignored.mp4',
        prompt: '@图 1 smiles smoothly in clean borderless shot',
      })
      assert.equal(recreateVid.task.status, 'SUCCESS')
      const lastVidCall = mediaCalls.find((c) => c.kind === 'video')
      assert.equal(lastVidCall.req.references.some((r) => r.type === 'video'), false)

      await assert.rejects(
        () => registeredTools.get('influencer_delete_task').execute({ taskId: sheetRes.task.task_id, confirm: false }),
        { code: 'confirm-required' },
      )
      const delRes = await registeredTools.get('influencer_delete_task').execute({
        taskId: sheetRes.task.task_id,
        confirm: true,
      })
      assert.equal(delRes.deleted, true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
