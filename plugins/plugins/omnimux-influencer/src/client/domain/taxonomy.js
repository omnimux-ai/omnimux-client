/**
 * Pure domain rules for Influencer character taxonomy, tier filtering,
 * slot exclusivity, category caps, and cross-category conflict validation.
 */

export const HUMAN_TIERS = Object.freeze(['normal', 'freak', 'total'])
export const ANIMAL_TIERS = Object.freeze(['cats', 'dogs'])
export const ALL_TIERS = Object.freeze([...HUMAN_TIERS, ...ANIMAL_TIERS])

export const ANIMAL_CATEGORY_IDS = Object.freeze([
  'animal_breed',
  'coat_color',
  'coat_pattern',
])
const ANIMAL_CATEGORY_SET = new Set(ANIMAL_CATEGORY_IDS)

/** Canonical category order for human prompt assembly. */
export const HUMAN_PROMPT_ORDER = Object.freeze([
  'gender',
  'ethnicity_origin_base',
  'age',
  'skin_tone',
  'height',
  'body_type',
  'proportions',
  'freak_head',
  'freak_neck',
  'eye_shape',
  'eye_color',
  'freak_face',
  'facial_hair',
  'hair',
  'hair_colour',
  'distinctive',
  'aesthetic',
  'accessory',
])

/** Canonical category order for animal prompt assembly. */
export const ANIMAL_PROMPT_ORDER = Object.freeze([
  'animal_breed',
  'coat_color',
  'coat_pattern',
  'gender',
  'height',
  'body_type',
  'proportions',
  'hair',
  'hair_colour',
  'distinctive',
  'aesthetic',
  'accessory',
])

const HUMAN_CATEGORY_SET = new Set(HUMAN_PROMPT_ORDER)
const ANIMAL_PROMPT_CATEGORY_SET = new Set(ANIMAL_PROMPT_ORDER)

export function isCharacterTier(tier) {
  return ALL_TIERS.includes(tier)
}

export function isAnimalTier(tier) {
  return tier === 'cats' || tier === 'dogs'
}

export function isCategoryVisible(categoryId, tier) {
  const resolvedTier = isCharacterTier(tier) ? tier : 'normal'
  if (isAnimalTier(resolvedTier)) return ANIMAL_PROMPT_CATEGORY_SET.has(categoryId)
  return HUMAN_CATEGORY_SET.has(categoryId) || !ANIMAL_CATEGORY_SET.has(categoryId)
}

export function filterOptionsForTier(category, tier = 'normal') {
  const resolvedTier = isCharacterTier(tier) ? tier : 'normal'
  const options = Array.isArray(category?.options) ? category.options : []
  return options.filter((opt) => {
    if (Array.isArray(opt?.visibleIn)) {
      return opt.visibleIn.includes(resolvedTier)
    }
    if (category?.id === 'animal_breed') {
      if (resolvedTier === 'cats') return String(opt?.id || '').startsWith('cat_')
      if (resolvedTier === 'dogs') return String(opt?.id || '').startsWith('dog_')
      return false
    }
    return isCategoryVisible(category?.id, resolvedTier)
  })
}

export function visibleCategoriesForTier(taxonomy, tier = 'normal') {
  const resolvedTier = isCharacterTier(tier) ? tier : 'normal'
  const cats = Array.isArray(taxonomy?.categories) ? taxonomy.categories : []
  return cats.filter((cat) => filterOptionsForTier(cat, resolvedTier).length > 0)
}

function buildCategoryIndex(taxonomy) {
  const map = new Map()
  for (const cat of taxonomy?.categories || []) {
    const optMap = new Map()
    for (const opt of cat.options || []) {
      optMap.set(opt.id, opt)
    }
    map.set(cat.id, { category: cat, options: optMap })
  }
  return map
}

function resolveOptionSlot(categoryId, optionId, optionObj) {
  if (optionObj?.slot) return optionObj.slot
  if (categoryId === 'proportions') {
    if (optionId === 'pr_slimlimbs' || optionId === 'pr_chubbylimbs') return 'limbs'
    if (optionId === 'pr_shortlegs' || optionId === 'pr_longlimbs') return 'leg_length'
    if (optionId === 'pr_widehips' || optionId === 'pr_narrowshoulders') return 'frame'
  }
  if (categoryId === 'freak_face') {
    if (optionId.startsWith('ff_cheeks')) return 'cheeks'
    if (optionId.startsWith('ff_lips')) return 'lips'
    if (optionId.startsWith('ff_nose')) return 'nose'
    if (optionId.startsWith('ff_teeth')) return 'teeth'
    if (optionId.startsWith('ff_ears')) return 'ears'
    if (optionId.startsWith('ff_jaw')) return 'jaw'
  }
  if (categoryId === 'distinctive') {
    if (optionId === 'dist_vitiligo') return 'skin'
    if (optionId === 'dist_scars' || optionId === 'dist_acnescars') return 'mark'
  }
  return optionId
}

