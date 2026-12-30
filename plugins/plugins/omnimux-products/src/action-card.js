import { BUNDLED_SKILL_RANK } from '../lib/host-kit.js'
import { handleOf, normalizeCategories, normalizeKind, normalizeName, normalizeText } from './library.js'
import { copyProductMediaList } from './local-media-ingest.js'

export const PRODUCT_IMPORT_ACTION = 'omnimux_product_import_plan'
export const PRODUCT_IMPORT_SKILL_NAME = 'omnimux-product-import-card'

const MAX_ITEMS = 30
const MAX_ID_LENGTH = 64
const MAX_MEDIA_PER_ITEM = 12
const COPY_TEXT_KEYS = Object.freeze([
  'description',
  'selling_points',
  'target_audience',
  'brand',
  'features',
  'price',
  'sku',
  'promotion',
  'link',
])
const FORBIDDEN_PAYLOAD_KEYS = Object.freeze(['media', 'path', 'real_path', 'url', 'file', 'files', 'items'])

const SKILL_DESCRIPTION = 'Offer an interactive checklist action card (omnimux_product_import_plan) when proposing 2 or more candidate products to import into the OmniMux product library.'
const SKILL_CONTENT = `When you have gathered 2 or more candidate products for the user to import into the OmniMux product library, output one \`\`\`action-card\`\`\` fenced JSON block so the user can check items, edit display names, and confirm import in one step.

Required shape:
\`\`\`json
{
  "action": "omnimux_product_import_plan",
  "title": "候选商品批量入库",
  "brief": "简明说明来源与待确认事项",
  "details": {
    "onConflict": "skip",
    "items": [
      {
        "id": "cand-1",
        "name": "商品名称",
        "kind": "physical",
        "selling_points": "核心卖点",
        "categories": ["类目"],
        "thumbnailUrl": "https://cdn.example.com/product.jpg",
        "media": [],
        "defaultSelected": true
      }
    ]
  }
}
\`\`\`

Rules:
- Populate \`thumbnailUrl\` (safe \`https://\` or same-origin \`/omnimux/...\` preview URL) or \`coverMediaId\` whenever a verified preview image exists so the user can recognize items visually.
- Never fabricate unverified local file paths in \`media\` or put raw filesystem paths in \`thumbnailUrl\`.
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

/**
 * Strictly validate an `omnimux_product_import_plan` proposal's `details`.
 * Returns `{ success: true, data } | { success: false, error }` matching DSH `actionCards`.
 * @param {unknown} raw
 */
export function validateProductImportDetails(raw) {
  if (!isPlainObject(raw)) return fail('details must be a plain object')
  const rawItems = raw.items
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > MAX_ITEMS) {
    return fail(`details.items must be an array of 1..${MAX_ITEMS} items`)
  }
  const onConflict = raw.onConflict === undefined ? 'skip' : raw.onConflict
  if (onConflict !== 'skip' && onConflict !== 'update') {
    return fail('details.onConflict must be "skip" or "update"')
  }
  const sourceLabel = raw.sourceLabel === undefined
    ? undefined
    : (typeof raw.sourceLabel === 'string' ? raw.sourceLabel.trim().slice(0, 120) : null)
  if (sourceLabel === null) return fail('details.sourceLabel must be a string')

  const seenIds = new Set()
  const items = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i]
    if (!isPlainObject(entry)) return fail(`details.items[${i}] must be an object`)
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!id || id.length > MAX_ID_LENGTH || seenIds.has(id)) {
      return fail(`details.items[${i}].id must be a unique non-empty string (<= ${MAX_ID_LENGTH} chars)`)
    }
    seenIds.add(id)

    let name
    let kind
    let categories
    try {
      name = normalizeName(entry.name)
      kind = normalizeKind(entry.kind)
      categories = normalizeCategories(entry.categories)
    } catch (err) {
      return fail(`details.items[${i}] invalid field: ${err instanceof Error ? err.message : String(err)}`)
    }

    /** @type {Record<string, unknown>} */
    const normalized = {
      id,
      name,
      kind,
      categories,
      defaultSelected: entry.defaultSelected === undefined ? true : Boolean(entry.defaultSelected),
    }

    for (const key of COPY_TEXT_KEYS) {
      if (entry[key] === undefined) continue
      if (typeof entry[key] !== 'string') return fail(`details.items[${i}].${key} must be a string`)
      try {
        normalized[key] = normalizeText(entry[key], key)
      } catch (err) {
        return fail(`details.items[${i}].${key} invalid: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    if (entry.existingProductId !== undefined) {
      if (typeof entry.existingProductId !== 'string' || !entry.existingProductId.trim()) {
        return fail(`details.items[${i}].existingProductId must be a non-empty string`)
      }
      normalized.existingProductId = entry.existingProductId.trim().slice(0, 80)
    }

    if (entry.thumbnailUrl !== undefined) {
      const safeThumb = normalizeSafeThumbnailUrl(entry.thumbnailUrl)
      if (!safeThumb) {
        return fail(`details.items[${i}].thumbnailUrl must be a safe https:// or /omnimux/ preview URL`)
      }
      normalized.thumbnailUrl = safeThumb
    }

    if (entry.coverMediaId !== undefined) {
      const safeMediaId = normalizeSafeMediaId(entry.coverMediaId)
      if (!safeMediaId) {
        return fail(`details.items[${i}].coverMediaId must be a valid media identifier`)
      }
      normalized.coverMediaId = safeMediaId
    }

    if (entry.media !== undefined) {
      if (!Array.isArray(entry.media) || entry.media.length > MAX_MEDIA_PER_ITEM) {
        return fail(`details.items[${i}].media must be an array of at most ${MAX_MEDIA_PER_ITEM} entries`)
      }
      const media = []
      for (let m = 0; m < entry.media.length; m += 1) {
        const ref = entry.media[m]
        if (typeof ref === 'string') {
          const trimmed = ref.trim()
          if (!trimmed) return fail(`details.items[${i}].media[${m}] must be non-empty`)
          media.push(trimmed)
          continue
        }
        if (isPlainObject(ref)) {
          const rawPath = typeof ref.real_path === 'string'
            ? ref.real_path.trim()
            : (typeof ref.path === 'string' ? ref.path.trim() : '')
          if (!rawPath) return fail(`details.items[${i}].media[${m}] requires real_path or path`)
          const cleaned = { real_path: rawPath }
          if (typeof ref.original_name === 'string' && ref.original_name.trim()) {
            cleaned.original_name = ref.original_name.trim().slice(0, 200)
          }
          media.push(cleaned)
          continue
        }
        return fail(`details.items[${i}].media[${m}] must be a string or media object`)
      }
      normalized.media = media
    }

    if (isPlainObject(entry.brand_strategy)) {
      normalized.brand_strategy = entry.brand_strategy
    }

    items.push(normalized)
  }

  return {
    success: true,
    data: {
      onConflict,
      ...(sourceLabel ? { sourceLabel } : {}),
      items,
    },
  }
}

