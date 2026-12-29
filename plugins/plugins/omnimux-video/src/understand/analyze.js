import { VideoError } from '../errors.js'
import { sanitizeLosslessJson } from '../../lib/host-kit.js'
import { mapHubError } from './hub-errors.js'
import { assertLocalVideo } from './pack-video.js'
import { renderAnalyzeMarkdown, VIDEO_ANALYZE_SCHEMA } from './schemas.js'
import { resolveHeadlessSkill, writeDest } from './seam.js'
import { VIDEO_ANALYZE_SKILL } from './skills.js'

const AI_ARTIFACT_EVIDENCE_RE = /(形变|闪烁|纹理漂移|物理错误|文字乱码|畸变|穿模|手指异常|artifact|flicker|morphing|garbled|distortion|physics error)/i
const ARTIFACT_CLAUSE_SPLIT_RE = /[.\n;。；!！?？,，、]+|但是|然而|但|\bbut\b|\bhowever\b/i
const ARTIFACT_NEGATION_RE = /(?:\b(?:no|not|without|never|none|zero|absent|free\s+of)\b|无|未|没有|不存在|并无|毫无|未见|未发现)/i
const NO_VISUAL_MODEL_DISCLAIMER = '未接入看图模型，实拍与 AI 等底层制作方式结论仅保留确定性取证倾向，待视觉复核确认。'
const TRANSCODED_COUNTER_EVIDENCE = '平台转码已抹除传感器噪声并可能引入插帧，噪声类线索失效。'
const SINGLE_SHOT_AI_COUNTER_EVIDENCE = '单镜头且无 AIGC 标识与 24→30 重复帧，未检出明确 AI 破绽时禁止给出高置信度结论，需同时保留实拍或定格动画反方可能。'
const HARD_EVIDENCE_CLASSES = new Set(['ai-video', 'avatar'])
const NON_STATIC_CLASSES = new Set([
  'live-action',
  'ai-video',
  'avatar',
  'cg-3d',
  'anim-2d',
  'stop-motion',
  'film-footage',
  'code-render',
  'screen-capture',
])

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function roundConfidence(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return undefined
  const clamped = Math.max(0, Math.min(1, n))
  return Math.round(clamped * 1000) / 1000
}

function appendNote(existing, note) {
  const base = typeof existing === 'string' ? existing.trim() : ''
  if (!note) return base
  if (!base) return note
  return base.includes(note) ? base : `${base}；${note}`
}

function readForensicsFlags(forensics) {
  const tags = isPlainObject(forensics?.container?.forensic_tags) ? forensics.container.forensic_tags : {}
  const summary = isPlainObject(forensics?.summary) ? forensics.summary : {}
  const cadence = isPlainObject(forensics?.cadence) ? forensics.cadence : {}
  return {
    transcoded: Boolean(tags.transcoded ?? summary.transcoded),
    aigcDeclared: Boolean(tags.aigc_declared ?? summary.aigcDeclared),
    cadence24To30: Boolean(cadence.is24To30Cadence),
    deviceDeclared: Boolean(tags.device_make || tags.device_model),
  }
}

function summarizeAudio(audioAnalysis) {
  if (!isPlainObject(audioAnalysis)) return ''
  if (audioAnalysis.no_audio_stream === true) return 'no_audio_stream'
  if (audioAnalysis.silent === true) return 'silent'
  const parts = []
  if (typeof audioAnalysis.soundSources?.summary === 'string' && audioAnalysis.soundSources.summary.trim()) {
    parts.push(audioAnalysis.soundSources.summary.trim())
  }
  const music = isPlainObject(audioAnalysis.music) ? audioAnalysis.music : null
  if (music?.present === true) {
    if (typeof music.bpm === 'number' && Number.isFinite(music.bpm)) parts.push(`bpm=${music.bpm}`)
    if (typeof music.key === 'string' && music.key.trim()) parts.push(`key=${music.key.trim()}`)
  }
  const voice = isPlainObject(audioAnalysis.voice) ? audioAnalysis.voice : null
  if (voice?.present === true && typeof voice.reliability === 'string' && voice.reliability !== 'high') {
    parts.push(`voice_reliability=${voice.reliability}`)
  }
  if (audioAnalysis.steadyTone === true) parts.push('steady_tone=true')
  return parts.join(', ')
}

