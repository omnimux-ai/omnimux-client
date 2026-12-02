let forcedWorkbenchFocus = null

/**
 * 读取当前同步/鉴权接力作用域内强制指定的工作台焦距。
 * 作为零依赖纯叶子模块存在，避免跨模块导入形成 ESM 初始化环路。
 * @returns {'gui' | 'split' | 'chat' | null}
 */
export function getForcedWorkbenchFocus() {
  return forcedWorkbenchFocus
}

/**
 * 固定导航轨一级入口激活期间，作用域内强制指定工作台目标焦距（如 `'gui'`），
 * 同时保持无参调用 `createWorkbenchSidebarStore().open()` 的兼容契约。
 * @template T
 * @param {'gui' | 'split' | 'chat' | null | undefined} focus
 * @param {() => T} fn
 * @returns {T}
 */
export function withForcedWorkbenchFocus(focus, fn) {
  const prev = forcedWorkbenchFocus
  forcedWorkbenchFocus = focus || null
  try {
    return fn()
  } finally {
    forcedWorkbenchFocus = prev
  }
}
