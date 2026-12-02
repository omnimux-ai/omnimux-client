import {
  filterOptionsForTier,
  isAnimalTier,
  isCharacterTier,
  normalizeSelection,
  validateSelection,
  visibleCategoriesForTier,
} from './taxonomy.js'

/**
 * Weighted random picker matching gateway `randomize.ts` probabilities,
 * honoring locked categories and resolving cross-category conflicts.
 */
function pickWeighted(options, weights, rng) {
  if (!options.length) return undefined
  if (!weights) {
    return options[Math.floor(rng() * options.length)]
  }
  let totalWeight = 0
  const pool = options.map((opt) => {
    const w = typeof weights[opt.id] === 'number' ? weights[opt.id] : 1
    totalWeight += w
    return { opt, w }
  })
  if (totalWeight <= 0) return options[Math.floor(rng() * options.length)]
  let cursor = rng() * totalWeight
  for (const item of pool) {
    cursor -= item.w
    if (cursor <= 0) return item.opt
  }
  return pool[pool.length - 1].opt
}

export function randomizeSelection(
  taxonomy,
  tier = 'normal',
  lockedCategories = [],
  currentSelection = {},
  rng = Math.random,
) {
  const resolvedTier = isCharacterTier(tier) ? tier : 'normal'
  const locked = new Set(Array.isArray(lockedCategories) ? lockedCategories : [])
  const next = {}

  // Keep locked categories first
  for (const catId of locked) {
    if (Array.isArray(currentSelection[catId]) && currentSelection[catId].length > 0) {
      next[catId] = [...currentSelection[catId]]
    }
  }

  const categories = visibleCategoriesForTier(taxonomy, resolvedTier)
  const animalMode = isAnimalTier(resolvedTier)

  // Ensure gender is picked before facial_hair
  const ordered = [
    ...categories.filter((c) => c.id === 'gender'),
    ...categories.filter((c) => c.id !== 'gender'),
  ]

  for (const cat of ordered) {
    if (locked.has(cat.id)) continue
    let pool = filterOptionsForTier(cat, resolvedTier)
    if (!animalMode) {
      if (cat.id === 'body_type') {
        pool = pool.filter((o) => o.id !== 'body_curvy' && (resolvedTier !== 'normal' || o.id !== 'body_ultra'))
      }
      if (cat.id === 'facial_hair') {
        const g = next.gender?.[0] || ''
        if (!['male', 'trans_man'].includes(g)) {
          next[cat.id] = ['fh_none']
          continue
        }
      }
    }
    if (!pool.length) continue

    const count = cat.max > 1
      ? 1 + Math.floor(rng() * Math.min(2, cat.max))
      : 1

    const weights = cat.id === 'gender'
      ? { male: 0.67, female: 0.33, trans_man: 0.05, trans_woman: 0.05, androgynous: 0.05 }
      : cat.id === 'aesthetic'
        ? { suits: 0.4, retro: 0.2 }
        : cat.id === 'hair'
          ? { hs_lampshade: 0.2 }
          : null

    const chosen = []
    for (let i = 0; i < count; i += 1) {
      const remaining = pool.filter((o) => !chosen.includes(o.id))
      const pick = pickWeighted(remaining, weights, rng)
      if (pick) chosen.push(pick.id)
    }
    if (chosen.length > 0) next[cat.id] = chosen
  }

  // Repair conflicts if any occurred during random draw
  let check = validateSelection(taxonomy, resolvedTier, next)
  if (!check.valid) {
    for (const conflict of check.conflicts) {
      if (conflict.id === 'heavy_no_tall' && !locked.has('height')) {
        next.height = ['h_average']
      } else if (conflict.id === 'build_no_shortlimb_freak' && !locked.has('proportions')) {
        delete next.proportions
      } else if (conflict.id === 'ultra_no_longneck' && !locked.has('freak_neck')) {
        delete next.freak_neck
      } else if (conflict.id === 'longneck_no_buckteeth' && !locked.has('freak_face')) {
        next.freak_face = (next.freak_face || []).filter((id) => id !== 'ff_teeth_11')
      }
    }
    check = validateSelection(taxonomy, resolvedTier, next)
  }

  return normalizeSelection(taxonomy, resolvedTier, check.selection)
}
