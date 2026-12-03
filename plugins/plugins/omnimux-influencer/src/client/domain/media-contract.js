/**
 * Dynamic Hub media-slot contract solver and validator for omnimux-influencer.
 *
 * Derives allowed reference image/video counts, MIME formats, byte size limits,
 * and video duration bounds solely from Hub `modelCatalog` contracts (`operations[].inputs[]`
 * and `channelGroups[].effectiveOperations`), intersected with Hub runtime probe
 * capabilities, and composes multi-role intersections (e.g. recreate pipeline).
 */

export const BYTES_PER_MB = 1024 * 1024
export const BROWSER_BASE64_UPLOAD_MAX_MB = 100
export const BROWSER_BASE64_UPLOAD_MAX_BYTES = BROWSER_BASE64_UPLOAD_MAX_MB * BYTES_PER_MB
export const DEFAULT_UNBOUNDED_TRANSPORT_MAX_MB = 512

// Aligned with omnimux/src/text/image.js & omnimux/src/media/asset-probe.js
export const PROBE_SUPPORTED_IMAGE_MIMES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
])

// Aligned with omnimux/src/text/video.js & omnimux/src/media/asset-probe.js
export const PROBE_SUPPORTED_VIDEO_MIMES = Object.freeze([
  'video/mp4',
  'video/quicktime',
  'video/webm',
])

const MIME_ALIAS_MAP = Object.freeze({
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/tif': 'image/tiff',
  'video/mov': 'video/quicktime',
  'video/x-quicktime': 'video/quicktime',
  'video/m4v': 'video/mp4',
})

const EXTENSIONS_BY_MIME = Object.freeze({
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/bmp': ['bmp'],
  'image/tiff': ['tif', 'tiff'],
  'image/heic': ['heic'],
  'image/heif': ['heif'],
  'video/mp4': ['mp4'],
  'video/quicktime': ['mov'],
  'video/webm': ['webm'],
})

const EXT_TO_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  webm: 'video/webm',
})

const DISPLAY_LABEL_BY_MIME = Object.freeze({
  'image/png': 'PNG',
  'image/jpeg': 'JPG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
  'image/bmp': 'BMP',
  'image/tiff': 'TIFF',
  'image/heic': 'HEIC',
  'image/heif': 'HEIF',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WebM',
})

export function normalizeMime(mime) {
  const clean = String(mime || '').split(';')[0].trim().toLowerCase()
  if (!clean) return ''
  return MIME_ALIAS_MAP[clean] || clean
}

export function mimeFromExtension(extOrPath) {
  const clean = String(extOrPath || '').split(/[?#]/)[0].trim().toLowerCase()
  if (!clean) return ''
  const match = clean.match(/\.([a-z0-9]+)$/)
  const ext = match ? match[1] : clean.replace(/^\./, '')
  return EXT_TO_MIME[ext] || ''
}

export function probeMimesForKind(kind) {
  return kind === 'video' ? PROBE_SUPPORTED_VIDEO_MIMES : PROBE_SUPPORTED_IMAGE_MIMES
}

export function normalizeAllowedMimes(rawMimes, kind) {
  const probe = probeMimesForKind(kind)
  const probeSet = new Set(probe)
  const list = Array.isArray(rawMimes) ? rawMimes : []
  const normalized = list.map(normalizeMime).filter(Boolean)
  if (!normalized.length) {
    // Omitted/empty allowedMimes in catalog means the model did not narrow beyond Hub probe limits.
    return { allowedMimes: [...probe], rejectedMimes: [] }
  }
  const allowedMimes = []
  const rejectedMimes = []
  const seen = new Set()
  for (const m of normalized) {
    if (seen.has(m)) continue
    seen.add(m)
    if (probeSet.has(m)) allowedMimes.push(m)
    else rejectedMimes.push(m)
  }
  return { allowedMimes, rejectedMimes }
}

export function extensionsForMimes(mimes = []) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(mimes) ? mimes : []) {
    const nm = normalizeMime(raw)
    const exts = EXTENSIONS_BY_MIME[nm] || []
    for (const ext of exts) {
      if (seen.has(ext)) continue
      seen.add(ext)
      out.push(ext)
    }
  }
  return out
}

export function acceptStringForMimes(mimes = [], { includeExtensions = true } = {}) {
  const parts = []
  const seen = new Set()
  for (const raw of Array.isArray(mimes) ? mimes : []) {
    const nm = normalizeMime(raw)
    if (nm && !seen.has(nm)) {
      seen.add(nm)
      parts.push(nm)
    }
    if (includeExtensions && nm) {
      for (const ext of EXTENSIONS_BY_MIME[nm] || []) {
        const dotExt = `.${ext}`
        if (!seen.has(dotExt)) {
          seen.add(dotExt)
          parts.push(dotExt)
        }
      }
    }
  }
  return parts.join(',')
}

