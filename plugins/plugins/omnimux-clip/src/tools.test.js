import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it, test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime, assertObjectJsonSchema, assertSupportedJsonSchema, projectToolSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ClipDomainError } from './errors.js'
import { createExportJobs } from './export-jobs.js'
import { createClipDispatcher, registerClipRoutes } from './http/routes.js'
import { apply, inject as moduleInject } from './index.js'
import { createClipCommandBroker } from './live/command-broker.js'
import { createMediaNotesStore } from './media/mediaNotes.js'
import { createMediaTransferRegistry } from './media/mediaTransfer.js'
import { ensureClipDirs, resolveClipPaths } from './paths.js'
import { createNativeProject } from './store/nativeProject.js'
import { createProjectStore } from './store/projectStore.js'
import { nativeProjectView } from './timeline/nativeProjectView.js'
import { createEmptySchema } from './client/store/timelineTypes.js'
import { createClipTools, registerClipTools } from './tools.js'
import { createFakeMediaFfmpeg } from '../test/media-ffmpeg-fixture.js'
import { createFakeAssetLibrary, sampleRecipe } from '../test/recipe-fixture.js'

const prefix = '/omnimux-clip/api'
const studioTab = 'omnimux-clip:studio'
const canvasTab = 'omnimux-workflow:canvas'
const binding = { workspaceId: 'ws_canvas', nodeId: 'composition', projectId: 'clip_node_canvas' }
const exec = { agent: { session: { id: 'chat-a' } }, session: { id: 'chat-b' } }

function fixture(t, { exportJobs: jobs, workflowClip, getAssetLibrary, getInspirationLibrary, getProductsLibrary, getMediaResolver, getAttachments, mediaFfmpeg, mediaTransfers, getFfmpegResolver } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-clip-host-')))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const exportJobs = jobs ?? createExportJobs({ paths, mediaFfmpeg })
  const mediaNotes = createMediaNotesStore({ paths })
  let clock = Date.now()
  const windows = []
  const workflowCalls = []
  const drafts = []
  const workflow = workflowClip ?? {
    resolveBinding(value, sessionId) {
      workflowCalls.push({ value, sessionId })
      return value.workspaceId === binding.workspaceId && value.nodeId === binding.nodeId && value.projectId === binding.projectId
        ? { ...binding, title: 'Canvas Clip' } : null
    },
    saveDraft(value) { drafts.push(value) },
  }
  const getWorkflowClip = () => workflow
  let authRead = 0
  const getHubEvents = () => ({
    getWindows: (sessionId) => windows.filter(({ info }) => info.getViewport()?.sessionId === sessionId).map(({ info }) => info),
    authorizeWindow(req) {
      authRead++
      return windows.find(({ proof }) => proof === req.headers['test-window-proof'])?.info
    },
  })
  const broker = createClipCommandBroker({ getHubEvents, getWorkflowClip, now: () => clock, pollMs: 5 })
  const dispatcher = createClipDispatcher({ paths, store, broker, getWorkflowClip, getAssetLibrary, getInspirationLibrary, getProductsLibrary, getMediaResolver, exportJobs, mediaNotes, mediaFfmpeg, mediaTransfers })
  const specs = createClipTools({ store, broker, getWorkflowClip, getAssetLibrary, getInspirationLibrary, getProductsLibrary, getMediaResolver, exportJobs, mediaNotes, mediaFfmpeg, getAttachments, mediaTransfers, getFfmpegResolver })
  const tools = new Map(specs.map((tool) => [tool.name, tool]))
  let handler
  registerClipRoutes({ register(route) { handler = route.handler; return () => {} } }, dispatcher, {
    getHubEvents, getConnection: () => ({ requestRejection: req => req.headers['deny-request'] ? 401 : undefined }),
  })
  t.after(() => {
    broker.dispose()
    assert.equal(realpathSync(home), home)
    rmSync(home, { recursive: true, force: true })
  })
  function connect(id, sessionId = 'chat-a') {
    let current
    let alive = true
    const proof = `proof-${id}`
    const events = []
    const info = {
      windowInstanceId: id,
      isAlive: () => alive,
      getViewport: () => alive ? current : null,
      send(type, payload) { events.push({ type, payload }); return alive },
    }
    const client = {
      id, proof, info, events,
      editor(projectId, canvasBinding, overrides = {}) {
        const mode = canvasBinding ? 'canvas' : 'standalone'
        const editor = { mode, projectId, editorInstanceId: `editor-${id}`, tabInstanceId: `tab:${id}`, title: projectId, revision: 1, ...canvasBinding, ...overrides }
        current = { ok: true, sessionId,
          surface: { tabId: canvasBinding ? canvasTab : studioTab, instanceId: editor.tabInstanceId, panelOpen: true },
          view: { extra: { ...(canvasBinding ? { workspaceId: canvasBinding.workspaceId } : {}), clip: editor } } }
        return editor
      },
      hide() { current = { ok: true, sessionId, surface: { tabId: 'other', instanceId: `tab:other-${id}`, panelOpen: true }, view: null } },
      retainCanvas(value) { current = { ...current, viewportDetails: { clip: { retainedCanvas: value } } } },
      disconnect() { alive = false },
    }
    client.hide()
    windows.push(client)
    return client
  }
  async function http(method, path, body, client, headers = {}) {
    const chunks = body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]
    const req = Object.assign(Readable.from(chunks), { method, url: `${prefix}${path}`, headers: {
      host: '127.0.0.1:45812', ...(client ? { 'test-window-proof': client.proof } : {}), ...headers,
    } })
    const data = {}
    await handler(req, { writeHead(status) { data.status = status }, end(text) { data.body = text ? JSON.parse(text) : null } })
    return data
  }
  const post = (client, action, body) => http('POST', `/live/${action}`, body, client)
  return { home, paths, store, exportJobs, tools, specs, connect, http, post, workflowCalls, drafts,
    tick: (ms) => { clock += ms }, authRead: () => authRead,
    execute: (name, args, identity = exec) => tools.get(name).execute(args, identity),
  }
}

async function acquire(h, client, id, canvasBinding, overrides) {
  const res = await h.post(client, 'lease', client.editor(id, canvasBinding, overrides))
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res.body.leaseId
}

function editArgs(requestId, extra = {}) {
  return { requestId, description: 'Insert a video track', operations: [{ type: 'add_track', trackType: 'video' }], ...extra }
}

function editResult(revision = 2, operation = { type: 'add_track', trackId: 'new-track' }) {
  return { projectId: 'demo', revision, results: [operation], undoStep: true, persisted: true, synchronized: true }
}

function rejectsCode(promise, code, verify = () => true) {
  return assert.rejects(promise, error => error instanceof ClipDomainError && error.code === code && verify(error))
}

function byName(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `missing tool ${name}`)
  return tool
}

function legacyTimeline() {
  const schema = createEmptySchema({ projectId: 'demo' })
  schema.tracks[0].clips.push({
    id: 'clip_a', trackId: 'track_video', name: 'A', mediaType: 'video', startTimeMs: 0, durationMs: 4000,
    sourceUrl: '/tmp/a.mp4', sourceInMs: 0, sourceOutMs: 4000, speed: 1, volume: 1,
  })
  schema.canvasConfig.durationMs = 4000
  return schema
}

function withHostHome(t, home) {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous })
}

describe('clip_* tools', () => {
  it('registers the thirteen tool names including clip_templates and recipe tools', (t) => {
    const { specs: tools } = fixture(t)
    assert.deepEqual(
      tools.map((item) => item.name),
      ['clip_list', 'clip_templates', 'clip_recipes', 'clip_recipe_save', 'clip_recipe_export', 'clip_recipe_batch', 'clip_look_media', 'clip_note_media', 'clip_motion_clip', 'clip_analyze', 'clip_create', 'clip_open', 'clip_get', 'clip_edit', 'clip_view', 'clip_snapshot', 'clip_diagnostics', 'clip_export'],
    )
  })

  it('clip_create persists an empty project and clip_list discovers it', async (t) => {
    const { specs: tools, store } = fixture(t)
    const created = await byName(tools, 'clip_create').execute({ name: ' 我的短视频 ', resolution: 'portrait', fps: 24 })
    assert.match(created.projectId, /^clip_/)
    assert.equal(created.name, '我的短视频')
    assert.equal(created.aspectRatio, '9:16')
    assert.equal(created.fps, 24)
    assert.equal(created.revision, 1)
    const saved = store.load(created.projectId)
    assert.partialDeepStrictEqual(saved.project.settings, { width: 1080, height: 1920, frameRate: 24 })
    const got = await byName(tools, 'clip_get').execute({ projectId: created.projectId })
    assert.equal(got.projectId, created.projectId)
    assert.equal(got.clipCount, 0)
    const listed = await byName(tools, 'clip_list').execute({})
    const hit = listed.projects.find((item) => item.id === created.projectId)
    assert.ok(hit, 'clip_list must surface the created project')
    assert.equal(hit.projectName, '我的短视频')
    assert.equal(hit.aspectRatio, '9:16')
    assert.equal(hit.mode, 'standalone')
  })

  it('clip_create validates name / resolution / fps', async (t) => {
    const { specs: tools, paths } = fixture(t)
    const create = byName(tools, 'clip_create')
    await assert.rejects(() => create.execute({ name: '  ' }), (e) => e instanceof ClipDomainError)
    await assert.rejects(() => create.execute({ name: 'x'.repeat(81) }), (e) => e instanceof ClipDomainError)
    await assert.rejects(() => create.execute({ name: 'ok', resolution: 'wide' }), (e) => e instanceof ClipDomainError)
    await assert.rejects(() => create.execute({ name: 'ok', fps: 0 }), (e) => e instanceof ClipDomainError)
    assert.deepEqual(readdirSync(paths.projectsDir), [])
  })

  it('clip_list sorts newest first and clamps limit', async (t) => {
    const { specs: tools, paths } = fixture(t)
    writeFileSync(join(paths.projectsDir, 'older.json'), JSON.stringify(createNativeProject('older', 'older', 1)))
    await byName(tools, 'clip_create').execute({ name: 'newer' })
    const all = await byName(tools, 'clip_list').execute({})
    assert.equal(all.count, 2)
    assert.equal(all.projects[0].projectName, 'newer')
    const one = await byName(tools, 'clip_list').execute({ limit: 1 })
    assert.equal(one.projects.length, 1)
    assert.equal(one.projects[0].id, all.projects[0].id)
    await assert.rejects(() => byName(tools, 'clip_list').execute({ limit: -1 }), (e) => e instanceof ClipDomainError)
  })

  it('reports native projects and invalid files alongside readable legacy projects', async (t) => {
    const ctx = fixture(t)
    const tools = ctx.specs
    const legacyPath = join(ctx.paths.projectsDir, 'demo.json')
    const legacy = JSON.stringify(legacyTimeline())
    const bare = createNativeProject('native-bare', 'Native bare', 2)
    const wrapped = createNativeProject('native-envelope', 'Native wrapped', 3)
    writeFileSync(legacyPath, legacy)
    writeFileSync(join(ctx.paths.projectsDir, 'native-envelope.json'), JSON.stringify({ schema: wrapped }))
    writeFileSync(join(ctx.paths.projectsDir, 'native-bare.json'), JSON.stringify(bare))
    writeFileSync(join(ctx.paths.projectsDir, 'broken.json'), 'private invalid file content')
    const listed = await byName(tools, 'clip_list').execute({})
    assert.deepEqual(listed.projects.map(({ id, mode }) => [id, mode]), [
      ['native-envelope', 'standalone'], ['native-bare', 'standalone'], ['demo', 'standalone'],
    ])
    assert.equal(listed.unavailableCount, 1)
    assert.deepEqual(listed.unavailableProjects.map(({ id, code }) => [id, code]), [['broken', 'invalid-json']])
    assert.doesNotMatch(listed.unavailableProjects[0].message, /private invalid file content/)
    const limited = await byName(tools, 'clip_list').execute({ limit: 1 })
    assert.equal(limited.unavailableProjects.length, 1)
    assert.equal(limited.unavailableCount, 1)
    const dispatcher = createClipDispatcher({ paths: ctx.paths, store: ctx.store })
    const httpList = await dispatcher.dispatch({ url: '/projects' })
    assert.equal(httpList.status, 200)
    assert.deepEqual(httpList.body.unavailableProjects, listed.unavailableProjects)
    const httpNative = await dispatcher.dispatch({ url: '/projects/native-bare' })
    assert.equal(httpNative.status, 200)
    assert.equal(httpNative.body.revision, 1)
    assert.equal(httpNative.body.project.id, bare.id)
    const httpWrapped = await dispatcher.dispatch({ url: '/projects/native-envelope' })
    assert.equal(httpWrapped.status, 200)
    assert.equal(httpWrapped.body.project.id, wrapped.id)
    assert.equal((await byName(tools, 'clip_get').execute({ projectId: 'demo' })).revision, 1)
    assert.equal(readFileSync(legacyPath, 'utf8'), legacy)
    const httpMissing = await dispatcher.dispatch({ url: '/projects/clip_node_fresh' })
    assert.equal(httpMissing.status, 404)
    assert.equal(httpMissing.body.error, 'project-not-materialized')
  })

  it('isolates a directory named like a project file in tools and HTTP', async (t) => {
    const ctx = fixture(t)
    const tools = ctx.specs
    ctx.store.create('demo', createNativeProject('demo'))
    const nativeId = '3f121f62-4324-455a-b0a0-88757c46f915'
    writeFileSync(join(ctx.paths.projectsDir, `${nativeId}.json`), JSON.stringify(createNativeProject(nativeId, 'Old native draft', 1)))
    writeFileSync(join(ctx.paths.projectsDir, 'broken.json'), 'private invalid file content')
    mkdirSync(join(ctx.paths.projectsDir, 'stale.json'))
    const registered = []
    registerClipTools({ tools: { register: (tool) => registered.push(tool) } }, tools)

    const listed = await byName(registered, 'clip_list').execute({})
    assert.deepEqual(listed.projects.map(({ id }) => id), ['demo', nativeId])
    assert.equal(listed.unavailableCount, 2)
    assert.deepEqual(listed.unavailableProjects.map(({ id, code }) => [id, code]), [
      ['broken', 'invalid-json'], ['stale', 'project-unreadable'],
    ])
    await assert.rejects(() => byName(registered, 'clip_get').execute({ projectId: 'stale' }),
      (error) => error instanceof ClipDomainError && error.code === 'project-unreadable'
        && error.message.startsWith('[project-unreadable] ') && !error.message.includes(ctx.home))
    assert.equal((await byName(registered, 'clip_get').execute({ projectId: 'demo' })).projectId, 'demo')
    assert.equal((await byName(registered, 'clip_get').execute({ projectId: nativeId })).projectId, nativeId)
    const limited = await byName(registered, 'clip_list').execute({ limit: 1 })
    assert.deepEqual(limited.unavailableProjects.map(({ id }) => id), ['broken'])
    assert.equal(limited.unavailableCount, 2)

    const dispatcher = createClipDispatcher({ paths: ctx.paths })
    const httpList = await dispatcher.dispatch({ url: '/projects' })
    assert.equal(httpList.status, 200)
    assert.deepEqual(httpList.body.projects.map(({ id }) => id), ['demo', nativeId])
    assert.deepEqual(httpList.body.unavailableProjects, listed.unavailableProjects)
    const unreadable = await dispatcher.dispatch({ url: '/projects/stale' })
    assert.equal(unreadable.status, 409)
    assert.equal(unreadable.body.error, 'project-unreadable')
    assert.equal(unreadable.body.message, listed.unavailableProjects[1].message)
    assert.doesNotMatch(unreadable.body.message, /EISDIR/)
  })

  it('clip_get returns seconds and respects view=clips', async (t) => {
    const { store, specs: tools } = fixture(t)
    store.create('demo', legacyTimeline())
    const summary = await byName(tools, 'clip_get').execute({ projectId: 'demo' })
    assert.equal(summary.projectId, 'demo')
    assert.equal(summary.durationSec, 4)
    assert.equal(summary.clipCount, 1)
    const clips = await byName(tools, 'clip_get').execute({ projectId: 'demo', view: 'clips' })
    assert.equal(clips.clips[0].startSec, 0)
    assert.equal(clips.clips[0].durationSec, 4)
    assert.equal(clips.clips[0].id, 'clip_a')
  })

  it('clip_edit enforces dry-run and one-step receipts over the live command boundary', async (t) => {
    const h = fixture(t)
    h.store.create('demo', legacyTimeline())
    const projectPath = join(h.paths.projectsDir, 'demo.json')
    const before = readFileSync(projectPath)
    const client = h.connect('one')
    const leaseId = await acquire(h, client, 'demo')
    const batch = { description: 'split at 1s', operations: [{ type: 'split_clip', clipId: 'clip_a', atSec: 1 }] }
    const split = { type: 'split_clip', clipId: 'clip_a', atSec: 1, rightClipId: 'clip_b' }

    async function claim(requestId, validateOnly) {
      const pending = h.execute('clip_edit', { ...batch, baseRevision: 1, requestId, validateOnly })
      const { command } = (await h.post(client, 'claim', { leaseId, requestId })).body
      assert.partialDeepStrictEqual(command, { baseRevision: 1, args: { ...batch, validateOnly } })
      return { pending, receipt: { leaseId, requestId, receiptToken: command.receiptToken } }
    }

    const invalid = await claim('split-invalid-dry-run', true)
    const invalidResult = rejectsCode(invalid.pending, 'INVALID_RECEIPT')
    assert.equal((await h.post(client, 'receipt', { ...invalid.receipt, result: editResult(2, split) })).status, 400)
    await invalidResult
    const dry = await claim('split-dry-run', true)
    await h.post(client, 'receipt', { ...dry.receipt, result: { ...editResult(1, split), persisted: false, synchronized: false, undoStep: false } })
    const preview = await dry.pending
    assert.equal(preview.persisted, false)
    assert.equal(preview.undoStep, false)
    assert.equal(preview.revision, 1)
    assert.deepEqual(readFileSync(projectPath), before)
    const project = await h.tools.get('clip_get').execute({ projectId: 'demo', view: 'clips' })
    assert.deepEqual(project.clips.map(({ id }) => id), ['clip_a'])

    const live = await claim('split-live', false)
    await h.post(client, 'receipt', { ...live.receipt, result: editResult(2, split) })
    const result = await live.pending
    assert.equal(result.persisted, true)
    assert.equal(result.undoStep, true)
    assert.equal(result.revision, 2)
    assert.deepEqual(result.results, [split])
  })

  it('reports saved format and live availability without changing any files', async (t) => {
    const ctx = fixture(t)
    const nativeId = '9f49d01b-9c0d-4767-beb3-4abcd1eac222'
    const nativeJson = JSON.stringify({ schema: createNativeProject(nativeId, 'Existing native') })
    const nativePath = join(ctx.paths.projectsDir, `${nativeId}.json`)
    const legacyPath = join(ctx.paths.projectsDir, 'demo.json')
    const legacy = JSON.stringify(legacyTimeline())
    writeFileSync(nativePath, nativeJson)
    writeFileSync(legacyPath, legacy)
    const live = [
      ['clip_view', { action: 'seek', toSec: 1.25 }],
      ['clip_export', { confirm: true, resolution: '1080p', fps: 30 }],
    ]
    const saved = ['clip_get', 'clip_diagnostics']
    for (const name of ['clip_open', ...saved]) {
      await rejectsCode(ctx.execute(name, { projectId: 'clip_node_new' }), 'project-not-materialized')
      await rejectsCode(ctx.execute(name, { projectId: 'ghost' }), 'not-found')
      await rejectsCode(ctx.execute(name, { projectId: '../wrong' }), 'invalid-id')
    }
    for (const [name, args] of [...live, ['clip_snapshot', { times: [0, 1.25] }]]) {
      await rejectsCode(ctx.execute(name, { ...args, projectId: '../wrong' }), 'invalid-id')
    }
    await rejectsCode(ctx.execute('clip_snapshot', { times: [0, 1.25] }), 'EDITOR_OFFLINE')
    for (const projectId of ['demo', nativeId]) {
      for (const name of saved) {
        assert.equal((await ctx.execute(name, { projectId })).projectId, projectId)
      }
      await rejectsCode(ctx.execute('clip_open', { projectId }), 'EDITOR_OFFLINE')
      for (const [name, args] of live) {
        await rejectsCode(ctx.execute(name, { ...args, projectId }), 'EDITOR_OFFLINE')
      }
    }
    const hidden = ctx.connect('hidden')
    await rejectsCode(ctx.execute('clip_snapshot', { times: [0, 1.25] }), 'EDITOR_NOT_VISIBLE')
    for (const [name, args] of live) {
      await rejectsCode(ctx.execute(name, { ...args, projectId: 'demo' }), 'EDITOR_NOT_VISIBLE')
    }
    assert.deepEqual(hidden.events, [])
    assert.equal(readFileSync(legacyPath, 'utf8'), legacy)
    assert.equal(readFileSync(nativePath, 'utf8'), nativeJson)
    assert.deepEqual(readdirSync(ctx.paths.projectsDir).sort(), [`${nativeId}.json`, 'demo.json'])
    assert.deepEqual(readdirSync(ctx.paths.snapshotsDir), [])
    assert.deepEqual(readdirSync(ctx.paths.exportsDir), ['jobs'])
    assert.deepEqual(readdirSync(join(ctx.paths.exportsDir, 'jobs')), [])
  })

  it('includes the stable code in the registered tool error shown by the Harness', async (t) => {
    const h = fixture(t)
    h.store.create('demo', createNativeProject('demo'))
    const registered = []
    registerClipTools({ tools: { register: (tool) => registered.push(tool) } }, h.specs)
    await assert.rejects(() => byName(registered, 'clip_get').execute({ projectId: 'clip_node_new' }),
      (error) => error instanceof ClipDomainError && error.code === 'project-not-materialized'
        && error.message.startsWith('[project-not-materialized] '))
    await assert.rejects(() => byName(registered, 'clip_open').execute({ projectId: 'demo' }, exec),
      (error) => error instanceof ClipDomainError && error.message.startsWith('[EDITOR_OFFLINE] '))
  })

  it('clip_diagnostics reports gaps without throwing', async (t) => {
    const { paths, specs: tools } = fixture(t)
    const schema = legacyTimeline()
    const track = schema.tracks[0]
    const [first] = track.clips
    first.durationMs = 1000
    first.sourceOutMs = 1000
    track.clips.push({ ...first, id: 'clip_b', name: 'B', startTimeMs: 3000, sourceUrl: '/tmp/b.mp4' })
    writeFileSync(join(paths.projectsDir, 'demo.json'), JSON.stringify(schema))
    const report = await byName(tools, 'clip_diagnostics').execute({ projectId: 'demo' })
    assert.equal(report.ok, false)
    assert.ok(report.issues.some((item) => item.code === 'timeline_gap'))
    assert.deepEqual(report.issues.filter((item) => item.code === 'timeline_gap').map(({ fromSec, toSec }) => [fromSec, toSec]), [[1, 3]])
  })

  it('missing projectId and unknown project throw ClipDomainError, never { ok: false }', async (t) => {
    const { specs: tools } = fixture(t)
    await assert.rejects(
      () => byName(tools, 'clip_get').execute({}),
      (error) => error instanceof ClipDomainError && error.code === 'SESSION_REQUIRED',
    )
    await assert.rejects(
      () => byName(tools, 'clip_get').execute({ projectId: 'nope' }),
      (error) => error instanceof ClipDomainError && error.code === 'not-found',
    )
  })
})

