/**
 * 工作面自动跟随（Surface Follow-Focus）
 *
 * 右侧工作台应该显示 Agent 正在处理的那个工作面，而不是等 Agent 自己记得去切。
 * 本模块在宿主侧观察正在执行的工具，按「工具 → 工作面」映射推导目标页签，并复用
 * 既有 mailbox RPC 通道（与 `workbench_open_tab` 同一条）完成切换。
 *
 * 三道防打扰规则（与主功能同批交付）：
 *   1. 用户优先   —— 用户在本轮内手动切走，本轮立即停用自动跟随；
 *   2. 防抖动     —— 同一轮内同一工作面只自动切一次；
 *   3. 收起不打扰 —— 右侧面板收起时不自动弹出。
 * 另：自动跟随不消耗 Agent 的每会话切换配额。
 */

import { isCanvasClipActive } from './contract.js'

/**
 * 工具名前缀/全名 → 工作台页签。顺序敏感：先匹配长前缀。
 * `view` 可选：跟随到该页签时一并带上的子视图请求（当前只有产品库需要过滤）。
 */
const SURFACE_RULES = Object.freeze([
  { match: /^canvas_/, tabId: 'omnimux-workflow:canvas' },
  { match: /^workflow_/, tabId: 'omnimux-workflow:canvas' },
  { match: /^products_/, tabId: 'omnimux-assets:library', view: Object.freeze({ filterType: 'product' }) },
  { match: /^inspiration_/, tabId: 'omnimux-inspiration:library' },
  { match: /^omnimux_inspiration_/, tabId: 'omnimux-inspiration:library' },
  { match: /^omnimux_image_/, tabId: 'omnimux:media-viewer' },
  { match: /^image_generate$/, tabId: 'omnimux:media-viewer' },
  { match: /^image_edit$/, tabId: 'omnimux:media-viewer' },
])

/**
 * 解析某个工具命中的规则项（内部用，携带可选 view）。
 * @param {unknown} toolName
 */
function resolveSurfaceRule(toolName) {
  if (typeof toolName !== 'string' || toolName.length === 0) return null
  const name = toolName.replace(/^.*:/, '')
  for (const rule of SURFACE_RULES) {
    if (rule.match.test(name)) return rule
  }
  return null
}

/**
 * 解析某个工具属于哪个工作面。
 * 返回契约保持为字符串（既有调用方与测试依赖）；子视图请求由 `decideSurfaceFollow` 另行返回。
 * @param {unknown} toolName
 * @returns {string | null} 目标页签；不属于任何工作面时返回 null
 */
export function resolveSurfaceForTool(toolName) {
  return resolveSurfaceRule(toolName)?.tabId ?? null
}

/**
 * @param {{ allowAutoSurfaceFollow?: boolean, allowAgentSwitchTab?: boolean }} [settings]
 * @returns {boolean} 自动跟随是否启用
 */
export function isAutoFollowEnabled(settings) {
  if (!settings) return true
  // 用户既然关掉了「允许 Agent 控制切换」，自动跟随也一并尊重该意图。
  if (settings.allowAgentSwitchTab === false) return false
  return settings.allowAutoSurfaceFollow !== false
}

/**
 * 纯决策函数：给定上下文，判断本次是否应该自动切换。
 *
 * @param {{
 *   follow: { enabled: boolean, mutedSessionId?: string|null, mutedTurn?: number|null,
 *             followedTabIds?: Set<string>, lastAutoTabId?: string|null },
 *   toolName: string,
 *   turn: number,
 *   sessionId: string,
 *   activeTabId?: string|null,
 *   panelOpen?: boolean,
 *   canvasClipActive?: boolean,
 * }} input
 * @returns {{ action: 'switch', tabId: string, view?: object } | { action: 'skip', code: string }}
 */
