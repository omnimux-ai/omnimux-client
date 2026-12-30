/**
 * Registers right-sidebar document previews, streaming media playback,
 * inspectors, safe in-place editor, and unpreviewable binary explanations
 * through DSH's optional `documentPreviews` and `sidebar.right.tab.document*`
 * extension points. Keeps DSH built-in read-only renderers as default.
 * @module omnimux-viewer/sidebar/register
 */

import { createElement, type ComponentType } from 'react'
import {
  SIDEBAR_ARCHIVE_EXTS,
  SIDEBAR_EXT_IMAGE_EXTS,
  SIDEBAR_FONT_EXTS,
  SIDEBAR_OPENDOC_EXTS,
  SIDEBAR_SQLITE_EXTS,
  SIDEBAR_SWITCHER_EDITOR_EXTS,
  SIDEBAR_VIDEO_EXTS,
  SIDEBAR_AUDIO_EXTS,
} from './address.ts'

export const SIDEBAR_VIDEO_ID = 'omnimux-viewer/sidebar-video'
export const SIDEBAR_AUDIO_ID = 'omnimux-viewer/sidebar-audio'
export const SIDEBAR_EXT_IMAGE_ID = 'omnimux-viewer/sidebar-ext-image'
export const SIDEBAR_OPENDOC_ID = 'omnimux-viewer/sidebar-opendoc'
export const SIDEBAR_ARCHIVE_ID = 'omnimux-viewer/sidebar-archive'
export const SIDEBAR_SQLITE_ID = 'omnimux-viewer/sidebar-sqlite'
export const SIDEBAR_FONT_ID = 'omnimux-viewer/sidebar-font'
export const SIDEBAR_EDITOR_ID = 'omnimux-viewer/sidebar-editor'
export const SIDEBAR_PIN_ACTION_ID = 'omnimux-viewer/sidebar-pin-action'
export const SIDEBAR_PIN_MENU_ITEM_ID = 'omnimux-viewer/sidebar-pin-menu-item'
export const SIDEBAR_EDIT_ACTION_ID = 'omnimux-viewer/sidebar-edit-action'
export const SIDEBAR_UNPREVIEWABLE_ID = 'omnimux-viewer/sidebar-unpreviewable-note'

export interface SidebarStageComponents {
  readonly SidebarMediaBody?: ComponentType<any>
  readonly SidebarVideoAction?: ComponentType<any>
  readonly SidebarArchiveBody?: ComponentType<any>
  readonly SidebarSqliteBody?: ComponentType<any>
  readonly SidebarFontBody?: ComponentType<any>
  readonly SidebarTextEditorBody?: ComponentType<any>
  readonly SidebarPreviewPinAction?: ComponentType<any>
  readonly SidebarPreviewPinMenuItem?: ComponentType<any>
  readonly SidebarEditHeaderAction?: ComponentType<any>
  readonly SidebarUnpreviewableNote?: ComponentType<any>
}

interface RegisterableContext {
  documentPreviews?: {
    register(definition: {
      id: string
      extensions: readonly string[]
      binaryExtensions?: readonly string[]
      priority?: 'builtin' | 'extension'
      title: () => string
      loading: 'text-pages' | 'bytes-complete' | 'renderer'
      wrap?: boolean
    }): () => void
  }
  slots?: {
    inject(name: string, register: () => () => void): () => void
    register(spec: Record<string, unknown>, component: ComponentType<any>): () => void
  }
  locale?: { bind(ns: string): (key: string) => string }
  effect?: (fn: () => (() => void) | void, label?: string) => void
}

export interface DocumentPreviewEntrySpec {
  readonly id: string
  readonly extensions: readonly string[]
  readonly binaryExtensions?: readonly string[]
  readonly priority: 'builtin' | 'extension'
  readonly titleKey: string
  readonly loading: 'renderer'
  readonly wrap: boolean
  readonly componentKey: keyof SidebarStageComponents
}

