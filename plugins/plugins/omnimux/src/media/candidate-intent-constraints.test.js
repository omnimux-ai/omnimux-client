import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { resetCurrentSnapshotResolver, setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { getModelChannelGroups, resolveChannelPlan } from '../catalog/serving/channel-groups.js'
import { executeOmnimuxMedia } from './execute.js'
import { resolveExecutionPlan } from './execution-plan.js'
import { DIRECT_MEDIA_GENERATE_ROUTE, registerDirectMediaRoutes } from './direct-http.js'
import { findMediaTaskByRequestKey, getMediaTaskRecord } from './task-store.js'
import { flushMediaTaskLog } from './task-log.js'

async function isolated(run) {
  const home = mkdtempSync(join(tmpdir(), 'candidate-intent-3312-'))
  const previousHome = process.env.HOME
  const previousDshHome = process.env.DSH_HOME
  const previousKey = process.env.OMNIMUX_API_KEY
  const previousToken = process.env.OMNIMUX_TOKEN
  const previousFetch = globalThis.fetch
  process.env.HOME = home
  process.env.DSH_HOME = home
  delete process.env.OMNIMUX_API_KEY
  delete process.env.OMNIMUX_TOKEN
  globalThis.fetch = async () => { throw new Error('Real network access is forbidden in this fixture') }
  try { await run(home) } finally {
    await flushMediaTaskLog()
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    if (previousKey === undefined) delete process.env.OMNIMUX_API_KEY
    else process.env.OMNIMUX_API_KEY = previousKey
    if (previousToken === undefined) delete process.env.OMNIMUX_TOKEN
    else process.env.OMNIMUX_TOKEN = previousToken
    globalThis.fetch = previousFetch
    assert.equal(resolve(home), home)
    assert.ok(isAbsolute(home) && home.startsWith(join(tmpdir(), 'candidate-intent-3312-')))
    rmSync(home, { recursive: true, force: true })
  }
}

function videoInput(home, requestKey) {
  // Most cases select a known 720p line explicitly to exercise its fixed resolution.
  return {
    model: 'seedance-2-5', operation: 'text_to_video', prompt: 'synthetic running horse',
    allowedGroups: ['seedance-2-5-720p'], duration: 5, resolution: '720p',
    dest: join(home, requestKey + '.mp4'), requestKey, wait: false,
    env: { OMNIMUX_API_KEY: 'sk-synthetic-candidate-fixture' },
    fetcher: async () => { throw new Error('Unexpected HTTP in the runtime fixture') },
  }
}

function unavailable() {
  const error = new Error('synthetic channel unavailable')
  error.code = 'CHANNEL_UNAVAILABLE'
  return error
}

function capturedRuntime(calls) {
  return { async execute(request) {
    calls.push(request)
    if (calls.length === 1) throw unavailable()
    return { taskId: 'synthetic-fallback-task-3312', outputs: [] }
  } }
}

function assertVideoCall(request, model, duration) {
  assert.equal(request.providerId, 'omnimux')
  assert.equal(request.modelId, 'omnimux-video')
  assert.equal(request.input.model, model)
  assert.equal(request.input.duration, duration)
  assert.equal(request.input.resolution, '720p')
  assert.equal(request.metadata.wait, false)
}

function directFixture(home) {
  let route
  const calls = []
  registerDirectMediaRoutes({ register(definition) { route = definition; return () => {} } }, {
    storageDir: join(home, 'direct-ledger'),
    outputDir: home,
    getConnection: () => ({ requestRejection: () => undefined }),
    executeImage: async (request) => {
      calls.push(request)
      return { mode: 'submitted', taskId: 'synthetic-direct-task-3312', url: null }
    },
    executeVideo: async () => { throw new Error('Unexpected video executor') },
  })
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, DIRECT_MEDIA_GENERATE_ROUTE)
  return { route, calls }
}

function imageBody(home, requestKey) {
  return { kind: 'image', prompt: 'synthetic image', model: 'gpt-image-2.5', group: 'standard',
    allowedGroups: ['standard', 'economy'], strategy: 'stability_first', provider: 'omnimux',
    dest: join(home, requestKey + '.png'), requestKey, wait: false }
}

