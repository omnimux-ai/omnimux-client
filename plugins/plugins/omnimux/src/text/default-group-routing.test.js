import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { normalizePricingPayload } from '../catalog/cloud/snapshot.js'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { resetCurrentSnapshotResolver, setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { mountHeadlessSkill } from '../headless/mount.js'
import { parseTextConfig, resolveTextRoute } from './catalog.js'
import { completeTextViaChat } from './chat.js'
import { executeOmnimuxText } from './execute.js'
import { registerTextCompleteRoutes } from './http.js'
import { mountTextComplete } from './mount.js'

const MP4_DATA_URI = `data:video/mp4;base64,${Buffer.from([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).toString('base64')}`

function buildGatewaySnapshot({
  models = [],
  usableGroups = {
    default: 'Standard',
    'gemini-4-multimodal': 'Gemini 4',
    'gemini-4-pool': 'Gemini 4 Pool',
    'vip-alt': 'VIP Alt',
  },
  groupRatios = {
    default: 1,
    'gemini-4-multimodal': 1,
    'gemini-4-pool': 1,
    'vip-alt': 1.2,
  },
  defaults = {
    chat: 'gemini-4-hydrogen',
    vision_chat: 'gemini-4-hydrogen',
  },
} = {}) {
  const { snapshot } = normalizePricingPayload({
    data: models,
    usable_group: usableGroups,
    group_ratio: groupRatios,
  })
  return { ...snapshot, defaults }
}

function makeVideoLlmModel(id, groupFields = {}) {
  return {
    model_name: id,
    supported_endpoint_types: ['openai'],
    billing_mode: 'tiered_expr',
    model_price: 0,
    model_ratio: 1,
    quota_type: 0,
    billing_expr: 'tier("base", p + c)',
    ...groupFields,
    contract: {
      model_id: id,
      schemaVersion: '2.0',
      contractVersion: 'v2-fixture',
      execution_status: 'live',
      family: 'llm',
      status: 'documented',
      context_window_tokens: 1048576,
      max_output_tokens: 65536,
      operation_ids: ['chat'],
      operations: [{
        id: 'chat',
        executable: true,
        inputs: [
          { slot: 'prompt', type: 'text', required: true },
          { slot: 'video', type: 'video', required: false },
          { slot: 'image', type: 'image', required: false },
        ],
        output: { type: 'text' },
      }],
    },
  }
}

function createMockRes() {
  const headers = new Headers()
  return {
    statusCode: 200,
    headers,
    body: '',
    setHeader(k, v) {
      headers.set(String(k).toLowerCase(), String(v))
    },
    writeHead(status, extra = {}) {
      this.statusCode = status
      for (const [k, v] of Object.entries(extra)) {
        headers.set(String(k).toLowerCase(), String(v))
      }
    },
    end(data = '') {
      this.body += data
    },
  }
}

async function* jsonBodyStream(value) {
  yield Buffer.from(JSON.stringify(value))
}

function makeSettings(omnimuxValue = {}, piAiProviders = undefined) {
  const sections = new Map([['omnimux', omnimuxValue]])
  if (piAiProviders) sections.set('llm-pi-ai', { providers: piAiProviders })
  return {
    get: (name) => sections.get(name),
    describe: () => Array.from(sections.entries()).map(([ns, value]) => ({ ns, value, user: {} })),
  }
}

describe('official text and video default-group routing (X-Omnimux-Group)', () => {
  it('routes headlessSkill video-analyze calls for gemini-4-hydrogen with X-Omnimux-Group and bare model id', async (t) => {
    t.after(() => resetCurrentSnapshotResolver())
    const snapshot = buildGatewaySnapshot({
      models: [
        makeVideoLlmModel('gemini-4-hydrogen', {
          enable_groups: ['gemini-4-multimodal'],
          default_group: 'gemini-4-multimodal',
          group_order: ['gemini-4-multimodal'],
        }),
      ],
      defaults: {
        chat: 'gemini-4-hydrogen',
        vision_chat: 'gemini-4-hydrogen',
      },
    })
    setCurrentSnapshotResolver(() => ({ snapshot, source: 'remote', digest: 'd-live' }))

    const requests = []
    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      const headers = new Headers(init?.headers)
      requests.push({
        url: String(url),
        groupHeader: headers.get('X-Omnimux-Group'),
        body: JSON.parse(String(init?.body || '{}')),
      })
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ summary: 'ok' }) } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    t.after(() => { globalThis.fetch = prevFetch })

    const services = new Map([
      ['skills', { get: async () => ({ name: 'video-analyze', content: 'Return JSON matching schema.' }) }],
      ['settings', makeSettings({ toolModel: 'auto', defaultAnalysisModel: '' })],
    ])
    const ctx = {
      tools: { register: () => () => {} },
      provide: (name, value) => services.set(name, value),
      get: (name) => services.get(name),
    }

    const textComplete = mountTextComplete(ctx, { text: parseTextConfig(undefined) }, {}, (err) => { throw err }, {
      resolveOfficialApiKey: async () => 'sk-test-default-group-key',
    })
    const headlessSkill = mountHeadlessSkill(ctx, { textComplete })
    const outputSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['summary'],
      properties: { summary: { type: 'string' } },
    }

    // 1. Explicit model matching video_analyze failure repro
    const explicit = await headlessSkill.run({
      skillName: 'video-analyze',
      input: 'analyze clip',
      references: [{ type: 'video', pathOrUrl: MP4_DATA_URI }],
      outputSchema,
      modality: 'video',
      model: 'gemini-4-hydrogen',
    })
    assert.equal(explicit.mode, 'live')

    // 2. Omitted model resolving to live snapshot default gemini-4-hydrogen
    const omitted = await headlessSkill.run({
      skillName: 'video-analyze',
      input: 'analyze clip default',
      references: [{ type: 'video', pathOrUrl: MP4_DATA_URI }],
      outputSchema,
      modality: 'video',
    })
    assert.equal(omitted.mode, 'live')

    // 3. Pinned toolModel on official provider
    services.set('settings', makeSettings({ toolModel: 'omnimux:gemini-4-hydrogen' }))
    const pinned = await headlessSkill.run({
      skillName: 'video-analyze',
      input: 'analyze clip pinned',
      references: [{ type: 'video', pathOrUrl: MP4_DATA_URI }],
      outputSchema,
      modality: 'video',
    })
    assert.equal(pinned.mode, 'live')

    assert.equal(requests.length, 3)
    for (const [idx, req] of requests.entries()) {
      assert.equal(req.body.model, 'gemini-4-hydrogen', `request ${idx} body.model must stay bare`)
      assert.equal(req.groupHeader, 'gemini-4-multimodal', `request ${idx} must send X-Omnimux-Group`)
    }
  })

  it('covers defaultGroup publication states and mutated snapshots without inventing defaults', () => {
    const cases = [
      {
        name: 'non-first default_group wins over group_order[0]',
        fields: {
          enable_groups: ['vip-alt', 'gemini-4-multimodal'],
          group_order: ['vip-alt', 'gemini-4-multimodal'],
          default_group: 'gemini-4-multimodal',
        },
        expected: 'gemini-4-multimodal',
      },
      {
        name: 'omitted default_group uses first usable group_order line',
        fields: {
          enable_groups: ['gemini-4-pool', 'vip-alt'],
          group_order: ['vip-alt', 'gemini-4-pool'],
        },
        expected: 'vip-alt',
      },
      {
        name: 'explicit empty default_group omits default routing group',
        fields: {
          enable_groups: ['gemini-4-multimodal'],
          group_order: ['gemini-4-multimodal'],
          default_group: '',
        },
        expected: undefined,
      },
      {
        name: 'off-sale default_group omits default routing group',
        fields: {
          enable_groups: ['gemini-4-multimodal'],
          group_order: ['gemini-4-multimodal'],
          default_group: 'retired-group',
        },
        expected: undefined,
      },
      {
        name: 'legacy snapshot omitting both default_group and group_order stays unpinned',
        fields: {
          enable_groups: ['gemini-4-multimodal'],
        },
        expected: undefined,
      },
    ]

    for (const entry of cases) {
      const snapshot = buildGatewaySnapshot({
        models: [makeVideoLlmModel('gemini-4-unseen', entry.fields)],
        defaults: { chat: 'gemini-4-unseen', vision_chat: 'gemini-4-unseen' },
      })
      const extraRows = [{ id: 'gemini-4-unseen', inputCapability: { modalities: ['text', 'image', 'video'] } }]
      const route = resolveTextRoute(
        { model: 'gemini-4-unseen', references: [{ type: 'video', pathOrUrl: MP4_DATA_URI }] },
        parseTextConfig(undefined),
        {},
        undefined,
        extraRows,
        snapshot,
      )
      assert.equal(route.group, entry.expected, entry.name)
      assert.equal(route.routed, false, entry.name)
      assert.deepEqual(route.candidates, [], entry.name)
    }

    // Mutated bundled snapshot: remove gemini-3.8-flash and verify gemini-4-argon resolves its published non-default group.
    const bundledMutated = structuredClone(readBundledSnapshot().snapshot)
    bundledMutated.models = bundledMutated.models.filter((row) => row.id !== 'gemini-3.8-flash')
    const argonRoute = resolveTextRoute(
      { model: 'gemini-4-argon' },
      parseTextConfig(undefined),
      {},
      undefined,
      [{ id: 'gemini-4-argon', inputCapability: { modalities: ['text', 'image', 'video'] } }],
      bundledMutated,
    )
    assert.equal(argonRoute.group, 'gemini-4-argon-multimodal')
    assert.equal(argonRoute.routed, false)

    // Explicit @group overrides published defaultGroup.
    const multiSnapshot = buildGatewaySnapshot({
      models: [
        makeVideoLlmModel('gemini-4-custom', {
          enable_groups: ['gemini-4-multimodal', 'vip-alt'],
          group_order: ['gemini-4-multimodal', 'vip-alt'],
          default_group: 'gemini-4-multimodal',
        }),
      ],
      defaults: { chat: 'gemini-4-custom', vision_chat: 'gemini-4-custom' },
    })
    const explicitRoute = resolveTextRoute(
      { model: 'gemini-4-custom@vip-alt' },
      parseTextConfig(undefined),
      {},
      undefined,
      [{ id: 'gemini-4-custom', inputCapability: { modalities: ['text', 'image', 'video'] } }],
      multiSnapshot,
    )
    assert.equal(explicitRoute.group, 'vip-alt')
    assert.equal(explicitRoute.routed, true)
    assert.deepEqual(explicitRoute.candidates, ['gemini-4-custom@vip-alt'])
  })

  it('sends X-Omnimux-Group for unlisted official pinned models and HTTP direct fallback with one snapshot read', async (t) => {
    t.after(() => resetCurrentSnapshotResolver())
    const snapshot = buildGatewaySnapshot({
      models: [
        makeVideoLlmModel('gemini-4-hydrogen', {
          enable_groups: ['gemini-4-multimodal'],
          default_group: 'gemini-4-multimodal',
          group_order: ['gemini-4-multimodal'],
        }),
        {
          model_name: 'unlisted-v2-llm',
          enable_groups: ['gemini-4-pool'],
          default_group: 'gemini-4-pool',
          group_order: ['gemini-4-pool'],
        },
      ],
      defaults: { chat: 'gemini-4-hydrogen', vision_chat: 'gemini-4-hydrogen' },
    })

    // 1. Unlisted official pinned model carries snapshot defaultGroup via X-Omnimux-Group.
    const pinnedSeen = []
    const pinnedRes = await executeOmnimuxText({
      prompt: 'unlisted official check',
      video: MP4_DATA_URI,
      snapshot,
      settings: makeSettings({ toolModel: 'omnimux:unlisted-v2-llm' }),
      apiKey: 'sk-test-unlisted-key',
      env: {},
      fetcher: async (_url, init) => {
        pinnedSeen.push({
          model: JSON.parse(String(init?.body || '{}')).model,
          groupHeader: new Headers(init?.headers).get('X-Omnimux-Group'),
        })
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'unlisted ok' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    assert.equal(pinnedRes.text, 'unlisted ok')
    assert.deepEqual(pinnedSeen, [{ model: 'unlisted-v2-llm', groupHeader: 'gemini-4-pool' }])

    // 2. HTTP /omnimux/text/complete fallback reads snapshot once and sends X-Omnimux-Group.
    let resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      return { snapshot, source: 'remote', digest: 'd-http' }
    })
    const httpSeen = []
    const routes = new Map()
    registerTextCompleteRoutes(
      {
        register({ kind, path, handler }) {
          routes.set(`${kind}:${path}`, handler)
          return () => routes.delete(`${kind}:${path}`)
        },
      },
      {
        getConnection: () => ({ requestRejection: () => undefined }),
        env: { OMNIMUX_API_KEY: 'sk-test-http-key' },
        settings: makeSettings({ toolModel: 'auto', defaultTextModel: '' }),
        fetcher: async (_url, init) => {
          httpSeen.push({
            model: JSON.parse(String(init?.body || '{}')).model,
            groupHeader: new Headers(init?.headers).get('X-Omnimux-Group'),
          })
          return new Response(JSON.stringify({
            choices: [{ message: { content: 'http fallback ok' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        },
      },
    )
    const handler = routes.get('exact:/omnimux/text/complete')
    const req = Object.assign(jsonBodyStream({ prompt: 'fallback prompt' }), { method: 'POST', headers: {} })
    const res = createMockRes()
    await handler(req, res)
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(JSON.parse(res.body).text, 'http fallback ok')
    assert.equal(resolverCalls, 1)
    assert.deepEqual(httpSeen, [{ model: 'gemini-4-hydrogen', groupHeader: 'gemini-4-multimodal' }])
  })

  it('never leaks X-Omnimux-Group onto BYOK requests, overrides stale casing, and rejects control chars or @group conflicts', async () => {
    const seen = []
    const res = await completeTextViaChat({
      model: 'custom-model',
      group: 'gemini-4-multimodal',
      headers: { 'x-omnimux-group': 'leaked-group' },
      credentialScope: 'byok',
      prompt: 'hi byok',
      maxTokens: 128,
      apiKey: 'sk-test-byok',
      baseUrl: 'https://byok.example/v1',
      env: {},
      fetcher: async (_url, init) => {
        seen.push(new Headers(init?.headers).get('X-Omnimux-Group'))
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'byok ok' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    assert.equal(res.text, 'byok ok')
    assert.deepEqual(seen, [null])

    // Official request replaces case-insensitive stale header with resolved routing group.
    const officialSeen = []
    const officialRes = await completeTextViaChat({
      model: 'gemini-4-hydrogen',
      group: 'gemini-4-multimodal',
      headers: { 'x-omnimux-group': 'stale-override' },
      prompt: 'hi official',
      maxTokens: 128,
      apiKey: 'sk-test-official',
      env: {},
      fetcher: async (_url, init) => {
        officialSeen.push(new Headers(init?.headers).get('X-Omnimux-Group'))
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'override ok' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    assert.equal(officialRes.text, 'override ok')
    assert.deepEqual(officialSeen, ['gemini-4-multimodal'])

    for (const badGroup of [
      'gemini-4-multimodal\r\nX-Injected: yes',
      'gemini-4-multimodal\r\n',
      '\ngemini-4-multimodal',
      'gemini-4\x00bad',
    ]) {
      await assert.rejects(
        () => completeTextViaChat({
          model: 'gemini-4-hydrogen',
          group: badGroup,
          prompt: 'hi',
          maxTokens: 128,
          apiKey: 'sk-test-crlf',
          env: {},
          fetcher: async () => { throw new Error('must not send request') },
        }),
        (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
      )
    }

    await assert.rejects(
      () => completeTextViaChat({
        model: 'gemini-4-hydrogen',
        group: 'default',
        candidates: ['gemini-4-hydrogen@vip-alt'],
        prompt: 'hi',
        maxTokens: 128,
        apiKey: 'sk-test-conflict',
        env: {},
        fetcher: async () => { throw new Error('must not send request') },
      }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
  })

  it('omits X-Omnimux-Group on fetch for empty/off-sale/legacy defaults, explicit @group paths, and single-reads snapshot', async (t) => {
    t.after(() => resetCurrentSnapshotResolver())

    // 1. resolveTextRoute without explicit snapshot reads global resolver exactly once.
    const singleSnap = buildGatewaySnapshot({
      models: [
        makeVideoLlmModel('gemini-4-hydrogen', {
          enable_groups: ['gemini-4-multimodal'],
          default_group: 'gemini-4-multimodal',
          group_order: ['gemini-4-multimodal'],
        }),
      ],
    })
    let resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      return { snapshot: singleSnap, source: 'remote', digest: 'd-single' }
    })
    const singleRoute = resolveTextRoute(
      { model: 'gemini-4-hydrogen' },
      parseTextConfig(undefined),
      {},
      undefined,
      [{ id: 'gemini-4-hydrogen', inputCapability: { modalities: ['text', 'image', 'video'] } }],
    )
    assert.equal(singleRoute.group, 'gemini-4-multimodal')
    assert.equal(resolverCalls, 1)

    // 2. Empty, off-sale, and legacy default groups emit zero X-Omnimux-Group header on fetch.
    const unpinnedVariants = [
      { enable_groups: ['gemini-4-multimodal'], group_order: ['gemini-4-multimodal'], default_group: '' },
      { enable_groups: ['gemini-4-multimodal'], group_order: ['gemini-4-multimodal'], default_group: 'retired-group' },
      { enable_groups: ['gemini-4-multimodal'] },
    ]
    for (const fields of unpinnedVariants) {
      const snap = buildGatewaySnapshot({ models: [makeVideoLlmModel('gemini-4-hydrogen', fields)] })
      const seenHeaders = []
      await executeOmnimuxText({
        prompt: 'unpinned fetch',
        model: 'gemini-4-hydrogen',
        video: MP4_DATA_URI,
        snapshot: snap,
        apiKey: 'sk-test-unpinned',
        env: {},
        fetcher: async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers).has('X-Omnimux-Group'))
          return new Response(JSON.stringify({
            choices: [{ message: { content: 'ok' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        },
      })
      assert.deepEqual(seenHeaders, [false])
    }

    // 3. Explicit @group on official, unlisted pinned, and HTTP fallback never attaches X-Omnimux-Group.
    const multiSnap = buildGatewaySnapshot({
      models: [
        makeVideoLlmModel('gemini-4-hydrogen', {
          enable_groups: ['gemini-4-multimodal', 'vip-alt'],
          group_order: ['gemini-4-multimodal', 'vip-alt'],
          default_group: 'gemini-4-multimodal',
        }),
        {
          model_name: 'unlisted-v2-llm',
          enable_groups: ['gemini-4-pool', 'vip-alt'],
          default_group: 'gemini-4-pool',
          group_order: ['gemini-4-pool', 'vip-alt'],
        },
      ],
    })
    const explicitOfficial = []
    await executeOmnimuxText({
      prompt: 'explicit inline',
      model: 'gemini-4-hydrogen@vip-alt',
      video: MP4_DATA_URI,
      snapshot: multiSnap,
      apiKey: 'sk-test-explicit',
      env: {},
      fetcher: async (_url, init) => {
        explicitOfficial.push({
          model: JSON.parse(String(init?.body || '{}')).model,
          hasGroup: new Headers(init?.headers).has('X-Omnimux-Group'),
        })
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'ok' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    assert.deepEqual(explicitOfficial, [{ model: 'gemini-4-hydrogen@vip-alt', hasGroup: false }])

    const explicitUnlisted = []
    await executeOmnimuxText({
      prompt: 'explicit unlisted',
      video: MP4_DATA_URI,
      snapshot: multiSnap,
      settings: makeSettings({ toolModel: 'omnimux:unlisted-v2-llm@vip-alt' }),
      apiKey: 'sk-test-unlisted-explicit',
      env: {},
      fetcher: async (_url, init) => {
        explicitUnlisted.push({
          model: JSON.parse(String(init?.body || '{}')).model,
          hasGroup: new Headers(init?.headers).has('X-Omnimux-Group'),
        })
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'ok' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    assert.deepEqual(explicitUnlisted, [{ model: 'unlisted-v2-llm@vip-alt', hasGroup: false }])

    setCurrentSnapshotResolver(() => ({ snapshot: multiSnap, source: 'remote', digest: 'd-multi' }))
    const explicitHttp = []
    const routes = new Map()
    registerTextCompleteRoutes(
      {
        register({ kind, path, handler }) {
          routes.set(`${kind}:${path}`, handler)
          return () => routes.delete(`${kind}:${path}`)
        },
      },
      {
        getConnection: () => ({ requestRejection: () => undefined }),
        env: { OMNIMUX_API_KEY: 'sk-test-http-explicit' },
        settings: makeSettings({ toolModel: 'auto' }),
        fetcher: async (_url, init) => {
          explicitHttp.push({
            model: JSON.parse(String(init?.body || '{}')).model,
            hasGroup: new Headers(init?.headers).has('X-Omnimux-Group'),
          })
          return new Response(JSON.stringify({
            choices: [{ message: { content: 'ok' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        },
      },
    )
    const handler = routes.get('exact:/omnimux/text/complete')
    const req = Object.assign(jsonBodyStream({ prompt: 'fallback explicit', model: 'gemini-4-hydrogen@vip-alt' }), { method: 'POST', headers: {} })
    const res = createMockRes()
    await handler(req, res)
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual(explicitHttp, [{ model: 'gemini-4-hydrogen@vip-alt', hasGroup: false }])
  })
})