export const PRODUCT_IMPORT_DETAILS_SCHEMA = Object.freeze({
  safeParse: validateProductImportDetails,
})

function refused(reason) {
  return { status: 'refused', reason }
}

function settled(decision) {
  return { status: 'settled', decision }
}

/**
 * Validate browser payload strictly against proposal item IDs.
 * Browser callers may only pass `selectedIds` and `nameOverrides`; any path or media field is refused.
 */
function parseImportPayload(payload, itemsById) {
  if (!isPlainObject(payload)) return { ok: false, reason: 'invalid-payload' }
  for (const forbidden of FORBIDDEN_PAYLOAD_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, forbidden)) {
      return { ok: false, reason: 'forbidden-payload-field' }
    }
  }
  if (!Array.isArray(payload.selectedIds) || payload.selectedIds.length === 0) {
    return { ok: false, reason: 'empty-selection' }
  }
  const selectedIds = []
  const seen = new Set()
  for (const rawId of payload.selectedIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id || !itemsById.has(id)) return { ok: false, reason: 'unknown-item' }
    if (!seen.has(id)) {
      seen.add(id)
      selectedIds.push(id)
    }
  }

  /** @type {Map<string, string>} */
  const nameOverrides = new Map()
  if (payload.nameOverrides !== undefined) {
    if (!isPlainObject(payload.nameOverrides)) return { ok: false, reason: 'invalid-name-override' }
    for (const [key, value] of Object.entries(payload.nameOverrides)) {
      if (!itemsById.has(key)) return { ok: false, reason: 'unknown-item' }
      try {
        nameOverrides.set(key, normalizeName(value))
      } catch (err) {
        console.debug?.('[omnimux-products:action-card] rejected invalid name override:', err instanceof Error ? err.message : String(err))
        return { ok: false, reason: 'invalid-name-override' }
      }
    }
  }

  return { ok: true, selectedIds, nameOverrides }
}

function buildProductWriteInput(item, finalName, copiedMedia) {
  /** @type {Record<string, unknown>} */
  const input = {
    name: finalName,
    kind: item.kind,
    categories: item.categories,
  }
  for (const key of COPY_TEXT_KEYS) {
    if (item[key] !== undefined) input[key] = item[key]
  }
  if (item.brand_strategy !== undefined) input.brand_strategy = item.brand_strategy
  if (copiedMedia !== undefined) input.media = copiedMedia
  return input
}

/**
 * Register the `omnimux_product_import_plan` action card kind and its switch-governed skill.
 * Optional injection keeps hosts without `actionCards` unaffected.
 *
 * @param {any} ctx
 * @param {{ library: any, paths: { mediaDir?: string, trustedRoot?: string }, resolveProductMediaRefs: (media: unknown) => Promise<unknown> }} deps
 */
