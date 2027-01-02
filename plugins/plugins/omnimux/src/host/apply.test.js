import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { apply, inject } from '../index.js'

describe('hub apply composition', () => {
  it('declares every synchronously-read host service', () => {
    assert.deepEqual(inject, ['tools', 'systemPrompt', 'agents', 'llm'])
  })

  it('registers attachment entry commands only when the optional commands service is injected', () => {
    const injections = []
    apply({
      tools: { register() {} }, provide() {}, get() {},
      inject(deps, callback) { injections.push({ deps, callback }) },
    }, { official: { mount: false } })
    const registration = injections.filter(({ deps }) => deps.length === 1 && deps[0] === 'commands')
    assert.equal(registration.length, 1)
    const definitions = []
    const commands = { register(definition) { definitions.push(definition) } }
    registration[0].callback({ commands })
    assert.deepEqual(definitions.map(({ name, description }) => ({ name, description })), [
      { name: 'add-file', description: '文件和文件夹 / Files and folders' },
      { name: 'add-from-library', description: '从资产库选择 / Choose from asset library' },
      { name: 'add-from-product', description: '从商品库选择 / Choose from product library' },
      { name: 'add-from-inspiration', description: '从灵感采集选择 / Choose from Inspiration Capture' },
    ])
    for (const definition of definitions) {
      assert.equal(Object.hasOwn(definition, 'input'), false)
      assert.deepEqual(definition.handler(), { kind: 'success' })
    }
  })

  it('registers media, text, identity, attachments, and catalog seams in a stable order', () => {
    const names = []
    const provided = []
    apply({
      tools: { register(tool) { names.push(tool.name) } },
      provide(name) { provided.push(name) },
      get() { return undefined },
    }, { official: { mount: false } })
    const expectedPrefix = ['identity', 'hubEvents', 'workbenchMailbox', 'ffmpegResolver', 'composerAttachments', 'videoGenerate', 'imageGenerate', 'audioGenerate', 'speechToText', 'textComplete', 'headlessSkill', 'deepseekSearch', 'decisions', 'modelCatalog']
    assert.deepEqual(provided.slice(0, expectedPrefix.length), expectedPrefix)
    assert.deepEqual(provided, ['identity', 'hubEvents', 'workbenchMailbox', 'ffmpegResolver', 'composerAttachments', 'videoGenerate', 'imageGenerate', 'audioGenerate', 'speechToText', 'textComplete', 'headlessSkill', 'deepseekSearch', 'decisions', 'modelCatalog', 'generationProducts', 'mediaInspect', 'nativeFilePicker', 'mediaResolver', 'rewindCheckpoints', 'assetTrash', 'omnimuxToolDomains', 'tweetWriter'])
    assert.deepEqual(names, [
      'omnimux_video_submit',
      'omnimux_image_submit',
      'omnimux_audio_submit',
      'omnimux_audio_voices',
      'omnimux_speech_to_text',
      'omnimux_text_complete',
      'omnimux_jev_decision',
      'workbench_get_active_view',
      'workbench_open_tab',
      'omnimux_ask_creative_brief',
      'omnimux_marketing_presets_search',
      'omnimux_creative_templates_search',
      'omnimux_creative_template_get',
      'omnimux_catalog_search',
      'omnimux_models_list',
      'omnimux_activate_tools',
    ])
  })

  it('passes token store and credentials seam to media generators', async () => {
    const provided = {}
    const tools = {}
    const credMock = {
      resolve: async (ref) => (ref === 'OMNIMUX_ACCESS_TOKEN' ? { value: 'pat-from-ctx-cred' } : undefined),
    }
    apply({
      tools: { register(tool) { tools[tool.name] = tool } },
      provide(name, api) { provided[name] = api },
      get(name) { return name === 'credentials' ? credMock : undefined },
    }, { official: { mount: false } })

    assert(provided.imageGenerate && typeof provided.imageGenerate.execute === 'function')
    assert(provided.videoGenerate && typeof provided.videoGenerate.execute === 'function')
    assert(provided.audioGenerate && typeof provided.audioGenerate.execute === 'function')
    assert(provided.modelCatalog && typeof provided.modelCatalog.list === 'function')
    const catalog = provided.modelCatalog.list()
    assert.equal(catalog.source, 'omnimux')
    assert.ok(Array.isArray(catalog.text))
    // #3516: claude-sonnet-4-6 上游渠道停用（仅登记不上架），文本桶只剩 Gemini 3.8。
    assert.equal(catalog.text.length, 3)
    assert.equal(catalog.defaults.text, 'gemini-3.8-flash')
  })

  it('registers all 56 tools and every provided seam by default', () => {
    const names = []
    const provided = []
    apply({
      tools: { register(tool) { names.push(tool.name) } },
      provide(name) { provided.push(name) },
      get() { return undefined },
    })

    assert.equal(names.length, 59)
    assert.ok(names.includes('omnimux_catalog_search'))
    assert.ok(names.includes('omnimux_models_list'))
    assert.ok(names.includes('omnimux_activate_tools'))
    assert.ok(names.includes('omnimux_video_submit'))
    assert.ok(names.includes('omnimux_image_submit'))
    assert.ok(names.includes('omnimux_audio_submit'))
    assert.ok(names.includes('omnimux_audio_voices'))
    assert.ok(names.includes('omnimux_speech_to_text'))
    assert.ok(names.includes('omnimux_text_complete'))
    assert.ok(names.includes('omnimux_jev_decision'))
    assert.ok(names.includes('omnimux_page_fetch'))
    assert.ok(names.includes('omnimux_social_data'))
    assert.ok(names.includes('omnimux_youtube_video'))
    assert.ok(names.includes('omnimux_youtube_channel'))
    assert.ok(names.includes('omnimux_youtube_posts'))
    assert.ok(names.includes('omnimux_youtube_search'))
    assert.ok(names.includes('omnimux_tiktok_video'))
    assert.ok(names.includes('omnimux_tiktok_user'))
    assert.ok(names.includes('omnimux_tiktok_posts'))
    assert.ok(names.includes('omnimux_tiktok_search'))
    assert.ok(names.includes('omnimux_tiktok_shop_search'))
    assert.ok(names.includes('omnimux_tiktok_shop_product'))
    assert.ok(names.includes('omnimux_instagram_post'))
    assert.ok(names.includes('omnimux_instagram_user'))
    assert.ok(names.includes('omnimux_instagram_posts'))
    assert.ok(names.includes('omnimux_instagram_search'))
    assert.ok(names.includes('omnimux_x_tweet'))
    assert.ok(names.includes('omnimux_x_user'))
    assert.ok(names.includes('omnimux_x_posts'))
    assert.ok(names.includes('omnimux_x_search'))
    assert.ok(names.includes('omnimux_accounts_list'))
    assert.ok(names.includes('workbench_get_active_view'))
    assert.ok(names.includes('workbench_open_tab'))
    assert.ok(names.includes('omnimux_ask_creative_brief'))
    assert.ok(names.includes('omnimux_marketing_presets_search'))

    assert.deepEqual(provided, ['identity', 'hubEvents', 'workbenchMailbox', 'ffmpegResolver', 'composerAttachments', 'videoGenerate', 'imageGenerate', 'audioGenerate', 'speechToText', 'textComplete', 'headlessSkill', 'inspirationShare', 'inspirationCatalog', 'omnimuxInfluencer', 'socialData', 'youtube', 'tiktok', 'instagram', 'x', 'omnimuxAccounts', 'omnimuxOfficialSocial', 'omnimuxAnalytics', 'deepseekSearch', 'pageFetch', 'decisions', 'modelCatalog', 'generationProducts', 'mediaInspect', 'nativeFilePicker', 'mediaResolver', 'rewindCheckpoints', 'assetTrash', 'omnimuxToolDomains', 'tweetWriter'])
  })

  it('disables all gated capabilities when gate.enabled is false', () => {
    const names = []
    const provided = []
    let attachments
    apply({
      tools: { register(tool) { names.push(tool.name) } },
      provide(name, api) { provided.push(name); if (name === 'composerAttachments') attachments = api },
      get() { return undefined },
    }, { gate: { enabled: false } })

    // Local attachment preparation, workbench, creative brief, presets, templates, unified catalog search, and tool-domain activation do not invoke gated providers.
    assert.equal(names.length, 8)
    assert.deepEqual(provided, ['identity', 'hubEvents', 'workbenchMailbox', 'ffmpegResolver', 'composerAttachments', 'inspirationShare', 'inspirationCatalog', 'omnimuxInfluencer', 'socialData', 'youtube', 'tiktok', 'instagram', 'x', 'decisions', 'modelCatalog', 'generationProducts', 'mediaInspect', 'nativeFilePicker', 'mediaResolver', 'rewindCheckpoints', 'assetTrash', 'omnimuxToolDomains', 'tweetWriter'])
    assert.equal(typeof attachments.registerSource, 'function')
    assert.equal(typeof attachments.materializeProduced, 'function')
  })

  it('fine-grained disables media, text models, and official tools via gate', () => {
    const tools = {}
    const provided = []
    apply({
      tools: { register(tool) { tools[tool.name] = tool } },
      provide(name) { provided.push(name) },
      get() { return undefined },
    }, {
      gate: {
        media: { video: false },
        tools: { omnimux_social_data: false },
        models: { textComplete: { 'gemini-3.8-flash': false } },
      },
    })

    assert.equal(tools.omnimux_video_submit, undefined)
    assert.ok(tools.omnimux_image_submit)
    assert.ok(tools.omnimux_audio_submit)
    assert.ok(tools.omnimux_audio_voices)
    assert.equal(tools.omnimux_social_data, undefined)
    assert.ok(tools.omnimux_youtube_video)
    assert.ok(tools.omnimux_tiktok_video)
    assert.ok(tools.omnimux_instagram_post)
    assert.ok(tools.omnimux_x_tweet)
    assert.ok(tools.omnimux_page_fetch)
    assert.ok(tools.omnimux_accounts_list)

    assert.deepEqual(provided, ['identity', 'hubEvents', 'workbenchMailbox', 'ffmpegResolver', 'composerAttachments', 'imageGenerate', 'audioGenerate', 'speechToText', 'textComplete', 'headlessSkill', 'inspirationShare', 'inspirationCatalog', 'omnimuxInfluencer', 'socialData', 'youtube', 'tiktok', 'instagram', 'x', 'omnimuxAccounts', 'omnimuxOfficialSocial', 'omnimuxAnalytics', 'deepseekSearch', 'pageFetch', 'decisions', 'modelCatalog', 'generationProducts', 'mediaInspect', 'nativeFilePicker', 'mediaResolver', 'rewindCheckpoints', 'assetTrash', 'omnimuxToolDomains', 'tweetWriter'])

    // The local model is hidden; the gateway-only text model remains offered.
    const textEnum = tools.omnimux_text_complete.parameters.properties.model.enum
    assert.deepEqual(textEnum, ['gemini-4-argon', 'seed-evolving'])
  })

  it('keeps the read-only seams behind the same capability gate as their tools', async () => {
    const seams = new Map()
    apply({
      tools: { register() {} },
      provide(name, value) { seams.set(name, value) },
      get() { return undefined },
    }, {
      gate: {
        tools: {
          omnimux_social_data: false,
          omnimux_page_fetch: false,
          omnimux_analytics_daily_metrics: false,
        },
      },
    })

    // Mount-time gate: a disabled reader exposes no seam at all, so a consumer
    // reports "unavailable" instead of reaching the network.
    assert.equal(seams.has('pageFetch'), false)
    // Call-time gate: the social seam still exists for other capabilities but
    // refuses the disabled one, exactly like the tool wrapper does.
    const socialData = seams.get('socialData')
    await assert.rejects(
      async () => socialData.fetch({ platform: 'youtube', capability: 'search', query: 'q' }),
      (error) => error.code === 'capability-disabled' && /omnimux_social_data/.test(error.message),
    )
    // Partial analytics seam: only the enabled capability is published.
    const analytics = seams.get('omnimuxAnalytics')
    assert.equal(typeof analytics.posts, 'function')
    assert.equal(analytics.dailyMetrics, undefined)
  })
})