export const SIDEBAR_DOCUMENT_ENTRIES: readonly DocumentPreviewEntrySpec[] = [
  {
    id: SIDEBAR_VIDEO_ID,
    extensions: SIDEBAR_VIDEO_EXTS,
    binaryExtensions: SIDEBAR_VIDEO_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.video',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarMediaBody',
  },
  {
    id: SIDEBAR_AUDIO_ID,
    extensions: SIDEBAR_AUDIO_EXTS,
    binaryExtensions: SIDEBAR_AUDIO_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.audio',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarMediaBody',
  },
  {
    id: SIDEBAR_EXT_IMAGE_ID,
    extensions: SIDEBAR_EXT_IMAGE_EXTS,
    binaryExtensions: SIDEBAR_EXT_IMAGE_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.image',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarMediaBody',
  },
  {
    id: SIDEBAR_OPENDOC_ID,
    extensions: SIDEBAR_OPENDOC_EXTS,
    binaryExtensions: SIDEBAR_OPENDOC_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.opendoc',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarMediaBody',
  },
  {
    id: SIDEBAR_ARCHIVE_ID,
    extensions: SIDEBAR_ARCHIVE_EXTS,
    binaryExtensions: SIDEBAR_ARCHIVE_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.archive',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarArchiveBody',
  },
  {
    id: SIDEBAR_SQLITE_ID,
    extensions: SIDEBAR_SQLITE_EXTS,
    binaryExtensions: SIDEBAR_SQLITE_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.sqlite',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarSqliteBody',
  },
  {
    id: SIDEBAR_FONT_ID,
    extensions: SIDEBAR_FONT_EXTS,
    binaryExtensions: SIDEBAR_FONT_EXTS,
    priority: 'extension',
    titleKey: 'sidebar.title.font',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarFontBody',
  },
  // Secondary `builtin` priority registered AFTER DSH's built-in renderers so
  // Markdown/Code/HTML/CSV ALWAYS stay default while Editor appears in the switcher.
  {
    id: SIDEBAR_EDITOR_ID,
    extensions: SIDEBAR_SWITCHER_EDITOR_EXTS,
    priority: 'builtin',
    titleKey: 'sidebar.title.editor',
    loading: 'renderer',
    wrap: false,
    componentKey: 'SidebarTextEditorBody',
  },
]

export function registerSidebarDocumentExtensions(
  ctx: RegisterableContext,
  options: {
    readonly namespace: string
    readonly loadStage: () => Promise<SidebarStageComponents>
    readonly getCachedStage: () => SidebarStageComponents | null
    readonly makeLazy: (key: keyof SidebarStageComponents) => ComponentType<any>
  },
): () => void {
  const disposers: (() => void)[] = []
  const docPreviews = ctx.documentPreviews
  const slots = ctx.slots
  if (!docPreviews || !slots) return () => {}

  const t = ctx.locale?.bind(options.namespace) ?? ((k: string) => k)

  for (const entry of SIDEBAR_DOCUMENT_ENTRIES) {
    disposers.push(docPreviews.register({
      id: entry.id,
      extensions: entry.extensions,
      ...(entry.binaryExtensions ? { binaryExtensions: entry.binaryExtensions } : {}),
      priority: entry.priority,
      title: () => t(entry.titleKey),
      loading: entry.loading,
      wrap: entry.wrap,
    }))
    const LazyBody = options.makeLazy(entry.componentKey)
    disposers.push(slots.inject('sidebar.right.tab.document', () => slots.register({
      name: 'sidebar.right.tab.document',
      key: entry.id,
      locale: options.namespace,
    }, LazyBody)))
  }

  const LazyVideoAction = options.makeLazy('SidebarVideoAction')
  disposers.push(slots.inject('sidebar.right.tab.document.action', () => slots.register({
    name: 'sidebar.right.tab.document.action',
    key: SIDEBAR_VIDEO_ID,
    locale: options.namespace,
  }, LazyVideoAction)))

  const LazyPinAction = options.makeLazy('SidebarPreviewPinAction')
  disposers.push(slots.inject('sidebar.right.tab.document.actions', () => slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: SIDEBAR_PIN_ACTION_ID,
    order: 40,
    label: () => t('sidebar.pinTab'),
    locale: options.namespace,
    inject: (sessionId: string) => ({ sessionId }),
  }, (props: Record<string, unknown>) => createElement(LazyPinAction, props))))

  const LazyPinMenuItem = options.makeLazy('SidebarPreviewPinMenuItem')
  disposers.push(slots.inject('sidebar.right.tab.menu.item', () => slots.register({
    name: 'sidebar.right.tab.menu.item',
    id: SIDEBAR_PIN_MENU_ITEM_ID,
    order: 40,
    label: () => t('sidebar.pinMenuPin'),
    locale: options.namespace,
    inject: (sessionId: string) => ({ sessionId }),
  }, (props: Record<string, unknown>) => createElement(LazyPinMenuItem, props))))

  const LazyEditHeader = options.makeLazy('SidebarEditHeaderAction')
  disposers.push(slots.inject('sidebar.right.tab.document.actions', () => slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: SIDEBAR_EDIT_ACTION_ID,
    order: 50,
    label: () => t('sidebar.editorOpen'),
    locale: options.namespace,
    inject: (sessionId: string) => ({ sessionId }),
  }, (props: Record<string, unknown>) => createElement(LazyEditHeader, props))))

  const LazyUnpreviewable = options.makeLazy('SidebarUnpreviewableNote')
  disposers.push(slots.inject('sidebar.right.tab.document.unpreviewable', () => slots.register({
    name: 'sidebar.right.tab.document.unpreviewable',
    id: SIDEBAR_UNPREVIEWABLE_ID,
    order: 50,
    label: () => t('sidebar.unpreviewable.label'),
    locale: options.namespace,
  }, LazyUnpreviewable)))

  return () => {
    const errors: unknown[] = []
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose() } catch (err) { errors.push(err) }
    }
    if (errors.length > 0) {
      console.warn('[omnimux-viewer/sidebar] teardown errors:', errors)
    }
  }
}
