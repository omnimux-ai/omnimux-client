import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'
import { makeClipT } from './i18n/translate.js'
import { zh } from './i18n/zh-CN.js'

const clientDir = dirname(fileURLToPath(import.meta.url))
const vendorDir = join(clientDir, 'openreel')
const bundleDir = mkdtempSync(join(tmpdir(), 'clip-host-proxy-test-'))
const outfile = join(bundleDir, 'bundle.mjs')

await build({
  stdin: {
    contents: `
      export {
        getHostProxyStatus,
        probeHostProxyCapabilities,
        requestHostProxy,
        resetHostProxyCacheForTest,
        resolveHostOrBrowserProxy,
        subscribeHostProxyStatus,
      } from './live/host-proxy.js';
      export {
        getHydratedSystemMemoryBytes,
        hydrateHostSystemMemory,
        resetHostSystemMemoryCacheForTest,
      } from './live/host-memory.js';
      export { computeProxyCacheBytes } from './openreel/web/services/preview-proxy-cache.ts';
      export { decoderLimitMessage } from './openreel/web/components/editor/preview/decoder-refusals.ts';
    `,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  outfile,
  platform: 'node',
  format: 'esm',
  alias: {
    '@openreel/core': join(vendorDir, 'core'),
    '@openreel/ui': join(vendorDir, 'ui'),
    '@openreel/agent': join(vendorDir, 'agent'),
    '@openreel/creation-schema': join(vendorDir, 'creation-schema'),
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: { 'import.meta.env': '{}' },
})

const mod = await import(pathToFileURL(outfile).href)
after(() => rmSync(bundleDir, { recursive: true, force: true }))

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

function collectTLiterals(filePath) {
  const sourceText = readFileSync(filePath, 'utf8')
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.JS
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind)
  const literals = []
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const isT = (ts.isIdentifier(callee) && callee.text === 't')
        || (ts.isCallExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'clipNow')
      if (isT && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        literals.push(node.arguments[0].text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return literals
}

describe('host-proxy bridge and memory hydration', () => {
  it('probeHostProxyCapabilities caches resolved states and retries after offline', async () => {
    mod.resetHostProxyCacheForTest()
    const seen = []
    const listener = (s) => seen.push(s.status)
    const off = mod.subscribeHostProxyStatus(listener)

    let calls = 0
    const offline = await mod.probeHostProxyCapabilities({
      fetcher: async () => {
        calls += 1
        throw new TypeError('offline')
      },
    })
    assert.equal(offline.status, 'offline')
    assert.equal(calls, 1)

    const ok = await mod.probeHostProxyCapabilities({
      fetcher: async () => new Response(JSON.stringify({ available: true, presets: ['low', 'medium', 'high'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    assert.equal(ok.status, 'available')
    assert.equal(calls, 1)

    let cachedCalls = 0
    const cached = await mod.probeHostProxyCapabilities({
      fetcher: async () => {
        cachedCalls += 1
        return new Response('{}', { status: 500 })
      },
    })
    assert.equal(cached.status, 'available')
    assert.equal(cachedCalls, 0)

    const missing = await mod.probeHostProxyCapabilities({
      force: true,
      fetcher: async () => new Response(JSON.stringify({ available: false, reason: 'ffmpeg-missing', runtimeHint: 'Install FFmpeg' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    assert.equal(missing.status, 'ffmpeg-missing')
    assert.equal(missing.runtimeHint, 'Install FFmpeg')

    // Force-retrying from ffmpeg-missing back to available must replace the cached promise.
    const recovered = await mod.probeHostProxyCapabilities({
      force: true,
      fetcher: async () => new Response(JSON.stringify({ available: true, presets: ['low', 'medium', 'high'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    assert.equal(recovered.status, 'available')
    let afterRecoverCalls = 0
    const cachedRecovered = await mod.probeHostProxyCapabilities({
      fetcher: async () => {
        afterRecoverCalls += 1
        return new Response(JSON.stringify({ available: false, reason: 'ffmpeg-missing' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    assert.equal(cachedRecovered.status, 'available')
    assert.equal(afterRecoverCalls, 0)

    assert.ok(seen.includes('offline'))
    assert.ok(seen.includes('available'))
    assert.ok(seen.includes('ffmpeg-missing'))
    off()
  })

  it('requestHostProxy falls back on real 400 media_missing and throws on 401/403/504/TimeoutError', async () => {
    mod.resetHostProxyCacheForTest()
    const sampleMp4 = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])], { type: 'video/mp4' })
    const file = new File([sampleMp4], 'demo.mp4', { type: 'video/mp4' })

    const calls = []
    const fallback400 = await mod.requestHostProxy({
      projectId: 'proj_1',
      mediaId: 'med_local',
      file,
      preset: 'medium',
      fetcher: async (url) => {
        calls.push(url)
        if (url.includes('/projects/proj_1/media/med_local/proxy')) {
          return new Response(JSON.stringify({ error: 'media_missing', message: 'missing source' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(sampleMp4, {
          status: 200,
          headers: { 'Content-Type': 'video/mp4', 'X-Clip-Proxy-Cached': '0' },
        })
      },
    })
    assert.equal(calls.length, 2)
    assert.equal(fallback400.status, 'ok')

    const cacheOnly400 = await mod.requestHostProxy({
      projectId: 'proj_1',
      mediaId: 'med_local',
      cacheOnly: true,
      fetcher: async () => new Response(JSON.stringify({ error: 'media_missing', message: 'missing source' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    assert.equal(cacheOnly400.status, 'not-cached')

    for (const status of [401, 403, 504]) {
      await assert.rejects(
        () => mod.requestHostProxy({
          projectId: 'proj_1',
          mediaId: 'med_1',
          file,
          fetcher: async () => new Response(JSON.stringify({ error: status === 504 ? 'proxy-transcode-timeout' : 'unauthorized' }), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
        }),
        Error,
      )
    }

    await assert.rejects(
      () => mod.requestHostProxy({
        projectId: 'proj_1',
        mediaId: 'med_1',
        file,
        fetcher: async () => {
          const err = new Error('timed out')
          err.name = 'TimeoutError'
          throw err
        },
      }),
      /timed out/i,
    )
  })

  it('resolveHostOrBrowserProxy never invokes FFmpeg fallback on ffmpeg-missing and skips upload when already known missing', async () => {
    const sampleMp4 = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: 'video/mp4' })
    const file = new File([sampleMp4], 'demo.mp4', { type: 'video/mp4' })

    // Case 1: Host returns ffmpeg-missing -> tries WebCodecs only, never calls fallback.
    let fallbackCalls = 0
    let browserCalls = 0
    await assert.rejects(
      () => mod.resolveHostOrBrowserProxy({
        getStatus: () => ({ status: 'available', runtimeHint: null }),
        requestProxy: async () => ({ status: 'ffmpeg-missing', runtimeHint: 'brew install ffmpeg' }),
        generateBrowserNative: async () => {
          browserCalls += 1
          return null
        },
        generateFallback: async () => {
          fallbackCalls += 1
          return sampleMp4
        },
        file,
        preset: 'medium',
      }),
      /Local FFmpeg is unavailable/,
    )
    assert.equal(browserCalls, 1)
    assert.equal(fallbackCalls, 0)

    // Case 2: Status already ffmpeg-missing -> skips requestProxy upload completely.
    let uploadCalls = 0
    const browserResult = await mod.resolveHostOrBrowserProxy({
      getStatus: () => ({ status: 'ffmpeg-missing', runtimeHint: 'brew install ffmpeg' }),
      requestProxy: async () => {
        uploadCalls += 1
        return { status: 'ok', blob: sampleMp4 }
      },
      generateBrowserNative: async () => sampleMp4,
      generateFallback: async () => {
        fallbackCalls += 1
        return sampleMp4
      },
      file,
      preset: 'low',
    })
    assert.equal(uploadCalls, 0)
    assert.equal(fallbackCalls, 0)
    assert.equal(browserResult, sampleMp4)

    // Case 3: Host offline -> uses fallback.
    const offlineFallback = await mod.resolveHostOrBrowserProxy({
      getStatus: () => ({ status: 'unknown', runtimeHint: null }),
      requestProxy: async () => ({ status: 'offline' }),
      generateFallback: async () => {
        fallbackCalls += 1
        return sampleMp4
      },
      file,
      preset: 'medium',
    })
    assert.equal(fallbackCalls, 1)
    assert.equal(offlineFallback, sampleMp4)
  })

  it('requestHostProxy prefers project route, falls back to upload on 404, handles ffmpeg-missing and cacheOnly', async () => {
    mod.resetHostProxyCacheForTest()
    const sampleMp4 = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])], { type: 'video/mp4' })
    const file = new File([sampleMp4], 'demo.mp4', { type: 'video/mp4' })

    const urls = []
    const fallbackRes = await mod.requestHostProxy({
      projectId: 'proj_1',
      mediaId: 'med_1',
      file,
      preset: 'low',
      fetcher: async (url) => {
        urls.push(url)
        if (url.includes('/projects/proj_1/media/med_1/proxy')) {
          return new Response(JSON.stringify({ error: 'media-not-found', message: 'missing' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(sampleMp4, {
          status: 200,
          headers: {
            'Content-Type': 'video/mp4',
            'X-Clip-Proxy-Cached': '0',
            'X-Clip-Proxy-Width': '540',
            'X-Clip-Proxy-Height': '960',
            'X-Content-SHA256': 'a'.repeat(64),
          },
        })
      },
    })
    assert.equal(urls.length, 2)
    assert.match(urls[0], /\/projects\/proj_1\/media\/med_1\/proxy\?preset=low/)
    assert.match(urls[1], /\/media\/proxy\?preset=low/)
    assert.equal(fallbackRes.status, 'ok')
    assert.equal(fallbackRes.width, 540)
    assert.equal(fallbackRes.height, 960)
    assert.equal(fallbackRes.cached, false)

    const cacheOnlyMiss = await mod.requestHostProxy({
      projectId: 'proj_1',
      mediaId: 'med_1',
      cacheOnly: true,
      fetcher: async () => new Response(JSON.stringify({ error: 'proxy-not-cached' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    assert.equal(cacheOnlyMiss.status, 'not-cached')

    const missing = await mod.requestHostProxy({
      projectId: 'proj_1',
      mediaId: 'med_1',
      file,
      fetcher: async () => new Response(JSON.stringify({ error: 'ffmpeg-missing', message: 'missing', details: { runtimeHint: 'brew install ffmpeg' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    assert.equal(missing.status, 'ffmpeg-missing')
    assert.equal(mod.getHostProxyStatus().status, 'ffmpeg-missing')
  })

  it('getHydratedSystemMemoryBytes scales proxy cache above web default', async () => {
    mod.resetHostSystemMemoryCacheForTest()
    assert.equal(mod.getHydratedSystemMemoryBytes(), null)
    const ram48 = 48 * 1024 ** 3
    await mod.hydrateHostSystemMemory({
      request: async () => ({ systemMemoryBytes: ram48 }),
      apply: () => {},
    })
    assert.equal(mod.getHydratedSystemMemoryBytes(), ram48)
    assert.ok(mod.computeProxyCacheBytes(mod.getHydratedSystemMemoryBytes(), true) >= 1024 * 1024 * 1024)
  })
})

describe('Chinese decoder-limit notices, proxy copy cleanup, and UI seams', () => {
  it('translates all 3 decoder-limit messages and fixed proxy terms without mid-dots', () => {
    const tZh = makeClipT('zh')
    for (const fallback of [null, 'queued', 'proxies-off']) {
      const src = mod.decoderLimitMessage(fallback)
      const translated = tZh(src)
      assert.notEqual(translated, src, `decoderLimitMessage(${fallback}) must have Chinese translation`)
      assert.match(translated, /已达解码上限/)
      assert.doesNotMatch(translated, /[·•]/)
    }

    assert.equal(zh['Full res'], '全画质')
    assert.equal(zh['Proxies on'], '代理预览已开启')
    assert.equal(zh['Proxies off'], '代理预览已关闭')
    assert.equal(zh['Proxies and ingest'], '代理与导入')
    assert.equal(zh['Proxies attached'], '代理已关联')
    assert.equal(zh['Attach proxies'], '关联代理')
    assert.equal(zh['Proxy ready ·'], '代理已就绪')
  })

  it('PreviewPlaybackMenu, DecoderLimitNotice, and ProxyToggleButton have complete zh keys and zero mid-dots or duplicate native titles', () => {
    const files = [
      join(clientDir, 'preview', 'PreviewPlaybackMenu.jsx'),
      join(clientDir, 'preview', 'DecoderLimitNotice.jsx'),
      join(vendorDir, 'web', 'components', 'editor', 'preview', 'ProxyToggleButton.tsx'),
    ]
    const tEn = makeClipT('en')
    const tZh = makeClipT('zh')
    for (const file of files) {
      const stripped = stripComments(readFileSync(file, 'utf8'))
      assert.equal(/\btitle=/.test(stripped), false, `${file} must not use native title attribute`)
      assert.equal(stripped.includes('·'), false, `${file} must not contain middle dot`)
      for (const literal of collectTLiterals(file)) {
        assert.equal(Object.hasOwn(zh, literal), true, `${file} missing zh dictionary key: ${literal}`)
        assert.doesNotMatch(tZh(literal), /[·•]/)
        assert.doesNotMatch(tEn(literal), /[·•]/)
      }
    }
  })

  it('Preview.tsx preserves Pro-only header contract while mounting Simple-mode playback popover and DecoderLimitNotice', () => {
    const previewSrc = stripComments(readFileSync(join(vendorDir, 'web', 'components', 'editor', 'Preview.tsx'), 'utf8'))
    assert.match(previewSrc, /workspace-preview-header" data-clip-pro-only="true"/)
    assert.match(previewSrc, /<div\s+data-preview-tools[^>]*>\s*<PreviewPlaybackMenu\s*\/>/)
    assert.match(previewSrc, /<DecoderLimitNotice\b/)
    const menuSrc = stripComments(readFileSync(join(clientDir, 'preview', 'PreviewPlaybackMenu.jsx'), 'utf8'))
    assert.match(menuSrc, /data-clip-simple-only="true"/)
    const storeSrc = stripComments(readFileSync(join(vendorDir, 'web', 'stores', 'preview-proxy-store.ts'), 'utf8'))
    assert.match(storeSrc, /resolveHostOrBrowserProxy/)
    assert.match(storeSrc, /requestHostProxy/)
  })
})
