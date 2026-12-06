import {
  ANIMAL_PROMPT_ORDER,
  HUMAN_PROMPT_ORDER,
  filterOptionsForTier,
  isAnimalTier,
  normalizeSelection,
} from './taxonomy.js'

function tierLead(tier = 'normal') {
  if (tier === 'total') {
    return 'Extreme caricature, exaggerated proportions, character reference portrait of a'
  }
  if (tier === 'freak') {
    return 'Stylized, slightly exaggerated, character reference portrait of a'
  }
  return 'Natural, realistic, character reference portrait of a'
}

function animalIdentity(tier = 'cats') {
  const species = tier === 'dogs' ? 'dog' : 'cat'
  return `an anthropomorphic bipedal ${species} character with a true animal head, species-appropriate muzzle, nose, ears, fur, tail and paws; standing upright on two legs with expressive upper limbs. This is an animal character, not a person wearing a mask or a four-legged pet.`
}

export const PROMPT_TAIL = `. Create ONE character reference image on a 16:9 landscape canvas with exactly two side-by-side views in a single row: LEFT HALF and RIGHT HALF, approximately equal width, separated only by a narrow white gap; no borders, labels, text, inset panels or additional views.
LEFT HALF: a large front-facing chest-up portrait, looking straight into the camera, with the face as the visual focus. Include the face, ears and recognisable hairstyle; keep both eyes and chin fully visible. Crop naturally through the upper chest at the bottom edge; shoulders may extend beyond this half. Keep the hairstyle inside the panel by adjusting the camera distance rather than distorting its shape.
RIGHT HALF: a front-facing full-body standing view of the same single character, looking straight into the camera, centred within this half. Show the entire silhouette from the highest point of the hairstyle to the soles of both shoes, including both hands. Fit the whole character within approximately 90-94% of the panel height, with clear white margins above the hair, below the shoes and on both sides. For unusually wide bodies or tall/wide hairstyles, scale the entire figure down enough to fit; never crop extremities, stretch the body or normalise the selected proportions.
CONSISTENCY: both views depict the same single character with identical face, age, skin tone, expression, hairstyle, selected proportions, clothing and accessories. Preserve every specified distinctive or exaggerated feature. Only the camera framing changes; do not create two different people.
SURFACE AND LIGHT: use the appearance of an unretouched camera photograph, preserving skin micro-texture and subtle local colour variation appropriate to the character's age and each view's distance. Show delicate pores on the nose and cheeks in the close-up without enlarging them across the full-body view. Keep skin reflections restrained, natural hair clumps with a few flyaways, and fabric drape and folds consistent with its material and pose. Use one broad soft directional light with gentle natural shading on the face and body, consistent in both views. Keep colours natural and details clearly readable without beauty-filter smoothing, waxy or plastic surfaces, glowing skin, excessive sharpening, artificial blur or heavy grain. Photographic material does not override the chosen character proportions or styling.
BACKGROUND: both views are isolated on a seamless pure white background (#FFFFFF), flat, even and shadow-free, with no gradient, no vignette, no coloured cast, no props and no environment behind the subject; only a subtle soft contact shadow directly beneath the feet in the right view. The shadow-free requirement applies to the backdrop, not to the character's own natural shading.
LAYOUT PRIORITY: these fixed canvas, two-view framing and background requirements take precedence over conflicting composition instructions in the character description. Interpret the character description as appearance and wardrobe guidance, not as permission to add panels or change the layout.`

