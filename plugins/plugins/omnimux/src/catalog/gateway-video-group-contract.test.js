import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setCurrentSnapshotResolver } from './cloud/current.js'
import { normalizePricingPayload } from './cloud/snapshot.js'
import { guardSubmit } from './contract/submit-guard/index.js'
import { buildModelCatalog } from './list.js'
import { getRuntimeContractIndex } from './runtime-index.js'
import { executeOmnimuxVideo } from '../media/video.js'

// Additional consumer edge cases use an ID absent from local model registries.
const MODEL = 'atlas-fixture-71'
const KEY = 'sk-fixture-only'
const GATEWAY_BASE = 'https://gateway.example.test/v1'
const FIRST_FRAME = 'https://media.example.test/frame.png'
const VIDEO = 'https://media.example.test/result.mp4'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

function makeTestMp4(durationSec = 3) {
  const ftyp = Buffer.from([
    0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
    0x69, 0x73, 0x6f, 0x6d,
  ])
  const mvhd = Buffer.alloc(28)
  mvhd.writeUInt32BE(28, 0)
  mvhd.write('mvhd', 4, 'ascii')
  mvhd.writeUInt32BE(1000, 20)
  mvhd.writeUInt32BE(Math.round(durationSec * 1000), 24)
  const moov = Buffer.alloc(8 + mvhd.length)
  moov.writeUInt32BE(moov.length, 0)
  moov.write('moov', 4, 'ascii')
  mvhd.copy(moov, 8)
  return Buffer.concat([ftyp, moov])
}

function makeTestMp3(frameCount = 100) {
  const frame = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)])
  return Buffer.concat(Array.from({ length: frameCount }, () => frame))
}

const TEST_MP4 = makeTestMp4(3)
const TEST_MP3 = makeTestMp3(100)

function operation(id, modeKind, inputs, parameters = []) {
  return {
    id, modeKind, executable: true,
    inputs: [{ type: 'text', slot: 'prompt', required: true }, ...inputs],
    parameters, output: { type: 'video', formats: ['mp4'] },
  }
}

const frame = { type: 'image', slot: 'first_frame', role: 'first_frame', required: true, min: 1, max: 1, allowedMimes: ['image/png'] }
const ref = (max) => ({ type: 'image', slot: 'reference_images', role: 'reference', required: true, min: 1, max })
const variant = (duration, aspectRatio, resolution) => [
  { name: 'duration', type: 'integer', fixed: duration },
  { name: 'aspect_ratio', type: 'enum', enum: [aspectRatio], default: aspectRatio },
  ...(resolution ? [{ name: 'resolution', type: 'enum', enum: [resolution] }] : []),
]

function groupedResponse() {
  const firstFrame = operation('first_frame', 'first_frame', [frame], variant(10, 'adaptive'))
  const multi = (max) => operation('video_multi_ref', 'image_reference', [ref(max)], variant(5, '16:9'))
  const nativeFrame = (duration, resolution) => ({
    ...operation('first_frame', 'first_frame', [frame], variant(duration, 'adaptive', resolution)),
    gateway_protocol: 'video_generations',
  })
  return {
    data: [{
      model_name: MODEL, display_name: 'Synthetic Atlas',
      billing_mode: 'per_task', model_price: 0.2,
      enable_groups: ['budget', 'premium', 'forbidden', 'empty', 'unknown', 'auto'],
      contract: {
        family: 'video', schemaVersion: '2.0', contractVersion: 'fixture-contract-v2',
        gateway_protocol: 'openai_video', operations: [firstFrame, multi(6)],
      },
      effective_video: {
        version: 'fixture-effective-v1',
        groups: {
          budget: [nativeFrame(10, '1080p'), nativeFrame(5, '720p'), { ...multi(2), gateway_protocol: 'video_generations' }],
          premium: [firstFrame, multi(6)],
          forbidden: [firstFrame],
          empty: [],
          unknown: [{ ...firstFrame, gateway_protocol: 'future-video' }],
          auto: [firstFrame],
        },
      },
    }],
    usable_group: { budget: 'Budget', premium: 'Premium', empty: 'Empty', unknown: 'Unknown', auto: 'Automatic' },
    group_ratio: { budget: 0.5, premium: 2, forbidden: 1, empty: 1, unknown: 1, auto: 1 },
  }
}

function snapshotOf(payload = groupedResponse()) {
  return normalizePricingPayload(payload).snapshot
}

function validate(snapshot, request, options = {}) {
  return guardSubmit({
    model: MODEL, group: 'premium', operation: 'first_frame', prompt: 'fixture',
    assets: [{ type: 'image', role: 'first_frame', mime: 'image/png', pathOrUrl: FIRST_FRAME }],
    ...request,
  }, {
    index: getRuntimeContractIndex({ snapshot }).index,
    snapshot,
    seam: 'videoGenerate',
    outputType: 'video',
    ...options,
  })
}

// Exact HTTP fixture bytes produced by gateway PR #76. See the testdata README.
async function readProducerFixture(file, hash, model, effectiveVersion) {
  const bytes = await readFile(new URL(`./testdata/gateway-grouped-video/${file}`, import.meta.url))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
  const response = JSON.parse(bytes)
  const pricing = response['/api/pricing']
  const row = pricing.data.find((entry) => entry.model_name === model)
  assert.deepEqual(row.effective_video, response[`/api/model_contract/${model}`].data.effective_video)
  assert.equal(row.effective_video.version, effectiveVersion)
  return snapshotOf(pricing)
}

const MODEL_NATIVE = 'example-group-video'
const MODEL_MIXED = 'example-mixed-video'
const sameProtocolSnapshot = () => readProducerFixture('catalog.json',
  '47e93b12896a9e5b38f0fef000a9436ddd495978b01f9a33f652ce42f4b6237a', MODEL_NATIVE, 'e086f5bb6394f409')
const mixedProtocolSnapshot = () => readProducerFixture('mixed-catalog.json',
  '705177ba7ec0cb0cdd220eae99fdabbcfbfe49d1f884684acdb75b49ee7e9d2a', MODEL_MIXED, '58cff3fa201d19bf')

test('the gateway-generated examples retain whole group variants and required parameters without defaults', async () => {
  for (const [model, snapshot] of [[MODEL_NATIVE, await sameProtocolSnapshot()], [MODEL_MIXED, await mixedProtocolSnapshot()]]) {
    const item = buildModelCatalog({ snapshot, env: {} }).video.find((row) => row.id === model)
    assert.equal(item.selectable, true)
    assert.deepEqual(item.channelGroups.map((group) => group.id), ['default', 'narrow'])
    const firstFrame = item.channelGroups[0].effectiveOperations.find((op) => op.id === 'first_frame')
    assert.equal(firstFrame.parameters.duration.defaultValue, 4)
    const request = { model, group: 'default', operation: 'first_frame' }
    const defaulted = validate(snapshot, request)
    assert.equal(defaulted.ok, true, defaulted.message)
    assert.equal(defaulted.vendorPayload.duration, 4)
    assert.match(validate(snapshot, { ...request, duration: 7 }).message, /duration.*outside/)
    assert.equal(validate(snapshot, { ...request, group: 'fixture-hidden', duration: 5 }).ok, false)
    const accepted = validate(snapshot, { ...request, duration: 5 })
    assert.equal(accepted.ok, true, accepted.message)
    assert.equal(accepted.operation.gatewayProtocol, 'video_generations')
    assert.deepEqual(accepted.vendorPayload, {
      prompt: 'fixture', operation: 'first_frame', duration: 5, size: 'adaptive', output_format: 'mp4',
      image_with_roles: [{ url: FIRST_FRAME, role: 'first_frame' }],
    })
  }

  const snapshot = await sameProtocolSnapshot()
  const assets = [1, 2, 3].map((number) => ({
    type: 'image', role: 'reference', mime: 'image/png', pathOrUrl: `https://media.example.test/ref-${number}.png`,
  }))
  const request = { model: MODEL_NATIVE, group: 'default', operation: 'video_multi_ref', duration: 5, assets }
  const accepted = validate(snapshot, { ...request, resolution: '480p' })
  assert.equal(accepted.ok, true, accepted.message)
  assert.equal(validate(snapshot, { ...request, resolution: '720p' }).ok, false)
  assert.equal(validate(snapshot, { ...request, group: 'narrow', resolution: '480p' }).ok, false)
})

