/** Pure authorization policy for model-requested browser tools. */

import type { ToolCall } from './tools.ts'
import type { TabFrame } from './frames.ts'
import type { ApprovalPrompt } from '../security/approval.ts'
import { getUiLocale, type UiLocale } from '../i18n.ts'

export const DEVTOOLS_TOOL_NAMES = new Set([
  'browser_devtools_elements',
  'browser_devtools_set_element_style',
  'browser_devtools_set_element_attribute',
  'browser_console_eval',
  'browser_console_logs',
  'browser_devtools_network',
  'browser_devtools_list_requests',
  'browser_devtools_get_request',
  'browser_devtools_request_body',
])

export function isDevToolsTool(name: string): boolean {
  return DEVTOOLS_TOOL_NAMES.has(name)
}

const PAGE_READS = new Set(['browser_snapshot', 'browser_get_text'])
const STATE_CHANGING_ACTIONS = new Set([
  'browser_click',
  'browser_type',
  'browser_press',
  'browser_clipboard',
  'browser_upload',
  'browser_navigate',
  'browser_open_tab',
  'browser_back',
  'browser_forward',
  'browser_reload',
])

/** Return an approval prompt, or undefined when this call needs no prompt. */
export function approvalPromptForCall(
  call: ToolCall,
  sharePageContent: 'ask' | 'auto' | 'off',
  frames: TabFrame[],
  locale: UiLocale = getUiLocale(),
): ApprovalPrompt | undefined {
  if (isDevToolsTool(call.name)) {
    return {
      kind: 'action',
      action: call.name,
      summary: summarizeDevToolsAction(call, locale),
      origins: uniqueOrigins(frames, frames),
      canTrust: false,
      canTrustSession: true,
    }
  }
  if (call.name === 'browser_screenshot') {
    return {
      kind: 'read',
      action: call.name,
      summary: localized(locale, 'Capture a screenshot of the current page (may contain sensitive content)', '截取当前页面的可视区域截图（可能包含敏感信息）'),
      origins: uniqueOrigins(frames, frames),
      canTrust: false,
    }
  }
  if (PAGE_READS.has(call.name)) {
    if (sharePageContent !== 'ask') return undefined
    const targetFrames = call.name === 'browser_snapshot'
      ? frames
      : frames.filter((frame) => frame.frameId === requestedFrame(call.args))
    return {
      kind: 'read',
      action: call.name,
      summary: call.name === 'browser_snapshot'
        ? localized(locale, 'Read the current page and accessible iframes', '读取当前页面及可访问 iframe')
        : localized(locale, 'Read text from the specified area of the current page', '读取当前页面的指定文本区域'),
      origins: uniqueOrigins(targetFrames, frames),
      canTrust: false,
    }
  }

  if (!STATE_CHANGING_ACTIONS.has(call.name)) return undefined
  if (call.name === 'browser_open_tab') {
    const destination = originFromUrl(typeof call.args.url === 'string' ? call.args.url : '')
    return {
      kind: 'action',
      action: call.name,
      summary: summarizeAction(call, locale),
      // A new tab does not mutate the current page; only the destination matters.
      origins: destination === undefined ? [] : [destination],
      canTrust: destination !== undefined,
    }
  }
  const frameId = requestedFrame(call.args)
  const target = frames.find((frame) => frame.frameId === frameId) ?? frames.find((frame) => frame.frameId === 0)
  const origins = uniqueOrigins(target === undefined ? [] : [target], frames)
  let canTrust = origins.length === 1 && call.name !== 'browser_back' && call.name !== 'browser_forward'
  if (call.name === 'browser_clipboard' || call.name === 'browser_upload') canTrust = false
  if (call.name === 'browser_navigate') {
    const destination = originFromUrl(typeof call.args.url === 'string' ? call.args.url : '')
    if (destination !== undefined && !origins.includes(destination)) origins.push(destination)
    // Do not let an invalid, opaque, or cross-origin navigation become a
    // back door for adding the current page to the persistent allowlist.
    canTrust = destination !== undefined && origins.length === 1 && origins[0] === destination
  }
  return {
    kind: 'action',
    action: call.name,
    summary: summarizeAction(call, locale),
    origins,
    // Cross-origin/invalid navigation and unknown history destinations always
    // require a fresh decision; they must never expand trust implicitly.
    canTrust,
  }
}