export const ANIMAL_PROMPT_TAIL = `. Create ONE character reference image on a 16:9 landscape canvas with exactly two side-by-side views in a single row: LEFT HALF and RIGHT HALF, approximately equal width, separated only by a narrow white gap; no borders, labels, text, inset panels or additional views.
LEFT HALF: a large front-facing chest-up portrait, looking straight into the camera, showing the animal head, muzzle, nose, ears, eyes, fur and any selected hairstyle. Keep the ears and hairstyle inside the panel by adjusting camera distance. Crop naturally through the upper chest.
RIGHT HALF: a front-facing full-body standing view of the same single character, upright on two legs, centred within this half. Show the entire silhouette including ears, hairstyle, upper limbs, paws and complete species-appropriate tail without cropping. Fit the whole character within approximately 90-94% of the panel height with clear white margins; scale wide or tall shapes down without changing selected proportions. Footwear is optional and must suit the animal anatomy.
CONSISTENCY: identical animal face, muzzle, ears, coat colour, coat markings, tail, paws, expression, hairstyle, selected proportions, clothing and accessories in both views; only framing changes. A selected head-fur hairstyle or hairstyle colour does not change the ears or coat colour.
SURFACE AND LIGHT: natural readable fur strands and fur clumps, species-appropriate nose and paw material, realistic fabric drape and folds, one broad soft directional light with gentle natural shading consistent in both views. Preserve the animal anatomy without waxy smoothing or plastic surfaces.
BACKGROUND: seamless pure white background (#FFFFFF), flat, even and shadow-free, no gradient, vignette, props or environment; only a subtle soft contact shadow directly beneath the paws in the right view.
PRIORITY: selected species and bipedal anatomy, fixed two-view framing and white background take precedence over conflicting brief or reference instructions. Interpret the brief only as compatible appearance and wardrobe guidance; never replace the species or change the layout.`

export const MULTI_VIEW_LAYOUT = `Create a professional character reference sheet of the exact same character from the reference image, keeping their face, skin, body shape, hair, eyes, facial features, and outfit identical in every panel. Ultra-photorealistic, hyper-detailed studio photography, plain seamless neutral grey background in every panel, consistent soft diffused studio lighting throughout.

LAYOUT: two rows on one wide 16:9 image with clean thin white dividing lines between panels, no text, no labels.
Top row – five full-body panels, head to toe, same scale, standing pose:
1. Front view
2. Three-quarter front view (turned slightly to side)
3. Side profile view
4. Three-quarter back view
5. Back view

Bottom row – three large close-up portraits from the chest up:
6. Front headshot, eyes gently closed, head tilted slightly down, with a serene closed-lip smile
7. Three-quarter headshot, eyes half-open, looking thoughtful
8. Front headshot, eyes open looking straight into the lens, completely deadpan and confident`

export const MULTI_VIEW_QUALITY = `QUALITY: shot on a full-frame camera with an 85mm lens, sharp focus in every panel, natural skin texture with visible pores, fine individual hair strands, realistic fabric drape and texture on the ensemble. Accurate, consistent colours across all panels. Clean white dividing lines between panels, no text, no logos.`

const ANIMAL_REFERENCE_INSTRUCTION =
  'Use the reference image only as style inspiration for styling, colours, clothing and overall mood; do not lock the reference identity. The selected species takes priority over the brief and image inspiration. Do not copy the reference background, text or logos. '

const HUMAN_REFERENCE_INSTRUCTION =
  'Create one single character using the reference image only as inspiration for silhouette, styling, colours, clothing and overall mood. A new character and a different person are allowed; do not lock the reference identity. Explicit brief takes priority over selected traits; selected traits take priority over image inspiration. Preserve the requested exaggeration tier. Do not copy the reference background, text or logos. '

function findNestedFragment(entries, optId) {
  if (!Array.isArray(entries)) return ''
  const hit = entries.find((item) => item && item.id === optId)
  return typeof hit?.fragment === 'string' ? hit.fragment.trim() : ''
}

function getCategoryValue(container, catId) {
  if (!container || typeof container !== 'object') return undefined
  const pair = Object.entries(container).find(([key]) => key === catId)
  return pair?.[1]
}

