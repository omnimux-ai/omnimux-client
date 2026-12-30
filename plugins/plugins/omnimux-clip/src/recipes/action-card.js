import { BUNDLED_SKILL_RANK } from '../../lib/host-kit.js'
import { BATCH_MAX_PRODUCTS } from './batch.js'

export const RECIPE_BATCH_ACTION = 'omnimux_recipe_batch_plan'
export const RECIPE_BATCH_SKILL_NAME = 'omnimux-recipe-batch-card'

const MAX_PREFIX_LENGTH = 40
const SKILL_DESCRIPTION = 'Offer an interactive checklist action card (omnimux_recipe_batch_plan) before running a batch clip replication across multiple products.'
const SKILL_CONTENT = `When the user wants to replicate one clip recipe across one or more products, output one \`\`\`action-card\`\`\` fenced JSON block so the user can check target products, optionally set a project name prefix, and start the batch in one click.

Required shape:
\`\`\`json
{
  "action": "omnimux_recipe_batch_plan",
  "title": "套拍配置",
  "brief": "勾选待套拍商品并确认工程前缀",
  "details": {
    "recipeAssetId": "ast_xxx",
    "recipeName": "美妆快节奏口播模板",
    "recipeThumbnailUrl": "/omnimux/api/media/file?name=recipe-cover.jpg",
    "aspect": "9:16",
    "durationSec": 18,
    "projectNamePrefix": "夏季防晒",
    "products": [
      {
        "productId": "prd_xxx",
        "name": "冰感防晒霜",
        "mediaCount": 3,
        "thumbnailUrl": "/omnimux/products/prd_xxx?preview=med_xxx",
        "defaultSelected": true
      }
    ]
  }
}
\`\`\`

Rules:
- Populate \`thumbnailUrl\` / \`coverMediaId\` (and optional \`recipeThumbnailUrl\`) with verified safe \`https://\` or same-origin \`/omnimux/...\` URLs when available; never pass raw local filesystem paths.
- Omit \`estimatedCredits\` unless a verified server quote is available; never invent credit numbers.
- Respect the action card status notice returned on the next turn; do not re-offer a dismissed card.`

const SAFE_MEDIA_ID_RE = /^[A-Za-z0-9._-]{1,80}$/
const SAFE_RELATIVE_PREVIEW_RE = /^\/(?:omnimux|omnimux-workflow)\/[^\s\\]+$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function normalizeSafeThumbnailUrl(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null
  if (/^https:\/\//i.test(trimmed)) {
    if (trimmed.length > 2048 || /\s/.test(trimmed)) return null
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'https:' ? trimmed : null
    } catch {
      return null
    }
  }
  if (trimmed.length > 1024) return null
  if (!SAFE_RELATIVE_PREVIEW_RE.test(trimmed)) return null
  if (trimmed.includes('//')) return null
  const pathOnly = trimmed.split('?', 1)[0].split('#', 1)[0]
  if (/(?:^|\/)\.\.(?:\/|$)/.test(pathOnly)) return null
  return trimmed
}

