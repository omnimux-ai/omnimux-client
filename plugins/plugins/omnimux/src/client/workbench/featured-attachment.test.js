import test from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { FEATURED_APPS_LIST } from '@omnimux/client-shared/featured-apps-data'
import { adaptCardToAttachmentPayload, normalizeFeaturedItem, normalizeSkillItem } from '@omnimux/client-shared/asset-hub-data'
import { createAttachmentStore } from '@omnimux/client-shared/attachments-store'
import { isMediaAttachment, isVideoAttachment, resolveAttachmentPreviewTarget } from '../attachments/media-detector.ts'
import { createComposerAddController } from '../composer-add/controller.js'

const NON_EMPTY_LABEL = fc.stringMatching(/^[A-Za-z0-9\u4e00-\u9fa5_-]{2,24}$/)

test('property: adaptCardToAttachmentPayload maps featured cards to media/template attachments while keeping skills null', () => {
  fc.assert(
    fc.property(
      fc.record({
        appIndex: fc.integer({ min: 0, max: FEATURED_APPS_LIST.length - 1 }),
        isTemplate: fc.boolean(),
        slug: NON_EMPTY_LABEL,
        customTitle: NON_EMPTY_LABEL,
        customPrompt: NON_EMPTY_LABEL,
        hasVideo: fc.boolean(),
      }),
      ({ appIndex, isTemplate, slug, customTitle, customPrompt, hasVideo }) => {
        const seedApp = FEATURED_APPS_LIST.at(appIndex)
        const rawFeatured = isTemplate
          ? {
              id: `tpl-${slug}`,
              title: customTitle,
              categorySlug: 'hook-intro',
              thumbnailUrl: seedApp.coverUrl,
              previewVideoUrl: hasVideo ? seedApp.previewVideoUrl : '',
              promptZh: customPrompt,
              duration: hasVideo ? '12s' : undefined,
              type: 'template',
            }
          : {
              ...seedApp,
              appId: `${seedApp.appId}-${slug}`,
              titleZh: customTitle,
            }

        const normalized = normalizeFeaturedItem(rawFeatured)
        const payload = adaptCardToAttachmentPayload(normalized)
        assert.ok(payload, 'featured 卡片必须产出 AttachmentPayload')
        assert.equal(payload.sourcePlugin, 'omnimux')
        assert.equal(payload.kind, 'inspiration')
        assert.equal(payload.extension, 'TPL')
        assert.equal(payload.entityId, normalized.id)
        assert.equal(payload.title, customTitle)
        assert.equal(payload.relativePath, `materials/templates/${normalized.id}.tpl`)
        assert.equal(payload.previewUrl, seedApp.coverUrl)
        assert.equal(payload.metadata.entityType, isTemplate ? 'template' : 'featured_app')
        assert.match(payload.metadata.agentContext.summary, new RegExp(customTitle))

        const hasPreviewVideo = !isTemplate || hasVideo
        if (hasPreviewVideo) {
          assert.equal(payload.metadata.media_url, seedApp.previewVideoUrl)
          assert.equal(payload.metadata.media_type, 'video')
        } else {
          assert.equal(payload.metadata.media_url, undefined)
        }

        const store = createAttachmentStore()
        const added = store.addAttachment('sess-prop', payload)
        assert.equal(added.ok, true)
        assert.equal(isMediaAttachment(added.attachment), true)
        assert.equal(isVideoAttachment(added.attachment), hasPreviewVideo)
        const previewTarget = resolveAttachmentPreviewTarget(added.attachment, 'draft')
        assert.ok(previewTarget)
        assert.equal(previewTarget.mediaKind, hasPreviewVideo ? 'video' : 'image')
        assert.equal(previewTarget.src, hasPreviewVideo ? seedApp.previewVideoUrl : seedApp.coverUrl)
        if (hasPreviewVideo) {
          assert.equal(previewTarget.poster, seedApp.coverUrl)
        }

        const skillItem = normalizeSkillItem({
          id: `sk-${slug}`,
          titleZh: customTitle,
          category: 'video-ads',
        })
        assert.equal(adaptCardToAttachmentPayload(skillItem), null)
      },
    ),
    { seed: 744, numRuns: 50 },
  )
})

test('composer-add pickCard attaches featured cards cleanly while keeping skills prompt-only', async () => {
  const store = createAttachmentStore()
  const prompts = []
  let stageModel = null
  const controller = createComposerAddController({
    store,
    t: (k) => k,
    getCurrentSessionId: () => 'sess-pick',
    subscribeCurrentSession: () => () => {},
    renderLibrary: (model) => {
      stageModel = model
    },
    notify: () => {},
    onPrompt: (p) => prompts.push(p),
  })

  await controller.openFeatured('sess-pick')
  assert.ok(stageModel?.onPick)

  const normalizedApp = normalizeFeaturedItem(FEATURED_APPS_LIST[0])
  const featuredRes = await stageModel.onPick(normalizedApp)
  assert.equal(featuredRes?.added, 1)
  assert.equal(store.getSnapshot('sess-pick').length, 1)
  assert.equal(store.getSnapshot('sess-pick')[0].entityId, FEATURED_APPS_LIST[0].appId)
  assert.equal(store.getSnapshot('sess-pick')[0].extension, 'TPL')
  assert.equal(prompts.length, 1)

  const skillRes = await stageModel.onPick(
    normalizeSkillItem({ id: 'sk-pick-1', titleZh: '复刻爆款视频', category: 'video-ads' }),
  )
  assert.deepEqual(skillRes, { added: 0, promptOnly: true })
  assert.equal(store.getSnapshot('sess-pick').length, 1)
  assert.equal(prompts.length, 2)
  controller.dispose()
})