describe('apply() host entry', () => {
  it('declares strict injects including systemPrompt (regression: boot crash)', () => {
    assert.deepEqual(moduleInject, ['tools', 'systemPrompt'])
  })

  it('registers tools, prompt and clipEditor seam', (t) => {
    withHostHome(t, fixture(t).home)
    const registered = []
    const provided = {}
    const sections = []
    apply({
      tools: { register: (tool) => registered.push(tool.name) },
      systemPrompt: { section: (spec) => sections.push(spec.name) },
      provide: (name, value) => { if (name === 'clipEditor') provided.clipEditor = value },
      inject: () => {},
    })
    assert.deepEqual(registered, [
      'clip_list', 'clip_templates', 'clip_recipes', 'clip_recipe_save', 'clip_recipe_export', 'clip_recipe_batch', 'clip_look_media', 'clip_note_media', 'clip_motion_clip', 'clip_analyze', 'clip_create', 'clip_open',
      'clip_get', 'clip_edit', 'clip_view', 'clip_snapshot', 'clip_diagnostics', 'clip_export',
    ])
    assert.deepEqual(sections, ['clip:ops'])
    assert.equal(typeof provided.clipEditor.open, 'function')
    assert.equal(typeof provided.clipEditor.export, 'function')
  })

  it('mounts routes via canonical guarded webServer resolution (regression: register without inject)', (t) => {
    withHostHome(t, fixture(t).home)
    const mounted = []
    const effects = []
    let captured
    apply({ inject: (deps, cb) => { if (deps.includes('webServer')) captured = cb } })
    captured({
      get: (name) => name === 'webServer' ? { register: (route) => { mounted.push(route.path); return () => {} } } : undefined,
      effect: (fn, label) => { effects.push(label); fn() },
    })
    apply({ inject: (deps, cb) => { if (deps.includes('webServer')) cb({}) } })
    assert.deepEqual(mounted, ['/omnimux-clip/api'])
    assert.deepEqual(effects, ['omnimux-clip: http routes'])
  })
})

test('registers the thirteen Clip tools and forwards the Cordis execution identity', async t => {
  const h = fixture(t)
  const registered = []
  registerClipTools({ tools: { register: tool => registered.push(tool) } }, h.specs)
  assert.deepEqual(registered.map(tool => tool.name), [
    'clip_list', 'clip_templates', 'clip_recipes', 'clip_recipe_save', 'clip_recipe_export', 'clip_recipe_batch', 'clip_look_media', 'clip_note_media', 'clip_motion_clip', 'clip_analyze', 'clip_create', 'clip_open', 'clip_get', 'clip_edit', 'clip_view', 'clip_snapshot', 'clip_diagnostics', 'clip_export',
  ])
  const clientA = h.connect('one')
  const clientB = h.connect('two', 'chat-b')
  const leaseId = await acquire(h, clientA, 'demo')
  await acquire(h, clientB, 'decoy')
  const execute = registered.find(({ name }) => name === 'clip_view').execute
  const result = execute({ action: 'pause', requestId: 'forwarded-exec' }, exec)
  assert.deepEqual(clientA.events, [{ type: 'omnimux:clip:command', payload: { requestId: 'forwarded-exec' } }])
  assert.deepEqual(clientB.events, [])
  const request = { leaseId, requestId: 'forwarded-exec' }
  const { command } = (await h.post(clientA, 'claim', request)).body
  const state = { projectId: 'demo', action: 'pause', revision: 1, durationSec: 3, playheadSec: 2, isPlaying: false, selectedClipIds: ['clip-1'] }
  await h.post(clientA, 'receipt', { ...request, receiptToken: command.receiptToken, result: { ...state, mediaPath: '/private/asset.mp4' } })
  assert.deepEqual(await result, { ...state, requestId: 'forwarded-exec' })
  await rejectsCode(execute({ action: 'pause' }, {}), 'SESSION_REQUIRED', error => error.message.startsWith('[SESSION_REQUIRED]'))
  await rejectsCode(execute({ action: 'pause', sessionId: 'chat-a' }, {}), 'invalid-json')
})

test('manual project PUT requires compare-and-swap and returns the native envelope', async t => {
  const h = fixture(t)
  const project = createNativeProject('demo', 'Original')
  assert.equal((await h.http('PUT', '/projects/demo', { project })).status, 400)
  const created = await h.http('PUT', '/projects/demo', { project, expectedRevision: 0, revision: 1 })
  assert.equal(created.status, 200)
  assert.equal(created.body.project.id, 'demo')
  assert.equal(created.body.revision, 1)
  assert.deepEqual((await h.http('GET', '/projects/demo')).body, created.body)
  const updated = await h.http('PUT', '/projects/demo', { project: { ...project, name: 'User draft' }, expectedRevision: 1, revision: 2 })
  assert.equal(updated.status, 200)
  const conflict = await h.http('PUT', '/projects/demo', { project, expectedRevision: 1, revision: 3 })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.error, 'REVISION_CONFLICT')
  assert.deepEqual(conflict.body.details, { currentRevision: 2 })
  assert.equal((await h.http('GET', '/projects/demo')).body.project.name, 'User draft')
  const replay = await h.http('PUT', '/projects/demo', { project: { ...project, name: 'User draft' }, expectedRevision: 1, revision: 2 })
  assert.deepEqual(replay.body, updated.body)
})

test('manual export upload does not accept a source path in its body', async t => {
  const h = fixture(t)
  h.store.create('demo', createNativeProject('demo', 'Draft'))
  const projectPath = join(h.paths.projectsDir, 'demo.json')
  const original = readFileSync(projectPath)
  const result = await h.http('POST', '/projects/demo/save-export', { path: projectPath, base64: 'YWJj' })
  assert.equal(result.status, 403)
  assert.equal(result.body.error, 'path-denied')
  assert.deepEqual(readFileSync(projectPath), original)
  assert.deepEqual(readdirSync(h.paths.exportsDir), ['jobs'])
  assert.deepEqual(readdirSync(join(h.paths.exportsDir, 'jobs')), [])
})

test('materializes only the Workflow-owned canvas binding and advances the draft pointer after CAS', async t => {
  const h = fixture(t)
  const client = h.connect('canvas', 'chat-a')
  const path = `/projects/${binding.projectId}`
  const materializePath = `${path}/materialize`
  const draft = { binding, title: 'Draft' }
  assert.equal((await h.http('GET', path)).body.error, 'project-not-materialized')
  const unauthenticated = await h.http('POST', materializePath, draft)
  assert.equal(unauthenticated.status, 403)
  assert.equal(unauthenticated.body.error, 'WINDOW_UNAUTHORIZED')
  assert.equal((await h.http('GET', path)).body.error, 'project-not-materialized')
  assert.deepEqual(h.workflowCalls, [])
  const fake = await h.http('POST', materializePath, { binding: { ...binding, nodeId: 'wrong' } }, client)
  assert.equal(fake.body.error, 'clip-binding-mismatch')
  assert.deepEqual(h.drafts, [])
  const first = await h.http('POST', materializePath, draft, client)
  assert.equal(first.status, 200)
  assert.partialDeepStrictEqual(first.body, { projectId: binding.projectId, revision: 1, binding })
  const update = { project: { ...first.body.project, name: 'updated' }, expectedRevision: 1, revision: 2 }
  const unproven = await h.http('PUT', path, update)
  assert.equal(unproven.status, 403)
  assert.equal(unproven.body.error, 'WINDOW_UNAUTHORIZED')
  assert.deepEqual(h.drafts, [{ ...binding, revision: 1 }])
  assert.equal((await h.http('GET', path)).body.revision, 1)
  const second = await h.http('PUT', path, update, client)
  assert.equal(second.status, 200)
  assert.equal((await h.http('GET', path)).body.project.name, 'updated')
  assert.deepEqual(h.drafts, [{ ...binding, revision: 1 }, { ...binding, revision: 2 }])
  const other = await h.http('PUT', path, { project: first.body.project, binding: { ...binding, nodeId: 'wrong' }, expectedRevision: 2, revision: 3 }, client)
  assert.equal(other.status, 409)
  assert.equal(h.drafts.length, 2)
  assert.deepEqual(h.workflowCalls, [
    { value: { ...binding, nodeId: 'wrong' }, sessionId: 'chat-a' },
    { value: binding, sessionId: 'chat-a' },
    { value: binding, sessionId: 'chat-a' },
  ])
})

test('authenticates on the original HTTP boundary before checking window proof and visible native identity', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const editor = client.editor('demo', null, { revision: 7 })
  const denied = await h.http('POST', '/live/lease', editor, client, { 'deny-request': 'yes' })
  assert.equal(denied.status, 401)
  assert.equal(h.authRead(), 0)
  assert.equal((await h.post(null, 'lease', { ...editor, windowInstanceId: client.id })).status, 403)
  assert.equal((await h.post(client, 'lease', { ...editor, tabInstanceId: 'tab:wrong' })).body.error, 'EDITOR_NOT_VISIBLE')
  assert.equal((await h.post(client, 'lease', { ...editor, projectId: 'decoy' })).body.error, 'EDITOR_NOT_VISIBLE')
  assert.equal((await h.post(client, 'lease', { ...editor, editorInstanceId: 'decoy' })).body.error, 'EDITOR_NOT_VISIBLE')
  client.editor('demo', null, { editorInstanceId: undefined })
  assert.equal((await h.post(client, 'lease', editor)).body.error, 'EDITOR_NOT_VISIBLE')
  client.editor('demo', null, { revision: 7 })
  const lease = (await h.post(client, 'lease', editor)).body
  assert.equal(lease.revision, 7)
  assert.equal((await h.post(client, 'renew', { leaseId: lease.leaseId, revision: 8 })).body.leaseId, lease.leaseId)
  assert.equal((await h.post(client, 'renew', { leaseId: lease.leaseId, revision: 4 })).body.revision, 8)
  client.hide()
  assert.equal((await h.post(client, 'renew', { leaseId: lease.leaseId, revision: 8 })).body.error, 'EDITOR_NOT_VISIBLE')
  assert.equal((await h.post(client, 'release', { leaseId: lease.leaseId })).body.released, true)
})

test('blocks new and existing leases during a conflict and requires a fresh lease afterward', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo')
  const conflicted = client.editor('demo', null, { conflict: true })
  assert.equal((await h.post(client, 'renew', { leaseId, revision: 1 })).body.error, 'EDITOR_NOT_VISIBLE')
  assert.equal((await h.post(client, 'lease', conflicted)).body.error, 'EDITOR_NOT_VISIBLE')
  client.editor('demo')
  assert.equal((await h.post(client, 'renew', { leaseId, revision: 1 })).body.error, 'LEASE_INVALID')
  await rejectsCode(h.execute('clip_view', { action: 'pause' }), 'EDITOR_NOT_VISIBLE')
  assert.deepEqual(client.events, [])
  assert.notEqual(await acquire(h, client, 'demo'), leaseId)
})

test('requires a Workflow binding for a canvas lease using the proven conversation', async t => {
  const h = fixture(t)
  const client = h.connect('canvas')
  const wrong = { ...binding, nodeId: 'other-node' }
  assert.equal((await h.post(client, 'lease', client.editor(binding.projectId, wrong))).body.error, 'clip-binding-mismatch')
  assert.equal((await h.post(client, 'lease', client.editor(binding.projectId, binding))).status, 200)
  assert.deepEqual(h.workflowCalls.at(-1), { value: binding, sessionId: 'chat-a' })
})

test('blocks ambiguous edits and binds claim, receipt and idempotency to exactly one window', async t => {
  const h = fixture(t)
  const a = h.connect('one')
  const b = h.connect('two')
  const firstLease = await acquire(h, a, 'demo')
  const secondLease = await acquire(h, b, 'other')
  await rejectsCode(h.execute('clip_edit', editArgs('ambiguous')), 'AMBIGUOUS_TARGET', error =>
    error.details.candidates.map(({ projectId }) => projectId).join(',') === 'demo,other')
  await rejectsCode(h.execute('clip_edit', editArgs('wrong-project', { projectId: 'unrelated' })), 'AMBIGUOUS_TARGET')
  assert.deepEqual([...a.events, ...b.events], [])
  const args = editArgs('exact-edit', { projectId: 'demo', windowInstanceId: 'one', baseRevision: 1 })
  const result = h.execute('clip_edit', args)
  const duplicate = h.execute('clip_edit', { ...args, operations: [{ trackType: 'video', type: 'add_track' }] })
  assert.deepEqual(a.events, [{ type: 'omnimux:clip:command', payload: { requestId: 'exact-edit' } }])
  assert.deepEqual(b.events, [])
  const request = { leaseId: firstLease, requestId: args.requestId }
  assert.equal((await h.post(b, 'claim', request)).status, 403)
  assert.equal((await h.post(a, 'claim', { ...request, leaseId: secondLease })).status, 403)
  assert.equal((await h.post(a, 'receipt', { ...request, result: editResult() })).body.error, 'REQUEST_NOT_CLAIMED')
  const { command } = (await h.post(a, 'claim', request)).body
  assert.equal(command.operation, 'clip_edit')
  assert.equal(command.baseRevision, 1)
  assert.equal(command.editorInstanceId, 'editor-one')
  assert.deepEqual((await h.post(a, 'claim', request)).body, { status: 'claimed' })
  const receipt = { ...request, receiptToken: command.receiptToken, result: editResult() }
  const wrongToken = command.receiptToken.replace(/^./, (letter) => letter === 'A' ? 'B' : 'A')
  assert.equal((await h.post(b, 'receipt', receipt)).status, 403)
  for (const receiptToken of [wrongToken, undefined]) {
    const denied = await h.post(a, 'receipt', { ...receipt, receiptToken })
    assert.equal(denied.status, 403)
    assert.equal(denied.body.error, 'WINDOW_UNAUTHORIZED')
  }
  assert.deepEqual((await h.post(a, 'claim', request)).body, { status: 'claimed' })
  const accepted = await h.post(a, 'receipt', receipt)
  assert.equal(accepted.body.status, 'succeeded')
  assert.equal((await h.post(a, 'receipt', { ...receipt, receiptToken: wrongToken })).status, 403)
  assert.deepEqual(await h.post(a, 'receipt', receipt), accepted)
  assert.equal((await h.post(a, 'receipt', { ...receipt, result: editResult(3) })).body.error, 'REQUEST_ID_CONFLICT')
  assert.deepEqual(await result, accepted.body.result)
  assert.deepEqual(await duplicate, accepted.body.result)
  assert.deepEqual(await h.execute('clip_edit', args), accepted.body.result)
  await rejectsCode(h.execute('clip_edit', { ...args, description: 'Different edit' }), 'REQUEST_ID_CONFLICT')
  await rejectsCode(h.execute('clip_edit', { ...args, windowInstanceId: 'two' }), 'REQUEST_ID_CONFLICT')
  assert.equal(a.events.length, 1)
  const fallbackExec = { agent: { session: {} }, session: { id: 'chat-a' } }
  await rejectsCode(h.execute('clip_edit', editArgs('old-fresh-request', { windowInstanceId: 'one', baseRevision: 1 }), fallbackExec),
    'REVISION_CONFLICT', error => error.details.currentRevision === 2)
})

test('lists a retained canvas project as hidden after its lease is released and Studio takes over', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const canvasLease = await acquire(h, client, binding.projectId, binding)
  assert.equal((await h.post(client, 'release', { leaseId: canvasLease })).body.released, true)
  await acquire(h, client, 'demo')
  client.retainCanvas(binding)

  const hiddenEdit = requestId => h.execute('clip_edit', editArgs(requestId, { projectId: binding.projectId }))
  await assert.rejects(hiddenEdit('hidden-canvas'), error => {
    assert.equal(error.code, 'AMBIGUOUS_TARGET')
    assert.deepEqual(error.details.candidates, [
      { projectId: 'demo', mode: 'standalone', title: 'demo', windowInstanceId: 'one', visible: true },
      { ...binding, mode: 'canvas', title: 'Canvas Clip', windowInstanceId: 'one', visible: false },
    ])
    return true
  })
  assert.deepEqual(h.workflowCalls.at(-1), { value: binding, sessionId: 'chat-a' })

  for (const hint of [{ ...binding, nodeId: 'other-node' }, null]) {
    client.retainCanvas(hint)
    await assert.rejects(hiddenEdit(`retained-${hint?.nodeId ?? 'closed'}`), error => {
      assert.equal(error.code, 'AMBIGUOUS_TARGET')
      assert.deepEqual(error.details.candidates.map(candidate => candidate.projectId), ['demo'])
      return true
    })
  }
  assert.deepEqual(client.events, [])
})

test('dispatches the authenticated viewport revision before renewal and rechecks at claim', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo', null, { revisionEpoch: 0 })
  client.editor('demo', null, { revision: 2, revisionEpoch: 0 })
  const requestId = 'viewport-before-renew'
  const pending = h.execute('clip_edit', editArgs(requestId, { baseRevision: 2 }))
  const settlement = pending.then(result => ({ result }), error => ({ error }))

  assert.deepEqual(client.events, [{ type: 'omnimux:clip:command', payload: { requestId } }])
  client.editor('demo', null, { revision: 3, revisionEpoch: 0 })
  const claim = await h.post(client, 'claim', { leaseId, requestId })
  assert.equal(claim.status, 409)
  assert.deepEqual(claim.body.details, { currentRevision: 3, currentRevisionEpoch: 0 })
  assert.equal(claim.body.command, undefined)
  assert.equal((await settlement).error?.code, 'REVISION_CONFLICT')
})

