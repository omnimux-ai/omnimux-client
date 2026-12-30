/**
 * Content-addressed local media index (scene cuts, video signal stats, optional
 * blur metric, and pass-1 audio loudness) plus cross-modal project search across
 * subtitles/transcript, SHA-256 visual notes, and indexed media facts.
 * Zero `spawnSync`; all FFmpeg calls run async with `-protocol_whitelist file,pipe`.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'
import { assertInsideClipRoot, assertSha256, mediaIndexPath } from '../paths.js'
import { analyzeProjectTranscript } from '../timeline/analyzeTranscript.js'
import { items, mediaContentDigest, sha256Digest } from '../timeline/nativeProjectFields.js'
import { probeMediaStreams } from './contactSheet.js'
import { parseLoudnormJson } from './loudness.js'
import { deriveVisualTagsFromIndex, expandQueryWithSynonyms } from './visualSynonyms.js'

const INDEX_SCHEMA_VERSION = 1
const DEFAULT_SCENE_THRESHOLD = 0.3
const DEFAULT_MAX_SCENE_CUTS = 120
const MAX_DISPLAY_NAME_CHARS = 160
const MAX_SEARCH_LIMIT = 100
const DEFAULT_SEARCH_LIMIT = 20

const INDEX_FFMPEG_ERRORS = {
  canceled: 'canceled',
  timeout: 'media-inspection-failed',
  failed: 'media-inspection-failed',
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, ' ').trim().slice(0, maxLen)
}

function roundNum(value, decimals = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Number(value.toFixed(decimals))
}

function digestOfMediaItem(item) {
  const direct = mediaContentDigest(item)
  if (direct) return direct
  const fallback = sha256Digest(item?.omnimuxSource?.digest) ?? sha256Digest(item?.omnimuxSource?.handle?.sha256)
  if (fallback) return fallback
  const version = item?.omnimuxSource?.version
  if (typeof version === 'string' && version.startsWith('sha256:')) {
    return sha256Digest(version.slice('sha256:'.length))
  }
  return undefined
}

export function validateMediaIndexOptions({ sceneThreshold, maxSceneCuts, force } = {}) {
  if (force !== undefined && typeof force !== 'boolean') {
    throw ClipDomainError.invalidJson('force must be a boolean.')
  }
  if (sceneThreshold !== undefined) {
    if (typeof sceneThreshold !== 'number' || !Number.isFinite(sceneThreshold) || sceneThreshold < 0.05 || sceneThreshold > 0.95) {
      throw ClipDomainError.invalidJson('sceneThreshold must be a finite number between 0.05 and 0.95.')
    }
  }
  if (maxSceneCuts !== undefined) {
    if (!Number.isInteger(maxSceneCuts) || maxSceneCuts < 1 || maxSceneCuts > 500) {
      throw ClipDomainError.invalidJson('maxSceneCuts must be an integer between 1 and 500.')
    }
  }
  return {
    sceneThreshold: sceneThreshold === undefined ? DEFAULT_SCENE_THRESHOLD : Number(sceneThreshold.toFixed(3)),
    maxSceneCuts: maxSceneCuts === undefined ? DEFAULT_MAX_SCENE_CUTS : maxSceneCuts,
    force: force === true,
  }
}

function sanitizeVideoQuality(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const exposure = ['dark', 'balanced', 'bright'].includes(raw.exposure) ? raw.exposure : 'balanced'
  const motionLevel = ['static', 'moderate', 'high'].includes(raw.motionLevel) ? raw.motionLevel : 'static'
  return {
    sampleFrames: Number.isInteger(raw.sampleFrames) && raw.sampleFrames >= 0 ? raw.sampleFrames : 0,
    avgBrightness: numOrNull(raw.avgBrightness),
    avgSaturation: numOrNull(raw.avgSaturation),
    avgMotion: numOrNull(raw.avgMotion),
    exposure,
    motionLevel,
    blurMetricAvailable: raw.blurMetricAvailable === true,
    avgBlur: numOrNull(raw.avgBlur),
  }
}

function sanitizeAudioSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    available: raw.available === true,
    silent: raw.silent === true,
    integratedLufs: numOrNull(raw.integratedLufs),
    truePeakDbtp: numOrNull(raw.truePeakDbtp),
    lraLu: numOrNull(raw.lraLu),
  }
}

function sanitizeStoredIndex(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.schemaVersion !== INDEX_SCHEMA_VERSION) return null
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) return null
  if (!['video', 'audio', 'image'].includes(raw.mediaKind)) return null
  const sceneThreshold = typeof raw.sceneThreshold === 'number' && Number.isFinite(raw.sceneThreshold)
    ? raw.sceneThreshold
    : DEFAULT_SCENE_THRESHOLD
  const maxSceneCuts = Number.isInteger(raw.maxSceneCuts) && raw.maxSceneCuts >= 1
    ? raw.maxSceneCuts
    : DEFAULT_MAX_SCENE_CUTS
  const sceneCuts = Array.isArray(raw.sceneCuts)
    ? raw.sceneCuts.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    : []
  const displayName = cleanText(raw.displayName, MAX_DISPLAY_NAME_CHARS)
  const videoQuality = sanitizeVideoQuality(raw.videoQuality)
  const audio = sanitizeAudioSummary(raw.audio)
  const baseRecord = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    sha256: raw.sha256,
    ...(displayName ? { displayName } : {}),
    ...(typeof raw.mimeType === 'string' && raw.mimeType ? { mimeType: raw.mimeType.slice(0, 120) } : {}),
    mediaKind: raw.mediaKind,
    ...(typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) ? { durationSec: raw.durationSec } : {}),
    ...(Number.isInteger(raw.width) && raw.width > 0 ? { width: raw.width } : {}),
    ...(Number.isInteger(raw.height) && raw.height > 0 ? { height: raw.height } : {}),
    ...(typeof raw.fps === 'number' && Number.isFinite(raw.fps) ? { fps: raw.fps } : {}),
    hasAudio: raw.hasAudio === true,
    sceneThreshold,
    maxSceneCuts,
    sceneCuts,
    sceneCutsTruncated: raw.sceneCutsTruncated === true,
    ...(videoQuality ? { videoQuality } : {}),
    ...(audio ? { audio } : {}),
    indexedAt: Number.isFinite(raw.indexedAt) ? raw.indexedAt : 0,
  }
  const storedTags = Array.isArray(raw.visualTags)
    ? raw.visualTags.map((t) => cleanText(t, 40)).filter(Boolean).slice(0, 24)
    : []
  const visualTags = storedTags.length > 0 ? storedTags : deriveVisualTagsFromIndex(baseRecord)
  return {
    ...baseRecord,
    ...(visualTags.length > 0 ? { visualTags } : {}),
  }
}

export function compactMediaIndexSummary(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined
  const sceneCuts = Array.isArray(record.sceneCuts)
    ? record.sceneCuts.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    : []
  const visualTags = Array.isArray(record.visualTags)
    ? record.visualTags.filter((t) => typeof t === 'string' && t.length > 0).slice(0, 24)
    : []
  return {
    sceneCutCount: sceneCuts.length,
    sceneCuts: sceneCuts.slice(0, 20),
    ...(sceneCuts.length > 20 || record.sceneCutsTruncated === true ? { sceneCutsTruncated: true } : {}),
    visualTags,
    ...(record.videoQuality
      ? { exposure: record.videoQuality.exposure, motionLevel: record.videoQuality.motionLevel }
      : {}),
    ...(record.audio?.available
      ? { integratedLufs: record.audio.integratedLufs, silent: record.audio.silent }
      : {}),
  }
}

export function createMediaIndexStore({ paths, now = Date.now }) {
  const baseDir = paths.indexDir ?? join(paths.dir, 'index')

  async function get(digest) {
    const sha256 = assertSha256(digest)
    const file = mediaIndexPath(paths, sha256)
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    try {
      return sanitizeStoredIndex(JSON.parse(raw))
    } catch (error) {
      console.warn('[omnimux-clip] Ignoring unreadable media index cache:', sha256, error?.message ?? error)
      return null
    }
  }

  async function set(digest, entry) {
    const sha256 = assertSha256(digest)
    const file = mediaIndexPath(paths, sha256)
    const record = sanitizeStoredIndex({
      ...entry,
      schemaVersion: INDEX_SCHEMA_VERSION,
      sha256,
      indexedAt: entry?.indexedAt ?? now(),
    })
    if (!record) {
      throw ClipDomainError.invalidJson('Invalid media index record payload.')
    }
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = assertInsideClipRoot(baseDir, `${file}.${randomUUID()}.tmp`)
    try {
      await writeFile(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true }).catch((err) => {
        console.warn('[omnimux-clip] Could not clean temp media index file:', err?.message ?? err)
      })
    }
    return record
  }

  async function remove(digest) {
    const sha256 = assertSha256(digest)
    const file = mediaIndexPath(paths, sha256)
    try {
      await rm(file, { force: false })
      return { sha256, deleted: true }
    } catch (error) {
      if (error?.code === 'ENOENT') return { sha256, deleted: false }
      throw error
    }
  }

  async function list() {
    let buckets = []
    try {
      buckets = await readdir(baseDir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const entries = []
    for (const bucket of buckets) {
      if (!bucket.isDirectory() || !/^[0-9a-f]{2}$/.test(bucket.name)) continue
      const bucketDir = assertInsideClipRoot(baseDir, `${baseDir}/${bucket.name}`)
      let files = []
      try {
        files = await readdir(bucketDir, { withFileTypes: true })
      } catch (error) {
        console.warn('[omnimux-clip] Could not scan index bucket:', bucket.name, error?.message ?? error)
        continue
      }
      for (const file of files) {
        if (!file.isFile() || !/^[0-9a-f]{64}\.json$/.test(file.name)) continue
        try {
          const parsed = sanitizeStoredIndex(JSON.parse(await readFile(`${bucketDir}/${file.name}`, 'utf8')))
          if (parsed) entries.push(parsed)
        } catch (error) {
          console.warn('[omnimux-clip] Skipping unreadable index file:', file.name, error?.message ?? error)
        }
      }
    }
    entries.sort((left, right) => right.indexedAt - left.indexedAt || left.sha256.localeCompare(right.sha256))
    return entries
  }

  return { get, set, delete: remove, list, digestOfMediaItem }
}

export function parseShowinfoSceneCuts(stderr, { durationSec, maxSceneCuts = DEFAULT_MAX_SCENE_CUTS } = {}) {
  const text = String(stderr ?? '')
  const cuts = []
  let prev = -1
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('pts_time:')) continue
    if (!/\bn:\s*\d+/.test(line)) continue
    const match = /\bpts_time:([0-9]+(?:\.[0-9]+)?)/.exec(line)
    if (!match) continue
    const sec = Number(match[1])
    if (!Number.isFinite(sec) || sec < 0) continue
    const clamped = durationSec !== undefined && durationSec > 0 ? Math.min(sec, durationSec) : sec
    const rounded = Number(clamped.toFixed(3))
    if (rounded === prev) continue
    cuts.push(rounded)
    prev = rounded
  }
  const uniqueSorted = [...new Set(cuts)].sort((a, b) => a - b)
  const truncated = uniqueSorted.length > maxSceneCuts
  return {
    sceneCuts: truncated ? uniqueSorted.slice(0, maxSceneCuts) : uniqueSorted,
    sceneCutsTruncated: truncated,
  }
}

export function parseSignalstatsSummary(stderr) {
  const text = String(stderr ?? '')
  const yavg = []
  const satavg = []
  const ydif = []
  for (const line of text.split(/\r?\n/)) {
    let m = /lavfi\.signalstats\.YAVG=([0-9]+(?:\.[0-9]+)?)/.exec(line)
    if (m) {
      const val = Number(m[1])
      if (Number.isFinite(val)) yavg.push(val)
      continue
    }
    m = /lavfi\.signalstats\.SATAVG=([0-9]+(?:\.[0-9]+)?)/.exec(line)
    if (m) {
      const val = Number(m[1])
      if (Number.isFinite(val)) satavg.push(val)
      continue
    }
    m = /lavfi\.signalstats\.YDIF=([0-9]+(?:\.[0-9]+)?)/.exec(line)
    if (m) {
      const val = Number(m[1])
      if (Number.isFinite(val)) ydif.push(val)
    }
  }
  const mean = (arr) => (arr.length ? arr.reduce((sum, v) => sum + v, 0) / arr.length : null)
  const avgBrightness = roundNum(mean(yavg), 2)
  const avgSaturation = roundNum(mean(satavg), 2)
  const motionSamples = ydif.length > 1 ? ydif.slice(1) : ydif
  const avgMotion = roundNum(mean(motionSamples), 2)
  let exposure = 'balanced'
  if (avgBrightness !== null) {
    if (avgBrightness < 45) exposure = 'dark'
    else if (avgBrightness > 210) exposure = 'bright'
  }
  let motionLevel = 'static'
  if (avgMotion !== null) {
    if (avgMotion >= 15) motionLevel = 'high'
    else if (avgMotion >= 2) motionLevel = 'moderate'
  }
  return {
    sampleFrames: Math.max(yavg.length, satavg.length, ydif.length),
    avgBrightness,
    avgSaturation,
    avgMotion,
    exposure,
    motionLevel,
  }
}

export function parseBlurdetectSummary(stderr) {
  const text = String(stderr ?? '')
  const scores = []
  for (const line of text.split(/\r?\n/)) {
    const match = /lavfi\.(?:blurdetect\.)?blur=([0-9]+(?:\.[0-9]+)?)/.exec(line)
    if (match) {
      const val = Number(match[1])
      if (Number.isFinite(val)) scores.push(val)
    }
  }
  if (scores.length > 0) {
    const avgBlur = roundNum(scores.reduce((sum, v) => sum + v, 0) / scores.length, 3)
    return { blurMetricAvailable: true, avgBlur }
  }
  const summaryMatch = /\bblur mean:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(text)
  if (summaryMatch) {
    const avgBlur = roundNum(Number(summaryMatch[1]), 3)
    if (avgBlur !== null) return { blurMetricAvailable: true, avgBlur }
  }
  return { blurMetricAvailable: false, avgBlur: null }
}

function summarizeAudioLoudness(stderr) {
  const stats = parseLoudnormJson(stderr)
  if (!stats) {
    return { available: false, silent: false, integratedLufs: null, truePeakDbtp: null, lraLu: null }
  }
  const readMetric = (raw) => {
    if (typeof raw === 'string' && raw.trim().toLowerCase() === '-inf') return Number.NEGATIVE_INFINITY
    const num = Number(raw)
    return Number.isFinite(num) ? num : null
  }
  const inputI = readMetric(stats.input_i)
  const inputTp = readMetric(stats.input_tp)
  const inputLra = readMetric(stats.input_lra)
  const silent = inputI === Number.NEGATIVE_INFINITY
    || (typeof inputI === 'number' && inputI <= -99)
    || inputTp === Number.NEGATIVE_INFINITY
  if (silent) {
    return { available: true, silent: true, integratedLufs: null, truePeakDbtp: null, lraLu: null }
  }
  return {
    available: inputI !== null,
    silent: false,
    integratedLufs: roundNum(inputI, 2),
    truePeakDbtp: roundNum(inputTp, 2),
    lraLu: roundNum(inputLra, 2),
  }
}

export async function indexMediaFile({
  paths,
  indexStore,
  filePath,
  sha256,
  mimeType,
  displayName,
  sceneThreshold: rawThreshold,
  maxSceneCuts: rawMaxCuts,
  force: rawForce,
  signal,
  bin,
  runChild,
}) {
  const digest = assertSha256(sha256)
  const opts = validateMediaIndexOptions({
    sceneThreshold: rawThreshold,
    maxSceneCuts: rawMaxCuts,
    force: rawForce,
  })
  const store = indexStore ?? createMediaIndexStore({ paths })
  if (!opts.force) {
    const cached = await store.get(digest)
    if (cached
      && Math.abs(cached.sceneThreshold - opts.sceneThreshold) < 1e-6
      && cached.maxSceneCuts === opts.maxSceneCuts) {
      return { ...cached, cached: true }
    }
  }

  const usable = bin ?? await resolveFfmpegBinAsync({ signal, runChild })
  if (!usable || usable.missing) {
    throw new ClipDomainError('ffmpeg-missing', 'FFmpeg and FFprobe are required to index media files.')
  }

  const probe = await probeMediaStreams({ bin: usable, filePath, signal, runChild })
  const hasVideo = probe.kind === 'video' || probe.kind === 'image'
  const hasAudio = Boolean(probe.hasAudio)
  if (!hasVideo && !hasAudio) {
    throw new ClipDomainError('media-inspection-failed', 'Media file has neither decodable video nor audio streams.')
  }

  const commonInput = [
    '-hide_banner',
    '-nostdin',
    '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
    '-i', filePath,
  ]

  let sceneCuts = []
  let sceneCutsTruncated = false
  let videoQuality

  if (hasVideo) {
    if (probe.kind === 'video') {
      const sceneRun = await runControlled({
        cmd: usable.ffmpeg,
        args: [
          ...commonInput,
          '-vf', `select='gt(scene,${opts.sceneThreshold})',showinfo`,
          '-an',
          '-f', 'null',
          '-',
        ],
        timeoutMs: 90_000,
        signal,
        runChild,
        errorCodes: INDEX_FFMPEG_ERRORS,
      })
      const parsedCuts = parseShowinfoSceneCuts(sceneRun.stderr, {
        durationSec: probe.durationSec,
        maxSceneCuts: opts.maxSceneCuts,
      })
      sceneCuts = parsedCuts.sceneCuts
      sceneCutsTruncated = parsedCuts.sceneCutsTruncated

      const statsRun = await runControlled({
        cmd: usable.ffmpeg,
        args: [
          ...commonInput,
          '-vf', 'fps=1,scale=320:-2,signalstats,metadata=mode=print',
          '-frames:v', '60',
          '-an',
          '-f', 'null',
          '-',
        ],
        timeoutMs: 60_000,
        signal,
        runChild,
        errorCodes: INDEX_FFMPEG_ERRORS,
      })
      const sig = parseSignalstatsSummary(statsRun.stderr)

      let blur = { blurMetricAvailable: false, avgBlur: null }
      try {
        const blurRun = await runControlled({
          cmd: usable.ffmpeg,
          args: [
            ...commonInput,
            '-vf', 'fps=1,scale=320:-2,blurdetect,metadata=mode=print',
            '-frames:v', '60',
            '-an',
            '-f', 'null',
            '-',
          ],
          timeoutMs: 45_000,
          signal,
          runChild,
          errorCodes: INDEX_FFMPEG_ERRORS,
        })
        blur = parseBlurdetectSummary(blurRun.stderr)
      } catch (error) {
        if (error?.code === 'canceled') throw error
        console.warn('[omnimux-clip] Optional blurdetect unavailable for media index:', error?.message ?? error)
      }

      videoQuality = { ...sig, ...blur }
    } else {
      const statsRun = await runControlled({
        cmd: usable.ffmpeg,
        args: [
          ...commonInput,
          '-vf', 'scale=320:-2,signalstats,metadata=mode=print',
          '-frames:v', '1',
          '-an',
          '-f', 'null',
          '-',
        ],
        timeoutMs: 30_000,
        signal,
        runChild,
        errorCodes: INDEX_FFMPEG_ERRORS,
      })
      const sig = parseSignalstatsSummary(statsRun.stderr)
      videoQuality = { ...sig, motionLevel: 'static', blurMetricAvailable: false, avgBlur: null }
    }
  }

  let audio
  if (hasAudio) {
    const audioRun = await runControlled({
      cmd: usable.ffmpeg,
      args: [
        ...commonInput,
        '-vn',
        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
        '-f', 'null',
        '-',
      ],
      timeoutMs: 90_000,
      signal,
      runChild,
      errorCodes: INDEX_FFMPEG_ERRORS,
    })
    audio = summarizeAudioLoudness(audioRun.stderr)
  }

  const draftPayload = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    sha256: digest,
    ...(displayName ? { displayName: cleanText(displayName, MAX_DISPLAY_NAME_CHARS) } : {}),
    ...(mimeType ? { mimeType } : {}),
    mediaKind: probe.kind === 'image' ? 'image' : probe.kind === 'audio' ? 'audio' : 'video',
    ...(probe.durationSec !== undefined ? { durationSec: roundNum(probe.durationSec, 3) } : {}),
    ...(probe.width ? { width: probe.width } : {}),
    ...(probe.height ? { height: probe.height } : {}),
    ...(probe.fps ? { fps: probe.fps } : {}),
    hasAudio,
    sceneThreshold: opts.sceneThreshold,
    maxSceneCuts: opts.maxSceneCuts,
    sceneCuts,
    sceneCutsTruncated,
    ...(videoQuality ? { videoQuality } : {}),
    ...(audio ? { audio } : {}),
  }
  const visualTags = deriveVisualTagsFromIndex(draftPayload)
  const saved = await store.set(digest, {
    ...draftPayload,
    ...(visualTags.length > 0 ? { visualTags } : {}),
  })

  return { ...saved, cached: false }
}

const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu
const ASCII_TOKEN_RE = /[a-z0-9_:-]+/g

export function tokenizeSearchQuery(rawQuery) {
  const normalized = cleanText(rawQuery, 160).normalize('NFKC').toLowerCase()
  if (!normalized) {
    throw ClipDomainError.invalidJson('query must be a non-empty string up to 160 characters.')
  }
  const tokens = new Set()
  for (const m of normalized.matchAll(ASCII_TOKEN_RE)) {
    const cleaned = m[0]?.replace(/^[:-]+|[:-]+$/g, '')
    if (!cleaned) continue
    tokens.add(cleaned)
    if (cleaned.includes('-') || cleaned.includes(':')) {
      for (const part of cleaned.split(/[:-]+/)) {
        if (part) tokens.add(part)
      }
    }
  }
  for (const m of normalized.matchAll(CJK_RUN_RE)) {
    const run = m[0]
    if (!run) continue
    tokens.add(run)
    if (run.length === 1) {
      tokens.add(run)
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2))
      }
    }
  }
  if (tokens.size === 0) tokens.add(normalized)
  const tokenList = [...tokens]
  const syn = expandQueryWithSynonyms({ phrase: normalized, tokens: tokenList })
  return {
    phrase: normalized,
    tokens: tokenList,
    expandedTokens: syn.expandedTokens,
  }
}

function scoreText(text, queryInfo, weight = 1) {
  const raw = String(text ?? '').normalize('NFKC').toLowerCase()
  if (!raw) return 0
  let hits = 0
  for (const token of queryInfo.tokens) {
    if (raw.includes(token)) hits += 1
  }
  let synHits = 0
  if (Array.isArray(queryInfo.expandedTokens) && queryInfo.expandedTokens.length > 0) {
    for (const syn of queryInfo.expandedTokens) {
      if (raw.includes(syn)) {
        synHits += 1
        if (synHits >= 4) break
      }
    }
  }
  const exactBonus = raw.includes(queryInfo.phrase) ? 6 : 0
  if (hits === 0 && synHits === 0 && exactBonus === 0) return 0
  return Number(((hits * 2 + synHits * 0.9 + exactBonus) * weight).toFixed(2))
}

function mediaFacetText(entry) {
  const parts = [
    entry.displayName ?? '',
    entry.mediaKind,
  ]
  const derivedTags = Array.isArray(entry.visualTags) && entry.visualTags.length > 0
    ? entry.visualTags
    : deriveVisualTagsFromIndex(entry)
  if (derivedTags.length > 0) {
    parts.push(derivedTags.join(' '))
  }
  const q = entry.videoQuality
  if (q) {
    parts.push(q.exposure)
    if (q.exposure === 'dark') parts.push('dark underexposed lowlight dim 暗 偏暗 暗调 低照度')
    if (q.exposure === 'bright') parts.push('bright overexposed highlight 亮 过曝 高亮 明亮')
    if (q.exposure === 'balanced') parts.push('balanced exposure 均衡 正常曝光')
    parts.push(q.motionLevel)
    if (q.motionLevel === 'static') parts.push('static still fixed 静止 固定 无晃动')
    if (q.motionLevel === 'moderate') parts.push('moderate motion 平稳 运动')
    if (q.motionLevel === 'high') parts.push('high motion fast action shaky 剧烈 高动态 快速 运动')
  }
  if (Array.isArray(entry.sceneCuts) && entry.sceneCuts.length > 0) {
    parts.push('scene cut cuts transition 切镜 转场 分镜 镜头切换')
  }
  if (entry.audio) {
    if (entry.audio.silent) {
      parts.push('silent muted no-audio 静音 无声 无音频')
    } else {
      parts.push('audio sound loudnorm 音频 有声')
      if (typeof entry.audio.integratedLufs === 'number') {
        if (entry.audio.integratedLufs < -22) parts.push('quiet soft low-volume 安静 偏轻 小声')
        else if (entry.audio.integratedLufs > -11) parts.push('loud high-volume 响亮 大声')
      }
    }
  }
  return parts.join(' ')
}

function collectMediaPlacements(project) {
  const placements = new Map()
  for (const track of items(project?.timeline?.tracks)) {
    for (const clip of items(track?.clips)) {
      if (!clip?.mediaId) continue
      const startSec = Number.isFinite(clip.startTime) ? Number(clip.startTime.toFixed(3)) : 0
      const durationSec = Number.isFinite(clip.duration) ? Number(clip.duration.toFixed(3)) : 0
      const entry = {
        clipId: clip.id,
        trackId: track.id,
        trackType: track.type,
        startSec,
        endSec: Number((startSec + durationSec).toFixed(3)),
        durationSec,
      }
      const list = placements.get(clip.mediaId) ?? []
      list.push(entry)
      placements.set(clip.mediaId, list)
    }
  }
  return placements
}

const SOURCE_PRIORITY = {
  note_shot: 0,
  note: 1,
  transcript: 2,
  media_index: 3,
}

export async function searchProjectMedia({
  project,
  query,
  limit = DEFAULT_SEARCH_LIMIT,
  notesStore,
  indexStore,
}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
    throw ClipDomainError.invalidJson(`limit must be an integer between 1 and ${MAX_SEARCH_LIMIT}.`)
  }
  const queryInfo = tokenizeSearchQuery(query)
  const placements = collectMediaPlacements(project)
  const matches = []

  // 1) Timeline transcript / subtitle sentences
  try {
    const transcript = analyzeProjectTranscript(project, {})
    for (const sentence of transcript.sentences ?? []) {
      const score = scoreText(sentence.text, queryInfo, 1.3)
      if (score <= 0) continue
      matches.push({
        source: 'transcript',
        score,
        startSec: sentence.startSec,
        endSec: sentence.endSec,
        text: sentence.text,
        ...(sentence.speaker ? { speaker: sentence.speaker } : {}),
        sentenceIndex: sentence.index,
      })
    }
  } catch (error) {
    if (error instanceof ClipDomainError && error.code === 'invalid-json') {
      console.warn('[omnimux-clip] Skipping transcript search on project:', project?.id, error.message)
    } else {
      throw error
    }
  }

  // 2) Deduplicated SHA-256 visual notes + local media index for project media items
  const mediaItems = items(project?.mediaLibrary?.items)
  const mediaBySha = new Map()
  for (const media of mediaItems) {
    const sha256 = digestOfMediaItem(media)
    if (!sha256) continue
    const bucket = mediaBySha.get(sha256) ?? []
    bucket.push({
      mediaId: media.id,
      displayName: cleanText(media.name, MAX_DISPLAY_NAME_CHARS),
      timelineClips: placements.get(media.id) ?? [],
    })
    mediaBySha.set(sha256, bucket)
  }

  let indexedMediaCount = 0
  let notedMediaCount = 0

  for (const [sha256, refs] of mediaBySha.entries()) {
    const primaryRef = refs[0]
    const timelineClips = refs.flatMap((r) => r.timelineClips)
    const mediaIds = refs.map((r) => r.mediaId)

    const note = notesStore ? await notesStore.get(sha256) : null
    if (note) {
      notedMediaCount += 1
      const summaryText = [
        note.displayName ?? primaryRef.displayName ?? '',
        note.summary,
        ...(note.tags ?? []),
      ].join(' ')
      const summaryScore = scoreText(summaryText, queryInfo, 1.25)
      if (summaryScore > 0) {
        matches.push({
          source: 'note',
          score: summaryScore,
          sha256,
          mediaId: primaryRef.mediaId,
          mediaIds,
          displayName: note.displayName ?? primaryRef.displayName,
          summary: note.summary,
          tags: note.tags,
          timelineClips,
        })
      }
      for (const shot of note.shots ?? []) {
        const shotText = `${shot.label} ${shot.quality ?? ''} ${note.displayName ?? primaryRef.displayName ?? ''}`
        const shotScore = scoreText(shotText, queryInfo, 1.45)
        if (shotScore > 0) {
          matches.push({
            source: 'note_shot',
            score: shotScore,
            sha256,
            mediaId: primaryRef.mediaId,
            mediaIds,
            displayName: note.displayName ?? primaryRef.displayName,
            fromSec: shot.fromSec,
            toSec: shot.toSec,
            label: shot.label,
            ...(shot.quality ? { quality: shot.quality } : {}),
            timelineClips,
          })
        }
      }
    }

    const idx = indexStore ? await indexStore.get(sha256) : null
    if (idx) {
      indexedMediaCount += 1
      const facetScore = scoreText(mediaFacetText({ ...idx, displayName: idx.displayName ?? primaryRef.displayName }), queryInfo, 1.0)
      if (facetScore > 0) {
        matches.push({
          source: 'media_index',
          score: facetScore,
          sha256,
          mediaId: primaryRef.mediaId,
          mediaIds,
          displayName: idx.displayName ?? primaryRef.displayName,
          mediaKind: idx.mediaKind,
          sceneCutCount: Array.isArray(idx.sceneCuts) ? idx.sceneCuts.length : 0,
          sceneCuts: Array.isArray(idx.sceneCuts) ? idx.sceneCuts.slice(0, 12) : [],
          ...(Array.isArray(idx.visualTags) && idx.visualTags.length > 0 ? { visualTags: idx.visualTags } : {}),
          ...(idx.videoQuality ? { videoQuality: idx.videoQuality } : {}),
          ...(idx.audio ? { audio: idx.audio } : {}),
          timelineClips,
        })
      }
    }
  }

  matches.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    const pDiff = (SOURCE_PRIORITY[left.source] ?? 9) - (SOURCE_PRIORITY[right.source] ?? 9)
    if (pDiff !== 0) return pDiff
    const lTime = left.fromSec ?? left.startSec ?? left.timelineClips?.[0]?.startSec ?? Number.MAX_SAFE_INTEGER
    const rTime = right.fromSec ?? right.startSec ?? right.timelineClips?.[0]?.startSec ?? Number.MAX_SAFE_INTEGER
    return lTime - rTime
  })

  const sliced = matches.slice(0, limit)
  return {
    projectId: project.id,
    query: cleanText(query, 160),
    ...(queryInfo.expandedTokens.length > 0 ? { expandedTerms: queryInfo.expandedTokens.slice(0, 16) } : {}),
    totalMatches: matches.length,
    count: sliced.length,
    indexedMediaCount,
    notedMediaCount,
    matches: sliced,
  }
}

/**
 * Deduplicate and index unindexed media assets in a project (up to `limit`).
 */