/**
 * Normalize selection: strip invisible categories/options for tier,
 * enforce facial hair gender gate, resolve slot exclusivity & max caps,
 * and drop animal traits when in human mode (or vice versa).
 */
export function normalizeSelection(taxonomy, tier = 'normal', rawSelection = {}) {
  const resolvedTier = isCharacterTier(tier) ? tier : 'normal'
  const index = buildCategoryIndex(taxonomy)
  const out = {}

  const input = rawSelection && typeof rawSelection === 'object' ? rawSelection : {}
  const genderList = Array.isArray(input.gender) ? input.gender : []
  const selectedGender = genderList[0] || ''

  for (const cat of taxonomy?.categories || []) {
    const validOptions = new Map(filterOptionsForTier(cat, resolvedTier).map((o) => [o.id, o]))
    if (validOptions.size === 0) continue

    const rawIds = Array.isArray(input[cat.id]) ? input[cat.id] : []
    const picked = []
    for (const id of rawIds) {
      if (typeof id !== 'string' || !validOptions.has(id)) continue
      if (cat.id === 'facial_hair' && selectedGender && !['male', 'trans_man'].includes(selectedGender)) {
        if (id !== 'fh_none') continue
      }
      if (cat.id === 'accessory' && id === 'acc_none') {
        picked.length = 0
        picked.push(id)
        continue
      }
      if (cat.id === 'accessory' && picked.includes('acc_none')) {
        picked.splice(picked.indexOf('acc_none'), 1)
      }
      const optObj = index.get(cat.id)?.options.get(id)
      const slot = resolveOptionSlot(cat.id, id, optObj)
      // Enforce slot exclusivity: latest pick in the same slot wins
      for (let i = picked.length - 1; i >= 0; i -= 1) {
        const existingId = picked[i]
        const existingSlot = resolveOptionSlot(cat.id, existingId, index.get(cat.id)?.options.get(existingId))
        if (existingSlot === slot) picked.splice(i, 1)
      }
      picked.push(id)
    }
    const maxCap = Number.isInteger(cat.max) && cat.max > 0 ? cat.max : picked.length
    const bounded = maxCap > 0 ? picked.slice(-maxCap) : picked
    if (bounded.length > 0) out[cat.id] = bounded
  }

  return out
}

/**
 * Validate cross-category conflict rules matching gateway taxonomy.rules.conflicts.
 * Returns `{ valid: boolean, conflicts: Array<{ id, messageKey, categories }> }`.
 */
export function validateSelection(taxonomy, tier = 'normal', selection = {}) {
  const resolvedTier = isCharacterTier(tier) ? tier : 'normal'
  const normalized = normalizeSelection(taxonomy, resolvedTier, selection)
  if (isAnimalTier(resolvedTier)) {
    return {
      valid: true,
      conflicts: [],
      selection: normalized,
    }
  }
  const conflicts = []
  const has = (cat, id) => Array.isArray(normalized[cat]) && normalized[cat].includes(id)
  const hasAny = (cat, ids) => ids.some((id) => has(cat, id))

  // 1. Heavy build cannot be combined with Tall or Very tall
  if (has('body_type', 'body_heavy') && hasAny('height', ['h_tall', 'h_very_tall'])) {
    conflicts.push({
      id: 'heavy_no_tall',
      messageKey: 'Heavy build cannot be combined with Tall or Very tall.',
      categories: ['body_type', 'height'],
    })
  }
  // 2. Non-normal build cannot combine heavy/muscular/ultra with short legs or long limbs
  if (
    tier !== 'normal' &&
    hasAny('body_type', ['body_heavy', 'body_muscular', 'body_ultra']) &&
    hasAny('proportions', ['pr_shortlegs', 'pr_longlimbs'])
  ) {
    conflicts.push({
      id: 'build_no_shortlimb_freak',
      messageKey: 'This build cannot be combined with Short legs or Long limbs in this mode.',
      categories: ['body_type', 'proportions'],
    })
  }
  // 3. Extreme muscular build cannot be combined with Long neck
  if (has('body_type', 'body_ultra') && has('freak_neck', 'neck_long')) {
    conflicts.push({
      id: 'ultra_no_longneck',
      messageKey: 'Extreme muscular build cannot be combined with Long neck.',
      categories: ['body_type', 'freak_neck'],
    })
  }
  // 4. Long neck cannot be combined with Buck teeth
  if (has('freak_neck', 'neck_long') && has('freak_face', 'ff_teeth_11')) {
    conflicts.push({
      id: 'longneck_no_buckteeth',
      messageKey: 'Long neck cannot be combined with Buck teeth.',
      categories: ['freak_neck', 'freak_face'],
    })
  }

  return {
    valid: conflicts.length === 0,
    conflicts,
    selection: normalized,
  }
}
