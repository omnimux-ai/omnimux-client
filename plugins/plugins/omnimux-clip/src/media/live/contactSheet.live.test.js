import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../../errors.js'
import { createExportJobs } from '../../export-jobs.js'
import { createClipDispatcher, registerClipRoutes } from '../../http/routes.js'
import { createClipCommandBroker } from '../../live/command-broker.js'
import { resolveFfmpegBinAsync, runControlled } from '../../motion/ffmpegPipe.js'
import { ensureClipDirs, resolveClipPaths } from '../../paths.js'
import { createProjectStore } from '../../store/projectStore.js'
import { createClipTools } from '../../tools.js'
import { generateMediaContactSheet } from '../contactSheet.js'
import { createMediaNotesStore } from '../mediaNotes.js'
import { resolveAuthorizedMediaDigest, resolveAuthorizedMediaFile } from '../resolveToolMedia.js'

function parseJpegDims(buf) {
  let offset = 2
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue }
    const marker = buf[offset + 1]
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const len = buf.readUInt16BE(offset + 2)
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) }
    }
    offset += 2 + len
  }
  return null
}

describe('P0 real FFmpeg integration (local media sight)', () => {
  it('generates real JPEG contact sheets, enforces managed HTTP parity, and cleans staged files', async (t) => {
    const bin = await resolveFfmpegBinAsync()
    if (bin.missing) {
      assert.fail('[environment-unavailable] FFmpeg and ffprobe binaries are required for test:media:live')
    }

    const work = mkdtempSync(join(tmpdir(), 'clip-p0-live-'))
    const home = join(work, 'home')
    const cwd = join(work, 'workspace')
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    mkdirSync(cwd, { recursive: true })

    const videoFile = join(cwd, 'real-hero.mp4')
    await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24:duration=2.4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.4',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        videoFile,
      ],
      timeoutMs: 25_000,
    })

    const resolved = await resolveAuthorizedMediaFile({ path: 'real-hero.mp4' }, { paths, cwd })
    try {
      const sheet = await generateMediaContactSheet({
        paths,
        filePath: resolved.filePath,
        sha256: resolved.sha256,
        mimeType: resolved.mimeType,
        displayName: resolved.displayName,
        count: 6,
        columns: 3,
        tileWidth: 200,
        timestamps: true,
        bin,
      })
      const jpg = readFileSync(sheet.contactSheet.path)
      const dims = parseJpegDims(jpg)
      assert.ok(dims && dims.width > 580 && dims.height > 200)
      assert.equal(sheet.mediaKind, 'video')
      assert.equal(sheet.hasAudio, true)
    } finally {
      await resolved.cleanup()
    }

    // End-to-end tool + HTTP route with real FFmpeg via libraryAssetId
    const bytes = readFileSync(videoFile)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const store = createProjectStore({ paths })
    const exportJobs = createExportJobs({ paths })
    const mediaNotes = createMediaNotesStore({ paths })
    const broker = createClipCommandBroker({ getHubEvents: () => ({ getWindows: () => [] }), pollMs: 5 })
    t.after(() => broker.dispose())

    const getAssetLibrary = () => ({
      getAsset: (id) => (id === 'ast_live' ? { id: 'ast_live', name: 'Live Clip', files: [{ id: 'f1', kind: 'video', name: 'real-hero.mp4' }] } : null),
    })
    const getMediaResolver = () => ({
      async stat(handle) {
        return { status: 'ok', exists: true, canonicalHandle: handle, currentSha256: sha256, size: bytes.length, mimeType: 'video/mp4', displayName: 'real-hero.mp4' }
      },
      async open(handle) {
        return {
          canonicalHandle: handle, sha256, size: bytes.length, mimeType: 'video/mp4', displayName: 'real-hero.mp4',
          async *openRange(start, end) { yield bytes.subarray(start, end + 1) },
        }
      },
    })

    const dispatcher = createClipDispatcher({ paths, store, broker, exportJobs, mediaNotes, getAssetLibrary, getMediaResolver })
    const tools = new Map(createClipTools({ store, broker, exportJobs, mediaNotes, getAssetLibrary, getMediaResolver }).map((tool) => [tool.name, tool]))
    let routeHandler
    registerClipRoutes({ register(r) { routeHandler = r.handler; return () => {} } }, dispatcher, {
      getHubEvents: () => ({ authorizeWindow: () => ({ isAlive: () => true, getViewport: () => ({ sessionId: 'live' }) }) }),
      getConnection: () => ({ requestRejection: () => undefined }),
    })

    const exec = { agent: { session: { id: 'live', header: { cwd } } } }
    const digestInfo = await resolveAuthorizedMediaDigest({ libraryAssetId: 'ast_live' }, { store, cwd, getAssetLibrary, getMediaResolver })
    assert.equal(digestInfo.sha256, sha256)

    const toolSheet = await tools.get('clip_look_media').execute({ path: 'real-hero.mp4', count: 4, columns: 2, tileWidth: 200 }, exec)
    assert.equal(toolSheet.contactSheet.frameCount, 4)

    const chunks = [Buffer.from(JSON.stringify({ libraryAssetId: 'ast_live', count: 4, columns: 2, tileWidth: 180 }))]
    const req = Object.assign(Readable.from(chunks), { method: 'POST', url: '/omnimux-clip/api/media/contact-sheet', headers: { host: '127.0.0.1:45812' } })
    const httpRes = {}
    await routeHandler(req, { writeHead(s) { httpRes.status = s }, end(t) { httpRes.body = t ? JSON.parse(t) : null } })
    assert.equal(httpRes.status, 200)
    assert.equal(httpRes.body.contactSheet.frameCount, 4)
    assert.deepEqual(readdirSync(paths.tmpDir), [])
  })
})
