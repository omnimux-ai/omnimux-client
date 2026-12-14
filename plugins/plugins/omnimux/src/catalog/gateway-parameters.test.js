import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { localInputSlot, parseGatewayInputGroups } from './gateway-inputs.js'
import { localParameterDefinitions, resolutionFromOutputSizes } from './gateway-parameters.js'
import { inheritVariantMediaLimits, transportConsumesSlot } from './gateway-effective-video.js'

describe('gateway-contract decomposed parameter, input, and video variant helpers', () => {
  it('localParameterDefinitions filters quality aliases, maps names, sets positive min defaults, and skips seed', () => {
    const defs = localParameterDefinitions([
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9', '9:16'], default: '16:9' },
      { name: 'resolution', type: 'enum', enum: ['1K', '2K'], default: '1K' },
      { name: 'quality', type: 'enum', enum: ['1K', '2K'] },
      { name: 'generate_audio', type: 'boolean', enum: [true, false], required: true },
      { name: 'duration', type: 'integer', enum: [4, 8] },
      { name: 'seed', type: 'integer', minimum: 0, maximum: 100 },
    ], true)

    assert.equal(Object.hasOwn(defs, 'quality'), false)
    assert.equal(defs.aspectRatio.defaultValue, '16:9')
    assert.deepEqual(defs.sound, {
      required: true,
      type: 'boolean',
      options: [{ value: true, label: '开启' }, { value: false, label: '关闭' }],
      supported: true,
    })
    assert.equal(defs.duration.defaultValue, 4)
    assert.equal(defs.seed.defaultValue, undefined)
  })

  it('resolutionFromOutputSizes preserves multi-tier K labels and maps pixel lists to 1K', () => {
    assert.deepEqual(resolutionFromOutputSizes(['1k', '2k', '4k'], '2k'), {
      type: 'string',
      options: [
        { value: '1K', label: '1K' },
        { value: '2K', label: '2K' },
        { value: '4K', label: '4K' },
      ],
      defaultValue: '2K',
      caseInsensitive: true,
    })
    assert.deepEqual(resolutionFromOutputSizes(['1024x1024', '1536x1024']), {
      type: 'string',
      options: [{ value: '1K', label: '1K' }],
      defaultValue: '1K',
      caseInsensitive: true,
    })
  })

  it('localInputSlot and parseGatewayInputGroups canonicalize document slots and translate minTotal', () => {
    const fileSlot = localInputSlot({ slot: 'file', type: 'file', required: true })
    const urlSlot = localInputSlot({ slot: 'url', type: 'url', required: true })
    const pdfSlot = localInputSlot({ slot: 'attachment', type: 'pdf', required: true })

    assert.equal(fileSlot.slot, 'file_url')
    assert.equal(fileSlot.source, 'node_field')
    assert.equal(urlSlot.slot, 'link_url')
    assert.equal(urlSlot.source, 'node_field')
    assert.equal(pdfSlot.slot, 'attachment')
    assert.equal(pdfSlot.source, 'upstream_edge')

    const ok = parseGatewayInputGroups(
      [{ slots: ['file', 'url'], minTotal: 1, hint: 'upload or link' }],
      [fileSlot, urlSlot],
    )
    assert.deepEqual(ok, {
      ok: true,
      inputGroups: [{ slots: ['file_url', 'link_url'], min: 1, hint: 'upload or link' }],
    })
    assert.deepEqual(parseGatewayInputGroups([{ slots: ['file', 'file_url'], minTotal: 1 }], [fileSlot]), { ok: false })
  })

  it('transportConsumesSlot and inheritVariantMediaLimits enforce video protocol slots without loosening variant limits', () => {
    assert.equal(
      transportConsumesSlot({ id: 'end_frame' }, 'video_generations', { type: 'image', role: 'last_frame', max: 1 }),
      true,
    )
    assert.equal(
      transportConsumesSlot({ id: 'end_frame' }, 'openai_video', { type: 'image', role: 'last_frame', max: 1 }),
      false,
    )

    const enriched = inheritVariantMediaLimits(
      {
        id: 'first_frame',
        output: { formats: [] },
        inputs: [{ slot: 'first_frame', type: 'image', role: 'first_frame', min: 1, max: 1, maxSizeMb: 5 }],
      },
      [
        {
          id: 'first_frame',
          output: { formats: ['mp4'] },
          inputs: [{
            slot: 'first_frame',
            type: 'image',
            role: 'first_frame',
            allowedMimes: ['image/png', 'image/jpeg'],
            maxSizeMb: 20,
            maxSizeExclusive: true,
          }],
        },
      ],
    )
    assert.deepEqual(enriched.output.formats, ['mp4'])
    assert.deepEqual(enriched.inputs[0].allowedMimes, ['image/png', 'image/jpeg'])
    assert.equal(enriched.inputs[0].maxSizeMb, 5)
    assert.equal(enriched.inputs[0].maxSizeExclusive, true)
  })
})