export function formatMimesLabel(mimes = []) {
  const labels = []
  const seen = new Set()
  for (const raw of Array.isArray(mimes) ? mimes : []) {
    const nm = normalizeMime(raw)
    const lbl = DISPLAY_LABEL_BY_MIME[nm] || (nm ? nm.split('/').pop().toUpperCase() : '')
    if (lbl && !seen.has(lbl)) {
      seen.add(lbl)
      labels.push(lbl)
    }
  }
  return labels.join(' / ')
}

function buildUnsupportedSlot(kind, reason = 'unsupported') {
  return {
    kind,
    supported: false,
    min: 0,
    max: 0,
    modelMax: 0,
    allowedMimes: [],
    extensions: [],
    accept: '',
    maxSizeMb: null,
    maxSizeBytes: null,
    maxSizeExclusive: false,
    browserBase64MaxBytes: BROWSER_BASE64_UPLOAD_MAX_BYTES,
    minDurationSeconds: null,
    maxDurationSeconds: null,
    totalMinDurationSeconds: null,
    totalMaxDurationSeconds: null,
    unsupportedReason: reason,
  }
}

function finalizeSlotContract(kind, raw = {}) {
  if (!raw || raw.supported === false) {
    return buildUnsupportedSlot(kind, raw?.unsupportedReason || 'unsupported')
  }
  const sourceMimes = Array.isArray(raw.allowedMimes) ? raw.allowedMimes : raw.mimes
  const hasExplicitEmptyIntersection = Array.isArray(raw.allowedMimes) && raw.allowedMimes.length === 0 && raw.explicitEmpty === true
  const { allowedMimes } = hasExplicitEmptyIntersection
    ? { allowedMimes: [] }
    : normalizeAllowedMimes(sourceMimes, kind)

  if (!allowedMimes.length) {
    return buildUnsupportedSlot(kind, raw.unsupportedReason || 'no_probe_supported_mime')
  }

  const rawMax = raw.max
  const max = rawMax === null || rawMax === undefined
    ? null
    : (Number.isFinite(Number(rawMax)) ? Math.max(0, Math.floor(Number(rawMax))) : null)

  if (max === 0) {
    return buildUnsupportedSlot(kind, raw.unsupportedReason || 'max_zero')
  }

  const rawModelMax = raw.modelMax !== undefined ? raw.modelMax : max
  const modelMax = rawModelMax === null || rawModelMax === undefined
    ? null
    : (Number.isFinite(Number(rawModelMax)) ? Math.max(0, Math.floor(Number(rawModelMax))) : max)

  const rawMin = Number.isFinite(Number(raw.min)) ? Math.max(0, Math.floor(Number(raw.min))) : 0
  const min = max != null ? Math.min(rawMin, max) : rawMin

  const maxSizeMb = Number.isFinite(Number(raw.maxSizeMb)) && Number(raw.maxSizeMb) > 0
    ? Number(raw.maxSizeMb)
    : null
  const maxSizeBytes = maxSizeMb != null ? Math.round(maxSizeMb * BYTES_PER_MB) : null
  const browserBase64MaxBytes = maxSizeBytes != null
    ? Math.min(maxSizeBytes, BROWSER_BASE64_UPLOAD_MAX_BYTES)
    : BROWSER_BASE64_UPLOAD_MAX_BYTES

  const pickFiniteOrNull = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null)

  return {
    kind,
    supported: true,
    min,
    max,
    modelMax,
    allowedMimes,
    extensions: extensionsForMimes(allowedMimes),
    accept: acceptStringForMimes(allowedMimes),
    maxSizeMb,
    maxSizeBytes,
    maxSizeExclusive: maxSizeBytes != null ? Boolean(raw.maxSizeExclusive) : false,
    browserBase64MaxBytes,
    minDurationSeconds: pickFiniteOrNull(raw.minDurationSeconds),
    maxDurationSeconds: pickFiniteOrNull(raw.maxDurationSeconds),
    totalMinDurationSeconds: pickFiniteOrNull(raw.totalMinDurationSeconds),
    totalMaxDurationSeconds: pickFiniteOrNull(raw.totalMaxDurationSeconds),
    unsupportedReason: null,
  }
}

function findActiveGroup(row, groupId) {
  const groups = Array.isArray(row?.channelGroups) ? row.channelGroups : []
  const enabled = groups.filter((g) => g && g.enabled !== false)
  if (!enabled.length) return null
  if (groupId) {
    const exact = enabled.find((g) => g.id === groupId || g.wireGroup === groupId)
    if (exact) return exact
  }
  return enabled.find((g) => g.default === true) || enabled[0] || null
}

function pickInputSlotFromOp(op, kind, preferredRoles) {
  const inputs = Array.isArray(op?.inputs) ? op.inputs : []
  const matches = inputs.filter((inp) => inp && inp.type === kind)
  if (!matches.length) return null
  for (const pr of preferredRoles) {
    const exact = matches.find((inp) => !inp.role || inp.role === pr)
    if (exact) return exact
  }
  return matches[0]
}

