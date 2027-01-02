import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountHeadlessSkill } from './mount.js'
import { HEADLESS_SKILL_EVENT_TYPE } from './queue.js'
import { extractJsonPayload, validateAgainstSchema } from './schema.js'
import { INLINE_REQUEST_BYTES, prepareHeadlessTransport } from './transport.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { normalizePricingPayload } from '../catalog/cloud/snapshot.js'
import { parseTextConfig } from '../text/catalog.js'
import { mountTextComplete } from '../text/mount.js'

const BREAKDOWN_SCHEMA = {
  type: 'object',
  required: ['hook', 'structure', 'shots'],
  additionalProperties: false,
  properties: {
    hook: { type: 'string', minLength: 1 },
    structure: { type: 'string', minLength: 1 },
    shots: {
      type: 'array',
      items: {
        type: 'object',
        required: ['time_range', 'title'],
        additionalProperties: false,
        properties: {
          time_range: { type: 'string' },
          title: { type: 'string' },
          start_seconds: { type: 'number', minimum: 0 },
        },
      },
    },
  },
}

function createMockEnv({ skills = {}, onExecute } = {}) {
  const provided = new Map()
  const events = []
  const disposers = []

  const skillsService = {
    async get(name) {
      return Object.hasOwn(skills, name) ? skills[name] : null
    },
  }
  const textComplete = {
    async execute(req) {
      return onExecute(req)
    },
  }
  const hubEvents = {
    emit(event) {
      events.push(event)
      return event
    },
  }

  const ctx = {
    provide(name, value) {
      provided.set(name, value)
    },
    get(name) {
      if (name === 'skills') return skillsService
      if (name === 'textComplete') return textComplete
      if (name === 'hubEvents') return hubEvents
      return provided.get(name)
    },
    effect(factory) {
      const cleanup = factory()
      if (typeof cleanup === 'function') disposers.push(cleanup)
    },
  }

  return { ctx, provided, events, disposers }
}

describe('headless schema helpers', () => {
  it('extracts JSON from fenced code block and prose wrappers', () => {
    const fenced = extractJsonPayload('Here is the result:\n```json\n{"hook":"a","structure":"b","shots":[]}\n```')
    assert.equal(fenced.ok, true)
    assert.deepEqual(fenced.value, { hook: 'a', structure: 'b', shots: [] })

    const balanced = extractJsonPayload('Summary: {"hook":"h","structure":"s","shots":[]} done.')
    assert.equal(balanced.ok, true)
    assert.deepEqual(balanced.value, { hook: 'h', structure: 's', shots: [] })
  })

  it('reports exact schema path violations', () => {
    const errors = validateAgainstSchema(
      { hook: '', structure: 'ok', shots: [{ time_range: '00:00-00:03', title: 'open', start_seconds: -1 }], extra: 1 },
      BREAKDOWN_SCHEMA,
    )
    assert.ok(errors.some((e) => e.includes('$.hook')))
    assert.ok(errors.some((e) => e.includes('$.shots[0].start_seconds')))
    assert.ok(errors.some((e) => e.includes('$.extra')))
  })
})

