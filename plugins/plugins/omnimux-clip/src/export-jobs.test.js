import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createExportJobs } from './export-jobs.js'
import { ensureClipDirs, resolveClipPaths } from './paths.js'
import { createFakeMediaFfmpeg } from '../test/media-ffmpeg-fixture.js'

// Two synthetic H.264 frames, 16×16 at 2 fps, with the moov box before mdat.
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
const projectId = 'clip_node_source'
const binding = { workspaceId: 'ws_canvas', nodeId: 'source-composition', projectId }

function setup(t, getWorkflowClip) {
  const homeDir = realpathSync(mkdtempSync(join(tmpdir(), 'clip-export-jobs-')))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir }))
  t.after(() => {
    assert.equal(realpathSync(homeDir), homeDir)
    rmSync(homeDir, { recursive: true, force: true })
  })
  const open = (opts = {}) => createExportJobs({ paths, getWorkflowClip, ...opts })
  const jobs = open()
  const begin = (requestId, projectRevision, canvas = binding) => jobs.begin({ requestId, projectId, projectRevision, binding: canvas })
  const temp = (name, bytes = MP4) => {
    const tempPath = join(paths.tmpDir, `${name}.bin`)
    writeFileSync(tempPath, bytes)
    return tempPath
  }
  const upload = (job, tempPath) => jobs.upload({ exportJobId: job.exportJobId, uploadToken: job.uploadToken, projectId: job.projectId, tempPath })
  return { homeDir, paths, open, jobs, begin, temp, upload }
}

test('trusted reservation is durable, monotonic and omits proof on lookup and replay', async (t) => {
  const h = setup(t)
  const args = { requestId: 'fixed-request', projectId: 'standalone', projectRevision: 1 }
  const first = h.jobs.begin(args)
  assert.equal(Buffer.from(first.uploadToken, 'base64url').length, 32)
  assert.equal(first.status, 'awaiting-upload')
  const restarted = h.open()
  const status = restarted.get(String(first.exportJobId))
  assert.deepEqual(restarted.begin(args), status)
  assert.equal('uploadToken' in status, false)
  assert.equal('uploadDigest' in status, false)
  assert.equal(readFileSync(join(h.paths.exportsDir, 'jobs', 'requests.json'), 'utf8').includes(first.uploadToken), false)
  assert.throws(() => restarted.begin({ ...args, projectRevision: 2 }), { code: 'export-request-mismatch' })
  assert.throws(() => restarted.begin({ ...args, requestId: 'invalid-canvas', binding }), { code: 'invalid-json' })
  assert.throws(() => restarted.get('1/../../2'), { code: 'invalid-id' })
  assert.throws(() => restarted.get(12345), { code: 'not-found' })
  const second = restarted.begin({ ...args, requestId: 'next-request' })
  assert.equal(second.exportJobId, first.exportJobId + 1)

  const saved = await restarted.upload({
    exportJobId: first.exportJobId, projectId: args.projectId, uploadToken: first.uploadToken, tempPath: h.temp('restart'),
  })
  assert.equal(saved.canvasCommitted, false)
  assert.equal(saved.status, 'file-saved')
  assert.deepEqual(restarted.begin(args), saved)
  assert.deepEqual(h.open().get(first.exportJobId), saved)
})

test('raw upload matches the original project and caller proof, once within its deadline', async (t) => {
  t.mock.method(Date, 'now', () => 1_000)
  const h = setup(t)
  const job = h.begin('verified', 1)
  const foreignProof = h.begin('foreign', 1).uploadToken
  const tempPath = h.temp('authenticated-upload')
  assert.throws(() => h.jobs.authorizeUpload({ ...job, uploadToken: foreignProof }), { code: 'path-denied' })
  assert.equal(h.jobs.authorizeUpload(job), undefined)
  await assert.rejects(h.upload({ ...job, uploadToken: foreignProof }, tempPath), { code: 'path-denied' })
  await assert.rejects(h.upload({ ...job, projectId: 'other-project' }, tempPath), { code: 'path-denied' })
  const outside = join(h.homeDir, 'outside.mp4')
  writeFileSync(outside, MP4)
  await assert.rejects(h.upload(job, outside), { code: 'path-denied' })
  if (process.platform !== 'win32') {
    const link = join(h.paths.tmpDir, 'symbolic-upload.bin')
    symlinkSync(outside, link)
    await assert.rejects(h.upload(job, link), { code: 'path-denied' })
  }
  const inProgress = h.upload(job, tempPath)
  await assert.rejects(h.upload(job, h.temp('concurrent-replay')), { code: 'export-upload-used' })
  const saved = await inProgress
  assert.deepEqual(readFileSync(saved.output.videoPath), MP4)
  await assert.rejects(h.upload(job, h.temp('replay')), { code: 'export-upload-used' })
  const expires = h.begin('expires', 2)
  t.mock.restoreAll()
  t.mock.method(Date, 'now', () => expires.uploadExpiresAt)
  await assert.rejects(h.upload(expires, h.temp('expired')), { code: 'path-denied' })
  assert.equal(h.jobs.get(expires.exportJobId).status, 'expired')
})

