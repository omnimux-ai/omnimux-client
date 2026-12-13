/**
 * `@` material-mention menu placement, thumbnail sanitization, and composer
 * selection capture helpers. Decoupled from composer density layout rules.
 */

import { listSessionMaterials, materialCandidates, parseMaterialMention } from './attachments/materialMentionSource.ts'

const MENTION_UP_ATTR = 'data-omnimux-mention-up'
const MENTION_MENU_HEIGHT = 320

let placeMentionMenuRaf = null

function hostWindow() {
  return typeof globalThis.window !== 'undefined' ? globalThis.window : undefined
}

function hostDocument() {
  return typeof globalThis.document !== 'undefined' ? globalThis.document : hostWindow()?.document
}

/**
 * rAF 防抖节流调度 placeMentionMenu，避免高频 MutationObserver 导致持续卡顿
 * @param {Document | undefined} doc
 */
export function schedulePlaceMentionMenu(doc = hostDocument()) {
  if (placeMentionMenuRaf != null) return
  const win = hostWindow()
  const raf = (win && typeof win.requestAnimationFrame === 'function')
    ? win.requestAnimationFrame.bind(win)
    : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16))
  placeMentionMenuRaf = raf(() => {
    placeMentionMenuRaf = null
    placeMentionMenu(doc)
  })
}

/**
 * 取消已调度的 placeMentionMenu
 */
export function cancelScheduledPlaceMentionMenu() {
  if (placeMentionMenuRaf == null) return
  const win = hostWindow()
  const cancel = (win && typeof win.cancelAnimationFrame === 'function')
    ? win.cancelAnimationFrame.bind(win)
    : (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)
  cancel(placeMentionMenuRaf)
  placeMentionMenuRaf = null
}

/**
 * 校验并清洗缩略图 URL：
 * 严格白名单限制为 http:, https:, blob: 或合法的相对/绝对路径，
 * 彻底过滤换行符、控制字符、引号、括号、反斜杠等危险字符，杜绝 CSS 属性注入。
 * @param {unknown} rawUrl
 * @returns {string} 安全的 URL 字符串，校验失败返回空字符串
 */