function mergeVariantSlots(kind, slots) {
  if (!slots || slots.length === 0) return null
  if (slots.length === 1) return slots[0]

  const mins = slots.map((s) => Number(s.min)).filter(Number.isFinite).map((n) => Math.max(0, Math.floor(n)))
  const rawMaxes = slots.map((s) => (s.max === undefined ? null : s.max))
  const hasUnboundedMax = rawMaxes.some((m) => m === null)
  const finiteMaxes = rawMaxes.filter((m) => m !== null && Number.isFinite(Number(m))).map((m) => Math.max(0, Math.floor(Number(m))))
  const mergedMax = hasUnboundedMax ? null : (finiteMaxes.length > 0 ? Math.max(...finiteMaxes) : null)

  const mimeLists = slots.map((s) => s.allowedMimes ?? s.allowedMimeTypes).filter((arr) => Array.isArray(arr) && arr.length > 0)
  const mergedMimes = mimeLists.length === slots.length
    ? Array.from(new Set(mimeLists.flat()))
    : undefined

  let mergedMaxSizeMb = null
  let mergedMaxSizeExclusive = false
  if (!slots.some((s) => s.maxSizeMb == null)) {
    const withSizes = slots.filter((s) => Number.isFinite(Number(s.maxSizeMb)) && Number(s.maxSizeMb) > 0)
    if (withSizes.length > 0) {
      mergedMaxSizeMb = Math.max(...withSizes.map((s) => Number(s.maxSizeMb)))
      const atMax = withSizes.filter((s) => Number(s.maxSizeMb) === mergedMaxSizeMb)
      mergedMaxSizeExclusive = atMax.every((s) => Boolean(s.maxSizeExclusive))
    }
  }

  const pickLooseMin = (values) => {
    if (values.some((v) => v == null)) return null
    const nums = values.map(Number).filter(Number.isFinite)
    return nums.length > 0 ? Math.min(...nums) : null
  }
  const pickLooseMax = (values) => {
    if (values.some((v) => v == null)) return null
    const nums = values.map(Number).filter(Number.isFinite)
    return nums.length > 0 ? Math.max(...nums) : null
  }

  return {
    type: kind,
    min: mins.length > 0 ? Math.min(...mins) : 0,
    max: mergedMax,
    ...(mergedMimes ? { allowedMimes: mergedMimes } : {}),
    maxSizeMb: mergedMaxSizeMb,
    maxSizeExclusive: mergedMaxSizeExclusive,
    minDurationSeconds: pickLooseMin(slots.map((s) => s.minDurationSec ?? s.minDurationSeconds ?? s.duration?.min ?? null)),
    maxDurationSeconds: pickLooseMax(slots.map((s) => s.maxDurationSec ?? s.maxDurationSeconds ?? s.duration?.max ?? null)),
    totalMinDurationSeconds: pickLooseMin(slots.map((s) => s.totalMinDurationSec ?? s.totalMinDurationSeconds ?? null)),
    totalMaxDurationSeconds: pickLooseMax(slots.map((s) => s.totalMaxDurationSec ?? s.totalMaxDurationSeconds ?? null)),
  }
}

function selectRoleOperationForMedia(ops, role, kind) {
  const opPreferences = role === 'motionVideo'
    ? (kind === 'image'
        ? ['video_multi_ref', 'video_reference', 'first_last_frame', 'first_frame']
        : ['video_multi_ref', 'video_reference', 'video_edit', 'video_extend'])
    : (role === 'motionPlanner' || role === 'recreatePlanner'
        ? ['vision_chat', 'chat']
        : ['image_to_image', 'multi_reference'])

  const rolePreferences = kind === 'image'
    ? ['reference', 'first_frame', 'last_frame']
    : ['reference', 'source']

  for (const opId of opPreferences) {
    const matchingOps = ops.filter((o) => o && o.id === opId)
    if (matchingOps.length === 0) continue
    const slots = matchingOps.map((op) => pickInputSlotFromOp(op, kind, rolePreferences)).filter(Boolean)
    if (slots.length > 0) return { op: matchingOps[0], ops: matchingOps, slot: mergeVariantSlots(kind, slots) }
  }

  const seenOpIds = new Set()
  for (const op of ops) {
    if (!op) continue
    // Exclude audio/digital-human specialized ops from image/video multi-reference probing when unrelated
    if (role === 'motionVideo' && op.id === 'digital_human') continue
    if (op.id && seenOpIds.has(op.id)) continue
    if (op.id) seenOpIds.add(op.id)
    const matchingOps = op.id ? ops.filter((o) => o && o.id === op.id) : [op]
    const slots = matchingOps.map((entry) => pickInputSlotFromOp(entry, kind, rolePreferences)).filter(Boolean)
    if (slots.length > 0) return { op: matchingOps[0], ops: matchingOps, slot: mergeVariantSlots(kind, slots) }
  }
  return null
}