test('a lower adopted viewport supersedes a stale heartbeat and a delayed old receipt on the same lease', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo', null, { revision: 7, revisionEpoch: 0 })
  const delayedArgs = editArgs('before-adoption', { baseRevision: 7 })
  const delayed = h.execute('clip_edit', delayedArgs)
  const delayedSettlement = delayed.then(result => ({ result }), error => ({ error }))
  const request = { leaseId, requestId: delayedArgs.requestId }
  const { command } = (await h.post(client, 'claim', request)).body
  assert.equal(command.baseRevision, 7)

  client.editor('demo', null, { revision: 3, revisionEpoch: 1 })
  const staleRenew = await h.post(client, 'renew', { leaseId, revision: 7, revisionEpoch: 0 })
  assert.equal(staleRenew.body.leaseId, leaseId)
  assert.equal(staleRenew.body.revision, 3)
  assert.equal((await h.post(client, 'receipt', {
    ...request, receiptToken: command.receiptToken, result: editResult(8),
  })).body.status, 'succeeded')
  const prior = (await delayedSettlement).result
  assert.equal(prior?.revision, 8)
  assert.deepEqual(await h.execute('clip_edit', delayedArgs), prior)
  for (const baseRevision of [7, 3]) {
    await rejectsCode(h.execute('clip_edit', editArgs(`stale-${baseRevision}`, { baseRevision })), 'REVISION_CONFLICT',
      error => error.details.currentRevision === 3 && error.details.currentRevisionEpoch === 1)
  }
  assert.equal(client.events.length, 1)
  const newArgs = editArgs('after-adoption', { baseRevision: 3, baseRevisionEpoch: 1 })
  const fresh = h.execute('clip_edit', newArgs)
  const freshSettlement = fresh.then(result => ({ result }), error => ({ error }))
  const freshRequest = { leaseId, requestId: newArgs.requestId }
  const freshReply = (await h.post(client, 'claim', freshRequest)).body.command
  assert.equal(freshReply.baseRevision, 3)
  assert.equal(freshReply.revisionEpoch, 1)
  assert.equal((await h.post(client, 'receipt', {
    ...freshRequest, receiptToken: freshReply.receiptToken, result: editResult(4),
  })).body.status, 'succeeded')
  assert.equal((await freshSettlement).result?.revision, 4)
})

test('rechecks baseRevision at claim and protects the latest user edit', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo')
  const result = h.execute('clip_edit', editArgs('race-edit', { baseRevision: 1 }))
  const failure = rejectsCode(result, 'REVISION_CONFLICT', error => error.details.currentRevision === 9)
  await h.post(client, 'renew', { leaseId, revision: 9 })
  const claim = await h.post(client, 'claim', { leaseId, requestId: 'race-edit' })
  assert.equal(claim.status, 409)
  assert.deepEqual(claim.body.details, { currentRevision: 9, currentRevisionEpoch: 0 })
  assert.equal(claim.body.command, undefined)
  await failure
})

test('a disconnected command can recover its proven receipt without redispatch', async t => {
  const h = fixture(t)
  const first = h.connect('old')
  const leaseId = await acquire(h, first, 'demo')
  const args = editArgs('recover-edit')
  const pending = h.execute('clip_edit', args)
  const result = rejectsCode(pending, 'outcome-unknown', error => error.details.reason === 'EDITOR_OFFLINE')
  const ids = { leaseId, requestId: args.requestId }
  const { command } = (await h.post(first, 'claim', ids)).body
  first.disconnect()
  await result
  const reconnect = h.connect('new')
  await acquire(h, reconnect, 'demo')
  const wrongSession = h.connect('other-chat', 'chat-b')
  const body = { ...ids, receiptToken: command.receiptToken, result: editResult() }
  assert.equal((await h.post(reconnect, 'claim', ids)).status, 403)
  assert.equal((await h.post(wrongSession, 'receipt', body)).status, 404)
  assert.equal((await h.post(reconnect, 'receipt', { ...body, receiptToken: 'wrong' })).status, 403)
  const recovered = (await h.post(reconnect, 'receipt', body)).body.result
  assert.equal(recovered.revision, 2)
  assert.deepEqual(await h.execute('clip_edit', args), recovered)
  assert.deepEqual(reconnect.events, [])
  assert.equal(first.events.length, 1)
})

test('an expired or hidden command never becomes executable later', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo')
  const args = { requestId: 'expired-view', action: 'pause' }
  const pending = h.execute('clip_view', args)
  const failure = rejectsCode(pending, 'REQUEST_EXPIRED')
  h.tick(8500)
  const claim = await h.post(client, 'claim', { leaseId, requestId: args.requestId })
  assert.equal(claim.body.error.code, 'REQUEST_EXPIRED')
  assert.equal(claim.body.command, undefined)
  await failure
  h.tick(11 * 60_000)
  await acquire(h, client, 'demo')
  await rejectsCode(h.execute('clip_view', args), 'REQUEST_EXPIRED')
  const hidden = h.execute('clip_view', { requestId: 'hidden-view', action: 'pause' })
  const hiddenFailure = rejectsCode(hidden, 'EDITOR_NOT_VISIBLE')
  client.hide()
  await hiddenFailure
  assert.equal(client.events.length, 2)
})

test('clip_get prefers the safe live projection, advances the lease and falls back to saved projects', async t => {
  const h = fixture(t)
  h.store.create('demo', createNativeProject('demo', 'Saved draft'))
  h.store.create('other', createNativeProject('other', 'Other draft'))
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo', undefined, { revision: 4 })
  assert.equal((await h.execute('clip_get', { projectId: 'other' })).title, 'Other draft')
  assert.deepEqual(client.events, [])
  const read = h.execute('clip_get', { view: 'full', requestId: 'read-project' })
  const request = { leaseId, requestId: 'read-project' }
  const { command } = (await h.post(client, 'claim', request)).body
  assert.equal(command.operation, 'clip_get')
  const live = nativeProjectView({ ...h.store.load('demo'), revision: 5 }, { view: 'full', playheadSec: 0.8 })
  const source = { id: 'source:clip-1', version: '1:1280' }
  const result = { ...live, title: 'Live draft', mediaCount: 2, fakePath: '/private/file.mp4', media: [
    { mediaId: 'media-1', type: 'video', omnimuxSource: { ...source, path: '/private/file.mp4' } },
    { mediaId: 'media-2', type: 'image', omnimuxSource: { id: '/private/file.png', version: '1' } },
  ] }
  await h.post(client, 'receipt', { ...request, result, receiptToken: command.receiptToken })
  const snapshot = await read
  assert.equal(snapshot.title, 'Live draft')
  assert.equal(snapshot.playheadSec, 0.8)
  assert.equal(snapshot.revision, 5)
  assert.equal(snapshot.fakePath, undefined)
  assert.deepEqual(snapshot.media, [{ mediaId: 'media-1', type: 'video', omnimuxSource: source }, { mediaId: 'media-2', type: 'image' }])

  const edit = h.execute('clip_edit', editArgs('after-read', { baseRevision: snapshot.revision }))
  const next = { leaseId, requestId: 'after-read' }
  const claimed = await h.post(client, 'claim', next)
  assert.equal(claimed.body.command.baseRevision, 5)
  await h.post(client, 'receipt', { ...next, receiptToken: claimed.body.command.receiptToken, result: editResult(6) })
  assert.equal((await edit).revision, 6)
})

test('third review #8 requires an epoch observation for the selected project, conversation and editor', async t => {
  const h = fixture(t)
  h.store.create('demo', createNativeProject('demo', 'Saved project'))
  const a = h.connect('one')
  const b = h.connect('two')
  const c = h.connect('separate-chat', 'chat-b')
  const otherConversation = { session: { id: 'chat-b' } }
  const version = { revision: 2, revisionEpoch: 1, draftWriterId: 'fixture-writer' }
  const leaseA = await acquire(h, a, 'demo', undefined, version)
  const leaseB = await acquire(h, b, 'demo', undefined, version)
  await acquire(h, c, 'demo', undefined, version)

  async function read(client, leaseId, requestId, projectId = 'demo') {
    const read = h.execute('clip_get', { projectId, windowInstanceId: client.id, requestId })
    const ids = { leaseId, requestId }
    const { command } = (await h.post(client, 'claim', ids)).body
    await h.post(client, 'receipt', { ...ids, receiptToken: command.receiptToken,
      result: { projectId, view: 'summary', title: projectId, revision: 2, revisionEpoch: 1, durationSec: 0, playheadSec: 0, selectedClips: [] } })
    return read
  }

  const observed = await read(a, leaseA, 'read-a')
  const wrongWindow = h.execute('clip_edit', editArgs('wrong-window', { windowInstanceId: b.id, baseRevision: 2, validateOnly: true })).catch(error => error)
  assert.deepEqual(b.events, [])
  const { code, details } = await wrongWindow
  assert.deepEqual({ code, details }, { code: 'REVISION_CONFLICT', details: { currentRevision: 2, currentRevisionEpoch: 1 } })
  await rejectsCode(h.execute('clip_edit', editArgs('wrong-conversation', { baseRevision: 2 }), otherConversation), 'REVISION_CONFLICT')
  assert.deepEqual(c.events, [])

  a.hide()
  await rejectsCode(h.execute('clip_edit', editArgs('wrong-implicit-window', { projectId: 'demo', baseRevision: 2 })), 'REVISION_CONFLICT')
  assert.deepEqual(b.events, [])
  assert.partialDeepStrictEqual(observed, { windowInstanceId: a.id, revision: 2, revisionEpoch: 1 })
  assert.equal((await h.execute('clip_get', { projectId: 'demo' }, {})).revisionEpoch, 0)
  await rejectsCode(h.execute('clip_edit', editArgs('saved-read-is-not-live', { baseRevision: 2 })), 'REVISION_CONFLICT')

  const adopted = await read(b, leaseB, 'read-b')
  const previewArgs = editArgs('dry-after-read', { baseRevision: adopted.revision, validateOnly: true })
  const preview = h.execute('clip_edit', previewArgs)
  const previewIds = { leaseId: leaseB, requestId: previewArgs.requestId }
  const { command: previewCommand } = (await h.post(b, 'claim', previewIds)).body
  await h.post(b, 'receipt', { ...previewIds, receiptToken: previewCommand.receiptToken,
    result: { ...editResult(2), undoStep: false, persisted: false, synchronized: false } })
  assert.equal((await preview).undoStep, false)
  assert.deepEqual(await h.execute('clip_edit', previewArgs), await preview)
  await rejectsCode(h.execute('clip_edit', { ...previewArgs, baseRevisionEpoch: 1 }), 'REQUEST_ID_CONFLICT')
  await rejectsCode(h.execute('clip_edit', editArgs('explicit-stale-epoch', { baseRevision: 2, baseRevisionEpoch: 0 })), 'REVISION_CONFLICT')

  await h.post(b, 'release', { leaseId: leaseB })
  const otherProjectLease = await acquire(h, b, 'other', undefined, version)
  await rejectsCode(h.execute('clip_edit', editArgs('same-editor-wrong-project', { baseRevision: 2 })), 'REVISION_CONFLICT')
  await read(b, otherProjectLease, 'read-other-project', 'other')
  await h.post(b, 'release', { leaseId: otherProjectLease })
  await acquire(h, b, 'demo', undefined, { ...version, editorInstanceId: 'replacement-editor' })
  await rejectsCode(h.execute('clip_edit', editArgs('same-window-rebuilt-editor', { baseRevision: 2 })), 'REVISION_CONFLICT')
})

test('clip_open waits for the exact visible canvas lease on the selected window', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const other = h.connect('two')
  const params = { ...binding, requestId: 'open-node', windowInstanceId: client.id }
  let resolved = false
  const opening = h.execute('clip_open', params).then(value => { resolved = true; return value })
  assert.deepEqual(client.events, [{ type: 'omnimux:clip:open', payload: { requestId: params.requestId, sessionId: 'chat-a',
    view: { workspaceId: binding.workspaceId, clip: { ...binding, mode: 'canvas' } } } }])
  assert.deepEqual(other.events, [])
  await acquire(h, other, binding.projectId, binding)
  await acquire(h, client, 'wrong')
  assert.equal(resolved, false)
  await acquire(h, client, binding.projectId, binding)
  const opened = await opening
  assert.equal(opened.windowInstanceId, client.id)
  assert.partialDeepStrictEqual(opened, { projectId: binding.projectId, mode: 'canvas', binding })
  assert.deepEqual(await h.execute('clip_open', params), opened)
  assert.equal(client.events.length, 1)
})

function samplePng(width, height) {
  function chunk(name, data) {
    const header = Buffer.alloc(4)
    header.writeUInt32BE(data.length)
    const payload = Buffer.concat([Buffer.from(name), data])
    const checksum = Buffer.alloc(4)
    checksum.writeUInt32BE(crc32(payload))
    return Buffer.concat([header, payload, checksum])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const rows = Buffer.alloc((4 * width + 1) * height)
  rows[1] = 255
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

test('clip_snapshot delivers verified PNG bytes and rejects a placeholder or path-only receipt', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo')
  const tool = h.tools.get('clip_snapshot')
  const real = samplePng(12, 9)
  const frames = [{ path: '/outside/any.png' }, { base64: samplePng(1, 1).toString('base64') },
    { base64: real.toString('base64'), timeSec: 0.96, requestedTimeSec: 1 }]
  for (const [index, frame] of frames.entries()) {
    const requestId = `snapshot-${index}`
    const attempt = tool.execute({ requestId, times: [1] }, exec)
    const failure = index < 2 ? rejectsCode(attempt, 'INVALID_RECEIPT') : null
    const { command } = (await h.post(client, 'claim', { leaseId, requestId })).body
    const receipt = await h.post(client, 'receipt', { leaseId, requestId, receiptToken: command.receiptToken,
      result: { revision: 1, frames: [{ timeSec: 1, ...frame }] } })
    if (failure) {
      assert.equal(receipt.status, 400)
      await failure
      assert.deepEqual(readdirSync(h.paths.snapshotsDir), [])
    } else {
      const value = await attempt
      assert.deepEqual(readFileSync(value.frames[0].path), real)
      assert.equal(value.frames[0].width, 12)
      assert.equal(value.frames[0].height, 9)
      assert.equal(value.frames[0].timeSec, 0.96)
      assert.equal(value.frames[0].requestedTimeSec, 1)
      assert.equal(value.frames[0].base64, undefined)
      assert.match(tool.output.render({}, value)[0].text, /12×9 PNG/)
    }
  }
})

test('rejects Motion approval fields and resolves only workspace media when the editor claims', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo')
  const identity = { session: { id: 'chat-a', header: { cwd: h.paths.projectsDir } } }
  writeFileSync(join(h.paths.projectsDir, 'video.mp4'), 'media bytes')
  writeFileSync(join(h.home, 'outside.mp4'), 'outside')
  symlinkSync(join(h.home, 'outside.mp4'), join(h.paths.projectsDir, 'symlink.mp4'))
  await rejectsCode(h.execute('clip_edit', editArgs('motion-attempt', {
    operations: [{ type: 'set_clip_effect', clipId: 'c', transform: { approved: true } }],
  }), identity), 'motion-expression-denied')
  for (const [requestId, path, expected] of [['external-import', 'https://example.invalid/video.mp4', 403], ['unsafe-import', 'symlink.mp4', 403], ['workspace-import', 'video.mp4', 200]]) {
    const pending = h.execute('clip_edit', editArgs(requestId, { operations: [{ type: 'import_media', path }] }), identity)
    const failure = expected === 403 ? rejectsCode(pending, 'path-denied') : null
    const { status, body } = await h.post(client, 'claim', { leaseId, requestId })
    assert.equal(status, expected)
    if (failure) await failure
    else {
      const [operation] = body.command.args.operations
      assert.equal(operation.path, undefined)
      const source = new URL(operation.sourceUrl, 'http://localhost')
      assert.equal(source.pathname, '/omnimux-workflow/api/local-file')
      assert.equal(source.searchParams.get('path'), join(h.paths.projectsDir, path))
      assert.ok(source.searchParams.get('rev'))
      const result = editResult(2, { type: 'import_media', mediaId: 'media-1', path: '/private/media.mp4' })
      await h.post(client, 'receipt', { leaseId, requestId, receiptToken: body.command.receiptToken, result })
      assert.deepEqual((await pending).results, [{ type: 'import_media', mediaId: 'media-1' }])
    }
  }
})

test('the tool accepts the native filter intensity ceiling and rejects values above it', async t => {
  const h = fixture(t)
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo')
  const params = (intensity) => editArgs('filter-edit', {
    operations: [{ type: 'set_clip_effect', clipId: 'clip-1', filterId: 'neutral', filterIntensity: intensity }],
  })
  await rejectsCode(h.execute('clip_edit', params(101)), 'invalid-json', (error) => error.message.includes('filterIntensity'))
  assert.deepEqual(client.events, [])
  const result = h.execute('clip_edit', params(100))
  const request = { leaseId, requestId: 'filter-edit' }
  const { command } = (await h.post(client, 'claim', request)).body
  assert.equal(command.args.operations[0].filterIntensity, 100)
  await h.post(client, 'receipt', { ...request, receiptToken: command.receiptToken,
    result: editResult(2, { type: 'set_clip_effect', clipId: 'clip-1' }) })
  assert.equal((await result).revision, 2)
})

test('uses the pinned export job receipt after the source editor switches away', async t => {
  let job
  let begins = 0
  const proof = '1'.repeat(43)
  const exportJobs = {
    begin(options) {
      begins++
      job = { ...options, exportJobId: 1, status: 'awaiting-upload', fileSaved: false, canvasCommitted: false }
      return { exportJobId: 1, uploadToken: proof }
    },
    get() { return job },
    authorizeUpload({ uploadToken }) {
      if (uploadToken !== proof) throw ClipDomainError.pathDenied()
    },
    upload({ exportJobId, projectId, uploadToken, tempPath }) {
      assert.equal(exportJobId, '1')
      assert.equal(projectId, 'demo')
      assert.equal(uploadToken, proof)
      assert.equal(readFileSync(tempPath, 'utf8'), 'fixture MP4 data')
      job = { ...job, status: 'file-saved', fileSaved: true, bytes: 16,
        output: { durationMs: 1000, width: 1280, height: 720, videoPath: '/test/verified.mp4' } }
      return job
    },
  }
  const h = fixture(t, { exportJobs })
  const client = h.connect('one')
  const leaseId = await acquire(h, client, 'demo', undefined, { revision: 5 })
  await rejectsCode(h.execute('clip_export', { confirm: false }), 'CONFIRMATION_REQUIRED')
  assert.equal(begins, 0)
  const args = { confirm: true, requestId: 'export-demo', baseRevision: 5, resolution: '720p', fps: 24 }
  const attempt = h.execute('clip_export', args)
  const ids = { leaseId, requestId: args.requestId }
  const { command } = (await h.post(client, 'claim', ids)).body
  assert.equal(command.exportJobId, 1)
  assert.equal(command.uploadToken, proof)
  assert.equal(command.args.resolution, '720p')
  assert.equal(command.args.fps, 24)
  assert.equal(job.projectRevision, 5)
  assert.equal((await h.post(client, 'receipt', { ...ids, receiptToken: command.receiptToken,
    result: { fileSaved: true, path: '/forged.mp4' } })).body.status, 'claimed')
  client.hide()
  const path = '/exports/1/upload?projectId=demo'
  const headers = { 'content-type': 'application/octet-stream', 'x-clip-export-proof': proof }
  assert.equal((await h.http('POST', path, Buffer.from('fixture MP4 data'), undefined, { ...headers, 'x-clip-export-proof': '2'.repeat(43) })).status, 403)
  const upload = await h.http('POST', path, Buffer.from('fixture MP4 data'), undefined, headers)
  assert.equal(upload.body.fileSaved, true)
  const result = await attempt
  assert.equal(result.output.videoPath, '/test/verified.mp4')
  assert.equal(result.output.durationSec, 1)
  assert.deepEqual(await h.execute('clip_export', args), result)
  assert.equal(begins, 1)
  assert.deepEqual(readdirSync(h.paths.tmpDir), [])
})

