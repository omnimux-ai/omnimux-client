import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { OMNIMUX_CLIENT_NAME, OMNIMUX_CLIENT_VERSION } from '../client-version.js'
import { parseGateConfig } from '../gate/config.js'
import { OmnimuxError } from './errors.js'
import { dispatchMediaCandidates } from './candidate-dispatch.js'
import { evaluateMediaCostGuard } from './cost-guard.js'
import { DIRECT_MEDIA_GENERATE_ROUTE, registerDirectMediaRoutes } from './direct-http.js'
import { executeOmnimuxMedia } from './execute.js'
import { downloadMediaFile } from './job.js'
import { mountMedia } from './mount.js'
import {
  deriveMediaIdempotencyKey,
  isAmbiguousSubmitError,
  isDefiniteNonDeliveryError,
} from './submit-safety.js'
import { flushMediaTaskLog } from './task-log.js'
import {
  createMediaTaskRecord,
  findMediaTaskByRequestKey,
  saveMediaTaskRecord,
} from './task-store.js'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+1fQAAAAASUVORK5CYII='

describe('media submit safety, wire idempotency, cost guard, and bounded downloads', () => {
  let prevDshHome
  let dshDir

  beforeEach(() => {
    prevDshHome = process.env.DSH_HOME
    dshDir = mkdtempSync(join(tmpdir(), 'omx-submit-safety-'))
    process.env.DSH_HOME = dshDir
  })

  afterEach(async () => {
    await flushMediaTaskLog()
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    if (dshDir && existsSync(dshDir)) rmSync(dshDir, { recursive: true, force: true })
  })

  it('deriveMediaIdempotencyKey is deterministic for matching payloads and sensitive to payload changes', () => {
    const k1 = deriveMediaIdempotencyKey({
      requestKey: 'req-abc',
      capability: 'image',
      model: 'gpt-image-2.5',
      operation: 'text_to_image',
      payload: { prompt: 'lamp', n: 1 },
    })
    const k2 = deriveMediaIdempotencyKey({
      requestKey: 'req-abc',
      capability: 'image',
      model: 'gpt-image-2.5',
      operation: 'text_to_image',
      payload: { n: 1, prompt: 'lamp' },
    })
    const k3 = deriveMediaIdempotencyKey({
      requestKey: 'req-abc',
      capability: 'image',
      model: 'gpt-image-2.5',
      operation: 'text_to_image',
      payload: { n: 2, prompt: 'lamp' },
    })
    assert.match(k1, /^omx_[a-f0-9]{40}$/)
    assert.equal(k1, k2)
    assert.notEqual(k1, k3)
  })

  it('distinguishes definite non-delivery from ambiguous post failures', () => {
    for (const err of [
      Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('dns miss'), { cause: { code: 'ENOTFOUND' } }),
      Object.assign(new Error('bad cert'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
      Object.assign(new Error('bad req'), { status: 422 }),
      Object.assign(new Error('quota'), { code: 'quota-exceeded', status: 402 }),
      Object.assign(new Error('no channel'), { code: 'CHANNEL_UNAVAILABLE', status: 503 }),
    ]) {
      assert.equal(isDefiniteNonDeliveryError(err), true)
      assert.equal(isAmbiguousSubmitError(err), false)
    }

    for (const err of [
      Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('Operation timed out'), { name: 'TimeoutError' }),
      Object.assign(new Error('socket hang up'), { cause: { code: 'ECONNRESET' } }),
      Object.assign(new Error('gateway timeout'), { status: 504 }),
      Object.assign(new Error('empty body'), { code: 'omnimux-invalid-response' }),
      Object.assign(new Error('OpenAI-compatible endpoint returned invalid JSON'), { code: 'INVALID_RESPONSE' }),
    ]) {
      assert.equal(isDefiniteNonDeliveryError(err), false)
      assert.equal(isAmbiguousSubmitError(err), true)
      assert.equal(isAmbiguousSubmitError(err, { submitted: true }), false)
    }
  })

  it('locks ambiguous mid-flight timeouts without candidate failover and blocks repeat requestKey submits', async () => {
    let attempts = 0
    const runtime = {
      async execute() {
        attempts += 1
        throw Object.assign(new Error('fetch failed'), {
          cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
        })
      },
    }

    await assert.rejects(
      () => executeOmnimuxMedia('image', {
        prompt: 'editorial desk lamp',
        dest: join(dshDir, 'ambiguous-out.png'),
        model: 'gpt-image-2.5',
        group: 'economy',
        allowedGroups: ['economy', 'standard'],
        strategy: 'cost_first',
        requestKey: 'case_ambig',
        runtime,
        wait: true,
        env: { OMNIMUX_API_KEY: 'sk-test' },
      }),
      (err) => err?.ambiguous === true && typeof err?.taskRef === 'string' && /^omx_[a-f0-9]{40}$/.test(err?.idempotencyKey || ''),
    )
    assert.equal(attempts, 1, 'must never fail over to candidate #2 on ambiguous POST')

    const saved = findMediaTaskByRequestKey('case_ambig')
    assert.equal(saved?.status, 'ambiguous')
    assert.match(saved?.idempotencyKey || '', /^omx_[a-f0-9]{40}$/)

    await assert.rejects(
      () => executeOmnimuxMedia('image', {
        prompt: 'editorial desk lamp',
        dest: join(dshDir, 'ambiguous-out.png'),
        model: 'gpt-image-2.5',
        group: 'economy',
        allowedGroups: ['economy', 'standard'],
        strategy: 'cost_first',
        requestKey: 'case_ambig',
        runtime,
        wait: true,
        env: { OMNIMUX_API_KEY: 'sk-test' },
      }),
      (err) => err?.code === 'omnimux-task-ambiguous',
    )
    assert.equal(attempts, 1)
  })

  it('marks malformed HTTP 200 HTML/JSON responses ambiguous and blocks repeat requestKey submits', async () => {
    let posts = 0
    await assert.rejects(
      () => executeOmnimuxMedia('image', {
        prompt: 'malformed 200',
        dest: join(dshDir, 'html-200.png'),
        model: 'gpt-image-2.5',
        group: 'economy',
        requestKey: 'case_html200',
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async () => {
          posts += 1
          return new Response('<html>gateway bad proxy</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })
        },
      }),
      (err) => err?.ambiguous === true,
    )
    assert.equal(posts, 1)
    assert.equal(findMediaTaskByRequestKey('case_html200')?.status, 'ambiguous')

    await assert.rejects(
      () => executeOmnimuxMedia('image', {
        prompt: 'malformed 200',
        dest: join(dshDir, 'html-200.png'),
        model: 'gpt-image-2.5',
        group: 'economy',
        requestKey: 'case_html200',
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async () => {
          posts += 1
          return Response.json({ data: [{ b64_json: TINY_PNG_BASE64 }] })
        },
      }),
      (err) => err?.code === 'omnimux-task-ambiguous',
    )
    assert.equal(posts, 1)
  })

  it('sends Idempotency-Key + official client version headers on official POSTs and omits client headers on BYOK', async () => {
    const seenHeaders = []
    const officialRes = await executeOmnimuxMedia('image', {
      prompt: 'minimalist mug',
      dest: join(dshDir, 'official-ok.png'),
      model: 'gpt-image-2.5',
      group: 'economy',
      requestKey: 'case_official',
      env: { OMNIMUX_API_KEY: 'sk-test' },
      fetcher: async (_url, init) => {
        seenHeaders.push(new Headers(init?.headers))
        return Response.json({ data: [{ b64_json: TINY_PNG_BASE64 }] })
      },
    })
    assert.equal(officialRes.mode, 'live')
    assert.equal(seenHeaders.length, 1)
    assert.match(seenHeaders[0].get('idempotency-key') || '', /^omx_[a-f0-9]{40}$/)
    assert.equal(seenHeaders[0].get('x-omnimux-client'), OMNIMUX_CLIENT_NAME)
    assert.equal(seenHeaders[0].get('x-omnimux-client-version'), OMNIMUX_CLIENT_VERSION)

    const byokHeaders = []
    const byokRes = await executeOmnimuxMedia('image', {
      prompt: 'external sneaker',
      dest: join(dshDir, 'byok-ok.png'),
      provider: 'byok',
      model: 'custom-image',
      requestKey: 'case_byok',
      media: {
        defaultProvider: 'byok',
        providers: {
          byok: {
            protocol: 'openai-media',
            baseUrl: 'https://third-party.example.invalid/v1',
            apiKeyEnv: 'EXT_KEY',
            models: { image: 'custom-image' },
          },
        },
      },
      env: { EXT_KEY: 'ext-token' },
      fetcher: async (_url, init) => {
        byokHeaders.push(new Headers(init?.headers))
        return Response.json({ data: [{ b64_json: TINY_PNG_BASE64 }] })
      },
    })
    assert.equal(byokRes.mode, 'live')
    assert.equal(byokHeaders.length, 1)
    assert.match(byokHeaders[0].get('idempotency-key') || '', /^omx_[a-f0-9]{40}$/)
    assert.equal(byokHeaders[0].get('x-omnimux-client'), null)
    assert.equal(byokHeaders[0].get('x-omnimux-client-version'), null)
  })

  it('supports dry_run without credentials/network/ledger and blocks over-budget submissions via max_points', async () => {
    let fetchCount = 0
    const fetcher = async () => {
      fetchCount += 1
      throw new Error('network must not be touched')
    }

    // dry_run works without OMNIMUX_API_KEY and skips disk ledger writes (uses nano-banana-2-1 with published pointsEstimate)
    const dry = await executeOmnimuxMedia('image', {
      prompt: 'product flatlay',
      dest: join(dshDir, 'dry.png'),
      model: 'nano-banana-2-1',
      group: 'default',
      dryRun: true,
      maxPoints: 0.001,
      fetcher,
      env: {},
    })
    assert.equal(dry.mode, 'dry_run')
    assert.equal(dry.charged, false)
    assert.equal(dry.quote.priceStatus, 'quoted')
    assert.ok(dry.quote.pointsEstimate > 0)
    assert.equal(dry.withinBudget, false)
    assert.equal(fetchCount, 0)
    assert.equal(existsSync(join(dshDir, 'omnimux', 'media-tasks')), false)

    await assert.rejects(
      () => executeOmnimuxMedia('image', {
        prompt: 'product flatlay',
        dest: join(dshDir, 'over-budget.png'),
        model: 'nano-banana-2-1',
        group: 'default',
        maxPoints: 0.001,
        fetcher,
        env: { OMNIMUX_API_KEY: 'sk-test' },
      }),
      (err) => err?.code === 'omnimux-budget-exceeded',
    )
    assert.equal(fetchCount, 0)

    // Expression-priced line (gpt-image-2.5@economy -> priceStatus='unknown') fails closed under max_points unless allowUnknownCost=true
    await assert.rejects(
      () => executeOmnimuxMedia('image', {
        prompt: 'product flatlay',
        dest: join(dshDir, 'unknown-budget.png'),
        model: 'gpt-image-2.5',
        group: 'economy',
        maxPoints: 10,
        fetcher,
        env: { OMNIMUX_API_KEY: 'sk-test' },
      }),
      (err) => err?.code === 'omnimux-budget-unknown',
    )
    assert.equal(fetchCount, 0)

    const registeredTools = new Map()
    mountMedia(
      { tools: { register: (t) => registeredTools.set(t.name, t) } },
      {
        kind: 'image',
        execute: executeOmnimuxMedia.bind(null, 'image'),
        media: { defaultProvider: 'omnimux', providers: { omnimux: { protocol: 'openai-media', baseUrl: 'https://api.omnimux.ai/v1', apiKeyEnv: 'OMNIMUX_API_KEY' } } },
        gate: parseGateConfig({}),
        jsonOut: {},
      },
    )
    const imageTool = registeredTools.get('omnimux_image_submit')
    assert.ok(imageTool?.parameters?.properties?.dry_run)
    assert.ok(imageTool?.parameters?.properties?.max_points)
    const toolDry = await imageTool.execute({
      prompt: 'tool dry check',
      dest: join(dshDir, 'tool-dry.png'),
      model: 'nano-banana-2-1',
      group: 'default',
      dry_run: true,
    })
    assert.equal(toolDry.mode, 'dry_run')
    assert.equal(toolDry.charged, false)
    assert.equal(toolDry.quote.priceStatus, 'quoted')
    assert.equal(readdirSync(dshDir).length, 0)
  })

  it('direct-http returns 409 omnimux-task-ambiguous when ledger record is ambiguous', async () => {
    const storageDir = join(dshDir, 'media-tasks')
    const rec = createMediaTaskRecord({
      capability: 'image',
      model: 'gpt-image-2.5',
      providerId: 'omnimux',
      protocol: 'openai-media',
      baseUrl: 'https://api.omnimux.ai/v1',
      wireModel: 'gpt-image-2.5',
      taskPath: 'images/generations',
      requestKey: 'case_direct',
      idempotencyKey: 'omx_0000000000000000000000000000000000000001',
    })
    rec.status = 'ambiguous'
    saveMediaTaskRecord(rec, { storageDir })

    let route = null
    registerDirectMediaRoutes(
      { register: (def) => { route = def; return () => {} } },
      {
        storageDir,
        getConnection: () => ({ requestRejection: () => undefined }),
        executeImage: async () => { throw new Error('must not re-execute ambiguous task') },
      },
    )

    const body = JSON.stringify({ kind: 'image', model: 'gpt-image-2.5', requestKey: 'case_direct', taskRef: rec.taskRef })
    const req = Readable.from([Buffer.from(body, 'utf8')])
    req.method = 'POST'
    req.url = DIRECT_MEDIA_GENERATE_ROUTE

    const res = {
      status: 0,
      headers: null,
      body: '',
      writeHead(status, headers) { this.status = status; this.headers = headers },
      end(text) { this.body = text },
    }
    await route.handler(req, res)
    assert.equal(res.status, 409)
    const payload = JSON.parse(res.body)
    assert.equal(payload.code, 'omnimux-task-ambiguous')
    assert.equal(payload.ambiguous, true)
    assert.equal(payload.recoverable, false)
  })

  it('downloadMediaFile aborts oversized stream immediately without retrying', async () => {
    let calls = 0
    await assert.rejects(
      () => downloadMediaFile({
        dest: join(dshDir, 'too-big.png'),
        url: 'https://cdn.omnimux.ai/test-big.png',
        capability: 'image',
        maxBytes: 16,
        fetcher: async () => {
          calls += 1
          return new Response(new Uint8Array(64), {
            status: 200,
            headers: { 'content-type': 'image/png', 'content-length': '64' },
          })
        },
        sleep: async () => {},
      }),
      (err) => err?.code === 'omnimux-download-too-large',
    )
    assert.equal(calls, 1)
  })

  it('skips BYOK credential resolution on dry_run and preserves unknown when snapshot omits group_ratio', async () => {
    let credResolves = 0
    const byokDry = await executeOmnimuxMedia('image', {
      prompt: 'byok preview',
      dest: join(dshDir, 'byok-dry.png'),
      dryRun: true,
      model: 'custom-img',
      runtimeSettings: {
        scenarioBindings: { image: { channel: 'byok', provider: 'custom' } },
        byokProviders: [{
          provider: 'custom',
          endpoint: 'https://third-party.example.invalid/v1',
          models: { image: 'custom-img' },
          capabilities: ['image'],
        }],
      },
      media: {
        defaultProvider: 'omnimux',
        providers: {
          omnimux: { protocol: 'openai-media', baseUrl: 'https://api.omnimux.ai/v1', apiKeyEnv: 'OMNIMUX_API_KEY' },
          custom: { protocol: 'openai-media', baseUrl: 'https://third-party.example.invalid/v1', apiKeyEnv: 'EXT_CRED' },
        },
      },
      credentials: {
        async resolve() {
          credResolves += 1
          return undefined
        },
      },
    })
    assert.equal(byokDry.mode, 'dry_run')
    assert.equal(byokDry.charged, false)
    assert.equal(byokDry.quote.priceStatus, 'byok')
    assert.equal(credResolves, 0)

    const missingRatioQuote = evaluateMediaCostGuard({
      capability: 'image',
      route: { providerId: 'omnimux', modelId: 'unpriced-model', group: 'no-ratio', candidates: ['unpriced-model@no-ratio'] },
      guardPlan: { byok: false },
      input: {},
      snapshot: {
        groups: { ratio: {} },
        models: [
          {
            id: 'unpriced-model',
            billing: { quotaType: 1, modelPrice: 0.05 },
          },
        ],
      },
    })
    assert.equal(missingRatioQuote.priceStatus, 'unknown')
    assert.equal(missingRatioQuote.pointsEstimate, null)
  })

  it('re-checks max_points on failover candidate #2 and rejects with omnimux-budget-exceeded before calling runtime', async () => {
    let attempts = 0
    const seenGroups = []
    const runtime = {
      async execute(req) {
        attempts += 1
        seenGroups.push(req?.group)
        throw Object.assign(new Error('channel down'), { code: 'CHANNEL_UNAVAILABLE', model: req?.modelId })
      },
    }
    const rec = createMediaTaskRecord({
      capability: 'image',
      model: 'dual-img',
      providerId: 'omnimux',
      protocol: 'openai-media',
      baseUrl: 'https://api.omnimux.ai/v1',
      wireModel: 'dual-img',
      taskPath: 'images/generations',
      requestKey: 'case_failover_budget',
      idempotencyKey: 'omx_0000000000000000000000000000000000000003',
    })
    saveMediaTaskRecord(rec)

    await assert.rejects(
      () => dispatchMediaCandidates({
        capability: 'image',
        route: {
          providerId: 'omnimux',
          modelId: 'dual-img',
          group: 'cheap',
          candidates: ['dual-img@cheap', 'dual-img@expensive'],
        },
        input: { runtime, prompt: 'budgeted failover' },
        auth: { apiKey: 'sk-test' },
        pendingTaskRecord: rec,
        requestKey: 'case_failover_budget',
        guardPlan: { operationId: 'text_to_image', byok: false },
        guardRequest: null,
        finalInput: { prompt: 'budgeted failover' },
        taskPath: 'images/generations',
        gatewayProtocol: 'openai',
        managedVideo: false,
        isByok: false,
        runtimeContractIndex: { index: new Map() },
        seam: null,
        deferVisualPrompt: false,
        wait: true,
        promptRequired: false,
        enrichFailure: (err) => err,
        maxPoints: 10,
        allowUnknownCost: false,
        snapshot: {
          groups: { ratio: { cheap: 1, expensive: 10 } },
          models: [{ id: 'dual-img', billing: { quotaType: 1, modelPrice: 0.2 } }],
        },
      }),
      (err) => err?.code === 'omnimux-budget-exceeded',
    )
    assert.equal(attempts, 1)
    assert.deepEqual(seenGroups, [undefined])
  })

  it('direct-http returns 409 omnimux-task-ambiguous when concurrent execute throws omnimux-task-ambiguous without downgrading submitting record', async () => {
    const storageDir = join(dshDir, 'media-tasks-concurrent')
    const rec = createMediaTaskRecord({
      capability: 'image',
      model: 'gpt-image-2.5',
      providerId: 'omnimux',
      protocol: 'openai-media',
      baseUrl: 'https://api.omnimux.ai/v1',
      wireModel: 'gpt-image-2.5',
      taskPath: 'images/generations',
      requestKey: 'case_conc',
    })
    saveMediaTaskRecord(rec, { storageDir })

    let route = null
    registerDirectMediaRoutes(
      { register: (def) => { route = def; return () => {} } },
      {
        storageDir,
        getConnection: () => ({ requestRejection: () => undefined }),
        executeImage: async () => {
          throw new OmnimuxError('omnimux-task-ambiguous', 'locked by concurrent task', {
            details: { taskRef: rec.taskRef, requestKey: 'case_conc', idempotencyKey: 'omx_0000000000000000000000000000000000000002' },
          })
        },
      },
    )

    const body = JSON.stringify({ kind: 'image', model: 'gpt-image-2.5', prompt: 'concurrent run', requestKey: 'case_conc' })
    const req = Readable.from([Buffer.from(body, 'utf8')])
    req.method = 'POST'
    req.url = DIRECT_MEDIA_GENERATE_ROUTE

    const res = {
      status: 0,
      headers: null,
      body: '',
      writeHead(status, headers) { this.status = status; this.headers = headers },
      end(text) { this.body = text },
    }
    await route.handler(req, res)
    assert.equal(res.status, 409)
    const payload = JSON.parse(res.body)
    assert.equal(payload.code, 'omnimux-task-ambiguous')
    assert.equal(payload.ambiguous, true)
    assert.equal(payload.recoverable, false)
  })
})