test('manual cancellation keeps its proof scope and survives the Host restarting', async (t) => {
  const calls = []
  const h = setup(t, () => ({ commitExport: (request) => {
    calls.push(request)
    return { status: 'committed', canvasCommitted: true, workspaceVersion: 4 }
  } }))
  const beginManual = requestId => h.jobs.begin({ requestId, projectId, projectRevision: 1, binding, manualWindowId: 'editor-window' })
  const job = beginManual('cancel-during-probe')
  const other = beginManual('saves-before-cancel')
  const agent = h.begin('agent', 1)
  assert.throws(() => h.jobs.cancel({ ...job, uploadToken: other.uploadToken }), { code: 'path-denied' })
  assert.throws(() => h.jobs.cancel({ ...job, projectId: 'another-project' }), { code: 'path-denied' })
  assert.throws(() => h.jobs.cancel(agent), { code: 'path-denied' })

  const pending = h.upload(job, h.temp('cancel-in-flight'))
  const cancelled = h.jobs.cancel(job)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.fileSaved, false)
  assert.equal(cancelled.canvasCommitted, false)
  await assert.rejects(pending, { code: 'export-cancelled' })
  const restarted = h.open()
  assert.deepEqual(restarted.get(job.exportJobId), cancelled)
  assert.deepEqual(restarted.cancel(job), cancelled)
  assert.deepEqual(await restarted.retryCanvas(job.exportJobId), cancelled)
  assert.throws(() => restarted.authorizeUpload(job), { code: 'export-cancelled' })
  assert.equal(calls.length, 0)

  const finished = await h.upload(other, h.temp('already-saved'))
  assert.equal(finished.status, 'committed')
  assert.deepEqual(restarted.cancel(other), finished)
  assert.equal(calls.length, 1)
})

test('export generation survives Host restart, editor recreation and an old writer making a later reservation', async (t) => {
  const calls = []
  const h = setup(t, () => ({ commitExport: (request) => {
    calls.push(request)
    return { status: 'committed', canvasCommitted: true, workspaceVersion: calls.length }
  } }))
  const reserve = (requestId, projectRevision, draftWriterId, revisionEpoch, editorInstanceId = draftWriterId) =>
    h.open().begin({ requestId, projectId, projectRevision, revisionEpoch, draftWriterId, editorInstanceId, binding })
  const older = reserve('discarded-5', 5, 'writer-a', 0)
  const unseen = reserve('still-old-6', 6, 'writer-b', 0)
  const adopted = reserve('adopted-2', 2, 'writer-a', 1)
  const advanced = reserve('advanced-3', 3, 'writer-c', 0)
  const reopened = reserve('reopened-2', 2, 'writer-a', 1, 'recreated-editor')
  const late = reserve('still-old-7', 7, 'writer-b', 0)
  const publish = job => h.open().upload({ ...job, tempPath: h.temp(job.requestId) })

  assert.equal((await publish(older)).status, 'committed')
  assert.equal((await publish(adopted)).status, 'committed')
  assert.equal((await publish(advanced)).status, 'committed')
  for (const dropped of [unseen, reopened, late]) {
    assert.ok(dropped.exportJobId > older.exportJobId)
    assert.equal((await publish(dropped)).status, 'superseded')
  }
  assert.deepEqual(calls.map(({ projectRevision, revisionEpoch, exportGeneration }) =>
    [projectRevision, revisionEpoch, exportGeneration]), [[5, 0, 0], [2, 1, 1], [3, 0, 1]])
})

