import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAvatarShape } from './avatar.js'
import { BOT_NAME_MAX, DEFAULT_BOT_COLORS } from './protocol.js'
import { zh, en } from './client/locales/core.js'
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  READ_ONLY_BOUNDARY_HEADING,
  READ_ONLY_BOUNDARY_HEADING_EN,
  applyReadOnlyBoundary,
  botTemplate,
  buildTemplateInstructions,
  dedupeBotName,
  filterBotTemplates,
  templateKickoffText,
} from './templates.js'

const NEW_LOCALE_KEYS = [
  'createFromTemplate',
  'templatesDialogTitle',
  'templatesBlankCreate',
  'templatesSearchPlaceholder',
  'templatesCategoryAll',
  'templatesEmptyTitle',
  'templatesClearFilter',
  'templatesWatches',
  'templatesDoes',
  'templatesReports',
  'templatesExampleLabel',
  'templatesFirstChatLabel',
  'templatesReadOnlyNotice',
  'templatesUseThis',
  'templatesBackToList',
  'createFromTemplateBanner',
  'browseTemplates',
  'switchTemplate',
  'clearTemplate',
  'appliedTemplateLabel',
  'readOnlyStartTitle',
  'readOnlyStartHint',
  'duplicateBotNameHint',
  'firstRunBootTitle',
  'firstRunStatusPreparing',
  'firstRunStatusFailed',
  'firstRunStepCreate',
  'firstRunStepSession',
  'firstRunStepKickoff',
  'firstRunKickoffFailedDefault',
  'firstRunRetryKickoff',
  'firstRunActiveHint',
  'firstRunDismissHint',
]

test('all 8 Bot templates have unique valid schemas, DNA codes, colors, and zero middle dots', () => {
  assert.equal(BOT_TEMPLATE_CATEGORIES.length, 4)
  assert.equal(BOT_TEMPLATES.length, 8)
  const categoryIds = new Set(BOT_TEMPLATE_CATEGORIES.map(c => c.id))
  const seenIds = new Set()

  for (const tpl of BOT_TEMPLATES) {
    assert.ok(tpl.id && !seenIds.has(tpl.id), `duplicate or empty template id: ${tpl.id}`)
    seenIds.add(tpl.id)
    assert.ok(categoryIds.has(tpl.category), `invalid category: ${tpl.category}`)
    assert.ok(parseAvatarShape(tpl.avatar), `invalid avatar DNA: ${tpl.avatar}`)
    assert.ok(DEFAULT_BOT_COLORS.includes(tpl.color), `invalid color: ${tpl.color}`)
    assert.equal(tpl.readOnlyDefault, true)
    assert.equal(tpl.example.length, 2)
    assert.equal(tpl.en.example.length, 2)
    assert.equal(botTemplate(tpl.id)?.id, tpl.id)

    for (const value of [
      tpl.name, tpl.role, tpl.line, tpl.watches, tpl.does, tpl.reports, tpl.firstChat,
      ...tpl.example,
      tpl.en.name, tpl.en.role, tpl.en.line, tpl.en.watches, tpl.en.does, tpl.en.reports, tpl.en.firstChat,
      ...tpl.en.example,
    ]) {
      assert.equal(typeof value, 'string')
      assert.ok(value.trim().length > 0)
      assert.equal(value.includes('·'), false, `template ${tpl.id} must not contain middle dot: ${value}`)
    }
  }
  assert.equal(botTemplate('nonexistent-id'), undefined)
})

test('filterBotTemplates supports category, keyword, and empty results', () => {
  assert.equal(filterBotTemplates().length, 8)
  assert.equal(filterBotTemplates({ category: 'social' }).length, 2)
  assert.equal(filterBotTemplates({ category: 'engineering', query: '代码评审' }).length, 1)
  assert.equal(filterBotTemplates({ category: 'commerce', query: 'reviews', lang: 'en' }).length, 1)
  assert.equal(filterBotTemplates({ category: 'social', query: '不存在的关键词' }).length, 0)
})

test('dedupeBotName avoids case-insensitive collisions and respects BOT_NAME_MAX', () => {
  assert.equal(dedupeBotName('爆款脚本编导', []), '爆款脚本编导')
  assert.equal(dedupeBotName('爆款脚本编导', [{ name: '爆款脚本编导' }]), '爆款脚本编导 2')
  assert.equal(
    dedupeBotName('Reviewer', [{ name: 'reviewer' }, { name: 'Reviewer 2' }]),
    'Reviewer 3',
  )
  const longBase = 'A'.repeat(BOT_NAME_MAX)
  const dedupedLong = dedupeBotName(longBase, [{ name: longBase }])
  assert.ok(dedupedLong.length <= BOT_NAME_MAX)
  assert.ok(dedupedLong.endsWith(' 2'))
})

test('buildTemplateInstructions and applyReadOnlyBoundary toggle idempotently', () => {
  const tpl = botTemplate('viral-script-editor')
  const withBoundary = buildTemplateInstructions(tpl, { readOnlyStart: true, lang: 'zh' })
  assert.ok(withBoundary.includes(READ_ONLY_BOUNDARY_HEADING))
  assert.equal(applyReadOnlyBoundary(withBoundary, true, { lang: 'zh' }), withBoundary)

  const withoutBoundary = applyReadOnlyBoundary(withBoundary, false, { lang: 'zh' })
  assert.equal(withoutBoundary.includes(READ_ONLY_BOUNDARY_HEADING), false)
  assert.ok(withoutBoundary.includes(tpl.watches))

  const withEnBoundary = buildTemplateInstructions(tpl, { readOnlyStart: true, lang: 'en' })
  assert.ok(withEnBoundary.includes(READ_ONLY_BOUNDARY_HEADING_EN))
  assert.equal(applyReadOnlyBoundary(withEnBoundary, false, { lang: 'en' }).includes(READ_ONLY_BOUNDARY_HEADING_EN), false)
})

test('templateKickoffText stays concise when no brief is given and keeps user brief verbatim', () => {
  const tpl = botTemplate('repo-code-reviewer')
  const autoText = templateKickoffText({ template: tpl, botName: '代码评审与排障助手' })
  assert.ok(autoText.includes('[First-run kickoff]'))
  assert.ok(autoText.includes(tpl.name))
  assert.equal(autoText.includes(tpl.watches), false)

  const briefText = templateKickoffText({ template: tpl, botName: '代码评审', brief: 'Inspect auth diff' })
  assert.match(briefText, /Initial brief:/)
  assert.match(briefText, /Inspect auth diff/)
})

test('new template and first-run locale keys have zh/en parity and zero middle dots', () => {
  for (const key of NEW_LOCALE_KEYS) {
    assert.equal(typeof zh[key], 'string', `missing zh locale key: ${key}`)
    assert.equal(typeof en[key], 'string', `missing en locale key: ${key}`)
    assert.equal(zh[key].includes('·'), false, `middle dot in zh.${key}`)
    assert.equal(en[key].includes('·'), false, `middle dot in en.${key}`)
  }
})