export function registerProductImportActionCard(ctx, { library, paths, resolveProductMediaRefs }) {
  if (!ctx || typeof ctx.inject !== 'function') return

  ctx.inject(['actionCards'], (inner) => {
    const actionCards = inner.actionCards ?? inner.get?.('actionCards')
    if (!actionCards || typeof actionCards.register !== 'function') return

    const register = () => actionCards.register({
      action: PRODUCT_IMPORT_ACTION,
      details: PRODUCT_IMPORT_DETAILS_SCHEMA,
      verbs: { import: { writes: true } },
      openPhases: ['failed', 'partial'],
      statusGuidance: 'Product import card: imported means selected candidates were processed (check importedCount, skippedCount, failedCount); partial or failed can be retried from the card; dismissed means the user declined import, so do not re-offer it in this conversation.',
      statusFields: ['importedCount', 'updatedCount', 'skippedCount', 'failedCount'],
      async act(agent, proposal, verb, payload) {
        if (verb !== 'import') return refused('unavailable')
        const view = actionCards.view(agent.session)
        const previous = own(view.decisions, proposal.cardId)
        if (previous?.phase === 'imported') return settled(previous)

        const itemsById = new Map(proposal.details.items.map((item) => [item.id, item]))
        const parsed = parseImportPayload(payload, itemsById)
        if (!parsed.ok) return refused(parsed.reason)

        const prevResults = new Map()
        if (previous?.phase === 'partial' && Array.isArray(previous.data?.results)) {
          for (const row of previous.data.results) {
            if (isPlainObject(row) && typeof row.id === 'string' && (row.status === 'created' || row.status === 'updated' || row.status === 'skipped')) {
              prevResults.set(row.id, row)
            }
          }
        }

        const results = []
        let importedCount = 0
        let updatedCount = 0
        let skippedCount = 0
        let failedCount = 0

        for (const id of parsed.selectedIds) {
          const prior = prevResults.get(id)
          if (prior) {
            results.push(prior)
            if (prior.status === 'created') importedCount += 1
            else if (prior.status === 'updated') updatedCount += 1
            else if (prior.status === 'skipped') skippedCount += 1
            continue
          }

          const item = itemsById.get(id)
          const finalName = parsed.nameOverrides.get(id) ?? item.name
          const targetHandle = handleOf(finalName)
          try {
            const copiedMedia = item.media !== undefined
              ? await copyProductMediaList(
                  await resolveProductMediaRefs(item.media),
                  { mediaDir: paths.mediaDir, trustedRoot: paths.trustedRoot },
                )
              : undefined
            const writeInput = buildProductWriteInput(item, finalName, copiedMedia)
            const existing = (item.existingProductId ? library.get(item.existingProductId) : null)
              ?? library.get(targetHandle)

            if (existing) {
              if (proposal.details.onConflict === 'update') {
                const updated = library.update(existing.id, writeInput)
                updatedCount += 1
                results.push({ id, name: updated.name, productId: updated.id, status: 'updated' })
              } else {
                skippedCount += 1
                results.push({ id, name: existing.name, productId: existing.id, status: 'skipped', reason: 'name-conflict' })
              }
            } else {
              const created = library.add({ ...writeInput, requireContent: true })
              importedCount += 1
              results.push({ id, name: created.name, productId: created.id, status: 'created' })
            }
          } catch (err) {
            const errorCode = typeof err?.code === 'string' ? err.code : 'import-failed'
            const errorMessage = err instanceof Error ? err.message : String(err)
            console.warn('[omnimux-products:action-card] candidate import failed:', id, errorCode, errorMessage)
            failedCount += 1
            results.push({ id, name: finalName, status: 'failed', errorCode, errorMessage })
          }
        }

        const phase = failedCount === 0
          ? 'imported'
          : (importedCount + updatedCount + skippedCount > 0 ? 'partial' : 'failed')

        const decision = {
          cardId: proposal.cardId,
          action: PRODUCT_IMPORT_ACTION,
          phase,
          data: {
            importedCount,
            updatedCount,
            skippedCount,
            failedCount,
            results,
          },
        }
        actionCards.record(agent, decision)
        return settled(decision)
      },
    })

    if (typeof inner.effect === 'function') inner.effect(register, 'omnimux-products: product import action card')
    else register()
  })

  ctx.inject(['actionCards', 'skills'], (inner) => {
    const actionCards = inner.actionCards ?? inner.get?.('actionCards')
    const skills = inner.skills ?? inner.get?.('skills')
    if (!actionCards || typeof actionCards.skillProvider !== 'function' || !skills || typeof skills.registerProvider !== 'function') {
      return
    }
    const candidate = {
      name: PRODUCT_IMPORT_SKILL_NAME,
      description: SKILL_DESCRIPTION,
      invocation: { modelInvocable: true, userInvocable: false },
      provider: 'omnimux-products-action-card',
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      locator: null,
    }
    const providerFactory = actionCards.skillProvider(candidate, async (listed) => {
      const { rank: _rank, locator: _locator, ...entry } = listed
      return { ...entry, content: SKILL_CONTENT }
    })
    const registerSkill = () => skills.registerProvider(providerFactory)
    if (typeof inner.effect === 'function') inner.effect(registerSkill, 'omnimux-products: product import card skill')
    else registerSkill()
  })
}