function requestedFrame(args: Record<string, unknown>): number {
  return typeof args.frame === 'number' && Number.isInteger(args.frame) && args.frame >= 0 ? args.frame : 0
}

function uniqueOrigins(targets: TabFrame[], allFrames: TabFrame[]): string[] {
  const origins = new Set<string>()
  for (const frame of targets) {
    const origin = effectiveFrameOrigin(frame, allFrames)
    if (origin !== undefined) origins.add(origin)
  }
  return [...origins].sort()
}

function effectiveFrameOrigin(frame: TabFrame, frames: TabFrame[], visited = new Set<number>()): string | undefined {
  if (visited.has(frame.frameId)) return undefined
  visited.add(frame.frameId)
  const direct = originFromUrl(frame.url)
  if (direct !== undefined) return direct
  const parent = frames.find((candidate) => candidate.frameId === frame.parentFrameId)
  return parent === undefined ? undefined : effectiveFrameOrigin(parent, frames, visited)
}

export function originFromUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'blob:') return undefined
    return url.origin === 'null' ? undefined : url.origin
  } catch {
    return undefined
  }
}

function summarizeAction(call: ToolCall, locale: UiLocale): string {
  const frame = typeof call.args.frame === 'number' && call.args.frame !== 0
    ? localized(locale, `, iframe ${call.args.frame}`, `，iframe ${call.args.frame}`)
    : ''
  const index = typeof call.args.index === 'number' ? call.args.index : '?'
  switch (call.name) {
    case 'browser_click': {
      const target = typeof call.args.selector === 'string'
        ? `selected element (${safeInline(call.args.selector)})`
        : `element [${index}]`
      const targetZh = typeof call.args.selector === 'string'
        ? `选择器元素（${safeInline(call.args.selector)}）`
        : `元素 [${index}]`
      const gesture = typeof call.args.action === 'string' && call.args.action !== 'click' ? ` ${call.args.action}` : ''
      return localized(
        locale,
        `${gesture.trim() === '' ? 'Click' : gesture.trim()} ${target}${frame}`,
        `${gesture === '' ? '点击' : gesture.trim()} ${targetZh}${frame}`,
      )
    }
    case 'browser_type': {
      const length = typeof call.args.text === 'string' ? call.args.text.length : 0
      const target = typeof call.args.selector === 'string'
        ? `selected element (${safeInline(call.args.selector)})`
        : typeof call.args.index === 'number'
          ? `element [${index}]`
          : 'focused element'
      const targetZh = typeof call.args.selector === 'string'
        ? `选择器元素（${safeInline(call.args.selector)}）`
        : typeof call.args.index === 'number'
          ? `元素 [${index}]`
          : '当前焦点元素'
      return localized(
        locale,
        `Enter ${length} characters in ${target}${frame} (the text is not shown in this dialog)`,
        `向${targetZh}输入 ${length} 个字符${frame}（文本内容不会显示在确认框）`,
      )
    }
    case 'browser_clipboard': {
      const writing = call.args.action === 'write'
      const html = typeof call.args.html === 'string' && call.args.html !== ''
      return writing
        ? localized(
          locale,
          `Write ${html ? 'text and rich HTML' : 'text'} to the system clipboard`,
          `向系统剪贴板写入${html ? '文本与富文本' : '文本'}`,
        )
        : localized(locale, 'Paste the clipboard into the page', '把剪贴板内容粘贴到页面')
    }
    case 'browser_upload': {
      const names = safeUploadNames(call.args.paths)
      const count = Array.isArray(call.args.paths) ? call.args.paths.length : 0
      const preview = names.length === 0 ? '' : `: ${names.join(', ')}`
      return localized(
        locale,
        `Attach ${count} local file(s) to a page field${preview}`,
        `向页面上传控件附加 ${count} 个本地文件${preview}`,
      )
    }
    case 'browser_press': return localized(
      locale,
      `Press “${safeInline(typeof call.args.key === 'string' ? call.args.key : '')}”${frame}`,
      `发送按键「${safeInline(typeof call.args.key === 'string' ? call.args.key : '')}」${frame}`,
    )
    case 'browser_navigate': return localized(
      locale,
      `Navigate to ${displayUrl(typeof call.args.url === 'string' ? call.args.url : '', locale)}`,
      `导航到 ${displayUrl(typeof call.args.url === 'string' ? call.args.url : '', locale)}`,
    )
    case 'browser_open_tab': return call.args.active === false
      ? localized(
        locale,
        `Open a background tab at ${displayUrl(typeof call.args.url === 'string' ? call.args.url : '', locale)}`,
        `在后台标签页打开 ${displayUrl(typeof call.args.url === 'string' ? call.args.url : '', locale)}`,
      )
      : localized(
        locale,
        `Open a new tab at ${displayUrl(typeof call.args.url === 'string' ? call.args.url : '', locale)}`,
        `在新标签页打开 ${displayUrl(typeof call.args.url === 'string' ? call.args.url : '', locale)}`,
      )
    case 'browser_back': return localized(locale, 'Go back in browser history (destination domain unknown)', '返回浏览历史上一页（目标域名未知）')
    case 'browser_forward': return localized(locale, 'Go forward in browser history (destination domain unknown)', '前进到浏览历史下一页（目标域名未知）')
    case 'browser_reload': return localized(locale, 'Reload the current page', '重新加载当前页面')
    default: return call.name
  }
}

