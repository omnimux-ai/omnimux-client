import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from '../index.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { decodeDataUri, mediaFromMagic } from './image.js'
import { executeOmnimuxText } from './execute.js'
import { completeTextViaChat, extractAssistantTextFromSse } from './chat.js'
import { loadTextVideo, toVideoImageUrlPart } from './video.js'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { resetCurrentSnapshotResolver, setCurrentSnapshotResolver } from '../catalog/cloud/current.js'

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x00,
])
const MP4 = Buffer.from([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])

function pngFile() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-text-'))
  const dest = join(dir, 'shot.png')
  writeFileSync(dest, PNG)
  return { dir, dest }
}

function collectStream(seen) {
  return {
    async * stream(options) {
      seen.push(options)
      yield { type: 'text-delta', index: 0, text: 'a cat' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

describe('textComplete execute', () => {
  it('refuses an empty prompt', async () => {
    await assert.rejects(
      () => executeOmnimuxText({ prompt: '  ', llm: collectStream([]) }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
  })

  it('throws needs-provider without llm', async () => {
    await assert.rejects(
      () => executeOmnimuxText({ prompt: 'hello', model: 'gemini-3.8-flash' }),
      (error) => error instanceof OmnimuxError && error.code === 'needs-provider',
    )
  })

  it('streams a named model without tools or parent messages', async () => {
    const seen = []
    const result = await executeOmnimuxText({
      prompt: 'summarize this contract',
      model: 'gemini-3.8-flash',
      system: 'return one sentence',
      llm: collectStream(seen),
    })
    assert.deepEqual(result, { mode: 'live', model: 'gemini-3.8-flash', text: 'a cat' })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].provider, 'omnimux')
    assert.equal(seen[0].model, 'gemini-3.8-flash')
    assert.equal(seen[0].system, 'return one sentence')
    assert.equal(seen[0].maxTokens, 4096)
    assert.equal('tools' in seen[0], false)
    assert.equal(seen[0].messages.length, 1)
    assert.equal(seen[0].messages[0].role, 'user')
    assert.deepEqual(seen[0].messages[0].content, [{ type: 'text', text: 'summarize this contract' }])
  })

  it('attaches a local image only on the one-shot request', async () => {
    const { dir, dest } = pngFile()
    const seen = []
    const saved = []
    try {
      const result = await executeOmnimuxText({
        prompt: 'what is in this frame',
        image: dest,
        llm: collectStream(seen),
        attachments: {
          async saveImage(input) {
            saved.push(input)
            await Promise.resolve()
            return { attachmentId: 'att-1', mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1 }
          },
        },
      })
      assert.equal(result.model, 'gemini-3.8-flash')
      assert.equal(saved.length, 1)
      assert.equal(saved[0].mediaType, 'image/png')
      assert.equal(seen[0].messages[0].content[1].type, 'image')
      assert.equal(seen[0].messages[0].content[1].attachment.attachmentId, 'att-1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('throws needs-provider when an image is set without attachments', async () => {
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        image: 'data:image/png;base64,iVBORw0KGgo=',
        llm: collectStream([]),
      }),
      (error) => error instanceof OmnimuxError && error.code === 'needs-provider',
    )
  })

  it('maps a stream error finish to omnimux-failed', async () => {
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'hello',
        model: 'gemini-3.8-flash',
        llm: {
          async * stream() {
            yield { type: 'finish', reason: { kind: 'error', failure: { message: 'gateway 500' } } }
          },
        },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-failed' && /gateway 500/.test(error.message),
    )
  })

  it('ignores caller bypassSubmitGuard and rejects an incompatible operation before llm.stream', async () => {
    let streamCalls = 0
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        model: 'gemini-3.8-flash',
        operation: 'digital_human',
        bypassSubmitGuard: true,
        llm: {
          async * stream() {
            streamCalls += 1
            yield { type: 'text-delta', text: 'must not run' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
    assert.equal(streamCalls, 0)
  })

  it('uses probed image metadata and rejects an oversized image before saving or streaming', async () => {
    const bytes = Buffer.alloc(20 * 1024 * 1024 + 1)
    bytes.set(PNG)
    let saved = 0
    let streamCalls = 0
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        image: 'https://example.com/oversized.png',
        assetMeta: { 'https://example.com/oversized.png': { mime: 'image/png', sizeBytes: 1 } },
        attachments: {
          imageLimits: { maxImageBytes: 25 * 1024 * 1024 },
          async saveImage() { saved += 1 },
        },
        fetcher: async () => ({
          ok: true,
          headers: { get: () => 'image/png' },
          body: new Response(bytes).body,
        }),
        llm: {
          async * stream() {
            streamCalls += 1
            yield { type: 'text-delta', text: 'must not run' }
          },
        },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
    assert.equal(saved, 0)
    assert.equal(streamCalls, 0)
  })

  it('decodes a data URI and reads PNG magic', () => {
    const decoded = decodeDataUri(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
    assert.equal(decoded.mediaType, 'image/png')
    assert.equal(mediaFromMagic(decoded.data), 'image/png')
  })

  it('rejects image and video together', async () => {
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        image: 'data:image/png;base64,iVBORw0KGgo=',
        video: `data:video/mp4;base64,${MP4.toString('base64')}`,
        llm: collectStream([]),
      }),
      (error) => error instanceof OmnimuxError
        && error.code === 'omnimux-invalid-request'
        && /image or video/.test(error.message),
    )
  })

  it('rejects video on an unlisted text model before any provider call', async () => {
    // 2026-10-21 #3527：grok-4.6 等仅存于契约、不在路由声明里；
    // 视频请求对它们必须在模态校验之前就以 unknown-model 拒绝。
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        model: 'grok-4.6',
        video: `data:video/mp4;base64,${MP4.toString('base64')}`,
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async () => ({ ok: true, json: async () => ({}) }),
      }),
      (error) => error instanceof OmnimuxError
        && error.code === 'unknown-model'
        && /not on the enabled text whitelist/.test(error.message),
    )
  })

  it('bypasses llm.stream for video and packs image_url(data:video)', async () => {
    const seen = []
    const tiny = Buffer.from('ftypisomfake', 'utf8')
    const dataUri = `data:video/mp4;base64,${tiny.toString('base64')}`
    const result = await executeOmnimuxText({
      prompt: 'what motion is in this clip',
      video: dataUri,
      env: { OMNIMUX_API_KEY: 'sk-test', OMNIMUX_BASE_URL: 'https://api.example/v1' },
      fetcher: async (url, init) => {
        seen.push({ url, body: JSON.parse(String(init.body)) })
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: 'BG=red; SQUARE=YES_WHITE_SQUARE' } }],
          }),
        }
      },
    })
    assert.deepEqual(result, {
      mode: 'live',
      model: 'gemini-3.8-flash',
      text: 'BG=red; SQUARE=YES_WHITE_SQUARE',
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, 'https://api.example/v1/chat/completions')
    assert.equal(seen[0].body.model, 'gemini-3.8-flash')
    const parts = seen[0].body.messages[0].content
    assert.equal(parts[0].type, 'text')
    assert.equal(parts[1].type, 'image_url')
    assert.match(parts[1].image_url.url, /^data:video\/mp4;base64,/)
    assert.equal(parts[1].type === 'video_url', false)
  })

  it('guards video MIME from loaded bytes before the chat HTTP request', async () => {
    let vendorCalls = 0
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        video: `data:video/webm;base64,${WEBM.toString('base64')}`,
        assetMeta: Object.fromEntries([[`data:video/webm;base64,${WEBM.toString('base64')}`, { mime: 'video/mp4', sizeBytes: 1 }]]),
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async () => {
          vendorCalls += 1
          return { ok: true, status: 200, json: async () => ({}) }
        },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
    assert.equal(vendorCalls, 0)
  })

  it('throws official-credential-required when video lacks an execution key', async () => {
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        video: `data:video/mp4;base64,${MP4.toString('base64')}`,
        env: {},
        fetcher: async () => ({ ok: true, json: async () => ({}) }),
      }),
      (error) => error instanceof OmnimuxError && error.code === 'official-credential-required',
    )
  })

  it('packs loadTextVideo into image_url only', async () => {
    const packed = await loadTextVideo(`data:video/webm;base64,${WEBM.toString('base64')}`)
    const part = toVideoImageUrlPart(packed)
    assert.equal(part.type, 'image_url')
    assert.match(part.image_url.url, /^data:video\/webm;base64,/)
  })

  it('rejects video completion when hub credentials are absent even if CPA is configured', async () => {
    let called = 0
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe video',
        video: `data:video/mp4;base64,${MP4.toString('base64')}`,
        model: 'gemini-3.8-flash',
        env: {},
        settings: {
          get(key) {
            if (key === 'llm-pi-ai') {
              return {
                providers: {
                  cpa: {
                    api: 'openai-completions',
                    baseURL: 'http://127.0.0.1:8317/v1',
                    apiKeyEnv: 'CPA_API_KEY',
                    models: [{ id: 'gemini-3.8-flash-high' }],
                  },
                },
              }
            }
            return undefined
          },
        },
        credentials: {
          async resolve(ref) {
            if (ref === 'CPA_API_KEY') return { value: 'cpa-secret-token' }
            return undefined
          },
        },
        fetcher: async () => {
          called += 1
          return { ok: true, status: 200, json: async () => ({}) }
        },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'official-credential-required',
    )
    assert.equal(called, 0, 'must not call any provider without hub credentials')
  })

  it('uses hub key and default hub base when OMNIMUX_API_KEY is present', async () => {
    let capturedAuth = ''
    let capturedUrl = ''
    let capturedBody = null
    const fetcher = async (url, init) => {
      capturedUrl = String(url)
      capturedAuth = init?.headers?.authorization || init?.headers?.Authorization || ''
      capturedBody = JSON.parse(init.body)
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'hub completion' } }] }),
      }
    }
    const result = await executeOmnimuxText({
      prompt: 'describe video',
      video: `data:video/mp4;base64,${MP4.toString('base64')}`,
      model: 'gemini-3.8-flash',
      env: {},
      settings: {
        get(key) {
          if (key === 'llm-pi-ai') {
            return {
              providers: {
                cpa: {
                  api: 'openai-completions',
                  baseURL: 'http://127.0.0.1:8317/v1',
                  apiKeyEnv: 'CPA_API_KEY',
                  models: [{ id: 'gemini-3.8-flash-high' }],
                },
                omnimux: {
                  api: 'openai-completions',
                  baseURL: 'https://api.omnimux.ai/v1',
                  apiKeyEnv: 'OMNIMUX_API_KEY',
                  models: [{ id: 'gemini-3.8-flash' }],
                },
              },
            }
          }
          return undefined
        },
      },
      credentials: {
        async resolve(ref) {
          if (ref === 'OMNIMUX_API_KEY') return { value: 'sk-external-omnimux-key' }
          if (ref === 'CPA_API_KEY') return { value: 'sk-cpa-local-secret' }
          return undefined
        },
      },
      fetcher,
    })
    assert.equal(capturedUrl, 'https://api.omnimux.ai/v1/chat/completions')
    assert.equal(capturedAuth, 'Bearer sk-external-omnimux-key')
    assert.equal(capturedBody.model, 'gemini-3.8-flash')
    assert.equal(result.text, 'hub completion')
  })
})