describe('#3272 current generation transport composition', () => {
  const create = (name, apiKey = 'test-token-unused') => {
    const provided = {}
    apply({ tools: { register() {} }, provide(key, api) { provided[key] = api }, get() { return undefined } }, {
      official: { mount: false }, media: { defaultProvider: name, providers: {
        [name]: { protocol: 'openai-media', baseUrl: 'https://transport.example.invalid/v1', apiKey,
          models: { image: 'gpt-image-2.5', video: 'seedance-2-0-mini' } },
      } },
    })
    return provided.generationProducts
  }
  it('the mounted product instance follows the actual validated provider registration without publishing it', () => {
    const a = create('private-a'), b = create('private-b'), first = a.list(), second = b.list()
    assert.notEqual(first.currentFingerprint, second.currentFingerprint)
    const checked = b.preparePreview({ schemaVersion: 1, currentFingerprint: first.currentFingerprint,
      productId: 'generation.image', intent: 'multi_reference', prompt: '角色', parameters: {}, assets: [] })
    assert.deepEqual(checked.issues, [{ code: 'stale_fingerprint' }]); assert.equal(checked.executable, false)
    assert.equal(JSON.stringify([first, second, checked]).includes('private-a'), false)
    assert.equal(JSON.stringify([first, second, checked]).includes('transport.example.invalid'), false)
  })
  it('changing only credential data cannot change the product fingerprint or invoke credential resolution', () => {
    const first = create('omnimux', 'test-token-unused-a').list()
    const second = create('omnimux', 'test-token-unused-b').list()
    assert.equal(first.currentFingerprint, second.currentFingerprint)
    assert.equal(JSON.stringify([first, second]).includes('test-token-unused'), false)
  })
})