test('deferring a managed visual prompt keeps required parameters, media and upstream-only text', async () => {
  const snapshot = await mixedProtocolSnapshot()
  const request = { model: MODEL_MIXED, group: 'default', operation: 'first_frame', prompt: '' }
  const options = { deferVisualPrompt: true }
  const defaultedPlan = validate(snapshot, request, options)
  assert.equal(defaultedPlan.ok, true, defaultedPlan.message)
  assert.equal(defaultedPlan.vendorPayload.duration, 4)
  assert.equal(validate(snapshot, { ...request, assets: [] }, options).code, 'min_unsatisfied')
  assert.equal(validate(snapshot, { ...request, duration: 5 }, options).ok, true)

  const requiredRatio = groupedResponse()
  const [reqOp] = requiredRatio.data[0].effective_video.groups.premium
  reqOp.parameters = [
    { name: 'duration', type: 'integer', required: true, minimum: 5, maximum: 12, step: 1 },
    { name: 'aspect_ratio', type: 'enum', required: true, enum: ['16:9', '9:16'] },
  ]
  requiredRatio.data[0].effective_video.groups.premium = [reqOp]
  const missingRatio = validate(snapshotOf(requiredRatio), { prompt: '' }, options)
  assert.equal(missingRatio.ok, false)
  assert.equal(missingRatio.details.field, 'aspectRatio')
  assert.match(missingRatio.message, /请设置参数「比例」/)

  const upstreamOnly = groupedResponse()
  const [firstFrame] = upstreamOnly.data[0].effective_video.groups.premium
  firstFrame.inputs[0] = { ...firstFrame.inputs[0], source: 'upstream_edge' }
  assert.equal(validate(snapshotOf(upstreamOnly), { prompt: '' }, options).code, 'prompt_required')
})

test('gateway-only id projects only authorized and supported groups with complete variants', () => {
  const catalog = buildModelCatalog({ snapshot: snapshotOf(), env: {} })
  for (const rows of [catalog.models, catalog.video]) {
    const model = rows.find((entry) => entry.id === MODEL)
    assert.equal(model.selectable, true)
    assert.equal(model.effectiveVideoVersion, 'fixture-effective-v1')
    assert.deepEqual(model.channelGroups.map((group) => [group.id, group.label, group.pricing.groupRatio]), [
      ['budget', 'Budget', 0.5], ['premium', 'Premium', 2],
    ])
    const [budget, premium] = model.channelGroups
    assert.deepEqual(budget.effectiveOperations.filter((op) => op.id === 'first_frame').map((op) => [
      op.parameters.duration.defaultValue, op.parameters.resolution.defaultValue,
    ]), [[10, '1080p'], [5, '720p']])
    assert.equal(premium.effectiveOperations[0].gatewayProtocol, 'openai_video')
    assert.equal(budget.effectiveOperations[0].gatewayProtocol, 'video_generations')
    assert.deepEqual([budget, premium].map((group) => group.effectiveOperations
      .find((op) => op.id === 'video_multi_ref').inputs.find((input) => input.role === 'reference').max), [2, 6])
  }
})

test('native video sound exposes the full boolean domain and keeps fixed sound noninteractive', () => {
  for (const [parameter, selectable] of [
    [{ type: 'boolean', default: false }, true],
    [{ type: 'boolean', enum: [true, false], default: false }, true],
    [{ type: 'enum', enum: [false, true], default: false }, true],
    [{ type: 'boolean', fixed: false }, false],
    [{ type: 'enum', fixed: false, enum: [false] }, false],
    [{ type: 'boolean', enum: [false] }, false],
  ]) {
    const response = groupedResponse()
    const [native] = response.data[0].effective_video.groups.budget
    native.parameters.push({ name: 'generate_audio', ...parameter })
    response.data[0].effective_video.groups.budget = [native]
    const snapshot = snapshotOf(response)
    const model = buildModelCatalog({ snapshot, env: {} }).video.find((row) => row.id === MODEL)
    const sound = model.channelGroups.find((group) => group.id === 'budget').effectiveOperations[0].parameters.sound
    assert.equal(sound.type, 'boolean')
    assert.equal(sound.supported === true, selectable)
    assert.equal(sound.defaultValue, false)

    const request = { group: 'budget', duration: 10, aspectRatio: 'adaptive', resolution: '1080p' }
    const defaultOff = validate(snapshot, request)
    assert.equal(defaultOff.ok, true, defaultOff.message)
    assert.equal(defaultOff.vendorPayload.generate_audio, false)
    const explicitOff = validate(snapshot, { ...request, sound: false })
    assert.equal(explicitOff.ok, true, explicitOff.message)
    assert.equal(explicitOff.vendorPayload.generate_audio, false)
    const on = validate(snapshot, { ...request, sound: true })
    assert.equal(on.ok, selectable, on.message)
    if (selectable) assert.equal(on.vendorPayload.generate_audio, true)
  }
})

test('the guard selects one whole variant and rejects omissions, empty groups, and cross-group fallbacks', () => {
  const snapshot = snapshotOf()
  const openai = validate(snapshot, { duration: 10, aspectRatio: 'adaptive' })
  assert.equal(openai.ok, true, openai.message)
  assert.deepEqual(openai.vendorPayload, { prompt: 'fixture', operation: 'first_frame', image: FIRST_FRAME, duration: 10, aspect_ratio: 'adaptive' })
  const native = validate(snapshot, { group: 'budget', duration: 5, resolution: '720p' })
  assert.equal(native.ok, true, native.message)
  assert.deepEqual(native.vendorPayload.image_with_roles, [{ url: FIRST_FRAME, role: 'first_frame' }])
  assert.equal(native.vendorPayload.image, undefined)
  assert.equal(validate(snapshot, { group: 'budget', duration: 5, resolution: '1080p' }).ok, false)
  assert.equal(validate(snapshot, { group: 'premium', resolution: '1080p' }).ok, false)
  for (const group of ['', 'auto', 'forbidden', 'unknown', 'empty']) {
    assert.equal(validate(snapshot, { group }).ok, false, group)
  }
  assert.equal(validate(snapshot, { operation: '' }).ok, false)
  const references = Array.from({ length: 3 }, (_, id) => ({
    type: 'image', role: 'reference', pathOrUrl: `https://media.example.test/${id}.png`,
  }))
  const multi = validate(snapshot, { operation: 'video_multi_ref', assets: references })
  assert.equal(multi.ok, true, multi.message)
  assert.deepEqual(multi.vendorPayload.images, references.map((image) => image.pathOrUrl))
  assert.equal(multi.vendorPayload.image, undefined)
  assert.equal(multi.vendorPayload.image_urls, undefined)
  assert.equal(validate(snapshot, { operation: 'video_multi_ref', assets: references, group: 'budget' }).ok, false)
})

