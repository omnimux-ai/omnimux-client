import assert from 'node:assert/strict'
import test from 'node:test'
import {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  promptForCard,
  removeLibraryPrompt,
} from '../src/library-prompt.js'

test('library-prompt: mergeLibraryPrompt, removeLibraryPrompt, draftContainsLibraryPrompt invariants', () => {
  assert.equal(LIBRARY_STAGE_PROMPT_EVENT, 'omnimux:library-stage:prompt')
  assert.equal(COMPOSER_DRAFT_CHANGED_EVENT, 'omnimux:composer:draft-changed')

  const drafts = ['', '   ', '第一句需求', '第一句需求\n\n第二句补充']
  const prompts = ['请基于模板「A」生成脚本。', '围绕产品补充卖点', '  单独一句  ']

  for (const draft of drafts) {
    for (const prompt of prompts) {
      const merged = mergeLibraryPrompt(draft, prompt)
      assert.equal(draftContainsLibraryPrompt(merged, prompt), true)
      assert.equal(mergeLibraryPrompt(merged, prompt), merged)

      const removed = removeLibraryPrompt(merged, prompt)
      assert.equal(draftContainsLibraryPrompt(removed, prompt), false)
      const originalNonEmpty = draft.split('\n').map((l) => l.trim()).filter(Boolean)
      const removedNonEmpty = removed.split('\n').map((l) => l.trim()).filter(Boolean)
      assert.deepEqual(removedNonEmpty, originalNonEmpty)
    }
  }

  assert.equal(mergeLibraryPrompt('现有草稿', '   '), '现有草稿')
  assert.equal(draftContainsLibraryPrompt('现有草稿', '   '), false)
  assert.equal(removeLibraryPrompt('未包含的草稿', '不存在的句子'), '未包含的草稿')
})

test('promptForCard builds prompts per lane and returns empty string for blank or unknown cards', () => {
  assert.equal(promptForCard({ lane: 'featured', title: '大屏广告' }), '请基于模板「大屏广告」，结合我的产品卖点生成对应视频脚本。')
  assert.equal(promptForCard({ lane: 'assets', name: '咖啡机' }), '请结合资产「咖啡机」继续创作：')
  assert.equal(promptForCard({ lane: 'products', title: '香水' }), '请围绕产品「香水」撰写内容：')
  assert.equal(promptForCard({ lane: 'inspiration', title: '藤编参考' }), '请参考本地灵感「藤编参考」继续创作：')
  assert.equal(promptForCard({ lane: 'trending', title: '街头采访' }), '请对标这条爆款「街头采访」复刻一条视频：')
  assert.equal(promptForCard({ lane: 'skills', title: '爆款拆解' }), '为我运行技能「爆款拆解」，指导下一步创作流程。')
  assert.equal(promptForCard({ lane: 'trending', title: '' }), '')
  assert.equal(promptForCard({ lane: 'unknown', title: '测试' }), '')
  assert.equal(promptForCard(null), '')
})
