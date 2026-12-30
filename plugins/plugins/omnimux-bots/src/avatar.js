// Bot avatar DNA: a compact, deterministic description of a minimal-silhouette
// avatar derived from the OmniMux ghost. The tint color stays on `bot.color`;
// the DNA only chooses silhouette, accessory, outfit, and eyes.
//
// Shared by the host (default avatar on create, validation on update) and the
// client (rendering), so it must stay free of any runtime dependency.

export const AVATAR_CODE_VERSION = 'g1'
export const AVATAR_CODE_MAX = 64

export const AVATAR_VARIANTS = Object.freeze([
  'classic', 'chubby', 'cat', 'cloud', 'mecha', 'flame', 'octo', 'horn',
])
export const AVATAR_CORE_VARIANTS = Object.freeze([
  'classic', 'chubby', 'mecha', 'cat',
])
export const AVATAR_WOOL_VARIANT_MAP = Object.freeze({
  classic: 'classic',
  chubby: 'chubby',
  mecha: 'mecha',
  cat: 'cat',
  cloud: 'chubby',
  flame: 'classic',
  octo: 'classic',
  horn: 'cat',
})
export const AVATAR_ACCESSORIES = Object.freeze([
  'none', 'headphones', 'halo', 'antenna', 'glasses', 'crown', 'sprout', 'visor',
])
export const AVATAR_OUTFITS = Object.freeze([
  'none', 'scarf', 'bowtie', 'stripe', 'cape',
])
export const AVATAR_EYES = Object.freeze([
  'pill', 'curious', 'happy', 'focus', 'wink', 'sparkle',
])

const GROUPS = Object.freeze([
  ['variant', AVATAR_VARIANTS],
  ['accessory', AVATAR_ACCESSORIES],
  ['outfit', AVATAR_OUTFITS],
  ['eye', AVATAR_EYES],
])

// Accessories that stay legible at sidebar sizes; everything else is dropped
// by the compact level of detail so the silhouette stays sharp.
export const COMPACT_ACCESSORIES = Object.freeze(['halo', 'antenna', 'crown', 'sprout'])

export const DEFAULT_AVATAR_DNA = Object.freeze({
  variant: 'classic', accessory: 'none', outfit: 'none', eye: 'pill',
})

export function encodeAvatarShape(dna) {
  const parts = GROUPS.map(([key, list]) => {
    const value = dna?.[key]
    return list.includes(value) ? value : DEFAULT_AVATAR_DNA[key]
  })
  return `${AVATAR_CODE_VERSION}:${parts.join('.')}`
}

// Strict parser: returns the DNA only when the code is complete and every id is
// known. Anything else (including future versions) returns null.
export function parseAvatarShape(code) {
  if (typeof code !== 'string' || code.length === 0 || code.length > AVATAR_CODE_MAX) return null
  const head = `${AVATAR_CODE_VERSION}:`
  if (!code.startsWith(head)) return null
  const parts = code.slice(head.length).split('.')
  if (parts.length !== GROUPS.length) return null
  const dna = {}
  for (let i = 0; i < GROUPS.length; i += 1) {
    const [key, list] = GROUPS[i]
    if (!list.includes(parts[i])) return null
    dna[key] = parts[i]
  }
  return dna
}

export function fnv1a32(input) {
  const text = String(input).normalize('NFC')
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function mulberry32(seedInt) {
  let a = seedInt >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function keyedPick(seed, key, list) {
  const index = Math.floor(mulberry32(fnv1a32(`${seed}:${key}`))() * list.length)
  return list[Math.min(index, list.length - 1)]
}

export function resolveWoolVariant(variant) {
  return AVATAR_WOOL_VARIANT_MAP[variant] ?? 'classic'
}

export function normalizeCoreAvatarDna(dna) {
  return {
    variant: resolveWoolVariant(dna?.variant),
    accessory: 'none',
    outfit: 'none',
    eye: 'pill',
  }
}

// Deterministic avatar for a seed (a Bot id). Emits clean prop-free core wool
// silhouettes so rosters remain cohesive across 19 colors and compact sizes.
export function avatarFromSeed(seed) {
  const s = String(seed ?? 'omnimux-bot')
  return {
    variant: keyedPick(s, 'variant', AVATAR_CORE_VARIANTS),
    accessory: 'none',
    outfit: 'none',
    eye: 'pill',
  }
}

export function randomAvatarDna(random = Math.random) {
  const seed = `${Math.floor(random() * 0xffffffff).toString(36)}${Math.floor(random() * 0xffffffff).toString(36)}`
  return avatarFromSeed(seed)
}

// Every Bot resolves to a valid DNA: the stored code when valid, otherwise a
// deterministic one from its id (covers Bots created before avatars existed).
export function resolveAvatarDna(bot) {
  return parseAvatarShape(bot?.avatar?.shape) ?? avatarFromSeed(bot?.id)
}

export function avatarShapeForBot(bot) {
  return encodeAvatarShape(resolveAvatarDna(bot))
}