test('no grouped publication preserves legacy; malformed or withdrawn groups do not restore model rules', () => {
  const payload = groupedResponse()
  const [row] = payload.data
  for (const declaration of [{ version: 'empty-version', groups: {} }, null]) {
    row.effective_video = declaration
    const snapshot = snapshotOf(payload)
    const model = buildModelCatalog({ snapshot, env: {} }).models.find((entry) => entry.id === MODEL)
    assert.equal(model.selectable, false)
    assert.deepEqual(model.channelGroups, [])
    assert.equal(validate(snapshot, {}).ok, false)
  }
  delete row.effective_video
  const snapshot = snapshotOf(payload)
  const model = buildModelCatalog({ snapshot, env: {} }).models.find((entry) => entry.id === MODEL)
  assert.equal(model.selectable, true)
  assert.equal(model.effectiveVideoVersion, undefined)
  assert.equal(validate(snapshot, {}).ok, true)
})

test('a new model starts and recovers on the recorded protocol and selected group after permission changes', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gateway-video-group-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let snapshot = snapshotOf()
  let accountViewKey = 'synthetic-account-a'
  let switchAccountOnKeyCheck = true
  let changePriceOnKeyCheck = false
  setCurrentSnapshotResolver(() => ({
    snapshot, accountViewKey,
    async resolveGenerationKey({ apiKey, baseUrl }) {
      assert.ok(apiKey === undefined || apiKey === KEY)
      assert.equal(baseUrl, GATEWAY_BASE)
      if (switchAccountOnKeyCheck) accountViewKey = 'synthetic-account-b'
      if (changePriceOnKeyCheck) {
        const changed = groupedResponse()
        changed.group_ratio.premium = 3
        snapshot = snapshotOf(changed)
      }
      return KEY
    },
  }))
  t.after(async () => {
    setCurrentSnapshotResolver(null)
    if (previousHome !== undefined) process.env.DSH_HOME = previousHome
    else delete process.env.DSH_HOME
    await rm(home, { recursive: true, force: true })
  })
  const requests = []
  const videoBytes = Buffer.from('00000018667479706D703432000000006D70343269736F6D', 'hex')
  const fetcher = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    if (url === FIRST_FRAME) return new Response(PNG, { headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) } })
    const headers = new Headers(init.headers)
    const group = headers.get('X-Omnimux-Group')
    const protocol = headers.get('X-OmniMux-Video-Protocol')
    requests.push({ url, method, group, ...(protocol && { protocol }), ...(init.body ? { body: JSON.parse(init.body) } : {}) })
    if (method === 'POST' && url === `${GATEWAY_BASE}/videos`) return Response.json({ task_id: 'synthetic-video-task', status: 'submitted' })
    if (method === 'POST' && url === `${GATEWAY_BASE}/video/generations`) return Response.json({ task_id: 'synthetic-native-task', status: 'submitted' })
    if (url === `${GATEWAY_BASE}/videos/synthetic-video-task` || url === `${GATEWAY_BASE}/video/generations/synthetic-native-task`) {
      return Response.json({ status: 'completed', video_url: VIDEO })
    }
    if (url === VIDEO) return new Response(videoBytes, { headers: { 'content-type': 'video/mp4' } })
    throw new Error(`Unexpected synthetic transport: ${method} ${url}`)
  }
  const dest = join(home, 'result.mp4')
  const env = { OMNIMUX_BASE_URL: GATEWAY_BASE }
  const request = {
    model: MODEL, allowedGroups: ['premium'], operation: 'first_frame', prompt: 'fixture',
    references: [{ type: 'image', role: 'first_frame', pathOrUrl: FIRST_FRAME }],
    duration: 10, aspectRatio: 'adaptive', wait: false, uploadLocalAssets: false,
    dest, fetcher, env,
  }
  await assert.rejects(executeOmnimuxVideo({ ...request, allowedGroups: ['premium', 'budget'] }), { code: 'unknown-group' })
  await assert.rejects(executeOmnimuxVideo({ ...request, effectiveVideoVersion: 'older-capability-version' }), { code: 'unknown-group' })
  await assert.rejects(executeOmnimuxVideo(request), { code: 'unknown-group' })
  assert.equal(requests.length, 0, 'an account switch with otherwise unchanged grants must stop before POST')
  switchAccountOnKeyCheck = false
  changePriceOnKeyCheck = true
  await assert.rejects(executeOmnimuxVideo(request), { code: 'unknown-group' })
  assert.equal(requests.length, 0, 'a price change with the same capability version must stop before POST')
  changePriceOnKeyCheck = false
  snapshot = snapshotOf()
  const submitted = await executeOmnimuxVideo(request)
  assert.equal(submitted.mode, 'submitted')
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0], {
    url: `${GATEWAY_BASE}/videos`, method: 'POST', group: 'premium',
    body: { prompt: 'fixture', operation: 'first_frame', image: FIRST_FRAME, duration: 10, aspect_ratio: 'adaptive', model: MODEL },
  })

  const restricted = groupedResponse()
  delete restricted.usable_group.premium
  snapshot = snapshotOf(restricted)
  await assert.rejects(executeOmnimuxVideo(request), { code: 'unknown-group' })
  accountViewKey = 'synthetic-account-a'
  await assert.rejects(executeOmnimuxVideo({ taskRef: submitted.taskRef, dest, fetcher, env }), { code: 'needs-omnimux' })
  assert.equal(requests.length, 1, 'a different account cannot query the accepted task')
  accountViewKey = 'synthetic-account-b'
  const recovered = await executeOmnimuxVideo({ taskRef: submitted.taskRef, dest, fetcher, env })
  assert.equal(recovered.mode, 'live')
  assert.deepEqual(await readFile(dest), videoBytes)
  assert.equal(requests.filter((req) => req.method === 'POST').length, 1)
  assert.deepEqual(requests[1], { url: `${GATEWAY_BASE}/videos/synthetic-video-task`, method: 'GET', group: 'premium' })
  const budget = await executeOmnimuxVideo({ ...request, allowedGroups: ['budget'], duration: 5, resolution: '720p' })
  assert.equal(budget.taskId, 'synthetic-native-task')
  assert.deepEqual(requests.at(-1), {
    url: `${GATEWAY_BASE}/video/generations`, method: 'POST', group: 'budget', protocol: 'video_generations',
    body: {
      prompt: 'fixture', operation: 'first_frame', model: MODEL, duration: 5, size: 'adaptive', resolution: '720p',
      image_with_roles: [{ url: FIRST_FRAME, role: 'first_frame' }],
    },
  })

  snapshot = await mixedProtocolSnapshot()
  const mixed = await executeOmnimuxVideo({ ...request, model: MODEL_MIXED, allowedGroups: ['default'], duration: 5 })
  assert.equal(mixed.taskId, 'synthetic-native-task')
  assert.deepEqual(requests.at(-1), {
    url: `${GATEWAY_BASE}/video/generations`, method: 'POST', group: 'default', protocol: 'video_generations',
    body: {
      prompt: 'fixture', operation: 'first_frame', model: MODEL_MIXED, duration: 5, size: 'adaptive', output_format: 'mp4',
      image_with_roles: [{ url: FIRST_FRAME, role: 'first_frame' }],
    },
  })
  const finished = await executeOmnimuxVideo({ taskRef: mixed.taskRef, dest, fetcher, env })
  assert.equal(finished.mode, 'live')
  assert.equal(requests.filter((entry) => entry.method === 'POST' && entry.body.model === MODEL_MIXED).length, 1)
  assert.deepEqual(requests.filter((entry) => entry.method === 'GET').at(-2), {
    url: `${GATEWAY_BASE}/video/generations/synthetic-native-task`, method: 'GET', group: 'default',
  })
  assert.deepEqual(await readFile(dest), videoBytes)

  snapshot = snapshotOf()
  const emptyPrompt = {
    ...request, allowedGroups: ['budget'], duration: 5, resolution: '720p',
    prompt: '', deferVisualPrompt: true, effectiveVideoVersion: 'fixture-effective-v1',
  }
  const beforeEmptyPrompt = requests.length
  await assert.rejects(executeOmnimuxVideo({ ...emptyPrompt, deferVisualPrompt: false }), { code: 'omnimux-invalid-request' })
  assert.equal(requests.length, beforeEmptyPrompt)
  await executeOmnimuxVideo(emptyPrompt)
  assert.equal(requests.length, beforeEmptyPrompt + 1)
  assert.deepEqual(requests.at(-1), {
    url: `${GATEWAY_BASE}/video/generations`, method: 'POST', group: 'budget', protocol: 'video_generations',
    body: {
      operation: 'first_frame', model: MODEL, duration: 5, size: 'adaptive', resolution: '720p',
      image_with_roles: [{ url: FIRST_FRAME, role: 'first_frame' }],
    },
  })
})