function extractMinAcrossVideoOps(ops, kind, selectedSlot) {
  let min = Number.isFinite(Number(selectedSlot?.min)) ? Math.max(0, Math.floor(Number(selectedSlot.min))) : 0
  if (kind === 'image' && min > 1) {
    const singleOp = ops.find((o) => o && (o.id === 'first_frame' || o.id === 'image_to_video'))
    const singleSlot = singleOp ? pickInputSlotFromOp(singleOp, 'image', ['first_frame', 'reference']) : null
    if (singleSlot && Number.isFinite(Number(singleSlot.min))) {
      min = Math.min(min, Math.max(0, Math.floor(Number(singleSlot.min))))
    }
  }
  return min
}

function extractFromLegacyInputCapability(row, kind) {
  const cap = row?.inputCapability || {}
  const modalities = Array.isArray(cap.modalities) ? cap.modalities : []
  if (kind === 'image') {
    const ref = cap.referenceImages
    const max = ref?.max
    if (max === 0) return buildUnsupportedSlot('image', 'model_no_image_input')
    if (max === undefined && !modalities.includes('image')) {
      return buildUnsupportedSlot('image', 'model_no_image_input')
    }
    return finalizeSlotContract('image', {
      supported: true,
      min: ref?.min ?? 0,
      max: max === undefined ? null : max,
      mimes: ref?.allowedMimeTypes,
      maxSizeMb: ref?.maxSizeMb ?? null,
    })
  }
  const ref = cap.referenceVideos
  const max = ref?.max
  if (!ref && !modalities.includes('video')) {
    return buildUnsupportedSlot('video', 'model_no_video_input')
  }
  if (max === 0) return buildUnsupportedSlot('video', 'model_no_video_input')
  return finalizeSlotContract('video', {
    supported: true,
    min: ref?.min ?? 0,
    max: max === undefined ? null : max,
    mimes: ref?.allowedMimeTypes,
    maxSizeMb: ref?.maxSizeMb ?? null,
    maxSizeExclusive: Boolean(ref?.maxSizeExclusive),
    minDurationSeconds: ref?.minDurationSec ?? ref?.minDurationSeconds ?? null,
    maxDurationSeconds: ref?.maxDurationSec ?? ref?.maxDurationSeconds ?? null,
    totalMinDurationSeconds: ref?.totalMinDurationSec ?? ref?.totalMinDurationSeconds ?? null,
    totalMaxDurationSeconds: ref?.totalMaxDurationSec ?? ref?.totalMaxDurationSeconds ?? null,
  })
}

/**
 * Extract raw media slot contracts (`image` and `video`) for a single Hub model row + active group.
 */
export function extractRoleMediaSlots(rawRow, effectiveGroup = '', role = '') {
  if (!rawRow || typeof rawRow !== 'object') {
    return {
      image: buildUnsupportedSlot('image', 'model_unavailable'),
      video: buildUnsupportedSlot('video', 'model_unavailable'),
    }
  }

  const groupObj = findActiveGroup(rawRow, effectiveGroup)
  const rawOps = Array.isArray(rawRow.operations) ? rawRow.operations : []
  let ops = rawOps
  const hasGroupOpOverride = Array.isArray(groupObj?.effectiveOperations)
  if (hasGroupOpOverride) {
    const effOps = groupObj.effectiveOperations
    const effOpObjects = effOps.filter((entry) => entry && typeof entry === 'object' && entry.id)
    const effOpStringIds = new Set(effOps.filter((entry) => typeof entry === 'string' && entry.trim()))
    if (effOpObjects.length === 0 && effOpStringIds.size > 0) {
      ops = rawOps.filter((o) => o && effOpStringIds.has(o.id))
    } else if (effOpObjects.length > 0 && effOpStringIds.size > 0) {
      ops = [...effOpObjects, ...rawOps.filter((o) => o && effOpStringIds.has(o.id))]
    } else {
      ops = effOps
    }
    if (ops.length === 0) {
      return {
        image: buildUnsupportedSlot('image', 'group_no_operations'),
        video: buildUnsupportedSlot('video', 'group_no_operations'),
      }
    }
  }

  const hasExplicitOpInputs = rawOps.some((op) => Array.isArray(op?.inputs)) || ops.some((op) => Array.isArray(op?.inputs))
  if (!hasExplicitOpInputs) {
    return {
      image: extractFromLegacyInputCapability(rawRow, 'image'),
      video: extractFromLegacyInputCapability(rawRow, 'video'),
    }
  }

  const extractKind = (kind) => {
    const found = selectRoleOperationForMedia(ops, role, kind)
    if (!found) {
      return buildUnsupportedSlot(kind, kind === 'image' ? 'model_no_image_input' : 'model_no_video_input')
    }
    const { slot } = found
    const min = role === 'motionVideo' ? extractMinAcrossVideoOps(ops, kind, slot) : (slot.min ?? 0)
    return finalizeSlotContract(kind, {
      supported: true,
      min,
      max: slot.max === undefined ? null : slot.max,
      mimes: slot.allowedMimes ?? slot.allowedMimeTypes,
      maxSizeMb: slot.maxSizeMb ?? null,
      maxSizeExclusive: Boolean(slot.maxSizeExclusive),
      minDurationSeconds: slot.minDurationSec ?? slot.minDurationSeconds ?? slot.duration?.min ?? null,
      maxDurationSeconds: slot.maxDurationSec ?? slot.maxDurationSeconds ?? slot.duration?.max ?? null,
      totalMinDurationSeconds: slot.totalMinDurationSec ?? slot.totalMinDurationSeconds ?? null,
      totalMaxDurationSeconds: slot.totalMaxDurationSec ?? slot.totalMaxDurationSeconds ?? null,
    })
  }

  return {
    image: extractKind('image'),
    video: extractKind('video'),
  }
}

