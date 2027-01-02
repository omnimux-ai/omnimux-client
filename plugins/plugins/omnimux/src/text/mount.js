import { assertCapabilityEnabled, isModelEnabled, isToolEnabled } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { objectParams } from '../tools/schema.js'

import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { usableSnapshotModels } from '../catalog/cloud/view.js'
import { enabledTextModels } from './catalog.js'
import { getGatewayTextRows } from '../catalog/runtime-index.js'
import { normalizeTextReferences } from './references.js'
import { executeOmnimuxText, preflightOmnimuxTextModalities } from './execute.js'

/**
 * Resolve the live `omnimux_text_complete` model enum from enabled local/gateway
 * rows scoped to the active snapshot, placing the gateway's default model first.
 *
 * @param {object} text
 * @param {object} [gate]
 * @param {object} [snapshot]
 * @returns {string[]}
 */
export function resolveTextToolModelIds(text, gate, snapshot = resolveCurrentSnapshot().snapshot) {
  const enabled = enabledTextModels(text, gate, getGatewayTextRows({ snapshot }))
  const hasExplicitCatalog = Boolean(snapshot && Array.isArray(snapshot.models))
  const gatewayIds = snapshot ? new Set(usableSnapshotModels(snapshot).keys()) : null
  const scoped = hasExplicitCatalog
    ? enabled.filter((row) => gatewayIds.has(row.id))
    : (gatewayIds && gatewayIds.size > 0 ? enabled.filter((row) => gatewayIds.has(row.id)) : enabled)
  const ids = scoped.map((row) => row.id)
  const preferred = [snapshot?.defaults?.chat, snapshot?.defaults?.vision_chat]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find((id) => id && ids.includes(id)) || ''
  if (preferred) {
    const idx = ids.indexOf(preferred)
    if (idx > 0) {
      ids.splice(idx, 1)
      ids.unshift(preferred)
    }
  }
  return ids
}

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
    preflight(req) {
      assertCapabilityEnabled(gate, 'omnimux_text_complete', 'tool')
      if (req.model) {
        const baseModel = String(req.model).split('@')[0].trim()
        assertCapabilityEnabled(gate, baseModel || req.model, 'model')
      }
      return preflightOmnimuxTextModalities({
        ...req,
        text: hub.text,
        gate,
        settings: ctx.get?.('settings'),
        agents: req.agents ?? ctx.get?.('agents'),
        agentDefaultModel: req.agentDefaultModel ?? ctx.get?.('agentDefaultModel'),
        env: req.env ?? process.env,
      })
    },
    /**
     * @param {{ prompt: string, model?: string, requireModelReceipt?: boolean, operation?: string, references?: import('./references.js').TextReference[], image?: string, video?: string, audio?: string, audioTrack?: object, assetMeta?: object, system?: string, maxTokens?: number, signal?: AbortSignal }} req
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

  const registerTextCompleteTool = (modelIds) => ctx.tools.register({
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

  let disposed = false
  let syncing = false
  let syncPending = false
  /** @type {string[] | null} */
  let registeredIds = resolveTextToolModelIds(hub.text, gate)
  let disposeTool = registerTextCompleteTool(registeredIds)

  const syncRegistration = () => {
    if (disposed) return
    if (syncing) {
      syncPending = true
      return
    }
    syncing = true
    try {
      do {
        syncPending = false
        if (disposed) return
        let nextIds
        try {
          nextIds = resolveTextToolModelIds(hub.text, gate)
        } catch (error) {
          ctx.logger?.warn?.('omnimux: failed to resolve omnimux_text_complete models during refresh', {
            message: error instanceof Error ? error.message : String(error),
          })
          return
        }
        if (
          Array.isArray(registeredIds)
          && nextIds.length === registeredIds.length
          && nextIds.every((id, index) => id === registeredIds[index])
        ) {
          continue
        }
        if (typeof disposeTool === 'function') {
          disposeTool()
          disposeTool = null
        }
        registeredIds = null
        try {
          const nextDispose = registerTextCompleteTool(nextIds)
          if (disposed) {
            if (typeof nextDispose === 'function') nextDispose()
            return
          }
          disposeTool = nextDispose
          registeredIds = nextIds
        } catch (error) {
          ctx.logger?.warn?.('omnimux: failed to refresh omnimux_text_complete registration', {
            message: error instanceof Error ? error.message : String(error),
          })
        }
      } while (!disposed && syncPending)
    } finally {
      syncing = false
    }
  }

  const offCatalogUpdate = typeof ctx.on === 'function'
    ? ctx.on('omnimux/model-catalog-updated', syncRegistration)
    : undefined

  const dispose = () => {
    if (disposed) return
    disposed = true
    if (typeof offCatalogUpdate === 'function') offCatalogUpdate()
    if (typeof disposeTool === 'function') {
      disposeTool()
      disposeTool = null
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: text-complete tool')
  }

  return api
}