export function resolvePromptFragment(taxonomy, catId, optId, tier = 'normal') {
  const promptMap = taxonomy?.prompt_map
  if (promptMap && typeof promptMap === 'object') {
    if (isAnimalTier(tier)) {
      const animalList = getCategoryValue(promptMap.animal_categories, catId)
      const override = findNestedFragment(animalList, optId)
      if (override) return override
    }
    const categoryList = getCategoryValue(promptMap.categories, catId)
    const nested = findNestedFragment(categoryList, optId)
    if (nested) return nested

    const flatPair = Object.entries(promptMap).find(([key]) => key === optId)
    if (typeof flatPair?.[1] === 'string' && flatPair[1].trim()) {
      return flatPair[1].trim()
    }
  }
  return optId
}

export function extractTraitFragments(
  taxonomy,
  tier = 'normal',
  selection = {},
  { applyAnimalDefaults = false } = {},
) {
  const normalized = normalizeSelection(taxonomy, tier, selection)
  const categories = Array.isArray(taxonomy?.categories) ? taxonomy.categories : []
  const categoryById = new Map(categories.map((cat) => [cat.id, cat]))
  const fragments = []

  if (isAnimalTier(tier)) {
    const species = tier === 'dogs' ? 'dog' : 'cat'
    for (const catId of ANIMAL_PROMPT_ORDER) {
      let picks = Array.isArray(normalized[catId]) ? normalized[catId] : []
      if (applyAnimalDefaults && picks.length === 0) {
        if (catId === 'animal_breed') picks = [`${species}_generic`]
        else if (catId === 'coat_color') picks = ['coat_natural']
        else if (catId === 'coat_pattern') picks = ['pattern_natural']
        else if (catId === 'hair') fragments.push('natural head fur')
        else if (catId === 'aesthetic') picks = ['casual']
      }
      const cat = categoryById.get(catId)
      const visibleIds = cat ? new Set(filterOptionsForTier(cat, tier).map((o) => o.id)) : null
      for (const optId of picks) {
        if (visibleIds && !visibleIds.has(optId)) continue
        const resolved = resolvePromptFragment(taxonomy, catId, optId, tier)
        if (resolved) fragments.push(resolved)
      }
    }
    return fragments
  }

  for (const catId of HUMAN_PROMPT_ORDER) {
    const picks = Array.isArray(normalized[catId]) ? normalized[catId] : []
    for (const optId of picks) {
      const resolved = resolvePromptFragment(taxonomy, catId, optId, tier)
      if (resolved) fragments.push(resolved)
    }
  }
  return fragments
}

export function buildCharacterPrompt(taxonomy, { tier = 'normal', selection = {}, brief = '' } = {}) {
  const cleanBrief = String(brief || '').trim()
  if (isAnimalTier(tier)) {
    const parts = extractTraitFragments(taxonomy, tier, selection, { applyAnimalDefaults: true })
    let prompt = `Create ${animalIdentity(tier)} Character appearance: ${parts.join(', ')}`
    if (cleanBrief) prompt += `. Character brief: ${cleanBrief}`
    return prompt + ANIMAL_PROMPT_TAIL
  }
  const parts = extractTraitFragments(taxonomy, tier, selection)
  let prompt = tierLead(tier)
  if (parts.length > 0) {
    prompt += ` ${parts.join(', ')}`
  }
  if (cleanBrief) {
    prompt += `. ${cleanBrief}`
  }
  return prompt + PROMPT_TAIL
}

export function buildReferencePrompt(taxonomy, { tier = 'normal', selection = {}, brief = '' } = {}) {
  const cleanBrief = String(brief || '').trim()
  if (isAnimalTier(tier)) {
    return ANIMAL_REFERENCE_INSTRUCTION + buildCharacterPrompt(taxonomy, { tier, selection, brief: cleanBrief })
  }
  const parts = extractTraitFragments(taxonomy, tier, selection)
  if (parts.length > 0) {
    return HUMAN_REFERENCE_INSTRUCTION + buildCharacterPrompt(taxonomy, { tier, selection, brief: cleanBrief })
  }
  const baseLead = tierLead(tier).replace(/ a$/, '')
  let prompt = `${baseLead} an original character inspired by the reference image`
  if (cleanBrief) {
    prompt += `. ${cleanBrief}`
  }
  return HUMAN_REFERENCE_INSTRUCTION + prompt + PROMPT_TAIL
}

