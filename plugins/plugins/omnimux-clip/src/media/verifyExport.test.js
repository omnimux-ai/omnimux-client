import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { createExportJobs } from '../export-jobs.js'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher, registerClipRoutes } from '../http/routes.js'
import { createClipCommandBroker } from '../live/command-broker.js'
import { resolveFfmpegBinAsync } from '../motion/ffmpegPipe.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools } from '../tools.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'
import { EXPORT_REMAINING_HUMAN_CHECKS, verifyExportMp4 } from './verifyExport.js'

const MP4 = Buffer.from(`
AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMobW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA
AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAgAAAlN0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA
AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHL
bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl
b0hhbmRsZXIAAAABdm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA
AQAAATZzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAA
AAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAK/+EAFWdCwAraewEQAAADABAAAAMA
SPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAABAAAAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAIAAA
AAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAgAAAAEAAAAcc3RzegAAAAAAAAAAAAAAAgAAABcA
AAAJAAAAFHN0Y28AAAAAAAAAAQAAA1gAAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAA
AAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYzLjEuMTAyAAAACGZyZWUAAAAobWRhdAAAABNliIQ6
EYoAAjFxwABDyjgACAXgAAAABUGaIBKl
`, 'base64')

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clip-verify-export-')))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const temp = (name, bytes = MP4) => {
    const file = join(paths.tmpDir, `${name}.mp4`)
    writeFileSync(file, bytes)
    return file
  }
  return { home, paths, temp }
}

