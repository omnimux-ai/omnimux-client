/**
 * Agent Workbench Tools:
 * - workbench_get_active_view: reads current client viewport
 * - workbench_open_tab: drives workbench open tab via RPC with anti-annoyance guards
 *
 * dsh-tools requires every register() payload to declare
 * `output: { schema, render, presentationMeta? }` (same contract as hub media/text tools).
 */

import { SOCIAL_WORKBENCH_TAB_ID, WORKBENCH_NAVIGABLE_OCCUPANTS, isSocialAnalyticsView, isValidTabId } from './contract.js'
import { JSON_TOOL_OUTPUT } from '../tools/schema.js'

export const MAX_TAB_SWITCHES_PER_SESSION = 3

/**
 * 面向用户的页签名（Issue #2104）。命中配额时只说人话，不回内部代号。
 * 未登记的 tabId 原样回退，避免为了文案新增一张必须同步维护的表。
 */
const TAB_LABELS = {
  'omnimux-workflow:canvas': '创作画布',
  'omnimux-workflow:library': '项目',
  'omnimux-assets:library': '资产库',
  'omnimux-inspiration:library': '灵感社区',
  'omnimux-clip:studio': '视频剪辑',
  'omnimux-market:plaza': '技能广场',
  'omnimux:media-viewer': '图像生成',
  'omnimux-influencer:workbench': '角色工作台',
  'omnimux-tiktok-selection:workbench': '跟爆选品',
  [SOCIAL_WORKBENCH_TAB_ID]: '社媒运营',
  'omnimux:asset-hub': '素材中心',
}

/** 命中切换配额时的可读说明：说明原因 + 给出下一步动作。 */
export function tabSwitchQuotaNotice(tabId) {
  const label = TAB_LABELS[tabId] || tabId
  return `为避免频繁跳转，本会话自动切换工作台页面的次数（${MAX_TAB_SWITCHES_PER_SESSION} 次）已用完，这次没有再自动切到「${label}」。请手动打开右侧「${label}」查看结果；换一个会话后额度会重新计算。`
}

/** 右侧栏收起时的可读说明：说明原因 + 给出下一步动作。 */
export function panelCollapsedNotice(tabId) {
  const label = TAB_LABELS[tabId] || tabId
  return `右侧工作台当前已收起，这次没有自动打开「${label}」。请先展开右侧栏或手动打开「${label}」查看。`
}

/** 窗口处于后台隐藏状态时的可读说明：说明原因 + 给出下一步动作。 */
export function windowHiddenNotice(tabId) {
  const label = TAB_LABELS[tabId] || tabId
  return `当前窗口处于后台隐藏状态，这次没有自动打开「${label}」。请切回前台窗口后再试，或手动打开「${label}」查看。`
}

function resolveExecSessionId(exec) {
  const raw = exec?.agent?.session?.id ?? exec?.session?.id
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'default') return undefined
  return trimmed
}

/**
 * @param {object} ctx
 * @param {{
 *   mailbox: { getActiveView: Function, sendRpc: Function },
 *   getSettings?: Function,
 *   jsonOut?: { schema: object, render: Function, presentationMeta?: Function },
 * }} deps
 */
export const WORKBENCH_VIEWPORT_PROMPT = `The user may have an OmniMux workbench tab open beside this conversation.
The active workbench viewport is provided via native runtime context injection (<ui_context schema="1">). Trust it over guessing.
When the block includes view: canvas and workspace: <id>, use that workspace as the workspace_id for workflow_* tools whenever the task genuinely uses Canvas (do not call workflow_list merely to rediscover it or ask which canvas to use). When the block marks canvas: empty, treat the open canvas as a default empty shell — do not force standalone Clip editing, code-motion, recipe batching, or light single-shot/chat tasks onto Canvas.
Call workbench_get_active_view only if the block is missing, stale, or contradictory.
Call workbench_open_tab only when the user needs to see a result; always pass reason.
When the user explicitly asks to open a workbench tab or canvas and the right sidebar is collapsed, pass expandIfCollapsed: true on workbench_open_tab.
If a tool returns applied=false, tell the user in one sentence — reuse the returned \`message\` verbatim when present; do not retry in a loop.
Never claim an image/video was generated unless the media result mode is "live".
When you write a prompt the user can send straight to image or video generation, put that prompt alone in a fenced block whose language is exactly prompt-image or prompt-video. Use prompt-image for a still image and prompt-video for a video. Do not use those marks for scripts, breakdowns, JSON, or ordinary code; those stay in their own fences. The product adds a fill button only on those two marks.`

