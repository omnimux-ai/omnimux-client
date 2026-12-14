import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createProtocolRuntime, dispatchMediaCandidates } from './candidate-dispatch.js'
import { splitRoutingCandidate } from './collect.js'
import { computeGenerationSourceVersion, GENERATION_MAPPING_SOURCE_PATHS } from './generation-mapping.js'
import { flushMediaTaskLog } from './task-log.js'
import { createMediaTaskRecord, getMediaTaskRecord, saveMediaTaskRecord } from './task-store.js'

describe('media collect & candidate-dispatch unit helpers', () => {
  let prevDshHome
  let dshDir

  beforeEach(() => {
    prevDshHome = process.env.DSH_HOME
    dshDir = mkdtempSync(join(tmpdir(), 'omx-candidate-dispatch-'))
    process.env.DSH_HOME = dshDir
  })

  afterEach(async () => {
    await flushMediaTaskLog()
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    if (dshDir && existsSync(dshDir)) rmSync(dshDir, { recursive: true, force: true })
  })

  it('splitRoutingCandidate preserves literal candidate model@group spelling', () => {
    assert.deepEqual(splitRoutingCandidate('seedance-2-5'), { modelId: 'seedance-2-5', group: null })
    assert.deepEqual(splitRoutingCandidate('seedance-2-5@vip'), { modelId: 'seedance-2-5', group: 'vip' })
    assert.deepEqual(splitRoutingCandidate(''), { modelId: '', group: null })
    assert.deepEqual(splitRoutingCandidate('@vip'), { modelId: '@vip', group: null })
    assert.deepEqual(splitRoutingCandidate(null), { modelId: '', group: null })
  })

  it('createProtocolRuntime throws unknown-protocol for unsupported protocols', () => {
    assert.throws(
      () => createProtocolRuntime({ protocol: 'unsupported-proto' }),
      (err) => err?.code === 'unknown-protocol',
    )
  })

  it('dispatchMediaCandidates fails over on pre-submit CHANNEL_UNAVAILABLE, stops after onSubmitted, and fails fast on quota-exceeded', async () => {
    const pendingTaskRecord = createMediaTaskRecord({
      capability: 'image',
      model: 'test-image',
      providerId: 'byok',
      protocol: 'openai-media',
      baseUrl: 'https://example.invalid/v1',
      wireModel: 'test-image',
      taskPath: '/v1/images/generations',
      requestKey: '',
    })
    saveMediaTaskRecord(pendingTaskRecord)

    const attempts = []
    const baseArgs = {
      capability: 'image',
      route: {
        capability: 'image',
        providerId: 'byok',
        protocol: 'openai-media',
        baseUrl: 'https://example.invalid/v1',
        modelId: 'test-image',
        group: 'primary',
        apiKeyEnv: 'TEST_KEY',
        candidates: ['test-image@primary', 'test-image@backup'],
      },
      auth: { apiKey: 'test-token' },
      pendingTaskRecord,
      requestKey: '',
      guardPlan: { byok: true, modelId: 'test-image' },
      guardRequest: null,
      finalInput: { prompt: 'draw' },
      taskPath: '/v1/images/generations',
      gatewayProtocol: undefined,
      managedVideo: false,
      isByok: true,
      runtimeContractIndex: { index: new Map() },
      seam: 'imageGenerate',
      deferVisualPrompt: false,
      wait: true,
      promptRequired: false,
      enrichFailure: (err) => err,
    }

    const retried = await dispatchMediaCandidates({
      ...baseArgs,
      input: {
        runtime: {
          async execute(req) {
            attempts.push(req.input.model)
            if (attempts.length === 1) {
              const err = new Error('channel unavailable')
              err.code = 'CHANNEL_UNAVAILABLE'
              throw err
            }
            return { taskId: 'up-2', outputs: [{ type: 'image', url: 'https://example.invalid/out.png' }] }
          },
        },
      },
    })
    assert.deepEqual(attempts, ['test-image', 'test-image'])
    assert.equal(retried.acceptedRoute.group, 'backup')

    let execCount = 0
    await assert.rejects(
      () => dispatchMediaCandidates({
        ...baseArgs,
        input: {
          runtime: {
            async execute(req) {
              execCount += 1
              req.metadata.onSubmitted('up-accepted')
              const err = new Error('late failure')
              err.code = 'CHANNEL_UNAVAILABLE'
              throw err
            },
          },
        },
      }),
      (err) => err?.code === 'CHANNEL_UNAVAILABLE',
    )
    assert.equal(execCount, 1)
    assert.equal(getMediaTaskRecord(pendingTaskRecord.taskRef)?.upstreamTaskId, 'up-accepted')

    let quotaCount = 0
    await assert.rejects(
      () => dispatchMediaCandidates({
        ...baseArgs,
        input: {
          runtime: {
            async execute() {
              quotaCount += 1
              throw new Error('quota exhausted')
            },
          },
        },
      }),
      (err) => err?.code === 'quota-exceeded',
    )
    assert.equal(quotaCount, 1)
  })

  it('GENERATION_MAPPING_SOURCE_PATHS includes split collect and candidate-dispatch modules in sourceVersion hash', () => {
    assert.ok(GENERATION_MAPPING_SOURCE_PATHS.includes('media/collect.js'))
    assert.ok(GENERATION_MAPPING_SOURCE_PATHS.includes('media/candidate-dispatch.js'))

    const scratch = mkdtempSync(join(tmpdir(), 'omx-mapping-split-'))
    try {
      cpSync(fileURLToPath(new URL('../', import.meta.url)), `${scratch}/src`, { recursive: true })
      cpSync(fileURLToPath(new URL('../../lib/', import.meta.url)), `${scratch}/lib`, { recursive: true })
      const scratchSrcUrl = pathToFileURL(`${scratch}/src/`)
      const initial = computeGenerationSourceVersion(scratchSrcUrl)
      assert.match(initial, /^[a-f0-9]{64}$/)
      assert.equal(initial, computeGenerationSourceVersion())

      for (const relPath of ['media/collect.js', 'media/candidate-dispatch.js']) {
        const file = `${scratch}/src/${relPath}`
        const bytes = readFileSync(file)
        try {
          writeFileSync(file, Buffer.concat([bytes, Buffer.from('\n// identity probe\n')]))
          assert.notEqual(computeGenerationSourceVersion(scratchSrcUrl), initial, relPath)
        } finally {
          writeFileSync(file, bytes)
        }
        assert.equal(computeGenerationSourceVersion(scratchSrcUrl), initial, relPath)
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
