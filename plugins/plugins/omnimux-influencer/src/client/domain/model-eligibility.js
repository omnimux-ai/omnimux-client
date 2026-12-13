/**
 * Dynamic Hub model eligibility & capability resolution across all 5
 * omnimux-influencer roles. Derives everything solely from live `modelCatalog`
 * rows and `channelGroups` (no hardcoded model IDs or channel defaults).
 */

import { extractRoleMediaSlots, resolveSurfaceMediaContracts } from './media-contract.js'

export const INFLUENCER_ROLES = Object.freeze([
  'sheetImage',
  'motionVideo',
  'recreateImage',
  'motionPlanner',
  'recreatePlanner',
])

export const ROLE_MODALITY = Object.freeze({
  sheetImage: 'image',
  motionVideo: 'video',
  recreateImage: 'image',
  motionPlanner: 'text',
  recreatePlanner: 'text',
})

function isRowSelectable(row) {
  if (!row || typeof row !== 'object' || !row.id) return false
  if (row.selectable === false || row.visible === false) return false
  if (row.executionStatus && row.executionStatus !== 'ready') return false
  const groups = Array.isArray(row.channelGroups) ? row.channelGroups : []
  if (groups.length > 0 && !groups.some((g) => g && g.enabled !== false)) {
    return false
  }
  return true
}

function listEnabledGroups(row) {
  const groups = Array.isArray(row?.channelGroups) ? row.channelGroups : []
  return groups.filter((g) => g && g.enabled !== false)
}

function defaultGroupIdForRow(row) {
  const enabled = listEnabledGroups(row)
  if (!enabled.length) return ''
  return enabled.find((g) => g.default === true)?.id || enabled[0].id || ''
}

function pickValues(spec) {
  if (!spec || typeof spec !== 'object') return []
  if (typeof spec.fixed === 'string' || typeof spec.fixed === 'number') {
    return [spec.fixed]
  }
  if (Array.isArray(spec.values)) return [...spec.values]
  if (Array.isArray(spec.options)) {
    return spec.options.map((o) => (o && typeof o === 'object' ? (o.value ?? o.id) : o)).filter((v) => v !== undefined)
  }
  if (Array.isArray(spec.enum)) return [...spec.enum]
  return []
}

function unionParameterSpec(ops, rowParams, keyAliases) {
  const out = []
  let rangeMin
  let rangeMax
  const recordSpec = (spec) => {
    if (!spec || typeof spec !== 'object') return
    for (const val of pickValues(spec)) {
      if (!out.includes(val)) out.push(val)
    }
    const lo = spec.range?.min ?? spec.min ?? spec.minimum
    const hi = spec.range?.max ?? spec.max ?? spec.maximum
    if (typeof lo === 'number') rangeMin = rangeMin === undefined ? lo : Math.min(rangeMin, lo)
    if (typeof hi === 'number') rangeMax = rangeMax === undefined ? hi : Math.max(rangeMax, hi)
  }
  const collectFromObj = (obj) => {
    if (!obj || typeof obj !== 'object') return
    if (Array.isArray(obj)) {
      for (const spec of obj) {
        if (!spec || typeof spec !== 'object') continue
        const paramName = String(spec.name || spec.id || '').trim()
        if (keyAliases.includes(paramName)) recordSpec(spec)
      }
      return
    }
    for (const key of keyAliases) {
      recordSpec(obj[key])
    }
  }
  collectFromObj(rowParams)
  for (const op of ops || []) {
    collectFromObj(op?.parameters)
  }
  return { values: out, min: rangeMin, max: rangeMax }
}

/**
 * Extract concrete model/group constraints from catalog row + active channel group.
 */
