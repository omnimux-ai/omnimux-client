import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { apply as applyInfluencer, INFLUENCER_TOOL_NAMES } from './index.js'
import { httpStatusForError } from './errors.js'
import { assertLocalWrite, createHttpHandler, readJsonBody } from './http-routes.js'
import { createInfluencerService } from './service.js'
import { isDisallowedIp, resolvePublicTarget, sniffMediaFormat } from './uploads.js'

const VALID_PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const VALID_HEIC_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypheic\x00\x00\x00\x00mif1heic', 'latin1'),
])
const VALID_HEIF_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x14]),
  Buffer.from('ftypmif1\x00\x00\x00\x00mif1', 'latin1'),
])
const VALID_BMP_BYTES = Buffer.from([0x42, 0x4d, 0x46, 0x00, 0x00, 0x00])
const VALID_TIFF_BYTES = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00])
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

  if (overrides.sheetResolutions) {
    for (const operation of catalog.image[0].operations) {
      operation.parameters = {
        ...operation.parameters,
        resolution: { values: overrides.sheetResolutions },
      }
    }
  }
  if (overrides.motionReferenceLimit !== undefined) {
    const motion = catalog.video.at(0)
    motion.inputCapability.referenceImages.max = overrides.motionReferenceLimit
    motion.operations.at(0).inputs.find((slot) => slot.type === 'image').max = overrides.motionReferenceLimit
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
      listAssets: async ({ type } = {}) => (type ? savedAssets.filter((a) => a.type === type) : [...savedAssets]),
      getAsset: (id) => savedAssets.find((a) => a.id === id) || null,
      findBySource: (source) => savedAssets.find((a) => String(a.source) === String(source)) || null,
      saveTypedAsset: async (payload) => {
        assert.ok(payload.name.length <= 40, `asset name too long: ${payload.name.length}`)
        assert.equal(/[/\u0000-\u001f]/.test(payload.name), false, `illegal char in name: ${payload.name}`)
        assert.equal(typeof payload.source, 'string', 'source must be string for omnimux-assets compatibility')
        const files = (payload.files || []).map((f, idx) => ({
          id: `file_${savedAssets.length + 1}_${idx + 1}`,
          real_path: typeof f === 'string' ? f : f.real_path,
          original_name: typeof f === 'string' ? basename(f) : f.original_name,
          kind: 'image',
          size: 68,
        }))
        const asset = { id: `asset_${savedAssets.length + 1}`, ...payload, files, cover: files[0] || null }
        savedAssets.push(asset)
        return { asset }
      },
      attachFiles: async ({ assetId, files }) => {
        const asset = savedAssets.find((a) => a.id === assetId)
        assert.ok(asset, `asset ${assetId} must exist before attachFiles`)
        for (const f of files || []) {
          asset.files.push({
            id: `file_${asset.id}_${asset.files.length + 1}`,
            real_path: typeof f === 'string' ? f : f.real_path,
            original_name: typeof f === 'string' ? basename(f) : f.original_name,
            kind: 'image',
            size: 68,
          })
        }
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

  const { service } = applyInfluencer(ctx, {
    home,
    releaseChannel: overrides.releaseChannel ?? 'development',
    resolver: overrides.resolver,
  })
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
  it('registers all 10 tools across development and production release channels', () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-tools-'))
    const prodHome = mkdtempSync(join(tmpdir(), 'inf-tools-prod-'))
    try {
      const hub = createMockHub(home)
      assert.deepEqual([...hub.registeredTools.keys()], [...INFLUENCER_TOOL_NAMES])
      assert.equal(hub.registeredRoutes[0].auth, 'required')

      const prodHub = createMockHub(prodHome, { releaseChannel: 'production' })
      assert.deepEqual([...prodHub.registeredTools.keys()], [...INFLUENCER_TOOL_NAMES])
      assert.equal(prodHub.registeredRoutes[0].auth, 'required')
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(prodHome, { recursive: true, force: true })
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
      assert.equal(sheetRes.task.assetId, 'asset_1')
      assert.equal(savedAssets.length, 1)
      assert.equal(savedAssets[0].type, 'character')
      assert.equal(savedAssets[0].files.length, 1)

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
      assert.equal(mvRes.task.assetId, 'asset_1')
      assert.equal(savedAssets.length, 1, 'multiview attaches to existing root asset without duplicate')
      assert.equal(savedAssets[0].files.length, 2, 'auto-attaches multiview turnaround to root asset')

      const saveAssetRes = await registeredTools.get('influencer_save_asset').execute({
        target: 'asset_library',
        taskId: sheetRes.task.task_id,
        name: 'Studio Star / Very Long Character Name That Exceeds Forty Characters',
      })
      assert.equal(saveAssetRes.ok, true)
      assert.equal(saveAssetRes.alreadySaved, true)
      assert.equal(saveAssetRes.asset.id, 'asset_1')
      assert.equal(savedAssets.length, 1, 'manual save after auto-ingest must be idempotent')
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

  it('sniffs HEIC/HEIF/BMP/TIFF accurately and enforces contract limits on upload, pickNativeFile, and generation', async () => {
    assert.equal(sniffMediaFormat(VALID_HEIC_BYTES)?.mime, 'image/heic')
    assert.equal(sniffMediaFormat(VALID_HEIC_BYTES)?.kind, 'image')
    assert.equal(sniffMediaFormat(VALID_HEIF_BYTES)?.mime, 'image/heif')
    assert.equal(sniffMediaFormat(VALID_BMP_BYTES)?.mime, 'image/bmp')
    assert.equal(sniffMediaFormat(VALID_TIFF_BYTES)?.mime, 'image/tiff')

    const home = mkdtempSync(join(tmpdir(), 'inf-media-enforce-'))
    try {
      const pickerRequests = []
      const catalog = {
        defaults: { image: 'strict-img', video: 'no-vid-model', text: 'gemini-3.8-flash', analysis: 'gemini-3.8-flash' },
        image: [
          {
            id: 'strict-img',
            label: 'Strict Image',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 1 } },
            operations: [
              { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }], parameters: { resolution: { values: ['1k', '2k', '4k'] } } },
              {
                id: 'multi_reference',
                parameters: { resolution: { values: ['1k', '2k', '4k'] } },
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt' },
                  {
                    slot: 'reference_image',
                    type: 'image',
                    role: 'reference',
                    min: 0,
                    max: 1,
                    allowedMimes: ['image/png', 'image/jpeg'],
                    maxSizeMb: 0.001,
                  },
                ],
              },
            ],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
          {
            id: 't2i-only-img',
            label: 'Text Only Image',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text'] },
            operations: [{ id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] }],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
        ],
        video: [
          {
            id: 'no-vid-model',
            label: 'No Video Ref',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 2 } },
            operations: [
              {
                id: 'video_multi_ref',
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt' },
                  {
                    slot: 'reference_images',
                    type: 'image',
                    role: 'reference',
                    min: 0,
                    max: 2,
                    allowedMimes: ['image/png', 'image/heic'],
                    maxSizeMb: 20,
                  },
                ],
              },
            ],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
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
            operations: [
              {
                id: 'chat',
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt' },
                  { slot: 'image', type: 'image', role: 'reference', max: 10, allowedMimes: ['image/png', 'image/heic'] },
                  { slot: 'video', type: 'video', role: 'reference', max: 1, allowedMimes: ['video/mp4'] },
                ],
              },
            ],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
        ],
      }

      const { registeredTools } = createMockHub(home)
      let nextPickPath = null
      const strictService = createInfluencerService({
        home: join(home, 'strict-store'),
        getService: (name) => {
          if (name === 'modelCatalog') return { list: () => catalog }
          if (name === 'identity') return { status: async () => ({ logged_in: true, verified: true, base_url: 'https://omnimux.ai' }) }
          if (name === 'hubEvents') return { emit: () => {}, subscribe: () => () => {} }
          if (name === 'nativeFilePicker') {
            return {
              pick: async (_kind, opts) => {
                pickerRequests.push(opts)
                return nextPickPath ? { path: nextPickPath, paths: [nextPickPath] } : { path: null, paths: [] }
              },
            }
          }
          if (name === 'imageGenerate') return { execute: async (req) => ({ mode: 'live', dest: req.dest }) }
          if (name === 'videoGenerate') return { execute: async (req) => ({ mode: 'live', dest: req.dest }) }
          return undefined
        },
      })
      const strictHandler = createHttpHandler(strictService)
      const ov = await strictService.getOverview()
      assert.equal(ov.mediaContracts.design.image.max, 1)
      assert.deepEqual(ov.mediaContracts.design.image.allowedMimes, ['image/png', 'image/jpeg'])
      assert.equal(ov.mediaContracts.motion.video.supported, false)

      // 1. /upload rejects HEIC against strict-img design contract (png/jpeg only) with 415
      const badMimeUpload = await strictHandler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/upload',
        origin: 'http://127.0.0.1:3000',
        body: {
          dataUrlOrBase64: `data:image/heic;base64,${VALID_HEIC_BYTES.toString('base64')}`,
          filename: 'photo.heic',
          kind: 'image',
          target: 'design',
        },
      })
      assert.equal(badMimeUpload.status, 415)

      // 2. /upload allows HEIC in motion mode (no-vid-model allows png/heic), and /pick-file forwards dynamic extensions
      const okHeicUpload = await strictHandler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/upload',
        origin: 'http://127.0.0.1:3000',
        body: {
          dataUrlOrBase64: `data:image/heic;base64,${VALID_HEIC_BYTES.toString('base64')}`,
          filename: 'photo.heic',
          kind: 'image',
          target: 'motion',
        },
      })
      assert.equal(okHeicUpload.status, 200)
      assert.equal(okHeicUpload.body.item.mime, 'image/heic')

      const bigSample = join(home, 'oversize.png')
      writeFileSync(bigSample, Buffer.concat([VALID_PNG_BYTES, Buffer.alloc(2048, 1)]))
      nextPickPath = bigSample
      const pickTooLarge = await strictHandler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/pick-file',
        origin: 'http://127.0.0.1:3000',
        body: { kind: 'image', target: 'design' },
      })
      assert.equal(pickTooLarge.status, 413)
      assert.deepEqual(pickerRequests[0].extensions, ['png', 'jpg', 'jpeg'])

      // 3. /pick-file rejects unsupported video slot on no-vid-model (400) before invoking picker
      const pickVidUnsupported = await strictHandler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/pick-file',
        origin: 'http://127.0.0.1:3000',
        body: { kind: 'video', target: 'motion' },
      })
      assert.equal(pickVidUnsupported.status, 400)
      assert.equal(pickerRequests.length, 1)

      // 4. Over-limit images in /generate/motion returns 400 instead of truncating, and unsupported video returns 400
      const p1 = okHeicUpload.body.item.url
      const overImgMotion = await strictHandler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/generate/motion',
        origin: 'http://127.0.0.1:3000',
        body: { mode: 'motion', characterUrls: [p1, p1, p1], prompt: '@image 1 moves' },
      })
      assert.equal(overImgMotion.status, 400)
      assert.match(overImgMotion.body.message, /at most 2/i)

      const vidSample = join(home, 'ref.mp4')
      writeFileSync(vidSample, VALID_MP4_BYTES)
      const badVidMotion = await strictHandler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/generate/motion',
        origin: 'http://127.0.0.1:3000',
        body: { mode: 'motion', characterUrls: [p1], videoUrl: vidSample, prompt: '@image 1 moves' },
      })
      assert.equal(badVidMotion.status, 400)

      // 5. Switch sheetImage to text-only model -> generateCharacterSheet with referenceImage rejects with 400
      strictService.updateModelConfig({ roles: { sheetImage: { model: 't2i-only-img', group: 'default' } } })
      await assert.rejects(
        () => strictService.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] }, referenceImage: p1 }),
        { code: 'invalid-input', status: 400 },
      )
      assert.ok(registeredTools.size > 0)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('rejects spoofed local files and out-of-range video duration, enforces motionPlanner contracts, supports multi_reference multiview, and preserves onlyText on generate/retry', async () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-p1-regressions-'))
    try {
      const imageCalls = []
      const skillCalls = []
      const videoCalls = []
      const registeredTools = new Map()
      const catalog = {
        defaults: { image: 'multiref-img', video: 'motion-wide', text: 'planner-strict', analysis: 'planner-strict' },
        image: [
          {
            id: 'multiref-img',
            label: 'MultiRef Only Image',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 4 } },
            operations: [
              { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }], parameters: { resolution: { values: ['1k', '2k', '4k'] } } },
              {
                id: 'multi_reference',
                parameters: { resolution: { values: ['1k', '2k', '4k'] } },
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt' },
                  {
                    slot: 'reference_image',
                    type: 'image',
                    role: 'reference',
                    min: 0,
                    max: 4,
                    allowedMimes: ['image/png', 'image/jpeg'],
                    maxSizeMb: 5,
                  },
                ],
              },
            ],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
          {
            id: 't2i-img',
            label: 'Text Only Image',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text'] },
            operations: [{ id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] }],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
        ],
        video: [
          {
            id: 'motion-wide',
            label: 'Wide Motion Video',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { max: 15 }, referenceVideos: { max: 1 } },
            operations: [
              {
                id: 'video_multi_ref',
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt' },
                  { slot: 'images', type: 'image', role: 'reference', min: 0, max: 15, allowedMimes: ['image/png', 'image/bmp', 'image/heic'], maxSizeMb: 30 },
                  { slot: 'video', type: 'video', role: 'reference', min: 0, max: 1, allowedMimes: ['video/mp4'], maxSizeMb: 200, minDurationSec: 2, maxDurationSec: 15 },
                ],
              },
            ],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
        ],
        text: [
          {
            id: 'planner-strict',
            label: 'Strict Planner',
            selectable: true,
            visible: true,
            executionStatus: 'ready',
            inputCapability: { modalities: ['text', 'image', 'video'] },
            operations: [
              {
                id: 'vision_chat',
                inputs: [
                  { slot: 'prompt', type: 'text', role: 'prompt' },
                  { slot: 'images', type: 'image', role: 'reference', max: 2, allowedMimes: ['image/png', 'image/heic'], maxSizeMb: 20 },
                  { slot: 'video', type: 'video', role: 'reference', max: 1, allowedMimes: ['video/mp4'], maxSizeMb: 0.001, maxDurationSec: 15 },
                ],
              },
            ],
            channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
          },
        ],
      }

      let inspectedDuration = 25
      const svc = createInfluencerService({
        home: join(home, 'store'),
        getService: (name) => {
          if (name === 'modelCatalog') return { list: () => catalog }
          if (name === 'identity') return { status: async () => ({ logged_in: true, verified: true, base_url: 'https://omnimux.ai' }) }
          if (name === 'hubEvents') return { emit: () => {}, subscribe: () => () => {} }
          if (name === 'mediaInspect') return { inspect: async () => ({ durationSec: inspectedDuration }) }
          if (name === 'imageGenerate') {
            return {
              execute: async (req) => {
                imageCalls.push(req)
                writeFileSync(req.dest, VALID_PNG_BYTES)
                return { mode: 'live', dest: req.dest }
              },
            }
          }
          if (name === 'videoGenerate') {
            return {
              execute: async (req) => {
                videoCalls.push(req)
                writeFileSync(req.dest, VALID_MP4_BYTES)
                return { mode: 'live', dest: req.dest }
              },
            }
          }
          if (name === 'headlessSkill') {
            return {
              run: async (req) => {
                skillCalls.push(req)
                return { model: 'planner-strict', data: { prompt: '@image 1 moves cleanly' } }
              },
            }
          }
          return undefined
        },
      })
      applyInfluencer({
        service: { get: () => undefined, register: () => {} },
        tools: { register: (def) => { registeredTools.set(def.name, def); return () => {} } },
        routes: { register: () => () => {} },
        config: { get: () => ({}) },
        logger: {},
      }, {})
      const handler = createHttpHandler(svc)
      const uploadsDir = svc.configStore.dirs.uploadsDir

      // 1. Spoofed non-media .png rejected with 415 even on local path (P1.5)
      writeFileSync(join(uploadsDir, 'spoof.png'), '<html>not an image</html>')
      await assert.rejects(
        () => svc.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] }, referenceImage: '/omnimux/influencer/media/uploads/spoof.png' }),
        { code: 'unsupported-media-type', status: 415 },
      )

      // 2. Local video failing maxDurationSec via mediaInspect rejected with 400 (P1.5)
      writeFileSync(join(uploadsDir, 'too-long.mp4'), VALID_MP4_BYTES)
      await assert.rejects(
        () => svc.generateMotionVideo({ mode: 'motion', videoUrl: '/omnimux/influencer/media/uploads/too-long.mp4', prompt: 'dance' }),
        { code: 'invalid-media', status: 400 },
      )
      inspectedDuration = 8

      // 3. runMultiView uses multi_reference when sheetImage lacks image_to_image, and rejects when slot disabled (P1.3)
      const sheet = await svc.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] } })
      const mv = await svc.generateMultiView({ parentTaskId: sheet.task_id })
      assert.equal(mv.status, 'SUCCESS')
      assert.equal(imageCalls.at(-2).resolution, '2k')
      assert.equal(imageCalls.at(-1).resolution, '2k')
      assert.equal(imageCalls.at(-1).operation, 'multi_reference')

      svc.updateModelConfig({ roles: { sheetImage: { model: 't2i-img', group: 'default' } } })
      await assert.rejects(
        () => svc.generateMultiView({ parentTaskId: sheet.task_id }),
        { code: 'invalid-input', status: 400 },
      )
      svc.resetModelConfig()

      // 4. influencer_generate_motion accepts onlyText:true (HEIC valid in recreateOnlyText, rejected 415 otherwise) + retryTask preserves it (P1.2 & P2.2)
      writeFileSync(join(uploadsDir, 'ref.heic'), VALID_HEIC_BYTES)
      const heicUrl = '/omnimux/influencer/media/uploads/ref.heic'
      const genMotionDef = registeredTools.get('influencer_generate_motion')
      assert.equal(Boolean(genMotionDef?.parameters?.properties?.onlyText), true)

      const failRecreatePlan = await handler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/plan/recreate',
        origin: 'http://127.0.0.1:3000',
        body: { onlyText: false, characterUrls: [heicUrl], userPrompt: 'dance' },
      })
      assert.equal(failRecreatePlan.status, 415)

      const failStrictRecreate = await handler.dispatch({
        method: 'POST',
        url: '/omnimux/influencer/generate/motion',
        origin: 'http://127.0.0.1:3000',
        body: { mode: 'recreate', onlyText: false, characterUrls: [heicUrl], prompt: '@image 1 moves' },
      })
      assert.equal(failStrictRecreate.status, 415)

      const okRecreateTool = await svc.generateMotionVideo({
        mode: 'recreate',
        onlyText: true,
        characterUrls: [heicUrl],
        prompt: '@image 1 moves',
      })
      assert.equal(okRecreateTool.status, 'SUCCESS')
      const retried = await svc.retryTask(okRecreateTool.task_id)
      assert.equal(retried.status, 'SUCCESS')
      assert.equal(JSON.parse(retried.properties.input).only_text, true)

      // 5. planMotion reverse rejects oversize video for planner with 413; rewrite filters excess/BMP/oversize video (P1.4)
      writeFileSync(join(uploadsDir, 'over-planner.mp4'), Buffer.concat([VALID_MP4_BYTES, Buffer.alloc(2048, 1)]))
      writeFileSync(join(uploadsDir, 'p1.png'), VALID_PNG_BYTES)
      writeFileSync(join(uploadsDir, 'p2.png'), VALID_PNG_BYTES)
      writeFileSync(join(uploadsDir, 'p3.png'), VALID_PNG_BYTES)
      writeFileSync(join(uploadsDir, 'b1.bmp'), VALID_BMP_BYTES)
      const overPlannerVid = '/omnimux/influencer/media/uploads/over-planner.mp4'
      const p1 = '/omnimux/influencer/media/uploads/p1.png'
      const p2 = '/omnimux/influencer/media/uploads/p2.png'
      const p3 = '/omnimux/influencer/media/uploads/p3.png'
      const b1 = '/omnimux/influencer/media/uploads/b1.bmp'

      await assert.rejects(
        () => svc.planMotion({ action: 'reverse', mode: 'motion', videoUrl: overPlannerVid }),
        { code: 'payload-too-large', status: 413 },
      )
      assert.equal(skillCalls.length, 0)

      await svc.planMotion({
        action: 'rewrite',
        mode: 'motion',
        characterUrls: [p1, b1, p2, p3],
        videoUrl: overPlannerVid,
        userPrompt: 'dance',
      })
      assert.equal(skillCalls.length, 1)
      const rewrittenPayload = JSON.parse(skillCalls[0].input)
      assert.equal(rewrittenPayload.referenceSummary.imageCount, 2)
      assert.equal(rewrittenPayload.referenceSummary.hasVideo, false)
      assert.equal(skillCalls[0].references.length, 2)
      assert.equal(videoCalls.length, 2)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('#636 property: auth and quota failures retain their code and HTTP status across generation and retry routes', async () => {
    let failure
    const handler = createHttpHandler({
      async generateCharacterSheet() { throw failure },
      async generateMultiView() { throw failure },
      async generateMotionVideo() { throw failure },
      async retryTask() { throw failure },
    })

    const failures = [
      ['needs-omnimux', 401, '请先登录 OmniMux。'],
      ['quota-exceeded', 402, '当前操作需要更多额度'],
    ]
    for (const [code, status, localizedMessage] of failures) {
      for (const message of [localizedMessage, 'Action cannot continue']) {
        failure = Object.assign(new Error(message), { code })
        assert.equal(httpStatusForError(failure), status, code)
        for (const route of ['/generate/character', '/generate/multiview', '/generate/motion', '/tasks/t1/retry']) {
          const response = await handler.dispatch({
            method: 'POST', url: `/omnimux/influencer${route}`, host: '127.0.0.1:3000', body: {},
          })
          assert.equal(response.status, status, `${route} ${code}`)
          assert.equal(response.body.error, code, route)
        }
      }
    }
  })

  it('#598 property: character sheet and multiview use the declared 2K spelling when the effective contract offers that resolution', async () => {
    for (const sheetResolutions of [['1k', '2k', '4k'], ['4K', '2K', '1K'], ['1k', '4k'], []]) {
      const home = mkdtempSync(join(tmpdir(), 'influencer-resolution-'))
      try {
        const { service, mediaCalls } = createMockHub(home, { sheetResolutions })
        const sheet = await service.generateCharacterSheet({ tier: 'normal', selection: { gender: ['female'] } })
        const multiview = await service.generateMultiView({ parentTaskId: sheet.task_id })
        assert.equal(multiview.status, 'SUCCESS')
        const expected = sheetResolutions.find((value) => value === '2k' || value === '2K')
        assert.deepEqual(mediaCalls.map(({ req }) => req.resolution), [expected, expected])
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  })

  it('#606 property: an Asset Library preview selected as a character reference resolves to its managed file or cover', async () => {
    const selectedFile = fc.record({ id: fc.nat(1000), fileCount: fc.integer({ min: 1, max: 4 }), explicit: fc.boolean() })
    await fc.assert(fc.asyncProperty(selectedFile, async ({ id, fileCount, explicit }) => {
      const home = mkdtempSync(join(tmpdir(), 'influencer-library-ref-'))
      try {
        const { savedAssets, service, mediaCalls } = createMockHub(home, { resolver: async () => [] })
        service.updateModelConfig({ siteOrigin: 'https://market.example.test' })
        const files = Array.from({ length: fileCount }, (_, index) => {
          const path = join(home, `reference-${index}.png`)
          writeFileSync(path, VALID_PNG_BYTES)
          return { id: `file_${index}`, real_path: path, kind: 'image' }
        })
        const asset = { id: `asset_${id}`, type: 'image', files, cover: files[0] }
        savedAssets.push(asset)
        const expected = explicit ? files.at(-1) : asset.cover
        const search = new URLSearchParams({ id: asset.id })
        if (explicit) search.set('file', expected.id)
        const task = await service.generateCharacterSheet({
          tier: 'normal',
          selection: { gender: ['female'] },
          referenceImage: `/omnimux/assets/library/preview?${search}`,
        })
        assert.equal(task.status, 'SUCCESS')
        assert.equal(mediaCalls[0].req.references[0].pathOrUrl, expected.real_path)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }), { seed: 606, numRuns: 12, examples: [[{ id: 1, fileCount: 2, explicit: true }]] })
  })

  it('#595 property: a motion draft submits every reference in order up to the selected model limit and rejects an overflow before dispatch', async () => {
    for (const limit of [4, 2, 6]) {
      const home = mkdtempSync(join(tmpdir(), 'influencer-reference-limit-'))
      try {
        const { service, mediaCalls } = createMockHub(home, { motionReferenceLimit: limit })
        const files = Array.from({ length: limit + 1 }, (_, index) => {
          const name = `character-${index}.png`
          const path = join(service.configStore.dirs.uploadsDir, name)
          writeFileSync(path, VALID_PNG_BYTES)
          return { path, url: `/omnimux/influencer/media/uploads/${name}` }
        })
        const prompt = 'Characters walk across the room'
        const admitted = files.slice(0, limit)
        await service.generateMotionVideo({ mode: 'motion', characterUrls: admitted.map((file) => file.url), prompt })
        assert.deepEqual(mediaCalls.at(-1).req.references.map((ref) => ref.pathOrUrl), admitted.map((file) => realpathSync(file.path)))
        const priorCalls = mediaCalls.length
        await assert.rejects(
          () => service.generateMotionVideo({ mode: 'motion', characterUrls: files.map((file) => file.url), prompt }),
          (error) => error.code === 'invalid-input' && error.message.includes(`accepts at most ${limit}`),
        )
        assert.equal(mediaCalls.length, priorCalls)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  })
})
