import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { analyzePersonaDiversity, matchesHostOs, normalizePersonaOsFamily, pickDiversePersona } from './persona-picker.js'

const SAMPLE_PERSONAS = [
  { id: 'mac-m1-1440', os: 'macOS', gpu: 'Apple M1', screen: [1440, 900], weight: 0.4 },
  { id: 'mac-m1-alt', os: 'macOS', gpu: 'Apple M1', screen: [1440, 900], weight: 0.3 },
  { id: 'mac-m3-1512', os: 'macOS', gpu: 'Apple M3', screen: [1512, 982], weight: 0.2 },
  { id: 'win-rtx-3060', os: 'Windows', gpu: 'NVIDIA RTX 3060', screen: [1920, 1080], weight: 0.5 },
]

describe('persona-picker diversity and host OS matching', () => {
  it('matches host OS family and falls back explicitly when none exist', () => {
    assert.equal(matchesHostOs(SAMPLE_PERSONAS[0], 'darwin'), true)
    assert.equal(matchesHostOs(SAMPLE_PERSONAS[3], 'darwin'), false)
    assert.equal(matchesHostOs(SAMPLE_PERSONAS[3], 'win32'), true)
    assert.equal(matchesHostOs({ id: 'win11' }, 'win32'), true)
    assert.equal(matchesHostOs({ id: 'mac14' }, 'darwin'), true)
    assert.equal(matchesHostOs({ id: 'twin-linux' }, 'win32'), false)
    assert.equal(matchesHostOs({ id: 'twin-linux' }, 'linux'), true)
    assert.equal(matchesHostOs({ id: 'macaroni' }, 'darwin'), false)

    for (const macId of ['osx', 'osx14', 'OS X 10.15', 'macos15']) {
      assert.equal(normalizePersonaOsFamily('', macId), 'macos', macId)
      assert.equal(matchesHostOs({ id: macId }, 'darwin'), true, macId)
    }
    for (const nonMacId of ['chaos x', 'boss x', 'os xtreme', 'posxd']) {
      assert.equal(normalizePersonaOsFamily('', nonMacId), 'unknown', nonMacId)
      assert.equal(matchesHostOs({ id: nonMacId }, 'darwin'), false, nonMacId)
    }

    const fallback = pickDiversePersona({
      personas: [SAMPLE_PERSONAS[3]],
      profiles: [],
      platform: 'darwin',
      rng: () => 0.1,
    })
    assert.equal(fallback.personaId, 'win-rtx-3060')
    assert.equal(fallback.hostOsMismatch, true)
  })

  it('prefers least-used persona_id then least-used (gpu|screen) hardware tuple', () => {
    // mac-m1-1440 used once, so its hardware tuple (Apple M1|1440x900) is already used once.
    // Between unused mac-m1-alt (tuple used 1x) and mac-m3-1512 (tuple used 0x), must pick mac-m3-1512!
    const picked = pickDiversePersona({
      personas: SAMPLE_PERSONAS,
      profiles: [{ id: 'p1', persona_id: 'mac-m1-1440' }],
      platform: 'darwin',
      rng: () => 0.0,
    })
    assert.equal(picked.personaId, 'mac-m3-1512')
    assert.equal(picked.hostOsMismatch, false)
    assert.equal(picked.usedCount, 0)
    assert.equal(picked.poolExhausted, false)
  })

  it('reports poolExhausted when every host-OS persona is already used and weights selection', () => {
    const profiles = [
      { id: 'p1', persona_id: 'mac-m1-1440' },
      { id: 'p2', persona_id: 'mac-m1-alt' },
      { id: 'p3', persona_id: 'mac-m3-1512' },
      { id: 'p4', persona_id: 'mac-m3-alt' },
    ]
    const weightedPersonas = [
      ...SAMPLE_PERSONAS,
      { id: 'mac-m3-alt', os: 'macOS', gpu: 'Apple M3', screen: [1512, 982], weight: 0.1 },
    ]
    const lowRoll = pickDiversePersona({ personas: weightedPersonas, profiles, platform: 'darwin', rng: () => 0.01 })
    assert.equal(lowRoll.poolExhausted, true)
    assert.equal(lowRoll.usedCount, 1)
    assert.equal(lowRoll.personaId, 'mac-m1-1440')

    const highRoll = pickDiversePersona({ personas: weightedPersonas, profiles, platform: 'darwin', rng: () => 0.99 })
    assert.equal(highRoll.personaId, 'mac-m3-alt')
  })

  it('computes collision pairs and flags concentration warnings accurately', () => {
    const concentrated = analyzePersonaDiversity({
      personas: SAMPLE_PERSONAS,
      profiles: [
        { id: 'p1', persona_id: 'mac-m1-1440' },
        { id: 'p2', persona_id: 'mac-m1-1440' },
        { id: 'p3', persona_id: 'mac-m1-1440' },
        { id: 'p4', persona_id: 'mac-m3-1512' },
      ],
      accounts: [
        { id: 'a1', profileId: 'p1', status: 'active', runtimeKind: 'browser' },
        { id: 'a2', profileId: 'p2', status: 'active', runtimeKind: 'browser' },
        { id: 'a3', profileId: 'p3', status: 'active', runtimeKind: 'browser' },
        { id: 'a4', profileId: 'p4', status: 'active', runtimeKind: 'browser' },
      ],
      platform: 'darwin',
    })
    assert.equal(concentrated.totalProfiles, 4)
    assert.equal(concentrated.uniquePersonasUsed, 2)
    assert.equal(concentrated.topPersonaShare, 0.75)
    assert.equal(concentrated.collisionPairs, 3)
    assert.equal(concentrated.concentrationWarning, true)

    const diverse = analyzePersonaDiversity({
      personas: SAMPLE_PERSONAS,
      profiles: [
        { id: 'p1', persona_id: 'mac-m1-1440' },
        { id: 'p2', persona_id: 'mac-m1-alt' },
        { id: 'p3', persona_id: 'mac-m3-1512' },
      ],
      platform: 'darwin',
    })
    assert.equal(diverse.collisionPairs, 0)
    assert.equal(diverse.concentrationWarning, false)
  })
})
