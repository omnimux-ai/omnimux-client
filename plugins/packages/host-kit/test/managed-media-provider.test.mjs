import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createManagedMediaDirProvider } from '../src/managed-media-provider.js'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])
const MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32])
const WAV = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20])

async function readAll(opened) {
  const chunks = []
  for await (const chunk of opened.openRange(0, opened.size - 1)) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function makeFixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'host-kit-managed-media-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('createManagedMediaDirProvider stats, opens, streams, and resolves valid image/video/audio files', async (t) => {
  const root = makeFixture(t)
  const exportsDir = join(root, 'exports')
  const snapshotsDir = join(root, 'snapshots')
  mkdirSync(join(exportsDir, 'jobs', '1'), { recursive: true })
  mkdirSync(snapshotsDir, { recursive: true })

  const videoPath = join(exportsDir, 'jobs', '1', 'out.mp4')
  const imgPath = join(snapshotsDir, 'frame.png')
  const audioPath = join(exportsDir, 'tone.wav')
  writeFileSync(videoPath, MP4)
  writeFileSync(imgPath, PNG)
  writeFileSync(audioPath, WAV)

  const provider = createManagedMediaDirProvider({
    scope: 'clip-output',
    buckets: { exports: exportsDir, snapshots: snapshotsDir },
    bucketField: 'category',
    urlPrefix: '/test/media/',
  })

  const pngHash = createHash('sha256').update(PNG).digest('hex')
  const statImg = await provider.stat({ v: 1, scope: 'clip-output', category: 'snapshots', rel: 'frame.png', sha256: pngHash })
  assert.equal(statImg.status, 'ok')
  assert.equal(statImg.mimeType, 'image/png')
  assert.equal(statImg.currentSha256, pngHash)

  const openedImg = await provider.open(statImg.canonicalHandle)
  assert.deepEqual(await readAll(openedImg), PNG)

  const resolvedVideo = await provider.resolvePath(videoPath)
  assert.equal(resolvedVideo.ok, true)
  assert.equal(resolvedVideo.mimeType, 'video/mp4')
  assert.equal(resolvedVideo.handle.category, 'exports')
  assert.equal(resolvedVideo.handle.rel, 'jobs/1/out.mp4')

  const resolvedUrl = await provider.resolvePath('/test/media/tone.wav')
  assert.equal(resolvedUrl.ok, true)
  assert.equal(resolvedUrl.mimeType, 'audio/wav')

  const mismatch = await provider.stat({ v: 1, scope: 'clip-output', category: 'snapshots', rel: 'frame.png', sha256: '0'.repeat(64) })
  assert.equal(mismatch.status, 'digest_mismatch')
})

test('createManagedMediaDirProvider blocks symlinks, ancestor symlinks, traversal, and spoofed SVG/HTML', async (t) => {
  const root = makeFixture(t)
  const mediaDir = join(root, 'media')
  const outsideDir = join(root, 'outside')
  mkdirSync(mediaDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  const secretPng = join(outsideDir, 'secret.png')
  writeFileSync(secretPng, PNG)
  const leafLink = join(mediaDir, 'link.png')
  symlinkSync(secretPng, leafLink)
  const dirLink = join(mediaDir, 'sublink')
  symlinkSync(outsideDir, dirLink)

  const spoofedSvg = join(mediaDir, 'fake.png')
  writeFileSync(spoofedSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  const spoofedBmp = join(mediaDir, 'fake.bmp')
  writeFileSync(spoofedBmp, 'BM<script>alert(1)</script>')
  const spoofedMp3 = join(mediaDir, 'bom.mp3')
  writeFileSync(spoofedMp3, Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]))

  const provider = createManagedMediaDirProvider({
    scope: 'hub-generation',
    roots: mediaDir,
    urlPrefix: '/omnimux/api/media/file?name=',
  })

  assert.equal((await provider.resolvePath(leafLink)).ok, false)
  assert.equal((await provider.resolvePath(join(dirLink, 'secret.png'))).ok, false)
  assert.equal((await provider.stat({ v: 1, scope: 'hub-generation', rel: 'link.png' })).status, 'access_denied')
  assert.equal((await provider.stat({ v: 1, scope: 'hub-generation', rel: 'sublink/secret.png' })).status, 'access_denied')
  assert.equal((await provider.stat({ v: 1, scope: 'hub-generation', rel: '../outside/secret.png' })).status, 'access_denied')
  assert.equal((await provider.resolvePath('/omnimux/api/media/file?name=%2e%2e/outside/secret.png')).ok, false)

  assert.equal((await provider.resolvePath(spoofedSvg)).reason, 'unsupported-media')
  assert.equal((await provider.resolvePath(spoofedBmp)).reason, 'unsupported-media')
  assert.equal((await provider.resolvePath(spoofedMp3)).reason, 'unsupported-media')

  // Outside absolute path returns not-managed without leaking host path
  const outsideRes = await provider.resolvePath(secretPng)
  assert.equal(outsideRes.ok, false)
  assert.equal(outsideRes.reason, 'not-managed')
  assert.equal(outsideRes.message.includes(root), false)

  // Strict .flv and .aiff magic-byte sniffing
  const validFlv = Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00])
  const badFlv = Buffer.from([0x46, 0x4c, 0x56, 0x02, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])
  const validAiff = Buffer.from([0x46, 0x4f, 0x52, 0x4d, 0x00, 0x00, 0x00, 0x10, 0x41, 0x49, 0x46, 0x46, 0x43, 0x4f, 0x4d, 0x4d])
  const badAiff = Buffer.from([0x46, 0x4f, 0x52, 0x4d, 0x00, 0x00, 0x00, 0x10, 0x57, 0x41, 0x56, 0x45, 0x00, 0x00, 0x00, 0x00])
  writeFileSync(join(mediaDir, 'ok.flv'), validFlv)
  writeFileSync(join(mediaDir, 'bad.flv'), badFlv)
  writeFileSync(join(mediaDir, 'ok.aiff'), validAiff)
  writeFileSync(join(mediaDir, 'bad.aiff'), badAiff)

  const okFlvRes = await provider.resolvePath(join(mediaDir, 'ok.flv'))
  assert.equal(okFlvRes.ok, true)
  assert.equal(okFlvRes.mimeType, 'video/x-flv')
  assert.equal((await provider.resolvePath(join(mediaDir, 'bad.flv'))).reason, 'unsupported-media')

  const okAiffRes = await provider.resolvePath(join(mediaDir, 'ok.aiff'))
  assert.equal(okAiffRes.ok, true)
  assert.equal(okAiffRes.mimeType, 'audio/aiff')
  assert.equal((await provider.resolvePath(join(mediaDir, 'bad.aiff'))).reason, 'unsupported-media')
})