async function post(route, body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')])
  request.method = 'POST'
  request.url = DIRECT_MEDIA_GENERATE_ROUTE
  const response = { status: 0, body: '',
    writeHead(status) { this.status = status },
    end(bodyText) { this.body = bodyText },
  }
  await route.handler(request, response)
  return { status: response.status, body: JSON.parse(response.body) }
}

async function assertDirectRejected(home, body, code) {
  const fixture = directFixture(home)
  assert.throws(() => resolveExecutionPlan({ kind: 'image', req: body }), { code })
  const result = await post(fixture.route, body)
  assert.equal(result.status, 400, 'invalid routing intent is a typed client rejection, not a server failure')
  assert.equal(result.body.ok, false)
  assert.equal(result.body.code, code)
  assert.equal(fixture.calls.length, 0)
  assert.equal(findMediaTaskByRequestKey(body.requestKey), null)
  assert.equal(findMediaTaskByRequestKey(body.requestKey, { storageDir: join(home, 'direct-ledger') }), null)
  assert.equal(existsSync(body.dest), false)
}

test('3312: the delisted H3 series exposes no channel groups while the listed multi-line model resolves legal heads', async () => isolated(async (home) => {
  // #3516：minimax-h3 的 7 条专线随上游渠道停用整体移除。
  assert.deepEqual(getModelChannelGroups('minimax-h3'), [])
  assert.deepEqual(resolveChannelPlan('minimax-h3@standard', { allowedGroups: ['standard', 'task'] }), {
    candidates: [], unresolvedGroups: ['standard', 'task'],
  })
  const snapshot = readBundledSnapshot().snapshot
  const model = snapshot.models.find((row) => row.id === 'seedance-2-5')
  const groups = getModelChannelGroups('seedance-2-5', snapshot)
  assert.deepEqual(groups.map((group) => group.id), model.groupOrder)
  assert.deepEqual(groups.filter((group) => group.default === true).map((group) => group.id), [model.defaultGroup])
  assert.deepEqual(Object.fromEntries(groups.map((group) => [group.id, group.constraints?.parameters?.resolution])), {
    'seedance-2-5-480p': { fixed: '480p' },
    'seedance-2-5-480p-pro': { fixed: '480p' },
    'seedance-2-5-720p': { fixed: '720p' },
    'seedance-2-5-720p-pro': { fixed: '720p' },
  })
  assert.deepEqual(resolveChannelPlan('seedance-2-5@seedance-2-5-720p', {
    allowedGroups: ['seedance-2-5-480p', 'seedance-2-5-720p'],
  }).candidates, ['seedance-2-5@seedance-2-5-720p', 'seedance-2-5@seedance-2-5-480p'])
  const calls = []
  const input = videoInput(home, 'legal-first-head')
  input.runtime = { async execute(request) {
    calls.push(request)
    return { taskId: 'synthetic-first-head-task-3312', outputs: [] }
  } }
  const result = await executeOmnimuxMedia('video', input)
  assert.equal(result.mode, 'submitted')
  assert.equal(calls.length, 1)
  assertVideoCall(calls[0], 'seedance-2-5', 5)
  assert.equal(getMediaTaskRecord(result.taskRef).wireModel, 'seedance-2-5')
  assert.equal(getMediaTaskRecord(result.taskRef).group, 'seedance-2-5-720p')
}))

test('3312: a 720p request refuses the allowed 480p tail fixed at 480p before a second runtime call rather than rewriting the user resolution', async () => isolated(async (home) => {
  const calls = []
  const input = videoInput(home, 'incompatible-resolution-tail')
  input.group = 'seedance-2-5-720p'
  input.allowedGroups = ['seedance-2-5-480p', 'seedance-2-5-720p']
  input.strategy = 'cost_first'
  input.runtime = capturedRuntime(calls)
  let rejection
  try { await executeOmnimuxMedia('video', input) } catch (error) { rejection = error }
  assert.equal(calls.length, 1, 'the head tier must admit the original resolution before runtime')
  assertVideoCall(calls[0], 'seedance-2-5', 5)
  assert.ok(rejection, '720p cannot submit to the fixed-480p tail')
  assert.equal(rejection.code, 'omnimux-invalid-request')
  assert.match(rejection.message, /resolution|480p/)
  assert.equal(input.resolution, '720p', 'the caller resolution is never rewritten')
  assert.equal(input.model, 'seedance-2-5')
  assert.equal(existsSync(input.dest), false)
  const record = findMediaTaskByRequestKey(input.requestKey)
  assert.equal(record.status, 'failed')
  assert.equal(record.upstreamTaskId, undefined)
}))

