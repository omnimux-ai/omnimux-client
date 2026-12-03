import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { InfluencerError } from './errors.js'
import { normalizeMentions } from './domain/mention.js'
import { validateMediaSelection } from './domain/media-contract.js'

const VIDEO_WORD_FORBIDDEN_RE = /\b(?:video|footage|original clip|reference clip)\b|原视频|参考视频|原片/gi
const CAPTION_ADD_FORBIDDEN_RE = /(?:add|with|include|burn(?:ed)?[- ]?in|render)\s+(?:captions?|subtitles?|watermarks?|text overlays?)|(?:加入|添加|带上|显示)(?:字幕|水印|片头文字)/gi
const CLEAN_FRAME_CLAUSE_RE = /(?:clean\s+(?:borderless|full[- ]bleed|unobstructed)|unobstructed\s+(?:composition|view|cinema|frame)|纯净无字(?:幕)?|画面干净无遮挡)/i
const NEGATIVE_PHRASE_RE = /\b(?:do not|don't|never|avoid|without)\s+[^.,;!?]+[.,;!?]?\s*/gi

const DEFAULT_CLEAN_CLAUSE = 'Clean borderless full-frame cinematography with natural lighting and unobstructed visual composition.'

export function guardInfluencerMotionPrompt(rawPrompt) {
  let text = String(rawPrompt || '').trim()
  if (!text) {
    throw new InfluencerError('empty-planned-prompt', 'Planned prompt must be non-empty', 422)
  }
  text = text.replace(NEGATIVE_PHRASE_RE, '').replace(/\s{2,}/g, ' ').trim()
  if (!text) {
    throw new InfluencerError('empty-planned-prompt', 'Prompt must be non-empty after removing disallowed negative clauses', 422)
  }
  return text.slice(0, 4000)
}

export function validateRecreatePromptGate(rawPrompt, { imageCount = 1 } = {}) {
  let text = String(rawPrompt || '').trim()
  if (!text) {
    return { valid: false, reasons: ['Prompt is empty'], prompt: '' }
  }
  const reasons = []
  if (VIDEO_WORD_FORBIDDEN_RE.test(text)) {
    reasons.push('Prompt must not reference source video/footage words')
  }
  VIDEO_WORD_FORBIDDEN_RE.lastIndex = 0
  if (CAPTION_ADD_FORBIDDEN_RE.test(text)) {
    reasons.push('Prompt must not request additive captions, subtitles, or watermarks')
  }
  CAPTION_ADD_FORBIDDEN_RE.lastIndex = 0

  const mentionCheck = normalizeMentions(text, Math.max(1, Number(imageCount) || 1))
  if (!mentionCheck.valid) {
    reasons.push(`Out-of-bounds image mentions: ${mentionCheck.invalid.join(', ')}`)
  }

  if (!CLEAN_FRAME_CLAUSE_RE.test(text)) {
    text = `${text}\n\n${DEFAULT_CLEAN_CLAUSE}`
  }

  return {
    valid: reasons.length === 0,
    reasons,
    prompt: text.slice(0, 4000),
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new InfluencerError('cancelled', 'Recreate planning was cancelled', 499)
  }
}

function serializePlannerInput(payload) {
  const serialized = JSON.stringify(payload)
  return serialized && serialized.trim() ? serialized : '{}'
}

export async function planMotionPrompt({
  getService,
  model,
  mode = 'motion',
  action = 'rewrite',
  userPrompt = '',
  stylePrompt = '',
  characterRefs = [],
  videoRef = '',
  animalTier = '',
  mediaContract = null,
  signal,
}) {
  throwIfAborted(signal)
  const headlessSkill = getService?.('headlessSkill')
  if (!headlessSkill || typeof headlessSkill.run !== 'function') {
    throw new InfluencerError('hub-unavailable', 'Hub headlessSkill service is offline or unavailable (needs-hub)', 503)
  }

  const cleanChars = (Array.isArray(characterRefs) ? characterRefs : []).filter(Boolean)
  if (mediaContract) {
    const check = validateMediaSelection({ images: cleanChars, video: videoRef }, mediaContract)
    if (!check.valid) {
      const first = check.errors[0]
      throw new InfluencerError(
        'invalid-input',
        first?.code === 'image-count-exceeded'
          ? `Selected model accepts at most ${first.params.max} reference images (got ${first.params.count})`
          : first?.code === 'video-ref-unsupported'
            ? 'Selected model does not support reference video'
            : 'Reference media violates selected model contract',
        400,
        first?.params,
      )
    }
  }

  const skillName = mode === 'replace'
    ? 'influencer-object-swap'
    : (action === 'reverse' ? 'influencer-motion-reverse' : 'influencer-motion-rewrite')

  const references = []
  if (videoRef) references.push({ type: 'video', pathOrUrl: videoRef })
  for (const imgRef of cleanChars) {
    if (imgRef) references.push({ type: 'image', pathOrUrl: imgRef })
  }

  const outputSchema = {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
    },
    required: ['prompt'],
    additionalProperties: false,
  }

  const res = await headlessSkill.run({
    skillName,
    label: `influencer:${skillName}`,
    ownerPlugin: 'omnimux-influencer',
    model: model || undefined,
    input: serializePlannerInput({
      mode,
      action,
      userPrompt,
      stylePrompt,
      ...(animalTier ? { animalTier } : {}),
      referenceSummary: {
        hasVideo: Boolean(videoRef),
        imageCount: (characterRefs || []).length,
      },
    }),
    references,
    outputSchema,
    ...(references.length === 0 ? { reasoning: 'minimal' } : {}),
    signal,
  })

  const guardedPrompt = guardInfluencerMotionPrompt(res?.data?.prompt)
  return {
    prompt: guardedPrompt,
    model: res?.model || model || '',
    skillName,
    repaired: Boolean(res?.repaired),
  }
}

