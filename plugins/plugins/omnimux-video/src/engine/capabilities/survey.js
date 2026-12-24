import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { DEFAULT_MAX_RAW_STDOUT_BYTES } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import {
  computeThumbDims,
  decodeSmallFrames,
  detectAdaptiveCuts,
  probeVideoStream,
  rgbToGray,
} from '../frame-analysis.js'
import { computeRhythmCurve } from '../forensics-math.js'
import { isDrawtextMissing } from './compare.js'
import * as forensics from './forensics.js'

export const slug = 'video_survey'
export const timeoutMs = 300_000
export const destKind = 'multi'

const VALID_MODES = new Set(['overview', 'zoom', 'pack_ir'])
const SHEET_MAX_SIDE = 1568

function requireNumIn(val, key, min, max) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    throw new VideoError('video-invalid-input', `${key} must be finite in [${min}, ${max}]`)
  }
  const v = Number(val)
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new VideoError('video-invalid-input', `${key} must be finite in [${min}, ${max}]`)
  }
  return v
}

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_survey requires videoUrl')
  }
  const mode = input?.mode ?? 'overview'
  if (!VALID_MODES.has(mode)) {
    throw new VideoError('video-invalid-input', 'mode must be "overview", "zoom", or "pack_ir"')
  }
  if (mode === 'overview' && input?.maxTiles !== undefined && input?.maxTiles !== null) {
    const v = Number(input.maxTiles)
    if (!Number.isInteger(v) || v < 4 || v > 120) {
      throw new VideoError('video-invalid-input', 'maxTiles must be an integer in [4, 120]')
    }
  }
  if (mode === 'pack_ir' && input?.maxAnalysisSeconds !== undefined && input?.maxAnalysisSeconds !== null) {
    requireNumIn(input.maxAnalysisSeconds, 'maxAnalysisSeconds', 1, 600)
  }
  if (mode === 'pack_ir' && input?.forensics !== undefined && input?.forensics !== null && (typeof input.forensics !== 'object' || Array.isArray(input.forensics))) {
    throw new VideoError('video-invalid-input', 'forensics must be a plain object')
  }
  if (mode === 'zoom') {
    const start = requireNumIn(input?.startSeconds, 'startSeconds', 0, 86400)
    const end = requireNumIn(input?.endSeconds, 'endSeconds', 0.001, 86400)
    if (end <= start) {
      throw new VideoError('video-invalid-input', 'zoom mode requires 0 <= startSeconds < endSeconds')
    }
    if (end - start > 15) {
      throw new VideoError('video-invalid-input', 'zoom span (endSeconds - startSeconds) must be <= 15s')
    }
    if (input?.frameCount !== undefined && input?.frameCount !== null) {
      const fc = Number(input.frameCount)
      if (!Number.isInteger(fc) || fc < 2 || fc > 18) {
        throw new VideoError('video-invalid-input', 'frameCount must be an integer in [2, 18]')
      }
    }
  }
}

function round3(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

function estimateTokens(text) {
  let ascii = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) < 128) ascii += 1
  }
  return Math.floor(ascii / 4 + (text.length - ascii) * 0.75) + 1
}