test('3312: an omitted resolution cannot carry the head default of 720p into a fixed-480p tail', async () => isolated(async (home) => {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
  const resolutionParam = snapshot.models
    .find((row) => row.id === 'seedance-2-5')
    ?.contract?.operations?.find((op) => op.id === 'text_to_video')
    ?.parameters?.find((param) => param.name === 'resolution')
  assert.ok(resolutionParam)
  resolutionParam.default = '720p'
  setCurrentSnapshotResolver(() => ({ snapshot }))
  try {
    const calls = []
    const input = videoInput(home, 'omitted-resolution-tail')
    delete input.resolution
    input.group = 'seedance-2-5-720p'
    input.allowedGroups = ['seedance-2-5-480p', 'seedance-2-5-720p']
    input.strategy = 'cost_first'
    input.runtime = capturedRuntime(calls)
    await assert.rejects(() => executeOmnimuxMedia('video', input), { code: 'omnimux-invalid-request' })
    assert.equal(calls.length, 1)
    assertVideoCall(calls[0], 'seedance-2-5', 5)
    assert.equal(Object.hasOwn(input, 'resolution'), false)
  } finally {
    resetCurrentSnapshotResolver()
  }
}))

test('3312: the default 720p tier keeps a legal submission with the original logical intent and accepted task record', async () => isolated(async (home) => {
  const calls = []
  const input = videoInput(home, 'legal-default-tier')
  delete input.allowedGroups
  delete input.resolution
  input.runtime = { async execute(request) {
    calls.push(request)
    return { taskId: 'synthetic-default-task-3312', outputs: [] }
  } }
  const result = await executeOmnimuxMedia('video', input)
  assert.equal(result.mode, 'submitted')
  assert.equal(result.taskId, 'synthetic-default-task-3312')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].providerId, 'omnimux')
  assert.equal(calls[0].modelId, 'omnimux-video')
  assert.equal(calls[0].input.model, 'seedance-2-5')
  assert.equal(calls[0].input.duration, 5)
  assert.equal(calls[0].input.resolution, undefined)
  assert.equal(calls[0].metadata.wait, false)
  assert.equal(input.model, 'seedance-2-5')
  const record = getMediaTaskRecord(result.taskRef)
  assert.equal(record.model, 'seedance-2-5')
  assert.equal(record.wireModel, 'seedance-2-5')
  assert.equal(record.group, 'seedance-2-5-720p')
  assert.equal(record.status, 'submitted')
  assert.equal(record.upstreamTaskId, result.taskId)
}))

test('3312: the explicitly selected 480p economy tier stays usable with its own fixed resolution', async () => isolated(async (home) => {
  const calls = []
  const input = videoInput(home, 'legal-economy-tier')
  input.group = 'seedance-2-5-480p'
  input.allowedGroups = ['seedance-2-5-480p']
  input.resolution = '480p'
  input.runtime = { async execute(request) {
    calls.push(request)
    return { taskId: 'synthetic-economy-task-3312', outputs: [] }
  } }
  const result = await executeOmnimuxMedia('video', input)
  assert.equal(result.mode, 'submitted')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].input.model, 'seedance-2-5')
  assert.equal(calls[0].input.duration, 5)
  assert.equal(calls[0].input.resolution, '480p')
  const record = getMediaTaskRecord(result.taskRef)
  assert.equal(record.wireModel, 'seedance-2-5')
  assert.equal(record.group, 'seedance-2-5-480p')
}))