export function decideSurfaceFollow(input) {
  const { follow, toolName, turn, sessionId, activeTabId = null, panelOpen = true, canvasClipActive = false } = input || {}
  if (!follow?.enabled) return { action: 'skip', code: 'disabled' }
  if (follow.mutedSessionId && follow.mutedSessionId === sessionId && follow.mutedTurn === turn) {
    return { action: 'skip', code: 'user-took-over' }
  }
  const rule = resolveSurfaceRule(toolName)
  const tabId = rule?.tabId
  if (!tabId) return { action: 'skip', code: 'not-a-surface-tool' }
  if (!panelOpen) return { action: 'skip', code: 'panel-collapsed' }
  if (canvasClipActive && tabId === 'omnimux-clip:studio') return { action: 'skip', code: 'canvas-clip-active' }
  if (activeTabId === tabId) return { action: 'skip', code: 'already-active' }
  if (follow.followedTabIds?.has(tabId)) return { action: 'skip', code: 'already-followed-this-turn' }
  return rule.view ? { action: 'switch', tabId, view: rule.view } : { action: 'switch', tabId }
}

/**
 * 受控纯决策函数：独立工程的无头 `clip_edit` 实际落盘后，判断是否自动切至独立视频剪辑页签。
 * 画布绑定节点（`mode === 'canvas'`）、只读/预演/草稿/无变更提交及非前台受限场景一律跳过。
 *
 * @param {{
 *   follow: { enabled: boolean, mutedSessionId?: string|null, mutedTurn?: number|null,
 *             followedClipProjects?: Set<string>, lastAutoTabId?: string|null },
 *   toolName: string,
 *   result: { isError?: boolean, value?: object } | null | undefined,
 *   turn: number,
 *   sessionId: string,
 *   foregroundSessionId?: string|null,
 *   activeTabId?: string|null,
 *   activeClipProjectId?: string|null,
 *   panelOpen?: boolean,
 *   canvasClipActive?: boolean,
 * }} input
 */
export function decideStandaloneClipFollow(input) {
  const {
    follow,
    toolName,
    result,
    turn,
    sessionId,
    foregroundSessionId = null,
    activeTabId = null,
    activeClipProjectId = null,
    panelOpen = true,
    canvasClipActive = false,
  } = input || {}
  if (typeof toolName !== 'string' || toolName.replace(/^.*:/, '') !== 'clip_edit') {
    return { action: 'skip', code: 'not-standalone-clip-write' }
  }
  if (!result || result.isError) return { action: 'skip', code: 'tool-error' }
  const val = result.value
  if (!val || typeof val !== 'object') return { action: 'skip', code: 'not-persisted-standalone-edit' }
  if (val.mode === 'canvas') return { action: 'skip', code: 'canvas-bound-clip' }
  if (
    val.mode !== 'standalone'
    || val.executionMode !== 'headless'
    || val.persisted !== true
    || val.validateOnly === true
    || val.compactedNoop === true
    || typeof val.projectId !== 'string'
    || val.projectId.length === 0
  ) {
    return { action: 'skip', code: 'not-persisted-standalone-edit' }
  }
  if (!follow?.enabled) return { action: 'skip', code: 'disabled' }
  if (follow.mutedSessionId && follow.mutedSessionId === sessionId && follow.mutedTurn === turn) {
    return { action: 'skip', code: 'user-took-over' }
  }
  if (foregroundSessionId && sessionId && foregroundSessionId !== sessionId) {
    return { action: 'skip', code: 'background-session' }
  }
  if (!panelOpen) return { action: 'skip', code: 'panel-collapsed' }
  if (canvasClipActive) return { action: 'skip', code: 'canvas-clip-active' }
  if (activeTabId === 'omnimux-clip:studio' && activeClipProjectId === val.projectId) {
    return { action: 'skip', code: 'already-active' }
  }
  if (follow.followedClipProjects?.has(val.projectId)) {
    return { action: 'skip', code: 'already-followed-this-turn' }
  }
  return {
    action: 'switch',
    tabId: 'omnimux-clip:studio',
    projectId: val.projectId,
    view: { clip: { mode: 'standalone', projectId: val.projectId, sessionId } },
  }
}

