import { ANIMAL_CATEGORY_IDS, isAnimalTier, normalizeSelection } from './taxonomy.js'

const SHEET_HEADER = [
  'Create a neutral, uncluttered character sheet on a pure solid studio background (neutral light-gray studio backdrop).',
  'Split the composition into two clean halves inside one vertical 3:4 canvas:',
  'Left half: a tight portrait closeup from collarbone up, centered eye-level headshot with neutral relaxed expression.',
  'Right half: a full-body standing figure centered from head to toe in a calm straight posture with arms relaxed by sides, facing straight forward.',
  'Photorealistic photography, soft even studio key lighting, crisp clothing and skin textures, zero text, zero borders, zero watermarks.',
].join(' ')

const ANIMAL_SHEET_HEADER = [
  'Create a clean animal character reference sheet on a pure solid studio background (neutral light-gray studio backdrop).',
  'Left half: an expressive front-facing portrait closeup from shoulders up.',
  'Right half: a full-body standing side-three-quarter view showing paws/tail proportions cleanly.',
  'Studio photography, crisp fur texture, soft even lighting, zero text, zero borders, zero watermarks.',
].join(' ')

const REFERENCE_EDIT_HEADER = [
  'Using the provided reference photo as strict identity anchor,',
  'produce a matching character studio sheet preserving exact facial identity and key silhouette,',
  'while applying the requested character traits and refinements:',
].join(' ')

const HUMAN_MULTIVIEW_PROMPT = [
  'Create a 16:9 horizontal 2x2 four-panel character turnaround sheet from the attached character reference image on a neutral studio background (neutral light-gray studio backdrop).',
  'Maintain identical identity, face structure, hair, skin tone, physique, and outfit across all four panels:',
  'Top-left: full-body front view facing camera.',
  'Top-right: full-body 3/4 side view.',
  'Bottom-left: full-body pure side profile view.',
  'Bottom-right: full-body rear back view.',
  'Consistent soft studio lighting, crisp textures, zero text labels, zero split watermark.',
].join(' ')

const ANIMAL_MULTIVIEW_PROMPT = [
  'Create a 16:9 horizontal 2x2 four-panel animal character turnaround sheet from the attached pet reference image on a neutral studio background (neutral light-gray studio backdrop).',
  'Maintain identical breed, fur markings, eye color, collar/accessories, and proportions across all four panels:',
  'Top-left: front view.',
  'Top-right: three-quarter view.',
  'Bottom-left: side profile view.',
  'Bottom-right: rear back view showing coat pattern and tail.',
  'Crisp studio photography, consistent lighting, zero text labels.',
].join(' ')

function joinPrompts(parts) {
  return parts
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .join('\n')
}

export function extractTraitFragments(taxonomy, tier = 'normal', selection = {}) {
  const normalized = normalizeSelection(taxonomy, tier, selection)
  const promptMap = taxonomy?.prompt_map || {}
  const priority = Array.isArray(taxonomy?.category_priority)
    ? taxonomy.category_priority
    : (taxonomy?.categories || []).map((c) => c.id)

  const animal = isAnimalTier(tier)
  const orderedCategories = animal ? ANIMAL_CATEGORY_IDS : priority

  const fragments = []
  for (const catId of orderedCategories) {
    const ids = normalized[catId]
    if (!Array.isArray(ids) || ids.length === 0) continue
    for (const optId of ids) {
      if (optId === 'acc_none' || optId === 'fh_none') continue
      const mapped = promptMap[optId]
      if (typeof mapped === 'string' && mapped.trim()) {
        fragments.push(mapped.trim())
      }
    }
  }
  return fragments
}

export function buildCharacterPrompt(taxonomy, { tier = 'normal', selection = {}, brief = '' } = {}) {
  const traits = extractTraitFragments(taxonomy, tier, selection)
  const header = isAnimalTier(tier) ? ANIMAL_SHEET_HEADER : SHEET_HEADER
  const speciesHint = tier === 'cats' ? 'Species: domestic cat character.' : tier === 'dogs' ? 'Species: domestic dog character.' : ''
  const traitLine = traits.length > 0 ? `Traits: ${traits.join(', ')}.` : ''
  const briefLine = String(brief || '').trim() ? `Additional direction: ${String(brief).trim()}` : ''
  return joinPrompts([header, speciesHint, traitLine, briefLine])
}

export function buildReferencePrompt(taxonomy, { tier = 'normal', selection = {}, brief = '' } = {}) {
  const traits = extractTraitFragments(taxonomy, tier, selection)
  const header = REFERENCE_EDIT_HEADER
  const traitLine = traits.length > 0 ? `Requested traits: ${traits.join(', ')}.` : ''
  const briefLine = String(brief || '').trim() ? `Requested edits: ${String(brief).trim()}` : ''
  return joinPrompts([header, traitLine, briefLine])
}

export function buildMultiViewPromptForTier(tier = 'normal') {
  return isAnimalTier(tier) ? ANIMAL_MULTIVIEW_PROMPT : HUMAN_MULTIVIEW_PROMPT
}

export function buildMultiViewPrompt(meta = {}) {
  return buildMultiViewPromptForTier(meta?.tier || 'normal')
}

export function combineStylePrompt(styleInstruction, userPrompt, mode = 'replace') {
  const style = String(styleInstruction || '').trim()
  const own = String(userPrompt || '').trim()
  if (!style) return own
  if (!own) return style
  const separator = mode === 'motion' ? '\n\n' : '. '
  return `${style}${separator}${own}`
}