test('3312: each explicit tier sends the exact bare wire model and its own group header with unchanged resolution through synthetic HTTP', async () => isolated(async (home) => {
  for (const [group, resolution] of [
    ['seedance-2-5-480p', '480p'],
    ['seedance-2-5-480p-pro', '480p'],
    ['seedance-2-5-720p', '720p'],
    ['seedance-2-5-720p-pro', '720p'],
  ]) {
    const posts = []
    const input = videoInput(home, `legal-wire-${group}`)
    input.group = group
    input.allowedGroups = [group]
    input.resolution = resolution
    const baseUrl = 'https://media.example.test/v1'
    input.env = { ...input.env, OMNIMUX_BASE_URL: baseUrl }
    input.fetcher = async (url, init) => {
      assert.equal(String(url), `${baseUrl}/video/generations`)
      assert.equal(init.method, 'POST')
      posts.push({ body: JSON.parse(init.body), group: new Headers(init.headers).get('x-omnimux-group') })
      return new Response(JSON.stringify({ task_id: `synthetic-wire-task-${group}` }),
        { headers: { 'content-type': 'application/json' } })
    }
    const result = await executeOmnimuxMedia('video', input)
    assert.equal(result.mode, 'submitted')
    assert.equal(posts.length, 1)
    assert.equal(posts[0].body.model, 'seedance-2-5')
    assert.equal(posts[0].group, group)
    assert.equal(posts[0].body.duration, 5)
    assert.equal(posts[0].body.resolution, resolution)
    assert.equal(getMediaTaskRecord(result.taskRef).wireModel, 'seedance-2-5')
    assert.equal(getMediaTaskRecord(result.taskRef).group, group)
  }
}))

test('3312: an accepted task followed by channel failure never submits a second candidate and keeps its original handle', async () => isolated(async (home) => {
  const calls = []
  const input = videoInput(home, 'accepted-task-no-resubmit')
  input.group = 'seedance-2-5-720p'
  input.allowedGroups = ['seedance-2-5-720p', 'seedance-2-5-720p-pro']
  input.runtime = { async execute(request) {
    calls.push(request)
    request.metadata.onSubmitted('synthetic-already-accepted-3312')
    throw unavailable()
  } }
  await assert.rejects(() => executeOmnimuxMedia('video', input), { code: 'CHANNEL_UNAVAILABLE' })
  assert.equal(calls.length, 1)
  const record = findMediaTaskByRequestKey(input.requestKey)
  assert.equal(record.status, 'submitted')
  assert.equal(record.upstreamTaskId, 'synthetic-already-accepted-3312')
  assert.equal(record.wireModel, 'seedance-2-5')
  assert.equal(record.group, 'seedance-2-5-720p')
  assert.equal(record.collectionErrorCode, 'CHANNEL_UNAVAILABLE')
}))

test('3312: the direct HTTP planner refuses delisted saved defaults loudly and honors Auto mode over stale config', async () => isolated(async (home) => {
  let route, captured
  let currentSettings = { defaultImageModel: 'invalid-default' }
  registerDirectMediaRoutes({ register(definition) { route = definition; return () => {} } }, {
    storageDir: join(home, 'config-default-ledger'),
    outputDir: home,
    getConnection: () => ({ requestRejection: () => undefined }),
    getRuntimeSettings: () => currentSettings,
    media: { defaultProvider: 'omnimux', providers: { omnimux: { protocol: 'openai-media', baseUrl: 'https://api.omnimux.ai/v1',
      apiKeyEnv: 'OMNIMUX_API_KEY', models: { image: 'gpt-image-2.5-flare' } } } },
    executeImage: async (request) => { captured = request; return { mode: 'submitted', taskId: 'synthetic-config-default' } },
    executeVideo: async () => { throw new Error('Unexpected video executor') },
  })
  const rejected = await post(route, { kind: 'image', prompt: 'synthetic default', dest: join(home, 'default.png'), wait: false })
  assert.equal(rejected.status, 400)
  assert.equal(rejected.body.code, 'omnimux-model-unavailable')
  assert.equal(rejected.body.details?.savedModel, 'invalid-default')
  assert.equal(rejected.body.details?.suggestedModel, 'gpt-image-2.5')
  assert.equal(captured, undefined)

  currentSettings = { defaultImageModel: 'auto' }
  const result = await post(route, { kind: 'image', prompt: 'synthetic auto', dest: join(home, 'auto.png'), wait: false })
  assert.equal(result.status, 200)
  assert.equal(captured.model, 'gpt-image-2.5')
}))

