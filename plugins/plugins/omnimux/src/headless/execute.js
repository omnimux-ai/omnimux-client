import { OmnimuxError } from '../errors/omnimux-error.js'
import { resolveRequiredModel, verifyModelReceipt } from '../text/model-receipt.js'
import {
  assertValidOutputSchema,
  buildRepairPrompt,
  buildStructuredPrompt,
  extractJsonPayload,
  validateAgainstSchema,
} from './schema.js'
import { inferModality } from './queue.js'
import { prepareHeadlessTransport } from './transport.js'

export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_VIDEO_TIMEOUT_MS = 300_000
export const DEFAULT_MEDIA_PREP_TIMEOUT_MS = 180_000
export const MAX_REPAIR_ATTEMPTS = 1
const DEFAULT_MAX_TOKENS = 4096

/**
 * Default completion timeout by inferred modality.
 * Video calls routinely upload multi-MB inline clips and run reasoning models,
 * so they get a 5-minute budget aligned with Node's default headersTimeout and
 * other heavy video capabilities, while text and image keep 2 minutes.
 *
 * @param {'text' | 'image' | 'video'} modality
 * @returns {number}
 */
export function resolveDefaultTimeoutMs(modality) {
  if (modality === 'video') return DEFAULT_VIDEO_TIMEOUT_MS
  return DEFAULT_TIMEOUT_MS
}

function createTimeoutError({ skillName, modality, stage, timeoutMs, model }) {
  const showModel = Boolean(model) && (stage === 'executing' || stage === 'repairing-schema')
  const modelSuffix = showModel ? ` (model: ${model})` : ''
  let hint
  if (stage === 'resolving-skill') {
    hint = 'Retry or check skill registration.'
  } else if (stage === 'preparing-media') {
    hint = 'Trim the clip or check FFmpeg speed.'
  } else if (stage === 'repairing-schema') {
    hint = 'Retry or switch to a faster model.'
  } else if (modality === 'video' && stage === 'executing') {
    // Avoid "/" so downstream path redactors (e.g. videoAnalyzeFailure.ts) keep tool names intact.
    hint = 'Try a faster model, shorter clip, or video_forensics or video_survey.'
  } else {
    hint = 'Retry or switch to a faster model.'
  }
  return new OmnimuxError(
    'headless-skill-timeout',
    `Headless skill "${skillName}" timed out after ${timeoutMs}ms during ${stage}${modelSuffix}. ${hint}`,
    {
      details: {
        skillName,
        modality,
        stage,
        timeoutMs,
        ...(showModel ? { model } : {}),
      },
    },
  )
}

function normalizeSkillName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) {
    throw new OmnimuxError('headless-skill-invalid-request', 'skillName is required')
  }
  return name
}

function normalizeInput(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) {
    throw new OmnimuxError('headless-skill-invalid-request', 'input must be a non-empty string')
  }
  return text
}

function normalizeMaxRepair(value) {
  if (value === undefined) return MAX_REPAIR_ATTEMPTS
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_REPAIR_ATTEMPTS) {
    throw new OmnimuxError(
      'headless-skill-invalid-request',
      `maxRepairAttempts must be an integer between 0 and ${MAX_REPAIR_ATTEMPTS}`,
    )
  }
  return value
}

