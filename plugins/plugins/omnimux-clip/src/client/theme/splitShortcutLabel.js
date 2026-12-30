// Match trailing ASCII parenthesized keyboard shortcut labels such as:
// "选择工具 (V)", "Undo (⌘Z)", "Go to start (Home)", "Split (S)", "Delete (Del)",
// while leaving explanatory Chinese parentheses like "已保存（工程保存在此设备上）" intact.
const TRAILING_SHORTCUT_RE = /^(.*?)\s*\(((?:(?:[⇧⌥⌃⌘]|Shift\+|Alt\+|Ctrl\+|Cmd\+)\s*)*(?:[A-Za-z0-9]|F(?:1[0-2]|[1-9])|Space|Home|End|Del|Delete|Enter|Esc|Escape|Tab|Arrow(?:Up|Down|Left|Right)|[←→↑↓⌫↵⇧]))\)$/

/**
 * Splits a trailing parenthesized keyboard shortcut from a tooltip label.
 * @param {string | null | undefined} text
 * @returns {{ title: string, shortcut: string | null }}
 */
export function splitShortcutLabel(text) {
  if (typeof text !== 'string') return { title: '', shortcut: null }
  const trimmed = text.trim()
  if (!trimmed) return { title: '', shortcut: null }
  const match = TRAILING_SHORTCUT_RE.exec(trimmed)
  if (!match) return { title: trimmed, shortcut: null }
  const title = match[1].trim()
  const shortcut = match[2].trim()
  if (!title || !shortcut) return { title: trimmed, shortcut: null }
  return { title, shortcut }
}
