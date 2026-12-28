// 媒体查看器 Tab 挂载：hub 拆分 Issue 2938；跨束共享状态走 @omnimux/client-shared，
// Tab 与画布实现归属本插件，工作台/会话协同走 window.__omnimuxWorkbench 与 host seam。
import { createElement, useEffect, useState } from 'react'
import { mountMediaViewerTabWith } from './mount-registration.js'

export const MEDIA_VIEWER_TAB_ID = 'omnimux:media-viewer'

/**
 * @param {{ inject?: Function, get?: Function, effect?: Function, locale?: { bind?: Function } }} ctx
 * @param {() => Promise<{ MediaViewerTab?: any }>} loadStageChunk
 * @param {() => { MediaViewerTab?: any } | null} getCachedStage
 */
export function mountLazyMediaViewerTab(ctx, loadStageChunk, getCachedStage) {
  function LazyMediaViewerTab(props) {
    const [state, setState] = useState(() => ({ mod: getCachedStage(), error: null }))
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      if (state.mod) return undefined
      let cancelled = false
      loadStageChunk()
        .then((mod) => { if (!cancelled) setState({ mod, error: null }) })
        .catch((error) => { if (!cancelled) setState({ mod: null, error }) })
      return () => { cancelled = true }
    }, [state.mod, attempt])
    const Comp = state.mod?.MediaViewerTab
    if (!Comp) {
      return createElement(
        'div',
        { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', height: '100%', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
        state.error
          ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
          : null,
      )
    }
    return createElement(Comp, props)
  }
  return mountMediaViewerTabWith(ctx, {
    tabId: MEDIA_VIEWER_TAB_ID,
    MediaViewerComponent: LazyMediaViewerTab,
  })
}