test('3312: direct image HTTP rejects a standard head excluded by the economy-only allowed pool before executor or new ledger', async () => isolated(async (home) => {
  const body = imageBody(home, 'direct-head-outside-pool')
  body.allowedGroups = ['economy']
  await assertDirectRejected(home, body, 'unknown-group')
}))

test('3312: direct image HTTP preserves the exact legal allowed pool strategy and provider on the captured executor request', async () => isolated(async (home) => {
  const fixture = directFixture(home)
  const body = imageBody(home, 'direct-legal-pool')
  const result = await post(fixture.route, body)
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.mode, 'submitted')
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].model, 'gpt-image-2.5')
  assert.equal(fixture.calls[0].group, 'standard')
  assert.equal(fixture.calls[0].channel, 'standard')
  assert.deepEqual(fixture.calls[0].allowedGroups, ['standard', 'economy'])
  assert.equal(fixture.calls[0].strategy, 'stability_first')
  assert.equal(fixture.calls[0].provider, 'omnimux')
  assert.equal(fixture.calls[0].requestKey, body.requestKey)
}))

test('3312: direct image HTTP rejects inline standard versus economy field conflict before any execution dependency', async () => isolated(async (home) => {
  const body = imageBody(home, 'direct-inline-field-conflict')
  body.model = 'gpt-image-2.5@standard'
  body.group = 'economy'
  await assertDirectRejected(home, body, 'unknown-group')
}))

test('3312: direct image HTTP rejects malformed nonempty allowed entries before any execution dependency', async () => isolated(async (home) => {
  const body = imageBody(home, 'direct-malformed-pool')
  body.allowedGroups = ['standard', 7]
  await assertDirectRejected(home, body, 'omnimux-invalid-request')
}))

test('3312: direct image HTTP rejects a mixed official and BYOK allowed pool before any execution dependency', async () => isolated(async (home) => {
  const body = imageBody(home, 'direct-mixed-pool')
  body.allowedGroups = ['standard', 'byok-custom']
  await assertDirectRejected(home, body, 'omnimux-invalid-request')
}))

test('3312: direct image HTTP rejects a conflicting explicit provider rather than silently replacing it with official', async () => isolated(async (home) => {
  const body = imageBody(home, 'direct-provider-conflict')
  body.provider = 'custom'
  await assertDirectRejected(home, body, 'unknown-group')
}))

test('3312: direct HTTP forwards operation to resolveExecutionPlan and preserves unlisted env fail-closed model', async () => isolated(async (home) => {
  let route, capturedVideo, capturedImage
  registerDirectMediaRoutes({ register(definition) { route = definition; return () => {} } }, {
    storageDir: join(home, 'op-forward-ledger'),
    outputDir: home,
    getConnection: () => ({ requestRejection: () => undefined }),
    runtimeSettings: { defaultVideoModel: 'auto', defaultImageModel: 'auto' },
    executeImage: async (request) => { capturedImage = request; return { mode: 'submitted', taskId: 'img-1' } },
    executeVideo: async (request) => { capturedVideo = request; return { mode: 'submitted', taskId: 'vid-1' } },
  })
  const videoResult = await post(route, {
    kind: 'video',
    prompt: 'digital human clip',
    operation: 'digital_human',
    dest: join(home, 'digital-human.mp4'),
    wait: false,
  })
  assert.equal(videoResult.status, 200)
  assert.equal(capturedVideo.model, 'minimax-h3-video')

  const previousEnvModel = process.env.OMNIMUX_IMAGE_MODEL
  process.env.OMNIMUX_IMAGE_MODEL = 'pixverse-v6'
  try {
    await post(route, {
      kind: 'image',
      prompt: 'restricted env probe',
      dest: join(home, 'restricted.png'),
      wait: false,
    })
    assert.equal(capturedImage.model, 'pixverse-v6')
  } finally {
    if (previousEnvModel === undefined) delete process.env.OMNIMUX_IMAGE_MODEL
    else process.env.OMNIMUX_IMAGE_MODEL = previousEnvModel
  }
}))