const seedanceOpenAiSnapshot = () => readProducerFixture(
  'seedance-openai-catalog.json',
  'd17280e6cd992700aa9f3694671c918240cd65ea8609f72a603618840ab9c643',
  'seedance-2-5',
  '1c4981b19962c99a',
)

test('seedance openai_video fixture retains all multimodal operations, inherits upload limits, rejects unsupported lanes, and submits /v1/videos bodies', async (t) => {
  const snapshot = await seedanceOpenAiSnapshot()
  const catalog = buildModelCatalog({ snapshot, env: {} })
  const model = catalog.video.find((row) => row.id === 'seedance-2-5')
  assert.ok(model)
  assert.equal(model.label, 'Seedance 2.5')
  assert.equal(model.effectiveVideoVersion, '1c4981b19962c99a')
  assert.deepEqual(
    model.channelGroups.map((g) => [g.id, g.pricing?.pointsEstimate]),
    [
      ['seedance-2-5-1080p-plus', 14.86],
      ['seedance-2-5-480p-eco', 2.83],
      ['seedance-2-5-720p', 7.78],
    ],
  )

  for (const group of model.channelGroups) {
    assert.deepEqual(
      group.effectiveOperations.map((op) => op.id).sort(),
      ['first_frame', 'first_last_frame', 'text_to_video', 'video_multi_ref'],
      `${group.id} must retain all 4 openai_video operations`,
    )
    for (const op of group.effectiveOperations) {
      assert.equal(op.gatewayProtocol, 'openai_video')
      assert.ok(op.parameters?.resolution, `${group.id}#${op.id} must keep fixed resolution`)
      assert.deepEqual(op.output?.allowedMimes, ['video/mp4', 'video/quicktime'])
    }
    const multi = group.effectiveOperations.find((op) => op.id === 'video_multi_ref')
    const refImg = multi.inputs.find((i) => i.slot === 'reference_images')
    assert.equal(refImg.min, 1)
    assert.equal(refImg.max, 30)
    assert.equal(refImg.maxSizeMb, 30)
    assert.ok(refImg.allowedMimes.includes('image/png'))
    const refAudio = multi.inputs.find((i) => i.slot === 'reference_audios')
    assert.equal(refAudio.max, 10)
    assert.equal(refAudio.maxSizeMb, 15)
    const refVideo = multi.inputs.find((i) => i.slot === 'reference_videos')
    if (group.id === 'seedance-2-5-1080p-plus') {
      assert.equal(refVideo.max, 10)
      assert.equal(refVideo.maxSizeMb, 200)
    } else {
      assert.equal(refVideo, undefined, `${group.id} must not inherit reference_videos slot absent from variant`)
    }
  }

  // Fail-closed: unsupported operations, source-role video, and required sound must be dropped under openai_video.
  const hostile = structuredClone(snapshot)
  const hostileS25 = hostile.models.find((m) => m.id === 'seedance-2-5')
  hostileS25.effectiveVideo.groups['seedance-2-5-720p'].push(
    {
      id: 'video_edit',
      modeKind: 'video_edit',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }],
      output: { type: 'video' },
    },
    {
      id: 'video_extend',
      modeKind: 'video_extend',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }],
      output: { type: 'video' },
    },
    {
      id: 'end_frame',
      modeKind: 'end_frame',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'last_frame', type: 'image', role: 'last_frame', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }],
      output: { type: 'video' },
    },
    {
      id: 'document_to_video',
      modeKind: 'document_to_video',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'file_url', type: 'document', role: 'document', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }],
      output: { type: 'video' },
    },
    {
      id: 'first_frame',
      modeKind: 'first_frame',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'first_frame', type: 'image', role: 'first_frame', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }, { name: 'generate_audio', type: 'boolean', required: true }],
      output: { type: 'video' },
    },
    {
      id: 'first_frame',
      modeKind: 'first_frame',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'first_frame', type: 'image', role: 'first_frame', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }, { name: 'resolution', type: 'enum', required: true, enum: [] }],
      output: { type: 'video' },
    },
    {
      id: 'video_multi_ref',
      modeKind: 'multimodal_reference',
      gateway_protocol: 'openai_video',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
      parameters: [{ name: 'duration', type: 'integer', fixed: 5 }],
      output: { type: 'video' },
    },
  )
  const hostileCatalog = buildModelCatalog({ snapshot: hostile, env: {} })
  const hostile720p = hostileCatalog.video.find((r) => r.id === 'seedance-2-5').channelGroups.find((g) => g.id === 'seedance-2-5-720p')
  assert.deepEqual(
    hostile720p.effectiveOperations.map((op) => op.id).sort(),
    ['first_frame', 'first_last_frame', 'text_to_video', 'video_multi_ref'],
  )

  const home = await mkdtemp(join(tmpdir(), 'seedance-openai-video-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let activeSnapshot = snapshot
  setCurrentSnapshotResolver(() => ({
    snapshot: activeSnapshot,
    accountViewKey: 'synthetic-seedance-account',
    async resolveGenerationKey() { return KEY },
  }))
  t.after(async () => {
    setCurrentSnapshotResolver(null)
    if (previousHome !== undefined) process.env.DSH_HOME = previousHome
    else delete process.env.DSH_HOME
    await rm(home, { recursive: true, force: true })
  })

  const SECOND_FRAME = 'https://media.example.test/last.png'
  const REF_VIDEO = 'https://media.example.test/ref.mp4'
  const REF_AUDIO = 'https://media.example.test/ref.mp3'
  const mediaResponses = new Map([
    [FIRST_FRAME, { bytes: PNG, type: 'image/png' }],
    [SECOND_FRAME, { bytes: PNG, type: 'image/png' }],
    [REF_VIDEO, { bytes: TEST_MP4, type: 'video/mp4' }],
    [REF_AUDIO, { bytes: TEST_MP3, type: 'audio/mpeg' }],
  ])

  const sent = []
  const fetcher = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const mediaMock = method === 'GET' ? mediaResponses.get(url) : undefined
    if (mediaMock) {
      return new Response(mediaMock.bytes, {
        status: 200,
        headers: {
          'content-type': mediaMock.type,
          'content-length': String(mediaMock.bytes.byteLength),
        },
      })
    }
    const headers = new Headers(init.headers)
    sent.push({
      url,
      method,
      group: headers.get('X-Omnimux-Group'),
      protocolHeader: headers.get('X-OmniMux-Video-Protocol'),
      ...(init.body ? { body: JSON.parse(init.body) } : {}),
    })
    if (method === 'POST' && url === `${GATEWAY_BASE}/videos`) {
      return Response.json({ task_id: `task-${sent.length}`, status: 'submitted' })
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }
  const dest = join(home, 'out.mp4')
  const env = { OMNIMUX_BASE_URL: GATEWAY_BASE }

  await executeOmnimuxVideo({
    model: 'seedance-2-5', allowedGroups: ['seedance-2-5-1080p-plus'], operation: 'text_to_video',
    prompt: 't2v', duration: 5, aspectRatio: '16:9', wait: false, uploadLocalAssets: false, dest, fetcher, env,
  })
  await executeOmnimuxVideo({
    model: 'seedance-2-5', allowedGroups: ['seedance-2-5-1080p-plus'], operation: 'first_frame',
    prompt: 'ff', duration: 5,
    references: [{ type: 'image', role: 'first_frame', mime: 'image/png', pathOrUrl: FIRST_FRAME }],
    wait: false, uploadLocalAssets: false, dest, fetcher, env,
  })
  await executeOmnimuxVideo({
    model: 'seedance-2-5', allowedGroups: ['seedance-2-5-1080p-plus'], operation: 'first_last_frame',
    prompt: 'flf', duration: 5,
    references: [
      { type: 'image', role: 'first_frame', mime: 'image/png', pathOrUrl: FIRST_FRAME },
      { type: 'image', role: 'last_frame', mime: 'image/png', pathOrUrl: SECOND_FRAME },
    ],
    wait: false, uploadLocalAssets: false, dest, fetcher, env,
  })
  await executeOmnimuxVideo({
    model: 'seedance-2-5', allowedGroups: ['seedance-2-5-1080p-plus'], operation: 'video_multi_ref',
    prompt: 'multi', duration: 5, aspectRatio: '16:9',
    references: [
      { type: 'image', role: 'reference', mime: 'image/png', pathOrUrl: FIRST_FRAME },
      { type: 'video', role: 'reference', mime: 'video/mp4', pathOrUrl: REF_VIDEO },
      { type: 'audio', role: 'reference', mime: 'audio/mpeg', pathOrUrl: REF_AUDIO },
    ],
    wait: false, uploadLocalAssets: false, dest, fetcher, env,
  })

  assert.equal(sent.length, 4)
  for (const req of sent) {
    assert.equal(req.url, `${GATEWAY_BASE}/videos`)
    assert.equal(req.group, 'seedance-2-5-1080p-plus')
    assert.equal(req.protocolHeader, null)
  }
  assert.deepEqual(sent[0].body, {
    prompt: 't2v', operation: 'text_to_video', duration: 5, aspect_ratio: '16:9', resolution: '1080p', model: 'seedance-2-5',
  })
  assert.deepEqual(sent[1].body, {
    prompt: 'ff', operation: 'first_frame', image: FIRST_FRAME, duration: 5, aspect_ratio: 'adaptive', resolution: '1080p', model: 'seedance-2-5',
  })
  assert.deepEqual(sent[2].body, {
    prompt: 'flf', operation: 'first_last_frame',
    image_with_roles: [{ url: FIRST_FRAME, role: 'first_frame' }, { url: SECOND_FRAME, role: 'last_frame' }],
    duration: 5, aspect_ratio: 'adaptive', resolution: '1080p', model: 'seedance-2-5',
  })
  assert.deepEqual(sent[3].body, {
    prompt: 'multi', operation: 'video_multi_ref',
    images: [FIRST_FRAME], video_urls: [REF_VIDEO], audio_urls: [REF_AUDIO],
    duration: 5, aspect_ratio: '16:9', resolution: '1080p', model: 'seedance-2-5',
  })

  // Video reference on 720p group (no reference_videos slot) must be rejected by SubmitGuard.
  const rejected720 = validate(snapshot, {
    model: 'seedance-2-5', group: 'seedance-2-5-720p', operation: 'video_multi_ref',
    duration: 5, aspectRatio: '16:9',
    assets: [
      { type: 'image', role: 'reference', mime: 'image/png', sizeBytes: 1024, pathOrUrl: FIRST_FRAME },
      { type: 'video', role: 'reference', mime: 'video/mp4', sizeBytes: 1024, durationSec: 3, pathOrUrl: REF_VIDEO },
    ],
  })
  assert.equal(rejected720.ok, false)
  assert.notEqual(rejected720.code, 'metadata_unknown')

  // Mid-flight billing_quote price change must stop before POST.
  setCurrentSnapshotResolver(() => ({
    snapshot: activeSnapshot,
    accountViewKey: 'synthetic-seedance-account',
    async resolveGenerationKey() {
      const repriced = structuredClone(snapshot)
      const s25Row = repriced.models.find((m) => m.id === 'seedance-2-5')
      s25Row.billingQuote.groups['seedance-2-5-1080p-plus'].unit_usd = 0.5
      activeSnapshot = repriced
      return KEY
    },
  }))
  await assert.rejects(executeOmnimuxVideo({
    model: 'seedance-2-5', allowedGroups: ['seedance-2-5-1080p-plus'], operation: 'text_to_video',
    prompt: 'repriced', duration: 5, aspectRatio: '16:9', wait: false, uploadLocalAssets: false, dest, fetcher, env,
  }), { code: 'unknown-group' })
  assert.equal(sent.length, 4)

  // Every effective_video option projected for canvas and submit-guard must carry a non-empty label.
  const projectedCatalog = buildModelCatalog({ snapshot, env: {} })
  const projectedSeedance = projectedCatalog.video.find((row) => row.id === 'seedance-2-5')
  for (const group of projectedSeedance.channelGroups) {
    for (const op of group.effectiveOperations) {
      for (const [key, def] of Object.entries(op.parameters ?? {})) {
        for (const option of def?.options ?? []) {
          assert.equal(typeof option?.label, 'string', `${group.id}.${op.id}.${key} option missing label`)
          assert.ok(option.label.trim().length > 0, `${group.id}.${op.id}.${key} option blank label`)
        }
      }
    }
  }
  const g720 = projectedSeedance.channelGroups.find((g) => g.id === 'seedance-2-5-720p')
  const t2v720 = g720.effectiveOperations.find((op) => op.id === 'text_to_video')
  assert.deepEqual(t2v720.parameters.resolution.options, [{ value: '720p', label: '720p' }])
  assert.deepEqual(
    t2v720.parameters.aspectRatio.options,
    ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'].map((value) => ({ value, label: value })),
  )
  const ff720 = g720.effectiveOperations.find((op) => op.id === 'first_frame')
  assert.deepEqual(ff720.parameters.aspectRatio.options, [{ value: 'adaptive', label: '自适应' }])
})