test('third review #8 reserves exports with the authenticated editor epoch and writer', async t => {
  const begins = []
  const exportJobs = {
    begin(options) { begins.push(options); return { exportJobId: begins.length, uploadToken: 'fixture-proof' } },
    get: () => ({ status: 'file-saved', fileSaved: true, output: { durationMs: 1000 } }),
  }
  const h = fixture(t, { exportJobs })
  const client = h.connect('one')
  const version = { revision: 2, revisionEpoch: 1, draftWriterId: 'trusted-writer' }
  const leaseId = await acquire(h, client, 'demo', undefined, version)

  const stalePlan = h.execute('clip_export', { confirm: true, baseRevision: 2 }).catch(error => error)
  assert.deepEqual(client.events, [])
  assert.equal((await stalePlan).code, 'REVISION_CONFLICT')
  await rejectsCode(h.execute('clip_export', { confirm: true, baseRevisionEpoch: 0 }), 'REVISION_CONFLICT')
  assert.deepEqual(begins, [])

  for (const [requestId, plan] of [['export-current', {}], ['export-planned', { baseRevision: 2, baseRevisionEpoch: 1 }]]) {
    const pending = h.execute('clip_export', { confirm: true, requestId, ...plan })
    const settlement = pending.then(result => ({ result }), error => ({ error }))
    const claim = await h.post(client, 'claim', { leaseId, requestId, draftWriterId: 'untrusted-body', revisionEpoch: 91 })
    assert.equal(claim.status, 200)
    assert.equal(claim.body.command.revisionEpoch, 1)
    assert.equal(claim.body.command.draftWriterId, 'trusted-writer')
    assert.equal((await settlement).result.fileSaved, true)
    assert.partialDeepStrictEqual(begins.at(-1), { requestId, projectId: 'demo', projectRevision: 2,
      revisionEpoch: 1, editorInstanceId: 'editor-one', draftWriterId: 'trusted-writer' })
  }

  const pending = h.execute('clip_export', { confirm: true, requestId: 'export-adopts-before-claim' })
  const rejected = rejectsCode(pending, 'REVISION_CONFLICT')
  client.editor('demo', undefined, { ...version, revisionEpoch: 2 })
  const claim = await h.post(client, 'claim', { leaseId, requestId: 'export-adopts-before-claim' })
  assert.deepEqual(claim.body.details, { currentRevision: 2, currentRevisionEpoch: 2 })
  await rejected
  assert.equal(begins.length, 2)
})

async function mountClipToolRuntime(t, home) {
  withHostHome(t, home)
  const context = new Context()
  t.after(() => context.fiber.dispose())
  await context.plugin({ apply(ctx) { ctx.provide('systemPrompt', { tools() {}, section() {} }) } })
  await context.plugin(ToolRuntime)
  await context.plugin(NativeToolRegistry)
  await context.plugin({ inject: moduleInject, apply })
  return context.get('tools')
}

test('Clip activates with the pinned DSH tool runtime and exposes supported schemas', async t => {
  const { home, specs, store } = fixture(t)
  const runtime = await mountClipToolRuntime(t, home)
  assert.deepEqual(runtime.getAll().map(definition => projectToolSchema(definition, false).name).sort(), specs.map(({ name }) => name).sort())
  for (const { name } of specs) {
    const definition = runtime.get(name)
    assert.doesNotThrow(() => assertObjectJsonSchema(definition.parameters), `${name} input schema`)
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema), `${name} output schema`)
  }

  const get = runtime.get('clip_get')
  const schema = get.output.schema
  assert.deepEqual(schema.required, ['revision', 'revisionEpoch'])
  assert.deepEqual(schema.properties, {
    revision: { type: 'integer' },
    revisionEpoch: { type: 'integer' },
    windowInstanceId: { type: 'string' },
  })
  store.create('demo', createNativeProject('demo'))
  const saved = await get.execute({ projectId: 'demo' })
  assert.equal(Object.hasOwn(saved, 'windowInstanceId'), false)
  assert.deepEqual(validateJsonSchemaValue(schema, saved), [])
  assert.ok(validateJsonSchemaValue(schema, { revision: saved.revision }).length > 0)
  await rejectsCode(get.execute({ projectId: 'demo', windowInstanceId: 'invalid window' }), 'invalid-json',
    error => error.message.includes('Invalid windowInstanceId'))
  await rejectsCode(runtime.get('clip_edit').execute(editArgs('empty-batch', { operations: [] })), 'invalid-json',
    error => error.message.includes('clip_edit.operations'))
})

test('Clip dispatches clip_get and rejects a result missing revisionEpoch through ToolRuntime', async t => {
  const { home, store } = fixture(t)
  const runtime = await mountClipToolRuntime(t, home)
  store.create('demo', createNativeProject('demo'))
  const dispatch = async (callId) => {
    const batch = await runtime.execute({
      calls: [{ type: 'tool-call', id: callId, name: 'clip_get', arguments: JSON.stringify({ projectId: 'demo' }) }],
      signal: new AbortController().signal,
    })
    return batch.results[0].result
  }

  const saved = await dispatch('clip-get-saved')
  assert.equal(saved.isError, false, saved.error?.message)
  assert.partialDeepStrictEqual(saved.value, { projectId: 'demo', revision: 1, revisionEpoch: 0 })
  assert.equal(Object.hasOwn(saved.value, 'windowInstanceId'), false)

  const definition = runtime.get('clip_get')
  const execute = definition.execute
  t.mock.method(definition, 'execute', async (args, exec) => {
    const value = await execute(args, exec)
    const incomplete = { ...value }
    delete incomplete.revisionEpoch
    return incomplete
  })

  const invalid = await dispatch('clip-get-missing-epoch')
  assert.equal(invalid.isError, true)
  assert.equal(invalid.error?.info?.code, 'INVALID_TOOL_OUTPUT')
  assert.match(invalid.error.message, /missing required property "value\.revisionEpoch"/)
  assert.equal(Object.hasOwn(invalid, 'value'), false)
})

test('host apply provides the native seam and registers routes through guarded injects', async t => {
  const h = fixture(t)
  withHostHome(t, h.home)
  const provided = new Map()
  const effects = []
  const mounted = []
  const ctx = {
    tools: { register() {} }, systemPrompt: { section() {} }, provide: (name, value) => provided.set(name, value),
    get: (name) => provided.get(name),
    effect(fn, label) { effects.push(label); fn() },
    inject(_deps, mount) {
      mount({ get: name => name === 'webServer' ? { register(route) { mounted.push(route.path); return () => {} } } : undefined,
        effect: this.effect })
    },
  }
  apply(ctx)
  const seam = provided.get('clipEditor')
  const opened = await seam.open({ projectId: 'seam' })
  assert.equal((await seam.get(opened.projectId)).id, opened.projectId)
  assert.equal(typeof seam.export, 'function')
  assert.deepEqual(mounted, [prefix])
  assert.deepEqual(effects, ['omnimux-clip: live commands', 'omnimux-clip: prompt', 'omnimux-clip: tools', 'omnimux-clip: http routes'])
})

test('clip_templates and GET /templates enforce auth, parity, and Host custom template security (#phase1)', async (t) => {
  const validCustomTemplate = {
    schemaVersion: 1,
    id: 'custom-callout-card',
    name: 'Custom Callout Card',
    category: 'callout',
    description: 'Asset-library callout card',
    tags: ['callout'],
    duration: 3.5,
    layers: [
      {
        id: 'label',
        name: 'Label',
        kind: 'text',
        visible: true,
        x: 960,
        y: 540,
        width: 800,
        height: 120,
        rotation: 0,
        opacity: 1,
        text: { text: 'Hello', style: { fontSize: 48, color: '#ffffff' } },
      },
    ],
    parameters: [
      {
        id: 'title',
        label: 'Title',
        type: 'text',
        defaultValue: 'Hello',
        targets: [{ layerId: 'label', property: 'text' }],
      },
    ],
  }
  const badSvgTemplate = {
    ...validCustomTemplate,
    id: 'bad-svg-tpl',
    layers: [
      {
        id: 'badge',
        name: 'Badge',
        kind: 'svg',
        visible: true,
        x: 960,
        y: 540,
        width: 200,
        height: 200,
        rotation: 0,
        opacity: 1,
        svg: {
          svgContent: '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>',
          viewBoxWidth: 10,
          viewBoxHeight: 10,
        },
      },
    ],
    parameters: [],
  }
  const assetRecords = new Map([
    ['ast_valid', {
      id: 'ast_valid',
      type: 'style',
      files: [{ id: 'fil_valid', original_name: 'card.json', kind: 'text', size: 512 }],
      content: JSON.stringify(validCustomTemplate),
    }],
    ['ast_bad_svg', {
      id: 'ast_bad_svg',
      type: 'custom',
      files: [{ id: 'fil_bad_svg', original_name: 'bad.json', kind: 'text', size: 512 }],
      content: JSON.stringify(badSvgTemplate),
    }],
    ['ast_proto', {
      id: 'ast_proto',
      type: 'custom',
      files: [{ id: 'fil_proto', original_name: 'proto.json', kind: 'text', size: 512 }],
      content: JSON.stringify(validCustomTemplate).replace(/\}$/, ',"__proto__":{"polluted":true}}'),
    }],
    ['ast_denied', {
      id: 'ast_denied',
      type: 'custom',
      files: [{ id: 'fil_denied', original_name: 'denied.json', kind: 'text', size: 128 }],
    }],
  ])
  const getAssetLibrary = () => ({
    getAsset: (id) => assetRecords.get(id) ?? null,
    listAssets: ({ type } = {}) => [...assetRecords.values()].filter((row) => !type || row.type === type),
    readTextFile: async (assetId, fileId) => {
      if (assetId === 'ast_denied') throw Object.assign(new Error('denied'), { code: 'path-denied' })
      const row = assetRecords.get(assetId)
      if (!row || !row.files.some((f) => f.id === fileId)) throw Object.assign(new Error('missing'), { code: 'path-not-found' })
      return { content: row.content }
    },
  })
  const h = fixture(t, { getAssetLibrary })

  // Unauthenticated and missing-connection fail-closed checks on GET /templates
  const denied = await h.http('GET', '/templates', undefined, undefined, { 'deny-request': '1' })
  assert.equal(denied.status, 401)
  let noConnHandler
  const dispatcher = createClipDispatcher({
    paths: h.paths, store: h.store, broker: undefined, getAssetLibrary,
  })
  registerClipRoutes({ register(route) { noConnHandler = route.handler; return () => {} } }, dispatcher, {
    getConnection: () => undefined,
  })
  const noConnRes = {}
  await noConnHandler(Object.assign(Readable.from([]), { method: 'GET', url: `${prefix}/templates`, headers: { host: '127.0.0.1:45812' } }), {
    writeHead(status) { noConnRes.status = status },
    end(text) { noConnRes.body = text ? JSON.parse(text) : null },
  })
  assert.equal(noConnRes.status, 503)

  // Parity between clip_templates tool and GET /omnimux-clip/api/templates
  const toolCatalog = await h.execute('clip_templates', { kind: 'all', includeAssetLibrary: true })
  const httpCatalog = await h.http('GET', '/templates?kind=all&includeAssetLibrary=true')
  assert.equal(httpCatalog.status, 200)
  assert.deepEqual(httpCatalog.body, toolCatalog)
  assert.equal(toolCatalog.graphicTemplates.filter((item) => item.source === 'builtin').length, 11)
  assert.ok(toolCatalog.graphicTemplates.some((item) => item.id === 'custom-callout-card' && item.source === 'asset-library' && item.libraryAssetId === 'ast_valid'))
  assert.equal(toolCatalog.graphicTemplates.some((item) => item.id === 'bad-svg-tpl'), false)
  assert.ok(toolCatalog.editingTemplates.some((item) => item.id === 'overlay-progress-bar'))
  assert.ok(toolCatalog.textAnimationPresets.includes('typewriter'))

  await rejectsCode(h.execute('clip_templates', { templateId: 'nonexistent-tpl' }), 'template-not-found')

  // Host authorization for add_graphic_instance & apply_editing_template
  h.store.create('demo', createNativeProject('demo'))
  const client = h.connect('tpl-win')
  const leaseId = await acquire(h, client, 'demo')

  for (const [requestId, operations, code, expectedStatus] of [
    ['tpl-unknown-builtin', [{ type: 'add_graphic_instance', templateId: 'missing-tpl', startSec: 0 }], 'template-not-found', 404],
    ['tpl-unknown-editing', [{ type: 'apply_editing_template', clipId: 'c1', templateId: 'missing-recipe' }], 'template-not-found', 404],
    ['tpl-bad-svg', [{ type: 'add_graphic_instance', libraryAssetId: 'ast_bad_svg', startSec: 0 }], 'template-invalid', 400],
    ['tpl-proto', [{ type: 'add_graphic_instance', libraryAssetId: 'ast_proto', startSec: 0 }], 'template-invalid', 400],
    ['tpl-denied', [{ type: 'add_graphic_instance', libraryAssetId: 'ast_denied', startSec: 0 }], 'path-denied', 403],
  ]) {
    const pending = h.execute('clip_edit', {
      requestId,
      description: `Reject ${requestId}`,
      operations,
    })
    const failure = rejectsCode(pending, code)
    const claimed = await h.post(client, 'claim', { leaseId, requestId })
    assert.equal(claimed.status, expectedStatus, JSON.stringify(claimed.body))
    await failure
  }
  await rejectsCode(
    h.execute('clip_edit', {
      requestId: 'tpl-motion-expr',
      description: 'Reject motion expression injection',
      operations: [{ type: 'set_keyframes', clipId: 'c1', keyframes: [{ property: 'opacity', timeSec: 0, value: 1 }], expressions: ['x'] }],
    }),
    'motion-expression-denied',
  )

  // Valid Host custom template resolves and forwards resolvedTemplate in live command
  const validEditPromise = h.execute('clip_edit', {
    requestId: 'tpl-valid-custom',
    description: 'Insert valid custom graphic template',
    operations: [{ type: 'add_graphic_instance', libraryAssetId: 'ast_valid', startSec: 0.5, params: [{ id: 'title', value: 'Hi' }] }],
  })
  const claimed = await h.post(client, 'claim', { leaseId, requestId: 'tpl-valid-custom' })
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body))
  const { command } = claimed.body
  try {
    assert.equal(command.args.operations[0].resolvedTemplate.id, 'custom-callout-card')
  } finally {
    await h.post(client, 'receipt', {
      leaseId,
      requestId: 'tpl-valid-custom',
      receiptToken: command.receiptToken,
      result: editResult(2, {
        type: 'add_graphic_instance',
        instanceId: 'g1',
        templateId: 'custom-callout-card',
        trackId: 't1',
        startSec: 0.5,
        durationSec: 3.5,
        memberClipIds: ['g1__label'],
      }),
    })
  }
  const editRes = await validEditPromise
  assert.equal(editRes.results[0].instanceId, 'g1')
  assert.deepEqual(editRes.results[0].memberClipIds, ['g1__label'])
})