function hasPositiveAiArtifactEvidence(text) {
  if (typeof text !== 'string' || !text.trim()) return false
  const clauses = text.split(ARTIFACT_CLAUSE_SPLIT_RE)
  for (const clause of clauses) {
    const trimmed = clause.trim()
    if (!trimmed) continue
    if (ARTIFACT_NEGATION_RE.test(trimmed)) continue
    if (AI_ARTIFACT_EVIDENCE_RE.test(trimmed)) return true
  }
  return false
}

function matchForensicShot(shot, idx, forensicShots, totalRawShots) {
  if (!Array.isArray(forensicShots) || forensicShots.length === 0) return null
  const start = typeof shot?.start_seconds === 'number' && Number.isFinite(shot.start_seconds) ? shot.start_seconds : null
  const end = typeof shot?.end_seconds === 'number' && Number.isFinite(shot.end_seconds) ? shot.end_seconds : null
  if (start !== null && end !== null && end > start) {
    let best = null
    let bestOverlap = 0
    for (const item of forensicShots) {
      if (!isPlainObject(item) || typeof item.start !== 'number' || typeof item.end !== 'number') continue
      const overlap = Math.min(end, item.end) - Math.max(start, item.start)
      if (overlap > bestOverlap) {
        bestOverlap = overlap
        best = item
      }
    }
    return best && bestOverlap > 0 ? best : null
  }
  if (Number.isInteger(shot?.index)) {
    const byIdx = forensicShots.find((item) => item && item.index === shot.index)
    if (byIdx) return byIdx
  }
  if (totalRawShots === forensicShots.length && forensicShots[idx] && isPlainObject(forensicShots[idx])) {
    return forensicShots[idx]
  }
  return null
}

/**
 * Format deterministic video/audio forensics as compact grounded context for `video_analyze`.
 * @param {Record<string, any> | undefined} forensics
 * @param {Record<string, any> | undefined} audioAnalysis
 * @returns {string}
 */
export function formatForensicsContext(forensics, audioAnalysis) {
  const lines = []
  if (isPlainObject(forensics)) {
    const flags = readForensicsFlags(forensics)
    lines.push(
      `容器与节奏：transcoded=${flags.transcoded}, aigc_declared=${flags.aigcDeclared}, cadence_24_to_30=${flags.cadence24To30}, device_declared=${flags.deviceDeclared}`,
    )
    const fShots = Array.isArray(forensics.shots) ? forensics.shots : []
    for (const s of fShots.slice(0, 40)) {
      if (!isPlainObject(s)) continue
      const pred = isPlainObject(s.prediction) ? s.prediction : {}
      const sp = isPlainObject(s.spatial) ? s.spatial : {}
      const bits = [
        `#${s.index ?? '?'} [${s.start ?? '?'}-${s.end ?? '?'}s]`,
        pred.label ? `pred=${pred.label}(${pred.confidence ?? '?'}${pred.unconfirmed ? ',unconfirmed' : ''})` : '',
        typeof s.transitionIn === 'string' && s.transitionIn ? `in=${s.transitionIn}` : '',
        Number.isInteger(s.sameClipAs) ? `sameClipAs=#${s.sameClipAs}` : '',
        typeof sp.lightingSetupHint === 'string' && sp.lightingSetupHint ? `light=${sp.lightingSetupHint}` : '',
        typeof sp.colorGradeStyle === 'string' && sp.colorGradeStyle ? `grade=${sp.colorGradeStyle}` : '',
      ].filter(Boolean)
      if (bits.length) lines.push(`- ${bits.join(' ')}`)
    }
  }
  const audioSummary = summarizeAudio(audioAnalysis)
  if (audioSummary) {
    lines.push(`音频取证：${audioSummary}`)
  }
  if (typeof audioAnalysis?.voice?.caveat === 'string' && audioAnalysis.voice.caveat.trim()) {
    lines.push(`音频提示：${audioAnalysis.voice.caveat.trim()}`)
  }
  return lines.join('\n')
}

/**
 * Pure, non-mutating fusion of deterministic forensics and audio analysis into `video_analyze` data.
 * Enforces anti-hallucination caps for transcoded clips, single-shot AI guesses, and no-visual-model runs.
 *
 * @param {Record<string, any>} analysisData
 * @param {Record<string, any> | undefined} forensics
 * @param {{ audioAnalysis?: Record<string, any>, visualReviewMode?: 'multimodal' | 'no_visual_model' }} [opts]
 */