test('effective_video inputGroups translates minTotal to min, enforces OR-slot minimums in SubmitGuard, and fail-closes malformed groups', () => {
  const payload = groupedResponse()
  const [row] = payload.data
  const multiRef = {
    id: 'video_multi_ref',
    modeKind: 'multimodal_reference',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { type: 'text', slot: 'prompt', required: true },
      { type: 'image', slot: 'reference_images', role: 'reference', min: 0, max: 30, required: false },
      { type: 'video', slot: 'reference_videos', role: 'reference', min: 0, max: 10, required: false },
      { type: 'audio', slot: 'reference_audios', role: 'reference', min: 0, max: 10, required: false },
    ],
    inputGroups: [{ slots: ['reference_images', 'reference_videos', 'reference_audios'], minTotal: 1 }],
    parameters: variant(5, '16:9', '1080p'),
    output: { type: 'video', formats: ['mp4'] },
  }
  row.contract.operations = [multiRef]
  row.effective_video = {
    version: 'input-groups-v1',
    groups: {
      premium: [
        multiRef,
        { ...multiRef, inputGroups: [{ slots: ['missing_slot'], minTotal: 1 }] },
        { ...multiRef, inputGroups: [{ slots: ['prompt'], minTotal: 1 }] },
        { ...multiRef, inputGroups: [{ slots: ['reference_images'], minTotal: 0 }] },
        { ...multiRef, inputGroups: 'malformed' },
      ],
    },
  }
  const snapshot = snapshotOf(payload)
  const catalog = buildModelCatalog({ snapshot, env: {} })
  const premium = catalog.video.find((m) => m.id === MODEL).channelGroups.find((g) => g.id === 'premium')
  assert.equal(premium.effectiveOperations.length, 1, 'only the valid inputGroups variant may survive effective_video admission')
  assert.deepEqual(premium.effectiveOperations[0].inputGroups, [
    { slots: ['reference_images', 'reference_videos', 'reference_audios'], min: 1 },
  ])

  const zeroRefs = validate(snapshot, {
    group: 'premium',
    operation: 'video_multi_ref',
    duration: 5,
    aspectRatio: '16:9',
    assets: [],
  })
  assert.equal(zeroRefs.ok, false)
  assert.equal(zeroRefs.code, 'min_unsatisfied')

  const videoOnly = validate(snapshot, {
    group: 'premium',
    operation: 'video_multi_ref',
    duration: 5,
    aspectRatio: '16:9',
    assets: [{ type: 'video', role: 'reference', mime: 'video/mp4', pathOrUrl: 'https://media.example.test/clip.mp4' }],
  })
  assert.equal(videoOnly.ok, true, videoOnly.message)
  assert.deepEqual(videoOnly.vendorPayload.video_urls, ['https://media.example.test/clip.mp4'])

  const audioOnly = validate(snapshot, {
    group: 'premium',
    operation: 'video_multi_ref',
    duration: 5,
    aspectRatio: '16:9',
    assets: [{ type: 'audio', role: 'reference', mime: 'audio/mpeg', pathOrUrl: 'https://media.example.test/beat.mp3' }],
  })
  assert.equal(audioOnly.ok, true, audioOnly.message)
  assert.deepEqual(audioOnly.vendorPayload.audio_urls, ['https://media.example.test/beat.mp3'])
})