describe('P2-1 headless export technical decode verification', () => {
  it('returns a passed technical report with zero path leakage and separates human remainingChecks', async (t) => {
    const h = setup(t)
    const file = h.temp('valid-pass')
    const fake = createFakeMediaFfmpeg()
    const report = await verifyExportMp4({
      filePath: file,
      expected: { width: 640, height: 360, fps: 24, durationSec: 3, audio: 'required' },
      expectedSha256: sha256(MP4),
      bin: fake.bin,
      runChild: fake.runChild,
    })
    assert.equal(report.scope, 'technical')
    assert.equal(report.status, 'passed')
    assert.equal(report.sha256, sha256(MP4))
    assert.equal(report.videoCodec, 'h264')
    assert.equal(report.pixelFormat, 'yuv420p')
    assert.equal(report.audioStreamCount, 1)
    assert.deepEqual(report.audioCodecs, ['aac'])
    assert.equal(report.decodedFrames, 72)
    assert.equal(report.fps, 24)
    assert.deepEqual(report.remainingChecks, [...EXPORT_REMAINING_HUMAN_CHECKS])
    assert.equal(report.checks.every((check) => check.status === 'passed'), true)
    assert.equal(JSON.stringify(report).includes(h.home), false)
    assert.ok(fake.calls.some((call) => call.args.includes('-xerror') && call.args.includes('explode')))
    assert.equal(fake.calls.filter((call) => call.args.includes('framemd5')).length, 3)
  })

  it('blocks corrupt decode, zero decoded frames, seek failure, missing required audio, and dimension/fps/duration mismatches', async (t) => {
    const h = setup(t)
    const file = h.temp('cases')

    const corruptFake = createFakeMediaFfmpeg({ verifyDecodeFail: true })
    const corrupt = await verifyExportMp4({ filePath: file, bin: corruptFake.bin, runChild: corruptFake.runChild })
    assert.equal(corrupt.status, 'failed')
    assert.equal(corrupt.checks.find((c) => c.name === 'full-decode')?.reason, 'decoder_error')

    const zeroFake = createFakeMediaFfmpeg({ verifyDecodeFrames: 0 })
    const zero = await verifyExportMp4({ filePath: file, bin: zeroFake.bin, runChild: zeroFake.runChild })
    assert.equal(zero.status, 'failed')
    assert.equal(zero.checks.find((c) => c.name === 'full-decode')?.reason, 'no_frames')

    const seekFake = createFakeMediaFfmpeg({ verifySeekFailAt: 1.5 })
    const seek = await verifyExportMp4({ filePath: file, bin: seekFake.bin, runChild: seekFake.runChild })
    assert.equal(seek.status, 'failed')
    assert.equal(seek.checks.find((c) => c.name === 'seek-middle')?.status, 'failed')
    assert.equal(seek.checks.find((c) => c.name === 'seek-first')?.status, 'passed')

    const noAudioFake = createFakeMediaFfmpeg({
      probes: {
        [file]: {
          streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 640, height: 360, avg_frame_rate: '24/1', duration: '3.000' }],
          format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '3.000' },
        },
      },
    })
    const missingAudio = await verifyExportMp4({
      filePath: file,
      expected: { width: 1280, height: 720, fps: 30, durationSec: 5, audio: 'required' },
      bin: noAudioFake.bin,
      runChild: noAudioFake.runChild,
    })
    assert.equal(missingAudio.status, 'failed')
    assert.equal(missingAudio.checks.find((c) => c.name === 'audio-stream')?.reason, 'missing_audio')
    assert.equal(missingAudio.checks.find((c) => c.name === 'dimensions')?.status, 'failed')
    assert.equal(missingAudio.checks.find((c) => c.name === 'frame-rate')?.status, 'failed')
    assert.equal(missingAudio.checks.find((c) => c.name === 'duration')?.status, 'failed')
    assert.equal(missingAudio.checks.find((c) => c.name === 'decoded-duration')?.status, 'failed')
  })

  it('returns honest blocked when FFmpeg is missing, detects file mutation, and rejects symlinks', async (t) => {
    const h = setup(t)
    const file = h.temp('blocked')
    const blocked = await verifyExportMp4({
      filePath: file,
      bin: { ffmpeg: '', ffprobe: '', missing: true },
    })
    assert.equal(blocked.scope, 'technical')
    assert.equal(blocked.status, 'blocked')
    assert.equal(blocked.reason, 'ffmpeg-missing')
    assert.equal(blocked.sha256, sha256(MP4))
    assert.equal(blocked.checks.find((c) => c.name === 'full-decode')?.status, 'not_run')
    assert.equal(blocked.checks.find((c) => c.name === 'full-decode')?.reason, 'tool_unavailable')

    const mutatingFake = createFakeMediaFfmpeg()
    const origRunChild = mutatingFake.runChild
    const mutatedReport = await verifyExportMp4({
      filePath: file,
      expectedSha256: sha256(MP4),
      bin: mutatingFake.bin,
      runChild(cmd, args) {
        const out = origRunChild(cmd, args)
        if (args.includes('framemd5') && args.includes('0')) {
          writeFileSync(file, Buffer.concat([MP4, Buffer.from([0x00])]))
          utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
        }
        return out
      },
    })
    assert.equal(mutatedReport.status, 'failed')
    assert.equal(mutatedReport.checks.find((c) => c.name === 'unchanged-file')?.status, 'failed')

    if (process.platform !== 'win32') {
      const outside = join(h.home, 'outside.mp4')
      writeFileSync(outside, MP4)
      const link = join(h.paths.tmpDir, 'sym-export.mp4')
      symlinkSync(outside, link)
      await assert.rejects(
        () => verifyExportMp4({ filePath: link, bin: mutatingFake.bin, runChild: origRunChild }),
        (err) => err instanceof ClipDomainError && err.code === 'path-denied',
      )
    }
  })

  it('gates exportJobs.upload against corrupt MP4s, supports blocked fallback and verify(), and surfaces output.verification in clip_export', async (t) => {
    const h = setup(t)
    let canvasCommits = 0
    const workflow = {
      commitExport: () => {
        canvasCommits += 1
        return { status: 'committed', canvasCommitted: true, workspaceVersion: 1 }
      },
    }
    const corruptFake = createFakeMediaFfmpeg({ verifyDecodeFail: true })
    const jobsBad = createExportJobs({
      paths: h.paths,
      getWorkflowClip: () => workflow,
      mediaFfmpeg: { bin: corruptFake.bin, runChild: corruptFake.runChild },
    })
    const binding = { workspaceId: 'ws_v', nodeId: 'node_v', projectId: 'clip_node_verify' }
    const badJob = jobsBad.begin({ requestId: 'req-bad-decode', projectId: binding.projectId, projectRevision: 1, binding })
    await assert.rejects(
      () => jobsBad.upload({ exportJobId: badJob.exportJobId, uploadToken: badJob.uploadToken, projectId: badJob.projectId, tempPath: h.temp('bad-upload') }),
      (err) => err instanceof ClipDomainError && err.code === 'export-verification-failed',
    )
    assert.equal(canvasCommits, 0)
    const badStatus = jobsBad.get(badJob.exportJobId)
    assert.equal(badStatus.status, 'upload-failed')
    assert.equal(badStatus.fileSaved, false)
    assert.equal(badStatus.error.code, 'export-verification-failed')

    // Missing FFmpeg allows pure WebCodecs upload to persist with honest blocked verification
    const jobsNoFfmpeg = createExportJobs({
      paths: h.paths,
      mediaFfmpeg: { bin: { ffmpeg: '', ffprobe: '', missing: true } },
    })
    const blockedJob = jobsNoFfmpeg.begin({ requestId: 'req-blocked', projectId: 'standalone_v', projectRevision: 1 })
    const blockedReceipt = await jobsNoFfmpeg.upload({
      exportJobId: blockedJob.exportJobId,
      uploadToken: blockedJob.uploadToken,
      projectId: blockedJob.projectId,
      tempPath: h.temp('blocked-upload'),
    })
    assert.equal(blockedReceipt.status, 'file-saved')
    assert.equal(blockedReceipt.output.verification.status, 'blocked')
    assert.equal(blockedReceipt.output.verification.reason, 'ffmpeg-missing')

    // End-to-end clip_export receipt surfaces output.verification + exportJobs.verify() detects post-save tampering
    const goodFake = createFakeMediaFfmpeg()
    const jobsGood = createExportJobs({
      paths: h.paths,
      mediaFfmpeg: { bin: goodFake.bin, runChild: goodFake.runChild },
    })
    const store = createProjectStore({ paths: h.paths })
    store.create('proj_exp_verify', createNativeProject('proj_exp_verify', 'Verify Export'))
    let currentViewport
    const info = { windowInstanceId: 'win-v', isAlive: () => true, getViewport: () => currentViewport, send: () => true }
    const hub = { getWindows: () => [info], authorizeWindow: () => info }
    const broker = createClipCommandBroker({ getHubEvents: () => hub, pollMs: 5 })
    t.after(() => broker.dispose())
    const dispatcher = createClipDispatcher({ paths: h.paths, store, broker, exportJobs: jobsGood })
    let handler
    registerClipRoutes({ register(route) { handler = route.handler; return () => {} } }, dispatcher, {
      getHubEvents: () => hub,
      getConnection: () => ({ requestRejection: () => undefined }),
    })
    const post = async (action, body) => {
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        method: 'POST',
        url: `/omnimux-clip/api/live/${action}`,
        headers: { host: '127.0.0.1:45812' },
      })
      const res = {}
      await handler(req, { writeHead(status) { res.status = status }, end(text) { res.body = text ? JSON.parse(text) : null } })
      return res
    }
    const editor = { mode: 'standalone', projectId: 'proj_exp_verify', editorInstanceId: 'ed-v', tabInstanceId: 'tab-v', title: 'Verify Export', revision: 1 }
    currentViewport = { ok: true, sessionId: 'sess-v', surface: { tabId: 'omnimux-clip:studio', instanceId: 'tab-v', panelOpen: true }, view: { extra: { clip: editor } } }
    const leaseId = (await post('lease', editor)).body.leaseId
    const tools = new Map(createClipTools({ store, broker, exportJobs: jobsGood }).map((tool) => [tool.name, tool]))
    const pendingExport = tools.get('clip_export').execute({
      projectId: 'proj_exp_verify',
      confirm: true,
      requestId: 'req-e2e-verify',
    }, { agent: { session: { id: 'sess-v' } } })
    const claim = (await post('claim', { leaseId, requestId: 'req-e2e-verify' })).body.command
    await jobsGood.upload({
      exportJobId: claim.exportJobId,
      uploadToken: claim.uploadToken,
      projectId: 'proj_exp_verify',
      tempPath: h.temp('e2e-upload'),
    })
    await post('receipt', {
      leaseId,
      requestId: 'req-e2e-verify',
      receiptToken: claim.receiptToken,
      result: { exportJobId: claim.exportJobId },
    })
    const exported = await pendingExport
    assert.equal(exported.output.verification.status, 'passed')
    assert.equal(exported.output.verification.scope, 'technical')
    assert.equal(exported.output.verification.decodedFrames, 72)
    assert.equal(existsSync(exported.output.videoPath), true)

    const rechecked = await jobsGood.verify(claim.exportJobId)
    assert.equal(rechecked.status, 'passed')
    writeFileSync(exported.output.videoPath, Buffer.concat([MP4, Buffer.from([0xaa])]))
    const tampered = await jobsGood.verify(claim.exportJobId)
    assert.equal(tampered.status, 'failed')
    assert.equal(tampered.checks.find((c) => c.name === 'unchanged-file')?.status, 'failed')
  })

  it('passes valid H.264 MP4 and rejects corrupted mdat bytes with real FFmpeg when available', async (t) => {
    const realBin = await resolveFfmpegBinAsync()
    if (realBin.missing || !realBin.ffmpeg || !realBin.ffprobe) {
      t.skip('FFmpeg/FFprobe not installed on host')
      return
    }
    const h = setup(t)
    const validFile = h.temp('real-valid', MP4)
    const okReport = await verifyExportMp4({
      filePath: validFile,
      expectedSha256: sha256(MP4),
      bin: realBin,
    })
    assert.equal(okReport.status, 'passed')
    assert.equal(okReport.decodedFrames, 2)
    assert.equal(okReport.checks.find((c) => c.name === 'seek-first')?.status, 'passed')
    assert.equal(okReport.checks.find((c) => c.name === 'seek-middle')?.status, 'passed')
    assert.equal(okReport.checks.find((c) => c.name === 'seek-last')?.status, 'passed')

    // Flip bytes inside mdat payload to corrupt H.264 slice while keeping valid box headers
    const corrupted = Buffer.from(MP4)
    corrupted[corrupted.length - 4] ^= 0xff
    corrupted[corrupted.length - 8] ^= 0xff
    corrupted[corrupted.length - 12] ^= 0xff
    const badFile = h.temp('real-corrupt', corrupted)
    const badReport = await verifyExportMp4({
      filePath: badFile,
      bin: realBin,
    })
    assert.equal(badReport.status, 'failed')
    assert.equal(badReport.checks.find((c) => c.name === 'full-decode')?.status, 'failed')
  })
})
