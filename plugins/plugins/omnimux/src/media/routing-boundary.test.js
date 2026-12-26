import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { resetCurrentSnapshotResolver, setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { resolveChannelPlan } from '../catalog/serving/channel-groups.js'
import { parseTextConfig, resolveTextRoute } from '../text/catalog.js'
import { executeOmnimuxText } from '../text/execute.js'
import { registerDirectMediaRoutes } from './direct-http.js'
import { executeOmnimuxMedia } from './execute.js'
import { resolveExecutionPlan } from './execution-plan.js'
import { mountMedia } from './mount.js'
import { parseMediaConfig, resolveMediaRoute } from './route.js'

// Public routing and execution seams only; injected transports never contact a service.
describe('routing request boundaries', () => {
  it('rejects conflicting inline and field groups while accepting aliases of the same line', () => {
    const media = parseMediaConfig()
    const text = parseTextConfig()
    assert.throws(() => resolveMediaRoute('video', { model: 'seedance-2-0@cheap', group: 'standard' }, media, {}), { code: 'unknown-group' })
    // #3516：claude 的文本渠道分组已随渠道停用退场；文本路由用现役 gemini-3.8-flash 分组验证冲突。
    assert.throws(() => resolveTextRoute({ model: 'gemini-3.8-flash@standard', group: 'unknown-text-line' }, text, {}), { code: 'unknown-group' })
    assert.deepEqual(resolveMediaRoute('video', { model: 'seedance-2-0@standard', group: 'default' }, media, {}).candidates, ['seedance-2-0@default'])
    assert.deepEqual(resolveMediaRoute('image', {
      model: 'gpt-image-2.5@economy', group: 'gpt-image-2.5-economy',
    }, media, {}).candidates, ['gpt-image-2.5@gpt-image-2.5-economy'])
    assert.throws(() => resolveMediaRoute('video', {
      model: 'seedance-2-5@seedance-2-5-480p', group: 'seedance-2-5-720p',
    }, media, {}), { code: 'unknown-group' })
    assert.throws(() => resolveMediaRoute('video', { model: 'minimax-h3@turbo', group: 'default' }, media, {}), { code: 'unknown-group' })
    assert.deepEqual(resolveTextRoute({ model: 'gemini-3.8-flash@standard', group: 'STANDARD' }, text, {}).candidates, ['gemini-3.8-flash@default'])
  })

  it('rejects disabled, unknown, excluded and malformed pools without widening channel plans', () => {
    const cases = [
      { model: 'seedance-2-5', options: { group: 'pro' }, unresolved: ['pro'] },
      { model: 'seedance-2-0-fast', options: { group: 'preferred' }, unresolved: ['preferred'] },
      { model: 'seedance-2-0', options: { group: 'unknown-line' }, unresolved: ['unknown-line'] },
      { model: 'seedance-2-0', options: { group: 'pro', allowedGroups: ['cheap'] }, unresolved: ['pro'] },
      { model: 'seedance-2-0', options: { allowedGroups: [' '] }, unresolved: [' '] },
      { model: 'seedance-2-0', options: { allowedGroups: ['cheap', null] }, unresolved: ['cheap'] },
      { model: 'seedance-2-0', options: { allowedGroups: 'cheap' }, unresolved: [] },
      { model: 'grok-imagine-image-2', options: { group: 'standard' }, unresolved: ['standard'] },
      { model: 'grok-imagine-image-2', options: { strategy: 'auto' }, unresolved: [] },
    ]
    for (const entry of cases) {
      assert.deepEqual(resolveChannelPlan(entry.model, entry.options), { candidates: [], unresolvedGroups: entry.unresolved }, entry.model)
    }
    assert.deepEqual(resolveChannelPlan('seedance-2-0', { allowedGroups: [] }).candidates, resolveChannelPlan('seedance-2-0').candidates)
  })

  it('locks a single explicit line and preserves allowed strategy, wire models and verified BYOK', () => {
    const media = parseMediaConfig()
    const text = parseTextConfig()
    const line480p = 'seedance-2-5-480p'
    const line720p = 'seedance-2-5-720p'
    assert.deepEqual(resolveMediaRoute('video', { model: 'seedance-2-5', group: line480p, strategy: 'stability_first' }, media, {}).candidates, ['seedance-2-5@seedance-2-5-480p'])
    assert.deepEqual(resolveTextRoute({ model: 'gemini-3.8-flash', group: 'standard', strategy: 'cost_first' }, text, {}).candidates, ['gemini-3.8-flash@default'])
    const allowedGroups = [line480p, line720p]
    assert.deepEqual(resolveChannelPlan('seedance-2-5', { group: line480p, allowedGroups, strategy: 'cost_first' }).candidates, ['seedance-2-5@seedance-2-5-480p', 'seedance-2-5@seedance-2-5-720p'])
    assert.deepEqual(resolveChannelPlan('seedance-2-5', { group: line720p, allowedGroups, strategy: 'cost_first' }).candidates, ['seedance-2-5@seedance-2-5-720p', 'seedance-2-5@seedance-2-5-480p'])
    assert.deepEqual(resolveChannelPlan('seedance-2-0', { group: 'BYOK-FAL', runtimeSettings: { runtimeKeyVerified: true, runtimeMediaProvider: 'fal', runtimeMediaVideo: true } }).candidates, ['seedance-2-0@byok-fal'])
  })

  it('rejects unsafe media requests before HTTP, credentials or output writes', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-routing-boundary-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const dest = join(dir, 'rejected.bin')
    let fetchCalls = 0
    let credentialCalls = 0
    const cases = [
      { capability: 'video', model: 'seedance-2-0@cheap', group: 'standard' },
      { capability: 'video', model: 'minimax-h3@turbo', group: 'standard' },
      { capability: 'video', model: 'seedance-2-5', group: 'pro' },
      { capability: 'video', model: 'seedance-2-5', group: '480p' },
      { capability: 'video', model: 'seedance-2-5', group: '720p' },
      { capability: 'video', model: 'seedance-2-5', group: 'desktop-480p' },
      { capability: 'video', model: 'seedance-2-5', group: 'desktop-720p' },
      { capability: 'image', model: 'gpt-image-2.5', group: 'nanobanana-economy' },
      { capability: 'video', model: 'seedance-2-0-fast', group: 'preferred' },
      { capability: 'video', model: 'seedance-2-0', group: 'unknown-line' },
      { capability: 'video', model: 'seedance-2-0', group: 'pro', allowedGroups: ['cheap'] },
      { capability: 'video', model: 'seedance-2-0', allowedGroups: [' '] },
      { capability: 'video', model: 'seedance-2-0', allowedGroups: ['cheap', null] },
      { capability: 'video', model: 'seedance-2-0', allowedGroups: 'cheap' },
      { capability: 'image', model: 'grok-imagine-image-2', allowedGroups: ['standard'] },
      { capability: 'image', model: 'grok-imagine-image-2', strategy: 'auto' },
      { capability: 'image', model: 'gpt-image-2.5-flare', group: 'pro' },
    ]
    for (const entry of cases) {
      await assert.rejects(() => executeOmnimuxMedia(entry.capability, {
        prompt: 'synthetic routing rejection', dest, wait: false,
        model: entry.model, group: entry.group, allowedGroups: entry.allowedGroups, strategy: entry.strategy,
        env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
        credentials: { resolve: async () => { credentialCalls += 1; throw new Error('credentials must not be read') } },
        fetcher: async () => { fetchCalls += 1; throw new Error('HTTP must not be called') },
      }), { code: entry.allowedGroups !== undefined
        && (!Array.isArray(entry.allowedGroups) || entry.allowedGroups.some((item) => typeof item !== 'string' || !item.trim()))
        ? 'omnimux-invalid-request' : 'unknown-group' }, entry.model)
      assert.equal(fetchCalls, 0, entry.model)
      assert.equal(credentialCalls, 0, entry.model)
      assert.equal(existsSync(dest), false, entry.model)
    }
  })

  it('rejects unsafe text routing before HTTP or the session stream', async () => {
    let fetchCalls = 0
    let streamCalls = 0
    // 2026-10-21 #3527：chat 白名单只剩 gemini-3.8-flash；claude/grok 等未上架型号
    // 在任何分组解析之前就以 unknown-model 拒绝，现役型号的非法分组仍走 unknown-group。
    const cases = [
      [{ model: 'gemini-3.8-flash@claude-plus' }, 'unknown-group'],
      [{ model: 'gemini-3.8-flash', group: 'claude-plus' }, 'unknown-group'],
      [{ model: 'gemini-3.8-flash', group: 'unknown-line' }, 'unknown-group'],
      [{ model: 'gemini-3.8-flash', group: 'cheap' }, 'unknown-group'],
      [{ model: 'gemini-3.8-flash', group: 'standard', allowedGroups: ['claude-plus'] }, 'unknown-group'],
      [{ model: 'gemini-3.8-flash', allowedGroups: [' '] }, 'omnimux-invalid-request'],
      [{ model: 'gemini-3.8-flash', allowedGroups: ['standard', null] }, 'omnimux-invalid-request'],
      [{ model: 'gemini-3.8-flash', allowedGroups: 'standard' }, 'omnimux-invalid-request'],
      [{ model: 'claude-opus-4-6', allowedGroups: ['standard'] }, 'unknown-model'],
      [{ model: 'grok-4.6', strategy: 'auto' }, 'unknown-model'],
    ]
    for (const [entry, code] of cases) {
      await assert.rejects(() => executeOmnimuxText({
        prompt: 'synthetic routing rejection',
        model: entry.model, group: entry.group, allowedGroups: entry.allowedGroups, strategy: entry.strategy,
        env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
        fetcher: async () => { fetchCalls += 1; throw new Error('HTTP must not be called') },
        llm: { stream: async function* () { streamCalls += 1; throw new Error('stream must not be called') } },
      }), { code }, `${entry.model} ${entry.group ?? ''}`)
      assert.equal(fetchCalls, 0, entry.model)
      assert.equal(streamCalls, 0, entry.model)
    }
  })

  it('reuses a single gateway snapshot across media execution-plan, execute, mount, and direct-http', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-media-snapshot-'))
    const previousDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    t.after(() => {
      resetCurrentSnapshotResolver()
      if (previousDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousDshHome
      rmSync(dir, { recursive: true, force: true })
    })
    const dynamicGroup = 'img-vip-2026'
    const base = readBundledSnapshot().snapshot
    const stale = structuredClone(base)
    stale.generatedAt = '2026-12-26T00:00:00.000Z'
    const fresh = structuredClone(base)
    fresh.generatedAt = '2026-12-26T03:00:00.000Z'
    fresh.groups.ratio = { ...fresh.groups.ratio, 'img-vip-2026': 1.3 }
    fresh.groups.usable = { ...fresh.groups.usable, 'img-vip-2026': 'Dynamic Image VIP' }
    const imgModel = fresh.models.find((row) => row.id === 'gpt-image-2.5')
    assert.ok(imgModel)
    imgModel.enableGroups = [...new Set([...(imgModel.enableGroups ?? []), dynamicGroup])]
    imgModel.groupOrder = [...new Set([...(imgModel.groupOrder ?? []), dynamicGroup])]

    const media = parseMediaConfig()
    const dest = join(dir, 'out.png')

    // 1. executeOmnimuxMedia reads live snapshot once even when resolver flips on call #2+
    let resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      const snapshot = resolverCalls === 1 ? fresh : stale
      return { snapshot, source: 'remote', digest: snapshot === fresh ? 'fresh' : 'stale' }
    })
    const directRes = await executeOmnimuxMedia('image', {
      prompt: 'test media snapshot',
      model: `gpt-image-2.5@${dynamicGroup}`,
      operation: 'text_to_image',
      dest,
      dryRun: true,
      media,
      env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
    })
    assert.equal(directRes.mode, 'dry_run')
    assert.equal(directRes.group, dynamicGroup)
    assert.equal(resolverCalls, 1)

    // 2. mountMedia api.execute -> executeOmnimuxMedia shares the single captured snapshot view
    resolverCalls = 0
    const provided = {}
    mountMedia({
      tools: { register() {} },
      provide(name, api) { if (name === 'imageGenerate') provided.imageGenerate = api },
    }, {
      kind: 'image',
      execute: (req) => executeOmnimuxMedia('image', req),
      media,
      jsonOut: {},
    })
    const mountedRes = await provided.imageGenerate.execute({
      prompt: 'test mounted snapshot',
      model: `gpt-image-2.5@${dynamicGroup}`,
      operation: 'text_to_image',
      dest,
      dryRun: true,
    })
    assert.equal(mountedRes.mode, 'dry_run')
    assert.equal(mountedRes.group, dynamicGroup)
    assert.equal(resolverCalls, 1)

    // 3. direct-http -> executeOmnimuxMedia shares the single captured snapshot view
    resolverCalls = 0
    let registeredRoute
    registerDirectMediaRoutes({ register(spec) { registeredRoute = spec; return () => {} } }, {
      media,
      outputDir: dir,
      executeImage: (req) => executeOmnimuxMedia('image', { ...req, dryRun: true }),
    })
    assert.ok(registeredRoute)
    let statusCode = 0
    let responseBody = ''
    const mockRes = {
      writeHead(code) { statusCode = code },
      end(chunk) { responseBody = String(chunk ?? '') },
    }
    const mockReq = Object.assign(Readable.from([JSON.stringify({
      kind: 'image',
      prompt: 'test http snapshot',
      model: `gpt-image-2.5@${dynamicGroup}`,
      operation: 'text_to_image',
    })]), { method: 'POST', headers: { 'content-type': 'application/json' } })
    await registeredRoute.handler(mockReq, mockRes, {})
    assert.equal(statusCode, 200, responseBody)
    assert.equal(resolverCalls, 1)

    // 4. Explicit snapshot overrides stale global resolver with zero global reads and keeps finalReq clean
    resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      return { snapshot: stale, source: 'remote', digest: 'stale' }
    })
    const plan = resolveExecutionPlan({
      kind: 'image',
      req: { model: `gpt-image-2.5@${dynamicGroup}`, operation: 'text_to_image' },
      media,
      snapshot: fresh,
    })
    assert.equal(plan.snapshot, fresh)
    assert.equal(Object.hasOwn(plan.finalReq, 'snapshot'), false)
    assert.equal(Object.hasOwn(plan.finalReq, 'catalogView'), false)
    const explicitRes = await executeOmnimuxMedia('image', {
      prompt: 'test explicit media snapshot',
      model: `gpt-image-2.5@${dynamicGroup}`,
      operation: 'text_to_image',
      dest,
      dryRun: true,
      media,
      snapshot: fresh,
      env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
    })
    assert.equal(explicitRes.mode, 'dry_run')
    assert.equal(explicitRes.group, dynamicGroup)
    assert.equal(resolverCalls, 0)

    // 5. Unknown media group still fails closed with unknown-group
    await assert.rejects(() => executeOmnimuxMedia('image', {
      prompt: 'reject unknown group',
      model: 'gpt-image-2.5@totally-unknown-media-group',
      operation: 'text_to_image',
      dest,
      dryRun: true,
      media,
      snapshot: fresh,
      env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
    }), { code: 'unknown-group' })

    // 6. snapshot: null falls back safely instead of throwing TypeError (including source: 'none')
    resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      return { snapshot: fresh, source: 'remote', digest: 'fresh' }
    })
    const nullPlan = resolveExecutionPlan({
      kind: 'image',
      req: { model: 'gpt-image-2.5', snapshot: null },
      media,
    })
    assert.equal(nullPlan.snapshot, fresh)
    const nullMediaRes = await executeOmnimuxMedia('image', {
      prompt: 'null snapshot',
      model: 'gpt-image-2.5',
      operation: 'text_to_image',
      dest,
      dryRun: true,
      media,
      snapshot: null,
      env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
    })
    assert.equal(nullMediaRes.mode, 'dry_run')
    setCurrentSnapshotResolver(() => ({ snapshot: undefined, source: 'none', digest: null }))
    const nonePlan = resolveExecutionPlan({
      kind: 'image',
      req: { model: 'gpt-image-2.5', snapshot: null },
      media,
    })
    assert.equal(nonePlan.snapshot, undefined)

    // 7. Bare media model (no @group, no provider) reads snapshot once, or zero times when explicit
    resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      return { snapshot: fresh, source: 'remote', digest: 'fresh' }
    })
    resolveExecutionPlan({ kind: 'image', req: { model: 'gpt-image-2.5', operation: 'text_to_image' }, media })
    assert.equal(resolverCalls, 1)
    resolverCalls = 0
    resolveExecutionPlan({ kind: 'image', req: { model: 'gpt-image-2.5', operation: 'text_to_image' }, media, snapshot: fresh })
    assert.equal(resolverCalls, 0)
    resolverCalls = 0
    const bareMediaRes = await executeOmnimuxMedia('image', {
      prompt: 'bare model',
      model: 'gpt-image-2.5',
      operation: 'text_to_image',
      dest,
      dryRun: true,
      media,
      env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
    })
    assert.equal(bareMediaRes.mode, 'dry_run')
    assert.equal(resolverCalls, 1)

    // 8. Live (non-dryRun) media submit through dispatchMediaCandidates keeps resolverCalls === 1 when resolver flips
    resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      const snapshot = resolverCalls === 1 ? fresh : stale
      return { snapshot, source: 'remote', digest: snapshot === fresh ? 'fresh' : 'stale' }
    })
    const liveRes = await executeOmnimuxMedia('image', {
      prompt: 'live submit',
      model: `gpt-image-2.5@${dynamicGroup}`,
      operation: 'text_to_image',
      dest,
      wait: false,
      media,
      env: { OMNIMUX_API_KEY: 'sk-routing-test-only' },
      runtime: { async execute() { return { taskId: 'task-live-snap', outputs: [] } } },
    })
    assert.equal(liveRes.mode, 'submitted')
    assert.equal(liveRes.taskId, 'task-live-snap')
    assert.equal(resolverCalls, 1)

    // 9. direct-http ignores untrusted client body.snapshot
    setCurrentSnapshotResolver(() => ({ snapshot: stale, source: 'remote', digest: 'stale' }))
    let spoofStatus = 0
    let spoofBody = ''
    const spoofRes = {
      writeHead(code) { spoofStatus = code },
      end(chunk) { spoofBody = String(chunk ?? '') },
    }
    const spoofReq = Object.assign(Readable.from([JSON.stringify({
      kind: 'image',
      prompt: 'spoof',
      model: `gpt-image-2.5@${dynamicGroup}`,
      operation: 'text_to_image',
      snapshot: fresh,
    })]), { method: 'POST', headers: { 'content-type': 'application/json' } })
    await registeredRoute.handler(spoofReq, spoofRes, {})
    assert.equal(spoofStatus, 400, spoofBody)
    assert.equal(JSON.parse(spoofBody).code, 'unknown-group')
  })
})
