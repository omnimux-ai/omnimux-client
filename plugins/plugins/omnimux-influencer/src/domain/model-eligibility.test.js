import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildRoleCatalogView,
  clampMotionParams,
  resolveEffectiveRoleConfig,
  resolveModelConstraints,
} from './model-eligibility.js'
import {
  BROWSER_BASE64_UPLOAD_MAX_BYTES,
  BYTES_PER_MB,
  PROBE_SUPPORTED_IMAGE_MIMES,
  PROBE_SUPPORTED_VIDEO_MIMES,
  extractRoleMediaSlots,
  formatSlotHintText,
  intersectSlotContracts,
  normalizeMime,
  validateMediaAsset,
  validateMediaSelection,
} from '../client/domain/media-contract.js'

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

function richHubCatalog() {
  return {
    defaults: {
      image: 'muse-image',
      video: 'seedance-2-5',
      text: 'gemini-3.8-flash',
      analysis: 'gemini-3.8-flash',
    },
    image: [
      {
        id: 'nano-banana-2-1',
        label: 'Nano Banana 2.1',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text'] },
        operations: [{ id: 'text_to_image', listed: true, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] }],
        channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
      },
      {
        id: 'gpt-image-2.5',
        label: 'GPT Image 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 1 } },
        operations: [
          { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] },
          {
            id: 'multi_reference',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              {
                slot: 'reference_image',
                type: 'image',
                role: 'reference',
                min: 0,
                max: 1,
                allowedMimes: ['image/jpeg', 'image/png', 'image/webp'],
                maxSizeMb: 5,
                maxSizeExclusive: true,
              },
            ],
          },
        ],
        channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
      },
      {
        id: 'muse-image',
        label: 'Muse Image',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 10 } },
        operations: [
          { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] },
          {
            id: 'image_to_image',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              {
                slot: 'reference_image',
                type: 'image',
                role: 'reference',
                min: 0,
                max: 10,
                allowedMimes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'image/avif'],
                maxSizeMb: 40,
              },
            ],
          },
        ],
        channelGroups: [
          { id: 'default', wireGroup: 'default', default: true, enabled: true },
          { id: 't2i-only', wireGroup: 't2i-only', enabled: true, effectiveOperations: ['text_to_image'] },
          { id: 'empty-ops', wireGroup: 'empty-ops', enabled: true, effectiveOperations: [] },
        ],
      },
    ],
    video: [
      {
        id: 'seedance-2-5',
        label: 'Seedance 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { min: 1, max: 30 }, referenceVideos: { min: 0, max: 10 } },
        operations: [
          {
            id: 'video_multi_ref',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              {
                slot: 'reference_images',
                type: 'image',
                role: 'reference',
                min: 1,
                max: 30,
                allowedMimes: ['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/tiff', 'image/gif', 'image/heic', 'image/heif'],
                maxSizeMb: 30,
              },
              {
                slot: 'reference_videos',
                type: 'video',
                role: 'reference',
                min: 0,
                max: 10,
                allowedMimes: ['video/mp4', 'video/quicktime'],
                maxSizeMb: 200,
                minDurationSec: 2,
                maxDurationSec: 30,
                totalMaxDurationSec: 30,
              },
            ],
          },
        ],
        channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
      },
      {
        id: 'seedance-2-0',
        label: 'Seedance 2.0',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { min: 0, max: 9 }, referenceVideos: { min: 0, max: 3 } },
        operations: [
          {
            id: 'video_multi_ref',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 9 },
              {
                slot: 'reference_videos',
                type: 'video',
                role: 'reference',
                min: 0,
                max: 3,
                totalMinDurationSec: 1.8,
                totalMaxDurationSec: 15.2,
              },
            ],
          },
        ],
        channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
      },
      {
        id: 'minimax-h3-video',
        label: 'MiniMax H3 Video',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 9 } },
        operations: [
          {
            id: 'video_multi_ref',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 9 },
            ],
          },
        ],
        channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
      },
    ],
    text: [
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'] },
        operations: [
          {
            id: 'chat',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              {
                slot: 'image',
                type: 'image',
                role: 'reference',
                min: 0,
                max: 10,
                allowedMimes: ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'],
                maxSizeMb: 20,
              },
              {
                slot: 'video',
                type: 'video',
                role: 'reference',
                min: 0,
                max: 1,
                allowedMimes: ['video/mp4', 'video/mov', 'video/mpeg', 'video/avi', 'video/wmv', 'video/flv'],
                maxSizeMb: 50,
              },
            ],
          },
        ],
        channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
      },
      {
        id: 'seed-evolving',
        label: 'Seed Evolving',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { min: 0, max: null }, referenceVideos: { min: 0, max: null } },
        operations: [
          {
            id: 'chat',
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt' },
              { slot: 'image', type: 'image', role: 'reference', min: 0, max: null },
              { slot: 'video', type: 'video', role: 'reference', min: 0, max: null },
            ],
          },
        ],
        channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
      },
    ],
  }
}