describe('omnimux_text_complete tool', () => {
  it('registers and forwards onto textComplete', async () => {
    const tools = {}
    const provided = {}
    const seen = []
    const requests = []
    apply({
      tools: { register(tool) { Object.assign(tools, Object.fromEntries([[tool.name, tool]])) } },
      provide(name, value) { Object.assign(provided, Object.fromEntries([[name, value]])) },
      get(name) {
        if (name === 'llm') return collectStream(seen)
        if (name === 'credentials') return { resolve: async (ref) => ref === 'OMNIMUX_API_KEY' ? { value: 'sk-tool-fixture' } : undefined }
        return undefined
      },
    })
    assert.equal(typeof provided.textComplete.execute, 'function')
    assert.ok(tools.omnimux_text_complete)
    // 2026-10-21 #3527：tool enum 只暴露路由声明里的现役文本型号。
    assert.deepEqual(tools.omnimux_text_complete.parameters.properties.model.enum, ['gemini-3.8-flash', 'gemini-4-argon', 'seed-evolving'])
    assert.equal(tools.omnimux_text_complete.parameters.properties.model.enum.includes('claude-haiku-4-5'), false)
    assert.match(tools.omnimux_text_complete.description, /whitelist/)
    assert.ok(tools.omnimux_text_complete.parameters.properties.video)
    assert.match(tools.omnimux_text_complete.description, /image_url\(data:video\)/)
    const previousFetch = globalThis.fetch
    globalThis.fetch = async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) })
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'fixture completion' } }] }) }
    }
    try {
      const result = await tools.omnimux_text_complete.execute({
        model: 'gemini-3.8-flash',
        prompt: 'one line',
        reason: 'user asked for Gemini wording',
      }, { signal: undefined })
      assert.equal(result.model, 'gemini-3.8-flash')
      assert.equal(requests.length, 1)
      assert.equal(requests[0].url, 'https://api.omnimux.ai/v1/chat/completions')
      assert.equal(requests[0].body.model, 'gemini-3.8-flash')
      assert.match(JSON.stringify(requests[0].body.messages), /one line/)
      assert.equal(seen.length, 0)
    } finally { globalThis.fetch = previousFetch }
  })

  it('hides a disabled whitelist model from the tool enum', () => {
    const tools = {}
    apply({
      tools: { register(tool) { Object.assign(tools, Object.fromEntries([[tool.name, tool]])) } },
      provide() {},
      get() { return undefined },
    }, { text: { models: [{ id: 'gemini-3.8-flash', enabled: false }] } })
    // The local model is hidden, while the gateway-only text model remains
    // available; a disabled id is never substituted back into the enum.
    assert.deepEqual(tools.omnimux_text_complete.parameters.properties.model.enum, ['gemini-4-argon', 'seed-evolving'])
    assert.equal(tools.omnimux_text_complete.parameters.properties.model.enum.includes('gemini-3.8-flash'), false)
  })

  it('rejects a missing reason at the tool', async () => {
    const tools = {}
    apply({
      tools: { register(tool) { Object.assign(tools, Object.fromEntries([[tool.name, tool]])) } },
      provide() {},
      get() { return { stream: async function* () {} } },
    })
    await assert.rejects(
      () => tools.omnimux_text_complete.execute({ model: 'gemini-3.8-flash', prompt: 'hi' }, {}),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
  })

  it('completeTextViaChat uses hub only and ignores CPA settings when hub key exists', async () => {
    let capturedRequest = null
    const fakeFetcher = async (url, opts) => {
      capturedRequest = { url, opts, body: JSON.parse(opts.body) }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: 'hub completion result' } }]
        })
      }
    }
    const res = await completeTextViaChat({
      prompt: 'test prompt',
      model: 'gemini-3.8-flash',
      maxTokens: 128,
      env: {},
      mediaParts: [{ type: 'image_url', image_url: { url: 'data:video/mp4;base64,AAAAHGZ0eXBpc29t' } }],
      settings: {
        get: (section) => {
          if (section === 'llm-pi-ai') {
            return {
              providers: {
                omnimux: {
                  baseURL: 'https://api.omnimux.ai/v1',
                  apiKeyEnv: 'OMNIMUX_API_KEY',
                  models: [{ id: 'gemini-3.8-flash' }],
                },
                cpa: {
                  baseURL: 'http://127.0.0.1:8317/v1',
                  apiKeyEnv: 'CPA_API_KEY',
                  models: [{ id: 'gemini-3.8-flash-high' }],
                },
              },
            }
          }
          return undefined
        },
      },
      credentials: {
        resolve: async (ref) => {
          if (ref === 'OMNIMUX_API_KEY') return { value: 'sk-hub-test' }
          if (ref === 'CPA_API_KEY') return { value: 'sk-cpa-test' }
          return undefined
        },
      },
      fetcher: fakeFetcher,
    })
    assert.equal(res.text, 'hub completion result')
    assert.ok(String(capturedRequest.url).startsWith('https://api.omnimux.ai/v1'))
    assert.equal(capturedRequest.opts.headers.authorization, 'Bearer sk-hub-test')
    assert.equal(capturedRequest.body.model, 'gemini-3.8-flash')
  })

  it('completeTextViaChat does not fall back to CPA when hub credentials are absent', async () => {
    let called = 0
    await assert.rejects(
      () => completeTextViaChat({
        prompt: 'test prompt',
        model: 'gemini-3.8-flash',
        maxTokens: 128,
        mediaParts: [{ type: 'image_url', image_url: { url: 'data:video/mp4;base64,AAAAHGZ0eXBpc29t' } }],
        env: {},
        settings: {
          get: (section) => {
            if (section === 'llm-pi-ai') {
              return {
                providers: {
                  cpa: {
                    baseURL: 'http://127.0.0.1:8317/v1',
                    apiKeyEnv: 'CPA_API_KEY',
                    models: [{ id: 'gemini-3.8-flash-high' }],
                  },
                },
              }
            }
            return undefined
          },
        },
        credentials: {
          resolve: async (ref) => ref === 'CPA_API_KEY' ? { value: 'sk-cpa-test' } : undefined,
        },
        fetcher: async () => {
          called += 1
          return { ok: true, status: 200, json: async () => ({}) }
        },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'official-credential-required',
    )
    assert.equal(called, 0)
  })

  it('sends a routed text request through the direct chat path with the group attached', async () => {
    let streamCalls = 0
    const requests = []
    const result = await executeOmnimuxText({
      prompt: 'hello',
      model: 'gemini-3.8-flash',
      // #3516：`cheap` 分组已退场；用现役 standard 分组验证 routed 路径。
      allowedGroups: ['standard'],
      strategy: 'cost_first',
      env: { OMNIMUX_API_KEY: 'sk-test', OMNIMUX_BASE_URL: 'https://gateway.test/v1' },
      fetcher: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'routed reply' } }] }) }
      },
      // ctx.llm.stream resolves a declared model id, so it must not be used.
      llm: {
        async * stream() {
          streamCalls += 1
          yield { type: 'text-delta', text: 'must not run' }
        },
      },
    })

    assert.equal(streamCalls, 0)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].body.model, 'gemini-3.8-flash@default')
    assert.equal(result.text, 'routed reply')
    assert.equal(result.model, 'gemini-3.8-flash')
  })

  it('keeps an unrouted text request on llm.stream with the bare model id', async () => {
    let fetcherCalls = 0
    const seen = []
    const result = await executeOmnimuxText({
      prompt: 'hello',
      model: 'gemini-3.8-flash',
      env: { OMNIMUX_API_KEY: 'sk-test', OMNIMUX_BASE_URL: 'https://gateway.test/v1' },
      fetcher: async () => {
        fetcherCalls += 1
        return { ok: true, status: 200, json: async () => ({ choices: [] }) }
      },
      llm: collectStream(seen),
    })

    assert.equal(fetcherCalls, 0)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].model, 'gemini-3.8-flash')
    assert.equal(seen[0].provider, 'omnimux')
    assert.equal(result.text, 'a cat')
  })

  it('carries routed image input as a data URL part instead of falling back to the stream', async () => {
    let streamCalls = 0
    const requests = []
    const result = await executeOmnimuxText({
      prompt: 'describe',
      model: 'gemini-3.8-flash',
      allowedGroups: ['standard'],
      image: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`,
      attachments: { saveImage: async () => ({ id: 'unused' }) },
      env: { OMNIMUX_API_KEY: 'sk-test', OMNIMUX_BASE_URL: 'https://gateway.test/v1' },
      fetcher: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'a small png' } }] }) }
      },
      llm: {
        async * stream() {
          streamCalls += 1
          yield { type: 'text-delta', text: 'must not run' }
        },
      },
    })

    assert.equal(streamCalls, 0)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].body.model, 'gemini-3.8-flash@default')
    const parts = requests[0].body.messages.at(-1).content
    assert.equal(parts[0].type, 'text')
    const imagePart = parts.find((part) => part.type === 'image_url')
    assert.ok(imagePart, 'routed image input must travel as an image_url part')
    assert.ok(imagePart.image_url.url.startsWith('data:image/png;base64,'))
    assert.equal(result.text, 'a small png')
  })

  it('BYOK mode sends text to the user endpoint with the tested model, not the official directory name', async () => {
    const requests = []
    const credentialRefs = []
    let streamCalls = 0
    const byokSettings = {
      runtimeMode: 'key',
      runtimeKeyEndpoint: 'https://my-provider.test/v1',
      runtimeKeyModel: 'my-model',
      runtimeKeyVerified: true,
      scenarioBindings: { text: { channel: 'byok', provider: 'custom' } },
      byokProviders: [{ provider: 'custom', endpoint: 'https://my-provider.test/v1', models: { text: 'my-model' }, capabilities: ['text'] }],
      toolModel: 'cpa:must-not-override',
    }
    const result = await executeOmnimuxText({
      prompt: 'hello',
      model: 'gemini-3.8-flash',
      group: 'byok-custom',
      env: {},
      settings: { get: (key) => key === 'omnimux' ? byokSettings : undefined },
      credentials: {
        async resolve(ref) {
          credentialRefs.push(ref)
          if (ref === 'OMNIMUX_MEDIA_KEY_CUSTOM') return { value: 'sk-byok-secret' }
          return undefined
        },
      },
      fetcher: async (url, options) => {
        requests.push({ url, auth: options.headers.authorization, body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'byok reply' } }] }) }
      },
      llm: {
        async * stream() {
          streamCalls += 1
          yield { type: 'text-delta', text: 'must not run' }
        },
      },
    })

    assert.equal(streamCalls, 0, 'BYOK must not use the official stream')
    assert.equal(requests.length, 1)
    assert.ok(requests[0].url.startsWith('https://my-provider.test/v1'))
    assert.equal(requests[0].auth, 'Bearer sk-byok-secret')
    assert.equal(requests[0].body.model, 'gemini-3.8-flash', 'an explicit caller model still wins')
    assert.equal(result.text, 'byok reply')
    assert.equal(result.model, 'gemini-3.8-flash')
    assert.deepEqual(credentialRefs, ['OMNIMUX_MEDIA_KEY_CUSTOM'])
  })

  it('BYOK mode defaults the wire model to the tested runtimeKeyModel', async () => {
    const requests = []
    const byokSettings = {
      runtimeMode: 'key',
      runtimeKeyEndpoint: 'https://my-provider.test/v1',
      runtimeKeyModel: 'my-model',
      runtimeKeyVerified: true,
      scenarioBindings: { text: { channel: 'byok', provider: 'custom' } },
      byokProviders: [{ provider: 'custom', endpoint: 'https://my-provider.test/v1', models: { text: 'my-model' }, capabilities: ['text'] }],
    }
    const result = await executeOmnimuxText({
      prompt: 'hello',
      env: {},
      settings: { get: (key) => key === 'omnimux' ? byokSettings : undefined },
      credentials: {
        async resolve(ref) {
          if (ref === 'OMNIMUX_MEDIA_KEY_CUSTOM') return { value: 'sk-byok-secret' }
          return undefined
        },
      },
      fetcher: async (url, options) => {
        requests.push({ body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }
      },
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].body.model, 'my-model')
    assert.equal(result.text, 'ok')
  })

  it('BYOK mode accepts a custom model the official whitelist does not know', async () => {
    const requests = []
    const byokSettings = {
      runtimeMode: 'key',
      runtimeKeyEndpoint: 'https://my-provider.test/v1',
      runtimeKeyModel: 'my-model',
      runtimeKeyVerified: true,
      scenarioBindings: { text: { channel: 'byok', provider: 'custom' } },
      byokProviders: [{ provider: 'custom', endpoint: 'https://my-provider.test/v1', models: { text: 'my-model' }, capabilities: ['text'] }],
    }
    const result = await executeOmnimuxText({
      prompt: 'hello',
      model: 'totally-custom-model-id',
      env: {},
      settings: { get: (key) => key === 'omnimux' ? byokSettings : undefined },
      credentials: {
        async resolve(ref) {
          if (ref === 'OMNIMUX_MEDIA_KEY_CUSTOM') return { value: 'sk-byok-secret' }
          return undefined
        },
      },
      fetcher: async (url, options) => {
        requests.push({ body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }
      },
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].body.model, 'totally-custom-model-id')
    assert.equal(result.text, 'ok')
  })

  it('BYOK mode without a stored key throws unconfigured', async () => {
    const credentialRefs = []
    let httpCalls = 0
    let streamCalls = 0
    const byokSettings = {
      runtimeMode: 'key',
      runtimeKeyEndpoint: 'https://my-provider.test/v1',
      runtimeKeyModel: 'my-model',
      runtimeKeyVerified: true,
      scenarioBindings: { text: { channel: 'byok', provider: 'custom' } },
      byokProviders: [{ provider: 'custom', endpoint: 'https://my-provider.test/v1', models: { text: 'my-model' }, capabilities: ['text'] }],
    }
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'hello',
        model: 'gemini-3.8-flash',
        group: 'byok-custom',
        env: {},
        settings: { get: (key) => key === 'omnimux' ? byokSettings : undefined },
        credentials: { async resolve(ref) {
          credentialRefs.push(ref)
          if (ref === 'OMNIMUX_BYOK_API_KEY') return { value: 'synthetic-unrelated-legacy-key' }
          return undefined
        } },
        fetcher: async () => { httpCalls += 1; return { ok: true, json: async () => ({}) } },
        llm: { async * stream() { streamCalls += 1; yield {} } },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
    assert.deepEqual(credentialRefs, ['OMNIMUX_MEDIA_KEY_CUSTOM'])
    assert.equal(httpCalls, 0)
    assert.equal(streamCalls, 0)
  })

  it('BYOK mode without an endpoint throws unconfigured', async () => {
    const credentialRefs = []
    let httpCalls = 0
    let streamCalls = 0
    const byokSettings = {
      runtimeMode: 'key',
      runtimeKeyEndpoint: '',
      runtimeKeyModel: 'my-model',
      runtimeKeyVerified: true,
      scenarioBindings: { text: { channel: 'byok', provider: 'custom' } },
      byokProviders: [{ provider: 'custom', endpoint: '', models: { text: 'my-model' }, capabilities: ['text'] }],
    }
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'hello',
        model: 'gemini-3.8-flash',
        group: 'byok-custom',
        env: {},
        settings: { get: (key) => key === 'omnimux' ? byokSettings : undefined },
        credentials: { async resolve(ref) {
          credentialRefs.push(ref)
          return ref === 'OMNIMUX_MEDIA_KEY_CUSTOM' ? { value: 'sk-x' } : undefined
        } },
        fetcher: async () => { httpCalls += 1; return { ok: true, json: async () => ({}) } },
        llm: { async * stream() { streamCalls += 1; yield {} } },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
    assert.deepEqual(credentialRefs, [])
    assert.equal(httpCalls, 0)
    assert.equal(streamCalls, 0)
  })

  it('agent mode runs text through the CLI, not the official stream', async () => {
    let streamCalls = 0
    const calls = []
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: 'claude',
      runtimeAgentVerified: true,
    }
    const result = await executeOmnimuxText({
      prompt: 'hello',
      env: {},
      settings: { get: (key) => key === 'omnimux' ? agentSettings : undefined },
      agentRun: async ({ id, prompt }) => {
        calls.push({ id, prompt })
        return 'agent reply'
      },
      llm: {
        async * stream() {
          streamCalls += 1
          yield { type: 'text-delta', text: 'must not run' }
        },
      },
    })
    assert.equal(streamCalls, 0, 'agent mode must not use the official stream')
    assert.deepEqual(calls, [{ id: 'claude', prompt: 'hello' }])
    assert.deepEqual(result, { mode: 'live', model: 'claude', text: 'agent reply' })
  })

  it('agent mode preserves raw model name and attaches agentModel when specified', async () => {
    const calls = []
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: 'codex',
      runtimeAgentVerified: true,
      runtimeAgentModel: 'gpt-4o',
    }
    const result = await executeOmnimuxText({
      prompt: 'hello',
      env: {},
      settings: { get: (key) => key === 'omnimux' ? agentSettings : undefined },
      agentRun: async ({ id, prompt, model }) => {
        calls.push({ id, prompt, model })
        return 'agent reply with model'
      },
    })
    assert.deepEqual(calls, [{ id: 'codex', prompt: 'hello', model: 'gpt-4o' }])
    assert.equal(result.model, 'codex', 'main model field must retain raw agentId')
    assert.equal(result.agentModel, 'gpt-4o', 'agentModel must be returned as optional attachment')
    assert.deepEqual(result, {
      mode: 'live',
      model: 'codex',
      agentModel: 'gpt-4o',
      text: 'agent reply with model',
    })
  })

  it('agent mode rejects media references in this version', async () => {
    let saved = 0
    let credentialCalls = 0
    let httpCalls = 0
    let streamCalls = 0
    let agentCalls = 0
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: 'claude',
      runtimeAgentVerified: true,
    }
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'describe',
        image: `data:image/png;base64,${MP4.toString('base64')}`,
        attachments: { saveImage: async () => { saved += 1; return { id: 'x' } } },
        env: {},
        settings: { get: (key) => key === 'omnimux' ? agentSettings : undefined },
        credentials: { async resolve() { credentialCalls += 1; return undefined } },
        fetcher: async () => { httpCalls += 1; return { ok: true, json: async () => ({}) } },
        llm: { async * stream() { streamCalls += 1; yield {} } },
        agentRun: async () => { agentCalls += 1; return 'must not run' },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'analysis-service-unconfigured',
    )
    assert.equal(saved, 0)
    assert.equal(credentialCalls, 0)
    assert.equal(httpCalls, 0)
    assert.equal(streamCalls, 0)
    assert.equal(agentCalls, 0)
  })

  it('agent mode unverified throws unconfigured before any call', async () => {
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: '',
      runtimeAgentVerified: false,
    }
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'hello',
        env: {},
        settings: { get: (key) => key === 'omnimux' ? agentSettings : undefined },
        llm: { async * stream() { yield {} } },
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
  })

  it('agent mode prefers active ctx.llm subscription route without spawning local CLI', async () => {
    const seen = []
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: 'codex',
      runtimeAgentVerified: true,
    }
    const result = await executeOmnimuxText({
      prompt: 'write one sentence',
      env: {},
      settings: { get: (key) => key === 'omnimux' ? agentSettings : undefined },
      llm: {
        listModels: async (providerId) => providerId === 'openai-codex'
          ? [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }]
          : [],
        async * stream(options) {
          seen.push(options)
          yield { type: 'text-delta', text: 'via codex oauth' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].provider, 'openai-codex')
    assert.equal(seen[0].model, 'gpt-6.1-sol')
    assert.deepEqual(result, { mode: 'live', model: 'openai-codex:gpt-6.1-sol', text: 'via codex oauth' })
  })

  it('agent mode does NOT hijack an explicit apiKeyEnv route and falls back to local CLI', async () => {
    let streamCalls = 0
    const cliCalls = []
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: 'claude',
      runtimeAgentVerified: true,
    }
    const result = await executeOmnimuxText({
      prompt: 'keep billing isolated',
      env: {},
      settings: {
        get: (key) => (key === 'omnimux' ? agentSettings : undefined),
        describe: () => [
          { ns: 'omnimux', revision: 1, value: agentSettings },
          {
            ns: 'llm-pi-ai',
            revision: 1,
            value: { providers: { anthropic: { displayName: 'Anthropic API', apiKeyEnv: 'ANTHROPIC_API_KEY' } } },
          },
        ],
      },
      credentials: {
        describeRecord: async () => ({ configured: true }),
      },
      llm: {
        listModels: async (providerId) => (providerId === 'anthropic' ? [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }] : []),
        async * stream() {
          streamCalls += 1
          yield { type: 'text-delta', text: 'must not bill api key route' }
        },
      },
      agentRun: async (args) => {
        cliCalls.push(args)
        return 'local claude cli reply'
      },
    })
    assert.equal(streamCalls, 0)
    assert.equal(cliCalls.length, 1)
    assert.equal(cliCalls[0].id, 'claude')
    assert.deepEqual(result, { mode: 'live', model: 'claude', text: 'local claude cli reply' })
  })

  it('agent mode falls back to local CLI when a keyless route lacks a stored subscription credential', async () => {
    let streamCalls = 0
    const cliCalls = []
    const agentSettings = {
      runtimeMode: 'agent',
      runtimeAgentId: 'codex',
      runtimeAgentVerified: true,
    }
    const result = await executeOmnimuxText({
      prompt: 'fallback when unauthenticated',
      env: {},
      settings: {
        get: (key) => (key === 'omnimux' ? agentSettings : undefined),
        describe: () => [
          { ns: 'omnimux', revision: 1, value: agentSettings },
          {
            ns: 'llm-pi-ai',
            revision: 1,
            value: { providers: { 'openai-codex': { displayName: 'Codex', transport: 'sse' } } },
          },
        ],
      },
      credentials: {
        describeRecord: async () => ({ configured: false }),
      },
      llm: {
        listModels: async (providerId) => (providerId === 'openai-codex' ? [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }] : []),
        async * stream() {
          streamCalls += 1
          yield { type: 'text-delta', text: 'must not call unauthenticated stream' }
        },
      },
      agentRun: async (args) => {
        cliCalls.push(args)
        return 'local codex cli reply'
      },
    })
    assert.equal(streamCalls, 0)
    assert.equal(cliCalls.length, 1)
    assert.equal(cliCalls[0].id, 'codex')
    assert.deepEqual(result, { mode: 'live', model: 'codex', text: 'local codex cli reply' })
  })
})

describe('textComplete toolModel bypass', () => {
  it('routes a configured tool model straight to ctx.llm.stream with its provider', async () => {
    const seen = []
    const result = await executeOmnimuxText({
      prompt: 'write a reply',
      system: 'be brief',
      env: {},
      settings: {
        get(key) {
          if (key === 'omnimux') return { runtimeMode: 'agent', toolModel: 'cpa:gpt-6.1-sol' }
          return undefined
        },
      },
      llm: collectStream(seen),
    })
    assert.deepEqual(result, { mode: 'live', model: 'cpa:gpt-6.1-sol', text: 'a cat' })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].provider, 'cpa')
    assert.equal(seen[0].model, 'gpt-6.1-sol')
    assert.equal(seen[0].system, 'be brief')
  })

  it('keeps the legacy route when toolModel is unset', async () => {
    const seen = []
    const result = await executeOmnimuxText({
      prompt: 'hello',
      model: 'gemini-3.8-flash',
      settings: { get(key) { return key === 'omnimux' ? { toolModel: '' } : undefined } },
      llm: collectStream(seen),
    })
    assert.equal(result.model, 'gemini-3.8-flash')
    assert.equal(seen[0].provider, 'omnimux')
  })

  it('a malformed toolModel (not a provider:model pair) fails loudly instead of falling back', async () => {
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'hello',
        settings: { get(key) { return key === 'omnimux' ? { toolModel: 'not-a-pair' } : undefined } },
        llm: collectStream([]),
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
  })

  it('a stale toolModel fails loudly instead of silently falling back', async () => {
    await assert.rejects(
      () => executeOmnimuxText({
        prompt: 'hi',
        env: {},
        settings: { get(key) { return key === 'omnimux' ? { toolModel: 'cpa:' } : undefined } },
        llm: collectStream([]),
      }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-unconfigured',
    )
  })

  it('video respects configured toolModel via its llm-pi-ai openai-completions profile and fails loudly when unsupported', async () => {
    const videoDir = mkdtempSync(join(tmpdir(), 'omnimux-video-'))
    const videoPath = join(videoDir, 'clip.mp4')
    const seen = []
    const requests = []
    const credentialRefs = []
    const omnimuxSettings = {
      runtimeMode: 'key',
      scenarioBindings: { analysis: { channel: 'byok', provider: 'custom' } },
      byokProviders: [{ provider: 'custom', endpoint: 'https://other-byok.test/v1', models: { analysis: 'wrong-fallback-model' }, capabilities: ['analysis'] }],
      toolModel: 'cpa:gpt-6.1-sol',
    }
    try {
      writeFileSync(videoPath, Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
        Buffer.alloc(32, 0),
      ]))
      // 1. When cpa is configured in llm-pi-ai with openai-completions, video uses cpa:gpt-6.1-sol strictly
      const result = await executeOmnimuxText({
        prompt: 'analyze this video',
        video: videoPath,
        env: {},
        settings: {
          get(key) { return key === 'omnimux' ? omnimuxSettings : undefined },
          describe() {
            return [
              { ns: 'omnimux', value: omnimuxSettings, user: omnimuxSettings },
              {
                ns: 'llm-pi-ai',
                base: {
                  providers: {
                    cpa: { api: 'openai-completions', baseURL: 'https://my-provider.test/v1', apiKeyEnv: 'CPA_KEY' },
                  },
                },
                user: {},
              },
            ]
          },
        },
        credentials: {
          async resolve(ref) {
            credentialRefs.push(ref)
            if (ref === 'CPA_KEY') return { value: 'sk-cpa-secret' }
            return undefined
          },
        },
        fetcher: async (url, options) => {
          requests.push({ url, auth: options.headers.authorization, body: JSON.parse(options.body) })
          return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'video read' } }] }) }
        },
        llm: collectStream(seen),
      })
      assert.equal(seen.length, 0, 'video must not ride ctx.llm.stream')
      assert.equal(requests.length, 1)
      const videoPart = requests[0].body.messages.at(-1).content.find((part) => part.type === 'image_url')
      assert.ok(videoPart?.image_url?.url?.startsWith('data:video/mp4;base64,'))
      assert.equal(result.text, 'video read')
      assert.equal(requests[0].url, 'https://my-provider.test/v1/chat/completions')
      assert.equal(requests[0].auth, 'Bearer sk-cpa-secret')
      assert.equal(requests[0].body.model, 'gpt-6.1-sol')
      assert.equal(result.model, 'cpa:gpt-6.1-sol')
      assert.deepEqual(credentialRefs, ['CPA_KEY'])

      // 2. When cpa has no llm-pi-ai profile, fail loudly instead of silently falling back to scenarioBindings
      await assert.rejects(
        () => executeOmnimuxText({
          prompt: 'analyze this video',
          video: videoPath,
          env: {},
          settings: { get(key) { return key === 'omnimux' ? omnimuxSettings : undefined } },
          fetcher: async () => { throw new Error('must not silently fall back') },
          llm: collectStream(seen),
        }),
        (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request' && /cpa:gpt-6\.1-sol/.test(error.message),
      )
    } finally {
      rmSync(videoDir, { recursive: true, force: true })
    }
  })
})

function buildTextSnapshotVariant({ addGroup = false, extraRatioOnlyGroup = false, delistGemini = false, generatedAt }) {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
  snapshot.generatedAt = generatedAt
  if (extraRatioOnlyGroup) {
    snapshot.groups.ratio = { ...snapshot.groups.ratio, 'ratio-only-2026': 1.5 }
    snapshot.groups.usable = { ...snapshot.groups.usable, 'ratio-only-2026': 'Ratio Only' }
  }
  if (delistGemini) {
    snapshot.models = snapshot.models.filter((row) => row.id !== 'gemini-3.8-flash')
    return snapshot
  }
  const gemini = snapshot.models.find((row) => row.id === 'gemini-3.8-flash')
  assert.ok(gemini)
  if (addGroup) {
    snapshot.groups.ratio = { ...snapshot.groups.ratio, 'vip-text-2026': 1.2 }
    snapshot.groups.usable = { ...snapshot.groups.usable, 'vip-text-2026': 'Dynamic Text VIP' }
    gemini.enableGroups = [...new Set([...(gemini.enableGroups ?? []), 'vip-text-2026'])]
    gemini.groupOrder = [...new Set([...(gemini.groupOrder ?? []), 'vip-text-2026'])]
  }
  return snapshot
}

describe('text execution single-call gateway snapshot propagation', () => {
  const dynamicGroup = 'vip-text-2026'

  it('accepts a newly published official group from the live snapshot without input.snapshot', async () => {
    const fresh = buildTextSnapshotVariant({ addGroup: true, generatedAt: '2026-12-26T02:00:00.000Z' })
    const variants = [
      { label: 'inline', req: { model: `gemini-3.8-flash@${dynamicGroup}` } },
      { label: 'group', req: { model: 'gemini-3.8-flash', group: dynamicGroup } },
      { label: 'allowedGroups', req: { model: 'gemini-3.8-flash', allowedGroups: [dynamicGroup] } },
    ]
    for (const variant of variants) {
      const requests = []
      let resolverCalls = 0
      setCurrentSnapshotResolver(() => {
        resolverCalls += 1
        return { snapshot: fresh, source: 'remote', digest: 'fresh-digest' }
      })
      try {
        const result = await executeOmnimuxText({
          prompt: `hello ${variant.label}`,
          ...variant.req,
          env: { OMNIMUX_API_KEY: 'sk-snapshot-test' },
          fetcher: async (url, init) => {
            requests.push({
              url: String(url),
              body: JSON.parse(init.body),
            })
            return new Response(JSON.stringify({
              id: 'chatcmpl-dynamic',
              choices: [{ message: { content: `ok-${variant.label}` } }],
            }), { status: 200, headers: { 'content-type': 'application/json' } })
          },
          llm: collectStream([]),
        })
        assert.equal(result.text, `ok-${variant.label}`, variant.label)
        assert.equal(requests.length, 1, variant.label)
        assert.equal(requests[0].body.model, `gemini-3.8-flash@${dynamicGroup}`, variant.label)
        assert.equal(resolverCalls, 1, `${variant.label} must read live snapshot once`)
      } finally {
        resetCurrentSnapshotResolver()
      }
    }
  })

  it('prefers explicit input.snapshot over a stale global resolver with zero global reads', async () => {
    const stale = buildTextSnapshotVariant({ generatedAt: '2026-12-26T00:00:00.000Z' })
    const fresh = buildTextSnapshotVariant({ addGroup: true, generatedAt: '2026-12-26T02:01:00.000Z' })
    const requests = []
    let resolverCalls = 0
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      return { snapshot: stale, source: 'remote', digest: 'stale-digest' }
    })
    try {
      const result = await executeOmnimuxText({
        prompt: 'hello explicit snapshot',
        model: `gemini-3.8-flash@${dynamicGroup}`,
        snapshot: fresh,
        env: { OMNIMUX_API_KEY: 'sk-snapshot-test' },
        fetcher: async (url, init) => {
          requests.push({ body: JSON.parse(init.body) })
          return new Response(JSON.stringify({
            id: 'chatcmpl-explicit',
            choices: [{ message: { content: 'explicit-ok' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        },
        llm: collectStream([]),
      })
      assert.equal(result.text, 'explicit-ok')
      assert.equal(requests.length, 1)
      assert.equal(requests[0].body.model, `gemini-3.8-flash@${dynamicGroup}`)
      assert.equal(resolverCalls, 0)
    } finally {
      resetCurrentSnapshotResolver()
    }
  })

  it('keeps one snapshot across intent check, route resolution, async media probing, and submit guard', async () => {
    const { dir, dest } = pngFile()
    const fresh = buildTextSnapshotVariant({ addGroup: true, generatedAt: '2026-12-26T02:02:00.000Z' })
    const delisted = buildTextSnapshotVariant({ delistGemini: true, generatedAt: '2026-12-26T02:03:00.000Z' })
    let resolverCalls = 0
    let flipped = false
    const requests = []
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      const snap = resolverCalls === 1 && !flipped ? fresh : delisted
      return { snapshot: snap, source: 'remote', digest: snap === fresh ? 'fresh' : 'delisted' }
    })
    try {
      const result = await executeOmnimuxText({
        prompt: 'describe image on dynamic group',
        model: `gemini-3.8-flash@${dynamicGroup}`,
        image: dest,
        env: { OMNIMUX_API_KEY: 'sk-snapshot-test' },
        attachments: {
          async saveImage(data) {
            flipped = true
            return { attachmentId: 'att-1', mediaType: 'image/png', bytes: data.byteLength }
          },
        },
        fetcher: async (url, init) => {
          requests.push({ body: JSON.parse(init.body) })
          return new Response(JSON.stringify({
            id: 'chatcmpl-image',
            choices: [{ message: { content: 'image-ok' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        },
        llm: collectStream([]),
      })
      assert.equal(result.text, 'image-ok')
      assert.equal(requests.length, 1)
      assert.equal(requests[0].body.model, `gemini-3.8-flash@${dynamicGroup}`)
      assert.equal(resolverCalls, 1)
    } finally {
      resetCurrentSnapshotResolver()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the pinned official text lane on one snapshot when the resolver flips mid-call', async () => {
    const fresh = buildTextSnapshotVariant({ addGroup: true, generatedAt: '2026-12-26T02:04:00.000Z' })
    const delisted = buildTextSnapshotVariant({ delistGemini: true, generatedAt: '2026-12-26T02:05:00.000Z' })
    let resolverCalls = 0
    const requests = []
    setCurrentSnapshotResolver(() => {
      resolverCalls += 1
      const snap = resolverCalls === 1 ? fresh : delisted
      return { snapshot: snap, source: 'remote', digest: snap === fresh ? 'fresh' : 'delisted' }
    })
    try {
      const result = await executeOmnimuxText({
        prompt: 'hello pinned dynamic group',
        env: { OMNIMUX_API_KEY: 'sk-snapshot-test' },
        settings: {
          get: (key) => (key === 'omnimux' ? { toolModel: `omnimux:gemini-3.8-flash@${dynamicGroup}` } : undefined),
        },
        fetcher: async (url, init) => {
          requests.push({ body: JSON.parse(init.body) })
          return new Response(JSON.stringify({
            id: 'chatcmpl-pinned',
            choices: [{ message: { content: 'pinned-ok' } }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        },
        llm: collectStream([]),
      })
      assert.equal(result.text, 'pinned-ok')
      assert.equal(result.model, `omnimux:gemini-3.8-flash@${dynamicGroup}`)
      assert.equal(requests.length, 1)
      assert.equal(requests[0].body.model, `gemini-3.8-flash@${dynamicGroup}`)
      assert.equal(resolverCalls, 1)
    } finally {
      resetCurrentSnapshotResolver()
    }
  })

  it('still rejects unknown, unattached ratio-only, and mixed official+BYOK groups', async () => {
    const fresh = buildTextSnapshotVariant({
      addGroup: true,
      extraRatioOnlyGroup: true,
      generatedAt: '2026-12-26T02:06:00.000Z',
    })
    setCurrentSnapshotResolver(() => ({ snapshot: fresh, source: 'remote', digest: 'fresh-guard' }))
    try {
      const cases = [
        { req: { model: 'gemini-3.8-flash@totally-unknown-group' }, code: 'unknown-group' },
        { req: { model: 'gemini-3.8-flash@ratio-only-2026' }, code: 'unknown-group' },
        { req: { model: 'gemini-3.8-flash', allowedGroups: [dynamicGroup, 'byok-custom'] }, code: 'omnimux-invalid-request' },
      ]
      for (const entry of cases) {
        await assert.rejects(
          () => executeOmnimuxText({
            prompt: 'must reject',
            ...entry.req,
            env: { OMNIMUX_API_KEY: 'sk-snapshot-test' },
            fetcher: async () => { throw new Error('HTTP must not be called') },
            llm: collectStream([]),
          }),
          (error) => error instanceof OmnimuxError && error.code === entry.code,
        )
      }
    } finally {
      resetCurrentSnapshotResolver()
    }
  })
})

describe('completeTextViaChat SSE fallback and stream:false contract', () => {
  it('sends stream:false and reassembles fragmented OpenAI SSE JSON across CRLF/LF and headers', async () => {
    const sampleJson = JSON.stringify({
      prompt: '浅灰背景商业棚拍人像',
      subject: '年轻女性',
      composition: '半身平视',
      lighting: '柔和漫射光',
      style_tags: ['写实', '棚拍'],
      negative_hints: '水印',
    }, null, 2)

    // Deterministic seeded PRNG for reproducible chunk boundaries
    let seed = 20261228
    const nextInt = (max) => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed % max
    }

    const variants = [
      { contentType: 'text/event-stream; charset=utf-8', eol: '\n' },
      { contentType: 'text/event-stream', eol: '\r\n' },
      { contentType: 'application/json', eol: '\n' },
      { contentType: '', eol: '\r\n' },
    ]

    for (const { contentType, eol } of variants) {
      const chunks = [
        `: keep-alive${eol}${eol}`,
        `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })}${eol}${eol}`,
      ]
      let cursor = 0
      while (cursor < sampleJson.length) {
        const step = 1 + nextInt(17)
        const piece = sampleJson.slice(cursor, cursor + step)
        cursor += step
        chunks.push(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: piece } }] })}${eol}${eol}`)
      }
      chunks.push(`data: [DONE]${eol}${eol}`)
      const rawSse = chunks.join('')

      let outboundBody = null
      const result = await completeTextViaChat({
        model: 'gemini-4-hydrogen',
        prompt: 'reverse prompt',
        maxTokens: 4096,
        apiKey: 'sk-test-sse-key',
        env: {},
        fetcher: async (_url, init) => {
          outboundBody = JSON.parse(init.body)
          const headers = new Headers()
          if (contentType) headers.set('content-type', contentType)
          return new Response(rawSse, { status: 200, headers })
        },
      })

      assert.equal(outboundBody.stream, false)
      assert.equal(result.mode, 'live')
      assert.equal(result.model, 'gemini-4-hydrogen')
      assert.deepEqual(JSON.parse(result.text), JSON.parse(sampleJson))
    }

    const partsSse = [
      'data: {"choices":[{"delta":{"content":[{"type":"output_text","text":"hello "}]}}]}',
      '',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"world"}]}}]}',
      '',
      'data: [DONE]',
    ].join('\n')
    assert.deepEqual(extractAssistantTextFromSse(partsSse), {
      isSse: true,
      text: 'hello world',
      sawReasoning: false,
      errorPayload: null,
    })
  })

  it('distinguishes reasoning-only SSE responses and mid-stream SSE error payloads', async () => {
    const reasoningOnlySse = [
      'data: {"choices":[{"delta":{"reasoning_content":"analyzing image..."}}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      '',
      'data: [DONE]',
    ].join('\n')
    await assert.rejects(
      () => completeTextViaChat({
        model: 'gemini-4-hydrogen',
        prompt: 'analyze',
        maxTokens: 4096,
        apiKey: 'sk-test-reasoning-key',
        env: {},
        fetcher: async () => new Response(reasoningOnlySse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      }),
      (err) => err instanceof OmnimuxError
        && err.code === 'omnimux-invalid-response'
        && /思考过程/.test(err.message),
    )

    const errorSse = [
      'data: {"error":{"message":"upstream failed Bearer sk-secretvalue12345"}}',
      '',
      'data: [DONE]',
    ].join('\n')
    await assert.rejects(
      () => completeTextViaChat({
        model: 'gemini-4-hydrogen',
        prompt: 'analyze',
        maxTokens: 4096,
        apiKey: 'sk-test-error-key',
        env: {},
        fetcher: async () => new Response(errorSse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      }),
      (err) => err instanceof OmnimuxError
        && err.code === 'omnimux-failed'
        && !err.message.includes('sk-secretvalue12345'),
    )

    const partialThenErrorSse = [
      'data: {"choices":[{"delta":{"content":"{\\"prompt\\":\\"trunc"}}]}',
      '',
      'data: {"error":{"message":"upstream reset"}}',
      '',
      'data: [DONE]',
    ].join('\n')
    await assert.rejects(
      () => completeTextViaChat({
        model: 'gemini-4-hydrogen',
        prompt: 'analyze',
        maxTokens: 4096,
        apiKey: 'sk-test-partial-key',
        env: {},
        fetcher: async () => new Response(partialThenErrorSse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      }),
      (err) => err instanceof OmnimuxError
        && err.code === 'omnimux-failed'
        && /upstream reset/.test(err.message),
    )

    const usageOnlyReasoningSse = [
      'data: {"choices":[],"usage":{"completion_tokens_details":{"reasoning_tokens":128}}}',
      '',
      'data: [DONE]',
    ].join('\n')
    assert.equal(extractAssistantTextFromSse(usageOnlyReasoningSse).sawReasoning, true)

    await assert.rejects(
      () => completeTextViaChat({
        model: 'gemini-4-hydrogen',
        prompt: 'analyze',
        maxTokens: 4096,
        apiKey: 'sk-test-mislabeled-key',
        env: {},
        fetcher: async () => new Response(JSON.stringify({ error: { message: 'bad quota' } }), {
          status: 429,
          headers: { 'content-type': 'text/event-stream' },
        }),
      }),
      (err) => err instanceof OmnimuxError
        && err.code === 'omnimux-failed'
        && /bad quota/.test(err.message),
    )

    const debugLogs = []
    const origDebug = console.debug
    console.debug = (...args) => debugLogs.push(args.map(String).join(' '))
    try {
      assert.equal(extractAssistantTextFromSse('data: Bearer sk-rawsecret999999\n\n').text, '')
      await assert.rejects(
        () => completeTextViaChat({
          model: 'gemini-4-hydrogen',
          prompt: 'analyze',
          maxTokens: 4096,
          apiKey: 'sk-test-debug-key',
          env: {},
          fetcher: async () => new Response('sk-rawsecret999999', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        }),
        (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-response',
      )
      assert.ok(debugLogs.length >= 2)
      assert.equal(debugLogs.some((line) => line.includes('sk-rawsecret999999')), false)
    } finally {
      console.debug = origDebug
    }
  })
})
