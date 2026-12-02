/**
 * Dynamic Hub model eligibility & capability resolution across all 5
 * omnimux-influencer roles. Derives everything solely from live `modelCatalog`
 * rows and `channelGroups` (no hardcoded model IDs or channel defaults).
 */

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
  const collectFromObj = (obj) => {
    if (!obj || typeof obj !== 'object') return
    for (const key of keyAliases) {
      const spec = obj[key]
      if (!spec || typeof spec !== 'object') continue
      for (const val of pickValues(spec)) {
        if (!out.includes(val)) out.push(val)
      }
      if (typeof spec.min === 'number') rangeMin = rangeMin === undefined ? spec.min : Math.min(rangeMin, spec.min)
      if (typeof spec.max === 'number') rangeMax = rangeMax === undefined ? spec.max : Math.max(rangeMax, spec.max)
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
export function resolveModelConstraints(row, groupId = '') {
  const empty = {
    operations: [],
    modalities: [],
    supportsImageRef: false,
    maxReferenceImages: 0,
    supportsReferenceVideo: false,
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

  const groupOpIds = Array.isArray(resolvedGroup?.effectiveOperations)
    ? resolvedGroup.effectiveOperations
    : null
  const ops = Array.isArray(row.operations)
    ? (groupOpIds ? row.operations.filter((o) => groupOpIds.includes(o.id)) : row.operations)
    : []

  const operations = groupOpIds ? [...groupOpIds] : ops.map((o) => o.id).filter(Boolean)

  let maxRefImg = row.inputCapability?.referenceImages?.max
  let hasImageInput = (maxRefImg === null || (typeof maxRefImg === 'number' && maxRefImg > 0))
  let hasVideoInput = Boolean(
    row.inputCapability?.referenceVideos &&
    (row.inputCapability.referenceVideos.max === null || row.inputCapability.referenceVideos.max > 0),
  )

  for (const op of ops) {
    for (const slot of op.inputs || []) {
      if (slot?.type === 'image') {
        hasImageInput = true
        if (slot.max === null) maxRefImg = null
        else if (typeof slot.max === 'number') {
          maxRefImg = maxRefImg === null ? null : Math.max(Number(maxRefImg || 0), slot.max)
        }
      }
      if (slot?.type === 'video' && (slot.max === null || (typeof slot.max === 'number' ? slot.max > 0 : true))) {
        hasVideoInput = true
      }
    }
  }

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
    ops.some((o) => o?.parameters?.sound || o?.parameters?.audio),
  )

  return {
    operations,
    modalities,
    supportsImageRef: hasImageInput,
    maxReferenceImages: maxRefImg === undefined ? (hasImageInput ? 4 : 0) : maxRefImg,
    supportsReferenceVideo: hasVideoInput,
    aspectRatios: groupFixedAr.length ? groupFixedAr : arSpec.values,
    resolutions: groupFixedRes.length ? groupFixedRes : resSpec.values,
    durations: groupFixedDur.length ? groupFixedDur : durSpec.values.map((d) => Number(d)).filter(Number.isFinite),
    durationMin: groupParams.duration?.min ?? durSpec.min ?? null,
    durationMax: groupParams.duration?.max ?? durSpec.max ?? null,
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

function summarizeRow(row) {
  const constraints = resolveModelConstraints(row, '')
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

  const sheetImage = imageRows.map(summarizeRow)
  // Recreate character redraw prefers image models supporting image-to-image / references
  const recreateCapableImages = imageRows.filter((r) => {
    const c = resolveModelConstraints(r)
    return c.supportsImageRef || c.operations.some((op) => op !== 'text_to_image')
  })
  const recreateImage = (recreateCapableImages.length ? recreateCapableImages : imageRows).map(summarizeRow)

  const motionVideo = videoRows.map(summarizeRow)

  const sortedText = [...textRows]
    .map(summarizeRow)
    .sort((a, b) => Number(b.supportsVision) - Number(a.supportsVision))
  const multimodalText = sortedText.filter((r) => r.supportsVision)

  const motionPlanner = sortedText
  const recreatePlanner = multimodalText.length ? multimodalText : sortedText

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
    sheetImage: [byOp.text_to_image, defaults.image],
    motionVideo: [byOp.text_to_video, defaults.video],
    recreateImage: [byOp.image_to_image, byOp.multi_reference, byOp.text_to_image, defaults.image],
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
        constraints: resolveModelConstraints(recRawRow, recommended.group),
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
        constraints: resolveModelConstraints(recRawRow, recommended.group),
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
      constraints: resolveModelConstraints(rawRow, effectiveGroup),
    }
  }

  return { roles, eligible }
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