function summarizeDevToolsAction(call: ToolCall, locale: UiLocale): string {
  switch (call.name) {
    case 'browser_devtools_elements':
      return localized(locale, 'Inspect element styles and attributes via Chrome DevTools', '通过 Chrome 开发者工具检查页面元素样式与属性')
    case 'browser_devtools_set_element_style':
      return localized(locale, 'Edit element CSS styles via Chrome DevTools', '通过 Chrome 开发者工具修改元素样式')
    case 'browser_devtools_set_element_attribute':
      return localized(locale, 'Read or edit element attributes via Chrome DevTools', '通过 Chrome 开发者工具读写页面元素属性')
    case 'browser_console_eval':
      return localized(locale, 'Evaluate JavaScript in the page context via Chrome DevTools', '通过 Chrome 开发者工具在页面上下文中执行 JavaScript')
    case 'browser_console_logs':
      return localized(locale, 'Read page console logs via Chrome DevTools', '通过 Chrome 开发者工具读取控制台日志')
    case 'browser_devtools_network':
      return localized(locale, 'Control Chrome DevTools network capture on this tab', '控制当前标签页的开发者工具网络抓包')
    case 'browser_devtools_list_requests':
      return localized(locale, 'List captured network requests via Chrome DevTools', '通过 Chrome 开发者工具查看网络请求列表')
    case 'browser_devtools_get_request':
      return localized(locale, 'Inspect captured request headers and details via Chrome DevTools', '通过 Chrome 开发者工具检查请求详情与响应头')
    case 'browser_devtools_request_body':
      return localized(locale, 'Read captured request or response payload via Chrome DevTools', '通过 Chrome 开发者工具读取请求或响应正文')
    default:
      return call.name
  }
}

function displayUrl(value: string, locale: UiLocale): string {
  try {
    const url = new URL(value)
    return safeInline(`${url.origin}${url.pathname}`, 160)
  } catch {
    return localized(locale, '(invalid URL)', '(无效 URL)')
  }
}

function localized(locale: UiLocale, english: string, chinese: string): string {
  return locale === 'zh' ? chinese : english
}

function safeInline(value: string, maxLength = 40): string {
  const inline = value.replace(/\s+/g, ' ').trim()
  return inline.length <= maxLength ? inline : `${inline.slice(0, maxLength - 1)}…`
}

function safeUploadNames(paths: unknown): string[] {
  if (!Array.isArray(paths)) return []
  const names: string[] = []
  for (const entry of paths) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (trimmed === '') continue
    const base = trimmed.split(/[/\\]/).pop() ?? trimmed
    names.push(safeInline(base, 36))
    if (names.length >= 3) break
  }
  return names
}