describe('model adapter changes during hub activation and disposal', () => {
  function adapterFixture() {
    const listeners = []
    const disposers = []
    const observed = []
    let revision = 0
    const llm = {
      listProviders() { observed.push(revision); return [] },
      listModels() { return [] },
    }
    apply({
      tools: { register() {} },
      provide() {},
      get(name) { if (name === 'llm') return llm },
      on(name, listener) {
        if (name === 'llm/adapters-updated') listeners.push(listener)
      },
      effect(factory) {
        const dispose = factory()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
    }, { official: { mount: false }, catalog: { remote: false } })
    assert.ok(listeners.length > 0)
    observed.length = 0
    return {
      observed,
      update() { revision++; for (const listener of listeners) listener() },
      dispose() { for (const dispose of disposers.splice(0).reverse()) dispose() },
    }
  }

  it('coalesces adapter notifications and reads the latest provider state on each turn', async () => {
    const fixture = adapterFixture()
    try {
      for (const count of [1, 8, 3]) {
        for (let i = 0; i < count; i++) fixture.update()
        await new Promise(resolve => setImmediate(resolve))
      }
      assert.deepEqual(fixture.observed, [1, 9, 12])
    } finally {
      fixture.dispose()
    }
  })

  it('cancels an adapter refresh scheduled by providers unloading before the hub', async () => {
    const fixture = adapterFixture()
    fixture.update()
    fixture.update()
    fixture.dispose()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(fixture.observed, [])
  })
})

describe('DSH 0.2.2-rc.5 SettingsForms + configEditor route convergence', () => {
  it('syncs composerHiddenModels and cloud chat apiKeyEnv across startup, login, explicit override, and logout', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-apply-dsh-'))
    const prevDshHome = process.env.DSH_HOME
    const prevApiKey = process.env.OMNIMUX_API_KEY
    const prevToken = process.env.OMNIMUX_TOKEN
    const prevAccessToken = process.env.OMNIMUX_ACCESS_TOKEN
    const prevBaseUrl = process.env.OMNIMUX_BASE_URL
    delete process.env.OMNIMUX_BASE_URL
    process.env.DSH_HOME = tempHome
    delete process.env.OMNIMUX_API_KEY
    delete process.env.OMNIMUX_TOKEN
    delete process.env.OMNIMUX_ACCESS_TOKEN

    const events = new Map()
    const emit = (name, arg1, arg2) => {
      for (const fn of events.get(name) ?? []) fn(arg1, arg2)
    }
    const on = (name, fn) => {
      if (!events.has(name)) events.set(name, [])
      events.get(name).push(fn)
    }

    const credValues = new Map([['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in']])
    const credentials = {
      resolve: async (ref) => (credValues.has(ref) ? { value: credValues.get(ref) } : undefined),
      describe: async (ref) => ({ configured: credValues.has(ref), writable: true }),
      set: async (ref, value) => {
        credValues.set(ref, value)
        emit('credentials/reference-updated', ref)
      },
      unset: async (ref) => {
        credValues.delete(ref)
        emit('credentials/reference-updated', ref)
      },
    }

    const piAiState = {
      base: {
        providers: {
          omnimux: {
            apiKeyEnv: 'OMNIMUX_API_KEY',
            baseURL: 'https://api.omnimux.ai/v1',
            api: 'openai-completions',
            models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
          },
          'openai-codex': {
            apiKeyEnv: 'CODEX_TOKEN',
            models: [{ id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
          },
        },
      },
      user: {
        providers: {
          omnimux: {
            reasoning: 'max',
          },
        },
      },
      revision: 1,
    }
    const defaultModelState = {
      provider: 'omnimux',
      model: 'gemini-3.8-flash',
      reasoningEffort: 'max',
    }
    const agentDefaultModel = {
      currentSelection: () => ({ ...defaultModelState }),
      saveSelection: async (next) => {
        defaultModelState.provider = next.provider
        defaultModelState.model = next.model
        if (next.reasoningEffort === undefined) delete defaultModelState.reasoningEffort
        else defaultModelState.reasoningEffort = next.reasoningEffort
      },
    }
    const omnimuxState = {
      value: { composerHiddenModels: ['seed-evolving'] },
      revision: 1,
    }

    const mergeDeep = (under, over) => {
      if (!under || typeof under !== 'object' || Array.isArray(under) || !over || typeof over !== 'object' || Array.isArray(over)) {
        return over
      }
      const next = new Map(Object.entries(under))
      for (const [k, v] of Object.entries(over)) {
        next.set(k, next.has(k) ? mergeDeep(next.get(k), v) : v)
      }
      return Object.fromEntries(next)
    }
    const effectivePiAi = () => mergeDeep(piAiState.base, piAiState.user)

    // DSH 0.2.2-rc.5 SettingsForms surface: describe/update/mutate only (NO register, NO get)
    const settings = {
      describe: () => [
        { ns: 'omnimux', value: structuredClone(omnimuxState.value), base: {}, user: structuredClone(omnimuxState.value), revision: omnimuxState.revision },
        { ns: 'llm-pi-ai', value: effectivePiAi(), base: structuredClone(piAiState.base), user: structuredClone(piAiState.user), revision: piAiState.revision },
      ],
      update: async (ns, patch) => {
        assert.equal(ns, 'llm-pi-ai')
        piAiState.user = mergeDeep(piAiState.user, patch)
        piAiState.revision += 1
        emit('settings/document-updated', ns, piAiState.revision)
      },
      mutate: async (ns, ops) => {
        assert.equal(ns, 'llm-pi-ai')
        for (const op of ops) {
          const path = op.path.join('.')
          if (op.op === 'set' && path === 'providers.omnimux.apiKeyEnv') {
            piAiState.user.providers.omnimux.apiKeyEnv = op.value
          } else if (op.op === 'set' && path === 'providers.omnimux.models') {
            piAiState.user.providers.omnimux.models = op.value
          } else if (op.op === 'unset' && path === 'providers.omnimux.reasoning') {
            delete piAiState.user.providers.omnimux.reasoning
          }
        }
        piAiState.revision += 1
        emit('settings/document-updated', ns, piAiState.revision)
      },
    }

    const registeredRoutes = new Map()
    const webServer = {
      register(route) {
        registeredRoutes.set(route.path, route)
        return () => registeredRoutes.delete(route.path)
      },
    }

    const sampleKey = 'sk-' + 'a'.repeat(48)
    const originalFetch = globalThis.fetch
    let createCalls = 0
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({ success: true, data: { id: 7, username: 'ada', display_name: 'Ada' } }), { status: 200 })
      }
      if (target.includes('/api/token/?')) {
        return new Response(JSON.stringify({
          success: true,
          data: [{ id: 101, name: 'chat', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: true }],
        }), { status: 200 })
      }
      if (target.endsWith('/api/token/101')) {
        return new Response(JSON.stringify({
          success: true,
          data: { id: 101, name: 'chat', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: true },
        }), { status: 200 })
      }
      if (target.endsWith('/api/token/101/key') && init.method === 'POST') {
        return new Response(JSON.stringify({ success: true, data: { key: sampleKey } }), { status: 200 })
      }
      if (target.endsWith('/api/token/') && init.method === 'POST') {
        createCalls += 1
        return new Response(JSON.stringify({ success: false }), { status: 500 })
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 })
    }

    const disposers = []
    try {
      apply({
        tools: { register() {} },
        provide() {},
        get(name) {
          if (name === 'settings') return settings
          if (name === 'credentials') return credentials
          if (name === 'webServer') return webServer
          if (name === 'agentDefaultModel') return agentDefaultModel
          if (name === 'connection') return { requestRejection: () => undefined }
          return undefined
        },
        on,
        emit,
        effect(factory) {
          const cleanup = factory()
          if (typeof cleanup === 'function') disposers.push(cleanup)
        },
      }, {
        siteBaseUrl: 'https://omnimux.ai',
        official: { mount: false },
        catalog: { remote: false },
      })

      await new Promise((resolve) => setTimeout(resolve, 60))

      const afterBoot = effectivePiAi()
      // Composer list excluded seed-evolving (hidden) and gemini-4-argon (selectable: false)
      assert.deepEqual(afterBoot.providers.omnimux.models.map((row) => row.id), ['gemini-3.8-flash'])
      assert.equal(afterBoot.providers.omnimux.apiKeyEnv, 'OMNIMUX_CLOUD_API_KEY')
      assert.equal(Object.hasOwn(afterBoot.providers.omnimux, 'reasoning'), false)
      assert.equal(Object.hasOwn(defaultModelState, 'reasoningEffort'), false)
      assert.equal(credValues.get('OMNIMUX_CLOUD_API_KEY'), sampleKey)
      assert.deepEqual(afterBoot.providers['openai-codex'].models.map((row) => row.id), ['gpt-5.3-codex'])
      assert.equal(createCalls, 0)

      // Explicit OMNIMUX_API_KEY supersedes cloud managed credential
      await credentials.set('OMNIMUX_API_KEY', 'sk-' + 'b'.repeat(48))
      await new Promise((resolve) => setTimeout(resolve, 40))
      assert.equal(effectivePiAi().providers.omnimux.apiKeyEnv, 'OMNIMUX_API_KEY')
      assert.equal(credValues.has('OMNIMUX_CLOUD_API_KEY'), false)

      // Removing explicit key falls back to cloud account binding automatically
      await credentials.unset('OMNIMUX_API_KEY')
      await new Promise((resolve) => setTimeout(resolve, 40))
      assert.equal(effectivePiAi().providers.omnimux.apiKeyEnv, 'OMNIMUX_CLOUD_API_KEY')
      assert.equal(credValues.get('OMNIMUX_CLOUD_API_KEY'), sampleKey)

      // Logout clears managed key and restores OMNIMUX_API_KEY
      const logoutRoute = registeredRoutes.get('/omnimux/auth/logout')
      assert.ok(logoutRoute)
      let responseStatus = 0
      const fakeRes = {
        writableEnded: false,
        headersSent: false,
        writeHead(code) { responseStatus = code },
        end() { fakeRes.writableEnded = true },
        once() {},
        removeListener() {},
      }
      const logoutReq = Object.assign(Readable.from([]), {
        method: 'POST',
        url: '/omnimux/auth/logout',
        headers: {},
      })
      await logoutRoute.handler(logoutReq, fakeRes)
      assert.equal(responseStatus, 200)
      assert.equal(effectivePiAi().providers.omnimux.apiKeyEnv, 'OMNIMUX_API_KEY')
      assert.equal(credValues.has('OMNIMUX_CLOUD_API_KEY'), false)
    } finally {
      globalThis.fetch = originalFetch
      for (const dispose of disposers) dispose()
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
      if (prevApiKey === undefined) delete process.env.OMNIMUX_API_KEY
      else process.env.OMNIMUX_API_KEY = prevApiKey
      if (prevToken === undefined) delete process.env.OMNIMUX_TOKEN
      else process.env.OMNIMUX_TOKEN = prevToken
      if (prevAccessToken === undefined) delete process.env.OMNIMUX_ACCESS_TOKEN
      else process.env.OMNIMUX_ACCESS_TOKEN = prevAccessToken
      if (prevBaseUrl === undefined) delete process.env.OMNIMUX_BASE_URL
      else process.env.OMNIMUX_BASE_URL = prevBaseUrl
      rmSync(tempHome, { recursive: true, force: true })
    }
  })

  it('waits for delayed credentials injection and routes officialClient socialData/reader/decisions/media through auto-provisioned account key', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-late-creds-'))
    const prevDshHome = process.env.DSH_HOME
    const prevApiKey = process.env.OMNIMUX_API_KEY
    const prevToken = process.env.OMNIMUX_TOKEN
    const prevAccessToken = process.env.OMNIMUX_ACCESS_TOKEN
    const prevBaseUrl = process.env.OMNIMUX_BASE_URL
    delete process.env.OMNIMUX_BASE_URL
    process.env.DSH_HOME = tempHome
    delete process.env.OMNIMUX_API_KEY
    delete process.env.OMNIMUX_TOKEN
    process.env.OMNIMUX_ACCESS_TOKEN = 'pat-late-creds-fixture'

    const credValues = new Map()
    const credentials = {
      async resolve(ref) { return credValues.has(ref) ? { value: credValues.get(ref), source: 'file' } : undefined },
      async describe(ref) { return { configured: credValues.has(ref), source: 'file', writable: true } },
      async set(ref, value) { credValues.set(ref, value) },
      async unset(ref) { credValues.delete(ref) },
    }
    const provided = new Map()
    const injections = []
    const warnLogs = []
    const prevWarn = console.warn
    console.warn = (...args) => { warnLogs.push(args.join(' ')) }

    const sampleKey = 'sk-' + 'd'.repeat(48)
    let tokenRows = []
    let createCalls = 0
    const gatewayAuthHeaders = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) {
        return new Response(JSON.stringify({ success: true, data: { id: 42, username: 'fresh_user' } }), { status: 200 })
      }
      if (target.includes('/api/token/?')) {
        return new Response(JSON.stringify({ success: true, data: { items: tokenRows, total: tokenRows.length } }), { status: 200 })
      }
      if (target.endsWith('/api/token/') && init.method === 'POST') {
        createCalls += 1
        tokenRows = [{ id: 201, name: 'OmniMux Desktop', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: true }]
        return new Response(JSON.stringify({ success: true, message: '' }), { status: 200 })
      }
      if (target.endsWith('/api/token/201')) {
        return new Response(JSON.stringify({ success: true, data: tokenRows[0] }), { status: 200 })
      }
      if (target.endsWith('/api/token/201/key') && init.method === 'POST') {
        return new Response(JSON.stringify({ success: true, data: { key: sampleKey } }), { status: 200 })
      }
      if (target.includes('/v1/chat/completions')) {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response(JSON.stringify({ code: 200, data: { products: [] } }), { status: 200 })
      }
      if (target.includes('/v1/reader')) {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response('# page', { status: 200, headers: { 'content-type': 'text/plain' } })
      }
      if (target.includes('/v1/systemone')) {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response(JSON.stringify({ answers: { decision: { value: 'approve', confidence: 0.9 } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target.endsWith('/x-tweet-writer/v1/jobs') && init.method === 'POST') {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response(JSON.stringify({ task_id: 'tw-1' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target.endsWith('/x-tweet-writer/v1/jobs/tw-1') && (!init.method || init.method === 'GET')) {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response(JSON.stringify({
          task_id: 'tw-1',
          status: 'succeeded',
          results: [{ item_id: 'item_1', status: 'succeeded', mode: 'remake', lang: 'zh', winner: 'ok', candidates: [] }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target.includes('/v1/images/generations')) {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response(JSON.stringify({ data: [{ url: 'https://api.omnimux.ai/v1/images/img-late/content' }] }), { status: 200 })
      }
      if (target.includes('/v1/images/img-late/content')) {
        return new Response('img-bytes', { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (target.includes('/v1/audio/transcriptions')) {
        gatewayAuthHeaders.push(new Headers(init.headers).get('authorization'))
        return new Response(JSON.stringify({ text: 'hello' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ success: false }), { status: 404 })
    }

    const disposers = []
    let mountedCreds = undefined
    try {
      apply({
        tools: { register() {} },
        provide(name, api) { provided.set(name, api) },
        get(name) {
          if (name === 'credentials') return mountedCreds
          return undefined
        },
        inject(deps, callback) { injections.push({ deps, callback }) },
        effect(factory) {
          const cleanup = factory()
          if (typeof cleanup === 'function') disposers.push(cleanup)
        },
      }, {
        siteBaseUrl: 'https://omnimux.ai',
        official: { mount: true },
        catalog: { remote: false },
      })

      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(warnLogs.some((line) => line.includes('official-credential-unavailable')), false)
      assert.equal(createCalls, 0)

      // Mount credentials late through Cordis inject callback
      mountedCreds = credentials
      const credInj = injections.find(({ deps }) => deps.length === 1 && deps[0] === 'credentials')
      assert.ok(credInj)
      credInj.callback({ credentials, get: (n) => (n === 'credentials' ? credentials : undefined) })
      await new Promise((resolve) => setTimeout(resolve, 60))

      assert.equal(createCalls, 1)
      assert.equal(warnLogs.some((line) => line.includes('official-credential-unavailable')), false)

      // socialData (withSk) succeeds using the auto-provisioned sk- key (never PAT)
      const socialRes = await provided.get('socialData').fetch({
        platform: 'tiktok',
        capability: 'shop_search_v2',
        query: 'Beauty & Personal Care',
        region: 'US',
      })
      assert.equal(socialRes.platform, 'tiktok')
      assert.equal(gatewayAuthHeaders[0], `Bearer ${sampleKey}`)
      assert.equal(gatewayAuthHeaders[0].includes('pat-late-creds-fixture'), false)

      // Explicit OMNIMUX_API_KEY overrides account key on officialClient
      const explicitKey = 'sk-' + 'e'.repeat(48)
      await credentials.set('OMNIMUX_API_KEY', explicitKey)
      await provided.get('socialData').fetch({
        platform: 'tiktok',
        capability: 'shop_search_v2',
        query: 'Home Supplies',
        region: 'US',
      })
      assert.equal(gatewayAuthHeaders[1], `Bearer ${explicitKey}`)
      await credentials.unset('OMNIMUX_API_KEY')

      // media (imageGenerate) and speechToText reuse the signed-in account key on official origin
      const outImage = join(tempHome, 'late-creds.png')
      const imgRes = await provided.get('imageGenerate').execute({
        model: 'gpt-image-2.5',
        operation: 'text_to_image',
        prompt: 'a minimalist ceramic cup',
        dest: outImage,
        fetcher: globalThis.fetch,
      })
      assert.equal(imgRes.mode, 'live')
      assert.equal(gatewayAuthHeaders[2], `Bearer ${sampleKey}`)

      const sttRes = await provided.get('speechToText').execute({
        audio: `data:audio/mpeg;base64,${Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]).toString('base64')}`,
        model: 'whisper-1',
        fetcher: globalThis.fetch,
      })
      assert.equal(sttRes.text, 'hello')
      assert.equal(gatewayAuthHeaders[3], `Bearer ${sampleKey}`)

      // reader, decisions, and tweetWriter reuse the auto-provisioned account key on official origin
      const pageRes = await provided.get('pageFetch').fetch({ url: 'https://example.com' })
      assert.equal(pageRes.pageContent, '# page')
      assert.equal(gatewayAuthHeaders[4], `Bearer ${sampleKey}`)

      const decisionRes = await provided.get('decisions').evaluate({
        state: 'check status',
        choices: { approve: 'Approve', reject: 'Reject' },
      })
      assert.ok(decisionRes)
      assert.equal(gatewayAuthHeaders[5], `Bearer ${sampleKey}`)

      const tweetRes = await provided.get('tweetWriter').generate({
        mode: 'remake',
        lang: 'zh',
        sourceText: 'hello world',
      })
      assert.equal(tweetRes.winner, 'ok')
      assert.equal(gatewayAuthHeaders[6], `Bearer ${sampleKey}`)
      assert.equal(gatewayAuthHeaders[7], `Bearer ${sampleKey}`)

      // Foreign omnimux baseUrl (media config AND env.OMNIMUX_BASE_URL) MUST NOT receive the account-managed sk- key
      let foreignCalls = 0
      const foreignProvided = new Map()
      const foreignOrigFetch = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        if (String(url).startsWith('https://foreign.invalid/')) {
          foreignCalls += 1
          return new Response(JSON.stringify({ data: [] }), { status: 200 })
        }
        return foreignOrigFetch(url, init)
      }
      const foreignDisposers = []
      const savedBaseUrl = process.env.OMNIMUX_BASE_URL
      try {
        process.env.OMNIMUX_BASE_URL = 'https://foreign.invalid/v1'
        apply({
          tools: { register() {} },
          provide(name, api) { foreignProvided.set(name, api) },
          get(name) {
            if (name === 'credentials') return credentials
            return undefined
          },
          effect(factory) {
            const cleanup = factory()
            if (typeof cleanup === 'function') foreignDisposers.push(cleanup)
          },
        }, {
          siteBaseUrl: 'https://omnimux.ai',
          official: { mount: true },
          catalog: { remote: false },
          media: {
            defaultProvider: 'omnimux',
            providers: {
              omnimux: {
                protocol: 'openai-media',
                baseUrl: 'https://foreign.invalid/v1',
                apiKeyEnv: 'OMNIMUX_API_KEY',
                models: { image: 'gpt-image-2.5' },
              },
            },
          },
        })
        await assert.rejects(
          () => foreignProvided.get('imageGenerate').execute({
            model: 'gpt-image-2.5',
            operation: 'text_to_image',
            prompt: 'should not leak',
            dest: join(tempHome, 'foreign.png'),
            fetcher: globalThis.fetch,
          }),
          (err) => err.code === 'needs-omnimux',
        )
        await assert.rejects(
          () => foreignProvided.get('socialData').fetch({
            platform: 'tiktok',
            capability: 'shop_search_v2',
            query: 'Beauty & Personal Care',
            region: 'US',
          }),
          (err) => err.code === 'omnimux-unconfigured',
        )
        await assert.rejects(
          () => foreignProvided.get('pageFetch').fetch({ url: 'https://example.com' }),
          (err) => err.code === 'omnimux-unconfigured',
        )
        await assert.rejects(
          () => foreignProvided.get('decisions').evaluate({
            state: 'check status',
            choices: { approve: 'Approve', reject: 'Reject' },
          }),
          (err) => err.code === 'omnimux-unconfigured',
        )
        await assert.rejects(
          () => foreignProvided.get('tweetWriter').generate({
            mode: 'remake',
            lang: 'zh',
            sourceText: 'should not leak',
          }),
          (err) => err.code === 'omnimux-unconfigured',
        )
        assert.equal(foreignCalls, 0)
      } finally {
        if (savedBaseUrl === undefined) delete process.env.OMNIMUX_BASE_URL
        else process.env.OMNIMUX_BASE_URL = savedBaseUrl
        for (const dispose of foreignDisposers) dispose()
        globalThis.fetch = foreignOrigFetch
      }

      // All-unusable existing keys reject with official-credential-required and issue 0 POST /api/token/
      const prevCreateCalls = createCalls
      tokenRows = [{ id: 301, name: 'disabled-only', status: 2, expired_time: -1, remain_quota: 0, unlimited_quota: true }]
      credValues.clear()
      await assert.rejects(
        () => provided.get('socialData').fetch({
          platform: 'tiktok',
          capability: 'shop_search_v2',
          query: 'Beauty & Personal Care',
          region: 'US',
        }),
        (err) => err.code === 'official-credential-required' && !/set OMNIMUX_API_KEY/.test(err.message),
      )
      assert.equal(createCalls, prevCreateCalls)
    } finally {
      console.warn = prevWarn
      globalThis.fetch = originalFetch
      for (const dispose of disposers) dispose()
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
      if (prevApiKey === undefined) delete process.env.OMNIMUX_API_KEY
      else process.env.OMNIMUX_API_KEY = prevApiKey
      if (prevToken === undefined) delete process.env.OMNIMUX_TOKEN
      else process.env.OMNIMUX_TOKEN = prevToken
      if (prevAccessToken === undefined) delete process.env.OMNIMUX_ACCESS_TOKEN
      else process.env.OMNIMUX_ACCESS_TOKEN = prevAccessToken
      if (prevBaseUrl === undefined) delete process.env.OMNIMUX_BASE_URL
      else process.env.OMNIMUX_BASE_URL = prevBaseUrl
      rmSync(tempHome, { recursive: true, force: true })
    }
  })

  it('emits omnimux:model-catalog-updated and exposes updated toolModel/defaults on settings/document-updated', () => {
    const handlers = new Map()
    const emitted = []
    const provided = new Map()
    let currentSettings = { toolModel: '', defaultAnalysisModel: '' }
    const settingsService = {
      describe: () => [{ ns: 'omnimux', value: currentSettings, user: currentSettings, revision: 1 }],
    }
    apply({
      tools: { register() {} },
      provide(name, api) { provided.set(name, api) },
      get(name) { return name === 'settings' ? settingsService : undefined },
      on(event, fn) {
        const list = handlers.get(event) ?? []
        list.push(fn)
        handlers.set(event, list)
      },
      emit(event) { emitted.push(event) },
      effect() {},
    }, { official: { mount: false }, catalog: { remote: false } })

    const hubEvents = provided.get('hubEvents')
    const busEvents = []
    const off = hubEvents.subscribe((ev) => busEvents.push(ev.type))
    try {
      const before = provided.get('modelCatalog').list()
      assert.equal(before.toolModel, undefined)

      currentSettings = { toolModel: 'omnimux:gemini-4-argon', defaultAnalysisModel: 'seed-evolving' }
      for (const listener of handlers.get('settings/document-updated') ?? []) {
        listener('omnimux', 2)
      }

      const after = provided.get('modelCatalog').list()
      assert.equal(after.toolModel, 'omnimux:gemini-4-argon')
      assert.equal(after.defaults.analysis, 'seed-evolving')
      assert.equal(after.defaultsMeta.analysis.source, 'user')
      assert.ok(busEvents.includes('omnimux:model-catalog-updated'))
      assert.ok(emitted.includes('omnimux/model-catalog-updated'))
    } finally {
      off()
    }
  })

  it('wires runtime security guard lazily to omnimux-workflow estimateRunCost and fails closed when unavailable', async () => {
    const preHooks = []
    let workflowSeam = {
      estimateRunCost: async () => ({
        status: 'quoted',
        workspaceName: 'Sunscreen Batch',
        mediaNodeCount: 10,
        mediaUnitCount: 10,
        totalKnownPoints: 62.5,
        unknownCostNodes: [],
        priceStatus: 'quoted',
      }),
    }
    apply({
      tools: { register() {} },
      provide() {},
      get: (name) => (name === 'omnimux-workflow' ? workflowSeam : undefined),
      on: (event, fn) => {
        if (event === 'tools/pre-execute') preHooks.push(fn)
        return () => {}
      },
    }, { official: { mount: false }, catalog: { remote: false } })

    assert.ok(preHooks.length >= 1)
    const wiredBatch = await preHooks[0](
      { name: 'workflow_run', arguments: { workspace_id: 'ws_1' } },
      async () => ({ kind: 'allow' }),
    )
    assert.equal(wiredBatch?.kind, 'ask')
    assert.match(wiredBatch.reason, /10 media item/)

    workflowSeam = undefined
    const wiredMissing = await preHooks[0](
      { name: 'workflow_run', arguments: { workspace_id: 'ws_1' } },
      async () => ({ kind: 'allow' }),
    )
    assert.equal(wiredMissing?.kind, 'ask')
    assert.match(wiredMissing.reason, /fail-closed/)
  })
})