/**
 * 用户是否在本轮内手动接管了画面。
 * 上一轮我们自动切到 A，现在当前页签既不是 A 也不是我们这次想去的目标 → 用户自己动过。
 *
 * @param {{ lastAutoTabId?: string|null, activeTabId?: string|null, targetTabId: string }} input
 */
export function isUserTakeover({ lastAutoTabId, activeTabId, targetTabId }) {
  if (!lastAutoTabId || !activeTabId) return false
  return activeTabId !== lastAutoTabId && activeTabId !== targetTabId
}

/**
 * 挂载工作面自动跟随。
 *
 * @param {object} ctx Cordis context
 * @param {{
 *   mailbox: { getActiveView: (sessionId?: string) => { ok: boolean, stale?: boolean, uiContext?: object }, sendRpc: (payload: object) => Promise<object> },
 *   getSettings?: () => ({ allowAutoSurfaceFollow?: boolean, allowAgentSwitchTab?: boolean } | null),
 * }} deps
 * @returns {() => void} disposer
 */
const MAX_FOLLOW_SESSIONS = 200

export function mountSurfaceFollow(ctx, deps) {
  if (!ctx || typeof ctx.on !== 'function') return () => {}
  const mailbox = deps?.mailbox
  if (!mailbox || typeof mailbox.sendRpc !== 'function') return () => {}
  const getSettings = typeof deps.getSettings === 'function' ? deps.getSettings : () => null

  /** @type {Map<string, { mutedTurn: number|null, turn: number, followedTabIds: Set<string>, followedClipProjects: Set<string>, lastAutoTabId: string|null }>} */
  const sessionStates = new Map()

  const touchSessionState = (sessionId, turn) => {
    let entry = sessionStates.get(sessionId)
    if (entry) {
      sessionStates.delete(sessionId)
    } else {
      entry = {
        mutedTurn: null,
        turn,
        followedTabIds: new Set(),
        followedClipProjects: new Set(),
        lastAutoTabId: null,
      }
    }
    if (turn !== entry.turn) {
      entry.turn = turn
      entry.followedTabIds = new Set()
      entry.followedClipProjects = new Set()
    }
    sessionStates.set(sessionId, entry)
    while (sessionStates.size > MAX_FOLLOW_SESSIONS) {
      const oldestKey = sessionStates.keys().next().value
      if (oldestKey === undefined) break
      sessionStates.delete(oldestKey)
    }
    return entry
  }

  const off = ctx.on('tools/execute', async (exec, next) => {
    const sessionId = exec?.agent?.session?.id || ''
    const turn = Number.isFinite(exec?.turn) ? exec.turn : 0
    const stateKey = sessionId || 'default'
    let state = null
    try {
      state = touchSessionState(stateKey, turn)

      const settings = getSettings()
      const enabled = isAutoFollowEnabled(settings)
      const view = mailbox.getActiveView(sessionId || undefined)
      // Do not disturb a different foreground session when a background session executes a tool.
      const freshest = sessionId ? mailbox.getActiveView() : null
      const isBackground = Boolean(freshest?.sessionId && freshest.sessionId !== sessionId && freshest.stale !== true)
      if (view?.uiContext && !isBackground) {
        const surface = view.uiContext.surface
        const activeTabId = surface?.tabId || null
        const panelOpen = surface?.panelOpen !== false

        // 用户已在本轮手动接管 → 本轮不再自动跟随，并在无工具消费时快速返回。
        const tabIdForTool = resolveSurfaceForTool(exec?.name)
        if (tabIdForTool && isUserTakeover({ lastAutoTabId: state.lastAutoTabId, activeTabId, targetTabId: tabIdForTool })) {
          state.mutedTurn = turn
        }

        const decision = decideSurfaceFollow({
          follow: {
            enabled,
            mutedSessionId: state.mutedTurn === turn ? sessionId : null,
            mutedTurn: state.mutedTurn,
            followedTabIds: state.followedTabIds,
            lastAutoTabId: state.lastAutoTabId,
          },
          toolName: exec?.name,
          turn,
          sessionId,
          activeTabId,
          panelOpen,
          canvasClipActive: view?.stale !== true && isCanvasClipActive(view?.uiContext),
        })

        if (decision.action === 'switch') {
          state.followedTabIds.add(decision.tabId)
          state.lastAutoTabId = decision.tabId
          await mailbox.sendRpc({
            requestId: `follow_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            method: 'open',
            tabId: decision.tabId,
            path: decision.tabId,
            ...(decision.view ? { view: decision.view } : {}),
            reason: 'auto-surface-follow',
            previousTabId: activeTabId,
            sessionId,
            auto: true,
          })
        }
      }
    } catch (error) {
      // 自动跟随是体验增强，失败绝不阻断工具执行。
      console.debug('[omnimux/workbench] surface follow failed:', error instanceof Error ? error.message : String(error))
    }
    const result = await next()
    try {
      if (typeof exec?.name === 'string' && exec.name.replace(/^.*:/, '') === 'clip_edit') {
        const activeState = state ?? touchSessionState(stateKey, turn)
        const freshView = mailbox.getActiveView(sessionId || undefined)
        if (freshView?.uiContext && freshView.stale !== true) {
          const freshest = sessionId ? mailbox.getActiveView() : null
          const foregroundSessionId = freshest && freshest.stale !== true
            ? (freshest.sessionId || freshest.uiContext?.sessionId || null)
            : null
          const surface = freshView.uiContext.surface
          const activeTabId = surface?.tabId || null
          const panelOpen = surface?.panelOpen !== false
          const activeClipProjectId = freshView.uiContext.view?.extra?.clip?.projectId || null
          if (isUserTakeover({ lastAutoTabId: activeState.lastAutoTabId, activeTabId, targetTabId: 'omnimux-clip:studio' })) {
            activeState.mutedTurn = turn
          }
          const clipDecision = decideStandaloneClipFollow({
            follow: {
              enabled: isAutoFollowEnabled(getSettings()),
              mutedSessionId: activeState.mutedTurn === turn ? sessionId : null,
              mutedTurn: activeState.mutedTurn,
              followedClipProjects: activeState.followedClipProjects,
              lastAutoTabId: activeState.lastAutoTabId,
            },
            toolName: exec.name,
            result,
            turn,
            sessionId,
            foregroundSessionId,
            activeTabId,
            activeClipProjectId,
            panelOpen,
            canvasClipActive: isCanvasClipActive(freshView.uiContext),
          })
          if (clipDecision.action === 'switch') {
            const requestId = `follow_clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
            const clipPayload = {
              mode: 'standalone',
              projectId: clipDecision.projectId,
              sessionId,
              requestId,
            }
            const ack = await mailbox.sendRpc({
              requestId,
              method: 'open',
              tabId: clipDecision.tabId,
              path: clipDecision.tabId,
              view: { clip: clipPayload },
              meta: { clip: clipPayload },
              reason: 'auto-surface-follow',
              previousTabId: activeTabId,
              sessionId,
              auto: true,
            })
            if (ack?.applied === true) {
              activeState.followedClipProjects.add(clipDecision.projectId)
              activeState.followedTabIds.add(clipDecision.tabId)
              activeState.lastAutoTabId = clipDecision.tabId
            }
          }
        }
      }
    } catch (error) {
      // 自动跟随是体验增强，失败绝不阻断工具执行。
      console.debug('[omnimux/workbench] standalone clip follow failed:', error instanceof Error ? error.message : String(error))
    }
    return result
  })

  return () => {
    off?.()
  }
}

/** 供设置页与测试引用的映射表快照。 */
export const SURFACE_MAP = Object.freeze(
  SURFACE_RULES.map((rule) => ({
    pattern: String(rule.match),
    tabId: rule.tabId,
    ...(rule.view ? { view: rule.view } : {}),
  })),
)