/**
 * Intersect two resolved slot contracts for multi-role pipelines (strict intersection).
 */
export function intersectSlotContracts(slotA, slotB, kind, { intersectMax = true, capMax = null } = {}) {
  if (!slotA || slotA.supported === false) {
    return buildUnsupportedSlot(kind, slotA?.unsupportedReason || 'unsupported')
  }
  if (!slotB || slotB.supported === false) {
    return buildUnsupportedSlot(kind, slotB?.unsupportedReason || 'downstream_unsupported')
  }

  const aNorm = finalizeSlotContract(kind, slotA)
  const bNorm = finalizeSlotContract(kind, slotB)
  if (!aNorm.supported) return aNorm
  if (!bNorm.supported) return bNorm

  const bSet = new Set(bNorm.allowedMimes)
  const intersectedMimes = aNorm.allowedMimes.filter((m) => bSet.has(m))
  if (!intersectedMimes.length) {
    return finalizeSlotContract(kind, {
      supported: true,
      allowedMimes: [],
      explicitEmpty: true,
      unsupportedReason: 'no_common_format',
    })
  }

  const maxCandidates = [aNorm.modelMax, intersectMax ? bNorm.modelMax : null]
    .filter((n) => typeof n === 'number' && Number.isFinite(n))
  const modelMax = maxCandidates.length ? Math.min(...maxCandidates) : null
  const finalMax = capMax != null
    ? (modelMax != null ? Math.min(modelMax, capMax) : capMax)
    : modelMax

  const minCandidates = [aNorm.min, intersectMax ? bNorm.min : 0]
    .filter((n) => typeof n === 'number' && Number.isFinite(n))
  const min = minCandidates.length ? Math.max(...minCandidates) : 0

  const sizeCandidates = [aNorm.maxSizeMb, bNorm.maxSizeMb]
    .filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
  const maxSizeMb = sizeCandidates.length ? Math.min(...sizeCandidates) : null
  const maxSizeExclusive = maxSizeMb == null
    ? false
    : ((aNorm.maxSizeMb === maxSizeMb && Boolean(aNorm.maxSizeExclusive)) ||
      (bNorm.maxSizeMb === maxSizeMb && Boolean(bNorm.maxSizeExclusive)))

  const pickTighterMax = (x, y) => {
    const vals = [x, y].filter((v) => typeof v === 'number' && Number.isFinite(v))
    return vals.length ? Math.min(...vals) : null
  }
  const pickTighterMin = (x, y) => {
    const vals = [x, y].filter((v) => typeof v === 'number' && Number.isFinite(v))
    return vals.length ? Math.max(...vals) : null
  }

  return finalizeSlotContract(kind, {
    supported: true,
    min,
    max: finalMax,
    modelMax,
    allowedMimes: intersectedMimes,
    maxSizeMb,
    maxSizeExclusive,
    minDurationSeconds: pickTighterMin(aNorm.minDurationSeconds, bNorm.minDurationSeconds),
    maxDurationSeconds: pickTighterMax(aNorm.maxDurationSeconds, bNorm.maxDurationSeconds),
    totalMinDurationSeconds: pickTighterMin(aNorm.totalMinDurationSeconds, bNorm.totalMinDurationSeconds),
    totalMaxDurationSeconds: pickTighterMax(aNorm.totalMaxDurationSeconds, bNorm.totalMaxDurationSeconds),
  })
}

function synthesizeLegacyConstraintSlot(roleObj, roleName, kind) {
  const c = roleObj?.constraints
  if (!c || typeof c !== 'object') return buildUnsupportedSlot(kind, 'role_unconfigured')
  const modalities = Array.isArray(c.modalities) ? c.modalities : []
  const ops = Array.isArray(c.operations) ? c.operations : []
  if (kind === 'image') {
    const inferred = Boolean(
      c.supportsImageRef === true
      || (typeof c.maxReferenceImages === 'number' && c.maxReferenceImages > 0)
      || ops.some((op) => op && op !== 'text_to_image' && op !== 'text_to_video' && op !== 'chat')
      || modalities.includes('image'),
    )
    if (!inferred) return buildUnsupportedSlot('image', 'model_no_image_input')
    return finalizeSlotContract('image', {
      supported: true,
      max: c.maxReferenceImages !== undefined ? c.maxReferenceImages : null,
      mimes: PROBE_SUPPORTED_IMAGE_MIMES,
    })
  }
  const hasVideo = roleName === 'motionVideo' || roleName === 'motionPlanner' || roleName === 'recreatePlanner'
    ? Boolean(c.supportsReferenceVideo === true || modalities.includes('video'))
    : false
  if (!hasVideo) return buildUnsupportedSlot('video', 'model_no_video_input')
  return finalizeSlotContract('video', {
    supported: true,
    max: 1,
    mimes: PROBE_SUPPORTED_VIDEO_MIMES,
  })
}

