/**
 * Localized copy for the X/Twitter share menu shortcut and feedback toasts.
 *
 * Strictly zero middle dots (U+00B7) across all user-facing strings.
 *
 * @module
 */

import { getUiLocale } from '../../i18n.ts'
import type { XShareSaveOutcome } from '../../background/x-share-save.ts'

export type ShareMenuLocale = 'zh' | 'en'

export interface ShareMenuCopy {
  menuLabel: string
  saving: string
  saved: string
  duplicate: string
  noTweet: string
  accountSaving: string
  accountSaved: string
  accountHandleSep: string
  accountDuplicate: string
  noAccount: string
  accountFailed: string
  unreachable: string
  unauthorized: string
  headerOverflow: string
  timeout: string
  failed: string
}

const COPY_ZH: ShareMenuCopy = {
  menuLabel: '加入灵感采集',
  saving: '正在加入灵感采集…',
  saved: '已加入灵感采集',
  duplicate: '已在灵感采集中',
  noTweet: '无法识别当前帖子链接',
  accountSaving: '正在加入账号监控…',
  accountSaved: '已加入账号监控',
  accountHandleSep: '：',
  accountDuplicate: '该账号已在账号监控中',
  noAccount: '无法识别当前账号主页链接',
  accountFailed: '加入账号监控失败，请重试',
  unreachable: '未连接 OmniMux，请先启动桌面端',
  unauthorized: '未完成配对，请先打开扩展侧边栏连接 OmniMux',
  headerOverflow: '保存失败：本机请求头超限，请清理 127.0.0.1 站点数据后重试',
  timeout: 'OmniMux 响应超时，请稍后重试',
  failed: '加入灵感采集失败，请重试',
}

const COPY_EN: ShareMenuCopy = {
  menuLabel: 'Add to Inspiration Capture',
  saving: 'Saving to Inspiration Capture…',
  saved: 'Added to Inspiration Capture',
  duplicate: 'Already in Inspiration Capture',
  noTweet: 'Could not read this post',
  accountSaving: 'Adding to account monitor…',
  accountSaved: 'Added to account monitor',
  accountHandleSep: ': ',
  accountDuplicate: 'Already in account monitor',
  noAccount: 'Could not identify this profile',
  accountFailed: 'Failed to add account. Try again.',
  unreachable: 'OmniMux is not running. Start the desktop app and retry.',
  unauthorized: 'Not paired yet. Open the OmniMux side panel to connect.',
  headerOverflow: 'Failed to save: too many cookies on 127.0.0.1. Clear site data and retry.',
  timeout: 'OmniMux did not answer in time. Try again.',
  failed: 'Failed to save. Try again.',
}

/** Resolve locale from X's document lang first, then extension locale. */
export function detectShareMenuLocale(doc: Document = document): ShareMenuLocale {
  const htmlLang = (doc.documentElement?.lang || '').toLowerCase()
  if (htmlLang.startsWith('zh')) return 'zh'
  if (htmlLang.startsWith('en')) return 'en'
  return getUiLocale() === 'en' ? 'en' : 'zh'
}

export function shareMenuCopy(locale?: ShareMenuLocale): ShareMenuCopy {
  return (locale ?? detectShareMenuLocale()) === 'en' ? COPY_EN : COPY_ZH
}

/** Map a worker outcome to the exact toast copy shown to the user. */
export function outcomeToastText(outcome: XShareSaveOutcome, copy: ShareMenuCopy): string {
  if (outcome.target === 'account') {
    if (outcome.ok) {
      if (outcome.code === 'duplicate') return copy.accountDuplicate
      const bareHandle = typeof outcome.handle === 'string'
        ? outcome.handle.trim().replace(/^@+/, '')
        : ''
      return bareHandle === ''
        ? copy.accountSaved
        : `${copy.accountSaved}${copy.accountHandleSep}@${bareHandle}`
    }
    switch (outcome.code) {
      case 'invalid-request':
        return copy.noAccount
      case 'unreachable':
        return copy.unreachable
      case 'unauthorized':
        return copy.unauthorized
      case 'header-overflow':
        return copy.headerOverflow
      case 'timeout':
        return copy.timeout
      default:
        return copy.accountFailed
    }
  }
  if (outcome.ok) {
    return outcome.code === 'duplicate' ? copy.duplicate : copy.saved
  }
  switch (outcome.code) {
    case 'invalid-request':
      return copy.noTweet
    case 'unreachable':
      return copy.unreachable
    case 'unauthorized':
      return copy.unauthorized
    case 'header-overflow':
      return copy.headerOverflow
    case 'timeout':
      return copy.timeout
    default:
      return copy.failed
  }
}
