import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'
import { writeFile, unlink, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  isLocalMediaSource,
  isRemoteGateway,
  resolveUploadEndpoint,
  determineUploadCategory,
  uploadMediaToGateway,
  resolveMediaDescriptor,
  hostLocalAssetsIfNeeded,
  clearGatewayUploadCache,
} from './gateway-upload.js'
import { executeOmnimuxVideo } from './video.js'

describe('gateway-upload: detection and configuration', () => {
  it('identifies local media sources correctly', () => {
    assert.equal(isLocalMediaSource('/Users/test/photo.png'), true)
    assert.equal(isLocalMediaSource('C:\\Users\\test\\photo.png'), true)
    assert.equal(isLocalMediaSource('C:/Users/test/photo.png'), true)
    assert.equal(isLocalMediaSource('file:///tmp/sample.mp4'), true)
    assert.equal(isLocalMediaSource('asset://character/hero.png'), true)
    assert.equal(isLocalMediaSource('asset://artifact/123.mp4'), true)
    assert.equal(isLocalMediaSource('data:image/png;base64,iVBORw0KGgo='), true)
    assert.equal(isLocalMediaSource('/api/local-file?path=%2Fhome%2Fdev.png'), true)
    assert.equal(isLocalMediaSource('/omnimux-workflow/api/local-file?path=%2Fhome%2Fdev.png'), true)
    assert.equal(isLocalMediaSource('/omnimux/api/media/file?name=refs%2Fabc.png'), true)
    assert.equal(isLocalMediaSource('http://127.0.0.1:45120/omnimux-workflow/api/local-file?path=%2Fhome%2Fdev.png'), true)
    assert.equal(isLocalMediaSource('http://localhost:45120/media/sample.mp4'), true)

    // Public remote URLs are not local
    assert.equal(isLocalMediaSource('https://cdn.example.com/photo.jpg'), false)
    assert.equal(isLocalMediaSource('http://assets.mycompany.org/video.mp4'), false)
    assert.equal(isLocalMediaSource('https://api.omnimux.ai/api/v1/files/download/file_abc123'), false)

    // Empty or non-strings
    assert.equal(isLocalMediaSource(''), false)
    assert.equal(isLocalMediaSource(null), false)
    assert.equal(isLocalMediaSource(undefined), false)
  })

  it('identifies remote gateway vs local development addresses', () => {
    assert.equal(isRemoteGateway('https://api.omnimux.ai/v1'), true)
    assert.equal(isRemoteGateway('https://my-gateway.io/v1'), true)
    assert.equal(isRemoteGateway('http://api.external-cloud.com/v1'), true)

    // Local loopback addresses
    assert.equal(isRemoteGateway('http://127.0.0.1:8000/v1'), false)
    assert.equal(isRemoteGateway('http://localhost:8317/v1'), false)
    assert.equal(isRemoteGateway('http://[::1]:8080/v1'), false)
    assert.equal(isRemoteGateway(''), false)
    assert.equal(isRemoteGateway(undefined), false)
  })

  it('resolves upload endpoint URL correctly', () => {
    assert.equal(resolveUploadEndpoint('https://api.omnimux.ai/v1'), 'https://api.omnimux.ai/v1/files/upload/stream')
    assert.equal(resolveUploadEndpoint('https://api.omnimux.ai/v1/'), 'https://api.omnimux.ai/v1/files/upload/stream')
    assert.equal(resolveUploadEndpoint('https://api.omnimux.ai'), 'https://api.omnimux.ai/v1/files/upload/stream')
  })

  it('determines upload category from MIME type', () => {
    assert.equal(determineUploadCategory('image/png'), 'photos')
    assert.equal(determineUploadCategory('image/jpeg'), 'photos')
    assert.equal(determineUploadCategory('video/mp4'), 'videos')
    assert.equal(determineUploadCategory('video/quicktime'), 'videos')
    assert.equal(determineUploadCategory('audio/mpeg'), 'audios')
    assert.equal(determineUploadCategory('audio/wav'), 'audios')
    assert.equal(determineUploadCategory('application/pdf'), 'files')
  })
})