function slotForRole(roles, roleName, kind) {
  const roleObj = roles?.[roleName]
  const mediaSlots = roleObj?.constraints?.mediaSlots
  if (mediaSlots && mediaSlots[kind]) {
    return finalizeSlotContract(kind, mediaSlots[kind])
  }
  if (roleObj?.constraints) {
    return synthesizeLegacyConstraintSlot(roleObj, roleName, kind)
  }
  return buildUnsupportedSlot(kind, roleObj ? 'missing_media_contract' : 'role_unconfigured')
}

/**
 * Resolve surface contracts for all Influencer UI & pipeline modes from resolved Hub role configs.
 */
export function resolveSurfaceMediaContracts(roles = {}) {
  const sheetImg = slotForRole(roles, 'sheetImage', 'image')
  const motionImg = slotForRole(roles, 'motionVideo', 'image')
  const motionVid = slotForRole(roles, 'motionVideo', 'video')
  const motionPlannerImg = slotForRole(roles, 'motionPlanner', 'image')
  const motionPlannerVid = slotForRole(roles, 'motionPlanner', 'video')
  const plannerImg = slotForRole(roles, 'recreatePlanner', 'image')
  const plannerVid = slotForRole(roles, 'recreatePlanner', 'video')
  const recreateImg = slotForRole(roles, 'recreateImage', 'image')

  // design accepts at most 1 portrait reference image on BuilderPanel
  const designImage = intersectSlotContracts(sheetImg, sheetImg, 'image', { capMax: 1 })
  const designVideo = buildUnsupportedSlot('video', 'design_mode_no_video')

  // motion / replace send image + optional video directly to motionVideo
  const motionImage = intersectSlotContracts(motionImg, motionImg, 'image')
  const motionVideoSlot = intersectSlotContracts(motionVid, motionVid, 'video', { capMax: 1 })

  // recreate video is analyzed ONLY by recreatePlanner (runner never forwards videoUrl to motionVideo in recreate)
  const recreateVideoSlot = intersectSlotContracts(plannerVid, plannerVid, 'video', { capMax: 1 })

  // recreate images traverse recreatePlanner -> motionVideo (plus recreateImage format/support check unless onlyText)
  const recreateOnlyTextImage = intersectSlotContracts(plannerImg, motionImg, 'image', { intersectMax: true })
  const recreateFullImage = intersectSlotContracts(recreateOnlyTextImage, recreateImg, 'image', { intersectMax: false })

  return {
    design: { image: designImage, video: designVideo },
    motion: { image: motionImage, video: motionVideoSlot },
    replace: { image: motionImage, video: motionVideoSlot },
    recreate: { image: recreateFullImage, video: recreateVideoSlot },
    recreateOnlyText: { image: recreateOnlyTextImage, video: recreateVideoSlot },
    roles: {
      sheetImage: { image: sheetImg, video: buildUnsupportedSlot('video', 'role_image_only') },
      motionVideo: { image: motionImage, video: motionVideoSlot },
      motionPlanner: { image: motionPlannerImg, video: motionPlannerVid },
      recreatePlanner: { image: plannerImg, video: recreateVideoSlot },
      recreateImage: { image: recreateImg, video: buildUnsupportedSlot('video', 'role_image_only') },
    },
  }
}

export function resolvePlannerMediaContract({ target, mode, role, onlyText = false } = {}, surfacesOrRoles = {}) {
  const surfaces = surfacesOrRoles?.motion && surfacesOrRoles?.recreate
    ? surfacesOrRoles
    : resolveSurfaceMediaContracts(surfacesOrRoles)

  const key = target || mode || ''
  if (key === 'design') return surfaces.design
  if (key === 'recreate') return onlyText ? surfaces.recreateOnlyText : surfaces.recreate
  if (key === 'replace') return surfaces.replace
  if (key === 'motion') return surfaces.motion
  if (role && surfaces.roles?.[role]) return surfaces.roles[role]
  return surfaces.motion
}

export function resolveTargetSlotContract({ target, mode, role, onlyText = false, kind = 'image' } = {}, surfacesOrRoles = {}) {
  const contract = resolvePlannerMediaContract({ target, mode, role, onlyText }, surfacesOrRoles)
  return kind === 'video' ? contract.video : contract.image
}

