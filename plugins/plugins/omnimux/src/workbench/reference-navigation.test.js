import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import {
  RECOMMENDED_BREAKDOWN_TOOL,
  buildReferenceNavigationHint,
  extractVirtualReferences,
  withReferenceNavigation,
} from './reference-navigation.js'
import { classifyVirtualReference } from './virtual-ref-parser.js'

describe('Reference navigation', () => {
  it('extracts inspiration references from real attached-context text', () => {
    const text = [
      '### 会话关联上下文 (Attached Context):',
      '- [视频] She really woke up and chose GTA-style chaos.',
      '(`MP4`): @inspiration/insp_ad704927.mp4',
    ].join('\n')

    assert.deepEqual(extractVirtualReferences(text), ['@inspiration/insp_ad704927.mp4'])
  })

  it('extracts every namespace, de-duplicated and in first-appearance order', () => {
    const text = [
      '@asset/banana-cat',
      '@inspiration/insp_1.mp4',
      '@asset/banana-cat',
      '@product/prod_42',
    ].join(' ')

    assert.deepEqual(extractVirtualReferences(text), [
      '@asset/banana-cat',
      '@inspiration/insp_1.mp4',
      '@product/prod_42',
    ])
  })

  it('does not absorb a sentence-ending period into the reference', () => {
    assert.deepEqual(
      extractVirtualReferences('见 @inspiration/insp_9.mp4. 就这样。'),
      ['@inspiration/insp_9.mp4'],
    )
  })

  it('returns an empty list for text without unified references, and for non-strings', () => {
    assert.deepEqual(extractVirtualReferences('普通文本，没有任何引用'), [])
    assert.deepEqual(extractVirtualReferences('邮箱 a@inspiration.com 不算引用'), [])
    assert.deepEqual(extractVirtualReferences(''), [])
    assert.deepEqual(extractVirtualReferences(null), [])
    assert.deepEqual(extractVirtualReferences(undefined), [])
  })

  it('builds a navigation block naming the reference, the tool and the forbidden action', () => {
    assert.equal(RECOMMENDED_BREAKDOWN_TOOL, 'video_analyze')
    const hint = buildReferenceNavigationHint('- [视频]: @inspiration/insp_ad704927.mp4')

    assert.match(hint, /@inspiration\/insp_ad704927\.mp4/)
    assert.match(hint, /video_analyze 的 video 参数/)
    assert.match(hint, /clip_look_media 或 clip_edit/)
    assert.match(hint, /无需绕道画布/)
    assert.match(hint, /在本地磁盘查找它们的对应文件/)
    assert.match(hint, /glob \/ find \/ bash/)
    assert.match(hint, /<reference_navigation>/)
    assert.match(hint, /<\/reference_navigation>/)
  })

  it('#548 property: attached video references are forwarded unchanged as the current video_analyze video parameter', () => {
    const references = fc.uniqueArray(fc.nat(99999), { minLength: 1, maxLength: 6 })
      .map((ids) => ids.map((id) => `@inspiration/insp_${id}.mp4`))
    fc.assert(fc.property(references, (values) => {
      const attachmentText = [...values, values[0]].map((value) => `- [视频]: ${value}`).join('\n')
      const hint = buildReferenceNavigationHint(attachmentText)
      assert.deepEqual(hint.split('\n').filter((line) => line.startsWith('- @')), values.map((value) => `- ${value}`))
      assert.match(hint, /video_analyze 的 video 参数/)
    }), { seed: 548, numRuns: 24, examples: [[['@inspiration/insp_ad704927.mp4']]] })
  })

  it('produces no hint when the text carries no reference', () => {
    assert.equal(buildReferenceNavigationHint('只有普通素材说明'), '')
    assert.equal(withReferenceNavigation('只有普通素材说明'), '只有普通素材说明')
  })

  it('appends the block after the original text without altering it', () => {
    const original = '- [视频]: @inspiration/insp_1.mp4'
    const combined = withReferenceNavigation(original)

    assert.ok(combined.startsWith(original))
    assert.ok(combined.length > original.length)
    assert.ok(combined.includes(buildReferenceNavigationHint(original)))
  })

  it('passes non-string input through untouched', () => {
    assert.equal(withReferenceNavigation(''), '')
    assert.equal(withReferenceNavigation(undefined), '')
  })

  it('extracts plural, localized, rival, and materials virtual references without suggesting video_analyze for non-video refs', () => {
    const refs = extractVirtualReferences('看 @products/prd_1.json 和 @产品/降噪耳机 以及 @角色/林晓 还有 @inspiration/rival:acc_1:post_9/cover 和 @materials/trending/t_7.mp4')
    assert.deepEqual(refs, [
      '@products/prd_1.json',
      '@产品/降噪耳机',
      '@角色/林晓',
      '@inspiration/rival:acc_1:post_9/cover',
      '@materials/trending/t_7.mp4',
    ])

    const productHint = buildReferenceNavigationHint('- [产品]: @product/prd_42')
    assert.match(productHint, /@product\/prd_42/)
    assert.doesNotMatch(productHint, /video_analyze/)
    assert.match(productHint, /不要用 glob \/ find \/ bash/)

    const characterHint = buildReferenceNavigationHint('- [资产]: @角色/林晓')
    assert.match(characterHint, /@角色\/林晓/)
    assert.doesNotMatch(characterHint, /video_analyze/)

    assert.deepEqual(extractVirtualReferences('参考模板 @materials/templates/tpl-demo-01.tpl。'), [
      '@materials/templates/tpl-demo-01.tpl',
    ])
    const templateHint = buildReferenceNavigationHint('- [模板]: @materials/templates/tpl-demo-01.tpl')
    assert.match(templateHint, /@materials\/templates\/tpl-demo-01\.tpl/)
    assert.match(templateHint, /omnimux_catalog_search\(\{ detail_id: "tpl-demo-01" \}\)/)
    assert.match(templateHint, /不要把 \.tpl 当作普通媒体文件/)
    assert.doesNotMatch(templateHint, /video_analyze/)

    const categories = [{ id: 'cat_ab12cd34', name: '品牌组' }, { id: 'vehicle', zh: '载具' }]
    assert.deepEqual(
      extractVirtualReferences('请引用 @品牌组/主视觉 和 @载具/赛博摩托', { categories }),
      ['@品牌组/主视觉', '@载具/赛博摩托'],
    )
    assert.deepEqual(
      classifyVirtualReference('@品牌组/主视觉', { categories }),
      { kind: 'asset', raw: '@品牌组/主视觉', assetType: 'cat_ab12cd34', normalized: '@品牌组/主视觉' },
    )
    assert.deepEqual(
      classifyVirtualReference('@载具/赛博摩托', { categories }),
      { kind: 'asset', raw: '@载具/赛博摩托', assetType: 'vehicle', normalized: '@载具/赛博摩托' },
    )
    const dynamicVideoHint = buildReferenceNavigationHint('- [资产]: @载具/demo.mp4', { categories })
    assert.match(dynamicVideoHint, /video_analyze/)

    const mixedHint = buildReferenceNavigationHint('- [视频]: @inspiration/insp_1.mp4\n- [模板]: @materials/templates/tpl-demo-02.tpl\n- [模板]: @materials/templates/tpl-demo-03.tpl')
    assert.match(mixedHint, /video_analyze 的 video 参数/)
    assert.match(mixedHint, /omnimux_catalog_search\(\{ detail_id: "tpl-demo-02" \}\)/)
    assert.match(mixedHint, /omnimux_catalog_search\(\{ detail_id: "tpl-demo-03" \}\)/)
    assert.match(mixedHint, /不要用 glob \/ find \/ bash/)

    const emptyTplHint = buildReferenceNavigationHint('- [模板]: @materials/templates/.tpl')
    assert.doesNotMatch(emptyTplHint, /video_analyze/)
    assert.match(emptyTplHint, /模板引用（\.tpl）不是普通媒体文件/)
  })
})