test('clip_analyze, GET /projects/:id/transcript, Phase 2 clip_edit schemas, and clip_get full projections (#phase2)', async (t) => {
  const h = fixture(t)
  const seeded = createNativeProject('demo', 'Transcript Demo')
  seeded.timeline.duration = 8
  seeded.mediaLibrary.items.push({
    id: 'm-bgm',
    name: 'bgm.mp3',
    type: 'audio',
    fileHandle: null,
    blob: null,
    metadata: { duration: 12, fileSize: 1024, codec: 'aac', sampleRate: 44100, channels: 2 },
    thumbnailUrl: null,
    waveformData: null,
  })
  seeded.timeline.tracks.push({
    id: 'a-bgm',
    name: 'BGM',
    type: 'audio',
    locked: false,
    muted: false,
    clips: [{
      id: 'c-bgm',
      mediaId: 'm-bgm',
      trackId: 'a-bgm',
      startTime: 0,
      duration: 6,
      inPoint: 0,
      outPoint: 6,
      speed: 1,
      volume: 1,
      audioType: 'music',
      effects: [],
      audioEffects: [],
      keyframes: [],
      metadata: {
        liveDucking: { enabled: true, amountDb: 14, attackMs: 250, releaseMs: 350, holdMs: 200 },
      },
    }],
    transitions: [],
  })
  seeded.timeline.markers.push({
    id: 'mk-1',
    time: 1.5,
    duration: 0.5,
    label: 'Hook Beat',
    color: '#ef4444',
    kind: 'chapter',
    comment: 'Drop visual hook',
  })
  seeded.timeline.subtitles.push(
    {
      id: 'sub-1',
      text: 'Um hello world.',
      startTime: 0.2,
      endTime: 1.4,
      speaker: 'Host',
      language: 'en',
      animationStyle: 'word-highlight',
      style: {
        fontFamily: 'Inter',
        fontSize: 42,
        color: '#ffffff',
        backgroundColor: 'rgba(0,0,0,0.6)',
        position: 'bottom',
        highlightColor: '#facc15',
        boxRadius: 8,
        safeMargin: 0.08,
      },
      words: [
        { text: 'Um', startTime: 0.2, endTime: 0.5 },
        { text: 'hello', startTime: 0.6, endTime: 1.0 },
        { text: 'world.', startTime: 1.0, endTime: 1.4 },
      ],
    },
    {
      id: 'sub-2',
      text: 'Awesome product demo.',
      startTime: 2.3,
      endTime: 4.0,
      speaker: 'Host',
      language: 'en',
      animationStyle: 'karaoke',
      words: [
        { text: 'Awesome', startTime: 2.3, endTime: 2.9 },
        { text: 'product', startTime: 3.0, endTime: 3.5 },
        { text: 'demo.', startTime: 3.5, endTime: 4.0 },
      ],
    },
  )
  h.store.create('demo', seeded)

  // Saved clip_get full projection returns markers, word-level subtitles, audioType, liveDucking, extended style
  const fullSaved = await h.execute('clip_get', { projectId: 'demo', view: 'full' })
  assert.equal(fullSaved.markerCount, 1)
  assert.equal(fullSaved.markers.length, 1)
  assert.equal(fullSaved.markers[0].label, 'Hook Beat')
  assert.equal(fullSaved.clips[0].audioType, 'music')
  assert.deepEqual(fullSaved.clips[0].liveDucking, { enabled: true, amountDb: 14, attackMs: 250, releaseMs: 350, holdMs: 200 })
  assert.equal(fullSaved.subtitles[0].animationStyle, 'word-highlight')
  assert.equal(fullSaved.subtitles[0].wordCount, 3)
  assert.equal(fullSaved.subtitles[0].words.length, 3)
  assert.equal(fullSaved.subtitles[0].style.highlightColor, '#facc15')
  assert.equal(fullSaved.subtitles[0].style.boxRadius, 8)

  // Auth & fail-closed 503 guards on GET /projects/:id/transcript
  const denied = await h.http('GET', '/projects/demo/transcript', undefined, undefined, { 'deny-request': '1' })
  assert.equal(denied.status, 401)
  const badParam = await h.http('GET', '/projects/demo/transcript?minPauseSec=abc')
  assert.equal(badParam.status, 400)
  const emptyFillerParam = await h.http('GET', '/projects/demo/transcript?fillerPhrases=')
  assert.equal(emptyFillerParam.status, 400)

  let noConnHandler
  const isolatedDispatcher = createClipDispatcher({ paths: h.paths, store: h.store, broker: undefined })
  registerClipRoutes({ register(route) { noConnHandler = route.handler; return () => {} } }, isolatedDispatcher, {
    getConnection: () => undefined,
  })
  const noConnRes = {}
  await noConnHandler(Object.assign(Readable.from([]), { method: 'GET', url: `${prefix}/projects/demo/transcript`, headers: { host: '127.0.0.1:45812' } }), {
    writeHead(status) { noConnRes.status = status },
    end(text) { noConnRes.body = text ? JSON.parse(text) : null },
  })
  assert.equal(noConnRes.status, 503)

  // Exact parity between clip_analyze(mode: 'transcript') and GET /projects/:id/transcript
  const toolTranscript = await h.execute('clip_analyze', {
    projectId: 'demo', mode: 'transcript', minPauseSec: 0.5, keepPauseSec: 0.2, query: 'Awesome',
  })
  const httpTranscript = await h.http('GET', '/projects/demo/transcript?minPauseSec=0.5&keepPauseSec=0.2&query=Awesome')
  assert.equal(httpTranscript.status, 200)
  assert.deepEqual(httpTranscript.body, toolTranscript)
  assert.equal(toolTranscript.subtitleCount, 2)
  assert.equal(toolTranscript.wordCount, 6)
  assert.equal(toolTranscript.pauses.length, 1)
  assert.equal(toolTranscript.fillers.length, 1)
  assert.equal(toolTranscript.matches.length, 1)

  // Cross-mode parameter checks & EDITOR_OFFLINE for beats/highlights
  await rejectsCode(h.execute('clip_analyze', { projectId: 'demo', mode: 'transcript', minBpm: 100 }), 'invalid-json')
  await rejectsCode(h.execute('clip_analyze', { mode: 'beats', query: 'Um' }), 'invalid-json')
  await rejectsCode(h.execute('clip_analyze', { mode: 'beats' }), 'EDITOR_OFFLINE')

  // Live dispatch for clip_analyze (beats & highlights) + INVALID_RECEIPT guard
  const client = h.connect('analyze-win')
  const leaseId = await acquire(h, client, 'demo')

  const beatsPromise = h.execute('clip_analyze', {
    requestId: 'an-beats-1', mode: 'beats', clipId: 'c-bgm', minBpm: 80, maxBpm: 160, subdivision: 2,
  })
  const beatsClaim = await h.post(client, 'claim', { leaseId, requestId: 'an-beats-1' })
  assert.equal(beatsClaim.status, 200)
  assert.equal(beatsClaim.body.command.operation, 'clip_analyze')
  await h.post(client, 'receipt', {
    leaseId,
    requestId: 'an-beats-1',
    receiptToken: beatsClaim.body.command.receiptToken,
    result: {
      projectId: 'demo',
      mode: 'beats',
      clipId: 'c-bgm',
      mediaId: 'm-bgm',
      bpm: 120,
      confidence: 0.92,
      audioDurationSec: 6,
      beatCount: 2,
      downbeatCount: 1,
      beats: [
        { timeSec: 0.5, sourceTimeSec: 0.5, strength: 0.95, index: 0, isDownbeat: true, isSubdivision: false },
        { timeSec: 0.75, sourceTimeSec: 0.75, strength: 0.5, index: 1, isDownbeat: false, isSubdivision: true },
      ],
      downbeats: [0.5],
      mediaPath: '/private/leak.wav',
    },
  })
  const beatsRes = await beatsPromise
  assert.equal(beatsRes.bpm, 120)
  assert.equal(beatsRes.beats.length, 2)
  assert.equal(Object.hasOwn(beatsRes, 'mediaPath'), false)

  const forgedPromise = h.execute('clip_analyze', { requestId: 'an-beats-bad', mode: 'beats' })
  const forgedClaim = await h.post(client, 'claim', { leaseId, requestId: 'an-beats-bad' })
  await h.post(client, 'receipt', {
    leaseId,
    requestId: 'an-beats-bad',
    receiptToken: forgedClaim.body.command.receiptToken,
    result: { projectId: 'demo', mode: 'beats', beatCount: 0, beats: [] },
  })
  await rejectsCode(forgedPromise, 'INVALID_RECEIPT')

  // Live highlights dispatch & live clip_get(view: 'full') receipt projection (markers >160 chars, liveDucking, word-level subtitles)
  const hiPromise = h.execute('clip_analyze', { requestId: 'an-hi-1', mode: 'highlights', clipId: 'c-bgm', targetClipCount: 2 })
  const hiClaim = await h.post(client, 'claim', { leaseId, requestId: 'an-hi-1' })
  await h.post(client, 'receipt', {
    leaseId,
    requestId: 'an-hi-1',
    receiptToken: hiClaim.body.command.receiptToken,
    result: {
      projectId: 'demo',
      mode: 'highlights',
      clipId: 'c-bgm',
      mediaId: 'm-bgm',
      audioDurationSec: 6,
      highlightCount: 1,
      highlights: [{ startSec: 1.5, endSec: 4.5, durationSec: 3, score: 8.5, title: 'Highlight 1', reason: 'Strong local audio energy' }],
    },
  })
  const hiRes = await hiPromise
  assert.equal(hiRes.highlightCount, 1)
  assert.equal(hiRes.highlights[0].score, 8.5)

  const longComment = 'C'.repeat(260)
  const liveFullPromise = h.execute('clip_get', { requestId: 'get-full-p2', view: 'full' })
  const liveFullClaim = await h.post(client, 'claim', { leaseId, requestId: 'get-full-p2' })
  await h.post(client, 'receipt', {
    leaseId,
    requestId: 'get-full-p2',
    receiptToken: liveFullClaim.body.command.receiptToken,
    result: {
      projectId: 'demo',
      view: 'full',
      revision: 1,
      revisionEpoch: 0,
      durationSec: 8,
      playheadSec: 0,
      isPlaying: false,
      title: 'Live Demo',
      fps: 30,
      width: 1920,
      height: 1080,
      aspectRatio: '16:9',
      trackCount: 1,
      clipCount: 1,
      mediaCount: 1,
      missingMediaCount: 0,
      subtitleCount: 1,
      markerCount: 1,
      graphicInstanceCount: 0,
      selectedClips: [],
      tracks: [{ id: 'a-bgm', index: 0, name: 'BGM', type: 'audio', locked: false, syncLock: true, hidden: false, muted: false, solo: false, soloSafe: false, clipCount: 1, clips: [], transitions: [] }],
      clips: [{
        id: 'c-bgm', name: 'bgm.mp3', trackId: 'a-bgm', trackIndex: 0, trackType: 'audio', kind: 'media',
        startSec: 0, endSec: 6, durationSec: 6, mediaId: 'm-bgm', mediaType: 'audio', sourceInSec: 0, sourceOutSec: 6,
        speed: 1, volume: 1, audioType: 'music',
        liveDucking: { enabled: true, amountDb: 14, attackMs: 250, releaseMs: 350, holdMs: 200 },
        keyframeCount: 0, hasEffects: false, hasColorGrading: false,
      }],
      media: [{ id: 'm-bgm', mediaId: 'm-bgm', name: 'bgm.mp3', type: 'audio', missing: false, durationSec: 12 }],
      markers: [{ id: 'mk-1', timeSec: 1.5, durationSec: 0.5, label: 'Hook Beat', color: '#ef4444', comment: longComment, kind: 'chapter' }],
      subtitles: [{
        id: 'sub-1', text: 'Hello world', startSec: 0.2, endSec: 1.2, hidden: false,
        animationStyle: 'word-highlight', speaker: 'Host', language: 'en', wordCount: 2,
        words: [{ text: 'Hello', startSec: 0.2, endSec: 0.6 }, { text: 'world', startSec: 0.7, endSec: 1.2 }],
        style: { fontFamily: 'Inter', fontSize: 42, color: '#ffffff', backgroundColor: '#000000', position: 'bottom', highlightColor: '#facc15', boxRadius: 8, safeMargin: 0.08 },
      }],
    },
  })
  const liveFull = await liveFullPromise
  assert.equal(liveFull.markerCount, 1)
  assert.equal(liveFull.markers[0].comment.length, 260)
  assert.equal(liveFull.clips[0].liveDucking.amountDb, 14)
  assert.equal(liveFull.subtitles[0].words.length, 2)

  // Phase 2 clip_edit operations reject motion expression injection & validate schemas cleanly
  await rejectsCode(
    h.execute('clip_edit', {
      requestId: 'p2-expr-deny',
      description: 'Reject expression on subtitle style',
      operations: [{ type: 'set_caption_style', animationStyle: 'karaoke', expression: 'bad()' }],
    }),
    'motion-expression-denied',
  )

  const rhythmEditPromise = h.execute('clip_edit', {
    requestId: 'p2-edit-ok',
    description: 'Apply Phase 2 rhythm edits',
    operations: [
      { type: 'import_subtitles', srt: '1\n00:00:00,000 --> 00:00:01,500\nHi there', animationStyle: 'word-highlight', highlightColor: '#facc15' },
      { type: 'cut_transcript_ranges', mode: 'pauses', minPauseSec: 0.5, keepPauseSec: 0.2 },
      { type: 'set_marker', timeSec: 1.2, durationSec: 0.4, label: 'Cut Point', color: '#22c55e', kind: 'chapter' },
      { type: 'remove_marker', markerId: 'mk-old' },
      { type: 'set_audio_ducking', clipId: 'c-bgm', audioType: 'music', enabled: true, amountDb: 15, attackMs: 200, releaseMs: 300, holdMs: 150 },
      { type: 'sync_clips_to_beats', clipIds: ['c-bgm'], beats: [0.5, 1.0, 1.5, 2.0, 2.5], syncMode: 'preserve-duration' },
    ],
  })
  const rhythmClaim = await h.post(client, 'claim', { leaseId, requestId: 'p2-edit-ok' })
  assert.equal(rhythmClaim.status, 200)
  await h.post(client, 'receipt', {
    leaseId,
    requestId: 'p2-edit-ok',
    receiptToken: rhythmClaim.body.command.receiptToken,
    result: {
      projectId: 'demo',
      revision: 2,
      undoStep: true,
      persisted: true,
      synchronized: true,
      results: [
        { type: 'import_subtitles', mode: 'append', count: 1, subtitleCount: 3, createdClipIds: ['sub-new'] },
        { type: 'cut_transcript_ranges', mode: 'pauses', count: 1, cutDurationSec: 0.4, removedClipIds: [], createdClipIds: [] },
        { type: 'set_marker', markerId: 'mk-cut', timeSec: 1.2, durationSec: 0.4, label: 'Cut Point', color: '#22c55e', kind: 'chapter', created: true },
        { type: 'remove_marker', markerId: 'mk-old' },
        { type: 'set_audio_ducking', clipId: 'c-bgm', audioType: 'music', liveDucking: { enabled: true, amountDb: 15, attackMs: 200, releaseMs: 300, holdMs: 150 } },
        { type: 'sync_clips_to_beats', syncMode: 'preserve-duration', bpm: 120, beatCount: 5, count: 1, syncedClips: [{ clipId: 'c-bgm', startSec: 0.5, durationSec: 6 }] },
      ],
    },
  })
  const rhythmRes = await rhythmEditPromise
  assert.equal(rhythmRes.results[0].subtitleCount, 3)
  assert.equal(rhythmRes.results[1].cutDurationSec, 0.4)
  assert.equal(rhythmRes.results[2].markerId, 'mk-cut')
  assert.equal(rhythmRes.results[3].markerId, 'mk-old')
  assert.deepEqual(rhythmRes.results[4].liveDucking, { enabled: true, amountDb: 15, attackMs: 200, releaseMs: 300, holdMs: 150 })
  assert.equal(rhythmRes.results[5].syncedClips[0].startSec, 0.5)
})

test('clip_recipes, clip_recipe_save and /recipes share one store, errors and auth (#490)', async (t) => {
  const lib = createFakeAssetLibrary()
  const h = fixture(t, { getAssetLibrary: () => lib })
  const recipeJson = JSON.stringify(sampleRecipe())

  // create: tool and HTTP both land in the same asset library
  const created = await h.execute('clip_recipe_save', { recipeJson })
  assert.equal(created.created, true)
  const duplicate = await h.http('POST', '/recipes', { recipeJson })
  assert.equal(duplicate.status, 409)
  const viaHttp = await h.http('POST', '/recipes', { recipeJson: JSON.stringify(sampleRecipe({ name: '第二个配方' })) })
  assert.equal(viaHttp.status, 201)
  assert.equal(viaHttp.body.created, true)

  // list and get: identical bodies
  const toolList = await h.execute('clip_recipes', { action: 'list' })
  const httpList = await h.http('GET', '/recipes')
  assert.equal(httpList.status, 200)
  assert.deepEqual(httpList.body, toolList)
  assert.equal(toolList.count, 2)
  const toolGet = await h.execute('clip_recipes', { action: 'get', assetId: created.assetId })
  const httpGet = await h.http('GET', `/recipes/${created.assetId}`)
  assert.deepEqual(httpGet.body, toolGet)
  assert.equal(toolGet.etag, created.etag)

  // validate: report, not exception
  const bad = JSON.stringify({ ...sampleRecipe(), segments: [] })
  const toolValidate = await h.execute('clip_recipes', { action: 'validate', recipeJson: bad })
  const httpValidate = await h.http('POST', '/recipes/validate', { recipeJson: bad })
  assert.equal(toolValidate.valid, false)
  assert.deepEqual(httpValidate.body, toolValidate)

  // update: etag is mandatory, stale etag conflicts on both surfaces
  const edited = JSON.stringify(sampleRecipe({ summary: 'Edited through HTTP.' }))
  const put = await h.http('PUT', `/recipes/${created.assetId}`, { recipeJson: edited, expectedEtag: created.etag })
  assert.equal(put.status, 200)
  assert.equal(put.body.created, false)
  await rejectsCode(h.execute('clip_recipe_save', { recipeJson: edited, assetId: created.assetId, expectedEtag: created.etag }), 'recipe-conflict',
    (error) => typeof error.details.currentEtag === 'string')
  assert.equal((await h.http('PUT', `/recipes/${created.assetId}`, { recipeJson: edited, expectedEtag: created.etag })).status, 409)
  await rejectsCode(h.execute('clip_recipe_save', { recipeJson: edited, assetId: created.assetId }), 'recipe-invalid')
  assert.equal((await h.http('PUT', `/recipes/${created.assetId}`, { recipeJson: edited })).status, 400)
  assert.ok(lib.calls.write.every((call) => call.force === undefined))

  // errors map to the same statuses
  await rejectsCode(h.execute('clip_recipes', { action: 'get', assetId: 'ast_nope' }), 'recipe-not-found')
  assert.equal((await h.http('GET', '/recipes/ast_nope')).status, 404)
  await rejectsCode(h.execute('clip_recipe_save', { recipeJson: bad }), 'recipe-invalid', (error) => error.details.errors.length > 0)
  assert.equal((await h.http('POST', '/recipes', { recipeJson: bad })).status, 400)
  assert.equal((await h.http('POST', '/recipes', [1])).status, 400)

  // the HTTP surface is authenticated like the rest of the API
  assert.equal((await h.http('GET', '/recipes', undefined, undefined, { 'deny-request': '1' })).status, 401)
  assert.equal((await h.http('POST', '/recipes', { recipeJson }, undefined, { 'deny-request': '1' })).status, 401)

  // HTTP query validation and a malformed asset id
  assert.equal((await h.http('GET', '/recipes?limit=0')).status, 400)
  assert.equal((await h.http('GET', '/recipes?limit=500')).status, 400)
  assert.equal((await h.http('GET', '/recipes?limit=abc')).status, 400)
  assert.equal((await h.http('GET', '/recipes?query=%E7%9F%AD%E5%89%A7')).body.recipes.map((row) => row.name).join(), '短剧反转带货')
  assert.equal((await h.http('GET', '/recipes?query=%E7%AC%AC%E4%BA%8C%E4%B8%AA')).body.recipes.map((row) => row.name).join(), '第二个配方')
  assert.equal((await h.http('GET', '/recipes?query=no-such-recipe')).body.count, 0)
  assert.equal((await h.http('GET', '/recipes/%E0%A4%A')).status, 400)

  // without the asset library service both surfaces fail closed
  const closed = fixture(t)
  await rejectsCode(closed.execute('clip_recipes', { action: 'list' }), 'asset-library-unavailable')
  assert.equal((await closed.http('GET', '/recipes')).status, 503)
})

test('clip_look_media, clip_note_media, clip_get visualNote enrichment, and HTTP media sight parity (#596)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true })
  const workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), 'clip-p0-ws-')))
  const outsideFile = join(tmpdir(), `clip-p0-outside-${Date.now()}.mp4`)
  t.after(() => {
    rmSync(workspaceDir, { recursive: true, force: true })
    rmSync(outsideFile, { force: true })
  })

  const videoPath = join(workspaceDir, 'product-hero.mp4')
  writeFileSync(videoPath, Buffer.from('hero-video-v1-bytes'))
  writeFileSync(outsideFile, readFileSync(videoPath))

  const savedImages = []
  const h = fixture(t, {
    mediaFfmpeg,
    getAttachments: () => ({
      async saveImage({ data, mediaType, name }) {
        savedImages.push({ bytes: data.length, mediaType, name })
        return { kind: 'image', mediaType, name }
      },
    }),
  })
  const wsExec = { agent: { session: { id: 'chat-a', header: { cwd: workspaceDir } } } }

  // Workspace path boundary enforced
  await rejectsCode(h.execute('clip_look_media', { path: outsideFile }, wsExec), 'path-denied')
  assert.equal((await h.http('POST', '/media/contact-sheet', { path: videoPath })).status, 403)

  // Generate contact sheet for unplaced footage before adding to any timeline
  const sheet = await h.execute('clip_look_media', {
    path: 'product-hero.mp4',
    count: 4,
    columns: 2,
    tileWidth: 200,
  }, wsExec)
  assert.equal(sheet.mediaKind, 'video')
  assert.equal(sheet.contactSheet.columns, 2)
  assert.equal(sheet.contactSheet.rows, 2)
  assert.equal(sheet.contactSheet.frameCount, 4)
  assert.equal(sheet.attachment?.mediaType, 'image/jpeg')
  assert.equal(savedImages.length, 1)
  assert.equal('visualNote' in sheet, false)

  // Output render format omits U+00B7 middle dots and attaches image
  const rendered = h.tools.get('clip_look_media').output.render({}, sheet)
  assert.equal(rendered[0].type, 'text')
  assert.equal(rendered[0].text.includes('\u00B7'), false)
  assert.equal(rendered[1].type, 'image')

  // Store SHA-256 visual note using the same workspace selector (auto-resolves sha256)
  const noted = await h.execute('clip_note_media', {
    action: 'set',
    path: 'product-hero.mp4',
    summary: 'Studio hero angle with crisp mid-section zoom',
    tags: ['hero', 'studio'],
    shots: [{ fromSec: 0.4, toSec: 1.8, label: 'Hero reveal', quality: 'good' }],
  }, wsExec)
  assert.equal(noted.saved, true)
  assert.equal(noted.note.sha256, sheet.sha256)

  // Second clip_look_media surfaces visualNote automatically
  const sheetWithNote = await h.execute('clip_look_media', { path: 'product-hero.mp4', count: 4 }, wsExec)
  assert.equal(sheetWithNote.visualNote?.summary, 'Studio hero angle with crisp mid-section zoom')
  assert.deepEqual(sheetWithNote.visualNote?.tags, ['hero', 'studio'])
  assert.equal(sheetWithNote.visualNote?.shotCount, 1)

  // Create saved project with media item carrying that sha256 -> clip_get(full) enriches media[].visualNote
  const proj = createNativeProject('proj-notes', 'Notes Project')
  proj.mediaLibrary.items.push({
    id: 'm-hero',
    type: 'video',
    name: 'product-hero-renamed.mp4',
    omnimuxSource: {
      id: 'lib:hero',
      version: `sha256:${sheet.sha256}`,
      digest: sheet.sha256,
      handle: { v: 1, scope: 'library-file', libraryAssetId: 'ast_1', fileId: 'f_1', sha256: sheet.sha256 },
    },
    metadata: { duration: 2.4, width: 480, height: 270 },
  })
  h.store.create('proj-notes', proj)
  const fullView = await h.execute('clip_get', { projectId: 'proj-notes', view: 'full' })
  assert.equal(fullView.media[0].visualNote?.summary, 'Studio hero angle with crisp mid-section zoom')

  // Modifying underlying file bytes changes sha256 and automatically invalidates stale notes
  writeFileSync(videoPath, Buffer.from('hero-video-v2-modified-bytes'))
  const afterModify = await h.execute('clip_note_media', { action: 'get', path: 'product-hero.mp4' }, wsExec)
  assert.equal(afterModify.found, false)
  assert.notEqual(afterModify.sha256, sheet.sha256)

  // HTTP surface parity + auth gate
  const httpList = await h.http('GET', '/media/notes?tag=hero')
  assert.equal(httpList.status, 200)
  assert.equal(httpList.body.count, 1)
  assert.equal((await h.http('GET', `/media/notes/${sheet.sha256}`)).body.note.summary, 'Studio hero angle with crisp mid-section zoom')
  assert.equal((await h.http('PUT', `/media/notes/${sheet.sha256}`, { summary: 'HTTP updated note', tags: ['v2'] })).body.note.summary, 'HTTP updated note')
  assert.equal((await h.http('DELETE', `/media/notes/${sheet.sha256}`)).body.deleted, true)
  assert.equal((await h.http('GET', `/media/notes/${sheet.sha256}`)).status, 404)
  assert.equal((await h.http('GET', '/media/notes', undefined, undefined, { 'deny-request': '1' })).status, 401)
})