test('MP4 validation rejects an incomplete structural tail and a fake header', async (t) => {
  const h = setup(t, () => ({ commitExport: () => assert.fail('Malformed bytes reached the canvas') }))
  for (const [name, bytes] of [
    ['truncated-media', MP4.subarray(0, -5)],
    ['magic-only', MP4.subarray(0, 32)],
    ['arbitrary', Buffer.from('This is not a video')],
  ]) {
    const job = h.begin(name, 1)
    await assert.rejects(h.upload(job, h.temp(name, bytes)), { code: 'invalid-export-media' })
    const status = h.open().get(job.exportJobId)
    assert.equal(status.status, 'upload-failed')
    assert.equal(status.fileSaved, false)
    assert.equal(status.canvasCommitted, false)
    assert.equal('output' in status, false)
    await assert.rejects(h.upload(job, h.temp(`${name}-again`)), { code: 'export-upload-used' })
  }
})

test('canvas failure preserves the MP4 and retries the original binding without uploading or encoding', async (t) => {
  const calls = []
  const h = setup(t, () => ({ commitExport: (request) => {
    calls.push(request)
    if (calls.length === 1) throw new Error('simulated failure')
    return { status: 'committed', canvasCommitted: true, workspaceVersion: 4 }
  } }))
  const job = h.begin('retry-canvas', 7)
  const failed = await h.upload(job, h.temp('canvas'))
  assert.equal(failed.status, 'canvas-failed')
  assert.equal(failed.fileSaved, true)
  assert.equal(failed.canvasCommitted, false)
  assert.equal(failed.bytes, MP4.length)
  const expectedSha = createHash('sha256').update(MP4).digest('hex')
  const { verification, ...outputWithoutVerification } = failed.output
  assert.equal(typeof outputWithoutVerification.videoPath, 'string')
  assert.ok(outputWithoutVerification.videoPath.length > 0)
  assert.equal(typeof outputWithoutVerification.revision, 'string')
  assert.ok(outputWithoutVerification.revision.length > 0)
  assert.deepEqual(outputWithoutVerification, {
    videoPath: outputWithoutVerification.videoPath,
    revision: outputWithoutVerification.revision,
    sha256: expectedSha,
    durationMs: 1000,
    width: 16,
    height: 16,
  })
  assert.equal(verification.scope, 'technical')
  assert.ok(['passed', 'blocked'].includes(verification.status))
  assert.equal(verification.sha256, expectedSha)
  assert.ok(Array.isArray(verification.remainingChecks) && verification.remainingChecks.length > 0)
  assert.deepEqual(readFileSync(failed.output.videoPath), MP4)
  const rebooted = h.open()
  assert.deepEqual(rebooted.get(job.exportJobId), failed)
  const committed = await rebooted.retryCanvas(job.exportJobId)
  assert.equal(committed.status, 'committed')
  assert.equal(committed.canvasCommitted, true)
  assert.equal(committed.workspaceVersion, 4)
  const request = { ...binding, exportJobId: job.exportJobId, projectRevision: 7, output: failed.output }
  assert.deepEqual(calls, [request, request])
  assert.deepEqual(await h.jobs.retryCanvas(job.exportJobId), committed)
  assert.equal(calls.length, 2)
})

test('late uploads preserve their own bytes and cannot supersede a newer job or source revision', async (t) => {
  const committed = []
  const h = setup(t, () => ({ commitExport: (request) => {
    committed.push(request)
    return { status: 'committed', canvasCommitted: true, workspaceVersion: committed.length }
  } }))
  const older = h.begin('old', 8)
  const newer = h.begin('new', 9)
  const newestFile = await h.upload(newer, h.temp('new'))
  const late = await h.upload(older, h.temp('old'))
  const staleRevision = h.begin('stale-revision', 8)
  const stale = await h.upload(staleRevision, h.temp('stale-revision'))
  assert.deepEqual(committed.map((entry) => entry.exportJobId), [newer.exportJobId])
  for (const result of [late, stale]) {
    assert.equal(result.status, 'superseded')
    assert.equal(result.fileSaved, true)
    assert.equal(result.canvasCommitted, false)
    assert.notEqual(result.output.videoPath, newestFile.output.videoPath)
    assert.deepEqual(readFileSync(result.output.videoPath), MP4)
    assert.deepEqual(await h.open().retryCanvas(result.exportJobId), result)
  }
  assert.deepEqual(h.open().get(newer.exportJobId), newestFile)
  assert.deepEqual(readFileSync(newestFile.output.videoPath), MP4)
})

