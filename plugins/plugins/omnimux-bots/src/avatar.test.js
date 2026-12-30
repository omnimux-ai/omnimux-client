import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AVATAR_ACCESSORIES,
  AVATAR_CODE_MAX,
  AVATAR_CORE_VARIANTS,
  AVATAR_EYES,
  AVATAR_OUTFITS,
  AVATAR_VARIANTS,
  avatarFromSeed,
  avatarShapeForBot,
  encodeAvatarShape,
  normalizeCoreAvatarDna,
  parseAvatarShape,
  randomAvatarDna,
  resolveAvatarDna,
  resolveWoolVariant,
} from './avatar.js'

test('encode and parse round-trip every id in every group', () => {
  for (const variant of AVATAR_VARIANTS) {
    for (const accessory of AVATAR_ACCESSORIES) {
      for (const outfit of AVATAR_OUTFITS) {
        for (const eye of AVATAR_EYES) {
          const code = encodeAvatarShape({ variant, accessory, outfit, eye })
          assert.ok(code.length <= AVATAR_CODE_MAX, `${code} exceeds the schema limit`)
          assert.deepEqual(parseAvatarShape(code), { variant, accessory, outfit, eye })
        }
      }
    }
  }
})

test('parse rejects incomplete, unknown, oversized, and foreign-version codes', () => {
  const bad = [
    undefined, null, 42, '', 'classic.none.none.pill',
    'g2:classic.none.none.pill', 'g1:classic.none.none', 'g1:classic.none.none.pill.extra',
    'g1:ghost.none.none.pill', 'g1:classic.hat.none.pill', 'g1:classic.none.robe.pill',
    'g1:classic.none.none.wide', `g1:${'x'.repeat(AVATAR_CODE_MAX)}`,
  ]
  for (const code of bad) assert.equal(parseAvatarShape(code), null, String(code))
})

test('encode falls back to the default silhouette for unknown ids', () => {
  assert.equal(encodeAvatarShape({ variant: 'nope' }), 'g1:classic.none.none.pill')
  assert.equal(encodeAvatarShape(undefined), 'g1:classic.none.none.pill')
})

test('avatarFromSeed is deterministic and always yields a valid DNA', () => {
  for (const seed of ['bot-1', 'bot-2', 'ghost', '幽灵', '', undefined]) {
    const a = avatarFromSeed(seed)
    assert.deepEqual(a, avatarFromSeed(seed))
    assert.deepEqual(parseAvatarShape(encodeAvatarShape(a)), a)
  }
})

test('avatarFromSeed spreads silhouettes across a realistic roster', () => {
  const seen = new Set()
  for (let i = 0; i < 64; i += 1) seen.add(avatarFromSeed(`bot-${i}`).variant)
  assert.deepEqual([...seen].sort(), [...AVATAR_CORE_VARIANTS].sort())
})

test('avatarFromSeed keeps about half of the roster calm', () => {
  let calm = 0
  for (let i = 0; i < 400; i += 1) {
    const dna = avatarFromSeed(`calm-${i}`)
    if (dna.accessory === 'none' && dna.outfit === 'none' && dna.eye === 'pill') calm += 1
  }
  assert.equal(calm, 400, 'all seeded avatars stay prop-free')
})

test('resolveWoolVariant maps legacy silhouettes to the 4 core wool shapes', () => {
  assert.equal(resolveWoolVariant('classic'), 'classic')
  assert.equal(resolveWoolVariant('chubby'), 'chubby')
  assert.equal(resolveWoolVariant('mecha'), 'mecha')
  assert.equal(resolveWoolVariant('cat'), 'cat')
  assert.equal(resolveWoolVariant('cloud'), 'chubby')
  assert.equal(resolveWoolVariant('flame'), 'classic')
  assert.equal(resolveWoolVariant('octo'), 'classic')
  assert.equal(resolveWoolVariant('horn'), 'cat')
  assert.equal(resolveWoolVariant('unknown'), 'classic')
  assert.deepEqual(normalizeCoreAvatarDna({ variant: 'horn', accessory: 'crown', outfit: 'cape', eye: 'wink' }), {
    variant: 'cat',
    accessory: 'none',
    outfit: 'none',
    eye: 'pill',
  })
})

test('randomAvatarDna draws a valid avatar from the supplied generator', () => {
  let n = 0
  const rng = () => ((n += 0.137) % 1)
  const dna = randomAvatarDna(rng)
  assert.deepEqual(parseAvatarShape(encodeAvatarShape(dna)), dna)
})

test('resolveAvatarDna prefers the stored code and falls back to the Bot id', () => {
  const stored = { id: 'b1', avatar: { shape: 'g1:cat.halo.scarf.happy' } }
  assert.deepEqual(resolveAvatarDna(stored), {
    variant: 'cat', accessory: 'halo', outfit: 'scarf', eye: 'happy',
  })
  const legacy = { id: 'b2' }
  assert.deepEqual(resolveAvatarDna(legacy), avatarFromSeed('b2'))
  const corrupt = { id: 'b3', avatar: { shape: 'g1:broken' } }
  assert.deepEqual(resolveAvatarDna(corrupt), avatarFromSeed('b3'))
  assert.equal(avatarShapeForBot(legacy), encodeAvatarShape(avatarFromSeed('b2')))
})