test('clip_look_media and clip_note_media resolve managed library/project handles via mediaResolver and clean up staged temp files (#596)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true })
  const workDir = mkdtempSync(join(tmpdir(), 'clip-p0-resolver-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))
  const bytes = Buffer.from('managed-lib-sample-mp4-bytes')
  const sha256 = createHash('sha256').update(bytes).digest('hex')

  const resolverCalls = []
  const projHandle = { v: 1, scope: 'project-asset', workspaceId: 'ws_alpha', rel: 'assets/intro.mp4', sha256 }
  const h = fixture(t, {
    mediaFfmpeg,
    getAssetLibrary: () => ({
      getAsset: (id) => (id === 'ast_lib1' ? { id: 'ast_lib1', name: 'Library Intro', files: [{ id: 'fil_1', kind: 'video', name: 'intro.mp4' }] } : null),
    }),
    workflowClip: {
      resolveBinding: () => ({ workspaceId: 'ws_alpha', nodeId: 'n1', projectId: 'clip_p' }),
      saveDraft: () => {},
      resolveProjectAsset: (workspaceId, assetId) => {
        if (workspaceId === 'ws_alpha' && assetId === 'pa_1') {
          return { handle: projHandle, name: 'Workspace Intro' }
        }
        return null
      },
    },
    getMediaResolver: () => ({
      async stat(handle) {
        resolverCalls.push({ op: 'stat', scope: handle.scope, workspaceId: handle.workspaceId })
        return {
          status: 'ok',
          exists: true,
          canonicalHandle: handle,
          currentSha256: sha256,
          size: bytes.length,
          mimeType: 'video/mp4',
          displayName: handle.scope === 'library-file' ? 'Library Intro.mp4' : 'Workspace Intro.mp4',
        }
      },
      async open(handle) {
        resolverCalls.push({ op: 'open', scope: handle.scope, workspaceId: handle.workspaceId })
        return {
          canonicalHandle: handle,
          sha256,
          size: bytes.length,
          mimeType: 'video/mp4',
          displayName: handle.scope === 'library-file' ? 'Library Intro.mp4' : 'Workspace Intro.mp4',
          async *openRange(start, end) {
            yield bytes.subarray(start, end + 1)
          },
        }
      },
    }),
  })

  // Note via libraryAssetId (no large download required, stat only)
  const noted = await h.execute('clip_note_media', {
    action: 'set',
    libraryAssetId: 'ast_lib1',
    summary: 'Managed asset library clip',
    tags: ['managed'],
  })
  assert.equal(noted.note.sha256, sha256)
  assert.equal(resolverCalls.some((c) => c.op === 'open'), false)

  // Look via projectAssetId + workspaceId (would fail if resolveToolMedia built a partial workflow binding)
  const sheet = await h.execute('clip_look_media', {
    projectAssetId: 'pa_1',
    workspaceId: 'ws_alpha',
    count: 2,
    columns: 2,
    tileWidth: 160,
  })
  assert.equal(sheet.sha256, sha256)
  assert.equal(sheet.displayName, 'Workspace Intro.mp4')
  assert.equal(sheet.visualNote?.summary, 'Managed asset library clip')
  assert.equal(resolverCalls.some((c) => c.op === 'open' && c.scope === 'project-asset'), true)
  // Staged temp video must be cleaned up inside tmpDir
  assert.deepEqual(readdirSync(h.paths.tmpDir), [])

  // Uppercase sha256 normalizes to lowercase on get miss, and list rejects stray selector fields
  const miss = await h.execute('clip_note_media', { action: 'get', sha256: 'F'.repeat(64) })
  assert.deepEqual(miss, { found: false, sha256: 'f'.repeat(64) })
  await rejectsCode(h.execute('clip_note_media', { action: 'list', workspaceId: 'ws_alpha' }), 'invalid-json')
})

test('HTTP POST /media/notes/resolve and POST /media/contact-sheet enforce auth, lossless JSON, and validation (#596)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true })
  const workDir = mkdtempSync(join(tmpdir(), 'clip-p0-http-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))
  const sampleMp4 = join(workDir, 'http-sample.mp4')
  const bytes = Buffer.from('http-sample-mp4-bytes')
  writeFileSync(sampleMp4, bytes)
  const sha256 = createHash('sha256').update(bytes).digest('hex')

  const h = fixture(t, {
    mediaFfmpeg,
    getAssetLibrary: () => ({
      getAsset: (id) => (id === 'ast_no_mime' ? { id: 'ast_no_mime', name: 'No Mime Clip', files: [{ id: 'fil_nm', kind: 'video', name: 'clip.mp4' }] } : null),
    }),
    getMediaResolver: () => ({
      // Intentionally omit mimeType to verify resolve returns lossless JSON with no undefined mimeType key
      async stat(handle) {
        return {
          status: 'ok',
          exists: true,
          canonicalHandle: handle,
          currentSha256: sha256,
          size: bytes.length,
          displayName: 'No Mime Clip.mp4',
        }
      },
      async open(handle) {
        return {
          canonicalHandle: handle,
          sha256,
          size: bytes.length,
          mimeType: 'video/mp4',
          displayName: 'No Mime Clip.mp4',
          async *openRange(start, end) {
            yield bytes.subarray(start, end + 1)
          },
        }
      },
    }),
  })

  // /media/notes/resolve: 401 auth gate + 403 path/sourceUrl deny + 200 lossless JSON (found: false -> found: true)
  assert.equal((await h.http('POST', '/media/notes/resolve', { libraryAssetId: 'ast_no_mime' }, undefined, { 'deny-request': '1' })).status, 401)
  assert.equal((await h.http('POST', '/media/notes/resolve', { path: sampleMp4 })).status, 403)
  assert.equal((await h.http('POST', '/media/notes/resolve', { sourceUrl: '/api/omnimux-clip/files/x.mp4' })).status, 403)

  const resolvedMiss = await h.http('POST', '/media/notes/resolve', { libraryAssetId: 'ast_no_mime' })
  assert.equal(resolvedMiss.status, 200)
  assert.equal(resolvedMiss.body.sha256, sha256)
  assert.equal(resolvedMiss.body.found, false)
  assert.equal(Object.hasOwn(resolvedMiss.body, 'mimeType'), false)
  assert.deepEqual(JSON.parse(JSON.stringify(resolvedMiss.body)), resolvedMiss.body)

  await h.http('PUT', `/media/notes/${sha256}`, { summary: 'Resolved note summary', tags: ['resolved'] })
  const resolvedHit = await h.http('POST', '/media/notes/resolve', { libraryAssetId: 'ast_no_mime' })
  assert.equal(resolvedHit.status, 200)
  assert.equal(resolvedHit.body.found, true)
  assert.equal(resolvedHit.body.note.summary, 'Resolved note summary')
  assert.equal(Object.hasOwn(resolvedHit.body, 'mimeType'), false)

  // /media/contact-sheet: 401 auth gate + 400 validation + 200 managed handle execution
  assert.equal((await h.http('POST', '/media/contact-sheet', { libraryAssetId: 'ast_no_mime' }, undefined, { 'deny-request': '1' })).status, 401)
  assert.equal((await h.http('POST', '/media/contact-sheet', { libraryAssetId: 'ast_no_mime', fromSec: 'abc' })).status, 400)
  assert.equal((await h.http('POST', '/media/contact-sheet', { libraryAssetId: 'ast_no_mime', tileWidth: 'abc' })).status, 400)
  assert.equal((await h.http('POST', '/media/contact-sheet', { libraryAssetId: 'ast_no_mime', tileWidth: -10 })).status, 400)
  assert.equal((await h.http('POST', '/media/contact-sheet', { libraryAssetId: 'ast_no_mime', timestamps: 'yes' })).status, 400)

  const httpSheet = await h.http('POST', '/media/contact-sheet', {
    libraryAssetId: 'ast_no_mime',
    count: 2,
    columns: 2,
    tileWidth: 180,
    timestamps: false,
  })
  assert.equal(httpSheet.status, 200)
  assert.equal(httpSheet.body.sha256, sha256)
  assert.equal(httpSheet.body.contactSheet.frameCount, 2)
  assert.equal(httpSheet.body.contactSheet.timestampsRendered, false)
  assert.equal(httpSheet.body.visualNote?.summary, 'Resolved note summary')
  assert.deepEqual(readdirSync(h.paths.tmpDir), [])
})

test('clip_export validates loudness bounds and surfaces normalized loudness output (#600)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({
    loudnessStats: {
      input_i: '-23.10',
      input_tp: '-3.80',
      input_lra: '5.00',
      input_thresh: '-33.40',
      target_offset: '0.20',
    },
  })
  const h = fixture(t, { mediaFfmpeg })
  h.store.create('loud_proj', createNativeProject('loud_proj', 'Loud Proj'))
  const client = h.connect('loud-win')
  const leaseId = await acquire(h, client, 'loud_proj')

  await rejectsCode(h.execute('clip_export', {
    projectId: 'loud_proj',
    confirm: true,
    truePeakLimitDbtp: -1.5,
  }), 'invalid-json')
  await rejectsCode(h.execute('clip_export', {
    projectId: 'loud_proj',
    confirm: true,
    loudnessTargetLufs: -42,
  }), 'invalid-json')

  const validMp4 = Buffer.from(`
AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMobW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA
AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAgAAAlN0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA
AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHL
bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl
b0hhbmRsZXIAAAABdm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA
AQAAATZzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAA
AAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAK/+EAFWdCwAraewEQAAADABAAAAMA
SPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAABAAAAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAIAAA
AAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAgAAAAEAAAAcc3RzegAAAAAAAAAAAAAAAgAAABcA
AAAJAAAAFHN0Y28AAAAAAAAAAQAAA1gAAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAA
AAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYzLjEuMTAyAAAACGZyZWUAAAAobWRhdAAAABNliIQ6
EYoAAjFxwABDyjgACAXgAAAABUGaIBKl
`, 'base64')

  const requestId = 'req-loud-export-1'
  const pending = h.execute('clip_export', {
    projectId: 'loud_proj',
    confirm: true,
    loudnessTargetLufs: -14,
    truePeakLimitDbtp: -1,
    requestId,
  })
  const claim = await h.post(client, 'claim', { leaseId, requestId })
  assert.equal(claim.status, 200)
  const { command } = claim.body
  assert.equal(Object.hasOwn(command.args, 'loudnessTargetLufs'), false)
  assert.equal(Object.hasOwn(command.args, 'truePeakLimitDbtp'), false)

  const stagedPath = join(h.paths.tmpDir, `live-${command.exportJobId}.mp4`)
  writeFileSync(stagedPath, validMp4)
  await h.exportJobs.upload({
    exportJobId: command.exportJobId,
    uploadToken: command.uploadToken,
    projectId: 'loud_proj',
    tempPath: stagedPath,
  })
  await h.post(client, 'receipt', {
    leaseId,
    requestId,
    receiptToken: command.receiptToken,
    result: { exportJobId: command.exportJobId },
  })

  const exported = await pending
  assert.equal(exported.status, 'file-saved')
  assert.deepEqual(exported.output.loudness, {
    targetLufs: -14,
    truePeakLimitDbtp: -1,
    measuredInputLufs: -23.1,
    measuredInputTruePeakDbtp: -3.8,
    applied: true,
  })

  // autoOpen=true must also strip loudness params from live editor command args
  const autoOpenReq = 'req-loud-autoopen-1'
  const autoOpenPending = h.execute('clip_export', {
    projectId: 'loud_proj',
    confirm: true,
    autoOpen: true,
    loudnessTargetLufs: -16,
    truePeakLimitDbtp: -2,
    requestId: autoOpenReq,
  })
  const autoOpenClaim = await h.post(client, 'claim', { leaseId, requestId: autoOpenReq })
  assert.equal(autoOpenClaim.status, 200)
  assert.equal(Object.hasOwn(autoOpenClaim.body.command.args, 'loudnessTargetLufs'), false)
  assert.equal(Object.hasOwn(autoOpenClaim.body.command.args, 'truePeakLimitDbtp'), false)
  const autoOpenStage = join(h.paths.tmpDir, `live-${autoOpenClaim.body.command.exportJobId}.mp4`)
  writeFileSync(autoOpenStage, validMp4)
  await h.exportJobs.upload({
    exportJobId: autoOpenClaim.body.command.exportJobId,
    uploadToken: autoOpenClaim.body.command.uploadToken,
    projectId: 'loud_proj',
    tempPath: autoOpenStage,
  })
  await h.post(client, 'receipt', {
    leaseId,
    requestId: autoOpenReq,
    receiptToken: autoOpenClaim.body.command.receiptToken,
    result: { exportJobId: autoOpenClaim.body.command.exportJobId },
  })
  const autoOpenDone = await autoOpenPending
  assert.equal(autoOpenDone.output.loudness.targetLufs, -16)

  // Live clip_get (validateRead) preserves transform, speedKeyframeCount, and pitchCorrection
  const readReq = 'req-live-get-p1'
  const readPending = h.execute('clip_get', { projectId: 'loud_proj', view: 'full', requestId: readReq })
  const readClaim = await h.post(client, 'claim', { leaseId, requestId: readReq })
  assert.equal(readClaim.status, 200)
  const baseLive = nativeProjectView({ ...h.store.load('loud_proj'), revision: 2 }, { view: 'full' })
  await h.post(client, 'receipt', {
    leaseId,
    requestId: readReq,
    receiptToken: readClaim.body.command.receiptToken,
    result: {
      ...baseLive,
      tracks: [{
        id: 'trk-v1',
        index: 0,
        name: 'Video',
        type: 'video',
        locked: false,
        syncLock: true,
        hidden: false,
        muted: false,
        solo: false,
        soloSafe: false,
        clipCount: 1,
        clips: [{
          id: 'clip-v1',
          name: 'Hero',
          trackId: 'trk-v1',
          trackIndex: 0,
          trackType: 'video',
          kind: 'media',
          startSec: 0,
          endSec: 2,
          durationSec: 2,
          mediaId: 'med-v1',
          mediaType: 'video',
          sourceInSec: 0,
          sourceOutSec: 3,
          speed: 1,
          speedKeyframeCount: 3,
          pitchCorrection: false,
          volume: 1,
          keyframeCount: 0,
          hasEffects: false,
          hasColorGrading: false,
          transform: {
            position: { x: 10, y: -5 },
            scale: { x: 1.2, y: 1.2 },
            rotation: 0,
            opacity: 0.9,
            fitMode: 'cover',
            crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          },
        }],
      }],
    },
  })
  const liveRead = await readPending
  const [liveClip] = liveRead.tracks.at(0).clips
  assert.equal(liveClip.speedKeyframeCount, 3)
  assert.equal(liveClip.pitchCorrection, false)
  assert.deepEqual(liveClip.transform.crop, { x: 0.1, y: 0.1, width: 0.8, height: 0.8 })
  assert.equal(liveClip.transform.fitMode, 'cover')
})