function createTimedSignal(parentSignal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  let timer = null
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const onParentAbort = () => {
    clearTimer()
    controller.abort(parentSignal.reason)
  }
  if (parentSignal?.aborted) {
    controller.abort(parentSignal.reason)
  } else {
    if (parentSignal) {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    timer = setTimeout(() => {
      timer = null
      timedOut = true
      controller.abort(new OmnimuxError('headless-skill-timeout', `Headless skill timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimer()
      parentSignal?.removeEventListener('abort', onParentAbort)
    },
  }
}

/**
 * Execute one headless Skill run against Hub textComplete with JSON Schema validation.
 *
 * @param {{
 *   skills?: { get?: (name: string, options?: { cwd?: string, signal?: AbortSignal }) => Promise<{ name?: string, content?: string } | null> },
 *   textComplete?: {
 *     preflight?: (req: Record<string, unknown>) => ({ snapshot?: object } | void | Promise<{ snapshot?: object } | void>),
 *     execute?: (req: Record<string, unknown>) => Promise<{ mode?: string, text?: string, model?: string, reasoningEffort?: string, modelReceipt?: { requestedModel: string, returnedModel: string } }>,
 *   },
 *   manager: ReturnType<import('./queue.js').createHeadlessJobManager>,
 *   defaultTimeoutMs?: number,
 * }} deps
 * @param {{
 *   skillName: string,
 *   input: string,
 *   references?: Array<{ type: 'image' | 'video' | 'audio' | 'document', pathOrUrl: string, mime?: string }>,
 *   outputSchema: Record<string, unknown>,
 *   modality?: 'text' | 'image' | 'video',
 *   label?: string,
 *   ownerPlugin?: string,
 *   targetId?: string,
 *   inputFingerprint?: string,
 *   verifyFingerprint?: () => boolean | Promise<boolean>,
 *   model?: string,
 *   requireModelReceipt?: boolean,
 *   toolModel?: string,
 *   sessionId?: unknown,
 *   snapshot?: object,
 *   cwd?: string,
 *   maxTokens?: number,
 *   timeoutMs?: number,
 *   maxRepairAttempts?: number,
 *   reasoning?: 'inherit' | 'minimal', // inherit (default) keeps the route default; minimal is for mechanical stages
 *   signal?: AbortSignal,
 * }} request
 */
export async function executeHeadlessSkill(deps, request) {
  if (!request || typeof request !== 'object') {
    throw new OmnimuxError('headless-skill-invalid-request', 'request must be an object')
  }
  const skillName = normalizeSkillName(request.skillName)
  const input = normalizeInput(request.input)
  assertValidOutputSchema(request.outputSchema)
  const modality = inferModality(request)
  const requiredModel = resolveRequiredModel(request, 'headless-skill-invalid-request')
  const maxRepairAttempts = normalizeMaxRepair(request.maxRepairAttempts)
  const hasExplicitRequestTimeout = typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
  const hasConfiguredDefault = typeof deps.defaultTimeoutMs === 'number' && Number.isFinite(deps.defaultTimeoutMs) && deps.defaultTimeoutMs > 0
  const timeoutMs = hasExplicitRequestTimeout
    ? request.timeoutMs
    : (hasConfiguredDefault ? deps.defaultTimeoutMs : resolveDefaultTimeoutMs(modality))
  // Without an explicit cap, isolate video skill lookup / FFmpeg compression
  // from the inference budget so large-file transcoding cannot starve the LLM.
  const separatePrepBudget = !hasExplicitRequestTimeout && !hasConfiguredDefault && modality === 'video'
  const maxTokens = typeof request.maxTokens === 'number' && Number.isFinite(request.maxTokens) && request.maxTokens > 0
    ? request.maxTokens
    : DEFAULT_MAX_TOKENS

  if (!deps.skills || typeof deps.skills.get !== 'function') {
    throw new OmnimuxError('headless-skill-not-found', 'DSH skills service is unavailable')
  }
  if (!deps.textComplete || typeof deps.textComplete.execute !== 'function') {
    throw new OmnimuxError('needs-provider', 'Hub textComplete seam is unavailable')
  }

  return deps.manager.enqueue(
    {
      skillName,
      modality,
      label: request.label || skillName,
      ownerPlugin: request.ownerPlugin,
      targetId: request.targetId,
      inputFingerprint: request.inputFingerprint,
      ...(requiredModel ? { verifiedModel: request.model.trim() } : {}),
      signal: request.signal,
    },
    async ({ jobId, signal, update }) => {
      let prepTimed = separatePrepBudget ? createTimedSignal(signal, DEFAULT_MEDIA_PREP_TIMEOUT_MS) : null
      let execTimed = separatePrepBudget ? null : createTimedSignal(signal, timeoutMs)
      let activeTimed = prepTimed || execTimed
      let activeTimeoutMs = prepTimed ? DEFAULT_MEDIA_PREP_TIMEOUT_MS : timeoutMs
      let currentStage = 'resolving-skill'
      let resolvedModel = typeof request.model === 'string' ? request.model.trim() : ''
      const makeTimeoutError = () => createTimeoutError({
        skillName,
        modality,
        stage: currentStage,
        timeoutMs: activeTimeoutMs,
        model: resolvedModel,
      })
      let transport
      try {
        update({ stage: currentStage })
        const skill = await deps.skills.get(skillName, { cwd: request.cwd, signal: activeTimed.signal })
        if (!skill || typeof skill.content !== 'string' || !skill.content.trim()) {
          throw new OmnimuxError('headless-skill-not-found', `Skill "${skillName}" was not found or has empty content`)
        }

        const systemPrompt = skill.content.trim()
        const structuredPrompt = buildStructuredPrompt({ input, outputSchema: request.outputSchema })

        // Reject unsupported target models before local media inspection or FFmpeg compression,
        // and retain one gateway snapshot across preflight, initial execution, and schema repair.
        let effectiveSnapshot = request.snapshot
        if (
          typeof deps.textComplete.preflight === 'function'
          && Array.isArray(request.references)
          && request.references.length > 0
        ) {
          const preflightResult = await deps.textComplete.preflight({
            references: request.references,
            model: request.model,
            ...(request.toolModel !== undefined ? { toolModel: request.toolModel } : {}),
            ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
            ...(effectiveSnapshot !== undefined ? { snapshot: effectiveSnapshot } : {}),
          })
          if (
            effectiveSnapshot === undefined
            && preflightResult
            && typeof preflightResult === 'object'
            && preflightResult.snapshot !== undefined
          ) {
            effectiveSnapshot = preflightResult.snapshot
          }
        }

        const videoProcess = typeof deps.videoProcess === 'function' ? deps.videoProcess() : deps.videoProcess
        transport = await prepareHeadlessTransport(
          { system: systemPrompt, prompt: structuredPrompt, references: Array.isArray(request.references) ? request.references : undefined },
          {
            videoProcess,
            signal: activeTimed.signal,
            onPreparing: () => {
              currentStage = 'preparing-media'
              update({ stage: currentStage })
            },
          },
        )

        if (prepTimed) {
          // A seam that ignores abort (or early transport return for empty/URL refs)
          // must not reset an expired or cancelled prep timer into a fresh 300s run.
          if (prepTimed.didTimeout()) {
            throw makeTimeoutError()
          }
          if (signal?.aborted) {
            throw signal.reason instanceof OmnimuxError
              ? signal.reason
              : new OmnimuxError('headless-skill-cancelled', 'Task cancelled before execution')
          }
          prepTimed.cleanup()
          prepTimed = null
          execTimed = createTimedSignal(signal, timeoutMs)
          activeTimed = execTimed
          activeTimeoutMs = timeoutMs
        }

        const recordModel = (candidate) => {
          if (typeof candidate === 'string' && candidate.trim()) {
            resolvedModel = candidate.trim()
          }
        }

        currentStage = 'executing'
        update({ stage: currentStage })
        const complete = (options) => runCompletion(deps.textComplete, {
          ...options,
          ...(requiredModel ? { requireModelReceipt: true } : {}),
        }, activeTimed, makeTimeoutError, recordModel, signal, requiredModel)
        const initial = await complete({
          system: systemPrompt,
          prompt: structuredPrompt,
          references: transport.references,
          model: request.model,
          ...(request.toolModel !== undefined ? { toolModel: request.toolModel } : {}),
          ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
          ...(effectiveSnapshot !== undefined ? { snapshot: effectiveSnapshot } : {}),
          // The policy is the caller's decision: complex analysis keeps the
          // route default, and only the mechanical stages below ask for less.
          ...(request.reasoning !== undefined ? { reasoning: request.reasoning } : {}),
          maxTokens,
          signal: activeTimed.signal,
        })

        let modelReceipt = initial.modelReceipt
        const modelUsed = requiredModel
          ? modelReceipt.returnedModel
          : (typeof initial.model === 'string' ? initial.model : (request.model || ''))
        recordModel(modelUsed)
        /** Effective level of the call whose text was accepted. */
        let reasoningEffort = typeof initial?.reasoningEffort === 'string' ? initial.reasoningEffort : null
        currentStage = 'validating'
        update({
          stage: currentStage,
          ...(modelUsed ? { model: modelUsed } : {}),
          ...(reasoningEffort !== null ? { reasoningEffort } : {}),
        })

        let rawText = typeof initial?.text === 'string' ? initial.text : ''
        let validation = parseAndValidate(rawText, request.outputSchema)
        let repaired = false

        if (!validation.ok && maxRepairAttempts > 0) {
          currentStage = 'repairing-schema'
          update({ status: 'repairing', stage: currentStage })
          const repairPrompt = buildRepairPrompt({
            rawOutput: rawText,
            errors: validation.errors,
            outputSchema: request.outputSchema,
          })
          // Schema repair is text-only so heavy media bytes are not re-uploaded,
          // and it is purely mechanical: shape the already-written answer to the
          // schema. Asking for the cheapest level here keeps a thinking preamble
          // from eating the whole token budget without weakening any judgement.
          const fixed = await complete({
            system: systemPrompt,
            prompt: repairPrompt,
            model: request.model,
            ...(request.toolModel !== undefined ? { toolModel: request.toolModel } : {}),
            ...(request.sessionId !== undefined ? { sessionId: request.sessionId } : {}),
            ...(effectiveSnapshot !== undefined ? { snapshot: effectiveSnapshot } : {}),
            reasoning: 'minimal',
            maxTokens,
            signal: activeTimed.signal,
          })
          modelReceipt = fixed.modelReceipt
          rawText = typeof fixed?.text === 'string' ? fixed.text : ''
          validation = parseAndValidate(rawText, request.outputSchema)
          repaired = validation.ok
          if (validation.ok) {
            // The accepted text is the repair's, so its level replaces the
            // initial one even when the repair resolved no level at all.
            reasoningEffort = typeof fixed?.reasoningEffort === 'string' ? fixed.reasoningEffort : null
            update({ reasoningEffort })
          }
          currentStage = 'validating'
        }

        if (!validation.ok) {
          throw new OmnimuxError(
            'headless-skill-schema-invalid',
            `Skill "${skillName}" output failed schema validation: ${validation.errors.slice(0, 3).join('; ')}`,
            { details: { errors: validation.errors } },
          )
        }

        if (typeof request.verifyFingerprint === 'function') {
          const valid = await request.verifyFingerprint()
          if (valid === false) {
            throw new OmnimuxError(
              'headless-skill-stale-input',
              `Source content changed while "${skillName}" was running`,
            )
          }
        }

        return {
          mode: 'live',
          jobId,
          skillName,
          model: modelUsed,
          ...(requiredModel ? { modelReceipt } : {}),
          data: validation.data,
          repaired,
          ...(reasoningEffort !== null ? { reasoningEffort } : {}),
          ...(request.inputFingerprint ? { inputFingerprint: request.inputFingerprint } : {}),
        }
      } catch (error) {
        if (activeTimed.didTimeout()) {
          throw makeTimeoutError()
        }
        throw error
      } finally {
        try {
          await transport?.cleanup()
        } finally {
          prepTimed?.cleanup()
          execTimed?.cleanup()
        }
      }
    },
  )
}

async function runCompletion(textComplete, req, timed, makeTimeoutError, recordModel, parentSignal, requiredModel) {
  const response = await textComplete.execute(req)
  if (!requiredModel) recordModel?.(response?.model)
  if (parentSignal?.aborted) {
    throw parentSignal.reason instanceof OmnimuxError
      ? parentSignal.reason
      : new OmnimuxError('headless-skill-cancelled', 'Task cancelled')
  }
  if (timed.didTimeout()) {
    throw makeTimeoutError()
  }
  if (!response || response.mode !== 'live' || typeof response.text !== 'string' || !response.text.trim()) {
    throw new OmnimuxError('headless-skill-empty-response', 'Model returned an empty or non-live response')
  }
  if (!requiredModel) return response
  const receipt = response.modelReceipt
  const modelReceipt = verifyModelReceipt(requiredModel, receipt?.requestedModel, [receipt?.returnedModel])
  recordModel?.(modelReceipt.returnedModel)
  return { ...response, modelReceipt }
}

function parseAndValidate(rawText, outputSchema) {
  const extracted = extractJsonPayload(rawText)
  if (!extracted.ok) {
    return { ok: false, errors: [extracted.error] }
  }
  const errors = validateAgainstSchema(extracted.value, outputSchema)
  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, data: extracted.value }
}