describe('omnimux-influencer dynamic media contract solver', () => {
  it('derives accurate per-model image/video slot limits and probe intersections without hardcoded 4/10 fallbacks', () => {
    const catalog = richHubCatalog()

    // nano-banana-2-1 is text-only -> supportsImageRef = false, max = 0
    const nanoRes = resolveEffectiveRoleConfig({ sheetImage: { model: 'nano-banana-2-1', group: 'default' } }, catalog)
    assert.equal(nanoRes.roles.sheetImage.constraints.supportsImageRef, false)
    assert.equal(nanoRes.roles.sheetImage.constraints.maxReferenceImages, 0)
    assert.equal(nanoRes.mediaContracts.design.image.supported, false)

    // muse-image strips image/avif (unsupported by Hub probe), retains heic/heif/gif
    const museSlots = extractRoleMediaSlots(catalog.image[2], 'default', 'sheetImage')
    assert.equal(museSlots.image.supported, true)
    assert.equal(museSlots.image.max, 10)
    assert.equal(museSlots.image.allowedMimes.includes('image/avif'), false)
    assert.ok(museSlots.image.allowedMimes.includes('image/heic'))
    assert.equal(museSlots.image.maxSizeMb, 40)

    // seedance-2-5 yields 30 images and 200 MB / 2..30s video while capping browser base64 at 100 MiB
    const s25 = resolveEffectiveRoleConfig({ motionVideo: { model: 'seedance-2-5', group: 'standard' } }, catalog)
    assert.equal(s25.mediaContracts.motion.image.max, 30)
    assert.equal(s25.mediaContracts.motion.image.maxSizeMb, 30)
    assert.equal(s25.mediaContracts.motion.video.supported, true)
    assert.equal(s25.mediaContracts.motion.video.max, 1)
    assert.equal(s25.mediaContracts.motion.video.modelMax, 10)
    assert.equal(s25.mediaContracts.motion.video.maxSizeMb, 200)
    assert.equal(s25.mediaContracts.motion.video.browserBase64MaxBytes, BROWSER_BASE64_UPLOAD_MAX_BYTES)
    assert.equal(s25.mediaContracts.motion.video.minDurationSeconds, 2)
    assert.equal(s25.mediaContracts.motion.video.maxDurationSeconds, 30)
    assert.equal(s25.mediaContracts.motion.video.totalMaxDurationSeconds, 30)

    // seedance-2-0 omits allowedMimes -> defaults to probe-supported list, preserves total duration bounds
    const s20 = resolveEffectiveRoleConfig({ motionVideo: { model: 'seedance-2-0', group: 'standard' } }, catalog)
    assert.equal(s20.mediaContracts.motion.image.max, 9)
    assert.deepEqual(s20.mediaContracts.motion.image.allowedMimes, PROBE_SUPPORTED_IMAGE_MIMES)
    assert.deepEqual(s20.mediaContracts.motion.video.allowedMimes, PROBE_SUPPORTED_VIDEO_MIMES)
    assert.equal(s20.mediaContracts.motion.video.totalMinDurationSeconds, 1.8)
    assert.equal(s20.mediaContracts.motion.video.totalMaxDurationSeconds, 15.2)

    // gemini-3.8-flash normalizes video/mov -> video/quicktime and strips unsupported containers
    const gemSlots = extractRoleMediaSlots(catalog.text[0], 'default', 'recreatePlanner')
    assert.deepEqual(gemSlots.video.allowedMimes, ['video/mp4', 'video/quicktime'])

    // seed-evolving supports null (unlimited) image & video refs
    const seedEvolvingConstraints = resolveModelConstraints(catalog.text[1], 'default', 'recreatePlanner')
    assert.equal(seedEvolvingConstraints.supportsImageRef, true)
    assert.equal(seedEvolvingConstraints.maxReferenceImages, null)
    assert.equal(seedEvolvingConstraints.supportsReferenceVideo, true)
  })

  it('intersects recreate 3-role contracts correctly while keeping recreateImage max=1 from clamping cast count', () => {
    const catalog = richHubCatalog()
    const resolved = resolveEffectiveRoleConfig(
      {
        motionVideo: { model: 'seedance-2-5', group: 'standard' },
        recreatePlanner: { model: 'gemini-3.8-flash', group: 'default' },
        recreateImage: { model: 'gpt-image-2.5', group: 'default' },
      },
      catalog,
    )

    // recreate (full): gemini(10, 20MB, 5 mimes) ∩ seedance-2-5(30, 30MB, 8 mimes) ∩ gpt-image-2.5(format/size only: 5MB, 3 mimes)
    assert.equal(resolved.mediaContracts.recreate.image.supported, true)
    assert.equal(resolved.mediaContracts.recreate.image.max, 10)
    assert.equal(resolved.mediaContracts.recreate.image.maxSizeMb, 5)
    assert.equal(resolved.mediaContracts.recreate.image.maxSizeExclusive, true)
    assert.deepEqual(resolved.mediaContracts.recreate.image.allowedMimes, ['image/png', 'image/jpeg', 'image/webp'])
    assert.equal(resolved.mediaContracts.recreate.video.supported, true)
    assert.deepEqual(resolved.mediaContracts.recreate.video.allowedMimes, ['video/mp4', 'video/quicktime'])

    // recreateOnlyText skips recreateImage so heic/heif and 20 MB cap stay intact
    assert.equal(resolved.mediaContracts.recreateOnlyText.image.max, 10)
    assert.equal(resolved.mediaContracts.recreateOnlyText.image.maxSizeMb, 20)
    assert.equal(resolved.mediaContracts.recreateOnlyText.image.maxSizeExclusive, false)
    assert.ok(resolved.mediaContracts.recreateOnlyText.image.allowedMimes.includes('image/heic'))

    // Even when motionVideo does not support video refs (minimax-h3-video), recreate video still uses recreatePlanner only
    const minimaxRecreate = resolveEffectiveRoleConfig(
      {
        motionVideo: { model: 'minimax-h3-video', group: 'standard' },
        recreatePlanner: { model: 'gemini-3.8-flash', group: 'default' },
        recreateImage: { model: 'muse-image', group: 'default' },
      },
      catalog,
    )
    assert.equal(minimaxRecreate.mediaContracts.motion.video.supported, false)
    assert.equal(minimaxRecreate.mediaContracts.recreate.video.supported, true)
    assert.equal(minimaxRecreate.mediaContracts.recreate.image.max, 9)
  })

  it('respects channelGroups.effectiveOperations string lists and empty overrides without leaking inputCapability', () => {
    const museRow = richHubCatalog().image[2]
    const t2iSlots = extractRoleMediaSlots(museRow, 't2i-only', 'sheetImage')
    assert.equal(t2iSlots.image.supported, false)
    assert.equal(t2iSlots.image.max, 0)

    const emptySlots = extractRoleMediaSlots(museRow, 'empty-ops', 'sheetImage')
    assert.equal(emptySlots.image.supported, false)
    assert.equal(emptySlots.image.unsupportedReason, 'group_no_operations')
  })

  it('enforces maxSizeExclusive and validates drafts non-destructively when switching models', () => {
    const catalog = richHubCatalog()
    const gptSlots = extractRoleMediaSlots(catalog.image[1], 'default', 'recreateImage')
    assert.equal(
      validateMediaAsset({ mime: 'image/png', sizeBytes: 5 * BYTES_PER_MB }, gptSlots.image).code,
      'file-too-large',
    )
    assert.equal(
      validateMediaAsset({ mime: 'image/png', sizeBytes: 5 * BYTES_PER_MB - 1 }, gptSlots.image).valid,
      true,
    )

    const merged = intersectSlotContracts(
      { supported: true, max: 10, allowedMimes: ['image/png'], maxSizeMb: 5, maxSizeExclusive: false },
      { supported: true, max: 10, allowedMimes: ['image/png'], maxSizeMb: 5, maxSizeExclusive: true },
      'image',
    )
    assert.equal(merged.maxSizeExclusive, true)

    const minimax = resolveEffectiveRoleConfig(
      { motionVideo: { model: 'minimax-h3-video', group: 'standard' } },
      catalog,
    )
    const imgs = Array.from({ length: 12 }, (_, i) => `/omnimux/influencer/media/cast-${i}.png`)
    const check = validateMediaSelection(
      {
        images: imgs,
        video: '/omnimux/influencer/media/ref.mp4',
        metaByUrl: Object.fromEntries([[imgs[0], { mime: 'image/bmp', sizeBytes: 1024 }]]),
      },
      minimax.mediaContracts.motion,
    )
    assert.equal(check.valid, false)
    assert.equal(check.videoErrors[0].code, 'video-ref-unsupported')
    assert.ok(check.imageErrors.some((e) => e.code === 'image-count-exceeded' && e.params.max === 9))
    assert.deepEqual(check.exceededImageIndices, [9, 10, 11])

    const roundedHint = formatSlotHintText((k) => k, {
      kind: 'video',
      supported: true,
      allowedMimes: ['video/mp4'],
      maxSizeMb: 190.73486328125,
    })
    assert.match(roundedHint, /190\.7 MB/)
    assert.equal(roundedHint.includes('190.734'), false)
  })

  it('aggregates multi-variant object effectiveOperations, exposes motionPlanner video slot, and formats single-sided hints', () => {
    const catalog = richHubCatalog()
    const groupedRow = {
      id: 'grouped-video',
      label: 'Grouped Video',
      selectable: true,
      visible: true,
      executionStatus: 'ready',
      inputCapability: { modalities: ['text', 'image'] },
      operations: [
        { id: 'first_frame', inputs: [{ slot: 'first_frame', type: 'image', role: 'first_frame', max: 1 }] },
        { id: 'video_multi_ref', inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: 2 }] },
      ],
      channelGroups: [
        {
          id: 'default',
          wireGroup: 'default',
          default: true,
          enabled: true,
          effectiveOperations: [
            {
              id: 'first_frame',
              inputs: [{ slot: 'first_frame', type: 'image', role: 'first_frame', max: 1 }],
              parameters: [{ name: 'resolution', enum: ['720p'] }],
            },
            {
              id: 'video_multi_ref',
              inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: 2, allowedMimes: ['image/png'] }],
              parameters: [
                { name: 'resolution', enum: ['720p'] },
                { name: 'duration', minimum: 4, maximum: 6 },
              ],
            },
            {
              id: 'video_multi_ref',
              inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: 4, allowedMimes: ['image/png', 'image/jpeg'] }],
              parameters: [
                { name: 'resolution', enum: ['480p'] },
                { name: 'duration', minimum: 4, maximum: 6 },
              ],
            },
          ],
        },
      ],
    }

    const constraints = resolveModelConstraints(groupedRow, 'default', 'motionVideo')
    assert.deepEqual(constraints.operations, ['first_frame', 'video_multi_ref'])
    assert.equal(constraints.mediaSlots.image.max, 4)
    assert.deepEqual(constraints.mediaSlots.image.allowedMimes, ['image/png', 'image/jpeg'])
    assert.deepEqual(constraints.resolutions, ['720p', '480p'])
    assert.equal(constraints.durationMin, 4)
    assert.equal(constraints.durationMax, 6)

    const plannerCfg = resolveEffectiveRoleConfig(
      { motionPlanner: { model: 'gemini-3.8-flash', group: 'default' } },
      catalog,
    )
    assert.equal(plannerCfg.mediaContracts.roles.motionPlanner.video.supported, true)
    assert.equal(plannerCfg.mediaContracts.roles.motionPlanner.video.maxSizeMb, 50)

    const zhMap = new Map([
      ['media.listSeparator', '，'],
      ['Min duration: {{min}}s', '最短时长 {{min}} 秒'],
      ['Max duration: up to {{max}}s', '最长时长 {{max}} 秒'],
      ['Total min duration: {{min}}s', '总时长至少 {{min}} 秒'],
    ])
    const zhStub = (k) => zhMap.get(k) || k
    assert.equal(
      formatSlotHintText(zhStub, { kind: 'video', supported: true, allowedMimes: ['video/mp4'], maxDurationSeconds: 15 }),
      'MP4，最长时长 15 秒',
    )
    assert.equal(
      formatSlotHintText(zhStub, { kind: 'video', supported: true, allowedMimes: ['video/mp4'], minDurationSeconds: 3 }),
      'MP4，最短时长 3 秒',
    )
    assert.equal(
      formatSlotHintText(zhStub, { kind: 'video', supported: true, allowedMimes: ['video/mp4'], totalMinDurationSeconds: 5 }),
      'MP4，总时长至少 5 秒',
    )
  })

  it('reads canonical duration.range min/max and delegates normalizeMime to generation-core', () => {
    const row = {
      id: 'range-duration-video',
      label: 'Range Duration Video',
      operations: [
        {
          id: 'first_frame',
          parameters: {
            duration: { range: { min: 4, max: 15, step: 1 }, defaultValue: 5 },
          },
        },
      ],
      channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
    }
    const constraints = resolveModelConstraints(row, 'default', 'motionVideo')
    assert.equal(constraints.durationMin, 4)
    assert.equal(constraints.durationMax, 15)
    assert.equal(normalizeMime('image/pjpeg; charset=binary'), 'image/jpeg')
    assert.equal(normalizeMime('VIDEO/MOV'), 'video/quicktime')
  })
})