export function resolveModelConstraints(row, groupId = '', role = '') {
  const empty = {
    operations: [],
    modalities: [],
    supportsImageRef: false,
    maxReferenceImages: 0,
    supportsReferenceVideo: false,
    mediaSlots: extractRoleMediaSlots(null, '', role),
    aspectRatios: [],
    resolutions: [],
    durations: [],
    durationMin: null,
    durationMax: null,
    supportsSound: false,
    groups: [],
    defaultGroup: '',
  }
  if (!row) return empty

  const enabledGroups = listEnabledGroups(row)
  const resolvedGroup = enabledGroups.find((g) => g.id === groupId || g.wireGroup === groupId) ||
    enabledGroups.find((g) => g.default === true) ||
    enabledGroups[0] ||
    null

  const hasGroupEffOps = Array.isArray(resolvedGroup?.effectiveOperations)
  const effEntries = hasGroupEffOps ? resolvedGroup.effectiveOperations : null
  const effOpObjects = effEntries ? effEntries.filter((e) => e && typeof e === 'object' && e.id) : []
  const effOpStringIds = effEntries ? effEntries.filter((e) => typeof e === 'string' && e.trim()) : []
  const rowOpsByString = Array.isArray(row.operations) && effOpStringIds.length > 0
    ? row.operations.filter((o) => o && effOpStringIds.includes(o.id))
    : []
  const groupOpIds = effEntries
    ? Array.from(new Set(effEntries.map((e) => (typeof e === 'string' ? e : e?.id)).filter(Boolean)))
    : null
  const ops = hasGroupEffOps
    ? [...effOpObjects, ...rowOpsByString]
    : (Array.isArray(row.operations) ? row.operations : [])

  const operations = groupOpIds ? [...groupOpIds] : Array.from(new Set(ops.map((o) => o.id).filter(Boolean)))
  const mediaSlots = extractRoleMediaSlots(row, groupId, role)

  const modalities = Array.isArray(row.inputCapability?.modalities)
    ? [...row.inputCapability.modalities]
    : []

  const groupParams = resolvedGroup?.constraints?.parameters || {}
  const arSpec = unionParameterSpec(ops, row.parameters, ['aspectRatio', 'aspect_ratio'])
  const resSpec = unionParameterSpec(ops, row.parameters, ['resolution'])
  const durSpec = unionParameterSpec(ops, row.parameters, ['duration', 'durationSec', 'duration_sec'])
  const soundSpec = unionParameterSpec(ops, row.parameters, ['sound', 'audio', 'withAudio', 'with_audio'])

  const groupFixedRes = groupParams.resolution ? pickValues(groupParams.resolution) : []
  const groupFixedAr = (groupParams.aspectRatio || groupParams.aspect_ratio)
    ? pickValues(groupParams.aspectRatio || groupParams.aspect_ratio)
    : []
  const groupFixedDur = (groupParams.duration || groupParams.durationSec || groupParams.duration_sec)
    ? pickValues(groupParams.duration || groupParams.durationSec || groupParams.duration_sec)
    : []
  const supportsSound = Boolean(
    soundSpec.values.length > 0 ||
    row.parameters?.sound ||
    row.parameters?.audio ||
    ops.some((o) => {
      if (o?.parameters?.sound || o?.parameters?.audio) return true
      return Array.isArray(o?.parameters) && o.parameters.some((p) => p && ['sound', 'audio', 'withAudio', 'with_audio'].includes(p.name || p.id))
    }),
  )

  return {
    operations,
    modalities,
    supportsImageRef: mediaSlots.image.supported,
    maxReferenceImages: mediaSlots.image.supported ? mediaSlots.image.max : 0,
    supportsReferenceVideo: mediaSlots.video.supported,
    mediaSlots,
    aspectRatios: groupFixedAr.length ? groupFixedAr : arSpec.values,
    resolutions: groupFixedRes.length ? groupFixedRes : resSpec.values,
    durations: groupFixedDur.length ? groupFixedDur : durSpec.values.map((d) => Number(d)).filter(Number.isFinite),
    durationMin: groupParams.duration?.range?.min ?? groupParams.duration?.min ?? durSpec.min ?? null,
    durationMax: groupParams.duration?.range?.max ?? groupParams.duration?.max ?? durSpec.max ?? null,
    supportsSound,
    groups: enabledGroups.map((g) => ({
      id: g.id,
      wireGroup: g.wireGroup || g.id,
      label: g.label || g.id,
      ...(g.badge ? { badge: g.badge } : {}),
      isDefault: g.default === true,
      pricing: g.pricing || null,
      constraints: g.constraints || null,
    })),
    defaultGroup: defaultGroupIdForRow(row),
  }
}

function summarizeRow(row, role = '') {
  const constraints = resolveModelConstraints(row, '', role)
  return {
    id: row.id,
    label: row.label || row.id,
    source: row.source || 'gateway',
    ...(row.brandId ? { brandId: row.brandId } : {}),
    ...(row.brandName ? { brandName: row.brandName } : {}),
    ...(row.badge ? { badge: row.badge } : {}),
    ...(row.subtitle ? { subtitle: row.subtitle } : {}),
    supportsVision: constraints.modalities.includes('image') || constraints.modalities.includes('video'),
    constraints,
  }
}

/**
 * Filter live Hub `modelCatalog` into eligible lists per influencer role.
 */