/**
 * Validate one media asset descriptor against a resolved slot contract.
 */
export function validateMediaAsset(asset = {}, slotContract = {}, { kind = 'image', viaBrowserUpload = false } = {}) {
  if (!slotContract || !slotContract.supported) {
    return {
      valid: false,
      code: kind === 'video' ? 'video-ref-unsupported' : 'image-ref-unsupported',
      status: 400,
      params: { reason: slotContract?.unsupportedReason || 'unsupported' },
    }
  }

  const rawMime = normalizeMime(asset.mime || asset.mimeType || '')
  const extMime = mimeFromExtension(asset.ext || asset.extension || asset.name || asset.path || '')
  const resolvedMime = rawMime || extMime

  if (resolvedMime && Array.isArray(slotContract.allowedMimes) && slotContract.allowedMimes.length > 0) {
    if (!slotContract.allowedMimes.includes(resolvedMime)) {
      return {
        valid: false,
        code: 'mime-unsupported',
        status: 415,
        params: {
          mime: resolvedMime,
          formats: formatMimesLabel(slotContract.allowedMimes),
        },
      }
    }
  }

  const sizeBytes = Number(asset.sizeBytes)
  if (Number.isFinite(sizeBytes) && sizeBytes >= 0) {
    const modelMaxBytes = slotContract.maxSizeBytes
    const exceedsModelSize = modelMaxBytes != null && (
      slotContract.maxSizeExclusive ? sizeBytes >= modelMaxBytes : sizeBytes > modelMaxBytes
    )
    if (exceedsModelSize) {
      return {
        valid: false,
        code: 'file-too-large',
        status: 413,
        params: {
          sizeMb: Math.round((sizeBytes / BYTES_PER_MB) * 10) / 10,
          maxSizeMb: slotContract.maxSizeMb,
          maxSizeExclusive: Boolean(slotContract.maxSizeExclusive),
        },
      }
    }
    if (viaBrowserUpload && sizeBytes > BROWSER_BASE64_UPLOAD_MAX_BYTES) {
      return {
        valid: false,
        code: 'browser-upload-too-large',
        status: 413,
        params: {
          sizeMb: Math.round((sizeBytes / BYTES_PER_MB) * 10) / 10,
          browserMaxMb: BROWSER_BASE64_UPLOAD_MAX_MB,
          maxSizeMb: slotContract.maxSizeMb,
        },
      }
    }
  }

  if (kind === 'video' && Number.isFinite(Number(asset.durationSec))) {
    const dur = Number(asset.durationSec)
    if (slotContract.minDurationSeconds != null && dur < slotContract.minDurationSeconds) {
      return {
        valid: false,
        code: 'video-too-short',
        status: 400,
        params: { durationSec: dur, minSec: slotContract.minDurationSeconds },
      }
    }
    if (slotContract.maxDurationSeconds != null && dur > slotContract.maxDurationSeconds) {
      return {
        valid: false,
        code: 'video-too-long',
        status: 400,
        params: { durationSec: dur, maxSec: slotContract.maxDurationSeconds },
      }
    }
  }

  return { valid: true, code: null, status: 200, params: {} }
}

/**
 * Validate a whole draft selection (images + optional video) non-destructively against a surface contract.
 */
export function validateMediaSelection(
  { images = [], video = '', metaByUrl = {} } = {},
  surfaceContract = {},
  { requireImage = false, requireVideo = false } = {},
) {
  const imgList = (Array.isArray(images) ? images : []).filter(Boolean)
  const imgContract = surfaceContract?.image || buildUnsupportedSlot('image')
  const vidContract = surfaceContract?.video || buildUnsupportedSlot('video')

  const errors = []
  const imageErrors = []
  const videoErrors = []
  const exceededImageIndices = []

  if (video) {
    if (!vidContract.supported) {
      const err = { code: 'video-ref-unsupported', kind: 'video', params: {} }
      videoErrors.push(err)
      errors.push(err)
    } else {
      const meta = metaByUrl?.[video] || { path: video }
      const check = validateMediaAsset(meta, vidContract, { kind: 'video' })
      if (!check.valid) {
        const err = { code: check.code, kind: 'video', url: video, params: check.params }
        videoErrors.push(err)
        errors.push(err)
      }
    }
  } else if (requireVideo) {
    const err = { code: 'video-required', kind: 'video', params: {} }
    videoErrors.push(err)
    errors.push(err)
  }

  if (imgList.length > 0 && !imgContract.supported) {
    const err = { code: 'image-ref-unsupported', kind: 'image', params: { count: imgList.length } }
    imageErrors.push(err)
    errors.push(err)
    for (let i = 0; i < imgList.length; i += 1) exceededImageIndices.push(i)
  } else {
    if (imgContract.max != null && imgList.length > imgContract.max) {
      const err = {
        code: 'image-count-exceeded',
        kind: 'image',
        params: { count: imgList.length, max: imgContract.max },
      }
      imageErrors.push(err)
      errors.push(err)
      for (let i = imgContract.max; i < imgList.length; i += 1) exceededImageIndices.push(i)
    } else if (requireImage && imgList.length < Math.max(1, imgContract.min || 1)) {
      const err = {
        code: 'image-count-too-few',
        kind: 'image',
        params: { count: imgList.length, min: Math.max(1, imgContract.min || 1) },
      }
      imageErrors.push(err)
      errors.push(err)
    }

    imgList.forEach((url, index) => {
      const meta = metaByUrl?.[url] || { path: url }
      const check = validateMediaAsset(meta, imgContract, { kind: 'image' })
      if (!check.valid) {
        if (!exceededImageIndices.includes(index)) exceededImageIndices.push(index)
        const err = { code: check.code, kind: 'image', index, url, params: check.params }
        imageErrors.push(err)
        errors.push(err)
      }
    })
  }

  return {
    valid: errors.length === 0,
    errors,
    imageErrors,
    videoErrors,
    exceededImageIndices,
  }
}

