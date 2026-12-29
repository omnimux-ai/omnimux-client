import { assertCapabilityEnabled, isModelEnabled, isToolEnabled } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { objectParams } from '../tools/schema.js'

import { enabledTextModels } from './catalog.js'
import { getGatewayTextRows } from '../catalog/runtime-index.js'
import { normalizeTextReferences } from './references.js'
import { executeOmnimuxText } from './execute.js'

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 * }} ctx
 * @param {{ text: object, gate?: object }} hub
 * @param {object} jsonOut
 * @param {(error: unknown) => never} onError
 */
export function mountTextComplete(ctx, hub, jsonOut, onError, deps = {}) {
  const gate = hub.gate ?? ctx.get?.('gate')

  const api = {
    /**
     * @param {{ prompt: string, model?: string, operation?: string, references?: import('./references.js').TextReference[], image?: string, video?: string, audio?: string, audioTrack?: object, assetMeta?: object, system?: string, maxTokens?: number, signal?: AbortSignal }} req
     */
    execute(req) {
      assertCapabilityEnabled(gate, 'omnimux_text_complete', 'tool')
      if (req.model) {
        const baseModel = String(req.model).split('@')[0].trim()
        assertCapabilityEnabled(gate, baseModel || req.model, 'model')
      }
      // The executor resolves one consumption choice for this operation.
      const finalReq = req

      return executeOmnimuxText({
        ...finalReq,
        text: hub.text,
        gate,
        mediaResolver: finalReq?.mediaResolver ?? deps.mediaResolver ?? ctx.get?.('mediaResolver'),
        llm: ctx.get?.('llm'),
        attachments: ctx.get?.('attachments'),
        credentials: ctx.get?.('credentials'),
        settings: ctx.get?.('settings'),
        configEditor: ctx.get?.('configEditor') ?? ctx.get?.('settings')?.ownerContext?.configEditor,
        agents: finalReq.agents ?? ctx.get?.('agents'),
        agentDefaultModel: finalReq.agentDefaultModel ?? ctx.get?.('agentDefaultModel'),
        resolveOfficialApiKey: deps.resolveOfficialApiKey,
        env: finalReq.env ?? process.env,
      })
    },
  }

  if (!isToolEnabled(gate, 'omnimux_text_complete')) {
    return
  }

  if (typeof ctx.provide === 'function') {
    ctx.provide('textComplete', api)
  }

  const enabled = enabledTextModels(hub.text, gate, getGatewayTextRows())
  const modelIds = enabled.map((row) => row.id)

  ctx.tools.register({
    name: 'omnimux_text_complete',
    description:
      'Run one one-shot completion on an enabled OmniMux whitelist model or the configured tool / active session model. The expert receives no parent conversation or tools. Pass an explicit whitelist model id whenever the current session model cannot handle the work (for example video or audio), or when the user / contract names that model. Omit model to use the configured toolModel or active session model. Pass ordered references for multiple images, video, audio, or PDF documents; the model contract must accept every reference. Legacy image and video fields remain accepted and do not duplicate matching references. Video bypasses the harness image store and packs as image_url(data:video). Do not use this to continue the conversation.',
    parameters: objectParams({
      model: {
        type: 'string',
        ...(modelIds.length > 0 ? { enum: modelIds } : {}),
        description: 'Whitelist model id. Pass explicitly when delegating away from the current session model; omit to use the configured toolModel or active session model.',
      },
      operation: {
        type: 'string',
        description: 'Contract operation id (chat | vision_chat | document_analyze). Optional when uniquely inferable from inputs.',
      },
      prompt: { type: 'string', required: true, description: 'Self-contained prompt. The expert cannot see the parent chat.' },
      references: {
        type: 'array',
        description: 'Ordered media references. Every item must satisfy the selected model and operation contract.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['image', 'video', 'audio', 'document'] },
            pathOrUrl: { type: 'string' },
            role: { type: 'string' },
            targetSlot: { type: 'string' },
            mime: { type: 'string' },
            sizeBytes: { type: 'number' },
            durationSec: { type: 'number' },
          },
          required: ['type', 'pathOrUrl'],
          additionalProperties: false,
        },
      },
      image: { type: 'string', description: 'Absolute path, http(s) URL, or data URI. Model must accept image input. Mutually exclusive with video.' },
      video: { type: 'string', description: 'Absolute path (.mp4/.webm/.mov) or data:video URI. Model must accept video input. Mutually exclusive with image.' },
      audio: { type: 'string', description: 'Absolute path (.mp3/.wav) or data:audio URI. Model must accept audio input.' },
      document: { type: 'string', description: 'Absolute path (.pdf) or data:application/pdf URI. Model must accept document input.' },
      reason: { type: 'string', required: true, description: 'Which missing capability, or which user / contract line authorizes this call.' },
      system: { type: 'string', description: 'Optional system text for this one request only.' },
      max_tokens: { type: 'number', description: 'Optional output cap. Defaults to Config.text.maxTokens.' },
      reasoning: {
        type: 'string',
        enum: ['inherit', 'minimal'],
        description: 'Reasoning policy. inherit (default) keeps the route default; minimal is only for mechanical, zero-side-effect work such as schema repair, translation or text splitting, and is ignored when the model declares no lower level.',
      },
      strategy: {
        type: 'string',
        enum: ['auto', 'stability_first', 'cost_first'],
        description: 'Routing strategy: auto (balanced default), stability_first (highest 24h stability SLA), cost_first (lowest points cost).',
      },
      group: {
        type: 'string',
        description: 'Explicit channel group name (e.g. pro, standard, official, deepseek-official).',
      },
      allowed_groups: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of allowed channel groups to filter the candidate pool.',
      },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const reason = typeof safeArgs.reason === 'string' ? safeArgs.reason.trim() : ''
      if (!reason) {
        throw new OmnimuxError('omnimux-invalid-request', 'reason is required')
      }
      try {
        assertCapabilityEnabled(gate, 'omnimux_text_complete', 'tool')
        if (safeArgs.model) {
          const baseModel = String(safeArgs.model).split('@')[0].trim()
          assertCapabilityEnabled(gate, baseModel || safeArgs.model, 'model')
        }
        return await executeOmnimuxText({
          prompt: safeArgs.prompt,
          model: safeArgs.model,
          operation: safeArgs.operation,
          references: safeArgs.references,
          image: safeArgs.image,
          video: safeArgs.video,
          audio: safeArgs.audio,
          document: safeArgs.document,
          system: safeArgs.system,
          maxTokens: safeArgs.max_tokens,
          reasoning: safeArgs.reasoning,
          strategy: safeArgs.strategy,
          group: safeArgs.group,
          allowedGroups: safeArgs.allowed_groups,
          signal: exec?.signal,
          sessionId: exec?.agent?.session?.id,
          mediaResolver: deps.mediaResolver ?? ctx.get?.('mediaResolver'),
          text: hub.text,
          gate,
          llm: ctx.get?.('llm'),
          attachments: ctx.get?.('attachments'),
          credentials: ctx.get?.('credentials'),
          settings: ctx.get?.('settings'),
          agents: ctx.get?.('agents'),
          agentDefaultModel: ctx.get?.('agentDefaultModel'),
          resolveOfficialApiKey: deps.resolveOfficialApiKey,
          env: process.env,
          specsDir: exec?.specsDir,
          catalogIndex: exec?.catalogIndex,
          ...(exec?.snapshot !== undefined ? { snapshot: exec.snapshot } : {}),
        })
      } catch (error) {
        if (error instanceof OmnimuxError) throw error
        return onError(error)
      }
    },
  })

  return api
}