test('minimax-h3-video effective_video retains digital_human on openai_video, hosts metadata uploads, submits /v1/videos, and downloads via /content', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gateway-h3-openai-video-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    setCurrentSnapshotResolver(null)
    if (previousHome !== undefined) process.env.DSH_HOME = previousHome
    else delete process.env.DSH_HOME
    await rm(home, { recursive: true, force: true })
  })

  const localFace = join(home, 'face.png')
  const localAudio = join(home, 'voice.wav')
  const wav = Buffer.alloc(44 + 5 * 16_000)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8_000, 24)
  wav.writeUInt32LE(16_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  await Promise.all([writeFile(localFace, PNG), writeFile(localAudio, wav)])

  const digitalHumanOp = {
    id: 'digital_human',
    modeKind: 'digital_human',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { slot: 'reference_image', type: 'image', min: 1, max: 1, required: true },
      { slot: 'reference_audio', type: 'audio', min: 1, max: 1, required: true },
    ],
    parameters: [
      { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
      { name: 'resolution', type: 'enum', enum: ['480p', '768p'], default: '768p' },
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16'], default: '9:16' },
    ],
    output: { type: 'video', formats: ['mp4'] },
  }
  const firstLastOp = {
    id: 'first_last_frame',
    modeKind: 'first_last_frame',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { slot: 'prompt', type: 'text', required: true },
      { slot: 'first_frame', type: 'image', role: 'first_frame', min: 1, max: 1, required: true },
      { slot: 'last_frame', type: 'image', role: 'last_frame', min: 1, max: 1, required: true },
    ],
    parameters: [
      { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
      { name: 'resolution', type: 'enum', enum: ['480p', '768p'], default: '768p' },
      { name: 'aspect_ratio', type: 'enum', enum: ['adaptive'], fixed: 'adaptive', default: 'adaptive' },
    ],
    output: { type: 'video', formats: ['mp4'] },
  }
  const multiRefOp = {
    id: 'video_multi_ref',
    modeKind: 'multimodal_reference',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { slot: 'prompt', type: 'text', required: true },
      { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 9, required: false },
      { slot: 'reference_audios', type: 'audio', role: 'reference', min: 0, max: 3, required: false },
    ],
    inputGroups: [{ slots: ['reference_images', 'reference_audios'], minTotal: 1 }],
    parameters: [
      { name: 'duration', type: 'integer', minimum: 1, maximum: 15, step: 1 },
      { name: 'resolution', type: 'enum', enum: ['480p', '768p'], default: '768p' },
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16', '1:1'] },
    ],
    output: { type: 'video', formats: ['mp4'] },
  }
  const payload = {
    data: [{
      model_name: 'minimax-h3-video',
      billing_mode: 'per_second',
      model_price: 0.05,
      enable_groups: ['default', 'minimax-h3-video-digital-human', 'minimax-h3-video-first-last-frame', 'native-disallowed'],
      contract: {
        family: 'video',
        schemaVersion: '2.0',
        contractVersion: 'h3-openai-v1',
        operations: [digitalHumanOp, firstLastOp, multiRefOp],
      },
      effective_video: {
        version: 'h3-eff-v1',
        groups: {
          default: [digitalHumanOp, firstLastOp, multiRefOp],
          'minimax-h3-video-digital-human': [digitalHumanOp],
          'minimax-h3-video-first-last-frame': [firstLastOp],
          'native-disallowed': [{ ...digitalHumanOp, gateway_protocol: 'video_generations' }],
        },
      },
    }],
    usable_group: {
      default: '标准版',
      'minimax-h3-video-digital-human': 'H3 数字人口播',
      'minimax-h3-video-first-last-frame': 'H3 首尾帧',
      'native-disallowed': 'Native Disallowed',
    },
    group_ratio: {
      default: 1,
      'minimax-h3-video-digital-human': 1,
      'minimax-h3-video-first-last-frame': 1,
      'native-disallowed': 1,
    },
  }
  const snapshot = snapshotOf(payload)
  const catalog = buildModelCatalog({ snapshot, env: {} })
  const h3 = catalog.video.find((m) => m.id === 'minimax-h3-video')
  assert.deepEqual(h3.channelGroups.map((g) => g.id), [
    'default',
    'minimax-h3-video-digital-human',
    'minimax-h3-video-first-last-frame',
  ], 'digital_human must be admitted only under openai_video, never under video_generations')

  setCurrentSnapshotResolver(() => ({
    snapshot,
    accountViewKey: 'h3-openai-account',
    async resolveGenerationKey() { return KEY },
  }))

  const uploads = []
  const requests = []
  const mp4Bytes = Buffer.from(TEST_MP4)
  const fetcher = async (url, init = {}) => {
    const address = String(url)
    const method = init.method ?? 'GET'
    if (method === 'GET' && (address === FIRST_FRAME || address === 'https://media.example.test/last.png')) {
      return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) } })
    }
    if (method === 'GET' && address === 'https://media.example.test/ref.mp3') {
      return new Response(TEST_MP3, { status: 200, headers: { 'content-type': 'audio/mpeg', 'content-length': String(TEST_MP3.length) } })
    }
    if (address.endsWith('/files/upload/presign')) return new Response(null, { status: 501 })
    if (address.endsWith('/files/upload/stream')) {
      const category = init.body.get('upload_path')
      uploads.push(category)
      return Response.json({
        data: {
          file_url: `https://hosted.example.test/${category}/${uploads.length}`,
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        },
      })
    }
    requests.push({
      address,
      method,
      group: new Headers(init.headers).get('X-Omnimux-Group'),
      body: init.body ? JSON.parse(init.body) : undefined,
    })
    if (method === 'POST' && address === `${GATEWAY_BASE}/videos`) {
      return Response.json({ id: 'vid_h3_openai_1', object: 'video', status: 'queued' })
    }
    if (method === 'GET' && address === `${GATEWAY_BASE}/videos/vid_h3_openai_1`) {
      return Response.json({ id: 'vid_h3_openai_1', object: 'video', status: 'completed', model: 'minimax-h3-video' })
    }
    if (method === 'GET' && address === `${GATEWAY_BASE}/videos/vid_h3_openai_1/content`) {
      return new Response(mp4Bytes, { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    throw new Error(`Unexpected H3 request: ${method} ${address}`)
  }

  const dest = join(home, 'h3-dh.mp4')
  const env = { OMNIMUX_API_KEY: KEY, OMNIMUX_BASE_URL: GATEWAY_BASE }
  const dhResult = await executeOmnimuxVideo({
    model: 'minimax-h3-video',
    allowedGroups: ['minimax-h3-video-digital-human'],
    operation: 'digital_human',
    prompt: 'must be suppressed',
    references: [
      { type: 'image', role: 'reference', targetSlot: 'reference_image', pathOrUrl: localFace },
      { type: 'audio', role: 'reference', targetSlot: 'reference_audio', pathOrUrl: localAudio },
    ],
    duration: 5,
    aspectRatio: '9:16',
    resolution: '768p',
    wait: true,
    dest,
    fetcher,
    env,
  })
  assert.equal(dhResult.mode, 'live')
  assert.equal(dhResult.url, `${GATEWAY_BASE}/videos/vid_h3_openai_1/content`)
  assert.deepEqual(await readFile(dest), mp4Bytes)
  assert.deepEqual([...uploads].sort(), ['audios', 'photos'])
  const dhPost = requests.find((r) => r.method === 'POST')
  assert.equal(dhPost.address, `${GATEWAY_BASE}/videos`)
  assert.equal(dhPost.group, 'minimax-h3-video-digital-human')
  assert.equal(Object.hasOwn(dhPost.body, 'prompt'), false)
  assert.equal(dhPost.body.operation, 'digital_human')
  assert.equal(dhPost.body.aspect_ratio, '9:16')
  assert.equal(dhPost.body.resolution, '768p')
  assert.match(dhPost.body.metadata.ref_image_0, /^https:\/\/hosted\.example\.test\/photos\//)
  assert.match(dhPost.body.metadata.ref_audio_0, /^https:\/\/hosted\.example\.test\/audios\//)
  assert.equal(dhPost.body.metadata.audio_duration, 5)

  await executeOmnimuxVideo({
    model: 'minimax-h3-video',
    allowedGroups: ['minimax-h3-video-first-last-frame'],
    operation: 'first_last_frame',
    prompt: 'frames',
    references: [
      { type: 'image', role: 'first_frame', mime: 'image/png', sizeBytes: PNG.length, pathOrUrl: FIRST_FRAME },
      { type: 'image', role: 'last_frame', mime: 'image/png', sizeBytes: PNG.length, pathOrUrl: 'https://media.example.test/last.png' },
    ],
    duration: 5,
    wait: false,
    uploadLocalAssets: false,
    dest: join(home, 'h3-flf.mp4'),
    fetcher,
    env,
  })
  const flfPost = requests.filter((r) => r.method === 'POST').at(-1)
  assert.equal(flfPost.address, `${GATEWAY_BASE}/videos`)
  assert.equal(flfPost.body.metadata.first_frame, FIRST_FRAME)
  assert.equal(flfPost.body.metadata.last_frame, 'https://media.example.test/last.png')
  assert.equal(flfPost.body.image_with_roles, undefined)

  await executeOmnimuxVideo({
    model: 'minimax-h3-video',
    allowedGroups: ['default'],
    operation: 'video_multi_ref',
    prompt: 'audio ref',
    references: [{ type: 'audio', role: 'reference', mime: 'audio/mpeg', sizeBytes: TEST_MP3.length, pathOrUrl: 'https://media.example.test/ref.mp3' }],
    duration: 5,
    aspectRatio: '16:9',
    wait: false,
    uploadLocalAssets: false,
    dest: join(home, 'h3-audio.mp4'),
    fetcher,
    env,
  })
  const audioPost = requests.filter((r) => r.method === 'POST').at(-1)
  assert.equal(audioPost.address, `${GATEWAY_BASE}/videos`)
  assert.deepEqual(audioPost.body.metadata, { ref_audio_0: 'https://media.example.test/ref.mp3' })
  assert.equal(audioPost.body.audio_urls, undefined)
})

test('wan-3.0 effective_video canonicalizes file/url document slots while preserving LLM pdf and audio file slots', () => {
  const docOp = {
    id: 'document_to_video',
    modeKind: 'document_to_video',
    gateway_protocol: 'video_generations',
    executable: true,
    inputs: [
      { type: 'text', slot: 'prompt', required: true },
      { type: 'file', slot: 'file', required: true },
    ],
    parameters: [{ name: 'duration', type: 'integer', minimum: 4, maximum: 30, step: 1 }],
    output: { type: 'video', formats: ['mp4'] },
  }
  const webOp = {
    id: 'webpage_to_video',
    modeKind: 'webpage_to_video',
    gateway_protocol: 'video_generations',
    executable: true,
    inputs: [
      { type: 'text', slot: 'prompt', required: true },
      { type: 'url', slot: 'url', required: true },
    ],
    parameters: [{ name: 'duration', type: 'integer', minimum: 4, maximum: 30, step: 1 }],
    output: { type: 'video', formats: ['mp4'] },
  }
  const t2vOp = { ...operation('text_to_video', 'text_to_video', [], variant(5, '16:9', '720P')), gateway_protocol: 'video_generations' }
  const payload = {
    data: [
      {
        model_name: 'wan-3.0',
        billing_mode: 'per_second',
        model_price: 0.1,
        enable_groups: ['wan-3.0-standard', 'wan-3.0-720p'],
        contract: {
          family: 'video',
          schemaVersion: '2.0',
          contractVersion: 'wan-v2',
          operations: [
            {
              ...docOp,
              inputs: [
                { type: 'text', slot: 'prompt', required: true },
                { type: 'document', slot: 'file_url', role: 'document', source: 'node_field', min: 1, max: 1, allowedMimes: ['application/pdf'], maxSizeMb: 20 },
              ],
            },
            webOp,
            t2vOp,
          ],
        },
        effective_video: {
          version: 'wan-eff-v1',
          groups: {
            'wan-3.0-standard': [t2vOp, docOp, webOp],
            'wan-3.0-720p': [{ ...t2vOp, gateway_protocol: 'openai_video' }, { ...docOp, gateway_protocol: 'openai_video' }],
          },
        },
      },
      {
        model_name: 'fixture-llm-doc',
        billing_mode: 'per_token',
        model_price: 0.001,
        enable_groups: ['default'],
        contract: {
          family: 'llm',
          schemaVersion: '2.0',
          operations: [{
            id: 'document_analyze',
            executable: true,
            inputs: [{ slot: 'prompt', type: 'text', required: true }, { slot: 'pdf', type: 'pdf', required: false }],
            parameters: [],
            output: { type: 'text' },
          }],
        },
      },
      {
        model_name: 'fixture-asr-file',
        billing_mode: 'per_second',
        model_price: 0.001,
        enable_groups: ['default'],
        contract: {
          family: 'audio',
          schemaVersion: '2.0',
          operations: [{
            id: 'speech_to_text',
            executable: true,
            inputs: [{ slot: 'file', type: 'audio', required: true }],
            parameters: [],
            output: { type: 'text' },
          }],
        },
      },
    ],
    usable_group: { 'wan-3.0-standard': 'Wan 3.0 标准档', 'wan-3.0-720p': 'Wan 3.0 720p 档', default: '默认' },
    group_ratio: { 'wan-3.0-standard': 1, 'wan-3.0-720p': 1, default: 1 },
  }

  const snapshot = snapshotOf(payload)
  const catalog = buildModelCatalog({ snapshot, env: {} })
  const wan = catalog.video.find((m) => m.id === 'wan-3.0')
  const stdGroup = wan.channelGroups.find((g) => g.id === 'wan-3.0-standard')
  assert.deepEqual(stdGroup.effectiveOperations.map((o) => o.id), ['text_to_video', 'document_to_video', 'webpage_to_video'])
  const stdDoc = stdGroup.effectiveOperations.find((o) => o.id === 'document_to_video')
  assert.deepEqual(stdDoc.inputs[1], {
    slot: 'file_url',
    type: 'document',
    role: 'document',
    source: 'node_field',
    min: 1,
    max: 1,
    valueSources: ['local_field', 'upstream_output'],
    allowedMimes: ['application/pdf'],
    maxSizeMb: 20,
  })
  const stdWeb = stdGroup.effectiveOperations.find((o) => o.id === 'webpage_to_video')
  assert.equal(stdWeb.inputs[1].slot, 'link_url')
  assert.equal(stdWeb.inputs[1].role, 'webpage')
  assert.equal(stdWeb.inputs[1].source, 'node_field')

  const oaiGroup = wan.channelGroups.find((g) => g.id === 'wan-3.0-720p')
  assert.deepEqual(oaiGroup.effectiveOperations.map((o) => o.id), ['text_to_video'], 'openai_video must fail-close document_to_video')

  const llmDocSlot = catalog.models.find((m) => m.id === 'fixture-llm-doc').operations[0].inputs.find((i) => i.type === 'document')
  assert.equal(llmDocSlot.slot, 'pdf', 'LLM pdf slot name must remain untouched')
  const asrFileSlot = catalog.models.find((m) => m.id === 'fixture-asr-file').operations[0].inputs[0]
  assert.equal(asrFileSlot.slot, 'file', 'non-document file slot name must remain untouched')

  const docPlan = validate(snapshot, {
    model: 'wan-3.0',
    group: 'wan-3.0-standard',
    operation: 'document_to_video',
    duration: 5,
    fileUrl: 'https://media.example.test/brief.pdf',
    assetMeta: { 'https://media.example.test/brief.pdf': { mime: 'application/pdf', sizeBytes: 1024 } },
    assets: [],
  })
  assert.equal(docPlan.ok, true, docPlan.message)
  assert.equal(docPlan.vendorPayload.file_url, 'https://media.example.test/brief.pdf')

  const webPlan = validate(snapshot, {
    model: 'wan-3.0',
    group: 'wan-3.0-standard',
    operation: 'webpage_to_video',
    duration: 5,
    linkUrl: 'https://media.example.test/page',
    assets: [],
  })
  assert.equal(webPlan.ok, true, webPlan.message)
  assert.equal(webPlan.vendorPayload.link_url, 'https://media.example.test/page')
})

test('undeclared numeric range/enum parameters default to positive minimum, respect explicit default, and leave seed unset', () => {
  const payload = groupedResponse()
  const [row] = payload.data
  const opBase = row.effective_video.groups.premium[0]
  row.effective_video.groups.premium = [
    {
      ...opBase,
      id: 'text_to_video',
      modeKind: 'text_to_video',
      inputs: [{ type: 'text', slot: 'prompt', required: true }],
      parameters: [
        { name: 'duration', type: 'integer', required: true, minimum: 5, maximum: 30, step: 1 },
        { name: 'aspect_ratio', type: 'enum', required: true, enum: ['16:9', '9:16'] },
        { name: 'seed', type: 'integer', minimum: 0, maximum: 2147483647, step: 1 },
      ],
    },
    {
      ...opBase,
      id: 'first_frame',
      modeKind: 'first_frame',
      parameters: [
        { name: 'duration', type: 'enum', required: true, enum: [-1, 8, 5] },
      ],
    },
    {
      ...opBase,
      id: 'first_last_frame',
      modeKind: 'first_last_frame',
      inputs: [
        { type: 'text', slot: 'prompt', required: true },
        { type: 'image', slot: 'first_frame', role: 'first_frame', min: 1, max: 1, required: true },
        { type: 'image', slot: 'last_frame', role: 'last_frame', min: 1, max: 1, required: true },
      ],
      parameters: [
        { name: 'duration', type: 'integer', required: true, minimum: 5, maximum: 15, step: 1, default: 10 },
      ],
    },
  ]
  row.contract.operations[0].parameters = [
    ...(row.contract.operations[0].parameters ?? []),
    { name: 'seed', type: 'integer', minimum: 0, maximum: 2147483647, step: 1 },
  ]
  const snapshot = snapshotOf(payload)
  const catalog = buildModelCatalog({ snapshot, env: {} })
  const contractModel = catalog.models.find((m) => m.id === MODEL)
  assert.deepEqual(contractModel.operations[0].parameters.seed, { type: 'integer', range: { min: 0, max: 2147483647, step: 1 } })
  const premium = catalog.video.find((m) => m.id === MODEL).channelGroups.find((g) => g.id === 'premium')
  const t2v = premium.effectiveOperations.find((o) => o.id === 'text_to_video')
  const ff = premium.effectiveOperations.find((o) => o.id === 'first_frame')
  const flf = premium.effectiveOperations.find((o) => o.id === 'first_last_frame')

  assert.equal(t2v.parameters.duration.defaultValue, 5)
  assert.equal(t2v.parameters.aspectRatio.defaultValue, undefined)
  assert.equal(contractModel.operations[0].parameters.seed.defaultValue, undefined)
  assert.equal(ff.parameters.duration.defaultValue, 5)
  assert.equal(flf.parameters.duration.defaultValue, 10)

  const missingRatio = validate(snapshot, { group: 'premium', operation: 'text_to_video', assets: [] })
  assert.equal(missingRatio.ok, false)
  assert.equal(missingRatio.details?.field, 'aspectRatio')
  assert.match(missingRatio.message, /请设置参数「比例」/)

  const t2vOk = validate(snapshot, { group: 'premium', operation: 'text_to_video', aspectRatio: '16:9', assets: [] })
  assert.equal(t2vOk.ok, true, t2vOk.message)
  assert.equal(t2vOk.vendorPayload.duration, 5)
  assert.equal(Object.hasOwn(t2vOk.vendorPayload, 'seed'), false)

  assert.equal(validate(snapshot, { group: 'premium', operation: 'text_to_video', aspectRatio: '16:9', duration: 99, assets: [] }).ok, false)

  const flfOk = validate(snapshot, {
    group: 'premium',
    operation: 'first_last_frame',
    assets: [
      { type: 'image', role: 'first_frame', mime: 'image/png', pathOrUrl: FIRST_FRAME },
      { type: 'image', role: 'last_frame', mime: 'image/png', pathOrUrl: FIRST_FRAME },
    ],
  })
  assert.equal(flfOk.ok, true, flfOk.message)
  assert.equal(flfOk.vendorPayload.duration, 10)
})