export const WORKBENCH_VIEWPORT_PROMPT_SECTION = {
  name: 'workbench:viewport',
  order: 40,
} 

export function mountWorkbenchTools(ctx, deps) {
  const mailbox = deps.mailbox
  const getSettings = deps.getSettings
  // Prefer hub JSON_TOOL_OUTPUT object; never treat it as an execute wrapper.
  const output =
    deps.jsonOut &&
    typeof deps.jsonOut === 'object' &&
    typeof deps.jsonOut.render === 'function'
      ? deps.jsonOut
      : JSON_TOOL_OUTPUT

  // session auto-switch counter: sessionId -> count
  const sessionSwitchCounts = new Map()

  // 1. workbench_get_active_view
  ctx.tools?.register({
    name: 'workbench_get_active_view',
    description:
      '获取当前右侧工作台（原生 ui-sidebar-right）激活的选项卡、子视图与用户选中的实体列表，感知用户界面视口。创作画布页返回 view.extra.workspaceId 时可直接作为 workflow_* 的 workspace_id。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output,
    execute: async (_args, exec) => mailbox.getActiveView(resolveExecSessionId(exec)),
  })

  // Viewport routing rules — order 40, before vertical ops (assets=50, workflow=60).
  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    ctx.systemPrompt.section({
      name: WORKBENCH_VIEWPORT_PROMPT_SECTION.name,
      order: WORKBENCH_VIEWPORT_PROMPT_SECTION.order,
      text: WORKBENCH_VIEWPORT_PROMPT,
    })
  }

  // 2. workbench_open_tab
  ctx.tools?.register({
    name: 'workbench_open_tab',
    description:
      '控制右侧工作台切换并打开指定的插件选项卡（如资产库、创作画布、视频剪辑等），支持附带视图过滤与实体高亮。',
    parameters: {
      type: 'object',
      properties: {
        tabId: {
          type: 'string',
          enum: [...WORKBENCH_NAVIGABLE_OCCUPANTS],
          description:
            'Valid workbench occupant tabId',
        },
        reason: {
          type: 'string',
          description: '为什么需要切换页面的说明（4-80字），会展示在对话记录中',
        },
        view: {
          type: 'object',
          description: '可选的子视图或分类。打开社媒运营的增长复盘时，tabId 用 omnimux-social:workbench，view 用 { "pageId": "analytics" }。',
        },
        highlightIds: {
          type: 'array',
          items: { type: 'string' },
          description: '打开后需要高亮聚焦的资产或实体 ID 列表（至多20个）',
        },
        undoToken: {
          type: 'string',
          description: '用于撤销上一次切换动作的凭证（60秒内有效）',
        },
        expandIfCollapsed: {
          type: 'boolean',
          description: '仅当用户明确要求打开页面查看且右侧栏已收起时传 true 自动展开右侧栏；默认 false',
        },
      },
      required: ['tabId', 'reason'],
      additionalProperties: false,
    },
    output,
    execute: async (args, exec) => {
      const { tabId, reason, view, highlightIds, undoToken } = args || {}
      const expandIfCollapsed = args?.expandIfCollapsed === true

      if (!reason || typeof reason !== 'string' || reason.trim().length < 4) {
        return {
          ok: true,
          applied: false,
          code: 'reason-required',
          message: 'reason must be a string of at least 4 characters explaining why to switch tabs.',
        }
      }

      if (!isValidTabId(tabId)) {
        return {
          ok: true,
          applied: false,
          code: 'unknown-tab',
          message: `Unknown tabId "${String(tabId)}". Valid tabIds: ${WORKBENCH_NAVIGABLE_OCCUPANTS.join(', ')}.`,
        }
      }

      // Check settings toggle
      const settings = typeof getSettings === 'function' ? getSettings() : null
      if (settings && settings.allowAgentSwitchTab === false) {
        return { ok: true, applied: false, code: 'user-denied' }
      }

      const socialAnalytics = isSocialAnalyticsView(tabId, view)
      if (tabId === SOCIAL_WORKBENCH_TAB_ID && view?.pageId !== undefined && !socialAnalytics) {
        return { ok: true, applied: false, code: 'unknown-view', message: '社媒运营支持直接打开增长复盘（view.pageId 为 analytics）。省略 view 可打开社媒运营。' }
      }

      const execSessionId = resolveExecSessionId(exec)
      // Check current viewport state scoped to the executing session when available.
      const currentView = mailbox.getActiveView(execSessionId)
      const matchedContext = currentView?.uiContext
        && (!execSessionId || !currentView.uiContext.sessionId || currentView.uiContext.sessionId === execSessionId)
        ? currentView.uiContext
        : null
      const surface = matchedContext?.surface
      const viewportFresh = currentView?.stale !== true
      const expandedEmptySidebar = matchedContext?.reason === 'no-workbench'
      const hasLiveOpenPanel = Boolean(matchedContext && mailbox.hasOpenPanel?.(matchedContext.sessionId))

      if (!expandIfCollapsed && viewportFresh && surface?.panelOpen === false && !expandedEmptySidebar && !hasLiveOpenPanel) {
        return {
          ok: true,
          applied: false,
          code: 'panel-collapsed',
          retryable: false,
          message: panelCollapsedNotice(tabId),
        }
      }

      // 细粒度比对：如果请求携带了具体画布 ID 或过滤器变更，不能当作 already-active 拦截
      const targetWorkspaceId = view?.extra?.workspaceId || view?.workspaceId || view?.canvasWorkspaceId
      const currentWorkspaceId = matchedContext?.view?.extra?.workspaceId || matchedContext?.view?.workspaceId
      const isWorkspaceSwitch = Boolean(targetWorkspaceId && (!currentWorkspaceId || targetWorkspaceId !== currentWorkspaceId))
      const hasHighlights = Array.isArray(highlightIds) && highlightIds.length > 0
      const hasFilterChange = Boolean(view?.filterType && view.filterType !== matchedContext?.view?.filterType)

      // The workbench heartbeat can lag behind a manual switch inside Social Ops.
      if (viewportFresh && surface?.panelOpen === true && surface.tabId === tabId && !socialAnalytics && !isWorkspaceSwitch && !hasHighlights && !hasFilterChange) {
        return { ok: true, applied: true, code: 'already-active' }
      }

      const sessionId = execSessionId || matchedContext?.sessionId || 'default'
      const switchCount = sessionSwitchCounts.get(sessionId) || 0
      if (!undoToken && switchCount >= MAX_TAB_SWITCHES_PER_SESSION) {
        // A fresh viewport can confirm an existing page without dispatching another navigation.
        if (socialAnalytics && !hasHighlights && await mailbox.isReviewVisible?.(sessionId, exec?.signal)) {
          return { ok: true, applied: true, code: 'already-active' }
        }
        // Issue #2104：配额是「本会话累计」，同一会话内重试必然再失败，
        // 因此不假装重试，改为给人话 + 可执行动作。
        return {
          ok: true,
          applied: false,
          code: 'quota-exceeded',
          retryable: false,
          message: tabSwitchQuotaNotice(tabId),
        }
      }

      const requestId = `rpc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      const newUndoToken = `undo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

      const rpcPayload = {
        requestId,
        method: 'open',
        tabId,
        path: tabId,
        view,
        highlightIds: (highlightIds || []).slice(0, 20),
        reason: reason.trim(),
        previousTabId: surface?.tabId,
        undoToken: newUndoToken,
        sessionId,
        ...(expandIfCollapsed ? { expandIfCollapsed: true } : {}),
        ...(hasLiveOpenPanel && surface?.panelOpen === false && !expandedEmptySidebar ? { preferForeground: true } : {}),
      }

      const ack = await mailbox.sendRpc(rpcPayload)

      if (ack?.ok && ack?.applied) {
        if (!undoToken && !(socialAnalytics && ack.code === 'already-active')) {
          sessionSwitchCounts.set(sessionId, switchCount + 1)
        }
      }

      if (ack?.ok && ack?.applied === false) {
        if (ack.code === 'panel-collapsed') {
          return {
            ...ack,
            retryable: false,
            message: panelCollapsedNotice(tabId),
            undoToken: newUndoToken,
          }
        }
        if (ack.code === 'window-hidden') {
          return {
            ...ack,
            retryable: false,
            message: windowHiddenNotice(tabId),
            undoToken: newUndoToken,
          }
        }
      }

      return {
        ...ack,
        undoToken: newUndoToken,
      }
    },
  })
}