export function buildMultiViewPromptForTier(taxonomyOrTier, tierArg = 'normal', selectionArg = {}, briefArg = '') {
  const isLegacySingleArg =
    arguments.length <= 1 && (typeof taxonomyOrTier === 'string' || taxonomyOrTier == null)
  const taxonomy = isLegacySingleArg ? null : (taxonomyOrTier || null)
  const tier = isLegacySingleArg ? (taxonomyOrTier || 'normal') : (tierArg || 'normal')
  const selection = isLegacySingleArg ? {} : (selectionArg || {})
  const cleanBrief = String(isLegacySingleArg ? '' : (briefArg || '')).trim()

  if (isAnimalTier(tier)) {
    const layoutStart = MULTI_VIEW_LAYOUT.indexOf('LAYOUT:')
    let prompt =
      `Create a professional reference sheet of the exact same character from the reference image: ${animalIdentity(tier)} ` +
      'Keep the animal face, muzzle, nose, ears, fur, coat colour, coat markings, tail, paws, body shape, hairstyle and outfit identical in every panel; retain the reference breed and all unspecified reference traits. Plain seamless neutral grey background in every panel, consistent soft diffused studio lighting.\n\n' +
      MULTI_VIEW_LAYOUT.slice(layoutStart >= 0 ? layoutStart : 0)
    const character = extractTraitFragments(taxonomy, tier, selection, { applyAnimalDefaults: false }).join(', ')
    if (character) {
      prompt += `\n\nCHARACTER (must match reference image exactly in every panel):\n${character}`
    }
    if (cleanBrief) {
      prompt += `\n\nCharacter brief: ${cleanBrief}`
    }
    return (
      prompt +
      '\n\nQUALITY: natural fur strands and fur clumps, species-appropriate nose and paw material, realistic fabric drape, accurate consistent colours. Every full-body panel includes the complete ears, upper limbs, paws and tail without cropping; keep the same bipedal stance and animal anatomy. Selected hairstyle colour is limited to styled head fur, not the ears or body coat. Species, reference identity and fixed panel layout take precedence over conflicting brief instructions; never redesign or randomly replace the character. No text or logos.'
    )
  }

  const parts = extractTraitFragments(taxonomy, tier, selection)
  let character = parts.join(', ')
  if (cleanBrief) {
    character = character ? `${character}. ${cleanBrief}` : cleanBrief
  }
  if (!character) {
    character = 'the exact character'
  }
  return `${MULTI_VIEW_LAYOUT}\n\nCHARACTER (must match reference image exactly in every panel):\n${character}\n\n${MULTI_VIEW_QUALITY}`
}

export function buildMultiViewPrompt(taxonomyOrMeta, maybeMeta) {
  const isLegacySingleArg =
    arguments.length <= 1 &&
    (!taxonomyOrMeta || (!('categories' in taxonomyOrMeta) && !('prompt_map' in taxonomyOrMeta)))
  const taxonomy = isLegacySingleArg ? null : (taxonomyOrMeta || null)
  const meta = isLegacySingleArg ? (taxonomyOrMeta || {}) : (maybeMeta || {})
  return buildMultiViewPromptForTier(
    taxonomy,
    meta?.tier || 'normal',
    meta?.selection || {},
    meta?.brief || '',
  )
}

export function combineStylePrompt(styleInstruction, userPrompt, mode = 'replace') {
  const style = String(styleInstruction || '').trim()
  const own = String(userPrompt || '').trim()
  if (!style) return own
  if (!own) return style
  const separator = mode === 'motion' ? '\n\n' : '. '
  return `${style}${separator}${own}`
}