describe('gateway-upload: upload execution and caching', () => {
  let tmpFile
  const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

  beforeEach(async () => {
    clearGatewayUploadCache()
    tmpFile = join(tmpdir(), `test-asset-${Date.now()}-${Math.random().toString(36).slice(2)}.png`)
    await writeFile(tmpFile, PNG_BYTES)
  })

  it('uploads a local file, sends Authorization and multipart FormData, and caches the result', async () => {
    let fetchCalls = 0
    let lastUrl = ''
    let lastHeaders = {}
    let lastFormData

    const mockFetcher = async (url, init) => {
      fetchCalls += 1
      if (String(url).endsWith('/files/upload/presign')) {
        return new Response(JSON.stringify({ success: false, code: 501, msg: '当前存储后端不支持直传' }), { status: 501 })
      }
      lastUrl = url
      lastHeaders = init.headers
      lastFormData = init.body
      return new Response(JSON.stringify({
        success: true,
        code: 200,
        msg: '文件上传成功',
        data: {
          file_id: 'file_mock_123',
          file_url: 'https://api.omnimux.ai/api/v1/files/download/file_mock_123',
          expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const fileUrl = await uploadMediaToGateway(tmpFile, {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'sk-test-key-123',
      fetcher: mockFetcher,
    })

    assert.equal(fileUrl, 'https://api.omnimux.ai/api/v1/files/download/file_mock_123')
    // One ticket probe that the gateway refused, then the relay upload.
    assert.equal(fetchCalls, 2)
    assert.equal(lastUrl, 'https://api.omnimux.ai/v1/files/upload/stream')
    assert.equal(lastHeaders.Authorization, 'Bearer sk-test-key-123')
    assert.ok(lastFormData instanceof FormData)
    assert.equal(lastFormData.get('upload_path'), 'photos')

    // Second call should hit cache without network
    const callsBeforeCacheHit = fetchCalls
    const cachedUrl = await uploadMediaToGateway(tmpFile, {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'sk-test-key-123',
      fetcher: mockFetcher,
    })
    assert.equal(cachedUrl, 'https://api.omnimux.ai/api/v1/files/download/file_mock_123')
    assert.equal(fetchCalls, callsBeforeCacheHit, 'Cache hit must not invoke fetcher a second time')

    await unlink(tmpFile).catch(() => {})
  })

  it('uploads a data URI successfully', async () => {
    let fetchCalls = 0
    const dataUri = `data:image/png;base64,${PNG_BYTES.toString('base64')}`

    // A gateway without direct-upload tickets answers the probe with 501, so the
    // upload falls back to the relay route: one probe call plus one upload.
    const mockFetcher = async (url) => {
      fetchCalls += 1
      if (String(url).endsWith('/files/upload/presign')) {
        return new Response(JSON.stringify({ success: false, code: 501, msg: '当前存储后端不支持直传' }), { status: 501 })
      }
      return new Response(JSON.stringify({
        success: true,
        code: 200,
        data: {
          file_id: 'file_data_uri_456',
          file_url: 'https://api.omnimux.ai/api/v1/files/download/file_data_uri_456',
        },
      }), { status: 200 })
    }

    const fileUrl = await uploadMediaToGateway(dataUri, {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'sk-test-key',
      fetcher: mockFetcher,
    })

    assert.equal(fileUrl, 'https://api.omnimux.ai/api/v1/files/download/file_data_uri_456')
    assert.equal(fetchCalls, 2)
  })

  it('resolves managed /omnimux/api/media/file references and rejects traversal or symlink escape', async () => {
    const root = await mkdtemp(join(tmpdir(), 'omx-gw-direct-'))
    const outside = await mkdtemp(join(tmpdir(), 'omx-gw-out-'))
    try {
      await mkdir(join(root, 'refs'), { recursive: true })
      const validFile = join(root, 'refs', 'sample.png')
      await writeFile(validFile, PNG_BYTES)
      await writeFile(join(outside, 'secret.png'), PNG_BYTES)
      await symlink(join(outside, 'secret.png'), join(root, 'refs', 'link.png'))

      const desc = await resolveMediaDescriptor(
        '/omnimux/api/media/file?name=' + encodeURIComponent('refs/sample.png'),
        { directMediaOutputDir: root },
      )
      assert.equal(desc.kind, 'file')
      assert.equal(desc.mimeType, 'image/png')
      assert.equal(desc.size, PNG_BYTES.length)

      await assert.rejects(
        () => resolveMediaDescriptor(
          '/omnimux/api/media/file?name=' + encodeURIComponent('../secret.png'),
          { directMediaOutputDir: root },
        ),
        /无法读取受管参考素材文件/,
      )
      await assert.rejects(
        () => resolveMediaDescriptor(
          '/omnimux/api/media/file?name=' + encodeURIComponent('refs/link.png'),
          { directMediaOutputDir: root },
        ),
        /无法读取受管参考素材文件/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('uploads a local-url HTTP asset via fetcher successfully', async () => {
    let fetchCalls = 0
    const localAssetUrl = 'http://127.0.0.1:45120/omnimux/assets/library/preview?id=ast_123&file=fil_456'

    const mockFetcher = async (url) => {
      fetchCalls += 1
      if (String(url) === localAssetUrl) {
        return new Response(PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      if (String(url).endsWith('/files/upload/presign')) {
        return new Response(JSON.stringify({ success: false, code: 501, msg: '当前存储后端不支持直传' }), { status: 501 })
      }
      return new Response(JSON.stringify({
        success: true,
        code: 200,
        data: {
          file_id: 'file_local_url_789',
          file_url: 'https://api.omnimux.ai/api/v1/files/download/file_local_url_789',
        },
      }), { status: 200 })
    }

    const fileUrl = await uploadMediaToGateway(localAssetUrl, {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'sk-test-key',
      fetcher: mockFetcher,
    })

    assert.equal(fileUrl, 'https://api.omnimux.ai/api/v1/files/download/file_local_url_789')
    assert.equal(fetchCalls, 3) // 1 to fetch local URL + 1 presign probe + 1 relay upload
  })

  it('throws typed asset-not-found when local file does not exist', async () => {
    await assert.rejects(
      () => uploadMediaToGateway('/non/existent/path/never_exists.png', {
        baseUrl: 'https://api.omnimux.ai/v1',
        apiKey: 'sk-test',
      }),
      (err) => err?.code === 'asset-not-found',
    )
  })

  it('throws typed upload-failed when gateway returns error status', async () => {
    const mockFetcher = async () => new Response(JSON.stringify({
      code: 400,
      msg: 'Invalid format',
    }), { status: 400 })

    await assert.rejects(
      () => uploadMediaToGateway(tmpFile, {
        baseUrl: 'https://api.omnimux.ai/v1',
        apiKey: 'sk-test',
        fetcher: mockFetcher,
      }),
      (err) => err?.code === 'upload-failed',
    )

    await unlink(tmpFile).catch(() => {})
  })
})

describe('gateway-upload: payload interception (hostLocalAssetsIfNeeded)', () => {
  let tmpImg
  let tmpVid
  const PNG = Buffer.from('iVBORw0KGgoAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

  beforeEach(async () => {
    clearGatewayUploadCache()
    tmpImg = join(tmpdir(), `test-img-${Date.now()}.png`)
    tmpVid = join(tmpdir(), `test-vid-${Date.now()}.mp4`)
    await writeFile(tmpImg, PNG)
    await writeFile(tmpVid, Buffer.from('mock video bytes'))
  })

  it('replaces all local media paths in vendor payload with gateway URLs while preserving remote URLs', async () => {
    const uploadedMap = new Map()

    const mockFetcher = async (url, init) => {
      const fd = init.body
      const path = fd.get('upload_path')
      const id = `file_${path}_${Math.random().toString(36).slice(2, 8)}`
      const resultUrl = `https://api.omnimux.ai/api/v1/files/download/${id}`
      return new Response(JSON.stringify({
        success: true,
        code: 200,
        data: { file_url: resultUrl },
      }), { status: 200 })
    }

    const payload = {
      prompt: 'a cinematic test scene',
      duration: 5,
      aspect_ratio: '16:9',
      image_urls: [
        tmpImg,
        'https://cdn.remote.com/existing_image.jpg',
      ],
      video_urls: [
        tmpVid,
        'https://cdn.remote.com/existing_video.mp4',
      ],
      image_with_roles: [
        { url: tmpImg, role: 'first_frame' },
        { url: 'https://cdn.remote.com/last.png', role: 'last_frame' },
      ],
      image: tmpImg,
      image_tail: 'https://cdn.remote.com/tail.png',
    }

    const hosted = await hostLocalAssetsIfNeeded(payload, {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'sk-test',
      fetcher: mockFetcher,
    })

    // Assert local image_urls[0] was uploaded
    assert.match(hosted.image_urls[0], /^https:\/\/api\.omnimux\.ai\/api\/v1\/files\/download\/file_photos_/)
    // Assert remote image_urls[1] remained untouched
    assert.equal(hosted.image_urls[1], 'https://cdn.remote.com/existing_image.jpg')

    // Assert local video_urls[0] was uploaded
    assert.match(hosted.video_urls[0], /^https:\/\/api\.omnimux\.ai\/api\/v1\/files\/download\/file_videos_/)
    assert.equal(hosted.video_urls[1], 'https://cdn.remote.com/existing_video.mp4')

    // Assert image_with_roles
    assert.match(hosted.image_with_roles[0].url, /^https:\/\/api\.omnimux\.ai\/api\/v1\/files\/download\/file_photos_/)
    assert.equal(hosted.image_with_roles[0].role, 'first_frame')
    assert.equal(hosted.image_with_roles[1].url, 'https://cdn.remote.com/last.png')

    // Assert single image fields
    assert.match(hosted.image, /^https:\/\/api\.omnimux\.ai\/api\/v1\/files\/download\/file_photos_/)
    assert.equal(hosted.image_tail, 'https://cdn.remote.com/tail.png')

    // Assert prompt & parameters remained untouched
    assert.equal(hosted.prompt, 'a cinematic test scene')
    assert.equal(hosted.duration, 5)
    assert.equal(hosted.aspect_ratio, '16:9')

    await unlink(tmpImg).catch(() => {})
    await unlink(tmpVid).catch(() => {})
  })

  it('hosts local audio_url and references[].audio_url for speech/voice_clone payloads while keeping remote URLs intact', async () => {
    clearGatewayUploadCache()
    const tmpAudio = join(tmpdir(), `gw-upload-audio-${Date.now()}.wav`)
    await writeFile(tmpAudio, Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00', 'binary'))
    const mockFetcher = async (_url, init) => {
      const fd = init.body
      const path = fd.get('upload_path')
      const resultUrl = `https://api.omnimux.ai/api/v1/files/download/file_${path}_ref1`
      return new Response(
        JSON.stringify({ success: true, code: 200, data: { file_url: resultUrl } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    try {
      const hosted = await hostLocalAssetsIfNeeded(
        {
          input: 'Hello world',
          audio_url: tmpAudio,
          references: [
            { audio_url: tmpAudio },
            { audio_url: 'https://cdn.remote.com/voice.wav' },
          ],
        },
        {
          baseUrl: 'https://api.omnimux.ai/v1',
          apiKey: 'sk-test',
          fetcher: mockFetcher,
        },
      )
      assert.match(hosted.audio_url, /^https:\/\/api\.omnimux\.ai\/api\/v1\/files\/download\/file_/)
      assert.match(hosted.references[0].audio_url, /^https:\/\/api\.omnimux\.ai\/api\/v1\/files\/download\/file_/)
      assert.equal(hosted.references[1].audio_url, 'https://cdn.remote.com/voice.wav')
    } finally {
      await unlink(tmpAudio).catch(() => {})
    }
  })

  it('hosts only official H3 metadata slots and reuses existing uploads within the same payload', async () => {
    const audio = 'data:audio/wav;base64,AA=='
    const remote = 'https://existing.example.test/last.png'
    const hits = []
    const fetcher = async (url, init) => {
      if (url.endsWith('/files/upload/presign')) return new Response(null, { status: 404 })
      assert.ok(url.endsWith('/files/upload/stream'))
      const category = init.body.get('upload_path')
      hits.push(category)
      return Response.json({ data: {
        file_url: `https://files.example.test/${category}`,
        expires_at: new Date(Date.now() + 15_000).toISOString(),
      } })
    }
    const options = { fetcher, baseUrl: 'https://gateway.example.test/v1', apiKey: 'test-only' }
    const metadata = {
      ref_image_0: tmpImg, ref_image_10: remote, first_frame: tmpImg, last_frame: remote,
      ref_audio_0: audio, audio_duration: 5, ref_audio_0_extra: '/tmp/unknown.wav',
      nested: { ref_image_0: '/tmp/ignored.png' },
    }
    try {
      assert.deepEqual((await hostLocalAssetsIfNeeded({ metadata }, options)).metadata, metadata)
      assert.deepEqual(hits, [])

      const input = { audio_urls: [audio], metadata }
      const result = await hostLocalAssetsIfNeeded(input, { ...options, hostH3Metadata: true })
      assert.deepEqual(hits, ['audios', 'photos'])
      assert.deepEqual(result.metadata, {
        ...metadata, ref_image_0: 'https://files.example.test/photos', first_frame: 'https://files.example.test/photos',
        ref_audio_0: 'https://files.example.test/audios',
      })
      assert.deepEqual(result.audio_urls, [result.metadata.ref_audio_0])
      assert.equal(input.metadata.ref_audio_0, audio)
    } finally {
      await Promise.all([unlink(tmpImg), unlink(tmpVid)])
    }
  })
})

describe('gateway-upload: end-to-end media integration', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

  it('submits official H3 with both hosted references when given local image and driving audio', async (t) => {
    clearGatewayUploadCache()
    const home = await mkdtemp(join(tmpdir(), 'h3-lipsync-upload-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    t.after(async () => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      await rm(home, { recursive: true, force: true })
    })

    const image = join(home, 'face.png')
    const audio = join(home, 'voice.wav')
    // Five seconds of mono, 16-bit PCM at 8 kHz.
    const wav = Buffer.alloc(44 + 5 * 16_000)
    wav.write('RIFF', 0)
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(8_000, 24)
    wav.writeUInt32LE(16_000, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(wav.length - 44, 40)
    await Promise.all([writeFile(image, PNG), writeFile(audio, wav)])

    const uploads = []
    const submits = []
    const hosted = { photos: 'https://files.example.test/face.png', audios: 'https://files.example.test/voice.wav' }
    const fetcher = async (url, init) => {
      assert.equal(init.method, 'POST')
      if (url.endsWith('/files/upload/presign')) return new Response(null, { status: 501 })
      if (url.endsWith('/files/upload/stream')) {
        const category = init.body.get('upload_path')
        assert.ok(category === 'photos' || category === 'audios')
        uploads.push(category)
        return Response.json({ data: {
          file_url: category === 'photos' ? hosted.photos : hosted.audios,
          expires_at: new Date(Date.now() + 15_000).toISOString(),
        } })
      }
      assert.ok(url.endsWith('/v1/tasks/autodl'))
      submits.push(JSON.parse(init.body))
      return Response.json({ data: { task_id: 'fixture-local-h3' } })
    }
    const result = await executeOmnimuxVideo({
      model: 'minimax-h3-video', operation: 'digital_human', prompt: '', duration: 5, resolution: '768p',
      image, audioTrack: { pathOrUrl: audio }, dest: join(home, 'out.mp4'),
      fetcher, env: { OMNIMUX_API_KEY: 'sk-test-only' }, wait: false,
    })
    assert.equal(result.mode, 'submitted')
    assert.equal(result.taskId, 'fixture-local-h3')
    assert.deepEqual(uploads.sort(), ['audios', 'photos'])
    assert.equal(submits.length, 1)
    assert.equal(Object.hasOwn(submits[0], 'prompt'), false)
    assert.equal(JSON.stringify(submits[0]).includes(home), false)
    assert.deepEqual(submits[0].metadata, {
      ref_image_0: hosted.photos, ref_audio_0: hosted.audios, audio_duration: 5,
    })
  })

  it('executeOmnimuxVideo automatically hosts local image when uploadLocalAssets is enabled', async () => {
    clearGatewayUploadCache()
    const tmpImg = join(tmpdir(), `test-e2e-${Date.now()}.png`)
    await writeFile(tmpImg, PNG)

    let uploadedCount = 0
    let runtimeCalledInput = null

    const mockFetcher = async (url, init) => {
      if (url.includes('/files/upload/stream')) {
        uploadedCount += 1
        return new Response(JSON.stringify({
          success: true,
          code: 200,
          data: { file_url: 'https://api.omnimux.ai/api/v1/files/download/file_e2e_photo' },
        }), { status: 200 })
      }
      throw new Error(`Unexpected URL in mockFetcher: ${url}`)
    }

    const mockRuntime = {
      execute: async (call) => {
        runtimeCalledInput = call.input
        return {
          status: 'submitted',
          taskId: 'task-e2e-123',
          outputs: [],
        }
      },
    }

    const result = await executeOmnimuxVideo({
      prompt: 'a running cat',
      dest: join(tmpdir(), `out-${Date.now()}.mp4`),
      // #3516：minimax-h3 仅登记不上架；first_frame 由在架的 seedance-2-5 承载。
      model: 'seedance-2-5',
      operation: 'first_frame',
      image: tmpImg,
      env: { OMNIMUX_API_KEY: 'sk-test-e2e' },
      fetcher: mockFetcher,
      runtime: mockRuntime,
      uploadLocalAssets: true,
      wait: false,
    })

    assert.equal(result.mode, 'submitted')
    assert.equal(result.taskId, 'task-e2e-123')
    assert.equal(uploadedCount, 1, 'Local image must trigger exactly 1 upload')
    assert.ok(runtimeCalledInput, 'Runtime execute must have been called')
    assert.equal(runtimeCalledInput.image_with_roles[0].url, 'https://api.omnimux.ai/api/v1/files/download/file_e2e_photo')

    await unlink(tmpImg).catch(() => {})
  })

  it('rejects malformed or escaping asset:// URIs in resolveMediaDescriptor', async () => {
    for (const uri of [
      'asset://../secret.json',
      'asset://unknown/hero.png',
      'asset://character/../../.env',
      'asset://character/%2e%2e/.env',
      'asset://character//etc/passwd',
      'asset:character/hero.png',
    ]) {
      await assert.rejects(
        () => resolveMediaDescriptor(uri),
        (err) => err?.code === 'omnimux-invalid-request',
        `expected reject for ${uri}`,
      )
    }

    const fakeHome = await mkdtemp(join(tmpdir(), 'omx-gw-asset-home-'))
    const outside = await mkdtemp(join(tmpdir(), 'omx-gw-asset-out-'))
    const prevDsh = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = fakeHome
      await mkdir(join(fakeHome, 'omnimux', 'assets', 'character'), { recursive: true })
      const secret = join(outside, 'secret.png')
      await writeFile(secret, PNG)
      await symlink(secret, join(fakeHome, 'omnimux', 'assets', 'character', 'escape.png'))
      await assert.rejects(
        () => resolveMediaDescriptor('asset://character/escape.png'),
        (err) => err?.code === 'omnimux-invalid-request',
      )
    } finally {
      if (prevDsh === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDsh
      await rm(fakeHome, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })
})
