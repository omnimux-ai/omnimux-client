import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatModelCapabilityDesc,
  imageParameterOptions,
  parseCatalogToCascade,
} from './MediaViewerComposerData.js'

describe('MediaViewer effective_image support', () => {
  const imageRow = {
    id: 'gpt-image-2.6',
    label: 'GPT Image 2.6',
    family: 'openai',
    effectiveImageVersion: 'abcdef0123456789',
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
    channelGroups: [
      {
        id: 'default',
        label: '标准版',
        wireGroup: 'default',
        default: true,
        enabled: true,
        effectiveVersion: 'abcdef0123456789',
        effectiveOperations: [
          {
            id: 'text_to_image',
            listed: true,
            output: { type: 'image' },
            parameters: {
              aspectRatio: {
                options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }],
                defaultValue: 'auto',
              },
            },
          },
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            parameters: {
              aspectRatio: {
                options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }],
                defaultValue: 'auto',
              },
            },
          },
        ],
      },
      {
        id: 'gpt-image-2.6-eco',
        label: '经济版',
        wireGroup: 'gpt-image-2.6-eco',
        enabled: true,
        effectiveVersion: 'abcdef0123456789',
        effectiveOperations: [
          {
            id: 'text_to_image',
            listed: true,
            output: { type: 'image' },
            parameters: {
              aspectRatio: {
                options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }],
                defaultValue: 'auto',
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
      },
    ],
  }

  it('preserves effectiveImageVersion and hides auto on economy image_to_image', () => {
    const cascade = parseCatalogToCascade([imageRow], 'image')
    const model = cascade[0].models[0]
    assert.equal(model.effectiveImageVersion, 'abcdef0123456789')
    assert.equal(model.effectiveVideoVersion, undefined)

    const standard = model.channels[0]
    const economy = model.channels[1]

    const stdI2I = imageParameterOptions(model, standard, 'image_to_image')
    assert.deepEqual(stdI2I.aspectRatio.options.map((o) => o.value), ['auto', '1:1'])
    assert.equal(stdI2I.aspectRatio.defaultValue, 'auto')

    const ecoI2I = imageParameterOptions(model, economy, 'image_to_image')
    assert.deepEqual(ecoI2I.aspectRatio.options.map((o) => o.value), ['1:1', '16:9'])
    assert.equal(ecoI2I.aspectRatio.defaultValue, '1:1')
    assert.deepEqual(ecoI2I.resolution.options.map((o) => o.value), ['2K'])
  })

  it('does not misclassify image models with effectiveOperations as video', () => {
    const cascade = parseCatalogToCascade([imageRow])
    const model = cascade[0].models[0]
    assert.equal(formatModelCapabilityDesc({ model, channel: model.channels[0] }), '')
  })
})