function normalizeSafeMediaId(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return SAFE_MEDIA_ID_RE.test(trimmed) ? trimmed : null
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function own(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
}

function fail(message) {
  return { success: false, error: new Error(message) }
}

function truncateTrim(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/**
 * Strictly validate an `omnimux_recipe_batch_plan` proposal's `details`.
 * @param {unknown} raw
 */
export function validateRecipeBatchDetails(raw) {
  if (!isPlainObject(raw)) return fail('details must be a plain object')
  const recipeAssetId = truncateTrim(raw.recipeAssetId, 120)
  const recipeName = truncateTrim(raw.recipeName, 120)
  if (!recipeAssetId) return fail('details.recipeAssetId is required')
  if (!recipeName) return fail('details.recipeName is required')

  if (!Array.isArray(raw.products) || raw.products.length === 0 || raw.products.length > BATCH_MAX_PRODUCTS) {
    return fail(`details.products must be an array of 1..${BATCH_MAX_PRODUCTS} items`)
  }

  let aspect
  if (raw.aspect !== undefined) {
    if (typeof raw.aspect !== 'string' || !raw.aspect.trim()) return fail('details.aspect must be a non-empty string')
    aspect = raw.aspect.trim().slice(0, 20)
  }

  let durationSec
  if (raw.durationSec !== undefined) {
    if (typeof raw.durationSec !== 'number' || !Number.isFinite(raw.durationSec) || raw.durationSec <= 0) {
      return fail('details.durationSec must be a positive finite number')
    }
    durationSec = raw.durationSec
  }

  let segmentCount
  if (raw.segmentCount !== undefined) {
    if (!Number.isInteger(raw.segmentCount) || raw.segmentCount <= 0) {
      return fail('details.segmentCount must be a positive integer')
    }
    segmentCount = raw.segmentCount
  }

  let projectNamePrefix
  if (raw.projectNamePrefix !== undefined) {
    if (typeof raw.projectNamePrefix !== 'string') return fail('details.projectNamePrefix must be a string')
    const trimmed = raw.projectNamePrefix.trim()
    if (trimmed.length > MAX_PREFIX_LENGTH) {
      return fail(`details.projectNamePrefix must be <= ${MAX_PREFIX_LENGTH} chars`)
    }
    if (trimmed) projectNamePrefix = trimmed
  }

  let estimatedCredits
  if (raw.estimatedCredits !== undefined) {
    if (typeof raw.estimatedCredits !== 'number' || !Number.isFinite(raw.estimatedCredits) || raw.estimatedCredits < 0) {
      return fail('details.estimatedCredits must be a non-negative finite number')
    }
    estimatedCredits = raw.estimatedCredits
  }

  let recipeThumbnailUrl
  if (raw.recipeThumbnailUrl !== undefined) {
    const safeRecipeThumb = normalizeSafeThumbnailUrl(raw.recipeThumbnailUrl)
    if (!safeRecipeThumb) {
      return fail('details.recipeThumbnailUrl must be a safe https:// or /omnimux/ preview URL')
    }
    recipeThumbnailUrl = safeRecipeThumb
  }

  const seen = new Set()
  const products = []
  for (let i = 0; i < raw.products.length; i += 1) {
    const entry = raw.products[i]
    if (!isPlainObject(entry)) return fail(`details.products[${i}] must be an object`)
    const productId = truncateTrim(entry.productId, 120)
    const name = truncateTrim(entry.name, 80)
    if (!productId || seen.has(productId)) {
      return fail(`details.products[${i}].productId must be unique and non-empty`)
    }
    if (!name) return fail(`details.products[${i}].name is required`)
    seen.add(productId)

    /** @type {Record<string, unknown>} */
    const normalized = {
      productId,
      name,
      defaultSelected: entry.defaultSelected === undefined ? true : Boolean(entry.defaultSelected),
    }
    if (entry.mediaCount !== undefined) {
      if (!Number.isInteger(entry.mediaCount) || entry.mediaCount < 0) {
        return fail(`details.products[${i}].mediaCount must be a non-negative integer`)
      }
      normalized.mediaCount = entry.mediaCount
    }
    if (entry.warning !== undefined) {
      if (typeof entry.warning !== 'string') return fail(`details.products[${i}].warning must be a string`)
      const trimmedWarn = entry.warning.trim().slice(0, 200)
      if (trimmedWarn) normalized.warning = trimmedWarn
    }
    if (entry.thumbnailUrl !== undefined) {
      const safeThumb = normalizeSafeThumbnailUrl(entry.thumbnailUrl)
      if (!safeThumb) {
        return fail(`details.products[${i}].thumbnailUrl must be a safe https:// or /omnimux/ preview URL`)
      }
      normalized.thumbnailUrl = safeThumb
    }
    if (entry.coverMediaId !== undefined) {
      const safeMediaId = normalizeSafeMediaId(entry.coverMediaId)
      if (!safeMediaId) {
        return fail(`details.products[${i}].coverMediaId must be a valid media identifier`)
      }
      normalized.coverMediaId = safeMediaId
    }
    products.push(normalized)
  }

  return {
    success: true,
    data: {
      recipeAssetId,
      recipeName,
      ...(recipeThumbnailUrl ? { recipeThumbnailUrl } : {}),
      ...(aspect ? { aspect } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(segmentCount !== undefined ? { segmentCount } : {}),
      ...(projectNamePrefix ? { projectNamePrefix } : {}),
      ...(estimatedCredits !== undefined ? { estimatedCredits } : {}),
      products,
    },
  }
}

export const RECIPE_BATCH_DETAILS_SCHEMA = Object.freeze({
  safeParse: validateRecipeBatchDetails,
})

function refused(reason) {
  return { status: 'refused', reason }
}

function settled(decision) {
  return { status: 'settled', decision }
}

function mapBatchPhase(status) {
  if (status === 'queued' || status === 'running') return 'running'
  if (status === 'done') return 'done'
  if (status === 'partial') return 'partial'
  if (status === 'canceled') return 'canceled'
  return 'failed'
}

function batchDecisionData(batch) {
  const items = Array.isArray(batch?.items)
    ? batch.items.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        status: item.status,
        ...(item.projectId ? { projectId: item.projectId } : {}),
        ...(item.projectName ? { projectName: item.projectName } : {}),
        ...(Array.isArray(item.warnings) && item.warnings.length > 0 ? { warnings: item.warnings.slice(0, 5) } : {}),
        ...(item.errorCode ? { errorCode: item.errorCode } : {}),
        ...(item.errorMessage ? { errorMessage: item.errorMessage } : {}),
      }))
    : []
  return {
    batchId: batch.batchId,
    recipeAssetId: batch.recipeAssetId,
    recipeName: batch.recipeName,
    ...(batch.projectNamePrefix ? { projectNamePrefix: batch.projectNamePrefix } : {}),
    counts: batch.counts,
    items,
  }
}

