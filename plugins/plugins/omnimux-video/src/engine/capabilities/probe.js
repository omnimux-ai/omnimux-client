import { VideoError } from '../../errors.js'
import { resolveInputPath } from '../remote-media.js'
import { parseFrameRate } from '../frame-analysis.js'

export const slug = 'media_metadata'
export const timeoutMs = 120_000
export const destKind = 'none'

const PROBE_ENTRIES =
  'stream=width,height,duration,codec_type,codec_name,r_frame_rate,avg_frame_rate,nb_frames,sample_rate,channels' +
  ':stream_tags=handler_name,encoder,rotate' +
  ':format=duration,size,bit_rate,format_name' +
  ':format_tags'

const TRANSCODE_PATTERNS = [
  { name: 'tencent_capd_mts', re: /tencent\s+capd\s+mts/i },
  { name: 'wxmm', re: /wxmm_/i },
  { name: 'vid_tag', re: /\bvid:v[a-z0-9_-]+/i },
  { name: 'douyin', re: /\bdouyin\b/i },
  { name: 'tiktok', re: /\btiktok\b/i },
  { name: 'bytedance', re: /\bbytedance\b|\btt_/i },
  { name: 'kuaishou', re: /\bkuaishou\b/i },
  { name: 'xiaohongshu', re: /\bxiaohongshu\b|\bxhs\b/i },
]

const AIGC_VALUE_PATTERNS = [
  { name: 'c2pa', re: /\bc2pa\b/i },
  { name: 'jumbf', re: /\bjumbf\b/i },
  { name: 'seedance', re: /\bseedance\b/i },
  { name: 'jimeng', re: /\bjimeng\b/i },
  { name: 'kling', re: /\bkling\b/i },
  { name: 'kuaishou_ai', re: /\bkuaishou_ai\b/i },
  { name: 'veo', re: /\b(?:google[-_\s]+veo|veo[-_\s]?[234])\b/i },
  { name: 'sora', re: /\b(?:openai\s+sora|sora[-_\s]?2|sora[-_]video)\b/i },
  { name: 'runway', re: /\b(?:runwayml|runway[-_\s]?gen[-_\s]?\d)\b/i },
  { name: 'minimax', re: /\bminimax\b/i },
  { name: 'hailuo', re: /\bhailuo\b/i },
  { name: 'vidu', re: /\bvidu\b/i },
  { name: 'pixverse', re: /\bpixverse\b/i },
  { name: 'luma', re: /\bluma[-_\s]?(?:ai|dream)\b/i },
  { name: 'wanx', re: /\bwanx\b/i },
  { name: 'synthesized', re: /\b(?:ai[-_\s]synthesized|synthesized\s+(?:by|with)\s+ai)\b/i },
]

function isNegativeAigcDeclaration(val) {
  const text = String(val || '').trim()
  if (/^(?:0|false|no|none)$/i.test(text)) return true
  if (/\b(?:not|non)[-\s]*aigc\b/i.test(text)) return true
  if (/"label"\s*:\s*(?:"0"|0|false)(?:\s*[,}])/i.test(text)) return true
  return false
}

function safeNonNegFinite(v) {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Object.is(n, -0) ? 0 : n
}

/**
 * @param {unknown} input
 * @returns {string} the resolved media path / URL
 */
export function resolveMediaUrl(input) {
  const v = input && typeof input === 'object' ? input : {}
  return v.mediaUrl ?? v.videoUrl ?? v.audioUrl ?? ''
}

/**
 * Pure ffprobe args for a metadata probe (spawn layer adds prefixes).
 * @param {object} input
 * @returns {string[]}
 */
export function buildProbeArgs(input) {
  const url = resolveMediaUrl(input)
  const kind = typeof input?.mediaKind === 'string' ? input.mediaKind : 'auto'
  const args = []
  if (kind === 'video') args.push('-select_streams', 'v:0')
  else if (kind === 'audio') args.push('-select_streams', 'a:0')
  args.push('-show_entries', PROBE_ENTRIES, '-of', 'json', String(url))
  return args
}

export function validate(input) {
  if (!String(resolveMediaUrl(input) || '').trim()) {
    throw new VideoError('video-invalid-input', 'media_metadata requires mediaUrl / videoUrl / audioUrl')
  }
}

function normalizeTagMap(raw) {
  /** @type {Record<string, string>} */
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim()
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = String(v)
  }
  return out
}

function pickFirstTag(tagMaps, candidateKeys) {
  for (const map of tagMaps) {
    for (const key of Object.keys(map)) {
      const lower = key.toLowerCase()
      if (candidateKeys.includes(lower) && map[key]) {
        return map[key]
      }
    }
  }
  return null
}

/**
 * Extract platform transcode, AIGC/C2PA provenance, and camera/encoder forensic signals
 * from parsed ffprobe JSON metadata.
 * @param {{ streams?: any[], format?: any }} info
 */