export async function planRecreatePipeline({
  getService,
  emitter,
  model,
  imageModel,
  imageGroup,
  imageOperations = [],
  videoRef = '',
  characterImages = [],
  userPrompt = '',
  onlyText = false,
  aspectRatio = '9:16',
  outputDir,
  mediaContract = null,
  runId = randomUUID(),
  signal,
  logger,
}) {
  const headlessSkill = getService?.('headlessSkill')
  const imageGenerate = getService?.('imageGenerate')
  if (!headlessSkill || typeof headlessSkill.run !== 'function') {
    throw new InfluencerError('hub-unavailable', 'Hub headlessSkill service is offline or unavailable (needs-hub)', 503)
  }

  const emitProgress = (stage, detail = {}) => {
    try {
      emitter?.emit?.({
        type: 'influencer:recreate-progress',
        payload: { runId, stage, ...detail },
      })
    } catch (err) {
      logger?.warn?.('omnimux-influencer: failed emitting recreate progress', { error: err?.message })
    }
  }

  const safeChars = [...(characterImages || [])].filter(Boolean)
  if (mediaContract) {
    const selectionCheck = validateMediaSelection({ images: safeChars, video: videoRef }, mediaContract)
    if (!selectionCheck.valid) {
      const first = selectionCheck.errors[0]
      throw new InfluencerError(
        'invalid-input',
        first?.code === 'image-count-exceeded'
          ? `Recreate supports at most ${first.params.max} reference images (got ${first.params.count})`
          : first?.code === 'video-ref-unsupported'
            ? 'Selected recreate planner model does not support reference video'
            : 'Reference media violates selected model contract',
        400,
        first?.params,
      )
    }
  }
  emitProgress('analyzing', { message: 'Analyzing source clip and cast images' })
  throwIfAborted(signal)

  const analysisRefs = []
  if (videoRef) analysisRefs.push({ type: 'video', pathOrUrl: videoRef })
  safeChars.forEach((url, idx) => {
    if (url) analysisRefs.push({ type: 'image', pathOrUrl: url, label: `cast_${idx + 1}` })
  })

  const analysisSchema = {
    type: 'object',
    properties: {
      environment: { type: 'string' },
      lighting: { type: 'string' },
      cameraPlan: { type: 'string' },
      choreography: { type: 'string' },
      cleanFrameClause: { type: 'string' },
      redrawSlots: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            slotIndex: { type: 'number' },
            reason: { type: 'string' },
            imagePrompt: { type: 'string' },
          },
          required: ['slotIndex', 'imagePrompt'],
        },
      },
      segments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            time: { type: 'string' },
            framing: { type: 'string' },
            action: { type: 'string' },
          },
          required: ['time', 'action'],
        },
      },
    },
    required: ['environment', 'lighting', 'cameraPlan', 'choreography'],
    additionalProperties: true,
  }

  const analysisRes = await headlessSkill.run({
    skillName: 'influencer-recreate-analysis',
    label: 'influencer:recreate-analysis',
    ownerPlugin: 'omnimux-influencer',
    model: model || undefined,
    input: serializePlannerInput({
      userPrompt,
      onlyText: Boolean(onlyText),
      castCount: safeChars.length,
    }),
    references: analysisRefs,
    outputSchema: analysisSchema,
    signal,
  })
  const analysis = analysisRes?.data || {}

  throwIfAborted(signal)
  const redrawnImages = [...safeChars]
  const redrawOutputs = []

  const slotsToRedraw = !onlyText && Array.isArray(analysis.redrawSlots)
    ? analysis.redrawSlots.filter((s) => Number.isInteger(s?.slotIndex) && s.slotIndex >= 1 && s.slotIndex <= safeChars.length)
    : []

  if (!onlyText && slotsToRedraw.length > 0 && imageGenerate && typeof imageGenerate.execute === 'function' && outputDir) {
    emitProgress('redrawing', { total: slotsToRedraw.length })
    for (const slot of slotsToRedraw) {
      throwIfAborted(signal)
      const idx = slot.slotIndex - 1
      const castPath = safeChars[idx]
      if (!castPath) continue

      let refinedPrompt = String(slot.imagePrompt || '').trim()
      if (!refinedPrompt) {
        const imgPlan = await headlessSkill.run({
          skillName: 'influencer-recreate-image',
          label: 'influencer:recreate-image',
          ownerPlugin: 'omnimux-influencer',
          model: model || undefined,
          input: serializePlannerInput({ analysis, slotIndex: slot.slotIndex, aspectRatio, userPrompt }),
          references: [{ type: 'image', pathOrUrl: castPath }],
          outputSchema: {
            type: 'object',
            properties: { imagePrompt: { type: 'string' }, aspectRatio: { type: 'string' } },
            required: ['imagePrompt'],
          },
          signal,
        })
        refinedPrompt = String(imgPlan?.data?.imagePrompt || '').trim()
      }

      if (refinedPrompt) {
        const dest = join(outputDir, `recreate-slot-${slot.slotIndex}-${runId.slice(0, 8)}.png`)
        const redrawOp = Array.isArray(imageOperations) && !imageOperations.includes('image_to_image') && imageOperations.includes('multi_reference')
          ? 'multi_reference'
          : 'image_to_image'
        const imgRes = await imageGenerate.execute({
          prompt: refinedPrompt,
          dest,
          model: imageModel || undefined,
          group: imageGroup || undefined,
          operation: redrawOp,
          aspectRatio,
          references: [{ type: 'image', role: 'reference', pathOrUrl: castPath }],
          requestKey: `inf-recreate-img-${runId}-${slot.slotIndex}`,
          wait: true,
          signal,
        })
        const resolvedOutput = imgRes?.dest || imgRes?.url || dest
        redrawnImages[idx] = resolvedOutput
        redrawOutputs.push({
          slotIndex: slot.slotIndex,
          originalRef: castPath,
          redrawnRef: resolvedOutput,
          imagePrompt: refinedPrompt,
        })
      }
    }
  }

  throwIfAborted(signal)
  emitProgress('composing', { imageCount: redrawnImages.length })

  const composeSchema = {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
    },
    required: ['prompt'],
    additionalProperties: false,
  }

  const composeInput = {
    analysis,
    userPrompt,
    imageCount: Math.max(1, redrawnImages.length),
    castLabels: redrawnImages.map((_, i) => `@image ${i + 1}`),
  }
  const composeRefs = redrawnImages.filter(Boolean).map((p) => ({ type: 'image', pathOrUrl: p }))

  const composeOnce = async (repairHint = '') => {
    const res = await headlessSkill.run({
      skillName: 'influencer-recreate-compose',
      label: 'influencer:recreate-compose',
      ownerPlugin: 'omnimux-influencer',
      model: model || undefined,
      input: serializePlannerInput(repairHint ? { ...composeInput, repairHint } : composeInput),
      references: composeRefs,
      outputSchema: composeSchema,
      ...(composeRefs.length === 0 ? { reasoning: 'minimal' } : {}),
      signal,
    })
    return validateRecreatePromptGate(res?.data?.prompt, { imageCount: Math.max(1, redrawnImages.length) })
  }

  let gate = await composeOnce()
  if (!gate.valid) {
    throwIfAborted(signal)
    gate = await composeOnce(
      `Previous draft violated gate: ${gate.reasons.join('; ')}. Rewrite using only @image 1..${Math.max(1, redrawnImages.length)} with NO video/footage/caption words.`,
    )
    if (!gate.valid) {
      throw new InfluencerError(
        'prompt-gate-failed',
        `Recreate prompt validation failed: ${gate.reasons.join('; ')}`,
        422,
        { reasons: gate.reasons },
      )
    }
  }

  emitProgress('ready', { prompt: gate.prompt, redrawnCount: redrawOutputs.length })
  return {
    runId,
    prompt: gate.prompt,
    analysis,
    redrawnImages,
    redrawOutputs,
    model: analysisRes?.model || model || '',
  }
}