function even(n) {
  const v = Math.max(16, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

function pickAdaptiveTimestamps(durationSec, maxTiles, changeValues, stepSeconds, cutTimes, fps = 15) {
  const count = Math.min(maxTiles, Math.max(4, Math.ceil(durationSec * 4)))
  const halfEven = Math.max(2, Math.floor(count * 0.5))
  const safeEnd = Math.max(0, durationSec - Math.max(0.1, 1.5 / Math.max(1, fps)))
  const targets = new Set()

  // 50% evenly spaced
  for (let i = 0; i < halfEven; i += 1) {
    const t = (i * safeEnd) / Math.max(1, halfEven - 1)
    targets.add(round3(t))
  }
  // Prioritize detected cut times
  for (const ct of cutTimes) {
    if (targets.size >= count) break
    targets.add(round3(Math.max(0, Math.min(safeEnd, ct))))
  }
  // Fill remaining slots with highest visual change buckets
  if (Array.isArray(changeValues) && changeValues.length > 0 && targets.size < count) {
    const ranked = changeValues
      .map((val, idx) => ({ val, t: round3(Math.min(safeEnd, (idx + 0.5) * stepSeconds)) }))
      .sort((a, b) => b.val - a.val)
    for (const item of ranked) {
      if (targets.size >= count) break
      if ([...targets].every((existing) => Math.abs(existing - item.t) >= 0.08)) {
        targets.add(item.t)
      }
    }
  }

  return [...targets].sort((a, b) => a - b).slice(0, maxTiles)
}

function floorEven(n) {
  const v = Math.max(16, Math.floor(n))
  return v % 2 === 0 ? v : v - 1
}

export function chooseSheetGrid(tileCount, srcW, srcH) {
  const aspect = srcH > 0 ? srcW / srcH : 16 / 9
  let bestCols = 1
  let bestScore = Number.POSITIVE_INFINITY
  for (let cols = 1; cols <= tileCount; cols += 1) {
    const rows = Math.ceil(tileCount / cols)
    const sheetAspect = (cols * aspect) / rows
    const score = Math.abs(Math.log(Math.max(0.1, sheetAspect)))
    if (score < bestScore) { bestScore = score; bestCols = cols }
  }
  const rows = Math.ceil(tileCount / bestCols)
  // Constrain width <= SHEET_MAX_SIDE (cols * tileW) and height <= SHEET_MAX_SIDE (rows * tileW / aspect).
  const rawTileW = Math.floor(SHEET_MAX_SIDE / Math.max(bestCols, rows / Math.max(0.25, aspect)))
  const tileW = floorEven(Math.max(96, Math.min(384, rawTileW)))
  const tileH = floorEven(Math.max(96, Math.min(384, Math.floor(tileW / Math.max(0.25, aspect)))))
  return { cols: bestCols, rows, tileW, tileH }
}

async function renderContactSheet({ videoUrl, timestamps, destPath, srcW, srcH, tmpDir, ctx, degraded, prefix }) {
  const { cols, rows, tileW, tileH } = chooseSheetGrid(timestamps.length, srcW, srcH)
  const hasFile = async (p) => {
    try {
      const info = await stat(p)
      return info.isFile() && info.size > 0
    } catch (error) {
      if (error && /** @type {any} */ (error).code === 'ENOENT') return false
      throw error
    }
  }
  const framePaths = []
  const usedTimestamps = []
  for (let i = 0; i < timestamps.length; i += 1) {
    const fp = join(tmpDir, `${prefix}-${String(i + 1).padStart(3, '0')}.jpg`)
    const vf = `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2:black,format=yuvj420p`
    await ctx.runFfmpeg(['-ss', String(timestamps[i]), '-i', videoUrl, '-frames:v', '1', '-vf', vf, '-q:v', '3', fp])
    let ok = await hasFile(fp)
    let usedT = timestamps[i]
    if (!ok) {
      usedT = Math.max(0, round3(timestamps[i] - 0.2))
      await ctx.runFfmpeg(['-ss', String(usedT), '-i', videoUrl, '-frames:v', '1', '-vf', vf, '-q:v', '3', fp])
      ok = await hasFile(fp)
    }
    if (ok) {
      framePaths.push(fp)
      usedTimestamps.push(usedT)
    }
  }
  if (framePaths.length === 0) {
    throw new VideoError('video-ffmpeg-failed', 'video_survey could not extract any preview frames')
  }

  const finalGrid = framePaths.length === timestamps.length
    ? { cols, rows, tileW, tileH }
    : chooseSheetGrid(framePaths.length, srcW, srcH)
  const outCols = finalGrid.cols
  const outRows = finalGrid.rows

  const buildTileArgs = (withLabels) => {
    const args = []
    for (const fp of framePaths) args.push('-i', fp)
    const labels = []
    const outs = []
    for (let i = 0; i < framePaths.length; i += 1) {
      const txt = `${String(i + 1).padStart(2, '0')} ${usedTimestamps[i].toFixed(1)}s`.replace(/:/g, '\\:')
      const draw = withLabels
        ? `drawtext=text='${txt}':expansion=none:x=4:y=4:fontsize=12:fontcolor=white:box=1:boxcolor=black@0.65`
        : 'null'
      labels.push(`[${i}:v]${draw}[t${i}]`)
      outs.push(`[t${i}]`)
    }
    const fc = framePaths.length === 1
      ? `${labels[0]};[t0]scale=${tileW}:${tileH},format=yuvj420p[sheet]`
      : `${labels.join(';')};${outs.join('')}xstack=inputs=${framePaths.length}:layout=${Array.from({ length: framePaths.length }, (_, i) => {
        const c = i % outCols
        const r = Math.floor(i / outCols)
        return `${c * tileW}_${r * tileH}`
      }).join('|')},format=yuvj420p[sheet]`
    args.push('-filter_complex', fc, '-map', '[sheet]', '-frames:v', '1', '-q:v', '2', destPath)
    return args
  }

  ctx.addFile(destPath)
  let labelsApplied = true
  try {
    await ctx.runFfmpeg(buildTileArgs(true))
  } catch (error) {
    if ((error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) || !isDrawtextMissing(error)) {
      throw error
    }
    labelsApplied = false
    if (!degraded.includes('drawtext-missing')) degraded.push('drawtext-missing')
    await ctx.runFfmpeg(buildTileArgs(false))
  }
  return { cols: outCols, rows: outRows, tileW, tileH, labelsApplied, usedTimestamps }
}

async function runOverview(input, videoUrl, ctx) {
  const info = await probeVideoStream(videoUrl, ctx)
  const duration = info.duration > 0 ? info.duration : 1
  const maxTiles = Number(input.maxTiles ?? 48)
  const analysisFps = Math.min(info.fps > 0 ? info.fps : 10, 10)
  const { width, height } = computeThumbDims(info.width, info.height, 96, 'width')
  const frameCap = Math.min(2400, Math.floor((DEFAULT_MAX_RAW_STDOUT_BYTES * 0.5) / Math.max(1, width * height * 3)))
  const degraded = []
  const maxFrames = Math.max(8, frameCap)
  const rgbFrames = await decodeSmallFrames(videoUrl, {
    width,
    height,
    fps: analysisFps,
    maxFrames,
    pixFmt: 'rgb24',
  }, ctx)
  const decodedDur = rgbFrames.length / Math.max(1, analysisFps)
  if (duration > decodedDur + 0.5 && rgbFrames.length >= maxFrames) {
    degraded.push('overview-frame-budget-cap')
  }
  const effectiveDuration = rgbFrames.length >= maxFrames ? Math.min(duration, decodedDur) : duration
  const grayFrames = rgbFrames.map((rgb) => rgbToGray(rgb, width, height))
  const { cuts, shots } = detectAdaptiveCuts(rgbFrames, width, height, analysisFps)
  const rhythm = computeRhythmCurve(grayFrames, width, height, analysisFps, 0.25)
  const timestamps = pickAdaptiveTimestamps(effectiveDuration, maxTiles, rhythm.values, rhythm.stepSeconds, cuts.map((c) => c.time), info.fps || analysisFps)

  const perSheet = 48
  const sheets = []
  const files = []
  for (let offset = 0, sheetIdx = 1; offset < timestamps.length; offset += perSheet, sheetIdx += 1) {
    const chunk = timestamps.slice(offset, offset + perSheet)
    const destPath = join(ctx.dest, `sheet-${String(sheetIdx).padStart(3, '0')}.jpg`)
    const layout = await renderContactSheet({
      videoUrl,
      timestamps: chunk,
      destPath,
      srcW: info.width || 720,
      srcH: info.height || 1280,
      tmpDir: ctx.tmpDir,
      ctx,
      degraded,
      prefix: `ov${sheetIdx}`,
    })
    const { usedTimestamps, ...layoutMeta } = layout
    files.push({ path: destPath, kind: 'image', meta: { role: 'survey-overview', sheetIndex: sheetIdx, tileCount: usedTimestamps.length } })
    const tiles = usedTimestamps.map((timeSeconds, idx) => {
      const frame = Math.round(timeSeconds * (info.fps || analysisFps))
      const shot = shots.find((s) => timeSeconds >= s.start && timeSeconds <= s.end)
      const isCut = cuts.some((c) => Math.abs(c.time - timeSeconds) <= 0.12)
      const bucketIdx = Math.min(rhythm.values.length - 1, Math.max(0, Math.floor(timeSeconds / rhythm.stepSeconds)))
      return {
        tileIndex: offset + idx + 1,
        frame,
        timeSeconds,
        shotIndex: shot ? shot.index : 1,
        isCut,
        changeScore: rhythm.values[bucketIdx] ?? 0,
      }
    })
    sheets.push({ path: destPath, ...layoutMeta, tiles })
  }

  const indexPayload = {
    mode: 'overview',
    video: { width: info.width, height: info.height, fps: round3(info.fps), duration: round3(duration), nbFrames: info.nbFrames },
    sheets,
    cuts,
    shots,
    degraded,
  }
  const indexPath = join(ctx.dest, 'survey-index.json')
  ctx.addFile(indexPath)
  await writeFile(indexPath, JSON.stringify(indexPayload, null, 2), 'utf8')
  files.push({ path: indexPath, kind: 'json', meta: { role: 'survey-index' } })

  return { files, result: indexPayload }
}

async function runZoom(input, videoUrl, ctx) {
  const info = await probeVideoStream(videoUrl, ctx)
  const startSeconds = Number(input.startSeconds)
  const endSeconds = info.duration > 0 ? Math.min(Number(input.endSeconds), info.duration) : Number(input.endSeconds)
  if (endSeconds <= startSeconds) {
    throw new VideoError('video-invalid-input', 'zoom startSeconds exceeds video duration')
  }
  const frameCount = Number(input.frameCount ?? 12)
  const timestamps = Array.from({ length: frameCount }, (_, i) =>
    round3(startSeconds + ((endSeconds - startSeconds) * i) / Math.max(1, frameCount - 1)))

  const degraded = []
  const destPath = join(ctx.dest, 'zoom-001.jpg')
  const layout = await renderContactSheet({
    videoUrl,
    timestamps,
    destPath,
    srcW: info.width || 720,
    srcH: info.height || 1280,
    tmpDir: ctx.tmpDir,
    ctx,
    degraded,
    prefix: 'zm',
  })
  const { usedTimestamps, ...layoutMeta } = layout
  const files = [{ path: destPath, kind: 'image', meta: { role: 'survey-zoom', startSeconds: round3(startSeconds), endSeconds: round3(endSeconds) } }]
  const tiles = usedTimestamps.map((timeSeconds, i) => ({
    tileIndex: i + 1,
    frame: Math.round(timeSeconds * (info.fps || 30)),
    timeSeconds,
  }))
  const indexPayload = {
    mode: 'zoom',
    video: { width: info.width, height: info.height, fps: round3(info.fps), duration: round3(info.duration) },
    range: { startSeconds: round3(startSeconds), endSeconds: round3(endSeconds) },
    sheets: [{ path: destPath, ...layoutMeta, tiles }],
    degraded,
  }
  const indexPath = join(ctx.dest, 'survey-index.json')
  ctx.addFile(indexPath)
  await writeFile(indexPath, JSON.stringify(indexPayload, null, 2), 'utf8')
  files.push({ path: indexPath, kind: 'json', meta: { role: 'survey-index' } })

  return { files, result: indexPayload }
}

function buildTimelineMd(forensic, analysisData) {
  const lines = [
    '# 分镜时间轴',
    '',
    '> 标 `~` 的字段为确定性取证推断，须结合画面复核后确认。',
    '',
    '| 镜号 | 时间 | 帧区间 | 转场入 | 机位/推拉 | 光线/调色 | made~ | 置信/状态 | 复用 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  const shotList = Array.isArray(forensic?.shots) ? forensic.shots : []
  const vlmShots = Array.isArray(analysisData?.shots) ? analysisData.shots : []
  for (const s of shotList) {
    const tr = s.transition
      ? `${s.transition.type}${s.transition.direction ? `(${s.transition.direction})` : ''}${s.transition.duration > 0 ? ` ${s.transition.duration}s` : ''}`
      : s.transitionIn
    const mot = s.motion?.isStillMotion
      ? `still_motion(z=${s.motion.zoomPerSecond},px=${s.motion.panXPerSecond},py=${s.motion.panYPerSecond})`
      : s.motion?.cameraMode || 'unknown'
    const light = s.spatial ? `${s.spatial.lightingSetupHint}/${s.spatial.colorGradeStyle}` : '—'
    const pred = s.prediction || { label: 'unknown', confidence: 0, unconfirmed: true }
    const state = pred.unconfirmed ? '待确认' : '已定'
    const reuse = s.sameClipAs ? `同镜#${s.sameClipAs}` : '—'
    lines.push(`| ${String(s.index).padStart(2, '0')} | ${s.start}-${s.end}s | @${s.startFrame}-@${s.endFrame} | ${tr} | ${mot} | ${light} | ${pred.label} | ${(pred.confidence * 100).toFixed(0)}% ${state} | ${reuse} |`)
    const vlm = vlmShots.find((x) => x.index === s.index)
    if (vlm?.description) {
      lines.push(`> 观察：${String(vlm.description).replace(/\n+/g, ' ').slice(0, 120)}`)
    }
  }
  return lines.join('\n') + '\n'
}

function buildRhythmMd(forensic) {
  const lines = [
    '# 节奏与关键帧曲线',
    '',
    `- 分析帧率：${forensic.analysisFps} fps`,
    `- 节奏桶步长：${forensic.rhythmCurve?.stepSeconds ?? 0.25}s`,
    `- 峰值时刻：${(forensic.rhythmCurve?.peakTimes || []).map((t) => `${t}s`).join(', ') || '无明显峰值'}`,
    '',
    '## 切点清单',
    '',
    '| 序号 | 帧号 | 时间 | 类型 | 跨度 | 方向/介质 |',
    '| --- | --- | --- | --- | --- | --- |',
  ]
  const cuts = Array.isArray(forensic.cuts) ? forensic.cuts : []
  cuts.forEach((c, idx) => {
    const tr = c.transition || {}
    const dir = tr.direction || tr.via || '—'
    lines.push(`| ${idx + 1} | @${c.frame} | ${c.time}s | ${c.kind} | ${tr.duration ? `${tr.start}-${tr.end}s` : '瞬切'} | ${dir} |`)
  })
  if (forensic.rhythmCurve?.values?.length) {
    lines.push('', '## 变化曲线（归一化 0-1）', '', '```json', JSON.stringify(forensic.rhythmCurve.values), '```')
  }
  return lines.join('\n') + '\n'
}

async function runPackIr(input, videoUrl, ctx) {
  const forensic = input.forensics && typeof input.forensics === 'object' && !Array.isArray(input.forensics)
    ? input.forensics
    : (await forensics.execute({ videoUrl, maxAnalysisSeconds: input.maxAnalysisSeconds }, ctx)).result

  const videoSubDir = join(ctx.dest, 'video')
  await mkdir(videoSubDir, { recursive: true })

  const timelineMd = buildTimelineMd(forensic, input.analysisData)
  const rhythmMd = buildRhythmMd(forensic)
  const forensicsJson = JSON.stringify(forensic, null, 2) + '\n'

  const alerts = []
  if (forensic.summary?.transcoded) alerts.push('检测到平台二次转码标记，像素噪声线索已降权作废。')
  if (forensic.summary?.aigcDeclared) alerts.push('容器元数据包含 AIGC/C2PA 隐式标识。')
  if (forensic.cadence?.is24To30Cadence) alerts.push('检测到 24→30 周期重复帧规律。')
  if ((forensic.summary?.unconfirmedShots || 0) > 0) alerts.push(`共 ${forensic.summary.unconfirmedShots} 个镜头制作方式待确认。`)
  if ((forensic.summary?.duplicateShotCount || 0) > 0) alerts.push(`发现 ${forensic.summary.duplicateShotCount} 个复用镜头（sameClipAs），建议只生成一次。`)
  if (input.audioSummary && typeof input.audioSummary === 'string' && input.audioSummary.trim()) {
    alerts.push(`音频摘要：${input.audioSummary.replace(/[\r\n]+/g, ' ').trim()}`)
  }

  const videoMd = [
    '---',
    `duration: ${forensic.video?.duration ?? 0}`,
    `resolution: ${forensic.video?.width ?? 0}x${forensic.video?.height ?? 0}`,
    `fps: ${forensic.video?.fps ?? 0}`,
    `shots: ${forensic.summary?.shotCount ?? 0}`,
    `transcoded: ${Boolean(forensic.summary?.transcoded)}`,
    `aigc_declared: ${Boolean(forensic.summary?.aigcDeclared)}`,
    `persistent_overlays: ${forensic.summary?.persistentOverlayCount ?? 0}`,
    `duplicate_shots: ${forensic.summary?.duplicateShotCount ?? 0}`,
    '---',
    '',
    '# 视频分层拆片索引（VIDEO.md）',
    '',
    '## 按需读取地图',
    '',
    '| 文件 | ~tokens | 何时读取 |',
    '| --- | --- | --- |',
    `| video/timeline.md | ${estimateTokens(timelineMd)} | 规划分镜路由、核对制作方式与复用镜时 |`,
    `| video/rhythm.md | ${estimateTokens(rhythmMd)} | 对齐切点帧号、转场类型与节奏峰值时 |`,
    `| video/forensics.json | ${estimateTokens(forensicsJson)} | 需精确参数（cropBox/overlay bbox/still_motion）时 |`,
    '',
    '## 关键告警与证据提示',
    '',
    ...(alerts.length > 0 ? alerts.map((a) => `- ${a}`) : ['- 未检测到特殊转码、AIGC 或高风险分歧告警。']),
    '',
  ].join('\n')

  const writes = [
    { path: join(ctx.dest, 'VIDEO.md'), body: videoMd, role: 'video-md-index' },
    { path: join(videoSubDir, 'timeline.md'), body: timelineMd, role: 'video-timeline' },
    { path: join(videoSubDir, 'rhythm.md'), body: rhythmMd, role: 'video-rhythm' },
    { path: join(videoSubDir, 'forensics.json'), body: forensicsJson, role: 'video-forensics-json' },
  ]

  const files = []
  for (const w of writes) {
    ctx.addFile(w.path)
    await writeFile(w.path, w.body, 'utf8')
    files.push({
      path: w.path,
      kind: w.path.endsWith('.json') ? 'json' : 'text',
      meta: { role: w.role, approxTokens: estimateTokens(w.body) },
    })
  }

  return {
    files,
    result: {
      mode: 'pack_ir',
      rootDir: ctx.dest,
      indexPath: writes[0].path,
      tokenBudget: {
        index: estimateTokens(videoMd),
        timeline: estimateTokens(timelineMd),
        rhythm: estimateTokens(rhythmMd),
        forensicsJson: estimateTokens(forensicsJson),
      },
      summary: forensic.summary,
      degraded: forensic.degraded || [],
    },
  }
}

/**
 * Execute visual survey contact sheets (`overview` / `zoom`) or layered `VIDEO.md` IR (`pack_ir`).
 */
export async function execute(input, ctx) {
  validate(input)
  const videoUrl = await resolveInputPath(input.videoUrl, 'survey-input', ctx)
  const mode = input.mode ?? 'overview'
  if (mode === 'zoom') return runZoom(input, videoUrl, ctx)
  if (mode === 'pack_ir') return runPackIr(input, videoUrl, ctx)
  return runOverview(input, videoUrl, ctx)
}