export function sanitizeThumbnailUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) return ''

  // 严禁包含控制字符、换行符、引号、括号或反斜杠（避免跳出 url("...")）
  if (/[\x00-\x1f\x7f\r\n"'\\()]/.test(trimmed)) {
    return ''
  }

  // 严格协议与路径格式白名单
  // 若包含冒号，只允许 http:, https:, blob: 协议；其余（如 data:, javascript:, file: 等）一律拒绝
  if (trimmed.includes(':')) {
    if (/^https?:\/\/[^\s"'()<>]+$/i.test(trimmed)) {
      return trimmed
    }
    if (/^blob:[^\s"'()<>]+$/i.test(trimmed)) {
      return trimmed
    }
    return ''
  }

  // 不含冒号时：
  // 1. 绝对路径（以单个 / 开头，禁止 // 开头）
  if (/^\/[^/\s"'()<>][^\s"'()<>]*$/.test(trimmed)) {
    return trimmed
  }
  // 2. 相对路径（以 ./ 或 ../ 或 普通名称/路径 开头）
  if (/^(?:\.\.?\/|[a-zA-Z0-9_-])[^\s"'()<>]*$/.test(trimmed)) {
    return trimmed
  }

  return ''
}

/**
 * Clone the active text selection range when it falls inside the composer editor.
 * @param {Document | undefined} [doc]
 * @returns {Range | null}
 */
export function captureComposerSelection(doc = hostDocument()) {
  const win = doc?.defaultView || hostWindow()
  const sel = win?.getSelection?.()
  if (sel && sel.rangeCount > 0) {
    try {
      const range = sel.getRangeAt(0)
      const editor = doc?.querySelector?.(
        '[data-composer-card] [contenteditable="true"], [data-lexical-editor="true"], [data-composer-input="true"], div[role="textbox"][contenteditable="true"]'
      )
      if (editor && editor.contains(range.commonAncestorContainer)) {
        return range.cloneRange()
      }
      return null
    } catch {
      return null
    }
  }
  return null
}

/**
 * 输入框靠近页面顶部时，菜单从下方展开；否则从上方展开。
 * 素材行的缩略图地址写到行上，样式用它画在名称前面。
 * 严禁全局影响斜杠/模型/加号等非 @ 引用菜单。
 * @param {Document | undefined} doc
 */
export function placeMentionMenu(doc = hostDocument()) {
  if (!doc?.querySelectorAll) return
  const menus = doc.querySelectorAll('[data-trigger-menu]')
  if (!menus || menus.length === 0) {
    return
  }

  const materials = listSessionMaterials('')

  menus.forEach((menu) => {
    const card = menu.closest?.('[data-composer-card]')
      || (() => {
          const sessionId = hostWindow()?.__omnimuxAttachments?.getActiveSessionId?.() || ''
          if (sessionId && typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
            try {
              const safeSessionId = CSS.escape(sessionId)
              const active = doc.querySelector?.(`[data-composer-card][data-session-id="${safeSessionId}"]`)
              if (active) return active
            } catch {
              /* ignore CSS.escape failures and selector syntax errors */
            }
          }
          return doc.querySelector?.('[data-composer-card]')
        })()
    if (!card) return

    // 1. 严格限定仅对 @ 引用/素材菜单生效：
    // 仅依据强结构化特征判定（data-source="material"、id 匹配、data-material-id、data-value 结构），
    // 移除自引用检查与弱文本标题匹配，杜绝假阳性并确保容器复用时能正常清理专有标记
    const optionRows = typeof menu.querySelectorAll === 'function' ? Array.from(menu.querySelectorAll('[role="option"]')) : []
    const hasMaterialItems = Boolean(
      menu.getAttribute?.('data-source') === 'material' ||
      menu.querySelector?.('[data-source="material"]') ||
      menu.querySelector?.('[id^="dsh-slash-option-material-"]') ||
      menu.querySelector?.('[data-material-id]') ||
      optionRows.some((r) => {
        if (r.id && /^dsh-slash-option-material-/.test(r.id)) return true
        if (r.getAttribute?.('data-source') === 'material') return true
        if (r.getAttribute?.('data-material-id')) return true
        const val = r.getAttribute?.('data-value') || ''
        return val.startsWith('material:')
      })
    )

    if (!hasMaterialItems) {
      // 非素材引用菜单，移除专有标记并跳过，绝不修改其位置或样式
      menu.removeAttribute?.('data-omnimux-mention-menu')
      return
    }

    // 标记为专有 @ 引用菜单
    menu.setAttribute?.('data-omnimux-mention-menu', 'true')

    // 2. 测量菜单实际高度与坐标，自适应上下翻转
    const rect = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null
    const top = rect && typeof rect.top === 'number' ? rect.top : 9999
    const menuHeight = menu.offsetHeight || MENTION_MENU_HEIGHT
    if (top < menuHeight + 8) {
      card.removeAttribute(MENTION_UP_ATTR)
    } else {
      card.setAttribute(MENTION_UP_ATTR, 'true')
    }

    // 3. 构建全量与基于当前输入过滤的素材映射（复用外层已获取的 materials）
    const materialsById = new Map()
    const materialsByTitle = new Map()
    for (const item of materials) {
      if (item.id) materialsById.set(item.id, item)
      if (item.title) {
        if (!materialsByTitle.has(item.title)) {
          materialsByTitle.set(item.title, [])
        }
        materialsByTitle.get(item.title).push(item)
      }
    }

    // 尝试从卡片输入框探测当前的 mention 搜索词（例如 @xxx）
    let query = ''
    let currentCandidates = null
    const inputEl = card.querySelector?.('textarea, [contenteditable]')
    if (inputEl) {
      const text = inputEl.value ?? inputEl.textContent ?? ''
      const match = /(?:^|\s)@([^\s@]*)$/.exec(text)
      if (match) {
        query = match[1] || ''
        try {
          currentCandidates = materialCandidates('', query)
        } catch { /* ignore */ }
      }
    }

    // 4. 遍历菜单行，通过稳定映射绑定缩略图，防止搜索过滤错位
    menu.querySelectorAll('[role="option"]').forEach((row) => {
      const itemName = (row.querySelector?.('[class*="itemName"]')?.textContent || row.textContent || '').trim()
      let matchedItem = null

      // A. 优先从行 DOM 属性提取稳定标识 (data-material-id / data-id / data-entity-id / data-value)
      const explicitId = row.getAttribute?.('data-material-id') || row.getAttribute?.('data-id')
      if (explicitId && materialsById.has(explicitId)) {
        matchedItem = materialsById.get(explicitId)
      }

      if (!matchedItem) {
        const val = row.getAttribute?.('data-value') || ''
        const parsed = parseMaterialMention(val)
        if (parsed?.id && materialsById.has(parsed.id)) {
          matchedItem = materialsById.get(parsed.id)
        }
      }

      // B. 尝试从经过滤的 candidates 中根据索引精确匹配
      const m = row.id ? /^dsh-slash-option-material-(\d+)$/.exec(row.id) : null
      const idx = m ? parseInt(m[1], 10) : -1

      if (!matchedItem && idx >= 0 && currentCandidates && currentCandidates[idx]) {
        const cand = currentCandidates[idx]
        if (!itemName || cand.name === itemName) {
          const parsed = parseMaterialMention(cand.value)
          if (parsed?.id && materialsById.has(parsed.id)) {
            matchedItem = materialsById.get(parsed.id)
          }
        }
      }

      // C. 从行内展示的素材标题稳定映射（同名歧义时不随意挑选首项，避免错配）
      let titleAmbiguous = false
      if (!matchedItem && itemName && materialsByTitle.has(itemName)) {
        const list = materialsByTitle.get(itemName)
        if (list.length === 1) {
          matchedItem = list[0]
        } else if (list.length > 1) {
          // 存在同名歧义：尝试结合行内可能携带的扩展名/文本辅助确认
          const rowText = (row.textContent || '').toLowerCase()
          const matchedByExt = list.filter((item) => {
            const ext = (item.extension || '').toLowerCase().replace(/^\./, '')
            return ext && rowText.includes(ext)
          })
          if (matchedByExt.length === 1) {
            matchedItem = matchedByExt[0]
          } else {
            // 无法确定唯一性时，不随意挑选第一项，避免错配
            matchedItem = null
            titleAmbiguous = true
          }
        }
      }

      // D. 无过滤时的索引回退兜底（仅在行名称与全量项一致且无同名歧义时才允许采用，杜绝错配）
      if (!matchedItem && !titleAmbiguous && idx >= 0 && materials[idx]) {
        if (!itemName || materials[idx].title === itemName) {
          const titleMatches = materialsByTitle.get(materials[idx].title)
          if (!titleMatches || titleMatches.length === 1) {
            matchedItem = materials[idx]
          }
        }
      }

      const rawSrc = matchedItem?.previewUrl || ''
      const safeSrc = sanitizeThumbnailUrl(rawSrc)
      if (!safeSrc) {
        row.removeAttribute('data-omnimux-thumb')
        row.style?.removeProperty?.('--omnimux-thumb')
        return
      }

      row.setAttribute('data-omnimux-thumb', 'true')
      row.style?.setProperty?.('--omnimux-thumb', `url("${safeSrc}")`)
    })
  })
}