export async function indexProjectMedia({
  project,
  paths,
  indexStore,
  resolveMedia,
  sceneThreshold,
  maxSceneCuts,
  force = false,
  limit = 12,
  signal,
  bin,
  runChild,
}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
    throw ClipDomainError.invalidJson('limit must be an integer between 1 and 25 when indexing project media.')
  }
  const opts = validateMediaIndexOptions({ sceneThreshold, maxSceneCuts, force })
  const store = indexStore ?? createMediaIndexStore({ paths })
  const rawItems = items(project?.mediaLibrary?.items)
  const uniqueBySha = new Map()
  let skippedNoDigest = 0

  for (const media of rawItems) {
    if (!media || media.isPlaceholder === true || media.missing === true) {
      skippedNoDigest += 1
      continue
    }
    const sha256 = digestOfMediaItem(media)
    if (!sha256) {
      skippedNoDigest += 1
      continue
    }
    if (!uniqueBySha.has(sha256)) {
      uniqueBySha.set(sha256, { media, sha256 })
    }
  }

  let indexedCount = 0
  let cachedCount = 0
  let failedCount = 0
  const uncachedTargets = []
  const processedItems = []

  // Partition cached vs uncached entries first so already-cached items never consume `limit` for new assets.
  for (const entry of uniqueBySha.values()) {
    const { media, sha256 } = entry
    const displayName = cleanText(media.name, MAX_DISPLAY_NAME_CHARS)
    if (!opts.force) {
      const existing = await store.get(sha256)
      if (existing
        && Math.abs(existing.sceneThreshold - opts.sceneThreshold) < 1e-6
        && existing.maxSceneCuts === opts.maxSceneCuts) {
        cachedCount += 1
        processedItems.push({
          mediaId: media.id,
          sha256,
          ...(displayName ? { displayName } : {}),
          status: 'cached',
          cached: true,
          visualTags: existing.visualTags ?? [],
        })
        continue
      }
    }
    uncachedTargets.push(entry)
  }

  const skippedOverLimit = Math.max(0, uncachedTargets.length - limit)
  const selected = uncachedTargets.slice(0, limit)
  for (const { media, sha256 } of selected) {
    if (signal?.aborted) {
      throw new ClipDomainError('canceled', 'Project media indexing was canceled.')
    }
    const displayName = cleanText(media.name, MAX_DISPLAY_NAME_CHARS)
    if (typeof resolveMedia !== 'function') {
      failedCount += 1
      processedItems.push({
        mediaId: media.id,
        sha256,
        ...(displayName ? { displayName } : {}),
        status: 'failed',
        error: 'Media resolver is unavailable for indexing.',
      })
      continue
    }
    let resolved
    try {
      resolved = await resolveMedia(media)
      const indexed = await indexMediaFile({
        paths,
        indexStore: store,
        filePath: resolved.filePath,
        sha256,
        mimeType: resolved.mimeType ?? media.sourceFile?.type,
        displayName: displayName || resolved.displayName,
        sceneThreshold: opts.sceneThreshold,
        maxSceneCuts: opts.maxSceneCuts,
        force: opts.force,
        signal,
        bin,
        runChild,
      })
      indexedCount += 1
      processedItems.push({
        mediaId: media.id,
        sha256,
        ...(displayName ? { displayName } : {}),
        status: indexed.cached ? 'cached' : 'indexed',
        cached: indexed.cached,
        visualTags: indexed.visualTags ?? [],
        sceneCutCount: indexed.sceneCuts?.length ?? 0,
      })
    } catch (error) {
      if (error?.code === 'canceled' || signal?.aborted) throw error
      failedCount += 1
      processedItems.push({
        mediaId: media.id,
        sha256,
        ...(displayName ? { displayName } : {}),
        status: 'failed',
        error: cleanText(error?.message ?? 'Media indexing failed.', 160) || 'Media indexing failed.',
      })
    } finally {
      await resolved?.cleanup?.().catch(() => {})
    }
  }

  return {
    projectId: project.id,
    totalMedia: rawItems.length,
    uniqueMediaCount: uniqueBySha.size,
    processedCount: processedItems.length,
    indexedCount,
    cachedCount,
    skippedCount: skippedNoDigest + skippedOverLimit,
    failedCount,
    items: processedItems,
  }
}