export function buildRoleCatalogView(catalog = {}) {
  const imageRows = (Array.isArray(catalog.image) ? catalog.image : []).filter(isRowSelectable)
  const videoRows = (Array.isArray(catalog.video) ? catalog.video : []).filter(isRowSelectable)
  const textRows = (Array.isArray(catalog.text) ? catalog.text : []).filter(isRowSelectable)

  const sheetImage = imageRows.map((r) => summarizeRow(r, 'sheetImage'))
  // Recreate character redraw prefers image models supporting image-to-image / references
  const recreateCapableImages = imageRows.filter((r) => {
    const c = resolveModelConstraints(r, '', 'recreateImage')
    return c.supportsImageRef || c.operations.some((op) => op !== 'text_to_image')
  })
  const recreateImage = (recreateCapableImages.length ? recreateCapableImages : imageRows)
    .map((r) => summarizeRow(r, 'recreateImage'))

  const motionVideo = videoRows.map((r) => summarizeRow(r, 'motionVideo'))

  const buildTextRoleList = (roleName) => [...textRows]
    .map((r) => summarizeRow(r, roleName))
    .sort((a, b) => Number(b.supportsVision) - Number(a.supportsVision))

  const motionPlanner = buildTextRoleList('motionPlanner')
  const recreatePlannerAll = buildTextRoleList('recreatePlanner')
  const multimodalText = recreatePlannerAll.filter((r) => r.supportsVision)
  const recreatePlanner = multimodalText.length ? multimodalText : recreatePlannerAll

  return {
    sheetImage,
    motionVideo,
    recreateImage,
    motionPlanner,
    recreatePlanner,
  }
}

export function pickDefaultForRole(role, eligibleList, catalog = {}) {
  const list = Array.isArray(eligibleList) ? eligibleList : []
  if (!list.length) return { model: '', group: '' }

  const defaults = catalog.defaults || {}
  const byOp = catalog.defaultsByOperation || {}
  const candidatesByRole = {
    sheetImage: [defaults.image, byOp.text_to_image],
    motionVideo: [defaults.video, byOp.text_to_video],
    recreateImage: [defaults.image, byOp.image_to_image, byOp.multi_reference, byOp.text_to_image],
    motionPlanner: [defaults.analysis, byOp.vision_chat, defaults.text, byOp.chat],
    recreatePlanner: [defaults.analysis, byOp.vision_chat, defaults.text, byOp.chat],
  }[role] || []

  for (const candidateId of candidatesByRole) {
    if (!candidateId) continue
    const found = list.find((m) => m.id === candidateId)
    if (found) {
      return {
        model: found.id,
        group: found.constraints.defaultGroup || '',
      }
    }
  }
  const first = list[0]
  return {
    model: first.id,
    group: first.constraints.defaultGroup || '',
  }
}

/**
 * Reconcile user-saved per-role config against live Hub catalog.
 * Preserves delisted status for explicit UI warning while supplying recommended fallback.
 */
export function resolveEffectiveRoleConfig(storedRoles = {}, catalog = {}) {
  const eligible = buildRoleCatalogView(catalog)
  const roles = {}
  const catalogImageMap = new Map((catalog.image || []).map((r) => [r.id, r]))
  const catalogVideoMap = new Map((catalog.video || []).map((r) => [r.id, r]))
  const catalogTextMap = new Map((catalog.text || []).map((r) => [r.id, r]))
  const bucketFor = (role) => (
    role === 'motionVideo' ? catalogVideoMap
      : (role === 'motionPlanner' || role === 'recreatePlanner') ? catalogTextMap
        : catalogImageMap
  )

  for (const role of INFLUENCER_ROLES) {
    const list = eligible[role]
    const recommended = pickDefaultForRole(role, list, catalog)
    const rawEntry = storedRoles?.[role]
    const configuredModel = typeof rawEntry?.model === 'string' ? rawEntry.model.trim() : ''
    const configuredGroup = typeof rawEntry?.group === 'string' ? rawEntry.group.trim() : ''

    if (!configuredModel) {
      const recRawRow = bucketFor(role).get(recommended.model)
      roles[role] = {
        role,
        status: recommended.model ? 'default' : 'unavailable',
        configuredModel: '',
        configuredGroup: '',
        effectiveModel: recommended.model,
        effectiveGroup: recommended.group,
        recommendedModel: recommended.model,
        recommendedGroup: recommended.group,
        constraints: resolveModelConstraints(recRawRow, recommended.group, role),
      }
      continue
    }

    const found = list.find((m) => m.id === configuredModel)
    if (!found) {
      const recRawRow = bucketFor(role).get(recommended.model)
      roles[role] = {
        role,
        status: 'delisted',
        configuredModel,
        configuredGroup,
        effectiveModel: recommended.model,
        effectiveGroup: recommended.group,
        recommendedModel: recommended.model,
        recommendedGroup: recommended.group,
        constraints: resolveModelConstraints(recRawRow, recommended.group, role),
      }
      continue
    }

    const rawRow = bucketFor(role).get(found.id)
    const validGroups = found.constraints.groups
    let effectiveGroup = found.constraints.defaultGroup || ''
    let status = 'selected'
    if (configuredGroup) {
      const matchedGroup = validGroups.find((g) => g.id === configuredGroup || g.wireGroup === configuredGroup)
      if (matchedGroup) {
        effectiveGroup = matchedGroup.wireGroup || matchedGroup.id
      } else if (validGroups.length > 0) {
        status = 'group_unavailable'
      }
    }

    roles[role] = {
      role,
      status,
      configuredModel,
      configuredGroup,
      effectiveModel: found.id,
      effectiveGroup,
      recommendedModel: recommended.model,
      recommendedGroup: recommended.group,
      constraints: resolveModelConstraints(rawRow, effectiveGroup, role),
    }
  }

  return { roles, eligible, mediaContracts: resolveSurfaceMediaContracts(roles) }
}

