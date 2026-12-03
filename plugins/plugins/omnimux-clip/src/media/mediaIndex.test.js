import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { ensureClipDirs, mediaIndexPath, resolveClipPaths } from '../paths.js'
import { createNativeProject } from '../store/nativeProject.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'
import { createMediaNotesStore } from './mediaNotes.js'
import {
  createMediaIndexStore,
  indexMediaFile,
  parseBlurdetectSummary,
  parseShowinfoSceneCuts,
  parseSignalstatsSummary,
  searchProjectMedia,
} from './mediaIndex.js'

test('parseShowinfoSceneCuts, parseSignalstatsSummary, and parseBlurdetectSummary handle real FFmpeg logs cleanly', () => {
  const showinfoLog = [
    '[Parsed_showinfo_1 @ 0x1] config in time_base: 1/30, frame_rate: 30/1',
    '[Parsed_showinfo_1 @ 0x1] n:   0 pts:     37500 pts_time:1.250000 pos:123',
    '[Parsed_showinfo_1 @ 0x1] n:   1 pts:     37500 pts_time:1.250000 pos:124',
    '[Parsed_showinfo_1 @ 0x1] n:   2 pts:     72000 pts_time:2.4 pos:200',
    '[Parsed_showinfo_1 @ 0x1] n:   3 pts:    150000 pts_time:5.5 pos:300',
  ].join('\n')
  const cuts = parseShowinfoSceneCuts(showinfoLog, { durationSec: 3.0, maxSceneCuts: 2 })
  assert.deepEqual(cuts.sceneCuts, [1.25, 2.4])
  assert.equal(cuts.sceneCutsTruncated, true)

  const sig = parseSignalstatsSummary([
    'lavfi.signalstats.YAVG=38.4',
    'lavfi.signalstats.SATAVG=40.0',
    'lavfi.signalstats.YDIF=0',
    'lavfi.signalstats.YAVG=41.6',
    'lavfi.signalstats.SATAVG=44.0',
    'lavfi.signalstats.YDIF=18.2',
  ].join('\n'))
  assert.equal(sig.exposure, 'dark')
  assert.equal(sig.motionLevel, 'high')
  assert.equal(sig.avgMotion, 18.2)

  assert.deepEqual(parseBlurdetectSummary('lavfi.blur=4.2\nlavfi.blur=4.8\n'), {
    blurMetricAvailable: true,
    avgBlur: 4.5,
  })
  assert.deepEqual(parseBlurdetectSummary('No such filter: blurdetect'), {
    blurMetricAvailable: false,
    avgBlur: null,
  })
})