/**
 * Non-blocking single-worker SHA-256 deduplicated background auto-indexer.
 */
export function createProjectAutoIndexer({
  paths,
  indexStore,
  resolveMedia,
  maxQueue = 32,
  bin,
  runChild,
} = {}) {
  const store = indexStore ?? createMediaIndexStore({ paths })
  const pending = new Map()
  let activeSha = null
  let running = false
  let disposed = false
  let controller = null
  const waiters = new Set()
  const counters = { indexed: 0, cached: 0, failed: 0, dropped: 0 }

  const notifyIdle = () => {
    if (!running && pending.size === 0) {
      const copy = [...waiters]
      waiters.clear()
      for (const resolve of copy) resolve()
    }
  }

  async function drain() {
    if (running || disposed) return
    running = true
    try {
      while (!disposed && pending.size > 0) {
        const nextEntry = pending.entries().next().value
        if (!nextEntry) break
        const [sha256, job] = nextEntry
        pending.delete(sha256)
        activeSha = sha256
        controller = new AbortController()
        let resolved
        try {
          const existing = await store.get(sha256)
          if (existing) {
            counters.cached += 1
            continue
          }
          if (typeof resolveMedia !== 'function') {
            counters.failed += 1
            continue
          }
          resolved = await resolveMedia(job, controller.signal)
          if (disposed || controller.signal.aborted) break
          const indexed = await indexMediaFile({
            paths,
            indexStore: store,
            filePath: resolved.filePath,
            sha256,
            mimeType: resolved.mimeType ?? job.mimeType,
            displayName: job.displayName ?? resolved.displayName,
            signal: controller.signal,
            bin,
            runChild,
          })
          if (indexed.cached) counters.cached += 1
          else counters.indexed += 1
        } catch (error) {
          if (!disposed && error?.code !== 'canceled') {
            counters.failed += 1
            console.warn('[omnimux-clip] Background auto-index skipped:', sha256, error?.message ?? error)
          }
        } finally {
          await resolved?.cleanup?.().catch(() => {})
          activeSha = null
          controller = null
        }
      }
    } finally {
      running = false
      notifyIdle()
    }
  }

  function enqueue(job) {
    if (disposed) return { queued: false, reason: 'disposed' }
    const digest = sha256Digest(job?.sha256)
    if (!digest) return { queued: false, reason: 'invalid-sha256' }
    if (pending.has(digest) || activeSha === digest) {
      return { queued: false, reason: 'deduped', sha256: digest }
    }
    if (pending.size >= maxQueue) {
      counters.dropped += 1
      return { queued: false, reason: 'queue-full' }
    }
    pending.set(digest, { ...job, sha256: digest })
    queueMicrotask(() => { void drain() })
    return { queued: true, sha256: digest }
  }

  function flush() {
    if (!running && pending.size === 0) return Promise.resolve()
    return new Promise((resolve) => { waiters.add(resolve) })
  }

  function stats() {
    return {
      queued: pending.size,
      running,
      activeSha,
      disposed,
      ...counters,
    }
  }

  function dispose() {
    disposed = true
    pending.clear()
    controller?.abort()
    controller = null
    notifyIdle()
  }

  return { enqueue, flush, stats, dispose }
}
