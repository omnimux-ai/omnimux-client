import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  collectByokChannelGroups,
  isByokProviderVerifiedAndCapReady,
  synthesizeExplicitByokGroup,
} from './byok-channels.js'
import { comparatorFor, pointsOf } from './channel-ranking.js'
import { parseModelAndGroup } from './id-universe.js'
import {
  computeGenerationSourceVersion,
  GENERATION_MAPPING_SOURCE_PATHS,
} from '../../media/generation-mapping.js'

describe('channel serving extracted modules (byok-channels & channel-ranking)', () => {
  it('re-exports canonical parseModelAndGroup from id-universe with normalization', () => {
    assert.deepEqual(parseModelAndGroup('  seedance-2.0@standard  '), {
      modelId: 'seedance-2-0',
      group: 'standard',
    })
  })

  it('validates byokProviders items across verified, saveState, capabilities, flags, models, and custom endpoints', () => {
    assert.equal(isByokProviderVerifiedAndCapReady('fal', 'image', null), false)
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'image', {
        byokProviders: [{ provider: 'fal', verified: true, saveState: 'pending', capabilities: ['image'] }],
      }),
      false,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'video', {
        byokProviders: [{ provider: 'fal', verified: true, capabilities: ['image'] }],
      }),
      false,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'video', {
        byokProviders: [{ provider: 'fal', verified: true, runtimeMediaVideo: true }],
      }),
      true,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'image', {
        byokProviders: [{ provider: 'fal', verified: true, models: { image: 'fal-ai/flux' } }],
      }),
      true,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('custom', 'image', {
        byokProviders: [{ provider: 'custom', verified: true, endpoint: 'ftp://invalid.example', capabilities: ['image'] }],
      }),
      false,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('custom', 'image', {
        byokProviders: [{ provider: 'custom', verified: true, endpoint: 'https://relay.example.invalid/v1', capabilities: ['image'] }],
      }),
      true,
    )
  })

  it('respects scenarioBindings and runtimeMediaProvider legacy fallback rules', () => {
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'image', {
        runtimeKeyVerified: true,
        runtimeMediaImage: true,
      }),
      true,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', '', {
        runtimeKeyVerified: true,
        runtimeMediaImage: false,
        runtimeMediaVideo: false,
        runtimeMediaAudio: false,
      }),
      true,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'image', {
        scenarioBindings: {},
        runtimeKeyVerified: true,
        runtimeMediaImage: true,
      }),
      false,
    )
    assert.equal(
      isByokProviderVerifiedAndCapReady('fal', 'image', {
        runtimeKeyVerified: true,
        runtimeMediaProvider: null,
        runtimeMediaImage: true,
      }),
      false,
    )
  })

  it('collects deduplicated BYOK groups and synthesizes explicit BYOK requests fail-closed', () => {
    const runtimeSettings = {
      byokProviders: [
        {
          provider: 'fal',
          verified: true,
          capabilities: ['image'],
          constraints: { inputs: { image: { max: 4 } } },
        },
        {
          provider: 'custom',
          verified: true,
          endpoint: 'http://localhost:8080',
          capabilities: ['image'],
        },
      ],
    }

    const collected = collectByokChannelGroups('image', runtimeSettings, ['byok-fal'])
    assert.equal(collected.length, 1)
    assert.equal(collected[0].id, 'byok-custom')

    assert.equal(synthesizeExplicitByokGroup('byok-custom', 'gpt-image-2.5', null, []), null)
    assert.equal(
      synthesizeExplicitByokGroup('byok-custom', 'gpt-image-2.5', {
        byokProviders: [{ provider: 'custom', verified: true, endpoint: 'not-http', capabilities: ['image'] }],
      }, []),
      null,
    )
    const synthesized = synthesizeExplicitByokGroup('byok-fal', 'gpt-image-2.5', runtimeSettings, [])
    assert.equal(synthesized?.id, 'byok-fal')
    assert.deepEqual(synthesized?.constraints, { inputs: { image: { max: 4 } } })
  })

  it('ranks groups via pointsOf priority and comparatorFor strategies', () => {
    assert.equal(pointsOf({ pricing: { sortWeight: 5, pointsEstimate: 99, pointsRange: { min: 10 }, groupRatio: 2 } }), 5)
    assert.equal(pointsOf({ pricing: { pointsEstimate: 42, pointsRange: { min: 10 }, groupRatio: 2 } }), 42)
    assert.equal(pointsOf({ pricing: { pointsRange: { min: 18 }, groupRatio: 2 } }), 18)
    assert.equal(pointsOf({ pricing: { groupRatio: 1.5 } }), 1500)
    assert.equal(pointsOf({ pricing: {} }), null)

    const slow = { id: 'slow', sla: { stability24h: 99, avgWaitTimeSec: 50 }, pricing: { pointsEstimate: 10 } }
    const fast = { id: 'fast', sla: { stability24h: 99, avgWaitTimeSec: 10 }, pricing: { pointsEstimate: 50 } }
    const unpriced = { id: 'unpriced', sla: { stability24h: 100, avgWaitTimeSec: 1 }, pricing: {} }

    const byStab = [slow, fast].sort(comparatorFor('stability_first'))
    assert.deepEqual(byStab.map((g) => g.id), ['fast', 'slow'])

    const byCost = [unpriced, fast, slow].sort(comparatorFor('cost_first'))
    assert.deepEqual(byCost.map((g) => g.id), ['slow', 'fast', 'unpriced'])

    const snapshot = { groups: { auto: ['fast', 'slow'] } }
    const byAuto = [unpriced, slow, fast].sort(comparatorFor('auto', snapshot))
    assert.deepEqual(byAuto.map((g) => g.id), ['fast', 'slow', 'unpriced'])
  })

  it('includes byok-channels.js and channel-ranking.js in GENERATION_MAPPING_SOURCE_PATHS and detects edits', () => {
    assert.ok(GENERATION_MAPPING_SOURCE_PATHS.includes('catalog/serving/byok-channels.js'))
    assert.ok(GENERATION_MAPPING_SOURCE_PATHS.includes('catalog/serving/channel-ranking.js'))

    const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-b510-ver-'))
    const scratchSrc = path.join(scratchRoot, 'src')
    const scratchLib = path.join(scratchRoot, 'lib')
    try {
      fs.cpSync(fileURLToPath(new URL('../../', import.meta.url)), scratchSrc, { recursive: true })
      fs.cpSync(fileURLToPath(new URL('../../../lib/', import.meta.url)), scratchLib, { recursive: true })
      const baseUrl = pathToFileURL(`${scratchSrc}/`)
      const baseline = computeGenerationSourceVersion(baseUrl)
      assert.match(baseline ?? '', /^[a-f0-9]{64}$/)

      for (const relPath of ['catalog/serving/byok-channels.js', 'catalog/serving/channel-ranking.js']) {
        const target = path.join(scratchSrc, relPath)
        const original = fs.readFileSync(target)
        fs.writeFileSync(target, Buffer.concat([original, Buffer.from('\n')]))
        const mutated = computeGenerationSourceVersion(baseUrl)
        assert.notEqual(mutated, baseline, `expected sourceVersion to change when ${relPath} mutates`)
        fs.writeFileSync(target, original)
      }
    } finally {
      fs.rmSync(scratchRoot, { recursive: true, force: true })
    }
  })
})