test('clip_analyze media_index & search and HTTP /media/index + /projects/:id/search enforce boundaries and return unified hits (#601)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({
    sceneCutTimes: [0.9, 2.2],
    signalStats: { yavg: 132.5, satavg: 74.0, ydif: 6.2 },
    blurScore: 3.9,
    loudnessStats: { input_i: '-16.4', input_tp: '-1.8', input_lra: '5.1' },
  })
  const workDir = mkdtempSync(join(tmpdir(), 'clip-p2-index-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))
  const bytes = Buffer.from('p2-indexed-library-clip-bytes')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const projHandle = { v: 1, scope: 'library-file', libraryAssetId: 'ast_p2', fileId: 'fil_p2', sha256 }

  const h = fixture(t, {
    mediaFfmpeg,
    getAssetLibrary: () => ({
      getAsset: (id) => (id === 'ast_p2' ? { id: 'ast_p2', name: 'Unboxing B-Roll', files: [{ id: 'fil_p2', kind: 'video', name: 'broll.mp4' }] } : null),
    }),
    getMediaResolver: () => ({
      async stat(handle) {
        return {
          status: 'ok',
          exists: true,
          canonicalHandle: handle,
          currentSha256: sha256,
          size: bytes.length,
          mimeType: 'video/mp4',
          displayName: 'broll.mp4',
        }
      },
      async open(handle) {
        return {
          canonicalHandle: handle,
          sha256,
          size: bytes.length,
          mimeType: 'video/mp4',
          displayName: 'broll.mp4',
          async *openRange(start, end) {
            yield bytes.subarray(start, end + 1)
          },
        }
      },
    }),
  })

  // Raw path/sourceUrl denied over Host HTTP
  const deniedRaw = await h.http('POST', '/media/index', { path: '/etc/passwd' })
  assert.equal(deniedRaw.status, 403)
  assert.equal(deniedRaw.body.error, 'path-denied')

  // HTTP managed handle indexing -> cached -> forced refresh
  const indexedHttp = await h.http('POST', '/media/index', { libraryAssetId: 'ast_p2' })
  assert.equal(indexedHttp.status, 200)
  assert.equal(indexedHttp.body.cached, false)
  assert.deepEqual(indexedHttp.body.sceneCuts, [0.9, 2.2])
  assert.equal(indexedHttp.body.videoQuality.blurMetricAvailable, true)
  assert.equal(indexedHttp.body.audio.integratedLufs, -16.4)

  // Tool media_index reads cache for same digest
  const indexedTool = await h.execute('clip_analyze', { mode: 'media_index', libraryAssetId: 'ast_p2' })
  assert.equal(indexedTool.mode, 'media_index')
  assert.equal(indexedTool.cached, true)
  assert.equal(indexedTool.sha256, sha256)

  // Cross-mode parameter guards stay strict
  await assert.rejects(
    () => h.execute('clip_analyze', { mode: 'transcript', projectId: 'p1', sceneThreshold: 0.4 }),
    (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
  )
  await assert.rejects(
    () => h.execute('clip_analyze', { mode: 'transcript', projectId: 'p1', workspaceId: 'ws_1' }),
    (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
  )
  await assert.rejects(
    () => h.execute('clip_analyze', { mode: 'beats', projectId: 'p1', workspaceId: 'ws_1' }),
    (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
  )
  await assert.rejects(
    () => h.execute('clip_analyze', { mode: 'media_index', libraryAssetId: 'ast_p2', query: 'coffee' }),
    (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
  )

  // Visual note + saved project with subtitle + media item
  await h.execute('clip_note_media', {
    action: 'set',
    libraryAssetId: 'ast_p2',
    summary: 'Overhead unboxing desk angle with clean ceramic pour',
    tags: ['desk', 'ceramic'],
    shots: [{ fromSec: 0.9, toSec: 2.2, label: 'Macro ceramic lid reveal', quality: 'good' }],
  })
  const proj = createNativeProject('proj-p2-search', 'P2 Search Project')
  proj.mediaLibrary.items.push({
    id: 'm-broll',
    type: 'video',
    name: 'broll.mp4',
    omnimuxSource: {
      id: 'lib:broll',
      version: `sha256:${sha256}`,
      digest: sha256,
      handle: projHandle,
    },
    metadata: { duration: 3.0, width: 640, height: 360 },
  })
  proj.timeline.tracks = [
    {
      id: 'trk-v',
      name: 'Video',
      type: 'video',
      clips: [{ id: 'clip-broll', mediaId: 'm-broll', trackId: 'trk-v', startTime: 1.5, duration: 2.4 }],
      transitions: [],
    },
  ]
  proj.timeline.subtitles = [
    { id: 's1', trackId: 'trk-t', text: 'Ceramic lid pops right open.', startTime: 0.4, endTime: 1.8 },
  ]
  h.store.create('proj-p2-search', proj)

  const searchTool = await h.execute('clip_analyze', { mode: 'search', projectId: 'proj-p2-search', query: 'ceramic lid', limit: 5 })
  assert.equal(searchTool.mode, 'search')
  assert.ok(searchTool.count >= 2)
  assert.equal(searchTool.matches.at(0)?.source, 'note_shot')
  assert.equal(searchTool.matches.at(0)?.timelineClips.at(0)?.clipId, 'clip-broll')

  const searchHttp = await h.http('GET', '/projects/proj-p2-search/search?q=ceramic%20lid&limit=2')
  assert.equal(searchHttp.status, 200)
  assert.equal(searchHttp.body.count, 2)
  assert.equal(searchHttp.body.projectId, 'proj-p2-search')

  const fallbackSearchHttp = await h.http('GET', '/projects/proj-p2-search/search?q=&query=ceramic')
  assert.equal(fallbackSearchHttp.status, 200)
  assert.ok(fallbackSearchHttp.body.count >= 2)

  const longQueryHttp = await h.http('GET', `/projects/proj-p2-search/search?q=${'a'.repeat(161)}`)
  assert.equal(longQueryHttp.status, 400)

  const badSearchHttp = await h.http('GET', '/projects/proj-p2-search/search')
  assert.equal(badSearchHttp.status, 400)
  assert.equal((await h.http('POST', '/media/index', { libraryAssetId: 'ast_p2' }, undefined, { 'deny-request': '1' })).status, 401)
})

test('P3-A clip_templates(kind=look) HTTP parity and clip_export multi-aspect/range forwarding and FFmpeg fail-fast (#630)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({
    loudnessStats: { input_i: '-21.00', input_tp: '-4.00', input_lra: '3.00', input_thresh: '-31.00', target_offset: '0.20' },
  })
  const h = fixture(t, { mediaFfmpeg })

  const lookTool = await h.execute('clip_templates', { kind: 'look', category: 'cinematic' })
  const lookHttp = await h.http('GET', '/templates?kind=look&category=cinematic')
  assert.equal(lookHttp.status, 200)
  assert.deepEqual(lookHttp.body, lookTool)
  assert.ok(lookTool.lookPresets.some((item) => item.id === 'cinematic-teal-orange'))
  assert.equal(lookTool.lookPresets.every((item) => item.category === 'cinematic'), true)

  h.store.create('p3a_proj', createNativeProject('p3a_proj', 'P3A Export'))
  const client = h.connect('p3a-win')
  const leaseId = await acquire(h, client, 'p3a_proj')

  await rejectsCode(h.execute('clip_export', { projectId: 'p3a_proj', confirm: true, aspectShape: 'invalid' }), 'invalid-json')
  await rejectsCode(h.execute('clip_export', { projectId: 'p3a_proj', confirm: true, reframe: { x: 0.5, y: 0.5 } }), 'invalid-json')
  await rejectsCode(h.execute('clip_export', { projectId: 'p3a_proj', confirm: true, rangeOnly: false, fromSec: 1 }), 'invalid-json')

  const validMp4 = Buffer.from(`
AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMobW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA
AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAgAAAlN0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA
AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHL
bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl
b0hhbmRsZXIAAAABdm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA
AQAAATZzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAA
AAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAK/+EAFWdCwAraewEQAAADABAAAAMA
SPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAABAAAAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAIAAA
AAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAgAAAAEAAAAcc3RzegAAAAAAAAAAAAAAAgAAABcA
AAAJAAAAFHN0Y28AAAAAAAAAAQAAA1gAAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAA
AAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYzLjEuMTAyAAAACGZyZWUAAAAobWRhdAAAABNliIQ6
EYoAAjFxwABDyjgACAXgAAAABUGaIBKl
`, 'base64')

  const requestId = 'req-p3a-reframe-range'
  const pending = h.execute('clip_export', {
    projectId: 'p3a_proj',
    confirm: true,
    aspectShape: '9:16',
    reframe: { x: 0.15, y: 0.5 },
    rangeOnly: true,
    fromSec: 0.5,
    toSec: 2.0,
    loudnessTargetLufs: -14,
    requestId,
  })
  const claim = await h.post(client, 'claim', { leaseId, requestId })
  assert.equal(claim.status, 200)
  const { command } = claim.body
  // Post-process fields stripped from browser command while rangeOnly/fromSec/toSec forward to ExportEngine
  assert.equal(Object.hasOwn(command.args, 'aspectShape'), false)
  assert.equal(Object.hasOwn(command.args, 'reframe'), false)
  assert.equal(command.args.rangeOnly, true)
  assert.equal(command.args.fromSec, 0.5)
  assert.equal(command.args.toSec, 2.0)

  const stagedPath = join(h.paths.tmpDir, `live-${command.exportJobId}.mp4`)
  writeFileSync(stagedPath, validMp4)
  await h.exportJobs.upload({
    exportJobId: command.exportJobId,
    uploadToken: command.uploadToken,
    projectId: 'p3a_proj',
    tempPath: stagedPath,
  })
  await h.post(client, 'receipt', {
    leaseId,
    requestId,
    receiptToken: command.receiptToken,
    result: { exportJobId: command.exportJobId },
  })
  const exported = await pending
  assert.equal(exported.status, 'file-saved')
  assert.equal(exported.output.reframe?.aspectShape, '9:16')
  assert.equal(exported.output.reframe?.x, 0.15)
  assert.deepEqual(exported.output.range, { mode: 'explicit', startTime: 0.5, endTime: 2.0 })
  assert.equal(exported.output.loudness?.applied, true)

  // Missing FFmpeg env fails fast upfront before dispatching browser export
  const noBinHarness = fixture(t)
  const prevFfmpeg = process.env.OMNIMUX_FFMPEG_PATH
  process.env.OMNIMUX_FFMPEG_PATH = '/nonexistent/ffmpeg'
  try {
    await rejectsCode(
      noBinHarness.execute('clip_export', { projectId: 'p3a_proj', confirm: true, aspectShape: '9:16' }),
      'export-ffmpeg-missing',
    )
  } finally {
    if (prevFfmpeg === undefined) delete process.env.OMNIMUX_FFMPEG_PATH
    else process.env.OMNIMUX_FFMPEG_PATH = prevFfmpeg
  }

  // Explicit injected missing mediaFfmpeg.bin also fails fast upfront before dispatching browser export
  const injectedMissingHarness = fixture(t, {
    mediaFfmpeg: { bin: { ffmpeg: '', ffprobe: '', missing: true }, runChild: mediaFfmpeg.runChild },
  })
  await rejectsCode(
    injectedMissingHarness.execute('clip_export', { projectId: 'p3a_proj', confirm: true, aspectShape: '1:1' }),
    'export-ffmpeg-missing',
  )

  // Live clip_get (validateRead) preserves P3-A projection fields end-to-end
  const liveGetReq = 'req-p3a-live-read-1'
  const liveGetPending = h.execute('clip_get', { projectId: 'p3a_proj', view: 'full', requestId: liveGetReq })
  const getClaim = await h.post(client, 'claim', { leaseId, requestId: liveGetReq })
  assert.equal(getClaim.status, 200)
  await h.post(client, 'receipt', {
    leaseId,
    requestId: liveGetReq,
    receiptToken: getClaim.body.command.receiptToken,
    result: {
      projectId: 'p3a_proj',
      title: 'P3A Export',
      revision: 1,
      revisionEpoch: 0,
      view: 'full',
      durationSec: 4,
      fps: 30,
      width: 1920,
      height: 1080,
      aspectRatio: '16:9',
      backgroundFillMode: 'color',
      backgroundColor: '#102030',
      inOut: { inSec: 0.5, outSec: 3.5 },
      playheadSec: 0,
      isPlaying: false,
      selectedClips: [],
      trackCount: 1,
      clipCount: 2,
      mediaCount: 1,
      missingMediaCount: 0,
      subtitleCount: 0,
      markerCount: 0,
      graphicInstanceCount: 0,
      tracks: [{
        id: 't1',
        index: 0,
        name: 'V1',
        type: 'video',
        locked: false,
        syncLock: true,
        hidden: false,
        muted: false,
        solo: true,
        soloSafe: false,
        gainDb: -4.5,
        clipCount: 2,
        clips: [
          {
            id: 'c1',
            name: 'Hero',
            trackId: 't1',
            trackIndex: 0,
            trackType: 'video',
            kind: 'media',
            startSec: 0,
            endSec: 4,
            durationSec: 4,
            mediaId: 'm1',
            mediaType: 'video',
            sourceInSec: 0,
            sourceOutSec: 4,
            speed: 1,
            reversed: true,
            freezeFrameCount: 1,
            volume: 0.8,
            fade: { fadeInSec: 0.2, fadeOutSec: 0.4 },
            voiceIsolation: true,
            lookPresetId: 'cinematic-teal-orange',
            colorGrading: { exposure: 0.2, temperature: 15, saturation: -0.1, vignette: 0.3 },
            keyframeCount: 0,
            hasEffects: true,
            hasColorGrading: true,
          },
          {
            id: 's1',
            name: 'Matte',
            trackId: 't1',
            trackIndex: 0,
            trackType: 'graphics',
            kind: 'shape',
            startSec: 0,
            endSec: 2,
            durationSec: 2,
            solidColor: '#102030',
            keyframeCount: 0,
            hasEffects: false,
            hasColorGrading: false,
          },
        ],
        transitions: [],
      }],
      clips: [
        {
          id: 'c1',
          name: 'Hero',
          trackId: 't1',
          trackIndex: 0,
          trackType: 'video',
          kind: 'media',
          startSec: 0,
          endSec: 4,
          durationSec: 4,
          mediaId: 'm1',
          mediaType: 'video',
          sourceInSec: 0,
          sourceOutSec: 4,
          speed: 1,
          reversed: true,
          freezeFrameCount: 1,
          volume: 0.8,
          fade: { fadeInSec: 0.2, fadeOutSec: 0.4 },
          voiceIsolation: true,
          lookPresetId: 'cinematic-teal-orange',
          colorGrading: { exposure: 0.2, temperature: 15, saturation: -0.1, vignette: 0.3 },
          keyframeCount: 0,
          hasEffects: true,
          hasColorGrading: true,
        },
        {
          id: 's1',
          name: 'Matte',
          trackId: 't1',
          trackIndex: 0,
          trackType: 'graphics',
          kind: 'shape',
          startSec: 0,
          endSec: 2,
          durationSec: 2,
          solidColor: '#102030',
          keyframeCount: 0,
          hasEffects: false,
          hasColorGrading: false,
        },
      ],
      media: [{ id: 'm1', mediaId: 'm1', name: 'hero.mp4', type: 'video', missing: false, durationSec: 4, width: 1920, height: 1080 }],
      subtitles: [],
    },
  })
  const liveSnapshot = await liveGetPending
  assert.equal(liveSnapshot.backgroundFillMode, 'color')
  assert.equal(liveSnapshot.backgroundColor, '#102030')
  assert.deepEqual(liveSnapshot.inOut, { inSec: 0.5, outSec: 3.5 })
  assert.equal(liveSnapshot.tracks[0].gainDb, -4.5)
  assert.equal(liveSnapshot.clips[0].reversed, true)
  assert.equal(liveSnapshot.clips[0].freezeFrameCount, 1)
  assert.equal(liveSnapshot.clips[0].voiceIsolation, true)
  assert.equal(liveSnapshot.clips[0].lookPresetId, 'cinematic-teal-orange')
  assert.deepEqual(liveSnapshot.clips[0].fade, { fadeInSec: 0.2, fadeOutSec: 0.4 })
  assert.deepEqual(liveSnapshot.clips[0].colorGrading, { exposure: 0.2, temperature: 15, saturation: -0.1, vignette: 0.3 })
  assert.equal(liveSnapshot.clips[1].solidColor, '#102030')
})

test('clip media tools accept inspirationId, @inspiration/@asset virtual refs, and registered managed paths while rejecting outside files and reporting count bounds (#1395)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true })
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'clip-managed-media-1395-')))
  const workspaceDir = join(workDir, 'ws')
  const inspMediaDir = join(workDir, 'inspirations-media')
  const assetVaultDir = join(workDir, 'asset-vault')
  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(inspMediaDir, { recursive: true })
  mkdirSync(assetVaultDir, { recursive: true })
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  const wsFile = join(workspaceDir, 'local.mp4')
  const inspFile = join(inspMediaDir, 'video_insp_1.mp4')
  const assetFile = join(assetVaultDir, 'hero.mp4')
  const outsideFile = join(workDir, 'outside.mp4')
  const symEscape = join(workspaceDir, 'escape.mp4')
  const inspBytes = Buffer.from('managed-inspiration-video-bytes')
  const assetBytes = Buffer.from('managed-asset-video-bytes')
  const inspSha = createHash('sha256').update(inspBytes).digest('hex')
  const assetSha = createHash('sha256').update(assetBytes).digest('hex')
  writeFileSync(wsFile, Buffer.from('workspace-video-bytes'))
  writeFileSync(inspFile, inspBytes)
  writeFileSync(assetFile, assetBytes)
  writeFileSync(outsideFile, Buffer.from('outside-video-bytes'))
  symlinkSync(outsideFile, symEscape)

  const seenHandles = []
  const mediaTransfers = createMediaTransferRegistry()
  t.after(() => mediaTransfers.clear())
  const h = fixture(t, {
    mediaFfmpeg,
    mediaTransfers,
    getFfmpegResolver: () => ({ resolveAsync: async () => ({ ffmpeg: '', ffprobe: '', missing: true }) }),
    getInspirationLibrary: () => ({
      resolveManagedMedia(refOrPath) {
        const trimmed = String(refOrPath || '').trim()
        if (trimmed === '@inspiration/insp_1.mp4' || trimmed === '@inspiration/insp_1' || trimmed === inspFile) {
          return { ok: true, inspirationId: 'insp_1', mediaKey: 'video', path: inspFile, displayName: 'Insp Hero.mp4' }
        }
        if (trimmed === '@inspiration/rival:acc_1:post_1') {
          return { ok: true, inspirationId: 'rival:acc_1:post_1', mediaKey: 'video', path: inspFile, displayName: 'Rival Hero.mp4' }
        }
        if (trimmed === '@inspiration/bad') {
          return { ok: false, reason: 'path-denied', message: "ENOENT: open '/host/secret/private.mp4'" }
        }
        if (trimmed.startsWith('@inspiration/')) {
          return { ok: false, reason: 'not-found', message: `inspiration not found: ${trimmed}` }
        }
        return { ok: false, reason: 'not-managed', message: 'not in inspiration library' }
      },
    }),
    getAssetLibrary: () => ({
      getAsset: (id) => (id === 'ast_1' ? { id: 'ast_1', name: 'Asset Hero', files: [{ id: 'f_1', kind: 'video', name: 'hero.mp4' }] } : null),
      resolveManagedMedia(refOrPath) {
        const trimmed = String(refOrPath || '').trim()
        if (trimmed === '@asset/ast_1' || trimmed === assetFile) {
          return { ok: true, libraryAssetId: 'ast_1', fileId: 'f_1', displayName: 'Asset Hero.mp4' }
        }
        if (trimmed.startsWith('@asset/')) {
          return { ok: false, reason: 'not-found', message: `asset not found: ${trimmed}` }
        }
        return { ok: false, reason: 'not-managed', message: 'not in asset library' }
      },
    }),
    getMediaResolver: () => ({
      async stat(handle) {
        seenHandles.push({ op: 'stat', handle })
        if (handle.scope === 'inspiration-media' && (handle.inspirationId === 'insp_1' || handle.inspirationId === 'rival:acc_1:post_1')) {
          const displayName = handle.inspirationId === 'insp_1' ? 'Insp Hero.mp4' : 'Rival Hero.mp4'
          return { status: 'ok', exists: true, canonicalHandle: { ...handle, sha256: inspSha }, currentSha256: inspSha, size: inspBytes.length, mimeType: 'video/mp4', displayName }
        }
        if (handle.scope === 'library-file' && handle.libraryAssetId === 'ast_1') {
          return { status: 'ok', exists: true, canonicalHandle: { ...handle, sha256: assetSha }, currentSha256: assetSha, size: assetBytes.length, mimeType: 'video/mp4', displayName: 'Asset Hero.mp4' }
        }
        return { status: 'not_found', exists: false }
      },
      async open(handle) {
        seenHandles.push({ op: 'open', handle })
        const isInsp = handle.scope === 'inspiration-media'
        const payload = isInsp ? inspBytes : assetBytes
        const digest = isInsp ? inspSha : assetSha
        const displayName = isInsp ? (handle.inspirationId === 'insp_1' ? 'Insp Hero.mp4' : 'Rival Hero.mp4') : 'Asset Hero.mp4'
        return {
          canonicalHandle: { ...handle, sha256: digest },
          sha256: digest,
          size: payload.length,
          mimeType: 'video/mp4',
          displayName,
          async *openRange(start = 0, end = payload.length - 1) {
            yield payload.subarray(start, end + 1)
          },
        }
      },
    }),
  })
  const wsExec = { agent: { session: { id: 'chat-a', header: { cwd: workspaceDir } } } }

  // 1) Actionable count bounds error while keeping code invalid-json.
  await rejectsCode(
    h.execute('clip_look_media', { path: 'local.mp4', count: 28 }, wsExec),
    'invalid-json',
    (err) => /1/.test(err.message) && /12/.test(err.message) && /28/.test(err.message),
  )

  // 2) inspirationId, rival ID, @inspiration/<id>.mp4, and registered absolute path succeed.
  for (const args of [
    { inspirationId: 'insp_1', count: 2 },
    { inspirationId: 'rival:acc_1:post_1', count: 2 },
    { path: '@inspiration/rival:acc_1:post_1', count: 2 },
    { path: '@inspiration/insp_1.mp4', count: 2 },
    { path: inspFile, count: 2 },
  ]) {
    const res = await h.execute('clip_look_media', args, wsExec)
    assert.equal(res.sha256, inspSha)
    assert.equal(res.contactSheet.frameCount, 2)
  }

  // 3) @asset/<id> and registered asset vault path succeed.
  for (const args of [
    { path: '@asset/ast_1', count: 2 },
    { path: assetFile, count: 2 },
  ]) {
    const res = await h.execute('clip_look_media', args, wsExec)
    assert.equal(res.sha256, assetSha)
    assert.equal(res.contactSheet.frameCount, 2)
  }

  // 4) clip_note_media and clip_analyze(media_index) accept inspirationId.
  const noted = await h.execute('clip_note_media', { action: 'set', inspirationId: 'insp_1', summary: 'Hook shot' }, wsExec)
  assert.equal(noted.note.sha256, inspSha)
  const indexed = await h.execute('clip_analyze', { mode: 'media_index', inspirationId: 'insp_1' }, wsExec)
  assert.equal(indexed.sha256, inspSha)

  // 5) Headless clip_edit import_media and relink_media support inspirationId and @inspiration/<id>.
  const project = createNativeProject('proj-insp-edit', 'Insp Edit')
  h.store.create('proj-insp-edit', project)
  const edited = await h.execute('clip_edit', {
    projectId: 'proj-insp-edit',
    description: 'import inspiration videos',
    operations: [
      { type: 'import_media', mediaId: 'm_insp_1', inspirationId: 'insp_1', mediaType: 'video', placeOnTimeline: false, durationSec: 2.5 },
      { type: 'import_media', mediaId: 'm_insp_2', path: '@inspiration/insp_1.mp4', mediaType: 'video', placeOnTimeline: false, durationSec: 2.5 },
      { type: 'relink_media', mediaId: 'm_insp_1', source: { inspirationId: 'insp_1' } },
      { type: 'relink_media', mediaId: 'm_insp_1', source: { path: '@inspiration/insp_1.mp4' } },
    ],
  }, wsExec)
  assert.equal(edited.results.length, 4)
  assert.equal(edited.results[0].type, 'import_media')
  assert.equal(edited.results[2].type, 'relink_media')
  assert.equal(edited.results[3].type, 'relink_media')
  assert.equal(seenHandles.some((entry) => entry.handle.scope === 'inspiration-media'), true)

  // 6) Arbitrary outside files, symlink escapes, unknown virtual refs, and quoted host paths fail closed without leaking paths.
  await rejectsCode(
    h.execute('clip_look_media', { path: outsideFile }, wsExec),
    'path-denied',
    (err) => !err.message.includes(workspaceDir) && /inspirationId/.test(err.message),
  )
  await rejectsCode(
    h.execute('clip_look_media', { path: '@inspiration/bad' }, wsExec),
    'path-denied',
    (err) => !err.message.includes('/host/secret') && !err.message.includes('private.mp4'),
  )
  await rejectsCode(h.execute('clip_look_media', { path: symEscape }, wsExec), 'path-denied')
  await rejectsCode(h.execute('clip_look_media', { path: '@unknown/foo.mp4' }, wsExec), 'path-denied')
  await rejectsCode(h.execute('clip_look_media', { path: '@inspiration/missing' }, wsExec), 'media_missing')

  // 7) HTTP contact-sheet, media/index, and media/notes/resolve accept managed inspirationId while still rejecting raw path/sourceUrl.
  assert.equal((await h.http('POST', '/media/contact-sheet', { path: inspFile })).status, 403)
  assert.equal((await h.http('POST', '/media/index', { path: inspFile })).status, 403)
  assert.equal((await h.http('POST', '/media/index', { sourceUrl: inspFile })).status, 403)
  assert.equal((await h.http('POST', '/media/notes/resolve', { path: inspFile })).status, 403)
  assert.equal((await h.http('POST', '/media/notes/resolve', { sourceUrl: inspFile })).status, 403)
  const httpInsp = await h.http('POST', '/media/contact-sheet', { inspirationId: 'insp_1', count: 2, columns: 2, tileWidth: 180 })
  assert.equal(httpInsp.status, 200)
  assert.equal(httpInsp.body.sha256, inspSha)
  const httpIndex = await h.http('POST', '/media/index', { inspirationId: 'insp_1' })
  assert.equal(httpIndex.status, 200)
  assert.equal(httpIndex.body.sha256, inspSha)
  const httpResolve = await h.http('POST', '/media/notes/resolve', { inspirationId: 'insp_1' })
  assert.equal(httpResolve.status, 200)
  assert.equal(httpResolve.body.sha256, inspSha)
  assert.deepEqual(readdirSync(h.paths.tmpDir), [])
})

