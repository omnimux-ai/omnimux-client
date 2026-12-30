import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crc32, inflateSync } from 'node:zlib'
import { createClipVaultMediaProvider } from '../../media/clipVault.js'
import { createMediaTransferRegistry } from '../../media/mediaTransfer.js'
import { locateChromiumBrowserAsync } from '../../motion/headlessRenderer.js'
import { resolveFfmpegBinAsync } from '../../motion/ffmpegPipe.js'
import { ensureClipDirs, resolveClipPaths } from '../../paths.js'
import { createProjectStore } from '../../store/projectStore.js'
import { createClipTools, registerClipTools } from '../../tools.js'
import { createClipCommandBroker } from '../command-broker.js'

function decodePngPixels(filePath) {
  const data = readFileSync(filePath)
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  const channels = data[25] === 6 ? 4 : 3
  const idat = []
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset)
    const type = data.toString('ascii', offset + 4, offset + 8)
    assert.equal(crc32(data.subarray(offset + 4, offset + 8 + length)), data.readUInt32BE(offset + 8 + length))
    if (type === 'IDAT') idat.push(data.subarray(offset + 8, offset + 8 + length))
    if (type === 'IEND') break
    offset += 12 + length
  }
  const pixels = inflateSync(Buffer.concat(idat))
  return { width, height, channels, pixels }
}

function hasPixelVariation(pixels, channels) {
  const firstR = pixels[1]
  const firstG = pixels[2]
  const firstB = pixels[3]
  for (let i = 1; i + channels < pixels.length; i += Math.max(channels * 17, 1)) {
    if (Math.abs(pixels[i] - firstR) > 12 || Math.abs(pixels[i + 1] - firstG) > 12 || Math.abs(pixels[i + 2] - firstB) > 12) {
      return true
    }
  }
  return false
}

test('live headless clip_snapshot renders real MP4 + PNG + text + subtitles + shadow draft in air-gapped Chromium', async (t) => {
  const chrome = await locateChromiumBrowserAsync()
  if (!chrome) {
    assert.fail('[environment-unavailable] Chromium/Chrome binary is required for test:snapshot:live')
  }
  const ffmpeg = await resolveFfmpegBinAsync()
  if (ffmpeg.missing) {
    assert.fail('[environment-unavailable] FFmpeg and ffprobe binaries are required for test:snapshot:live')
  }

  const home = mkdtempSync(join(tmpdir(), 'clip-snap-live-'))
  const workspaceDir = join(home, 'workspace')
  mkdirSync(workspaceDir, { recursive: true })
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  const mediaTransfers = createMediaTransferRegistry()
  const vaultProvider = createClipVaultMediaProvider({ paths })
  const broker = createClipCommandBroker({
    getHubEvents: () => ({ getWindows: () => [] }),
    pollMs: 10,
  })
  const mediaResolver = {
    async stat(handle) {
      if (handle?.scope === 'clip-vault') return vaultProvider.stat(handle)
      return { status: 'not_found', exists: false }
    },
    async open(handle) {
      if (handle?.scope === 'clip-vault') return vaultProvider.open(handle)
      throw Object.assign(new Error('not found'), { code: 'media-not-found' })
    },
  }
  const rawTools = createClipTools({
    store,
    broker,
    getMediaResolver: () => mediaResolver,
    mediaTransfers,
  })
  const registered = []
  registerClipTools({ tools: { register: (tool) => { registered.push(tool); return () => {} } } }, rawTools)
  const tools = new Map(registered.map((tool) => [tool.name, tool]))
  const exec = { session: { id: 'live-snap', header: { cwd: workspaceDir } } }

  t.after(() => {
    broker.dispose()
    mediaTransfers.clear()
    rmSync(home, { recursive: true, force: true })
  })

  const mp4Path = join(workspaceDir, 'testsrc.mp4')
  execFileSync(ffmpeg.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    mp4Path,
  ])

  const created = await tools.get('clip_create').execute({ name: 'Live Snapshot Test', resolution: 'landscape', fps: 30 }, exec)
  const edited = await tools.get('clip_edit').execute({
    projectId: created.projectId,
    baseRevision: created.revision,
    baseRevisionEpoch: 0,
    description: 'Set sequence to 640x360, import MP4, add title and subtitle',
    operations: [
      { type: 'set_sequence', width: 640, height: 360, fps: 30 },
      { type: 'import_media', path: 'testsrc.mp4', startSec: 0 },
      { type: 'add_text', kind: 'title', content: 'HEADLESS OK', startSec: 0, durationSec: 2, fontSize: 48, color: '#ffffff', strokeColor: '#000000', strokeWidth: 3, position: { x: 0.5, y: 0.25 } },
      { type: 'import_subtitles', cues: [{ id: 's1', text: 'Windowless composite frame', startSec: 0, endSec: 2 }] },
    ],
  }, exec)

  const baseSnap = await tools.get('clip_snapshot').execute({
    projectId: created.projectId,
    times: [0.3, 1.2],
  }, exec)
  assert.equal(baseSnap.executionMode, 'headless')
  assert.equal(baseSnap.frames.length, 2)
  const baseFrame = decodePngPixels(baseSnap.frames[0].path)
  assert.equal(baseFrame.width, 640)
  assert.equal(baseFrame.height, 360)
  assert.equal(hasPixelVariation(baseFrame.pixels, baseFrame.channels), true)

  const staged = await tools.get('clip_edit').execute({
    projectId: created.projectId,
    baseRevision: edited.revision,
    baseRevisionEpoch: 0,
    description: 'Add big red solid banner in shadow draft',
    draft: { action: 'stage' },
    operations: [
      { type: 'add_solid', color: '#ff2200', startSec: 0, durationSec: 2, opacity: 0.85 },
    ],
  }, exec)
  const draftSnap = await tools.get('clip_snapshot').execute({
    projectId: created.projectId,
    draftId: staged.draft.draftId,
    times: [0.3],
  }, exec)
  assert.equal(draftSnap.executionMode, 'headless')
  assert.equal(draftSnap.draft.draftId, staged.draft.draftId)
  const baseBytes = readFileSync(baseSnap.frames[0].path)
  const draftBytes = readFileSync(draftSnap.frames[0].path)
  assert.notDeepEqual(draftBytes, baseBytes)

  if (process.env.CLIP_SNAPSHOT_PREVIEW_DIR) {
    mkdirSync(process.env.CLIP_SNAPSHOT_PREVIEW_DIR, { recursive: true })
    copyFileSync(baseSnap.frames[0].path, join(process.env.CLIP_SNAPSHOT_PREVIEW_DIR, 'base-0.3s.png'))
    copyFileSync(baseSnap.frames[1].path, join(process.env.CLIP_SNAPSHOT_PREVIEW_DIR, 'base-1.2s.png'))
    copyFileSync(draftSnap.frames[0].path, join(process.env.CLIP_SNAPSHOT_PREVIEW_DIR, 'draft-0.3s.png'))
  }
  console.log('LIVE SNAPSHOT PATHS:', baseSnap.frames[0].path, draftSnap.frames[0].path)
})
