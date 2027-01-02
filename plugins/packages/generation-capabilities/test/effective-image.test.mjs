import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { projectMediaParameterDomains } from '../src/index.js'

describe('projectMediaParameterDomains (image effectiveOperations)', () => {
  const wideModel = {
    id: 'gpt-image-2.6',
    parameters: {
      aspectRatio: {
        options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
        defaultValue: 'auto',
      },
      resolution: {
        options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }],
        defaultValue: '1K',
      },
    },
    operations: [
      {
        id: 'image_to_image',
        listed: true,
        output: { type: 'image' },
        parameters: {
          aspectRatio: {
            options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
            defaultValue: 'auto',
          },
          resolution: {
            options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }],
            defaultValue: '1K',
          },
        },
      },
    ],
  }

  it('narrows image parameters strictly from channel.effectiveOperations without leaking wide model schema', () => {
    const economyChannel = {
      id: 'gpt-image-2.6-eco',
      effectiveOperations: [
        {
          id: 'text_to_image',
          listed: true,
          output: { type: 'image' },
          parameters: {
            aspectRatio: {
              options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
              defaultValue: 'auto',
            },
            resolution: {
              options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }],
              defaultValue: '1K',
            },
          },
        },
        {
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          parameters: {
            aspectRatio: {
              options: [{ value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
              defaultValue: '1:1',
            },
            resolution: {
              options: [{ value: '2K', label: '2K' }],
              defaultValue: '2K',
            },
          },
        },
      ],
    }

    const i2i = projectMediaParameterDomains({
      kind: 'image',
      model: wideModel,
      channel: economyChannel,
      operationId: 'image_to_image',
    })
    assert.equal(i2i.isGrouped, true)
    assert.equal(i2i.operationId, 'image_to_image')
    assert.deepEqual(i2i.operations, ['text_to_image', 'image_to_image'])
    assert.deepEqual(i2i.aspectRatio.options.map((o) => o.value), ['1:1', '16:9'])
    assert.equal(i2i.aspectRatio.defaultValue, '1:1')
    assert.deepEqual(i2i.resolution.options.map((o) => o.value), ['2K'])
    assert.equal(i2i.resolution.readOnly, true)
    assert.equal(i2i.resolution.defaultValue, '2K')
    assert.equal(i2i.quality.declared, false)

    const t2i = projectMediaParameterDomains({
      kind: 'image',
      model: wideModel,
      channel: economyChannel,
      operationId: 'text_to_image',
    })
    assert.deepEqual(t2i.aspectRatio.options.map((o) => o.value), ['auto', '1:1', '16:9'])
    assert.equal(t2i.aspectRatio.defaultValue, 'auto')
  })

  it('falls back to wide model schema when channel has no effectiveOperations', () => {
    const legacy = projectMediaParameterDomains({
      kind: 'image',
      model: wideModel,
      channel: { id: 'legacy-compat' },
      operationId: 'image_to_image',
    })
    assert.equal(legacy.isGrouped, undefined)
    assert.deepEqual(legacy.aspectRatio.options.map((o) => o.value), ['auto', '1:1', '16:9'])
  })
})
