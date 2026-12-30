import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { resolveFfmpegBinAsync } from '../../motion/ffmpegPipe.js'
import { ensureClipDirs, resolveClipPaths } from '../../paths.js'
import { sniffMime } from '../clipVault.js'
import { probeMediaStreams } from '../contactSheet.js'
import { createProxyTranscodeService } from '../proxyTranscode.js'

const execFileAsync = promisify(execFile)

async function generatePortraitMp4(bin, filePath, { color = 'red', width = 1080, height = 1920, duration = 0.5 } = {}) {
  await execFileAsync(bin.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${width}x${height}:d=${duration}:r=24`,
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-shortest',
    '-movflags', '+faststart',
    filePath,
  ])
  const bytes = await readFile(filePath)
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

async function readStreamChunks(openRange, size) {
  const chunks = []
  if (size > 0) {
    for await (const chunk of openRange(0, size - 1)) chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

test('live FFmpeg proxy service transcodes portrait MP4 to 720x1280 and 540x960 and hits disk cache', async (t) => {
  const bin = await resolveFfmpegBinAsync()
  assert.equal(bin.missing, false, 'Real ffmpeg/ffprobe must be installed for live proxy transcode test')

  const homeDir = await mkdtemp(join(tmpdir(), 'clip-proxy-live-'))
  t.after(() => rm(homeDir, { recursive: true, force: true }))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir }))

  const src = join(paths.tmpDir, 'portrait.mp4')
  const sample = await generatePortraitMp4(bin, src, { color: 'purple', duration: 0.5 })

  const service = createProxyTranscodeService({ paths, bin })
  t.after(() => service.dispose())

  const med = await service.transcodeProxy({ sourcePath: src, sourceSha256: sample.sha256, preset: 'medium' })
  assert.equal(med.cached, false)
  assert.equal(med.width, 720)
  assert.equal(med.height, 1280)
  const medBytes = await readStreamChunks(med.openRange, med.size)
  assert.equal(sniffMime(medBytes.subarray(0, 32)), 'video/mp4')
  const medProbe = await probeMediaStreams({ bin, filePath: med.filePath })
  assert.equal(medProbe.width, 720)
  assert.equal(medProbe.height, 1280)

  const medHit = await service.transcodeProxy({ sourcePath: src, sourceSha256: sample.sha256, preset: 'medium' })
  assert.equal(medHit.cached, true)
  assert.equal(medHit.proxySha256, med.proxySha256)

  const medCacheOnly = await service.transcodeProxy({ sourceSha256: sample.sha256, preset: 'medium', cacheOnly: true })
  assert.equal(medCacheOnly.cached, true)

  const low = await service.transcodeProxy({ sourcePath: src, sourceSha256: sample.sha256, preset: 'low' })
  assert.equal(low.cached, false)
  assert.equal(low.width, 540)
  assert.equal(low.height, 960)
  const lowProbe = await probeMediaStreams({ bin, filePath: low.filePath })
  assert.equal(lowProbe.width, 540)
  assert.equal(lowProbe.height, 960)
})
