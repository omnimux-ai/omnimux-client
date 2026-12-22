import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import {
  clearGatewayUploadCache,
  MAX_UPLOAD_CACHE_ENTRIES,
  uploadMediaToGateway,
} from './gateway-upload.js'
import {
  decodeMediaDataUri,
  detectImageMagic,
  fetchPublicRemoteMedia,
  fetchPublicRemoteResponse,
  isPublicMediaUrl,
  readLocalMediaFile,
  unwrapLocalAssetUrl,
} from './source-loader.js'
import { probeTextAudio } from '../text/audio.js'
import { probeRemoteDocument, probeTextDocument } from '../text/document.js'
import { mediaFromMagic, probeTextImage } from '../text/image.js'
import { probeTextVideo } from '../text/video.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])
const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00])
const PDF = Buffer.from('%PDF-1.7\n%%EOF\n')

function makeMockRequest(handler) {
  return (url, opts, onResponse) => {
    const req = new EventEmitter()
    req.end = () => {
      const incoming = new PassThrough()
      handler(url, opts, incoming, req)
      onResponse(incoming)
    }
    return req
  }
}

describe('media/source-loader unification & SSRF hardening (#875)', () => {
  it('unwraps viewer and local-file proxy URLs while preserving external URLs', () => {
    const encodedPath = Buffer.from('/tmp/sample-photo.png', 'utf8').toString('base64url')
    assert.equal(unwrapLocalAssetUrl(`/omnimux-viewer/asset?p=${encodedPath}`), '/tmp/sample-photo.png')
    assert.equal(unwrapLocalAssetUrl(`http://127.0.0.1:43120/omnimux-viewer/asset?p=${encodedPath}`), '/tmp/sample-photo.png')
    assert.equal(unwrapLocalAssetUrl('/api/local-file?path=%2Ftmp%2Fclip.mp4'), '/tmp/clip.mp4')
    assert.equal(unwrapLocalAssetUrl('http://localhost:45120/omnimux-workflow/api/local-file?path=%2Ftmp%2Fdoc.pdf'), '/tmp/doc.pdf')
    assert.equal(unwrapLocalAssetUrl('https://cdn.example.com/path?next=http://localhost/api/local-file?path=/etc/passwd'), 'https://cdn.example.com/path?next=http://localhost/api/local-file?path=/etc/passwd')
    assert.equal(unwrapLocalAssetUrl('/tmp/plain-file.png'), '/tmp/plain-file.png')
  })

  it('classifies public HTTP(S) URLs and rejects loopback/private/single-label/credentialed URLs', () => {
    for (const ok of [
      'https://cdn.example.com/a.png',
      'http://8.8.8.8/file.bin',
      'https://[2606:4700:4700::1111]/asset.mp4',
    ]) {
      assert.equal(isPublicMediaUrl(ok), true, `expected ${ok} to be public`)
    }
    for (const bad of [
      '',
      null,
      '/tmp/local.png',
      'http://127.0.0.1/a.png',
      'http://[::1]/a.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost/a.png',
      'http://nas/a.mp3',
      'https://user:pass@cdn.example.com/a.png',
      'file:///tmp/a.png',
    ]) {
      assert.equal(isPublicMediaUrl(bad), false, `expected ${bad} to be rejected`)
    }
  })

  it('rejects private/loopback URLs and 302 redirects to metadata IPs across all text loaders', async () => {
    const redirectOnce = (targetLocation) => {
      let calls = 0
      const fetcher = async () => {
        calls += 1
        return new Response(null, {
          status: 302,
          headers: { location: targetLocation },
        })
      }
      return { fetcher, getCalls: () => calls }
    }

    await assert.rejects(
      () => probeTextImage('http://127.0.0.1:8080/a.png', { attachments: {} }),
      /not a public http\(s\) host/i,
    )
    const imgRedir = redirectOnce('http://169.254.169.254/latest/meta-data/')
    await assert.rejects(
      () => probeTextImage('https://cdn.example.com/a.png', { attachments: {}, fetcher: imgRedir.fetcher }),
      /not a public http\(s\) host/i,
    )
    assert.equal(imgRedir.getCalls(), 1)

    await assert.rejects(
      () => probeTextVideo('http://169.254.169.254/video.mp4'),
      /not a public http\(s\) host/i,
    )
    const vidRedir = redirectOnce('http://127.0.0.1/internal.mp4')
    await assert.rejects(
      () => probeTextVideo('https://cdn.example.com/v.webm', { fetcher: vidRedir.fetcher }),
      /not a public http\(s\) host/i,
    )
    assert.equal(vidRedir.getCalls(), 1)

    await assert.rejects(
      () => probeTextAudio('http://[::1]/a.mp3'),
      /not a public http\(s\) host/i,
    )
    const audRedir = redirectOnce('http://169.254.169.254/audio.mp3')
    await assert.rejects(
      () => probeTextAudio('https://cdn.example.com/a.mp3', { fetcher: audRedir.fetcher }),
      /not a public http\(s\) host/i,
    )
    assert.equal(audRedir.getCalls(), 1)

    await assert.rejects(
      () => probeTextDocument('http://10.0.0.1/secret.pdf'),
      /not a public http\(s\) host/i,
    )
    const docRedir = redirectOnce('http://127.0.0.1/secret.pdf')
    await assert.rejects(
      () => probeTextDocument('https://cdn.example.com/a.pdf', { fetcher: docRedir.fetcher }),
      /not a public http\(s\) host/i,
    )
    assert.equal(docRedir.getCalls(), 1)

    await assert.rejects(
      () => probeRemoteDocument('http://127.0.0.1/brief.pdf'),
      /public http\(s\) url/i,
    )
    const headRedir = redirectOnce('http://169.254.169.254/brief.pdf')
    await assert.rejects(
      () => probeRemoteDocument('https://cdn.example.com/brief.pdf', { fetcher: headRedir.fetcher }),
      /not a public http\(s\) host/i,
    )
    assert.equal(headRedir.getCalls(), 1)
  })

  it('rejects DNS rebinding and ignores globalThis.fetch to keep IP pinning active in image & document probes', async () => {
    await assert.rejects(
      () => probeTextImage('https://rebind.example.com/a.png', {
        attachments: {},
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
      /non-public IP/i,
    )
    await assert.rejects(
      () => probeRemoteDocument('https://rebind.example.com/brief.pdf', {
        lookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
      /non-public IP/i,
    )

    let pinnedImageIp = null
    const imgImpl = makeMockRequest((_url, opts, incoming) => {
      opts.lookup('cdn.example.com', { all: false }, (_err, ip) => { pinnedImageIp = ip })
      incoming.statusCode = 200
      incoming.headers = { 'content-type': 'image/png' }
      incoming.end(PNG)
    })
    const imgResult = await probeTextImage('https://cdn.example.com/pinned.png', {
      attachments: {},
      fetcher: globalThis.fetch,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      requestImpl: imgImpl,
    })
    assert.equal(pinnedImageIp, '93.184.216.34')
    assert.equal(imgResult.mediaType, 'image/png')

    let pinnedDocIp = null
    const headImpl = makeMockRequest((_url, opts, incoming) => {
      opts.lookup('cdn.example.com', { all: false }, (_err, ip) => { pinnedDocIp = ip })
      incoming.statusCode = 200
      incoming.headers = { 'content-length': '2048' }
      incoming.end()
    })
    const docResult = await probeRemoteDocument('https://cdn.example.com/brief.pdf', {
      fetcher: globalThis.fetch,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      requestImpl: headImpl,
    })
    assert.equal(pinnedDocIp, '93.184.216.34')
    assert.equal(docResult.sizeBytes, 2048)
  })

  it('provides canonical detectImageMagic identity, data URI decoding, and bounded local/remote loading', async (t) => {
    assert.equal(mediaFromMagic, detectImageMagic)
    assert.equal(detectImageMagic(PNG), 'image/png')
    assert.equal(detectImageMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
    assert.equal(detectImageMagic(Buffer.from('GIF89a')), 'image/gif')
    assert.equal(detectImageMagic(Buffer.from('RIFF\0\0\0\0WEBP')), 'image/webp')
    assert.equal(detectImageMagic(Buffer.from([0x42, 0x4d])), 'image/bmp')
    assert.equal(detectImageMagic(Buffer.from([0x49, 0x49, 0x2a, 0x00])), 'image/tiff')
    assert.equal(
      detectImageMagic(Buffer.from('\0\0\0\x18ftypmp42\0\0\0\0isomheic')),
      'image/heic',
    )
    assert.equal(
      detectImageMagic(Buffer.from('\0\0\0\x18ftypmp42\0\0\0\0mif1')),
      'image/heif',
    )

    const decoded = decodeMediaDataUri(`data:video/webm;base64,${WEBM.toString('base64')}`, { requireBase64: true })
    assert.equal(decoded.mediaType, 'video/webm')
    assert.deepEqual(decoded.data, WEBM)

    const dir = mkdtempSync(join(tmpdir(), 'omnimux-source-loader-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const localPdf = join(dir, 'sample.pdf')
    writeFileSync(localPdf, PDF)
    const fileRes = await readLocalMediaFile(`file://${localPdf}`, { maxBytes: 1024 })
    assert.deepEqual(fileRes.data, PDF)
    assert.equal(fileRes.name, 'sample.pdf')

    const { response } = await fetchPublicRemoteResponse('https://cdn.example.com/brief.pdf', {
      method: 'HEAD',
      fetcher: async (_url, init) => {
        assert.equal(init.method, 'HEAD')
        return new Response(null, { status: 200, headers: { 'content-length': '15' } })
      },
    })
    assert.equal(response.headers.get('content-length'), '15')

    const mediaRes = await fetchPublicRemoteMedia('https://cdn.example.com/a.mp3', {
      maxBytes: 1024,
      fetcher: async () => new Response(MP3, { headers: { 'content-type': 'audio/mpeg' } }),
    })
    assert.deepEqual(mediaRes.data, MP3)
  })

  it('bounds gateway uploadCache with LRU eviction at MAX_UPLOAD_CACHE_ENTRIES', async (t) => {
    clearGatewayUploadCache()
    t.after(() => clearGatewayUploadCache())

    const uploadedInputs = []
    let counter = 0
    const mockFetcher = async (url) => {
      if (String(url).endsWith('/files/upload/presign')) {
        return new Response(JSON.stringify({ success: false, code: 501 }), { status: 501 })
      }
      counter += 1
      uploadedInputs.push(counter)
      return new Response(JSON.stringify({
        success: true,
        code: 200,
        data: {
          file_id: `file_${counter}`,
          file_url: `https://api.omnimux.ai/files/${counter}.png`,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const total = MAX_UPLOAD_CACHE_ENTRIES + 1
    const sources = Array.from({ length: total }, (_, idx) => {
      const payload = Buffer.concat([PNG, Buffer.from(`-${idx}`)]).toString('base64')
      return `data:image/png;base64,${payload}`
    })

    for (const src of sources) {
      await uploadMediaToGateway(src, {
        baseUrl: 'https://api.omnimux.ai/v1',
        apiKey: 'fixture-key',
        fetcher: mockFetcher,
      })
    }
    const afterFill = uploadedInputs.length
    assert.equal(afterFill, total)

    // Newest entry must still be cached (no network call)
    await uploadMediaToGateway(sources[total - 1], {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'fixture-key',
      fetcher: mockFetcher,
    })
    assert.equal(uploadedInputs.length, afterFill)

    // Oldest entry (#0) was evicted when #total was inserted, so uploading it hits the mock gateway again
    await uploadMediaToGateway(sources[0], {
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKey: 'fixture-key',
      fetcher: mockFetcher,
    })
    assert.equal(uploadedInputs.length, afterFill + 1)
  })

  it('allows 198.18.0.0/15 fake-IP only for reviewed official and catalog media hosts', async () => {
    const fakeProxyLookup = async () => [{ address: '198.18.31.188', family: 4 }]
    const makePinnedPngImpl = (onIp) => makeMockRequest((_url, opts, incoming) => {
      opts.lookup('assets.omnimux.ai', { all: false }, (_err, ip) => { onIp(ip) })
      incoming.statusCode = 200
      incoming.headers = { 'content-type': 'image/png' }
      incoming.end(PNG)
    })

    for (const url of [
      'https://omnimux.ai/api/reference-templates/portrait/asset/front',
      'https://assets.omnimux.ai/scenes/a.png',
      'https://files.omnimux.ai/asset-catalog/v1/media/a.png',
      'https://lf3-static.bytednsdoc.com/obj/sample/preview.png',
      'https://media.aftermark.ai/a.png',
      'https://media.aftermark.workers.dev/a.png',
    ]) {
      let pinnedIp = null
      const res = await probeTextImage(url, {
        attachments: {},
        fetcher: globalThis.fetch,
        lookup: fakeProxyLookup,
        requestImpl: makePinnedPngImpl((ip) => { pinnedIp = ip }),
      })
      assert.equal(pinnedIp, '198.18.31.188', `expected fake-IP pinned for ${url}`)
      assert.equal(res.mediaType, 'image/png')
    }

    await assert.rejects(
      () => probeTextImage('https://evil.example/a.png', {
        attachments: {},
        fetcher: globalThis.fetch,
        lookup: fakeProxyLookup,
      }),
      /non-public IP/i,
    )
    await assert.rejects(
      () => probeTextImage('https://notomnimux.ai/a.png', {
        attachments: {},
        fetcher: globalThis.fetch,
        lookup: fakeProxyLookup,
      }),
      /non-public IP/i,
    )
    await assert.rejects(
      () => probeTextImage('https://198.18.31.188/a.png', {
        attachments: {},
        fetcher: globalThis.fetch,
        lookup: fakeProxyLookup,
      }),
      /not a public|not allowed/i,
    )
    await assert.rejects(
      () => probeTextImage('https://attacker.workers.dev/a.png', {
        attachments: {},
        fetcher: globalThis.fetch,
        lookup: fakeProxyLookup,
      }),
      /non-public IP/i,
    )
    await assert.rejects(
      () => probeTextImage('https://omnimux.ai/a.png', {
        attachments: {},
        fetcher: globalThis.fetch,
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
      /non-public IP/i,
    )
  })
})
