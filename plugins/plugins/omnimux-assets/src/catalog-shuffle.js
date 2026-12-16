/**
 * FNV-1a 32-bit string hash for deterministic daily hot-pool seeding.
 * @param {string} text
 * @returns {number}
 */
export function hashSeed(text) {
  const input = String(text ?? '')
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 16777619) >>> 0
  }
  return hash >>> 0
}

/**
 * Mulberry32 deterministic PRNG returning values in [0, 1).
 * @param {string} seedText
 * @returns {() => number}
 */
export function createSeededRandom(seedText) {
  let state = hashSeed(seedText) || 0x9e3779b9
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Immutably shuffle an array using Fisher-Yates algorithm.
 * @template T
 * @param {T[]} items
 * @param {() => number} [rng=Math.random]
 * @returns {T[]}
 */
export function shuffleArray(items, rng = Math.random) {
  if (!Array.isArray(items) || items.length <= 1) {
    return Array.isArray(items) ? [...items] : []
  }
  const random = typeof rng === 'function' ? rng : Math.random
  const result = [...items]
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    const temp = result[i]
    result[i] = result[j]
    result[j] = temp
  }
  return result
}
