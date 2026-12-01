/**
 * 右栏全屏 ⇄ 中间会话栏折叠 的同步器。
 *
 * 为什么需要独立模块：官方全屏是**宿主自己的**状态键
 * （`[data-sidebar-right-panel="fullscreen"]`），而插件侧折叠键
 * `data-omnimux-conversation-collapsed` 此前只在焦点模式切到 `gui`（工作台独占）时才写。
 * 用户点面板右上角原生全屏按钮时走的是宿主全屏这条路径，不经过 `setFocus('gui')`，
 * 折叠键因此一直没写 —— 实测面板已全屏、会话列仍占 670px。
 *
 * 判定真源复用 `isHostRightSidebarFullscreen`（宿主面板属性优先，壳层镜像兜底），
 * 写入复用 `applyConversationCollapsedAttr`，不新造第二套状态。
 *
 * 退出全屏时**还原进入前的值**而不是无条件清掉：折叠键本身是用户偏好
 * （`setConversationCollapsed` 会持久化），无条件清会把用户故意收起的会话栏顶开。
 */

import { hostDocument } from './host-adapter.js'
import { isHostRightSidebarFullscreen } from './host-fullscreen.js'
import {
  CONVERSATION_COLLAPSED_ATTR,
  applyConversationCollapsedAttr,
  readConversationCollapsedFromDom,
} from '../conversation-collapse.js'

/** 同步器持有的进入前快照：`null` 表示当前不在「由全屏驱动的折叠」中。 */
export const FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR = 'data-omnimux-fullscreen-collapse-snapshot'

/**
 * 纯函数：根据「宿主是否全屏」与「进入前快照」算出本次应写入的折叠值。
 * 便于单测覆盖全部状态迁移，不依赖 DOM。
 * 核心原则：退出全屏（进入分栏）时，用户意图为并排展示会话与右侧面板，
 * 绝不能保留全屏下的折叠死锁，必须展开会话栏并清理快照。
 * @param {boolean} fullscreen 宿主右栏是否处于全屏。
 * @param {boolean | null} snapshot 进入全屏前的折叠值；`null` 表示不在全屏驱动中。
 * @param {boolean} currentDomValue 当前 DOM 上的折叠值。
 * @returns {{ collapsed: boolean, snapshot: boolean | null }}
 */
export function resolveFullscreenCollapse(fullscreen, snapshot, currentDomValue) {
  if (fullscreen) {
    // 已在全屏驱动中：保持快照，折叠态恒为收起。
    if (snapshot !== null) return { collapsed: true, snapshot }
    return { collapsed: true, snapshot: currentDomValue }
  }
  // 退出全屏（进入分栏）：一律恢复会话栏展开（collapsed: false），清空全屏快照
  return { collapsed: false, snapshot: null }
}

/**
 * 安装全屏 ⇄ 折叠同步。
 *
 * 观察宿主面板的模式属性与壳层外框的全屏镜像键；任一处变化都重算一次。
 * 面板由宿主在需要时才挂载，所以观察的是 document 子树而不是面板本身。
 * @param {Document | undefined} [doc]
 * @returns {() => void} 取消函数
 */
export function installFullscreenCollapseSync(doc = hostDocument()) {
  if (!doc?.documentElement) return () => {}
  const root = doc.documentElement
  let snapshot = root.hasAttribute(FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR)
    ? root.getAttribute(FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR) === 'true'
    : null

  const sync = () => {
    const fullscreen = isHostRightSidebarFullscreen(doc)

    // 若进入会话等外部手势清除了快照属性且已不在全屏中，强制同步清空内存快照
    if (!root.hasAttribute(FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR) && !fullscreen) {
      snapshot = null
    }

    const next = resolveFullscreenCollapse(fullscreen, snapshot, readConversationCollapsedFromDom(doc))
    if (next.snapshot !== snapshot) {
      snapshot = next.snapshot
      if (snapshot === null) root.removeAttribute(FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR)
      else root.setAttribute(FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR, String(snapshot))
    }
    if (readConversationCollapsedFromDom(doc) !== next.collapsed) {
      applyConversationCollapsedAttr(next.collapsed, doc)
    }
  }

  sync()

  const Observer = doc.defaultView?.MutationObserver
  if (typeof Observer !== 'function') return () => {}

  const observer = new Observer((records) => {
    // hidden/aria-hidden 只在会话包装上代表「该会话是否在屏」；无关元素的属性变化
    // 不得触发重算，否则会把用户手动收起的会话栏顶开。
    const relevant = records.some((record) => {
      const name = record.attributeName
      if (name === CONVERSATION_COLLAPSED_ATTR) {
        return isHostRightSidebarFullscreen(doc) && !readConversationCollapsedFromDom(doc)
      }
      if (name === 'hidden' || name === 'aria-hidden') {
        const target = record.target
        return Boolean(target && typeof target.hasAttribute === 'function' && target.hasAttribute('data-sidebar-right-session'))
      }
      if (name) return true
      // 子树增删只在涉及右栏面板/会话包装时重算；普通页面节点的插入不得顶开手动收起的会话栏。
      const nodes = [...(record.addedNodes || []), ...(record.removedNodes || [])]
      return nodes.some((node) => node && node.nodeType === 1
        && (node.matches?.('[data-sidebar-right-panel], [data-sidebar-right-session]')
          || node.querySelector?.('[data-sidebar-right-panel], [data-sidebar-right-session]')))
    })
    if (relevant) sync()
  })
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'data-sidebar-right-panel',
      'data-sidebar-right-open',
      'data-rightbar-fullscreen',
      'hidden',
      'aria-hidden',
      CONVERSATION_COLLAPSED_ATTR,
      FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR,
    ],
  })

  return () => {
    observer.disconnect()
    root.removeAttribute(FULLSCREEN_COLLAPSE_SNAPSHOT_ATTR)
  }
}
