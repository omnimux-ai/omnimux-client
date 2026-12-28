import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { MODELS_LIST_TOOL_NAME, mountCatalogModelsTool } from './models-tool.js'
import { buildModelCatalog } from './list.js'
import { readBundledSnapshot } from './cloud/bundled.js'
import { resetCurrentSnapshotResolver } from './cloud/current.js'
import { apply } from '../host/apply.js'

afterEach(() => {
  resetCurrentSnapshotResolver()
})

function collectUndefinedPaths(value, prefix = 'root') {
  if (value === undefined) return [prefix]
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => collectUndefinedPaths(item, `${prefix}[${index}]`))
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, val]) => collectUndefinedPaths(val, `${prefix}.${key}`))
  }
  return []
}

function registerTool({ listCatalog, gate } = {}) {
  const registered = []
  mountCatalogModelsTool(
    { tools: { register: (tool) => registered.push(tool) } },
    {
      listCatalog: listCatalog ?? (() => buildModelCatalog({ env: {}, snapshot: readBundledSnapshot().snapshot })),
      gate,
      jsonOut: { type: 'object' },
    },
  )
  return registered[0]
}

describe('omnimux_models_list read-only catalog tool', () => {
  it('mounts cleanly via apply() and obeys gate disablement', () => {
    const enabledTools = {}
    apply({
      tools: { register: (tool) => { enabledTools[tool.name] = tool } },
      provide() {},
      get() { return undefined },
    }, { official: { mount: false }, catalog: { remote: false } })
    assert.ok(enabledTools[MODELS_LIST_TOOL_NAME])

    const disabledTools = {}
    apply({
      tools: { register: (tool) => { disabledTools[tool.name] = tool } },
      provide() {},
      get() { return undefined },
    }, { official: { mount: false }, catalog: { remote: false }, gate: { tools: { [MODELS_LIST_TOOL_NAME]: false } } })
    assert.equal(disabledTools[MODELS_LIST_TOOL_NAME], undefined)
  })

  it('keeps tool declaration schema compact (< 700 chars)', () => {
    const tool = registerTool()
    const serialized = JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })
    assert.ok(serialized.length < 700, `expected < 700 chars, got ${serialized.length}`)
  })

  it('returns live defaults, ready models, operations, and channel groups with zero undefined values', async () => {
    const liveCatalog = buildModelCatalog({
      env: {},
      snapshot: readBundledSnapshot().snapshot,
      settingsDefaults: { defaultImageModel: 'gpt-image-2.5', defaultVideoModel: 'retired-video' },
    })
    const tool = registerTool({ listCatalog: () => liveCatalog })

    const all = await tool.execute({})
    assert.deepEqual(collectUndefinedPaths(all), [])
    assert.equal(all.defaults.image.modelId, liveCatalog.defaults.image)
    assert.equal(all.defaults.image.source, 'user')
    assert.equal(all.defaults.video.savedUnavailable, true)
    assert.equal(all.defaults.video.savedModelId, 'retired-video')
    assert.ok(all.models.some((m) => m.id === 'gpt-image-2.5' && Array.isArray(m.groups) && m.groups.length > 0))

    const videoOnly = await tool.execute({ kind: 'video', include_groups: false })
    assert.deepEqual(collectUndefinedPaths(videoOnly), [])
    assert.ok(videoOnly.models.length > 0)
    assert.ok(videoOnly.models.every((m) => m.kind === 'video' && m.groups === undefined))
    assert.deepEqual(Object.keys(videoOnly.defaults), ['video'])

    const multiRefOnly = await tool.execute({ kind: 'image', operation: 'multi_reference' })
    assert.deepEqual(collectUndefinedPaths(multiRefOnly), [])
    assert.ok(multiRefOnly.models.every((m) => m.operations.includes('multi_reference')))

    const fromNull = await tool.execute(null)
    assert.deepEqual(collectUndefinedPaths(fromNull), [])
    assert.ok(fromNull.models.length > 0)
    assert.equal(all.defaults.analysis.modelId, liveCatalog.defaults.analysis)
    assert.equal('toolModel' in all, false)

    const textWithTool = registerTool({ listCatalog: () => ({ ...liveCatalog, toolModel: 'omnimux:gemini-4-argon' }) })
    const textRes = await textWithTool.execute({ kind: 'text' })
    assert.deepEqual(collectUndefinedPaths(textRes), [])
    assert.deepEqual(Object.keys(textRes.defaults).sort(), ['analysis', 'text'])
    assert.equal(textRes.toolModel, 'omnimux:gemini-4-argon')
  })
})
