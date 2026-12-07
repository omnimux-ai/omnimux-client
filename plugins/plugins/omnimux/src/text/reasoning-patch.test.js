import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { CHAT_MODEL_IDS } from './catalog.js'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { usableSnapshotModels } from '../catalog/cloud/view.js'
import { composeComposerModels, isRouteReasoningCompatible } from '../catalog/composer-list.js'
import { buildModelCatalog } from '../catalog/list.js'
import { getContractIndex, resolveModelId } from '../catalog/contract/index.js'

const patchPath = join(dirname(fileURLToPath(import.meta.url)), '../../cordis.patch.yml')
const contractIndex = getContractIndex()

/**
 * Split the llm-pi-ai model list into per-id blocks so structural checks
 * report the exact failing id.
 * @param {string} text
 */
function modelBlocks(text) {
  const start = text.indexOf('\n- id: llm-pi-ai\n')
  assert.notEqual(start, -1, 'cordis.patch.yml has no llm-pi-ai row')
  const modelsAt = text.indexOf('\n        models:\n', start)
  assert.notEqual(modelsAt, -1, 'llm-pi-ai row has no models list')
  const slice = text.slice(modelsAt)
  const parts = slice.split(/\n          - id: /).slice(1)
  return parts.map((part) => {
    const nl = part.indexOf('\n')
    const id = (nl === -1 ? part : part.slice(0, nl)).trim()
    return { id, body: part }
  })
}

describe('omnimux patch reasoning offer', () => {
  const text = readFileSync(patchPath, 'utf8')
  const blocks = modelBlocks(text)
  const doc = parse(text)
  const piAiRow = doc.find((row) => row && row.id === 'llm-pi-ai')
  const omnimuxProfile = piAiRow?.config?.providers?.omnimux
  const parsedModels = Array.isArray(omnimuxProfile?.models) ? omnimuxProfile.models : []
  const byCanonicalId = new Map()
  const byCanonicalModel = new Map()
  for (const row of blocks) {
    const canonical = resolveModelId(contractIndex, row.id)
    assert.ok(canonical, `cordis.patch.yml model ${row.id} is neither a contract model nor a declared alias`)
    assert.equal(byCanonicalId.has(canonical), false, `cordis.patch.yml declares ${canonical} twice`)
    byCanonicalId.set(canonical, row.body)
    byCanonicalModel.set(canonical, parsedModels.find((item) => item && item.id === row.id))
  }

  it('omits route-level reasoning on providers.omnimux so heterogeneous models stay callable', () => {
    assert.ok(omnimuxProfile, 'cordis.patch.yml must declare providers.omnimux')
    assert.equal(Object.hasOwn(omnimuxProfile, 'reasoning'), false)
    assert.doesNotMatch(text, /\n\s+reasoning:\s*/)
  })

  it('aligns per-model reasoningEfforts on every patch row with the bundled gateway contract', () => {
    const read = readBundledSnapshot()
    assert.ok(read.snapshot, 'bundled gateway snapshot must be readable')
    const snapshotModels = usableSnapshotModels(read.snapshot)
    for (const id of CHAT_MODEL_IDS) {
      const row = byCanonicalModel.get(id)
      assert.ok(row, `patch is missing chat-directory model ${id}`)
      const expected = snapshotModels.get(id)?.contract?.reasoning_efforts ?? undefined
      assert.deepEqual(row.reasoningEfforts, expected, `${id} reasoningEfforts must match bundled gateway contract`)
    }
    const gemini = byCanonicalModel.get('gemini-3.8-flash')
    assert.deepEqual(gemini?.reasoningEfforts, { low: 'low', medium: 'medium', high: 'high' })
    assert.equal(Object.hasOwn(gemini?.reasoningEfforts ?? {}, 'max'), false)
    assert.equal(Object.hasOwn(gemini?.reasoningEfforts ?? {}, 'off'), false)
  })

  it('keeps the composed bundled composer models compatible with the route reasoning configuration', () => {
    const read = readBundledSnapshot()
    const catalog = buildModelCatalog({ env: {}, snapshot: read.snapshot, snapshotSource: 'bundled' })
    const composed = composeComposerModels({
      hubText: catalog.text,
      shippedModels: parsedModels,
    })
    assert.ok(composed.some((row) => row.id === 'seed-evolving'), 'bundled catalog should expose seed-evolving in composer')
    assert.equal(isRouteReasoningCompatible(composed, omnimuxProfile?.reasoning), true)
    assert.equal(isRouteReasoningCompatible(composed, 'max'), false)
  })

  it('declares no Off mapping now that no listed model can disable thinking', () => {
    // gpt-5.6-sol / deepseek-v4-* 已不在路由声明里；唯一现役 gemini 不提供 Off。
    assert.doesNotMatch(text, /'off':/)
    assert.doesNotMatch(byCanonicalId.get('gemini-3.8-flash') ?? '', /'off':/, 'gemini must not offer Off')
  })
})