/**
 * Clamp requested motion parameters against the resolved video model & group constraints
 * so Hub SubmitGuard never receives an out-of-range value.
 */
export function clampMotionParams(requested = {}, constraints = {}) {
  const adjustments = []
  let aspectRatio = String(requested.aspectRatio || '9:16').trim() || '9:16'
  let resolution = String(requested.resolution || '720p').trim() || '720p'
  const rawDuration = requested.durationSec === undefined || requested.durationSec === null || requested.durationSec === ''
    ? 5
    : Number(requested.durationSec)
  // Preserve -1 ("auto duration") until checked against the selected model's allowed durations
  let durationSec = Number.isFinite(rawDuration) && (rawDuration > 0 || rawDuration === -1) ? rawDuration : 5
  let sound = typeof requested.sound === 'boolean' ? requested.sound : false

  const ars = Array.isArray(constraints.aspectRatios) ? constraints.aspectRatios.map(String) : []
  if (ars.length > 0 && !ars.includes(aspectRatio)) {
    const next = ars.includes('9:16') ? '9:16' : ars[0]
    adjustments.push({ field: 'aspectRatio', from: aspectRatio, to: next })
    aspectRatio = next
  }

  const ress = Array.isArray(constraints.resolutions) ? constraints.resolutions.map(String) : []
  if (ress.length > 0 && !ress.includes(resolution)) {
    const next = ress.includes('720p') ? '720p' : ress[0]
    adjustments.push({ field: 'resolution', from: resolution, to: next })
    resolution = next
  }

  const durs = Array.isArray(constraints.durations) ? constraints.durations.map(Number).filter(Number.isFinite) : []
  if (durs.length > 0) {
    if (!durs.includes(durationSec)) {
      const positiveDurs = durs.filter((d) => d > 0)
      const pool = positiveDurs.length > 0 ? positiveDurs : durs
      const targetRef = durationSec === -1 ? 5 : durationSec
      const sorted = [...pool].sort((a, b) => Math.abs(a - targetRef) - Math.abs(b - targetRef))
      adjustments.push({ field: 'durationSec', from: durationSec, to: sorted[0] })
      durationSec = sorted[0]
    }
  } else {
    if (durationSec === -1) {
      const next = typeof constraints.durationMin === 'number' && constraints.durationMin > 0
        ? constraints.durationMin
        : 5
      adjustments.push({ field: 'durationSec', from: -1, to: next })
      durationSec = next
    }
    if (typeof constraints.durationMin === 'number' && durationSec < constraints.durationMin) {
      adjustments.push({ field: 'durationSec', from: durationSec, to: constraints.durationMin })
      durationSec = constraints.durationMin
    }
    if (typeof constraints.durationMax === 'number' && durationSec > constraints.durationMax) {
      adjustments.push({ field: 'durationSec', from: durationSec, to: constraints.durationMax })
      durationSec = constraints.durationMax
    }
  }

  if (constraints.supportsSound === false && sound) {
    adjustments.push({ field: 'sound', from: true, to: false })
    sound = false
  }

  return {
    params: { aspectRatio, resolution, durationSec, sound },
    adjustments,
  }
}
