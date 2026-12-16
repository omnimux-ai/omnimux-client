/** IPC channels and runtime boundary validators for the embedded OmniMux web workbench. */

export const OMNIMUX_WEB_IPC = {
  bootstrap: 'omnimux-web:bootstrap',
  requestSsoTicket: 'omnimux-web:request-sso-ticket',
  saveToAssets: 'omnimux-web:save-to-assets',
  sendToChat: 'omnimux-web:send-to-chat',
  openExternal: 'omnimux-web:open-external',
  localeChanged: 'omnimux-web:locale-changed',
  expectedUserChanged: 'omnimux-web:expected-user-changed',
  taskEvent: 'omnimux-web:task-event',
  open: 'dsh-next:omnimux-web-open',
  setBounds: 'dsh-next:omnimux-web-bounds',
  setVisible: 'dsh-next:omnimux-web-visible',
  reload: 'dsh-next:omnimux-web-reload',
  close: 'dsh-next:omnimux-web-close',
  notifyTaskEvent: 'dsh-next:omnimux-web-task-event',
  actionEvent: 'dsh-next:omnimux-web-action',
} as const

export type OmniMuxWebLocale = 'zh' | 'en'

export interface OmniMuxWebBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OmniMuxWebTaskEvent {
  type: 'task-created' | 'task-updated'
  taskId?: string
  action?: string
}

export interface OmniMuxWebSaveAssetPayload {
  taskId: string
  kind: 'sheet' | 'multiview' | 'styling'
  imageUrl: string
  name?: string
}

export interface OmniMuxWebSaveAssetResult {
  ok: boolean
  assetId?: string
  alreadySaved?: boolean
  error?: string
}

export interface OmniMuxWebSendChatPayload {
  kind: 'image' | 'video'
  url: string
  taskId?: string
  title?: string
}

export interface OmniMuxWebChatResult {
  ok: boolean
  error?: string
}

export interface OmniMuxWebChatHandoffEvent {
  type: 'send-to-chat'
  kind: 'image' | 'video'
  localPath: string
  fileName: string
  mimeType: string
  title?: string
  previewUrl?: string
  taskId?: string
}

export interface OmniMuxWebOpenOptions {
  surface?: 'influencer'
  siteBaseUrl?: string
  recreate?: string
  visible?: boolean
}

export interface OmniMuxWebOpenResult {
  ok: boolean
  url?: string
  error?: string
}

export interface OmniMuxWebBootstrapPayload {
  origin: string
  locale: OmniMuxWebLocale
  expectedUserId: number | null
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value as Record<string, unknown>
}

export function isLoopbackOrigin(parsed: URL): boolean {
  return parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
}

export function parseOmniMuxWebSiteOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || !URL.canParse(trimmed)) return undefined
  const parsed = new URL(trimmed)
  if (parsed.username || parsed.password) return undefined
  if (parsed.protocol === 'https:' || isLoopbackOrigin(parsed)) return parsed.origin
  return undefined
}

export function parseAllowedExternalUrl(value: unknown, allowedSiteOrigin?: string): string {
  if (typeof value !== 'string') throw new Error('Invalid external URL')
  const trimmed = value.trim()
  if (!trimmed || !URL.canParse(trimmed)) throw new Error('Invalid external URL')
  const parsed = new URL(trimmed)
  if (parsed.username || parsed.password) throw new Error('External URL must not contain credentials')
  if (parsed.protocol === 'https:' || (allowedSiteOrigin !== undefined && parsed.origin === allowedSiteOrigin)) {
    return parsed.href
  }
  throw new Error('Disallowed external URL scheme')
}

export function parseOmniMuxWebMediaUrl(value: unknown, allowedSiteOrigin?: string): string {
  if (typeof value !== 'string') throw new Error('Invalid media URL')
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Invalid media URL')
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && allowedSiteOrigin !== undefined) {
    const resolved = new URL(trimmed, allowedSiteOrigin)
    if (resolved.origin !== allowedSiteOrigin || resolved.username || resolved.password) {
      throw new Error('Invalid relative media URL')
    }
    return resolved.href
  }
  return parseAllowedExternalUrl(trimmed, allowedSiteOrigin)
}

export function parseOmniMuxWebBounds(value: unknown): OmniMuxWebBounds {
  const row = asRecord(value, 'OmniMux Web bounds')
  const result: OmniMuxWebBounds = { x: 0, y: 0, width: 0, height: 0 }
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const n = row[key]
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100_000) {
      throw new Error('Invalid OmniMux Web bounds')
    }
    result[key] = Math.round(n)
  }
  return result
}

export function parseOmniMuxWebTaskEvent(value: unknown): OmniMuxWebTaskEvent {
  const row = asRecord(value, 'OmniMux Web task event')
  if (row.type !== 'task-created' && row.type !== 'task-updated') {
    throw new Error('Invalid OmniMux Web task event type')
  }
  const event: OmniMuxWebTaskEvent = { type: row.type }
  if (typeof row.taskId === 'string' && row.taskId.trim()) event.taskId = row.taskId.trim().slice(0, 128)
  if (typeof row.action === 'string' && row.action.trim()) event.action = row.action.trim().slice(0, 64)
  return event
}

export function parseOmniMuxWebSaveAssetPayload(value: unknown, allowedSiteOrigin?: string): OmniMuxWebSaveAssetPayload {
  const row = asRecord(value, 'save asset payload')
  const taskId = typeof row.taskId === 'string' ? row.taskId.trim() : ''
  if (!taskId || taskId.length > 128) throw new Error('Invalid taskId')
  if (row.kind !== 'sheet' && row.kind !== 'multiview' && row.kind !== 'styling') {
    throw new Error('Invalid asset kind')
  }
  const imageUrl = parseOmniMuxWebMediaUrl(row.imageUrl, allowedSiteOrigin)
  const result: OmniMuxWebSaveAssetPayload = { taskId, kind: row.kind, imageUrl }
  if (typeof row.name === 'string' && row.name.trim()) result.name = row.name.trim().slice(0, 120)
  return result
}

export function parseOmniMuxWebSendChatPayload(value: unknown, allowedSiteOrigin?: string): OmniMuxWebSendChatPayload {
  const row = asRecord(value, 'send-to-chat payload')
  if (row.kind !== 'image' && row.kind !== 'video') throw new Error('Invalid chat media kind')
  const url = parseOmniMuxWebMediaUrl(row.url, allowedSiteOrigin)
  const result: OmniMuxWebSendChatPayload = { kind: row.kind, url }
  if (typeof row.taskId === 'string' && row.taskId.trim()) result.taskId = row.taskId.trim().slice(0, 128)
  if (typeof row.title === 'string' && row.title.trim()) result.title = row.title.trim().slice(0, 200)
  return result
}
