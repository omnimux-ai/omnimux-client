/**
 * 零依赖素材提示词拼接、撤销与草稿变更同步原语。
 *
 * 独立成模块的原因：`AttachmentSubmitBridge.jsx` 需要消费这些原语和事件名，
 * 不得引入 `library-stage-model.js`（后者会带入 `featured-skills.json` 等大型数据）。
 */

export const LIBRARY_STAGE_PROMPT_EVENT = 'omnimux:library-stage:prompt'
export const COMPOSER_DRAFT_CHANGED_EVENT = 'omnimux:composer:draft-changed'

/**
 * 空输入框写入；已有文字接在后面；同一句不重复。
 * @param {unknown} draft
 * @param {unknown} prompt
 * @returns {string}
 */
export function mergeLibraryPrompt(draft, prompt) {
  const next = String(prompt || '').trim()
  if (!next) return String(draft || '')
  const current = String(draft || '')
  if (!current.trim()) return next
  if (current.split('\n').some((line) => line.trim() === next)) return current
  return `${current.replace(/\s+$/, '')}\n${next}`
}

/**
 * 从草稿中精确移除指定素材提示词行，保留其余正文与空行结构（收尾去多余首尾空行）。
 * @param {unknown} draft
 * @param {unknown} prompt
 * @returns {string}
 */
export function removeLibraryPrompt(draft, prompt) {
  const target = String(prompt || '').trim()
  const current = String(draft || '')
  if (!target || !current) return current
  const lines = current.split('\n')
  let removed = false
  const kept = []
  for (const line of lines) {
    if (line.trim() === target) {
      removed = true
    } else {
      kept.push(line)
    }
  }
  if (!removed) return current
  while (kept.length > 0 && kept[0].trim() === '') kept.shift()
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()
  return kept.join('\n')
}

/**
 * 判断草稿是否已包含指定素材提示词（按整行 trim 匹配）。
 * @param {unknown} draft
 * @param {unknown} prompt
 * @returns {boolean}
 */
export function draftContainsLibraryPrompt(draft, prompt) {
  const target = String(prompt || '').trim()
  if (!target) return false
  return String(draft || '').split('\n').some((line) => line.trim() === target)
}
