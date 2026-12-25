// JSX-free registration callback for the media viewer tab so Node tests can
// execute production registration directly without dynamic code evaluation.
import { createElement } from 'react'
import { registerNativeWorkbenchTab } from '@omnimux/client-shared/native-workbench-tab'

/**
 * @param {{ inject?: Function, get?: Function, effect?: Function, locale?: { bind?: Function } }} ctx
 * @param {{ tabId: string, MediaViewerComponent: import('react').ComponentType<any> }} options
 */
export function mountMediaViewerTabWith(ctx, { tabId, MediaViewerComponent }) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['sidebarRightTabs', 'slots', 'sessions', 'uiConversation'], (inner) => {
    const sidebarRightTabs = inner.sidebarRightTabs ?? inner.get?.('sidebarRightTabs')
    const slots = inner.slots ?? inner.get?.('slots')
    if (!sidebarRightTabs || typeof sidebarRightTabs.register !== 'function' || !slots) return
    const imageUrl = (sessionId, attachment) => inner.uiConversation?.imageUrl?.(sessionId, attachment)
    let fileReader = null
    const readFile = async (sessionId, path, signal) => {
      if (!fileReader) throw new Error('File preview unavailable')
      return fileReader(sessionId, path, signal)
    }
    inner.inject?.(['remote', 'remote.workspaceFiles'], (fileCtx) => {
      fileCtx.effect?.(() => {
        const reader = (sessionId, path, signal) => fileCtx.remote?.workspaceFiles?.readAll?.(sessionId, path, signal)
        fileReader = reader
        return () => { if (fileReader === reader) fileReader = null }
      }, 'omnimux-viewer: media file reader')
    })
    let boundLocale = null
    let localeBindFailed = false
    const t = (key) => {
      if (!boundLocale && !localeBindFailed) {
        try {
          boundLocale = ctx.locale?.bind?.('tool.viewer') || null
        } catch (error) {
          localeBindFailed = true
          console.warn('[omnimux-viewer] locale bind failed:', error?.message || error)
        }
      }
      if (!boundLocale) return key
      const value = boundLocale(key)
      return value && value !== key ? value : key
    }
    inner.effect?.(() => registerNativeWorkbenchTab({
      sidebarRightTabs,
      slots,
      locale: ctx.locale,
      get: typeof inner.get === 'function' ? inner.get.bind(inner) : (typeof ctx.get === 'function' ? ctx.get.bind(ctx) : undefined),
      inject: typeof inner.inject === 'function' ? inner.inject.bind(inner) : undefined,
    }, {
      id: tabId,
      title: () => {
        const value = t('mediaViewer.tabTitle')
        return value === 'mediaViewer.tabTitle' ? '图像生成' : value
      },
      order: 7,
      hidden: false,
      single: true,
      component: (props) => createElement(MediaViewerComponent, { ...props, sessions: inner.sessions, imageUrl, readFile, t }),
    }), 'omnimux-viewer: media viewer tab')
  })
}
