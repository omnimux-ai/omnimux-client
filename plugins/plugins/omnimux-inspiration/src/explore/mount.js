// 探索/新会话引导 mount：hub 拆分 Issue 2949。
// slot id / order / locale 与 hub 旧注册完全一致；workbench 走官方全局缝
// （window.__omnimuxWorkbench，hub 已安装），数据层仍在 hub。
import { createElement, useEffect, useState } from 'react'
import { createGuideStore } from '@omnimux/client-shared/session-guide-state'
import { resetCreativeTemplates } from '@omnimux/client-shared/templates/client'

/**
 * @param {{ slots?: { inject?: Function }, locale?: { register?: Function }, inject?: Function, effect?: Function }} ctx
 * @param {{ loadExploreChunk?: () => Promise<{ SessionGuide?: any, ensureExploreAssets?: (ctx: any) => void }>, getCachedExplore?: () => { SessionGuide?: any, ensureExploreAssets?: (ctx: any) => void } | null }} [options]
 */
export function mountSessionGuide(ctx, options = {}) {
  if (!ctx || typeof ctx !== 'object') return
  const guideStore = createGuideStore()
  const { loadExploreChunk, getCachedExplore } = options
  let assetsReady = false
  const ensureAssets = (loaded) => {
    if (assetsReady) return
    assetsReady = true
    loaded?.ensureExploreAssets?.(ctx)
  }
  // sessionId 在 sessions inject 到位前为空——guideFace 语义不变
  let guideSessions = null
  const guideFace = {
    store: guideStore,
    // 渲染时按官方全局缝读 workbench（hub 已装 window.__omnimuxWorkbench）
    get workbench() { return typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined },
    // 统一读数口（#3806）：直读 list.current 在 rc.3 恒 undefined。
    // 跨插件不得 import hub 的 host-adapter（模块级 deps 各建一份、绑定为空），
    // 只经 hub 已装的全局缝取裁决后的 sessionId。
    getCurrentSessionId: () => guideFace.workbench?.getCurrentSessionId?.(),
  }
  function LazySessionGuide(props) {
    const [mod, setMod] = useState(() => (typeof getCachedExplore === 'function' ? getCachedExplore() : null))
    useEffect(() => {
      if (mod) {
        ensureAssets(mod)
        return undefined
      }
      if (typeof loadExploreChunk !== 'function') return undefined
      let cancelled = false
      loadExploreChunk()
        .then((loaded) => {
          ensureAssets(loaded)
          if (!cancelled) setMod(loaded)
        })
        .catch(() => {})
      return () => { cancelled = true }
    }, [mod])
    const Comp = mod?.SessionGuide
    return Comp ? createElement(Comp, props) : null
  }
  ctx.effect?.(() => () => guideStore.dispose(), 'omnimux-inspiration: starter state')
  ctx.effect?.(() => () => resetCreativeTemplates(), 'omnimux-inspiration: creative templates snapshot')
  ctx.slots?.inject?.('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'omnimux:session-guide', order: 110,
    locale: 'omnimux-session-guide', inject: () => guideFace,
  }, LazySessionGuide))
  ctx.inject?.(['sessions'], (inner) => {
    guideSessions = inner.sessions
  })
}
