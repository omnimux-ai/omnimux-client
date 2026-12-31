/**
 * Invisible navigation for OmniMux virtual references.
 *
 * When the attached-context channel carries unified references such as
 * `@inspiration/insp_xxx.mp4`, the agent still has to work out which tool
 * consumes them. The observed cost was the whole opening of a session: the
 * agent searched the disk for a physical file, the glob failed, and a
 * `find "$HOME"` sweep ran to its 60s timeout before the reference was
 * finally passed to `video_analyze` at step 11.
 *
 * This module derives a short navigation block from that same text so the
 * recommended first action travels with the material. It is appended to the
 * existing attached-context message, so no extra message and no user-visible
 * surface is introduced.
 */

import { classifyVirtualReference, extractVirtualReferences, isLikelyVideoReference } from './virtual-ref-parser.js'

/** The tool that turns a video reference into a breakdown; named in the navigation. */
export const RECOMMENDED_BREAKDOWN_TOOL = 'video_analyze'

export { extractVirtualReferences }

/**
 * Build the navigation block for a block of attached context.
 *
 * @param {unknown} text
 * @param {{ categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {string} the block, or '' when the text carries no unified reference
 */
export function buildReferenceNavigationHint(text, options = {}) {
  const references = extractVirtualReferences(text, options)
  if (references.length === 0) return ''
  const templateIds = []
  const nonTemplateRefs = []
  let hasTemplateRef = false
  for (const ref of references) {
    const classified = classifyVirtualReference(ref, options)
    if (classified.kind === 'template') {
      hasTemplateRef = true
      if (classified.templateId) templateIds.push(classified.templateId)
    } else {
      nonTemplateRefs.push(ref)
    }
  }
  const detailCalls = templateIds
    .map((id) => `omnimux_catalog_search({ detail_id: "${id}" })`)
    .join('、')
  const templateLine = hasTemplateRef
    ? (detailCalls
        ? `模板引用（.tpl）的摘要已作为只读参考事实预绑定到会话上下文；如需完整双语提示词、工作流或 manifest，请调用 ${detailCalls} 读取，不要把 .tpl 当作普通媒体文件传入生成或分析工具。`
        : '模板引用（.tpl）不是普通媒体文件，请勿传入生成或分析工具。')
    : ''
  if (nonTemplateRefs.length === 0) {
    return [
      '<reference_navigation>',
      '本次会话附带以下统一虚拟引用：',
      ...references.map((reference) => `- ${reference}`),
      templateLine,
      '不要用 glob / find / bash 在本地磁盘查找它们的对应文件：它们不是磁盘上的普通文件，全盘搜索只会超时失败。',
      '</reference_navigation>',
    ].join('\n')
  }
  const hasLikelyVideo = nonTemplateRefs.some((ref) => isLikelyVideoReference(ref, options))
  const usageLine = hasLikelyVideo
    ? `请直接把这些引用原样作为工具入参使用（拆解或复刻视频结构推荐先调 ${RECOMMENDED_BREAKDOWN_TOOL} 的 video 参数；若用户要求直接剪辑、裁切、加字幕或抽帧看片，直接传给 clip_look_media 或 clip_edit 处理，无需绕道画布），中枢会自动解析并读取对应素材。`
    : '请直接把这些引用原样传给对应的商品、资产、画布、剪辑或媒体工具，中枢会自动解析并读取对应素材。'
  return [
    '<reference_navigation>',
    '本次会话附带以下统一虚拟引用：',
    ...references.map((reference) => `- ${reference}`),
    usageLine,
    ...(templateLine ? [templateLine] : []),
    '不要用 glob / find / bash 在本地磁盘查找它们的对应文件：它们不是磁盘上的普通文件，全盘搜索只会超时失败。',
    '</reference_navigation>',
  ].join('\n')
}

/**
 * Append the navigation block to attached-context text.
 *
 * @param {unknown} text
 * @param {{ categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {string} the original text, with the block appended when applicable
 */
export function withReferenceNavigation(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return typeof text === 'string' ? text : ''
  const hint = buildReferenceNavigationHint(text, options)
  if (!hint) return text
  return `${text}\n\n${hint}`
}