/**
 * Register `omnimux_recipe_batch_plan` action card kind and its switch-governed skill.
 * @param {any} ctx
 * @param {{ recipeBatch: any }} deps
 */
export function registerRecipeBatchActionCard(ctx, { recipeBatch }) {
  if (!ctx || typeof ctx.inject !== 'function' || !recipeBatch) return

  ctx.inject(['actionCards'], (inner) => {
    const actionCards = inner.actionCards ?? inner.get?.('actionCards')
    if (!actionCards || typeof actionCards.register !== 'function') return

    let disposed = false
    const pendingMonitors = new Set()

    const syncFromBatch = (agent, cardId, batch) => {
      if (disposed) return null
      const phase = mapBatchPhase(batch.status)
      const decision = {
        cardId,
        action: RECIPE_BATCH_ACTION,
        phase,
        data: batchDecisionData(batch),
      }
      actionCards.record(agent, decision)
      return decision
    }

    const watchBatch = (agent, proposal, batchId) => {
      if (typeof recipeBatch.waitForIdle !== 'function' || pendingMonitors.has(batchId)) return
      pendingMonitors.add(batchId)
      void Promise.resolve()
        .then(() => recipeBatch.waitForIdle(batchId))
        .then((finalBatch) => {
          if (disposed || !finalBatch) return
          const current = own(actionCards.view(agent.session).decisions, proposal.cardId)
          if (current?.phase === 'dismissed') return
          syncFromBatch(agent, proposal.cardId, finalBatch)
        })
        .catch((err) => {
          console.warn('[omnimux-clip:action-card] batch completion sync failed:', batchId, err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          pendingMonitors.delete(batchId)
        })
    }

    const register = () => {
      const disposeKind = actionCards.register({
        action: RECIPE_BATCH_ACTION,
        details: RECIPE_BATCH_DETAILS_SCHEMA,
        verbs: { start: { writes: true }, refresh: {} },
        openPhases: ['failed', 'canceled'],
        statusGuidance: 'Recipe batch card: running means projects are being generated sequentially; done or partial lists created projectId/projectName receipts; failed or canceled can be retried from the card; dismissed means the user declined batch creation.',
        statusFields: ['batchId', 'counts', 'errorCode'],
        async reconcile(agent, proposal) {
          const current = own(actionCards.view(agent.session).decisions, proposal.cardId)
          const batchId = current?.data?.batchId
          if (!current || current.phase !== 'running' || typeof batchId !== 'string' || !batchId) return
          try {
            const latest = recipeBatch.get(batchId)
            syncFromBatch(agent, proposal.cardId, latest)
          } catch (err) {
            if (err?.code === 'batch-not-found') {
              console.debug?.('[omnimux-clip:action-card] batch missing during reconcile:', batchId)
              return
            }
            throw err
          }
        },
        async act(agent, proposal, verb, payload) {
          const current = own(actionCards.view(agent.session).decisions, proposal.cardId)
          if (verb === 'refresh') {
            if (!current) return refused('unavailable')
            return settled(current)
          }
          if (verb !== 'start') return refused('unavailable')
          if (current && ['running', 'done', 'partial'].includes(current.phase)) {
            return settled(current)
          }
          if (!isPlainObject(payload) || !Array.isArray(payload.productIds) || payload.productIds.length === 0) {
            return refused('empty-selection')
          }
          const allowedIds = new Set(proposal.details.products.map((p) => p.productId))
          const productIds = []
          const seen = new Set()
          for (const rawId of payload.productIds) {
            const pid = typeof rawId === 'string' ? rawId.trim() : ''
            if (!pid || !allowedIds.has(pid)) return refused('unknown-product')
            if (!seen.has(pid)) {
              seen.add(pid)
              productIds.push(pid)
            }
          }

          let projectNamePrefix = proposal.details.projectNamePrefix
          if (payload.projectNamePrefix !== undefined) {
            if (typeof payload.projectNamePrefix !== 'string') return refused('invalid-prefix')
            const trimmed = payload.projectNamePrefix.trim()
            if (trimmed.length > MAX_PREFIX_LENGTH) return refused('invalid-prefix')
            projectNamePrefix = trimmed || undefined
          }

          try {
            const created = await recipeBatch.create({
              recipeAssetId: proposal.details.recipeAssetId,
              productIds,
              ...(projectNamePrefix ? { projectNamePrefix } : {}),
            })
            const decision = syncFromBatch(agent, proposal.cardId, created)
            if (mapBatchPhase(created.status) === 'running') {
              watchBatch(agent, proposal, created.batchId)
            }
            return decision ? settled(decision) : refused('closing')
          } catch (err) {
            const errorCode = typeof err?.code === 'string' ? err.code : 'batch-start-failed'
            const errorMessage = err instanceof Error ? err.message : String(err)
            console.warn('[omnimux-clip:action-card] recipe batch create failed:', errorCode, errorMessage)
            const failedDecision = {
              cardId: proposal.cardId,
              action: RECIPE_BATCH_ACTION,
              phase: 'failed',
              data: { errorCode, errorMessage },
            }
            actionCards.record(agent, failedDecision)
            return settled(failedDecision)
          }
        },
      })
      return () => {
        disposed = true
        disposeKind?.()
      }
    }

    if (typeof inner.effect === 'function') inner.effect(register, 'omnimux-clip: recipe batch action card')
    else register()
  })

  ctx.inject(['actionCards', 'skills'], (inner) => {
    const actionCards = inner.actionCards ?? inner.get?.('actionCards')
    const skills = inner.skills ?? inner.get?.('skills')
    if (!actionCards || typeof actionCards.skillProvider !== 'function' || !skills || typeof skills.registerProvider !== 'function') {
      return
    }
    const candidate = {
      name: RECIPE_BATCH_SKILL_NAME,
      description: SKILL_DESCRIPTION,
      invocation: { modelInvocable: true, userInvocable: false },
      provider: 'omnimux-clip-action-card',
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      locator: null,
    }
    const providerFactory = actionCards.skillProvider(candidate, async (listed) => {
      const { rank: _rank, locator: _locator, ...entry } = listed
      return { ...entry, content: SKILL_CONTENT }
    })
    const registerSkill = () => skills.registerProvider(providerFactory)
    if (typeof inner.effect === 'function') inner.effect(registerSkill, 'omnimux-clip: recipe batch card skill')
    else registerSkill()
  })
}
