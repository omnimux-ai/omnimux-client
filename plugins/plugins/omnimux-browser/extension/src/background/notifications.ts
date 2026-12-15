import type { ServerFrame } from 'omnimux-browser/src/protocol.ts'
import { getUiLocale } from '../i18n.ts'
import type { ApprovalRequest } from '../security/approval.ts'
import type { Settings } from './bridge-discovery.ts'

export const TASK_NOTIFICATION_PREFIX = 'dsh-browser-task:'
export const APPROVAL_NOTIFICATION_PREFIX = 'dsh-browser-approval:'

export function taskNotificationId(sessionId: string, turn: number): string {
  return `${TASK_NOTIFICATION_PREFIX}${sessionId}:${turn}`
}

export function approvalNotificationId(id: string): string {
  return `${APPROVAL_NOTIFICATION_PREFIX}${id}`
}

export function eventMessageText(event: { data?: unknown }): string {
  const data = event.data
  if (typeof data !== 'object' || data === null) return ''
  const message = (data as { message?: unknown }).message ?? data
  if (typeof message !== 'object' || message === null) return ''
  const source = (message as { source?: { kind?: unknown } }).source
  if (source?.kind !== 'user') return ''
  const content = (message as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: string; text: string } =>
      typeof block === 'object' && block !== null
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string')
    .map((block) => block.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function clipText(text: string, limit: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length <= limit ? normalized : `${normalized.slice(0, limit - 1).trimEnd()}…`
}

export interface NotificationControllerDeps {
  panelPorts: Set<chrome.runtime.Port>
  getSettings: () => Pick<Settings, 'approvalNotifications'>
  getApprovalWindowId: (id: string) => number | undefined
  openAssistantPanel: (windowId?: number) => void
}

/** Own task completion and approval desktop notifications, plus pending click-to-locate state. */
export function createNotificationController({
  panelPorts,
  getSettings,
  getApprovalWindowId,
  openAssistantPanel,
}: NotificationControllerDeps) {
  /** sessionId -> last user prompt + current turn; bounded so stale entries die. */
  const taskPrompts = new Map<string, { prompt: string; turn: number }>()
  /** Session + turn waiting for a panel to consume after a notification click. */
  let pendingTaskLocate: { sessionId: string; turn: number } | null = null

  /**
   * Watch session events for task lifecycle facts the panel cannot see with no
   * window open: user prompts seed the notification copy, turn/end fires it.
   */
  function observeSessionEvent(frame: ServerFrame): void {
    const payload = (frame as { frame?: { method?: string; payload?: unknown } }).frame
    if (payload?.method !== 'session/event' || typeof payload.payload !== 'object' || payload.payload === null) return
    const record = payload.payload as { sessionId?: unknown; event?: { type?: string; seq?: number; data?: unknown } }
    const sessionId = record.sessionId
    const event = record.event
    if (typeof sessionId !== 'string' || event === undefined || event.type === undefined) return
    if (event.type === 'user/message') {
      const text = eventMessageText(event)
      if (text !== '') taskPrompts.set(sessionId, { prompt: text, turn: taskPrompts.get(sessionId)?.turn ?? 0 })
      if (taskPrompts.size > 64) {
        const oldest = taskPrompts.keys().next().value
        if (oldest !== undefined) taskPrompts.delete(oldest)
      }
      return
    }
    if (event.type === 'turn/start') {
      const turn = (event.data as { turn?: unknown } | undefined)?.turn
      const current = taskPrompts.get(sessionId)
      taskPrompts.set(sessionId, {
        prompt: current?.prompt ?? '',
        turn: typeof turn === 'number' ? turn : (current?.turn ?? 0) + 1,
      })
      return
    }
    if (event.type === 'turn/end') {
      if (panelPorts.size > 0) return
      const info = taskPrompts.get(sessionId)
      const turn = info?.turn ?? 0
      const reason = (event.data as { reason?: { kind?: unknown } } | undefined)?.reason
      const failed = reason?.kind === 'error' || reason?.kind === 'canceled'
      const zh = getUiLocale() === 'zh'
      const title = failed
        ? (zh ? '任务未完成' : 'Task failed')
        : (zh ? '任务完成' : 'Task completed')
      const preview = info !== undefined && info.prompt !== ''
        ? clipText(info.prompt, 60)
        : (zh ? `第 ${turn} 个任务` : `Task ${turn}`)
      pendingTaskLocate = { sessionId, turn }
      void Promise.resolve(chrome.notifications.create(taskNotificationId(sessionId, turn), {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
        title,
        message: preview,
        requireInteraction: true,
      })).catch(() => {})
    }
  }

  function deliverPendingTaskLocate(port: chrome.runtime.Port): void {
    if (pendingTaskLocate === null) return
    try {
      port.postMessage({ type: 'task.locate', ...pendingTaskLocate })
    } catch { /* port closed */ }
  }

  function broadcastApprovalResolved(id: string): void {
    for (const port of panelPorts) {
      try { port.postMessage({ type: 'approval.resolved', id }) } catch { /* port already closed */ }
    }
  }

  function deliverApproval(request: ApprovalRequest): boolean {
    let delivered = false
    for (const port of panelPorts) {
      try {
        port.postMessage({ type: 'approval.request', request })
        delivered = true
      } catch { /* port already closed */ }
    }
    return delivered
  }

  function notifyApproval(request: ApprovalRequest, _windowId: number): void {
    if (!getSettings().approvalNotifications) return
    const copy = getUiLocale() === 'zh'
      ? {
          title: '浏览器操作等待确认',
          message: '点击通知打开 OmniMux 浏览器助手，并在 60 秒内确认或拒绝。',
        }
      : {
          title: 'Browser action awaiting approval',
          message: 'Click to open OmniMux Browser Assistant, then allow or deny within 60 seconds.',
        }
    void Promise.resolve(chrome.notifications.create(approvalNotificationId(request.id), {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
      title: copy.title,
      message: copy.message,
      requireInteraction: true,
    })).catch(() => {})
  }

  function clearApprovalNotification(id: string): void {
    void Promise.resolve(chrome.notifications.clear(approvalNotificationId(id))).catch(() => {})
  }

  function handleNotificationClick(notificationId: string): void {
    if (notificationId.startsWith(TASK_NOTIFICATION_PREFIX)) {
      const rest = notificationId.slice(TASK_NOTIFICATION_PREFIX.length)
      const splitAt = rest.lastIndexOf(':')
      const sessionId = splitAt === -1 ? rest : rest.slice(0, splitAt)
      const turn = splitAt === -1 ? (pendingTaskLocate?.turn ?? 0) : (Number(rest.slice(splitAt + 1)) || 0)
      void Promise.resolve(chrome.notifications.clear(notificationId)).catch(() => {})
      pendingTaskLocate = { sessionId, turn }
      void Promise.resolve(chrome.windows.getLastFocused()).then((win) => {
        openAssistantPanel(win?.id)
        for (const port of panelPorts) {
          try {
            port.postMessage({ type: 'task.locate', sessionId, turn })
          } catch { /* port already closed */ }
        }
        if (panelPorts.size > 0) pendingTaskLocate = null
      }).catch(() => {})
      return
    }
    if (!notificationId.startsWith(APPROVAL_NOTIFICATION_PREFIX)) return
    const id = notificationId.slice(APPROVAL_NOTIFICATION_PREFIX.length)
    const windowId = getApprovalWindowId(id)
    if (windowId === undefined) return
    clearApprovalNotification(id)
    openAssistantPanel(windowId)
  }

  return {
    observeSessionEvent,
    deliverPendingTaskLocate,
    deliverApproval,
    notifyApproval,
    clearApprovalNotification,
    broadcastApprovalResolved,
    handleNotificationClick,
  }
}