test('a newer committed upload also supersedes a prior failed canvas retry', async (t) => {
  const calls = []
  const h = setup(t, () => ({ commitExport: ({ exportJobId }) => {
    calls.push(exportJobId)
    if (calls.length === 1) return { status: 'committed', canvasCommitted: false }
    return { status: 'committed', canvasCommitted: true, workspaceVersion: 19 }
  } }))
  const first = h.begin('initial-failure', 1)
  assert.equal((await h.upload(first, h.temp('first'))).status, 'canvas-failed')
  const second = h.begin('later', 1)
  assert.equal((await h.upload(second, h.temp('second'))).status, 'committed')
  const retry = await h.open().retryCanvas(first.exportJobId)
  assert.equal(retry.status, 'superseded')
  assert.equal(retry.fileSaved, true)
  assert.equal(retry.canvasCommitted, false)
  assert.deepEqual(calls, [first.exportJobId, second.exportJobId])
})

test('reclaims staging MP4 after workflow materializes project artifact and updates receipt videoPath', async (t) => {
  const artifactRoot = realpathSync(mkdtempSync(join(tmpdir(), 'clip-export-artifact-')))
  t.after(() => rmSync(artifactRoot, { recursive: true, force: true }))
  const artifactPath = join(artifactRoot, 'rendered.mp4')
  const expectedSha = createHash('sha256').update(MP4).digest('hex')
  let stagedPath
  const h = setup(t, () => ({
    commitExport: (request) => {
      stagedPath = request.output.videoPath
      assert.equal(request.output.sha256, expectedSha)
      writeFileSync(artifactPath, readFileSync(stagedPath))
      return {
        status: 'committed',
        canvasCommitted: true,
        workspaceVersion: 9,
        artifactCommitted: true,
        artifactPath,
        relativePath: 'artifacts/rendered.mp4',
        assetId: 'ast_1',
        mediaUrl: `/omnimux-workflow/api/workspaces/ws_canvas/file?path=artifacts%2Frendered.mp4&rev=sha256%3A${expectedSha}`,
        mediaHandle: { v: 1, scope: 'project-asset', workspaceId: 'ws_canvas', assetId: 'ast_1', rel: 'artifacts/rendered.mp4', sha256: expectedSha },
      }
    },
  }))
  const job = h.begin('artifact-reclaim', 3)
  const receipt = await h.upload(job, h.temp('artifact'))
  assert.equal(receipt.status, 'committed')
  assert.equal(receipt.canvasCommitted, true)
  assert.equal(receipt.output.videoPath, artifactPath)
  assert.equal(receipt.output.relativePath, 'artifacts/rendered.mp4')
  assert.equal(receipt.output.assetId, 'ast_1')
  assert.equal(receipt.output.sha256, expectedSha)
  assert.equal(existsSync(stagedPath), false)
  assert.deepEqual(readFileSync(artifactPath), MP4)
  assert.deepEqual(h.open().get(job.exportJobId), receipt)
})