const ERROR_LOCALE_KEY_BY_CODE = Object.freeze({
  'video-ref-unsupported': 'media.error.videoUnsupported',
  'image-ref-unsupported': 'media.error.imageUnsupported',
  'image-count-exceeded': 'media.error.imageCountExceeded',
  'image-count-too-few': 'media.error.imageCountTooFew',
  'mime-unsupported': 'media.error.mimeUnsupported',
  'file-too-large': 'media.error.fileTooLarge',
  'browser-upload-too-large': 'media.error.browserUploadTooLarge',
  'video-too-short': 'media.error.videoTooShort',
  'video-too-long': 'media.error.videoTooLong',
  'video-required': 'media.error.videoRequired',
})

function interpolateTemplate(str, vars = {}) {
  let out = String(str || '')
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{{${k}}}`, String(v))
  }
  return out
}

export function formatContractErrorMessage(t, err) {
  if (!err) return ''
  const key = ERROR_LOCALE_KEY_BY_CODE[err.code] || 'media.error.imageUnsupported'
  return interpolateTemplate(t(key) || key, err.params || {})
}

function formatMbDisplay(sizeMb) {
  const num = Number(sizeMb)
  if (!Number.isFinite(num) || num <= 0) return String(sizeMb || '')
  return String(Math.round(num * 10) / 10)
}

export function resolveListSeparator(t) {
  const raw = typeof t === 'function' ? t('media.listSeparator') : ''
  return raw && raw !== 'media.listSeparator' ? raw : ', '
}

export function formatSlotHintText(t, slotContract, { includeBrowserNote = false } = {}) {
  if (!slotContract || !slotContract.supported) return ''
  const parts = []
  const formats = formatMimesLabel(slotContract.allowedMimes)
  if (formats) parts.push(formats)
  if (slotContract.kind === 'video') {
    if (slotContract.minDurationSeconds != null && slotContract.maxDurationSeconds != null) {
      parts.push(interpolateTemplate(t('Duration range: {{min}} to {{max}}s'), {
        min: slotContract.minDurationSeconds,
        max: slotContract.maxDurationSeconds,
      }))
    } else if (slotContract.minDurationSeconds != null) {
      parts.push(interpolateTemplate(t('Min duration: {{min}}s'), {
        min: slotContract.minDurationSeconds,
      }))
    } else if (slotContract.maxDurationSeconds != null) {
      parts.push(interpolateTemplate(t('Max duration: up to {{max}}s'), {
        max: slotContract.maxDurationSeconds,
      }))
    } else if (slotContract.totalMinDurationSeconds != null && slotContract.totalMaxDurationSeconds != null) {
      parts.push(interpolateTemplate(t('Total duration: {{min}} to {{max}}s'), {
        min: slotContract.totalMinDurationSeconds,
        max: slotContract.totalMaxDurationSeconds,
      }))
    } else if (slotContract.totalMinDurationSeconds != null) {
      parts.push(interpolateTemplate(t('Total min duration: {{min}}s'), {
        min: slotContract.totalMinDurationSeconds,
      }))
    } else if (slotContract.totalMaxDurationSeconds != null) {
      parts.push(interpolateTemplate(t('Total duration limit: up to {{max}}s'), {
        max: slotContract.totalMaxDurationSeconds,
      }))
    }
  }
  if (slotContract.maxSizeMb != null) {
    const sizeText = formatMbDisplay(slotContract.maxSizeMb)
    const key = slotContract.maxSizeExclusive ? 'Max size: < {{n}} MB' : 'Max size: {{n}} MB'
    parts.push(interpolateTemplate(t(key), { n: sizeText }))
    if (includeBrowserNote && slotContract.maxSizeMb > BROWSER_BASE64_UPLOAD_MAX_MB) {
      parts.push(interpolateTemplate(t('Browser upload limit 100 MB; use local file picker for up to {{n}} MB'), {
        n: sizeText,
      }))
    }
  }
  return parts.join(resolveListSeparator(t))
}
