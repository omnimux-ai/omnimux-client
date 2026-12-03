/**
 * Deterministic bilingual Chinese + English cinematography and editorial
 * visual synonym groups plus automatic facet tag derivation for media indexes.
 */

const SYNONYM_GROUPS = Object.freeze([
  ['close', 'closeup', 'close-up', 'macro', 'detail', 'tight', 'portrait-shot', '特写', '近景', '局部', '细节'],
  ['wide', 'wide-shot', 'establishing', 'landscape-view', 'panorama', '远景', '全景', '广角', '大场景'],
  ['medium', 'mid', 'medium-shot', 'waist', '中景', '半身'],
  ['portrait', 'vertical', '9:16', 'tall', '竖屏', '竖版', '直屏', '短视频竖幅'],
  ['landscape', 'horizontal', '16:9', 'widescreen', '横屏', '横版', '宽屏'],
  ['square', '1:1', '方屏', '正方形'],
  ['dark', 'underexposed', 'lowlight', 'low-light', 'dim', 'night', 'shadow', '暗', '偏暗', '暗调', '夜景', '弱光', '欠曝'],
  ['bright', 'overexposed', 'highlight', 'sunny', 'daylight', 'luminescent', '亮', '明亮', '高亮', '过曝', '白天'],
  ['balanced', 'balanced-exposure', 'clean-exposure', '均衡', '正常曝光'],
  ['static', 'still', 'fixed', 'tripod', 'locked-off', '静止', '固定', '稳拍', '无晃动'],
  ['moderate-motion', 'smooth-motion', 'panning', 'tracking', '平稳', '缓慢移动', '运镜'],
  ['high-motion', 'action', 'fast', 'dynamic', 'handheld', 'shaky', 'energetic', '动感', '高动态', '快速', '运动', '晃动', '动作'],
  ['multi-cut', 'montage', 'scene-cuts', 'fast-cut', '切镜', '多镜头', '转场', '混剪', '快剪'],
  ['single-shot', 'long-take', 'continuous', '一镜到底', '单镜头', '长镜头'],
  ['talking', 'dialogue', 'speech', 'voice', 'host', 'interview', '口播', '人声', '对话', '访谈', '解说', '旁白'],
  ['broll', 'b-roll', 'overlay', 'cutaway', 'empty-shot', '空镜', '辅助镜头', '补镜', '垫片'],
  ['product', 'demo', 'unboxing', 'showcase', 'object', '商品', '产品', '开箱', '展示', '特写展示'],
  ['music', 'bgm', 'soundtrack', 'beat', 'rhythm', '配乐', '背景音乐', '节奏', '卡点'],
  ['silent', 'silent-audio', 'muted', 'no-audio', 'mute', '静音', '无声', '无音频'],
  ['quiet', 'quiet-audio', 'soft', 'low-volume', '安静', '偏轻', '轻声', '小声'],
  ['loud', 'loud-audio', 'high-volume', 'punchy', '响亮', '大声', '高响度'],
  ['blur', 'blurry', 'soft-focus', 'out-of-focus', 'fuzzy', '模糊', '失焦', '虚化'],
  ['sharp', 'crisp', 'clear', 'in-focus', 'clarity', '清晰', '锐利', '清楚'],
  ['high-fps', '60fps', 'slowmo-ready', '高帧率', '流畅'],
])

const TOKEN_TO_GROUPS = new Map()
for (const [groupIndex, terms] of SYNONYM_GROUPS.entries()) {
  for (const term of terms) {
    const clean = term.toLowerCase()
    const bucket = TOKEN_TO_GROUPS.get(clean) ?? []
    bucket.push(groupIndex)
    TOKEN_TO_GROUPS.set(clean, bucket)
  }
}

/**
 * Expand normalized query phrase/tokens into unique synonym tokens (excluding
 * direct tokens so direct matches can retain higher weight).
 * @param {{ phrase?: string, tokens?: string[] }} queryInfo
 */
export function expandQueryWithSynonyms(queryInfo) {
  const directSet = new Set()
  if (typeof queryInfo?.phrase === 'string' && queryInfo.phrase) {
    directSet.add(queryInfo.phrase.toLowerCase())
  }
  for (const token of Array.isArray(queryInfo?.tokens) ? queryInfo.tokens : []) {
    if (typeof token === 'string' && token) directSet.add(token.toLowerCase())
  }

  const expandedSet = new Set()
  const matchedGroups = []
  for (const token of directSet) {
    const groups = TOKEN_TO_GROUPS.get(token)
    if (!groups) continue
    for (const idx of groups) {
      matchedGroups.push(idx)
      for (const synonym of SYNONYM_GROUPS[idx]) {
        if (!directSet.has(synonym)) {
          expandedSet.add(synonym)
        }
      }
    }
  }

  return {
    directTokens: [...directSet],
    expandedTokens: [...expandedSet],
    matchedGroupCount: new Set(matchedGroups).size,
  }
}

/**
 * Deterministically derive searchable visual/editorial tags from an indexed media record.
 * @param {object} entry
 * @returns {string[]}
 */
export function deriveVisualTagsFromIndex(entry) {
  if (!entry || typeof entry !== 'object') return []
  const tags = []
  const push = (tag) => {
    if (tag && !tags.includes(tag)) tags.push(tag)
  }

  if (Number.isFinite(entry.width) && Number.isFinite(entry.height) && entry.height > 0 && entry.width > 0) {
    if (entry.height > entry.width) push('portrait')
    else if (entry.width > entry.height) push('landscape')
    else push('square')
  }
  if (typeof entry.fps === 'number' && entry.fps >= 48) {
    push('high-fps')
  }

  const q = entry.videoQuality
  if (q && typeof q === 'object') {
    if (q.exposure === 'dark') push('dark')
    else if (q.exposure === 'bright') push('bright')
    else if (q.exposure === 'balanced') push('balanced-exposure')

    if (q.motionLevel === 'static') push('static')
    else if (q.motionLevel === 'moderate') push('moderate-motion')
    else if (q.motionLevel === 'high') push('high-motion')

    if (q.blurMetricAvailable && typeof q.avgBlur === 'number') {
      if (q.avgBlur >= 12) push('blurry')
      else if (q.avgBlur <= 5) push('sharp')
    }
  }

  if (entry.mediaKind === 'video') {
    const cutCount = Array.isArray(entry.sceneCuts) ? entry.sceneCuts.length : 0
    if (cutCount >= 2) push('multi-cut')
    else if (cutCount === 0 && typeof entry.durationSec === 'number' && entry.durationSec >= 2) push('single-shot')
  }

  const a = entry.audio
  if (a && typeof a === 'object') {
    if (a.silent) push('silent-audio')
    else if (a.available) {
      push('has-audio')
      if (typeof a.integratedLufs === 'number') {
        if (a.integratedLufs < -22) push('quiet-audio')
        else if (a.integratedLufs > -11) push('loud-audio')
      }
    }
  } else if (entry.hasAudio === false) {
    push('silent-audio')
  }

  return tags.slice(0, 20)
}

/**
 * Expand normalized tag strings with matching synonym terms for facet matching.
 * @param {readonly string[]} tags
 */
export function expandTagsFacetText(tags) {
  if (!Array.isArray(tags) || tags.length === 0) return ''
  const out = new Set()
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.trim()) continue
    const clean = tag.trim().toLowerCase()
    out.add(clean)
    const groups = TOKEN_TO_GROUPS.get(clean)
    if (groups) {
      for (const idx of groups) {
        for (const synonym of SYNONYM_GROUPS[idx]) {
          out.add(synonym)
        }
      }
    }
  }
  return [...out].join(' ')
}
