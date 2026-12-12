/**
 * Shared DOM best-effort click helper used by sidebar-coordinator and
 * sidebar-toggle-topbar without introducing a static import cycle.
 */

/**
 * DOM best-effort boundary for sidebar and topbar chrome helpers.
 *
 * Scope is deliberately local: DOM probing, injection, removal and
 * listener/observer teardown only. Auth, credential, network and product write
 * paths must keep their real errors visible — never route those through here.
 *
 * @template T
 * @param {() => T} fn best-effort DOM operation
 * @param {T} [fallback] value the caller already used after the old `catch`
 * @returns {T}
 */
export function safeDom(fn, fallback) {
  try {
    return fn()
  } catch {
    // 只吞 DOM best-effort 的失败：返回调用方原有的降级值，让后续探测/清理继续。
    return fallback
  }
}

/**
 * Trigger click robustly penetrating React 17/18 synthetic event props.
 * @param {HTMLElement | null | undefined} el
 */
export function triggerClick(el) {
  if (!el) return
  // 三段式降级：React synthetic props → dispatchEvent → click。任何一段抛错只代表
  // 「该段在这个宿主上不可用」，必须继续尝试下一段（safeDom 只保证异常不外溢）。
  const viaReactProps = safeDom(() => {
    const propKey = Object.keys(el).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'))
    if (!propKey || typeof el[propKey]?.onClick !== 'function') return false
    el[propKey].onClick({
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
      target: el,
      currentTarget: el,
    })
    return true
  }, false)
  if (viaReactProps) return
  if (safeDom(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
    return true
  }, false)) return
  safeDom(() => {
    el.click()
    return true
  })
}