export function fuseForensicsWithAnalysis(analysisData, forensics, opts = {}) {
  const hasForensics = isPlainObject(forensics)
  const audioAnalysis = isPlainObject(opts?.audioAnalysis) ? opts.audioAnalysis : undefined
  const visualReviewMode = opts?.visualReviewMode === 'no_visual_model' ? 'no_visual_model' : 'multimodal'
  if (!hasForensics && !audioAnalysis && visualReviewMode !== 'no_visual_model') {
    return analysisData
  }

  const flags = readForensicsFlags(forensics)
  const audioSummary = summarizeAudio(audioAnalysis)
  const isNoVisualModel = visualReviewMode === 'no_visual_model'
  const forensicShots = Array.isArray(forensics?.shots) ? forensics.shots : []
  const rawShots = Array.isArray(analysisData?.shots) ? analysisData.shots : []
  const uncertainties = []
  const pushUncertainty = (msg) => {
    const clean = typeof msg === 'string' ? msg.trim() : ''
    if (clean && !uncertainties.includes(clean)) uncertainties.push(clean)
  }

  if (isNoVisualModel) pushUncertainty(NO_VISUAL_MODEL_DISCLAIMER)
  if (Array.isArray(analysisData?.uncertainties)) {
    for (const item of analysisData.uncertainties) pushUncertainty(item)
  }

  const matchedForensics = rawShots.map((shot, idx) => (
    isPlainObject(shot) ? matchForensicShot(shot, idx, forensicShots, rawShots.length) : null
  ))
  const forensicToAnalysisIndex = new Map()
  for (let i = 0; i < rawShots.length; i += 1) {
    const shot = rawShots[i]
    const fShot = matchedForensics[i]
    if (!isPlainObject(shot) || !fShot || !Number.isInteger(fShot.index)) continue
    const analysisIdx = Number.isInteger(shot.index) ? shot.index : i + 1
    if (!forensicToAnalysisIndex.has(fShot.index)) {
      forensicToAnalysisIndex.set(fShot.index, analysisIdx)
    }
  }

  const fusedShots = rawShots.map((shot, idx) => {
    if (!isPlainObject(shot)) return shot
    const next = { ...shot }
    const fShot = matchedForensics[idx]
    const pred = isPlainObject(fShot?.prediction) ? fShot.prediction : null
    const sp = isPlainObject(fShot?.spatial) ? fShot.spatial : null
    const predLabel = typeof pred?.label === 'string' && pred.label.trim() ? pred.label.trim() : undefined
    const predConf = roundConfidence(pred?.confidence)
    const modelLabel = typeof shot.production_class === 'string' && shot.production_class.trim()
      ? shot.production_class.trim()
      : undefined
    let effLabel = modelLabel ?? predLabel
    let effConf = roundConfidence(shot.production_confidence) ?? predConf
    let effUnconfirmed = shot.unconfirmed === true || pred?.unconfirmed === true
    let counterEvidence = typeof shot.counter_evidence === 'string' ? shot.counter_evidence.trim() : ''

    if (isNoVisualModel) {
      if (predLabel) {
        effLabel = predLabel
        effConf = predConf
        if (NON_STATIC_CLASSES.has(predLabel) || pred?.unconfirmed === true) {
          effUnconfirmed = true
        }
        if (modelLabel && modelLabel !== predLabel) {
          counterEvidence = appendNote(counterEvidence, `无看图模型模式保留取证标签 ${predLabel}（忽略未核实覆盖 ${modelLabel}）。`)
        }
      } else if (effLabel) {
        effConf = Math.min(effConf ?? 0.6, 0.7)
        effUnconfirmed = true
        counterEvidence = appendNote(counterEvidence, '无看图模型且缺少对应取证标签，保留待确认并封顶置信度。')
      }
    } else if ((flags.aigcDeclared || flags.cadence24To30) && effLabel && !HARD_EVIDENCE_CLASSES.has(effLabel)) {
      const hardCues = [
        flags.aigcDeclared ? 'AIGC 声明标识' : '',
        flags.cadence24To30 ? '24→30 重复帧节奏' : '',
      ].filter(Boolean).join(' + ')
      effConf = Math.min(effConf ?? 0.65, 0.7)
      effUnconfirmed = true
      counterEvidence = appendNote(counterEvidence, `存在硬证据 ${hardCues}，不得仅凭画面观感改判为 ${effLabel}。`)
    }

    if (flags.transcoded && !flags.aigcDeclared && !flags.cadence24To30 && (effLabel === 'live-action' || effLabel === 'ai-video')) {
      effConf = Math.min(effConf ?? 0.6, 0.7)
      effUnconfirmed = true
      counterEvidence = appendNote(counterEvidence, TRANSCODED_COUNTER_EVIDENCE)
    }

    if (rawShots.length === 1 && effLabel === 'ai-video' && !flags.aigcDeclared && !flags.cadence24To30) {
      const evidenceText = `${typeof shot.description === 'string' ? shot.description : ''} ${counterEvidence}`
      if (!hasPositiveAiArtifactEvidence(evidenceText)) {
        effConf = Math.min(effConf ?? 0.7, 0.7)
        effUnconfirmed = true
        counterEvidence = appendNote(counterEvidence, SINGLE_SHOT_AI_COUNTER_EVIDENCE)
      }
    }

    if (effLabel !== undefined) next.production_class = effLabel
    if (effConf !== undefined) next.production_confidence = effConf
    if (effUnconfirmed) next.unconfirmed = true
    else if (shot.unconfirmed === false) next.unconfirmed = false
    if (counterEvidence) next.counter_evidence = counterEvidence

    if (!next.transition_in && typeof fShot?.transitionIn === 'string' && fShot.transitionIn.trim()) {
      next.transition_in = fShot.transitionIn.trim()
    }
    const selfAnalysisIdx = Number.isInteger(shot.index) ? shot.index : idx + 1
    if (!Number.isInteger(next.same_clip_as) && Number.isInteger(fShot?.sameClipAs)) {
      const mappedTarget = forensicToAnalysisIndex.get(fShot.sameClipAs)
      if (Number.isInteger(mappedTarget) && mappedTarget !== selfAnalysisIdx) {
        next.same_clip_as = mappedTarget
      }
    }
    if (!next.lighting && typeof sp?.lightingSetupHint === 'string' && sp.lightingSetupHint.trim()) {
      next.lighting = sp.lightingSetupHint.trim()
    }
    if (!next.color_grade && typeof sp?.colorGradeStyle === 'string' && sp.colorGradeStyle.trim()) {
      next.color_grade = sp.colorGradeStyle.trim()
    }

    if (next.unconfirmed === true) {
      pushUncertainty(`镜头 ${next.index ?? idx + 1} 制作方式${next.production_class ? `倾向 ${next.production_class}` : ''}仍待确认。`)
    }
    return next
  })

  if (flags.transcoded && !flags.aigcDeclared && !flags.cadence24To30) {
    pushUncertainty(TRANSCODED_COUNTER_EVIDENCE)
  }
  if (typeof audioAnalysis?.voice?.caveat === 'string' && audioAnalysis.voice.caveat.trim()) {
    pushUncertainty(audioAnalysis.voice.caveat.trim())
  }
  if (audioAnalysis?.soundSources?.music?.unconfirmed === true) {
    pushUncertainty('背景音乐来源尚无法仅凭频谱确认，建议结合平台标签或分轨试听复核。')
  }

  return {
    ...analysisData,
    shots: fusedShots,
    forensics_fusion: {
      ...(hasForensics ? {
        transcoded: flags.transcoded,
        aigc_declared: flags.aigcDeclared,
        cadence_24_to_30: flags.cadence24To30,
      } : {}),
      ...(audioSummary ? { audio_summary: audioSummary } : {}),
      visual_review_mode: visualReviewMode,
    },
    ...(uncertainties.length ? { uncertainties } : {}),
  }
}