test('clip media tools allow local media explicitly referenced in human user messages while blocking untrusted sources, symlinks, non-media, and siblings (#1403)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true })
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'clip-session-user-media-1403-')))
  const workspaceDir = join(workDir, 'ws')
  const outsideDir = join(workDir, 'outside')
  const nestedDir = join(outsideDir, '中文目录')
  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(nestedDir, { recursive: true })
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  const outsideVideo = join(outsideDir, 'ref-video.mp4')
  const outsideSpaced = join(outsideDir, 'My Clip 01.mp4')
  const outsideCjk = join(nestedDir, '原片.mp4')
  const outsideSibling = join(outsideDir, 'secret-sibling.mp4')
  const outsidePrefixed = join(outsideDir, 'ref-video.mp4_v2.mp4')
  const outsideDotEnv = join(outsideDir, '.env')
  const outsideText = join(outsideDir, 'notes.txt')
  const outsideSvg = join(outsideDir, 'vector.svg')
  const outsideSpoofPng = join(outsideDir, 'spoof.png')
  const outsidePaddedHtml = join(outsideDir, 'padded.png')
  const outsideIframeHtml = join(outsideDir, 'iframe.png')
  const outsideSym = join(outsideDir, 'linked.mp4')
  const outsideRealSubdir = join(outsideDir, 'real-sub')
  const outsideLinkSubdir = join(outsideDir, 'linked-sub')
  mkdirSync(outsideRealSubdir, { recursive: true })
  symlinkSync(outsideRealSubdir, outsideLinkSubdir)
  const outsideRealTarget = join(outsideRealSubdir, 'via-parent.mp4')
  const outsideViaAncestorSym = join(outsideLinkSubdir, 'via-parent.mp4')
  const mp4Magic = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00])
  const videoBytes = Buffer.concat([mp4Magic, Buffer.from('user-referenced-outside-video-bytes')])
  const videoSha = createHash('sha256').update(videoBytes).digest('hex')
  const spacedBytes = Buffer.concat([mp4Magic, Buffer.from('user-referenced-spaced-video-bytes')])
  const spacedSha = createHash('sha256').update(spacedBytes).digest('hex')
  const cjkBytes = Buffer.concat([mp4Magic, Buffer.from('user-referenced-cjk-video-bytes')])
  const cjkSha = createHash('sha256').update(cjkBytes).digest('hex')
  writeFileSync(outsideVideo, videoBytes)
  writeFileSync(outsideSpaced, spacedBytes)
  writeFileSync(outsideCjk, cjkBytes)
  writeFileSync(outsideRealTarget, videoBytes)
  writeFileSync(outsideSibling, Buffer.concat([mp4Magic, Buffer.from('do-not-read-sibling')]))
  writeFileSync(outsidePrefixed, Buffer.concat([mp4Magic, Buffer.from('prefixed-video-bytes')]))
  writeFileSync(outsideDotEnv, 'SECRET=1')
  writeFileSync(outsideText, 'private text')
  writeFileSync(outsideSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  writeFileSync(outsideSpoofPng, '<!-- comment --><html><script>alert(1)</script></html>')
  writeFileSync(outsidePaddedHtml, `<!-- ${'a'.repeat(3000)} --><html><script>alert(1)</script></html>`)
  writeFileSync(outsideIframeHtml, '<iframe src="https://evil.example"></iframe>')
  symlinkSync(outsideVideo, outsideSym)

  const h = fixture(t, {
    mediaFfmpeg,
    getFfmpegResolver: () => ({ resolveAsync: async () => ({ ffmpeg: '', ffprobe: '', missing: true }) }),
  })

  const makeExec = ({ messages = [], events = [] }) => ({
    agent: {
      session: {
        id: 'chat-a',
        header: { cwd: workspaceDir },
        deriveMessages: () => messages,
        readEvents: async () => events,
      },
    },
  })

  // 1) Authentic human user message allows clip_look_media (plain path and @/path), clip_note_media, clip_analyze(media_index), and clip_edit.
  const humanExec = makeExec({
    messages: [{
      role: 'user',
      source: { kind: 'user' },
      content: [{
        type: 'text',
        text: `@${outsideVideo} /video-deconstruct "${outsideSpaced.replace(/ /g, '\\ ')}" 请分析：${outsideCjk}，提取镜头 ${outsidePrefixed} ${outsideDotEnv} ${outsideText} ${outsideSvg} ${outsideSpoofPng} ${outsidePaddedHtml} ${outsideIframeHtml} ${outsideSym} ${outsideViaAncestorSym}`,
      }],
    }],
  })
  for (const args of [
    { path: outsideVideo, count: 2 },
    { path: `@${outsideVideo}`, count: 2 },
  ]) {
    const res = await h.execute('clip_look_media', args, humanExec)
    assert.equal(res.sha256, videoSha)
    assert.equal(res.contactSheet.frameCount, 2)
  }
  const spacedRes = await h.execute('clip_look_media', { path: outsideSpaced, count: 2 }, humanExec)
  assert.equal(spacedRes.sha256, spacedSha)
  const cjkRes = await h.execute('clip_look_media', { path: outsideCjk, count: 2 }, humanExec)
  assert.equal(cjkRes.sha256, cjkSha)

  const noted = await h.execute('clip_note_media', { action: 'set', path: outsideVideo, summary: 'User ref shot' }, humanExec)
  assert.equal(noted.note.sha256, videoSha)
  const indexed = await h.execute('clip_analyze', { mode: 'media_index', path: outsideVideo }, humanExec)
  assert.equal(indexed.sha256, videoSha)

  const project = createNativeProject('proj-user-ref-edit', 'User Ref Edit')
  h.store.create('proj-user-ref-edit', project)
  const edited = await h.execute('clip_edit', {
    projectId: 'proj-user-ref-edit',
    description: 'import user-referenced local video',
    operations: [
      { type: 'import_media', mediaId: 'm_user_1', path: outsideVideo, mediaType: 'video', placeOnTimeline: false, durationSec: 2.5 },
      { type: 'relink_media', mediaId: 'm_user_1', source: { path: `@${outsideVideo}` } },
    ],
  }, humanExec)
  assert.equal(edited.results.length, 2)
  assert.equal(edited.results[0].type, 'import_media')
  assert.equal(edited.results[1].type, 'relink_media')

  // 2) Compaction fallback: deriveMessages() empty, readEvents() still holds the authentic human user message.
  const compactedExec = makeExec({
    messages: [],
    events: [{
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [{ type: 'text', text: `@${outsideVideo}` }],
      },
    }],
  })
  const afterCompact = await h.execute('clip_look_media', { path: outsideVideo, count: 2 }, compactedExec)
  assert.equal(afterCompact.sha256, videoSha)

  // 3) Plain spaced path (unescaped) matches cleanly as well.
  const spacedPlainExec = makeExec({
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `请看 "${outsideSpaced}"` }] }],
  })
  assert.equal((await h.execute('clip_look_media', { path: outsideSpaced, count: 2 }, spacedPlainExec)).sha256, spacedSha)

  // 4) Unmentioned sibling & prefix/suffix lookalikes stay blocked.
  await rejectsCode(h.execute('clip_look_media', { path: outsideSibling }, humanExec), 'path-denied')
  const lookalikeExec = makeExec({
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `${outsidePrefixed} ${outsideCjk}` }] }],
  })
  await rejectsCode(h.execute('clip_look_media', { path: outsideVideo }, lookalikeExec), 'path-denied')
  await rejectsCode(h.execute('clip_look_media', { path: join(workDir, '原片.mp4') }, lookalikeExec), 'path-denied')

  // 5) Prompt injection via untrusted message sources stays blocked.
  const untrustedCases = [
    { messages: [{ role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: outsideVideo }] }] },
    { messages: [{ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: outsideVideo }] }] },
    { messages: [{ role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: outsideVideo }] }] },
    { messages: [{ role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: outsideVideo }] }] },
    { messages: [{ role: 'user', source: { kind: 'omnimux-workbench' }, content: [{ type: 'text', text: outsideVideo }] }] },
    { messages: [{ role: 'user', content: [{ type: 'text', text: outsideVideo }] }] },
    { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `https://example.invalid/?x=${outsideVideo}` }] }] },
    { messages: [], events: [{ type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: outsideVideo }] } }] },
    { messages: [], events: [{ type: 'user/message', data: { content: [{ type: 'text', text: outsideVideo }] } }] },
  ]
  for (const untrusted of untrustedCases) {
    await rejectsCode(h.execute('clip_look_media', { path: outsideVideo }, makeExec(untrusted)), 'path-denied')
  }

  // 6) Non-media extensions, non-media-magic spoofed payloads (including >2048B padded HTML & iframe fragments), and leaf/parent symlinks stay blocked.
  for (const blockedPath of [outsideDotEnv, outsideText, outsideSvg, outsideSpoofPng, outsidePaddedHtml, outsideIframeHtml, outsideSym, outsideViaAncestorSym, `file://${outsideVideo}`, `//host/share/video.mp4`]) {
    await rejectsCode(h.execute('clip_look_media', { path: blockedPath }, humanExec), 'path-denied')
  }

  // 7) HTTP raw path endpoints remain denied (403).
  assert.equal((await h.http('POST', '/media/contact-sheet', { path: outsideVideo })).status, 403)
  assert.equal((await h.http('POST', '/media/index', { path: outsideVideo })).status, 403)
  assert.equal((await h.http('POST', '/media/notes/resolve', { path: outsideVideo })).status, 403)
  assert.equal((await h.http('POST', '/media/contact-sheet', { sourceUrl: outsideVideo })).status, 403)
  assert.deepEqual(readdirSync(h.paths.tmpDir), [])
})

test('clip media tools and HTTP endpoints resolve product-media handles and deny orphan/symlink/outside paths (#1412)', async (t) => {
  const mediaFfmpeg = createFakeMediaFfmpeg({ supportsDrawtext: true })
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'clip-product-media-1412-')))
  const workspaceDir = join(workDir, 'ws')
  const productsMediaDir = join(workDir, 'products-media')
  const productDir = join(productsMediaDir, 'prd_f3e745ff')
  const realSubdir = join(productsMediaDir, 'real-sub')
  const linkedSubdir = join(productsMediaDir, 'linked-sub')
  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(productDir, { recursive: true })
  mkdirSync(realSubdir, { recursive: true })
  symlinkSync(realSubdir, linkedSubdir)
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const prodBytes1 = Buffer.concat([pngMagic, Buffer.from('product-primary-image-bytes')])
  const prodBytes2 = Buffer.concat([pngMagic, Buffer.from('product-detail-image-bytes')])
  const prodSha1 = createHash('sha256').update(prodBytes1).digest('hex')
  const prodSha2 = createHash('sha256').update(prodBytes2).digest('hex')
  const prodFile1 = join(productDir, 'primary.png')
  const prodFile2 = join(productDir, 'detail.png')
  const orphanFile = join(productsMediaDir, 'orphan.png')
  const outsideFile = join(workDir, 'outside.png')
  const symLeaf = join(productDir, 'sym-leaf.png')
  const viaParentTarget = join(realSubdir, 'via-parent.png')
  const symAncestor = join(linkedSubdir, 'via-parent.png')
  writeFileSync(prodFile1, prodBytes1)
  writeFileSync(prodFile2, prodBytes2)
  writeFileSync(orphanFile, Buffer.concat([pngMagic, Buffer.from('orphan-product-bytes')]))
  writeFileSync(outsideFile, Buffer.concat([pngMagic, Buffer.from('outside-product-bytes')]))
  writeFileSync(viaParentTarget, Buffer.concat([pngMagic, Buffer.from('parent-symlink-bytes')]))
  symlinkSync(outsideFile, symLeaf)

  const seenHandles = []
  const mediaTransfers = createMediaTransferRegistry()
  t.after(() => mediaTransfers.clear())
  const h = fixture(t, {
    mediaFfmpeg,
    mediaTransfers,
    getFfmpegResolver: () => ({ resolveAsync: async () => ({ ffmpeg: '', ffprobe: '', missing: true }) }),
    getProductsLibrary: () => ({
      resolveManagedMedia(refOrPath) {
        const trimmed = String(refOrPath || '').trim()
        if (trimmed === '@product/prd_f3e745ff' || trimmed === '@products/prd_f3e745ff' || trimmed === '@产品/hero-mascara' || trimmed === prodFile1) {
          return { ok: true, productId: 'prd_f3e745ff', mediaId: 'pm_1', displayName: 'Primary.png' }
        }
        if (trimmed === '@product/prd_f3e745ff/pm_2' || trimmed === prodFile2) {
          return { ok: true, productId: 'prd_f3e745ff', mediaId: 'pm_2', displayName: 'Detail.png' }
        }
        if (trimmed === '@product/prd_bad') {
          return { ok: false, reason: 'path-denied', message: `ENOENT: open '${workDir}/My Docs/private.png'` }
        }
        if (trimmed.startsWith('@product/') || trimmed.startsWith('@products/') || trimmed.startsWith('@产品/')) {
          return { ok: false, reason: 'not-found', message: 'product not found' }
        }
        return { ok: false, reason: 'not-managed', message: 'path is not registered in the product library' }
      },
    }),
    getMediaResolver: () => ({
      async stat(handle) {
        seenHandles.push({ op: 'stat', handle })
        if (handle.scope === 'product-media' && handle.productId === 'prd_f3e745ff') {
          if (handle.mediaId === 'pm_1') {
            return { status: 'ok', exists: true, canonicalHandle: { ...handle, sha256: prodSha1 }, currentSha256: prodSha1, size: prodBytes1.length, mimeType: 'image/png', displayName: 'Primary.png' }
          }
          if (handle.mediaId === 'pm_2') {
            return { status: 'ok', exists: true, canonicalHandle: { ...handle, sha256: prodSha2 }, currentSha256: prodSha2, size: prodBytes2.length, mimeType: 'image/png', displayName: 'Detail.png' }
          }
        }
        return { status: 'not_found', exists: false }
      },
      async open(handle) {
        seenHandles.push({ op: 'open', handle })
        const isSecond = handle.mediaId === 'pm_2'
        const payload = isSecond ? prodBytes2 : prodBytes1
        const digest = isSecond ? prodSha2 : prodSha1
        const displayName = isSecond ? 'Detail.png' : 'Primary.png'
        return {
          canonicalHandle: { ...handle, sha256: digest },
          sha256: digest,
          size: payload.length,
          mimeType: 'image/png',
          displayName,
          async *openRange(start = 0, end = payload.length - 1) {
            yield payload.subarray(start, end + 1)
          },
        }
      },
    }),
  })
  const wsExec = { agent: { session: { id: 'chat-a', header: { cwd: workspaceDir } } } }

  // 1) All supported product selectors resolve through `product-media` handle.
  for (const [args, expectedSha] of [
    [{ productId: 'prd_f3e745ff', count: 1 }, prodSha1],
    [{ productId: 'prd_f3e745ff', productMediaId: 'pm_2', count: 1 }, prodSha2],
    [{ path: '@product/prd_f3e745ff', count: 1 }, prodSha1],
    [{ path: '@product/prd_f3e745ff/pm_2', count: 1 }, prodSha2],
    [{ path: '@products/prd_f3e745ff', count: 1 }, prodSha1],
    [{ path: '@产品/hero-mascara', count: 1 }, prodSha1],
    [{ path: prodFile1, count: 1 }, prodSha1],
  ]) {
    const res = await h.execute('clip_look_media', args, wsExec)
    assert.equal(res.sha256, expectedSha)
    assert.equal(res.contactSheet.frameCount, 1)
  }
  assert.ok(seenHandles.every((entry) => entry.handle.scope === 'product-media'))

  // 2) clip_note_media and clip_analyze(media_index) accept productId (+ productMediaId).
  const noted = await h.execute('clip_note_media', { action: 'set', productId: 'prd_f3e745ff', summary: 'Primary hero packshot' }, wsExec)
  assert.equal(noted.note.sha256, prodSha1)
  const indexed = await h.execute('clip_analyze', { mode: 'media_index', productId: 'prd_f3e745ff', productMediaId: 'pm_2' }, wsExec)
  assert.equal(indexed.sha256, prodSha2)

  // 3) Headless clip_edit import_media and relink_media support productId/productMediaId and @product/...
  const project = createNativeProject('proj-prod-edit', 'Product Edit')
  h.store.create('proj-prod-edit', project)
  const edited = await h.execute('clip_edit', {
    projectId: 'proj-prod-edit',
    description: 'import and relink product media',
    operations: [
      { type: 'import_media', mediaId: 'm_prod_1', productId: 'prd_f3e745ff', mediaType: 'image', placeOnTimeline: false },
      { type: 'import_media', mediaId: 'm_prod_2', path: '@product/prd_f3e745ff/pm_2', mediaType: 'image', placeOnTimeline: false },
      { type: 'relink_media', mediaId: 'm_prod_1', source: { productId: 'prd_f3e745ff', productMediaId: 'pm_2' }, allowVersionUpdate: true },
    ],
  }, wsExec)
  assert.equal(edited.results.length, 3)
  assert.equal(edited.results[0].type, 'import_media')
  assert.equal(edited.results[1].type, 'import_media')
  assert.equal(edited.results[2].type, 'relink_media')

  // 4) Reject orphan, symlink, outside, missing, malformed, and conflicting selectors without leaking host paths.
  for (const blocked of [orphanFile, symLeaf, symAncestor, outsideFile]) {
    await rejectsCode(h.execute('clip_look_media', { path: blocked, count: 1 }, wsExec), 'path-denied')
  }
  await rejectsCode(
    h.execute('clip_look_media', { productId: 'prd_bad', count: 1 }, wsExec),
    'path-denied',
    (err) => !err.message.includes(workDir) && !err.message.includes('private.png'),
  )
  await rejectsCode(h.execute('clip_look_media', { productId: 'prd_missing', count: 1 }, wsExec), 'media_missing')
  await rejectsCode(h.execute('clip_look_media', { path: '@product/prd_f3e745ff/pm_missing', count: 1 }, wsExec), 'media_missing')
  await rejectsCode(h.execute('clip_look_media', { productMediaId: 'pm_2', count: 1 }, wsExec), 'invalid-json')
  await rejectsCode(h.execute('clip_look_media', { productId: 'prd_f3e745ff/pm_2', count: 1 }, wsExec), 'invalid-json')
  await rejectsCode(h.execute('clip_look_media', { productId: 'prd_f3e745ff', productMediaId: '..', count: 1 }, wsExec), 'invalid-json')
  await rejectsCode(h.execute('clip_look_media', { productId: 'prd_f3e745ff', inspirationId: 'insp_1', count: 1 }, wsExec), 'invalid-json')
  await rejectsCode(h.execute('clip_look_media', { projectId: 'proj-prod-edit', mediaId: 'm_prod_1', productId: 'prd_f3e745ff', count: 1 }, wsExec), 'invalid-json')

  // 5) HTTP endpoints accept managed productId handles and continue rejecting raw path/sourceUrl.
  assert.equal((await h.http('POST', '/media/contact-sheet', { productId: 'prd_f3e745ff', count: 1 })).status, 200)
  assert.equal((await h.http('POST', '/media/index', { productId: 'prd_f3e745ff', productMediaId: 'pm_2' })).status, 200)
  const noteRes = await h.http('POST', '/media/notes/resolve', { productId: 'prd_f3e745ff' })
  assert.equal(noteRes.status, 200)
  assert.equal(noteRes.body.sha256, prodSha1)
  assert.equal((await h.http('POST', '/media/contact-sheet', { path: prodFile1 })).status, 403)
  assert.equal((await h.http('POST', '/media/index', { sourceUrl: prodFile1 })).status, 403)
  assert.equal((await h.http('POST', '/media/notes/resolve', { path: prodFile1 })).status, 403)
  for (const endpoint of ['/media/contact-sheet', '/media/index', '/media/notes/resolve']) {
    for (const badBody of [{ productId: 123 }, { productId: null }, { productId: 'prd_f3e745ff', productMediaId: 123 }]) {
      const badRes = await h.http('POST', endpoint, badBody)
      assert.equal(badRes.status, 400, `${endpoint} ${JSON.stringify(badBody)}`)
      assert.equal(badRes.body.error, 'invalid-json')
    }
  }
  assert.deepEqual(readdirSync(h.paths.tmpDir), [])
})