test('upload with loudnessTargetLufs runs two-pass loudnorm, updates sha256, and surfaces failures (#600)', async (t) => {
  const h = setup(t)
  const fake = createFakeMediaFfmpeg({
    loudnessStats: {
      input_i: '-25.00',
      input_tp: '-6.00',
      input_lra: '3.40',
      input_thresh: '-35.20',
      target_offset: '1.10',
    },
  })
  const jobsWithFfmpeg = h.open({ mediaFfmpeg: { bin: fake.bin, runChild: fake.runChild } })
  const job = jobsWithFfmpeg.begin({
    requestId: 'loudnorm-job-1',
    projectId: 'standalone_loud',
    projectRevision: 1,
    loudnessTargetLufs: -14,
  })
  const rawTemp = h.temp('loud-input')
  const rawSha = createHash('sha256').update(MP4).digest('hex')

  const receipt = await jobsWithFfmpeg.upload({
    exportJobId: job.exportJobId,
    uploadToken: job.uploadToken,
    projectId: job.projectId,
    tempPath: rawTemp,
  })
  assert.equal(receipt.status, 'file-saved')
  assert.equal(receipt.fileSaved, true)
  assert.notEqual(receipt.output.sha256, rawSha)
  assert.equal(existsSync(rawTemp), false)
  assert.deepEqual(receipt.output.loudness, {
    targetLufs: -14,
    truePeakLimitDbtp: -1.5,
    measuredInputLufs: -25,
    measuredInputTruePeakDbtp: -6,
    applied: true,
  })

  const tempNoAudio = h.temp('loud-no-audio')
  const noAudioFake = createFakeMediaFfmpeg({
    probes: Object.fromEntries([[tempNoAudio, {
      streams: [{ codec_type: 'video', codec_name: 'h264', width: 16, height: 16 }],
      format: { duration: '1.000' },
    }]]),
  })
  const noAudioJobs = h.open({ mediaFfmpeg: { bin: noAudioFake.bin, runChild: noAudioFake.runChild } })
  const noAudioJob = noAudioJobs.begin({
    requestId: 'loudnorm-no-audio',
    projectId: 'standalone_loud',
    projectRevision: 2,
    loudnessTargetLufs: -16,
    truePeakLimitDbtp: -2,
  })
  await assert.rejects(
    () => noAudioJobs.upload({
      exportJobId: noAudioJob.exportJobId,
      uploadToken: noAudioJob.uploadToken,
      projectId: noAudioJob.projectId,
      tempPath: tempNoAudio,
    }),
    { code: 'export-loudness-no-audio' },
  )
  assert.equal(noAudioJobs.get(noAudioJob.exportJobId).status, 'upload-failed')
  assert.equal(noAudioJobs.get(noAudioJob.exportJobId).error.code, 'export-loudness-no-audio')
})

test('upload supports aspectShape focal reframe, combined reframe + loudnorm, range receipts, and error surfacing (#630)', async (t) => {
  const h = setup(t)
  const fake = createFakeMediaFfmpeg({
    loudnessStats: {
      input_i: '-22.00',
      input_tp: '-4.00',
      input_lra: '3.20',
      input_thresh: '-32.00',
      target_offset: '0.50',
    },
  })
  const jobs = h.open({ mediaFfmpeg: { bin: fake.bin, runChild: fake.runChild } })
  const job = jobs.begin({
    requestId: 'reframe-job-1',
    projectId: 'proj_reframe',
    projectRevision: 1,
    aspectShape: '9:16',
    reframe: { x: 0.15, y: 0.5 },
    rangeOnly: true,
    fromSec: 1,
    toSec: 4,
    loudnessTargetLufs: -14,
  })
  assert.throws(
    () => jobs.begin({
      requestId: 'reframe-job-1',
      projectId: 'proj_reframe',
      projectRevision: 1,
      aspectShape: '1:1',
    }),
    { code: 'export-request-mismatch' },
  )

  const staged = h.temp('reframe-input')
  const receipt = await jobs.upload({
    exportJobId: job.exportJobId,
    uploadToken: job.uploadToken,
    projectId: job.projectId,
    tempPath: staged,
  })
  assert.equal(receipt.status, 'file-saved')
  assert.deepEqual(receipt.output.range, { mode: 'explicit', startTime: 1, endTime: 4 })
  assert.deepEqual(receipt.output.reframe, {
    aspectShape: '9:16',
    x: 0.15,
    y: 0.5,
    cropW: 202,
    cropH: 360,
    cropX: 0,
    cropY: 0,
    outputWidth: 360,
    outputHeight: 640,
  })
  assert.equal(receipt.output.loudness?.applied, true)

  const failJobs = h.open({
    mediaFfmpeg: {
      bin: { ffmpeg: '', ffprobe: '', missing: true },
      runChild: fake.runChild,
    },
  })
  const failJob = failJobs.begin({
    requestId: 'reframe-job-missing-ffmpeg',
    projectId: 'proj_reframe',
    projectRevision: 2,
    aspectShape: '1:1',
  })
  await assert.rejects(
    () => failJobs.upload({
      exportJobId: failJob.exportJobId,
      uploadToken: failJob.uploadToken,
      projectId: failJob.projectId,
      tempPath: h.temp('reframe-fail'),
    }),
    { code: 'export-ffmpeg-missing' },
  )
  assert.equal(failJobs.get(failJob.exportJobId).status, 'upload-failed')
  assert.equal(failJobs.get(failJob.exportJobId).error.code, 'export-ffmpeg-missing')
})
