import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildRoleCatalogView,
  clampMotionParams,
  resolveEffectiveRoleConfig,
} from './model-eligibility.js'

function fixtureCatalog() {
  return {
    defaults: {
      image: 'gpt-image-2.5',
      video: 'seedance-2-5',
      text: 'gemini-3.8-flash',
      analysis: 'gemini-3.8-flash',
    },
    defaultsByOperation: {
      text_to_image: 'gpt-image-2.5',
      text_to_video: 'seedance-2-5',
      vision_chat: 'gemini-3.8-flash',
    },
    image: [
      {
        id: 'gpt-image-2.5',
        label: 'GPT Image 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: {
          modalities: ['text', 'image'],
          referenceImages: { min: 0, max: 4 },
        },
        operations: [
          {
            id: 'text_to_image',
            listed: true,
            inputs: [],
            parameters: { aspectRatio: { values: ['3:4', '16:9'] }, resolution: { values: ['1K', '2K'] } },
          },
          {
            id: 'image_to_image',
            listed: true,
            inputs: [{ type: 'image', role: 'reference', max: 4 }],
          },
        ],
        channelGroups: [
          { id: 'default', wireGroup: 'default', label: 'Standard', default: true, enabled: true },
          { id: 'gpt-image-2.5-economy', wireGroup: 'gpt-image-2.5-economy', label: 'Economy', enabled: true },
        ],
      },
      {
        id: 'retired-image',
        label: 'Retired Image',
        selectable: false,
        visible: false,
        executionStatus: 'unsupported',
        operations: [],
        channelGroups: [],
      },
    ],
    video: [
      {
        id: 'seedance-2-5',
        label: 'Seedance 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: {
          modalities: ['text', 'image', 'video'],
          referenceImages: { min: 0, max: 4 },
          referenceVideos: { min: 0, max: 1 },
        },
        operations: [
          {
            id: 'video_reference',
            listed: true,
            inputs: [
              { type: 'image', role: 'reference', max: 4 },
              { type: 'video', role: 'reference', max: 1 },
            ],
            parameters: {
              aspectRatio: { values: ['9:16', '16:9'] },
              duration: { values: [5, 10] },
              sound: { type: 'boolean' },
            },
          },
        ],
        channelGroups: [
          {
            id: 'seedance-2-5-720p',
            wireGroup: 'seedance-2-5-720p',
            label: '720p',
            default: true,
            enabled: true,
            constraints: { parameters: { resolution: { fixed: '720p' } } },
          },
          {
            id: 'seedance-2-5-480p',
            wireGroup: 'seedance-2-5-480p',
            label: '480p',
            enabled: true,
            constraints: { parameters: { resolution: { fixed: '480p' } } },
          },
        ],
      },
    ],
    text: [
      {
        id: 'deepseek-reasoner',
        label: 'DeepSeek R1',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text'] },
        operations: [{ id: 'chat', listed: true }],
        channelGroups: [{ id: 'deepseek-official', wireGroup: 'deepseek-official', label: 'Official', default: true, enabled: true }],
      },
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini Flash',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'] },
        operations: [{ id: 'vision_chat', listed: true }],
        channelGroups: [{ id: 'default', wireGroup: 'default', label: 'Standard', default: true, enabled: true }],
      },
    ],
  }
}

describe('omnimux-influencer Hub model eligibility & resolution', () => {
  it('excludes unselectable/unsupported rows and prioritizes vision models for recreatePlanner', () => {
    const view = buildRoleCatalogView(fixtureCatalog())
    assert.deepEqual(view.sheetImage.map((m) => m.id), ['gpt-image-2.5'])
    assert.deepEqual(view.recreateImage.map((m) => m.id), ['gpt-image-2.5'])
    assert.deepEqual(view.motionVideo.map((m) => m.id), ['seedance-2-5'])
    assert.deepEqual(view.recreatePlanner.map((m) => m.id), ['gemini-3.8-flash'])
    assert.equal(view.motionPlanner[0].id, 'gemini-3.8-flash')
  })

  it('surfaces delisted status with recommended fallback when saved model disappears from catalog', () => {
    const res = resolveEffectiveRoleConfig(
      {
        motionVideo: { model: 'legacy-removed-video', group: 'old-group' },
        sheetImage: { model: 'gpt-image-2.5', group: 'gpt-image-2.5-economy' },
      },
      fixtureCatalog(),
    )

    assert.equal(res.roles.motionVideo.status, 'delisted')
    assert.equal(res.roles.motionVideo.configuredModel, 'legacy-removed-video')
    assert.equal(res.roles.motionVideo.effectiveModel, 'seedance-2-5')
    assert.equal(res.roles.sheetImage.status, 'selected')
    assert.equal(res.roles.sheetImage.effectiveGroup, 'gpt-image-2.5-economy')
  })

  it('clamps out-of-range resolution and unsupported parameters against group constraints', () => {
    const res = resolveEffectiveRoleConfig(
      { motionVideo: { model: 'seedance-2-5', group: 'seedance-2-5-480p' } },
      fixtureCatalog(),
    )
    assert.deepEqual(res.roles.motionVideo.constraints.resolutions, ['480p'])
    const clamped = clampMotionParams(
      { aspectRatio: '21:9', resolution: '1080p', durationSec: 8, sound: true },
      res.roles.motionVideo.constraints,
    )
    assert.equal(clamped.params.resolution, '480p')
    assert.equal(clamped.params.aspectRatio, '9:16')
    assert.ok([5, 10].includes(clamped.params.durationSec))
    assert.equal(clamped.adjustments.length, 3)
  })
})