describe('mountHeadlessSkill', () => {
  it('resolves Skill from ctx.skills, executes via textComplete, validates JSON Schema, and emits hubEvents', async () => {
    const seen = []
    const env = createMockEnv({
      skills: {
        'short-video-breakdown': { name: 'short-video-breakdown', content: 'You are a video breakdown specialist.' },
      },
      onExecute: async (req) => {
        seen.push(req)
        return {
          mode: 'live',
          model: 'gemini-2.5-pro',
          text: JSON.stringify({
            hook: 'Strong visual contrast in first 2s',
            structure: 'Hook -> Proof -> CTA',
            shots: [{ time_range: '00:00-00:03', title: 'Opening', start_seconds: 0 }],
          }),
        }
      },
    })

    const api = mountHeadlessSkill(env.ctx)
    assert.equal(env.provided.get('headlessSkill'), api)

    const result = await api.run({
      skillName: 'short-video-breakdown',
      input: 'Analyze this clip',
      references: [{ type: 'video', pathOrUrl: '/tmp/clip.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA,
      ownerPlugin: 'omnimux-inspiration',
      targetId: 'insp-42',
      inputFingerprint: 'fp-1',
    })

    assert.equal(result.mode, 'live')
    assert.equal(result.skillName, 'short-video-breakdown')
    assert.equal(result.model, 'gemini-2.5-pro')
    assert.equal(result.repaired, false)
    assert.equal(result.data.shots.length, 1)
    assert.equal(Object.hasOwn(result, 'reasoningEffort'), false)

    assert.equal(seen.length, 1)
    assert.equal(seen[0].system, 'You are a video breakdown specialist.')
    assert.equal(seen[0].references[0].type, 'video')

    const stages = env.events
      .filter((e) => e.type === HEADLESS_SKILL_EVENT_TYPE)
      .map((e) => e.payload.stage)
    assert.deepEqual(stages, ['queued', 'running', 'resolving-skill', 'executing', 'validating', 'done'])

    const snapshot = api.getJob(result.jobId)
    assert.equal(snapshot.status, 'done')
    assert.equal(snapshot.modality, 'video')
  })

  it('repairs invalid output once using a text-only retry without re-uploading video references', async () => {
    const calls = []
    const env = createMockEnv({
      skills: {
        'short-video-breakdown': { name: 'short-video-breakdown', content: 'Skill instructions' },
      },
      onExecute: async (req) => {
        calls.push(req)
        if (calls.length === 1) {
          return { mode: 'live', model: 'gemini-2.5-pro', text: '{"hook": "missing structure"}' }
        }
        return {
          mode: 'live',
          model: 'gemini-2.5-pro',
          text: '```json\n{"hook":"fixed hook","structure":"fixed structure","shots":[]}\n```',
        }
      },
    })

    const api = mountHeadlessSkill(env.ctx)
    const result = await api.run({
      skillName: 'short-video-breakdown',
      input: 'Analyze clip',
      references: [{ type: 'video', pathOrUrl: '/tmp/big.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA,
    })

    assert.equal(result.repaired, true)
    assert.equal(result.data.hook, 'fixed hook')
    assert.equal(calls.length, 2)
    assert.equal(calls[0].references.length, 1)
    assert.equal(calls[1].references, undefined)
    assert.match(calls[1].prompt, /structure: required property is missing/)
  })

  it('fails loudly with headless-skill-schema-invalid when repair also fails', async () => {
    const env = createMockEnv({
      skills: { 'copy-skill': { name: 'copy-skill', content: 'Analyze copy' } },
      onExecute: async () => ({ mode: 'live', model: 'claude-sonnet', text: 'not json at all' }),
    })
    const api = mountHeadlessSkill(env.ctx)

    await assert.rejects(
      () => api.run({ skillName: 'copy-skill', input: 'hello', outputSchema: BREAKDOWN_SCHEMA }),
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-schema-invalid',
    )
  })

  it('fails loudly with headless-skill-not-found when skill is missing', async () => {
    const env = createMockEnv({ skills: {}, onExecute: async () => ({ mode: 'live', text: '{}' }) })
    const api = mountHeadlessSkill(env.ctx)

    await assert.rejects(
      () => api.run({ skillName: 'missing-skill', input: 'hello', outputSchema: BREAKDOWN_SCHEMA }),
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-not-found',
    )
  })

  it('rejects stale writeback when verifyFingerprint returns false', async () => {
    let currentFingerprint = 'fp-v1'
    const env = createMockEnv({
      skills: { 'copy-skill': { name: 'copy-skill', content: 'Analyze copy' } },
      onExecute: async () => {
        currentFingerprint = 'fp-v2'
        return {
          mode: 'live',
          model: 'claude-sonnet',
          text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }),
        }
      },
    })
    const api = mountHeadlessSkill(env.ctx)

    await assert.rejects(
      () => api.run({
        skillName: 'copy-skill',
        input: 'hello',
        outputSchema: BREAKDOWN_SCHEMA,
        inputFingerprint: 'fp-v1',
        verifyFingerprint: () => currentFingerprint === 'fp-v1',
      }),
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-stale-input',
    )
  })

  it('enforces per-modality concurrency limits and deduplicates identical inflight requests', async () => {
    let activeVideos = 0
    let maxConcurrentVideos = 0
    let execCount = 0
    const gates = []

    const env = createMockEnv({
      skills: { 'video-skill': { name: 'video-skill', content: 'Analyze video' } },
      onExecute: async () => {
        execCount += 1
        activeVideos += 1
        maxConcurrentVideos = Math.max(maxConcurrentVideos, activeVideos)
        await new Promise((resolve) => gates.push(resolve))
        activeVideos -= 1
        return {
          mode: 'live',
          model: 'gemini-2.5-pro',
          text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }),
        }
      },
    })

    const api = mountHeadlessSkill(env.ctx, { concurrency: { video: 2 } })
    const p1 = api.run({
      skillName: 'video-skill', input: 'v1', references: [{ type: 'video', pathOrUrl: '/a.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA, ownerPlugin: 'omnimux-inspiration', targetId: '1', inputFingerprint: 'f1',
    })
    const p1Dup = api.run({
      skillName: 'video-skill', input: 'v1', references: [{ type: 'video', pathOrUrl: '/a.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA, ownerPlugin: 'omnimux-inspiration', targetId: '1', inputFingerprint: 'f1',
    })
    const p2 = api.run({
      skillName: 'video-skill', input: 'v2', references: [{ type: 'video', pathOrUrl: '/b.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA, ownerPlugin: 'omnimux-inspiration', targetId: '2', inputFingerprint: 'f2',
    })
    const p3 = api.run({
      skillName: 'video-skill', input: 'v3', references: [{ type: 'video', pathOrUrl: '/c.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA, ownerPlugin: 'omnimux-inspiration', targetId: '3', inputFingerprint: 'f3',
    })

    await new Promise((r) => setTimeout(r, 20))
    assert.equal(activeVideos, 2)
    assert.equal(api.listJobs({ status: 'queued' }).length, 1)
    assert.equal(api.listJobs().length, 3)

    while (gates.length > 0 || activeVideos > 0) {
      const release = gates.shift()
      if (release) release()
      await new Promise((r) => setTimeout(r, 10))
    }

    const results = await Promise.all([p1, p1Dup, p2, p3])
    assert.equal(execCount, 3)
    assert.equal(maxConcurrentVideos, 2)
    assert.equal(results[0].jobId, results[1].jobId)
  })

  it('cancels queued jobs cleanly and rejects with headless-skill-cancelled', async () => {
    let releaseFirst
    const env = createMockEnv({
      skills: { 'video-skill': { name: 'video-skill', content: 'Analyze video' } },
      onExecute: async () => {
        await new Promise((resolve) => { releaseFirst = resolve })
        return {
          mode: 'live',
          model: 'gemini-2.5-pro',
          text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }),
        }
      },
    })

    const api = mountHeadlessSkill(env.ctx, { concurrency: { video: 1 } })
    const p1 = api.run({
      skillName: 'video-skill', input: 'v1', references: [{ type: 'video', pathOrUrl: '/a.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA, ownerPlugin: 'omnimux-inspiration', targetId: '1',
    })
    const p2 = api.run({
      skillName: 'video-skill', input: 'v2', references: [{ type: 'video', pathOrUrl: '/b.mp4' }],
      outputSchema: BREAKDOWN_SCHEMA, ownerPlugin: 'omnimux-inspiration', targetId: '2',
    })

    await new Promise((r) => setTimeout(r, 15))
    const queued = api.listJobs({ status: 'queued' })
    assert.equal(queued.length, 1)
    assert.equal(api.cancel(queued[0].jobId, 'user cancelled'), true)

    await assert.rejects(
      () => p2,
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-cancelled',
    )
    releaseFirst()
    await p1
  })
})

describe('prepareHeadlessTransport and Hub video preparation', () => {
  const dirs = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function tempAsset(size, name = 'source.mp4') {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'headless-transport-')))
    dirs.push(dir)
    const file = join(dir, name)
    writeFileSync(file, 'original')
    truncateSync(file, size)
    return file
  }

  it('compresses a 98MB video via videoProcess, preserves timeline/audio, and cleans up after execution', async () => {
    const source = tempAsset(98_376_196)
    let preparedDest = ''
    let seenRef = ''
    let preparedExistedDuringExec = false

    const env = createMockEnv({
      skills: { 'video-skill': { name: 'video-skill', content: 'Analyze video' } },
      onExecute: async (req) => {
        seenRef = req.references?.[0]?.pathOrUrl || ''
        preparedExistedDuringExec = existsSync(seenRef)
        return {
          mode: 'live',
          model: 'gemini-2.5-pro',
          text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }),
        }
      },
    })

    const api = mountHeadlessSkill(env.ctx, {
      videoProcess: {
        async execute(req) {
          assert.equal(req.capability, 'video_inline_analysis_prepare')
          assert.equal(req.input.videoUrl, source)
          assert.equal(req.input.preserveTimeline, true)
          assert.equal(req.input.keepAudio, true)
          assert.ok(req.input.maxRequestBytes < INLINE_REQUEST_BYTES)
          preparedDest = req.dest
          writeFileSync(preparedDest, 'prepared whole video')
          return { mode: 'live', files: [{ path: preparedDest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }] }
        },
      },
    })

    const result = await api.run({
      skillName: 'video-skill',
      input: 'Analyze this large clip',
      references: [{ type: 'video', pathOrUrl: source }],
      outputSchema: BREAKDOWN_SCHEMA,
    })

    assert.equal(result.mode, 'live')
    assert.equal(seenRef, preparedDest)
    assert.equal(preparedExistedDuringExec, true)
    assert.equal(existsSync(preparedDest), false, 'temporary prepared file must be cleaned after execution')
    assert.equal(existsSync(source), true, 'original source must stay untouched')
    assert.ok(env.events.some((e) => e.payload?.stage === 'preparing-media'))
  })

  it('shares remaining inline budget across multiple oversized videos and rejects oversized images', async () => {
    const sources = [tempAsset(98_376_196, 'v1.mp4'), tempAsset(50_000_000, 'v2.mp4'), tempAsset(500, 'v3.mp4')]
    const calls = []
    const prepared = await prepareHeadlessTransport(
      { prompt: 'body', references: sources.map((pathOrUrl) => ({ type: 'video', pathOrUrl })) },
      {
        videoProcess: {
          async execute(req) {
            calls.push(req)
            writeFileSync(req.dest, 'compressed')
            truncateSync(req.dest, req.input.maxRequestBytes)
            return { mode: 'live', files: [{ path: req.dest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }] }
          },
        },
      },
    )
    assert.equal(calls.length, 2)
    assert.equal(calls[0].input.maxRequestBytes, calls[1].input.maxRequestBytes)
    assert.deepEqual(prepared.references.map((r) => r.pathOrUrl), [calls[0].dest, calls[1].dest, sources[2]])
    await prepared.cleanup()
    assert.equal(existsSync(calls[0].dest), false)

    const bigPhoto = tempAsset(8 * 1024 * 1024, 'photo.jpg')
    await assert.rejects(
      () => prepareHeadlessTransport({ prompt: 'body', references: [{ type: 'image', pathOrUrl: bigPhoto }] }),
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-transport-exceeded',
    )
  })

  it('cleans up temporary files across all videoProcess failure modes and updates transcoded mime to video/mp4', async () => {
    const source = tempAsset(98_376_196, 'clip.mov')
    await assert.rejects(
      () => prepareHeadlessTransport({ prompt: 'body', references: [{ type: 'video', pathOrUrl: source, mime: 'video/quicktime' }] }),
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-transport-unavailable',
    )

    // Verify all 5 failure modes: error (VideoError), overshoot, cancel, fake (non-live), old-engine
    for (const mode of ['error', 'overshoot', 'cancel', 'fake', 'old-engine']) {
      let created = ''
      const controller = new AbortController()
      await assert.rejects(
        () => prepareHeadlessTransport(
          { prompt: 'body', references: [{ type: 'video', pathOrUrl: source, mime: 'video/quicktime' }] },
          {
            signal: controller.signal,
            videoProcess: {
              async execute(req) {
                created = req.dest
                writeFileSync(created, 'partial')
                if (mode === 'error') {
                  throw Object.assign(new Error('budget too small'), { name: 'VideoError', code: 'video-invalid-input' })
                }
                if (mode === 'cancel') controller.abort()
                return {
                  mode: mode === 'fake' ? 'mock' : 'live',
                  files: [{
                    path: created,
                    kind: 'video',
                    meta: {
                      overshoot: mode === 'overshoot',
                      preserveTimeline: mode !== 'old-engine',
                      keepAudio: mode !== 'old-engine',
                    },
                  }],
                }
              },
            },
          },
        ),
        (err) => err instanceof OmnimuxError && err.code === (mode === 'cancel' ? 'headless-skill-cancelled' : 'headless-skill-transport-exceeded'),
      )
      assert.equal(existsSync(created), false, `${mode} must clean up temporary prepared video`)
      assert.equal(existsSync(source), true, `${mode} must never remove original source`)
    }

    // Transcoded MP4 must overwrite stale source mime (video/quicktime -> video/mp4)
    const okPrepared = await prepareHeadlessTransport(
      { system: 'sys', prompt: 'body', references: [{ type: 'video', pathOrUrl: source, mime: 'video/quicktime' }] },
      {
        videoProcess: {
          async execute(req) {
            writeFileSync(req.dest, 'mp4-bytes')
            return { mode: 'live', files: [{ path: req.dest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }] }
          },
        },
      },
    )
    assert.equal(okPrepared.references[0].mime, 'video/mp4')
    await okPrepared.cleanup()

    // Exhausted budget via data: URI + system prompt reports transport-exceeded even without videoProcess
    const oversizedDataUri = `data:image/jpeg;base64,${'A'.repeat(INLINE_REQUEST_BYTES)}`
    await assert.rejects(
      () => prepareHeadlessTransport({
        system: 'sys',
        prompt: 'body',
        references: [{ type: 'image', pathOrUrl: oversizedDataUri }, { type: 'video', pathOrUrl: source }],
      }),
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-transport-exceeded',
    )
  })

  it('cleans up temporary prepared video when textComplete fails or is cancelled', async () => {
    for (const outcome of ['failed', 'cancel']) {
      const source = tempAsset(98_376_196)
      let preparedDest = ''
      const controller = new AbortController()
      const env = createMockEnv({
        skills: { 'video-skill': { name: 'video-skill', content: 'Analyze video' } },
        onExecute: async (req) => {
          assert.equal(req.references?.[0]?.pathOrUrl, preparedDest)
          assert.equal(existsSync(preparedDest), true)
          if (outcome === 'cancel') {
            controller.abort()
            throw Object.assign(new Error('aborted'), { name: 'AbortError' })
          }
          throw new Error('upstream provider failed')
        },
      })
      const api = mountHeadlessSkill(env.ctx, {
        videoProcess: {
          async execute(req) {
            preparedDest = req.dest
            writeFileSync(preparedDest, 'prepared whole video')
            return { mode: 'live', files: [{ path: preparedDest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }] }
          },
        },
      })
      await assert.rejects(() => api.run({
        skillName: 'video-skill',
        input: 'Analyze clip',
        references: [{ type: 'video', pathOrUrl: source }],
        outputSchema: BREAKDOWN_SCHEMA,
        signal: controller.signal,
      }))
      assert.equal(existsSync(preparedDest), false, `${outcome} must clean temporary video`)
      assert.equal(existsSync(source), true, `${outcome} must keep original video`)
    }
  })

  it('releases inflightByDedup immediately on cancel so instant retry succeeds while prior run unwinds', async () => {
    let callCount = 0
    let markRun1Started
    const run1Started = new Promise((resolve) => { markRun1Started = resolve })
    let releaseRun1Unwind
    const run1UnwindGate = new Promise((resolve) => { releaseRun1Unwind = resolve })

    const env = createMockEnv({
      skills: { 'test-breakdown': { name: 'test-breakdown', content: 'Return JSON summary and tags.' } },
      onExecute: async (_req, exec) => {
        callCount += 1
        if (callCount === 1) {
          markRun1Started()
          await run1UnwindGate
          assert.equal(exec.signal.aborted, true, 'first run must see aborted signal')
          throw Object.assign(new Error('first run aborted'), { name: 'AbortError' })
        }
        return {
          mode: 'live',
          model: 'test-model',
          text: JSON.stringify({ hook: 'retry succeeded', structure: 'hook -> body', shots: [] }),
        }
      },
    })
    const api = mountHeadlessSkill(env.ctx)
    const baseReq = {
      skillName: 'test-breakdown',
      input: 'Same post input',
      outputSchema: BREAKDOWN_SCHEMA,
      ownerPlugin: 'omnimux-inspiration',
      targetId: 'insp-retry:body',
      inputFingerprint: 'fp-same-1',
    }

    const firstPromise = api.run(baseReq)
    await run1Started
    const activeJobs = api.listJobs({ ownerPlugin: 'omnimux-inspiration', status: 'running' })
    assert.equal(activeJobs.length, 1)
    assert.equal(api.cancel(activeJobs[0].jobId), true)

    // Retry immediately BEFORE Run 1 finishes unwinding, using the exact same dedupKey.
    const retryResult = await api.run(baseReq)
    assert.equal(retryResult.mode, 'live')
    assert.equal(retryResult.data.hook, 'retry succeeded')
    assert.notEqual(retryResult.jobId, activeJobs[0].jobId)
    assert.equal(callCount, 2, 'retry must start a second execution instead of joining aborted run 1')

    releaseRun1Unwind()
    await assert.rejects(
      () => firstPromise,
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-cancelled',
    )
  })

  it('forwards sessionId and toolModel through headlessSkill to textComplete on initial and repair calls', async () => {
    const calls = []
    const env = createMockEnv({
      skills: { 'session-skill': { name: 'session-skill', content: 'Return JSON' } },
      onExecute: async (req) => {
        calls.push({ sessionId: req.sessionId, toolModel: req.toolModel })
        if (calls.length === 1) {
          return { mode: 'live', model: 'session-prov:session-m', text: 'not json' }
        }
        return {
          mode: 'live',
          model: 'session-prov:session-m',
          text: JSON.stringify({ hook: 'ok', structure: 'ok', shots: [] }),
        }
      },
    })
    const api = mountHeadlessSkill(env.ctx)
    const result = await api.run({
      skillName: 'session-skill',
      input: 'hello',
      outputSchema: BREAKDOWN_SCHEMA,
      sessionId: 'sess-42',
      toolModel: 'override-prov:override-m',
    })
    assert.equal(result.repaired, true)
    assert.deepEqual(calls, [
      { sessionId: 'sess-42', toolModel: 'override-prov:override-m' },
      { sessionId: 'sess-42', toolModel: 'override-prov:override-m' },
    ])
  })

  it('downgrades only the mechanical schema repair and publishes the effective reasoning effort', async () => {
    const calls = []
    const env = createMockEnv({
      skills: { 'reasoning-skill': { name: 'reasoning-skill', content: 'Return JSON' } },
      onExecute: async (req) => {
        calls.push('reasoning' in req ? { reasoning: req.reasoning } : {})
        if (calls.length === 1) {
          return { mode: 'live', model: 'reasoning-prov:model', text: 'not json', reasoningEffort: 'low' }
        }
        return {
          mode: 'live',
          model: 'reasoning-prov:model',
          text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }),
          reasoningEffort: 'off',
        }
      },
    })
    const api = mountHeadlessSkill(env.ctx)

    // An explicit inherit keeps the analysis call on the route default while
    // the repair round, which only reshapes the answer, asks for the cheapest
    // level.
    const result = await api.run({
      skillName: 'reasoning-skill',
      input: 'hello',
      outputSchema: BREAKDOWN_SCHEMA,
      reasoning: 'inherit',
    })
    assert.equal(result.repaired, true)
    assert.deepEqual(calls, [{ reasoning: 'inherit' }, { reasoning: 'minimal' }])
    assert.equal(result.reasoningEffort, 'off', 'the accepted text came from the repair round')

    const snapshot = api.getJob(result.jobId)
    assert.equal(snapshot.reasoningEffort, 'off')
    const validating = env.events
      .filter((event) => event.type === HEADLESS_SKILL_EVENT_TYPE)
      .find((event) => event.payload.stage === 'validating')
    assert.equal(validating.payload.reasoningEffort, 'low')
    assert.equal(env.events.at(-1).payload.reasoningEffort, 'off')

    // A caller that says nothing never gains a policy field.
    calls.length = 0
    const untouched = await api.run({
      skillName: 'reasoning-skill',
      input: 'hello again',
      outputSchema: BREAKDOWN_SCHEMA,
    })
    assert.equal(untouched.repaired, true)
    assert.deepEqual(calls, [{}, { reasoning: 'minimal' }])
    // The accepted text is the repair's, so its level is reported even though
    // the caller never asked for a policy. A job that never resolves a level
    // must omit the field entirely (asserted in the first mount test).
    assert.equal(Object.hasOwn(untouched, 'reasoningEffort'), true)
    assert.equal(untouched.reasoningEffort, 'off')
  })
})

describe('headlessSkill timeout budgets and stage diagnostics', () => {
  const dirs = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function tempVideoFile(size, name = 'clip.mp4') {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'headless-timeout-')))
    dirs.push(dir)
    const file = join(dir, name)
    writeFileSync(file, 'video')
    truncateSync(file, size)
    return file
  }

  async function flushMicrotasks(rounds = 12) {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve()
    }
  }

  function createDeferred() {
    let resolve
    let reject
    const promise = new Promise((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('gives video jobs a 300s default budget past the legacy 120s cap and reports stage/model/remediation on timeout', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    t.after(() => t.mock.timers.reset())

    let callCount = 0
    let activeSignal
    const firstStarted = createDeferred()
    const firstRelease = createDeferred()
    const secondStarted = createDeferred()

    const env = createMockEnv({
      skills: { 'video-analyze': { name: 'video-analyze', content: 'Return JSON matching schema.' } },
      onExecute: async (req) => {
        callCount += 1
        activeSignal = req.signal
        if (callCount === 1) {
          firstStarted.resolve()
          await firstRelease.promise
          return {
            mode: 'live',
            model: 'gemini-4-carbon',
            text: JSON.stringify({ hook: 'late ok', structure: 's', shots: [] }),
          }
        }
        secondStarted.resolve()
        return new Promise((_resolve, reject) => {
          req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
        })
      },
    })

    const api = mountHeadlessSkill(env.ctx)

    // 1. Completing at 125s must succeed for modality: 'video' (previously aborted at 120s).
    const okRun = api.run({
      skillName: 'video-analyze',
      input: 'Analyze 30s reference clip',
      references: [{ type: 'video', pathOrUrl: 'data:video/mp4;base64,AAAA' }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
      model: 'gemini-4-carbon',
    })
    await firstStarted.promise
    t.mock.timers.tick(125_000)
    await flushMicrotasks()
    assert.equal(activeSignal.aborted, false, 'video job must not abort at 120s')
    firstRelease.resolve()
    const okResult = await okRun
    assert.equal(okResult.mode, 'live')
    assert.equal(okResult.data.hook, 'late ok')

    // 2. Hanging to 300s must fail with headless-skill-timeout carrying stage, model, and remediation.
    const slowRun = api.run({
      skillName: 'video-analyze',
      input: 'Analyze slow reference clip',
      references: [{ type: 'video', pathOrUrl: 'data:video/mp4;base64,AAAA' }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
      model: 'gemini-4-carbon',
    })
    await secondStarted.promise
    t.mock.timers.tick(299_999)
    await flushMicrotasks()
    assert.equal(activeSignal.aborted, false, 'video job must stay alive until 300s')
    t.mock.timers.tick(1)
    await assert.rejects(
      () => slowRun,
      (err) => {
        assert.ok(err instanceof OmnimuxError)
        assert.equal(err.code, 'headless-skill-timeout')
        assert.equal(err.details?.skillName, 'video-analyze')
        assert.equal(err.details?.modality, 'video')
        assert.equal(err.details?.stage, 'executing')
        assert.equal(err.details?.model, 'gemini-4-carbon')
        assert.equal(err.details?.timeoutMs, 300_000)
        assert.match(err.message, /300000ms/)
        assert.match(err.message, /during executing/)
        assert.match(err.message, /gemini-4-carbon/)
        assert.match(err.message, /video_forensics or video_survey/)
        assert.doesNotMatch(err.message, /video_forensics\//)
        return true
      },
    )
  })

  it('keeps the 120s default budget for text and image modalities', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    t.after(() => t.mock.timers.reset())

    for (const modality of ['text', 'image']) {
      const started = createDeferred()
      let seenSignal
      const env = createMockEnv({
        skills: { 'quick-skill': { name: 'quick-skill', content: 'Return JSON.' } },
        onExecute: async (req) => {
          seenSignal = req.signal
          started.resolve()
          return new Promise((_resolve, reject) => {
            req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
          })
        },
      })
      const api = mountHeadlessSkill(env.ctx)
      const pending = api.run({
        skillName: 'quick-skill',
        input: `timeout check ${modality}`,
        modality,
        outputSchema: BREAKDOWN_SCHEMA,
      })
      await started.promise
      t.mock.timers.tick(119_999)
      await flushMicrotasks()
      assert.equal(seenSignal.aborted, false, `${modality} must stay alive until 120s`)
      t.mock.timers.tick(1)
      await assert.rejects(
        () => pending,
        (err) => err instanceof OmnimuxError
          && err.code === 'headless-skill-timeout'
          && err.details?.modality === modality
          && err.details?.stage === 'executing'
          && err.details?.timeoutMs === 120_000,
      )
    }
  })

  it('isolates default video media preparation from the 300s inference budget and cleans up on prep timeout', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    t.after(() => t.mock.timers.reset())

    const source = tempVideoFile(98_376_196)
    let preparedDest = ''
    const prep1Started = createDeferred()
    const prep1Done = createDeferred()
    const exec1Started = createDeferred()
    const exec1Done = createDeferred()
    let exec1Signal

    const env = createMockEnv({
      skills: { 'video-analyze': { name: 'video-analyze', content: 'Return JSON.' } },
      onExecute: async (req) => {
        exec1Signal = req.signal
        exec1Started.resolve()
        await exec1Done.promise
        return {
          mode: 'live',
          model: 'gemini-4-carbon',
          text: JSON.stringify({ hook: 'prep isolated', structure: 's', shots: [] }),
        }
      },
    })

    const api = mountHeadlessSkill(env.ctx, {
      videoProcess: {
        async execute(req) {
          preparedDest = req.dest
          writeFileSync(preparedDest, 'partial mp4')
          prep1Started.resolve()
          await prep1Done.promise
          return { mode: 'live', files: [{ path: preparedDest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }] }
        },
      },
    })

    const run = api.run({
      skillName: 'video-analyze',
      input: 'Analyze large clip',
      references: [{ type: 'video', pathOrUrl: source }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
      model: 'gemini-4-carbon',
    })
    await prep1Started.promise
    // 100s in media prep must not consume the 300s LLM execution budget.
    t.mock.timers.tick(100_000)
    await flushMicrotasks()
    prep1Done.resolve()
    await exec1Started.promise
    t.mock.timers.tick(299_999)
    await flushMicrotasks()
    assert.equal(exec1Signal.aborted, false, 'execution must keep full 300s budget after 100s prep')
    exec1Done.resolve()
    const res = await run
    assert.equal(res.data.hook, 'prep isolated')
    assert.equal(existsSync(preparedDest), false)

    // Hanging media prep must stay alive at 179_999ms, time out at 180s during preparing-media, and clean up temp file.
    let prep2Dest = ''
    let prep2Signal
    const prep2Started = createDeferred()
    const apiPrepTimeout = mountHeadlessSkill(env.ctx, {
      videoProcess: {
        async execute(req) {
          prep2Dest = req.dest
          prep2Signal = req.signal
          writeFileSync(prep2Dest, 'stalled mp4')
          prep2Started.resolve()
          return new Promise((_resolve, reject) => {
            req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
          })
        },
      },
    })
    const stalledPrep = apiPrepTimeout.run({
      skillName: 'video-analyze',
      input: 'Analyze stalled clip',
      references: [{ type: 'video', pathOrUrl: source }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
      model: 'gemini-4-carbon',
    })
    await prep2Started.promise
    t.mock.timers.tick(179_999)
    await flushMicrotasks()
    assert.equal(prep2Signal.aborted, false, 'media prep must stay alive until 180s')
    t.mock.timers.tick(1)
    await assert.rejects(
      () => stalledPrep,
      (err) => err instanceof OmnimuxError
        && err.code === 'headless-skill-timeout'
        && err.details?.stage === 'preparing-media'
        && err.details?.model === undefined
        && err.details?.timeoutMs === 180_000
        && /during preparing-media/.test(err.message)
        && !/\(model:/.test(err.message),
    )
    assert.equal(existsSync(prep2Dest), false, 'timed-out media prep must remove temporary file')
  })

  it('honors explicit request.timeoutMs as a total cap and reports repairing-schema stage timeouts, plus deps.defaultTimeoutMs', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    t.after(() => t.mock.timers.reset())

    const source = tempVideoFile(98_376_196)
    const repairStarted = createDeferred()
    let callIdx = 0
    const env = createMockEnv({
      skills: { 'video-analyze': { name: 'video-analyze', content: 'Return JSON.' } },
      onExecute: async (req) => {
        callIdx += 1
        if (callIdx === 1) {
          return { mode: 'live', model: 'gemini-4-carbon', text: 'not valid json' }
        }
        repairStarted.resolve()
        return new Promise((_resolve, reject) => {
          req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
        })
      },
    })

    const prepCapStarted = createDeferred()
    const prepCapDone = createDeferred()
    const api = mountHeadlessSkill(env.ctx, {
      videoProcess: {
        async execute(req) {
          writeFileSync(req.dest, 'prepared mp4')
          prepCapStarted.resolve()
          await prepCapDone.promise
          return { mode: 'live', files: [{ path: req.dest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }] }
        },
      },
    })

    // Explicit timeoutMs: 500ms applies across prep (200ms) + initial + repair (remaining 300ms).
    const repairRun = api.run({
      skillName: 'video-analyze',
      input: 'Repair timeout check',
      references: [{ type: 'video', pathOrUrl: source }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
      timeoutMs: 500,
    })
    await prepCapStarted.promise
    t.mock.timers.tick(200)
    await flushMicrotasks()
    prepCapDone.resolve()
    await repairStarted.promise
    t.mock.timers.tick(299)
    await flushMicrotasks()
    t.mock.timers.tick(1)
    await assert.rejects(
      () => repairRun,
      (err) => err instanceof OmnimuxError
        && err.code === 'headless-skill-timeout'
        && err.details?.stage === 'repairing-schema'
        && err.details?.model === 'gemini-4-carbon'
        && err.details?.timeoutMs === 500
        && /during repairing-schema/.test(err.message),
    )

    // Explicit deps.defaultTimeoutMs still overrides modality default.
    const prepOverrideStarted = createDeferred()
    const apiOverride = mountHeadlessSkill(env.ctx, {
      defaultTimeoutMs: 1_500,
      videoProcess: {
        async execute(req) {
          prepOverrideStarted.resolve()
          return new Promise((_resolve, reject) => {
            req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
          })
        },
      },
    })
    const overrideRun = apiOverride.run({
      skillName: 'video-analyze',
      input: 'Mount default timeout override',
      references: [{ type: 'video', pathOrUrl: source }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
    })
    await prepOverrideStarted.promise
    t.mock.timers.tick(1_500)
    await assert.rejects(
      () => overrideRun,
      (err) => err instanceof OmnimuxError
        && err.code === 'headless-skill-timeout'
        && err.details?.stage === 'preparing-media'
        && err.details?.timeoutMs === 1_500,
    )
  })

  it('fails at resolving-skill when prepTimed expires on empty refs and preserves cancellation over timeout', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    t.after(() => t.mock.timers.reset())

    // 1. skills.get ignoring abort past 180s with empty refs must NOT reset to a fresh 300s exec timer.
    const skillStarted = createDeferred()
    const skillRelease = createDeferred()
    let execCalled = false
    const slowSkillEnv = {
      provide() {},
      get(name) {
        if (name === 'skills') {
          return {
            async get() {
              skillStarted.resolve()
              await skillRelease.promise
              return { name: 'video-analyze', content: 'Return JSON.' }
            },
          }
        }
        if (name === 'textComplete') {
          return {
            async execute() {
              execCalled = true
              return { mode: 'live', model: 'gemini-4-carbon', text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }) }
            },
          }
        }
        return undefined
      },
      effect() {},
    }
    const slowSkillApi = mountHeadlessSkill(slowSkillEnv)
    const expiredSkillRun = slowSkillApi.run({
      skillName: 'video-analyze',
      input: 'Slow skill lookup',
      modality: 'video',
      model: 'gemini-4-carbon',
      outputSchema: BREAKDOWN_SCHEMA,
    })
    await skillStarted.promise
    t.mock.timers.tick(180_000)
    await flushMicrotasks()
    skillRelease.resolve()
    await assert.rejects(
      () => expiredSkillRun,
      (err) => err instanceof OmnimuxError
        && err.code === 'headless-skill-timeout'
        && err.details?.stage === 'resolving-skill'
        && err.details?.model === undefined
        && err.details?.timeoutMs === 180_000
        && /skill registration/.test(err.message),
    )
    assert.equal(execCalled, false, 'expired resolving-skill timer must not start textComplete')

    // 2. Parent abort before timeoutMs must stay headless-skill-cancelled even if downstream ignores abort past timeoutMs.
    const cancelStarted = createDeferred()
    const cancelRelease = createDeferred()
    const cancelController = new AbortController()
    const cancelEnv = createMockEnv({
      skills: { 'quick-skill': { name: 'quick-skill', content: 'Return JSON.' } },
      onExecute: async () => {
        cancelStarted.resolve()
        await cancelRelease.promise
        return { mode: 'live', model: 'gemini-4-carbon', text: JSON.stringify({ hook: 'h', structure: 's', shots: [] }) }
      },
    })
    const cancelApi = mountHeadlessSkill(cancelEnv.ctx)
    const cancelledRun = cancelApi.run({
      skillName: 'quick-skill',
      input: 'Abort race check',
      modality: 'text',
      timeoutMs: 500,
      signal: cancelController.signal,
      outputSchema: BREAKDOWN_SCHEMA,
    })
    await cancelStarted.promise
    cancelController.abort()
    t.mock.timers.tick(1_000)
    await flushMicrotasks()
    cancelRelease.resolve()
    await assert.rejects(
      () => cancelledRun,
      (err) => err instanceof OmnimuxError && err.code === 'headless-skill-cancelled',
    )
    const cancelledJob = cancelApi.listJobs().at(0)
    assert.equal(cancelledJob.status, 'cancelled')
    assert.equal(cancelledJob.errorCode, 'headless-skill-cancelled')
  })

  it('rejects unsupported video target models before local media reading or FFmpeg preparation', async () => {
    const bigVideo = tempVideoFile(10 * 1024 * 1024)
    const baseSnapshot = readBundledSnapshot().snapshot
    const unseenVideoModelId = 'video-preview-2027'
    const mutatedSnapshot = normalizePricingPayload({
      data: [{
        model_name: unseenVideoModelId,
        supported_endpoint_types: ['openai'],
        enable_groups: ['default'],
        billing_mode: 'tiered_expr',
        model_price: 0,
        model_ratio: 1,
        quota_type: 0,
        billing_expr: 'tier("base", p + c)',
        contract: {
          model_id: unseenVideoModelId,
          schemaVersion: '2.0',
          contractVersion: 'v2-fixture',
          execution_status: 'live',
          family: 'llm',
          status: 'documented',
          operation_ids: ['chat'],
          operations: [{
            id: 'chat',
            executable: true,
            inputs: [
              { slot: 'prompt', type: 'text', required: true },
              { slot: 'media', type: 'video', required: false },
            ],
            output: { type: 'text' },
          }],
        },
      }],
      usable_group: { default: 'Default' },
      group_ratio: { default: 1 },
    }).snapshot

    const createWired = ({ settingsObj, selection, piAiProviders = {} }) => {
      const events = []
      let videoProcessCalls = 0
      let httpCalls = 0
      const services = new Map([
        ['skills', { get: async () => ({ name: 'video-analyze', content: 'Return JSON.' }) }],
        ['hubEvents', { emit: (ev) => events.push(ev) }],
        ['settings', {
          get(section) {
            if (section === 'omnimux') return settingsObj
            if (section === 'llm-pi-ai') return { providers: piAiProviders }
            return {}
          },
          describe() {
            return [
              { ns: 'omnimux', value: settingsObj, user: settingsObj },
              { ns: 'llm-pi-ai', base: { providers: piAiProviders }, user: {} },
            ]
          },
        }],
        ['agentDefaultModel', { currentSelection: () => selection }],
      ])
      const ctx = {
        tools: { register: () => () => {} },
        provide: (name, value) => services.set(name, value),
        get: (name) => services.get(name),
        effect() {},
      }
      const textComplete = mountTextComplete(ctx, { text: parseTextConfig(undefined) }, {}, (err) => { throw err }, {
        resolveOfficialApiKey: async () => 'sk-test-preflight-key',
      })
      const api = mountHeadlessSkill(ctx, {
        textComplete,
        videoProcess: {
          async execute(req) {
            videoProcessCalls += 1
            writeFileSync(req.dest, Buffer.from([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]))
            return {
              mode: 'live',
              files: [{ path: req.dest, kind: 'video', meta: { preserveTimeline: true, keepAudio: true } }],
            }
          },
        },
      })
      return {
        api,
        events,
        getVideoProcessCalls: () => videoProcessCalls,
        getHttpCalls: () => httpCalls,
        bumpHttp: () => { httpCalls += 1 },
      }
    }

    const assertActionableVideoRejection = (err, expectedModel) => {
      assert.ok(err instanceof OmnimuxError)
      assert.equal(err.code, 'omnimux-invalid-request')
      assert.equal(err.details?.reason, 'model-modality-unsupported')
      assert.ok(Array.isArray(err.details?.unsupportedModalities) && err.details.unsupportedModalities.includes('video'))
      assert.equal(err.nextAction, 'omnimux_models_list')
      assert.equal(typeof err.remediation, 'string')
      assert.ok(err.message.includes(expectedModel), err.message)
      assert.match(err.message, /不会自动切换模型/)
      assert.match(err.message, /omnimux_models_list/)
      assert.match(err.message, /\bmodel\b/)
      assert.match(err.message, /toolModel/)
      assert.match(err.message, /请勿退回命令行拼帧绕行/)
      assert.equal(err.message.includes('/'), false)
      assert.equal(err.message.includes('·'), false)
      assert.ok(err.message.length <= 200, `message too long: ${err.message.length}`)
      return true
    }

    // 1. Unlisted official session model (deepseek-v4-flash) rejects before videoProcess.execute.
    const officialSession = createWired({
      settingsObj: { toolModel: 'auto' },
      selection: { provider: 'omnimux', model: 'deepseek-v4-flash' },
    })
    await assert.rejects(
      () => officialSession.api.run({
        skillName: 'video-analyze',
        input: 'Analyze huge clip',
        references: [{ type: 'video', pathOrUrl: bigVideo }],
        outputSchema: BREAKDOWN_SCHEMA,
        modality: 'video',
        snapshot: baseSnapshot,
      }),
      (err) => assertActionableVideoRejection(err, 'omnimux:deepseek-v4-flash'),
    )
    assert.equal(officialSession.getVideoProcessCalls(), 0)
    assert.equal(officialSession.getHttpCalls(), 0)
    assert.equal(
      officialSession.events.some((ev) => ev.type === HEADLESS_SKILL_EVENT_TYPE && ev.payload.stage === 'preparing-media'),
      false,
    )

    // 2. Non-omnimux anthropic-messages session model rejects before videoProcess.execute.
    const anthropicSession = createWired({
      settingsObj: { toolModel: 'auto' },
      selection: { provider: 'my-anthropic', model: 'claude-sonnet' },
      piAiProviders: {
        'my-anthropic': { api: 'anthropic-messages', baseURL: 'https://anthropic.example', apiKeyEnv: 'ANTHROPIC_KEY' },
      },
    })
    await assert.rejects(
      () => anthropicSession.api.run({
        skillName: 'video-analyze',
        input: 'Analyze huge clip',
        references: [{ type: 'video', pathOrUrl: bigVideo }],
        outputSchema: BREAKDOWN_SCHEMA,
        modality: 'video',
        snapshot: baseSnapshot,
      }),
      (err) => assertActionableVideoRejection(err, 'my-anthropic:claude-sonnet'),
    )
    assert.equal(anthropicSession.getVideoProcessCalls(), 0)
    assert.equal(
      anthropicSession.events.some((ev) => ev.type === HEADLESS_SKILL_EVENT_TYPE && ev.payload.stage === 'preparing-media'),
      false,
    )

    // 3. Explicit non-video toolModel overrides a video-capable session model and rejects before videoProcess.execute.
    const pinnedToolModel = createWired({
      settingsObj: { toolModel: 'omnimux:deepseek-v4-flash' },
      selection: { provider: 'omnimux', model: 'gemini-3.8-flash' },
    })
    await assert.rejects(
      () => pinnedToolModel.api.run({
        skillName: 'video-analyze',
        input: 'Analyze huge clip',
        references: [{ type: 'video', pathOrUrl: bigVideo }],
        outputSchema: BREAKDOWN_SCHEMA,
        modality: 'video',
        snapshot: baseSnapshot,
      }),
      (err) => assertActionableVideoRejection(err, 'omnimux:deepseek-v4-flash'),
    )
    assert.equal(pinnedToolModel.getVideoProcessCalls(), 0)
    assert.equal(
      pinnedToolModel.events.some((ev) => ev.type === HEADLESS_SKILL_EVENT_TYPE && ev.payload.stage === 'preparing-media'),
      false,
    )

    // 3b. Omitted request.snapshot reuses the single snapshot returned by preflight across execution.
    const seenSnapshots = []
    const sharedSnapshotApi = mountHeadlessSkill(
      {
        provide() {},
        get(name) {
          if (name === 'skills') return { get: async () => ({ name: 'video-analyze', content: 'Return JSON.' }) }
          return undefined
        },
        effect() {},
      },
      {
        textComplete: {
          preflight() {
            return { snapshot: mutatedSnapshot }
          },
          async execute(req) {
            seenSnapshots.push(req.snapshot)
            return {
              mode: 'live',
              model: unseenVideoModelId,
              text: JSON.stringify({ hook: 'single-snap', structure: 's', shots: [] }),
            }
          },
        },
      },
    )
    const reused = await sharedSnapshotApi.run({
      skillName: 'video-analyze',
      input: 'Check single snapshot propagation',
      references: [{ type: 'video', pathOrUrl: 'data:video/mp4;base64,AAAA' }],
      outputSchema: BREAKDOWN_SCHEMA,
      modality: 'video',
    })
    assert.equal(reused.data.hook, 'single-snap')
    assert.equal(seenSnapshots.at(0), mutatedSnapshot)

    // 4. Explicit mutated-snapshot video model overrides a text-only session model and proceeds through media prep.
    const explicitOk = createWired({
      settingsObj: { toolModel: 'auto' },
      selection: { provider: 'omnimux', model: 'deepseek-v4-flash' },
    })
    const prevFetch = globalThis.fetch
    globalThis.fetch = async () => {
      explicitOk.bumpHttp()
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ hook: 'ok', structure: 's', shots: [] }) } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    try {
      const result = await explicitOk.api.run({
        skillName: 'video-analyze',
        input: 'Analyze huge clip with explicit model',
        references: [{ type: 'video', pathOrUrl: bigVideo }],
        outputSchema: BREAKDOWN_SCHEMA,
        modality: 'video',
        model: unseenVideoModelId,
        snapshot: mutatedSnapshot,
      })
      assert.equal(result.mode, 'live')
      assert.equal(explicitOk.getVideoProcessCalls(), 1)
      assert.equal(explicitOk.getHttpCalls(), 1)
    } finally {
      globalThis.fetch = prevFetch
    }
  })
})