export function classifyContainerForensics(info) {
  const formatTags = normalizeTagMap(info?.format?.tags)
  const streams = Array.isArray(info?.streams) ? info.streams : []
  const streamTagMaps = streams.map((s) => normalizeTagMap(s?.tags))
  const allMaps = [formatTags, ...streamTagMaps]

  /** @type {Set<string>} */
  const transcodeMarkers = new Set()
  /** @type {Set<string>} */
  const aigcMarkers = new Set()

  for (const map of allMaps) {
    for (const [key, val] of Object.entries(map)) {
      const combined = `${key} ${val}`
      const negAigc = isNegativeAigcDeclaration(val)
      if (/^aigc/i.test(key) && !negAigc) aigcMarkers.add('aigc_tag')
      if (!negAigc && /\baigc\b/i.test(val)) aigcMarkers.add('aigc_tag')
      if (/c2pa/i.test(key)) aigcMarkers.add('c2pa')
      for (const p of TRANSCODE_PATTERNS) {
        if (p.re.test(combined)) transcodeMarkers.add(p.name)
      }
      if (!negAigc) {
        for (const p of AIGC_VALUE_PATTERNS) {
          if (p.re.test(val)) aigcMarkers.add(p.name)
        }
      }
    }
  }

  const deviceMake = pickFirstTag(allMaps, ['com.apple.quicktime.make', 'make'])
  const deviceModel = pickFirstTag(allMaps, ['com.apple.quicktime.model', 'model'])
  const encoder = pickFirstTag(allMaps, ['encoder', 'software', 'com.apple.quicktime.software'])
  const transcoded = transcodeMarkers.size > 0

  return {
    transcoded,
    transcode_markers: [...transcodeMarkers],
    noise_cues_unreliable: transcoded,
    aigc_declared: aigcMarkers.size > 0,
    aigc_markers: [...aigcMarkers],
    device_make: deviceMake,
    device_model: deviceModel,
    encoder,
  }
}

/**
 * @param {unknown} input
 * @param {{ bin?: { ffprobe: string }, runFprobe: (args: string[]) => Promise<string>, signal?: AbortSignal }} ctx
 * @returns {Promise<{ files: [], result: object }>}
 */
export async function execute(input, ctx) {
  validate(input)
  const mediaUrl = await resolveInputPath(resolveMediaUrl(input), 'probe-input', ctx)
  const stdout = await ctx.runFprobe(buildProbeArgs({ ...input, mediaUrl, videoUrl: undefined, audioUrl: undefined }))
  /** @type {{ streams?: any[], format?: any }} */
  let info
  try {
    info = JSON.parse(stdout)
  } catch (error) {
    throw new VideoError('video-ffmpeg-failed', 'ffprobe returned invalid JSON', {
      stderrTail: String(error),
    })
  }
  const streams = Array.isArray(info.streams) ? info.streams : []
  const stream = streams[0] || {}
  const videoStream = streams.find((s) => s?.codec_type === 'video') || (stream.codec_type === 'video' ? stream : null)
  const audioStream = streams.find((s) => s?.codec_type === 'audio') || null
  const format = info.format || {}
  const formatTags = normalizeTagMap(format.tags)
  const forensicTags = classifyContainerForensics(info)

  let duration = Number(stream.duration)
  if (!duration || duration <= 0) duration = Number(format.duration)

  const avgRaw = typeof videoStream?.avg_frame_rate === 'string' ? videoStream.avg_frame_rate.trim() : ''
  const rRaw = typeof videoStream?.r_frame_rate === 'string' ? videoStream.r_frame_rate.trim() : ''
  const fpsRaw = avgRaw && avgRaw !== '0/0' ? avgRaw : rRaw
  const fps = videoStream && fpsRaw ? Math.round(parseFrameRate(fpsRaw) * 1000) / 1000 : 0
  const nbFramesNum = Number(videoStream?.nb_frames)
  const nbFrames = Number.isFinite(nbFramesNum) && nbFramesNum > 0 ? Math.round(nbFramesNum) : 0
  const audioSampleRateNum = Number(audioStream?.sample_rate)

  return {
    files: [],
    result: {
      duration: safeNonNegFinite(duration),
      width: Math.round(safeNonNegFinite(stream.width)),
      height: Math.round(safeNonNegFinite(stream.height)),
      codec_type: stream.codec_type || null,
      codec_name: stream.codec_name || null,
      size: Math.round(safeNonNegFinite(format.size)),
      bit_rate: Math.round(safeNonNegFinite(format.bit_rate) || safeNonNegFinite(stream.bit_rate)),
      fps,
      r_frame_rate: rRaw || null,
      avg_frame_rate: avgRaw || null,
      nb_frames: nbFrames,
      has_audio: Boolean(audioStream),
      audio_codec: audioStream?.codec_name || null,
      audio_sample_rate: Math.round(safeNonNegFinite(audioStream?.sample_rate)),
      format_name: typeof format.format_name === 'string' && format.format_name.trim() ? format.format_name.trim() : null,
      format_tags: formatTags,
      forensic_tags: forensicTags,
    },
  }
}