/**
 * Build the concise user turn for the `video-analyze` Skill.
 * Methodology and output rules stay in `skills/video-analyze/SKILL.md`.
 *
 * @param {{ notes?: string, videoName?: string, durationSeconds?: number, forensics?: Record<string, any>, audioAnalysis?: Record<string, any> }} opts
 */
export function buildAnalyzeUserInput(opts = {}) {
  const notes = typeof opts.notes === 'string' ? opts.notes.trim() : ''
  const duration = typeof opts.durationSeconds === 'number' && Number.isFinite(opts.durationSeconds) && opts.durationSeconds > 0
    ? `${opts.durationSeconds}s`
    : '（跟原片）'
  const lines = [
    `分析对象：${opts.videoName ? `本地短视频《${opts.videoName}》` : '本地短视频'}`,
    '输入范围：整段视频原生输入（按时间顺序理解动作因果、表演弧与镜头语法，不要当互不相关的静帧）。',
    `目标时长：${duration}`,
    '输出要求：严格按 video-analyze 技能的 JSON 契约返回，分镜时间码首尾相接覆盖全片；不要输出 Markdown。',
  ]
  const forensicsCtx = formatForensicsContext(opts.forensics, opts.audioAnalysis)
  if (forensicsCtx) lines.push('', '## 确定性取证上下文（事实依据，不得捏造推翻）', forensicsCtx)
  if (notes) lines.push('', '## 额外说明', notes)
  return lines.join('\n')
}