test('indexMediaFile caches by SHA-256, invalidates on force/params/bytes change, and handles blurdetect fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-media-index-test-'))
  try {
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(dir, 'home'), env: {} }))
    const indexStore = createMediaIndexStore({ paths })
    const filePath = join(dir, 'sample.mp4')
    const bytesV1 = Buffer.from('sample-video-v1')
    writeFileSync(filePath, bytesV1)
    const shaV1 = createHash('sha256').update(bytesV1).digest('hex')

    const fake = createFakeMediaFfmpeg({
      blurdetectUnsupported: true,
      sceneCutTimes: [0.8, 1.9],
      signalStats: { yavg: 120, satavg: 70, ydif: 4.5 },
      loudnessStats: { input_i: '-18.5', input_tp: '-2.1', input_lra: '5.4' },
    })

    const first = await indexMediaFile({
      paths,
      indexStore,
      filePath,
      sha256: shaV1,
      displayName: 'sample.mp4',
      bin: fake.bin,
      runChild: fake.runChild,
    })
    assert.equal(first.cached, false)
    assert.equal(first.mediaKind, 'video')
    assert.deepEqual(first.sceneCuts, [0.8, 1.9])
    assert.equal(first.videoQuality.exposure, 'balanced')
    assert.equal(first.videoQuality.motionLevel, 'moderate')
    assert.equal(first.videoQuality.blurMetricAvailable, false)
    assert.equal(first.audio.integratedLufs, -18.5)
    assert.equal(first.audio.silent, false)

    const callCountAfterFirst = fake.calls.length
    const second = await indexMediaFile({
      paths,
      indexStore,
      filePath,
      sha256: shaV1,
      bin: fake.bin,
      runChild: fake.runChild,
    })
    assert.equal(second.cached, true)
    assert.equal(fake.calls.length, callCountAfterFirst)

    // Threshold change busts cache
    const customThresh = await indexMediaFile({
      paths,
      indexStore,
      filePath,
      sha256: shaV1,
      sceneThreshold: 0.5,
      bin: fake.bin,
      runChild: fake.runChild,
    })
    assert.equal(customThresh.cached, false)
    assert.ok(fake.calls.length > callCountAfterFirst)

    // force=true re-indexes even with matching threshold
    const forced = await indexMediaFile({
      paths,
      indexStore,
      filePath,
      sha256: shaV1,
      sceneThreshold: 0.5,
      force: true,
      bin: fake.bin,
      runChild: fake.runChild,
    })
    assert.equal(forced.cached, false)

    // Corrupt cache recovery & non-object videoQuality/audio array sanitization
    const idxFile = mediaIndexPath(paths, shaV1)
    mkdirSync(join(idxFile, '..'), { recursive: true })
    writeFileSync(idxFile, JSON.stringify({
      schemaVersion: 1,
      sha256: shaV1,
      mediaKind: 'video',
      videoQuality: ['bad-array'],
      audio: ['bad-array'],
    }))
    const sanitized = await indexStore.get(shaV1)
    assert.equal(sanitized?.videoQuality, undefined)
    assert.equal(sanitized?.audio, undefined)
    writeFileSync(idxFile, '{corrupt json')
    assert.equal(await indexStore.get(shaV1), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('indexMediaFile handles audio-only silent track, missing ffmpeg (503), and unreadable media (422)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-media-index-edge-'))
  try {
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(dir, 'home'), env: {} }))
    const indexStore = createMediaIndexStore({ paths })
    const wavPath = join(dir, 'voice.wav')
    writeFileSync(wavPath, Buffer.from('RIFF0000WAVE'))
    const wavSha = createHash('sha256').update(Buffer.from('RIFF0000WAVE')).digest('hex')

    const silentFake = createFakeMediaFfmpeg({
      loudnessStats: { input_i: '-inf', input_tp: '-inf', input_lra: '0.0' },
    })
    const audioRes = await indexMediaFile({
      paths,
      indexStore,
      filePath: wavPath,
      sha256: wavSha,
      bin: silentFake.bin,
      runChild: silentFake.runChild,
    })
    assert.equal(audioRes.mediaKind, 'audio')
    assert.equal(audioRes.hasAudio, true)
    assert.equal(audioRes.audio.silent, true)
    assert.equal(audioRes.audio.integratedLufs, null)

    await assert.rejects(
      () => indexMediaFile({
        paths,
        indexStore,
        filePath: wavPath,
        sha256: wavSha,
        force: true,
        bin: { ffmpeg: '', ffprobe: '', missing: true },
        runChild: silentFake.runChild,
      }),
      (err) => err instanceof ClipDomainError && err.code === 'ffmpeg-missing',
    )

    const badPath = join(dir, 'unknown.bin')
    writeFileSync(badPath, Buffer.from('not-media'))
    const badSha = createHash('sha256').update(Buffer.from('not-media')).digest('hex')
    const unknownFake = createFakeMediaFfmpeg({
      probes: Object.fromEntries([[badPath, { streams: [], format: {} }]]),
    })
    await assert.rejects(
      () => indexMediaFile({
        paths,
        indexStore,
        filePath: badPath,
        sha256: badSha,
        bin: unknownFake.bin,
        runChild: unknownFake.runChild,
      }),
      (err) => err instanceof ClipDomainError && err.code === 'media-inspection-failed',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('searchProjectMedia ranks English and CJK queries across transcripts, visual notes, and media indexes with timelineClips', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-media-search-test-'))
  try {
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(dir, 'home'), env: {} }))
    const notesStore = createMediaNotesStore({ paths })
    const indexStore = createMediaIndexStore({ paths })

    const heroSha = createHash('sha256').update('hero-clip-bytes').digest('hex')
    const darkSha = createHash('sha256').update('dark-room-bytes').digest('hex')

    await notesStore.set(heroSha, {
      displayName: 'kitchen-unbox.mp4',
      summary: 'Bright morning coffee grinder unboxing shot',
      tags: ['coffee', 'unboxing'],
      shots: [{ fromSec: 1.2, toSec: 4.5, label: 'Close-up espresso crema pour in sunlit kitchen', quality: 'good' }],
    })
    await indexStore.set(heroSha, {
      displayName: 'kitchen-unbox.mp4',
      mediaKind: 'video',
      durationSec: 6.0,
      hasAudio: true,
      sceneCuts: [1.5, 4.2],
      videoQuality: { sampleFrames: 6, avgBrightness: 165, avgSaturation: 88, avgMotion: 6.4, exposure: 'balanced', motionLevel: 'moderate', blurMetricAvailable: false, avgBlur: null },
      audio: { available: true, silent: false, integratedLufs: -15.2, truePeakDbtp: -1.8, lraLu: 4.1 },
    })

    await notesStore.set(darkSha, {
      displayName: '夜间仓库实拍.mp4',
      summary: '夜间暗调仓库产品细节展示',
      tags: ['夜景', '暗调'],
      shots: [{ fromSec: 0.5, toSec: 2.0, label: '低照度产品轮廓特写', quality: 'ok' }],
    })
    await indexStore.set(darkSha, {
      displayName: '夜间仓库实拍.mp4',
      mediaKind: 'video',
      durationSec: 4.0,
      hasAudio: true,
      sceneCuts: [],
      videoQuality: { sampleFrames: 4, avgBrightness: 31.2, avgSaturation: 22.1, avgMotion: 0.4, exposure: 'dark', motionLevel: 'static', blurMetricAvailable: true, avgBlur: 3.1 },
      audio: { available: true, silent: true, integratedLufs: null, truePeakDbtp: null, lraLu: null },
    })

    const project = createNativeProject('proj-search', 'Search Demo')
    project.mediaLibrary.items.push(
      {
        id: 'm-hero',
        name: 'kitchen-unbox.mp4',
        type: 'video',
        omnimuxSource: { digest: heroSha, handle: { v: 1, scope: 'clip-vault', sha256: heroSha } },
      },
      {
        id: 'm-dark',
        name: '夜间仓库实拍.mp4',
        type: 'video',
        omnimuxSource: { digest: darkSha, handle: { v: 1, scope: 'clip-vault', sha256: darkSha } },
      },
    )
    project.timeline.tracks = [
      {
        id: 'trk-v1',
        name: 'Video',
        type: 'video',
        clips: [
          { id: 'c-hero', mediaId: 'm-hero', trackId: 'trk-v1', startTime: 2.0, duration: 3.5 },
          { id: 'c-dark', mediaId: 'm-dark', trackId: 'trk-v1', startTime: 5.5, duration: 2.0 },
        ],
        transitions: [],
      },
    ]
    project.timeline.subtitles = [
      {
        id: 'sub-1',
        trackId: 'trk-t1',
        text: 'Watch the espresso crema build right at dawn.',
        startTime: 0.8,
        endTime: 3.1,
      },
      {
        id: 'sub-2',
        trackId: 'trk-t1',
        text: '夜间暗调镜头里机身按键依然清晰。',
        startTime: 5.6,
        endTime: 7.4,
      },
    ]

    const enSearch = await searchProjectMedia({
      project,
      query: 'espresso crema',
      notesStore,
      indexStore,
    })
    assert.ok(enSearch.count >= 2)
    assert.equal(enSearch.indexedMediaCount, 2)
    assert.equal(enSearch.notedMediaCount, 2)
    assert.equal(enSearch.matches.at(0)?.source, 'note_shot')
    assert.equal(enSearch.matches.at(0)?.timelineClips.at(0)?.clipId, 'c-hero')
    assert.ok(enSearch.matches.some((m) => m.source === 'transcript' && m.text.includes('espresso crema')))

    const zhSearch = await searchProjectMedia({
      project,
      query: '夜间暗调静止',
      limit: 3,
      notesStore,
      indexStore,
    })
    assert.ok(zhSearch.count >= 1 && zhSearch.count <= 3)
    assert.ok(zhSearch.matches.some((m) => m.mediaId === 'm-dark' || (m.text && m.text.includes('夜间暗调'))))
    const idxMatch = zhSearch.matches.find((m) => m.source === 'media_index' && m.mediaId === 'm-dark')
    assert.equal(idxMatch?.videoQuality?.exposure, 'dark')
    assert.equal(idxMatch?.audio?.silent, true)
    assert.equal(idxMatch?.timelineClips.at(0)?.clipId, 'c-dark')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