/**
 * `video_analyze` runs the bundled `video-analyze` Skill through Hub
 * `headlessSkill`, so the model output is schema-validated JSON instead of
 * Markdown that downstream code would have to regex-parse.
 *
 * `dest` keeps writing the same Markdown report as before (now rendered from
 * the validated JSON), and the return value keeps the legacy fields while
 * adding the structured `data`.
 *
 * @param {{
 *   video: string,
 *   dest?: string,
 *   model?: string,
 *   maxTokens?: number,
 *   notes?: string,
 *   forensics?: Record<string, any>,
 *   audioAnalysis?: Record<string, any>,
 *   visualReviewMode?: 'multimodal' | 'no_visual_model',
 *   targetId?: string,
 *   sessionId?: unknown,
 *   signal?: AbortSignal,
 *   headlessSkill?: { run: (request: object) => Promise<any> } | (() => unknown),
 *   inspirationLibrary?: { resolveLocalVideo?: (ref: string) => Promise<any> | any },
 *   assetLibrary?: { resolveLocalVideo?: (ref: string) => Promise<any> | any },
 *   understand: { defaultModel: string, maxTokens: number },
 * }} input
 */
export async function executeVideoAnalyze(input) {
  const headlessSkill = resolveHeadlessSkill(input.headlessSkill)
  if (!headlessSkill) {
    throw new VideoError('needs-provider', 'video_analyze requires hub headlessSkill')
  }

  const packed = await assertLocalVideo(input.video, {
    mediaResolver: input.mediaResolver,
    inspirationLibrary: input.inspirationLibrary,
    assetLibrary: input.assetLibrary,
    productsLibrary: input.productsLibrary,
    sessionId: input.sessionId,
    signal: input.signal,
  })
  const model = typeof input.model === 'string' && input.model.trim()
    ? input.model.trim()
    : input.understand.defaultModel
  const maxTokens = typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0
    ? input.maxTokens
    : input.understand.maxTokens
  const userText = buildAnalyzeUserInput({
    notes: input.notes,
    videoName: packed.name,
    forensics: input.forensics,
    audioAnalysis: input.audioAnalysis,
  })

  let runResult
  try {
    runResult = await headlessSkill.run({
      skillName: VIDEO_ANALYZE_SKILL,
      input: userText,
      references: [{ type: 'video', pathOrUrl: packed.video }],
      outputSchema: VIDEO_ANALYZE_SCHEMA,
      modality: 'video',
      label: `五维拆解：${packed.name}`,
      ownerPlugin: 'omnimux-video',
      ...(typeof input.targetId === 'string' && input.targetId.trim() ? { targetId: input.targetId.trim() } : {}),
      ...(input.sessionId !== undefined && input.sessionId !== null && String(input.sessionId).trim() !== ''
        ? { sessionId: input.sessionId }
        : {}),
      ...(model ? { model } : {}),
      maxTokens,
      signal: input.signal,
    })
  } catch (error) {
    throw mapHubError(error, 'video-analyze-failed')
  }

  const rawData = runResult?.data
  if (runResult?.mode !== 'live' || !rawData || typeof rawData !== 'object') {
    throw new VideoError('video-analyze-failed', 'headlessSkill returned no live structured analysis')
  }
  const data = fuseForensicsWithAnalysis(rawData, input.forensics, {
    audioAnalysis: input.audioAnalysis,
    visualReviewMode: input.visualReviewMode,
  })
  const markdown = renderAnalyzeMarkdown(data)
  if (!markdown.trim()) {
    throw new VideoError('video-analyze-failed', 'structured analysis rendered empty markdown')
  }

  const dest = typeof input.dest === 'string' ? input.dest.trim() : ''
  if (dest) await writeDest(dest, markdown)

  const resolvedModel = typeof runResult.model === 'string' && runResult.model.trim()
    ? runResult.model
    : (typeof model === 'string' ? model : '')
  const jobId = typeof runResult.jobId === 'string' && runResult.jobId.trim() ? runResult.jobId : ''

  return sanitizeLosslessJson({
    mode: 'live',
    kind: 'analyze',
    model: resolvedModel,
    text: markdown,
    data,
    ...(jobId ? { jobId } : {}),
    repaired: runResult.repaired === true,
    ...(dest ? { dest } : {}),
    video: packed.name,
    bytes: packed.bytes,
  })
}
