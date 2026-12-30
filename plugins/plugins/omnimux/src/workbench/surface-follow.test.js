import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SURFACE_MAP,
  decideStandaloneClipFollow,
  decideSurfaceFollow,
  isAutoFollowEnabled,
  isUserTakeover,
  mountSurfaceFollow,
  resolveSurfaceForTool,
} from './surface-follow.js'

describe('Surface follow · 映射表', () => {
  it('把各工作面工具解析到对应页签', () => {
    assert.equal(resolveSurfaceForTool('workflow_create'), 'omnimux-workflow:canvas')
    assert.equal(resolveSurfaceForTool('workflow_node_add'), 'omnimux-workflow:canvas')
    assert.equal(resolveSurfaceForTool('canvas_write_table_node'), 'omnimux-workflow:canvas')
    assert.equal(resolveSurfaceForTool('clip_edit'), null, 'live Clip edits must match the existing active lease')
    assert.equal(resolveSurfaceForTool('products_list'), 'omnimux-assets:library')
    assert.equal(resolveSurfaceForTool('inspiration_get'), 'omnimux-inspiration:library')
    assert.equal(resolveSurfaceForTool('omnimux_inspiration_list'), 'omnimux-inspiration:library')
    assert.equal(resolveSurfaceForTool('omnimux_image_submit'), 'omnimux:media-viewer')
    assert.equal(resolveSurfaceForTool('image_generate'), 'omnimux:media-viewer')
  })

  it('容忍命名空间前缀，且不误判非工作面工具', () => {
    assert.equal(resolveSurfaceForTool('default_api:workflow_create'), 'omnimux-workflow:canvas')
    assert.equal(resolveSurfaceForTool('video_breakdown_analyze'), null)
    assert.equal(resolveSurfaceForTool('video_process'), null)
    assert.equal(resolveSurfaceForTool('read'), null)
    assert.equal(resolveSurfaceForTool(''), null)
    assert.equal(resolveSurfaceForTool(undefined), null)
  })

  it('映射表快照可枚举（供设置页与文档引用）', () => {
    assert.ok(SURFACE_MAP.length >= 8)
    assert.ok(SURFACE_MAP.every((row) => typeof row.pattern === 'string' && row.tabId.includes(':')))
  })
})

describe('Surface follow · 开关', () => {
  it('默认启用；显式关闭或用户禁用 Agent 切页时停用', () => {
    assert.equal(isAutoFollowEnabled(null), true)
    assert.equal(isAutoFollowEnabled({}), true)
    assert.equal(isAutoFollowEnabled({ allowAutoSurfaceFollow: true }), true)
    assert.equal(isAutoFollowEnabled({ allowAutoSurfaceFollow: false }), false)
    assert.equal(isAutoFollowEnabled({ allowAgentSwitchTab: false }), false)
  })
})

describe('Surface follow · 决策', () => {
  const base = {
    follow: { enabled: true, followedTabIds: new Set() },
    toolName: 'workflow_create',
    turn: 2,
    sessionId: 's1',
    activeTabId: 'omnimux:media-viewer',
    panelOpen: true,
  }

  it('工作面工具命中且目标页签未激活时切换', () => {
    assert.deepEqual(decideSurfaceFollow(base), { action: 'switch', tabId: 'omnimux-workflow:canvas' })
  })

  it('产品库工具跟随到资产库并携带产品库过滤（产品库已并入资产库）', () => {
    const out = decideSurfaceFollow({ ...base, toolName: 'products_list' })
    assert.equal(out.action, 'switch')
    assert.equal(out.tabId, 'omnimux-assets:library')
    assert.equal(out.view.filterType, 'product')
    // resolveSurfaceForTool 的字符串契约不变，避免破坏既有调用方。
    assert.equal(resolveSurfaceForTool('products_list'), 'omnimux-assets:library')
  })

  it('目标页签已是当前页签时不切（already-active）', () => {
    const out = decideSurfaceFollow({ ...base, activeTabId: 'omnimux-workflow:canvas' })
    assert.deepEqual(out, { action: 'skip', code: 'already-active' })
  })

  it('同一轮内同一工作面只切一次（防抖动）', () => {
    const out = decideSurfaceFollow({
      ...base,
      follow: { enabled: true, followedTabIds: new Set(['omnimux-workflow:canvas']) },
    })
    assert.deepEqual(out, { action: 'skip', code: 'already-followed-this-turn' })
  })

  it('面板收起时不弹出（收起不打扰）', () => {
    const out = decideSurfaceFollow({ ...base, panelOpen: false })
    assert.deepEqual(out, { action: 'skip', code: 'panel-collapsed' })
  })

  it('用户本轮手动接管后停用（用户优先）', () => {
    const out = decideSurfaceFollow({
      ...base,
      follow: { enabled: true, followedTabIds: new Set(), mutedSessionId: 's1', mutedTurn: 2 },
    })
    assert.deepEqual(out, { action: 'skip', code: 'user-took-over' })
  })

  it('停用开关生效；非工作面工具永不触发', () => {
    assert.deepEqual(decideSurfaceFollow({ ...base, follow: { enabled: false } }), { action: 'skip', code: 'disabled' })
    assert.deepEqual(decideSurfaceFollow({ ...base, toolName: 'video_process' }), {
      action: 'skip',
      code: 'not-a-surface-tool',
    })
  })

  it('识别用户接管：当前页签既不是上次自动目标、也不是本次目标', () => {
    assert.equal(
      isUserTakeover({ lastAutoTabId: 'omnimux:media-viewer', activeTabId: 'omnimux-assets:library', targetTabId: 'omnimux-workflow:canvas' }),
      true,
    )
    assert.equal(
      isUserTakeover({ lastAutoTabId: 'omnimux:media-viewer', activeTabId: 'omnimux:media-viewer', targetTabId: 'omnimux-workflow:canvas' }),
      false,
    )
    assert.equal(isUserTakeover({ lastAutoTabId: null, activeTabId: 'x', targetTabId: 'y' }), false)
  })
})

describe('Surface follow · 宿主挂载', () => {
  function harness({ settings = null, view = null, surface = { panelOpen: true, tabId: 'omnimux:media-viewer' } } = {}) {
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => handlers.delete(ev) } }
    const rpcCalls = []
    let current = surface
    const mailbox = {
      getActiveView: () => ({ ok: true, uiContext: { sessionId: 's1', surface: current, view } }),
      sendRpc: async (payload) => { rpcCalls.push(payload); current = { ...current, tabId: payload.tabId }; return { ok: true, applied: true } },
    }
    mountSurfaceFollow(ctx, { mailbox, getSettings: () => settings })
    const run = async (name, turn = 2) => {
      await handlers.get('tools/execute')({ name, turn, agent: { session: { id: 's1' } } }, async () => ({ isError: false }))
    }
    return { run, rpcCalls, setSurface: (s) => { current = s } }
  }

  it('工具执行时自动切到对应工作面，并复用既有 RPC 通道', async () => {
    const h = harness()
    await h.run('workflow_create')
    assert.equal(h.rpcCalls.length, 1)
    assert.equal(h.rpcCalls[0].method, 'open')
    assert.equal(h.rpcCalls[0].tabId, 'omnimux-workflow:canvas')
    assert.equal(h.rpcCalls[0].auto, true)
    assert.equal('view' in h.rpcCalls[0], false, '无子视图请求时不带 view 字段')
  })

  it('后台会话执行工具时跳过自动跟随，不打断前台会话', async () => {
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => handlers.delete(ev) } }
    const rpcCalls = []
    const mailbox = {
      getActiveView: (sid) => {
        if (!sid) return { ok: true, stale: false, sessionId: 'sess-front', uiContext: { sessionId: 'sess-front', surface: { panelOpen: true, tabId: 'omnimux-assets:library' } } }
        return { ok: true, stale: false, sessionId: sid, uiContext: { sessionId: sid, surface: { panelOpen: true, tabId: 'omnimux:media-viewer' } } }
      },
      sendRpc: async (payload) => { rpcCalls.push(payload); return { ok: true, applied: true } },
    }
    mountSurfaceFollow(ctx, { mailbox })
    await handlers.get('tools/execute')({ name: 'workflow_create', turn: 1, agent: { session: { id: 'sess-bg' } } }, async () => ({ isError: false }))
    assert.equal(rpcCalls.length, 0)
    await handlers.get('tools/execute')({ name: 'workflow_create', turn: 1, agent: { session: { id: 'sess-front' } } }, async () => ({ isError: false }))
    assert.equal(rpcCalls.length, 1)
    assert.equal(rpcCalls[0].sessionId, 'sess-front')
  })

  it('剪辑工具在其他工作面和独立剪辑页都不触发通用自动跟随', async () => {
    const h = harness()
    for (const tabId of ['omnimux:media-viewer', 'omnimux-clip:studio']) {
      h.setSurface({ panelOpen: true, tabId })
      for (const name of ['list', 'get', 'diagnostics', 'create', 'open', 'view', 'snapshot', 'export', 'edit']) {
        await h.run(`default_api:clip_${name}`)
        assert.equal(h.rpcCalls.length, 0, `${tabId}: ${name}`)
      }
    }
  })

  it('保留已绑定、未绑定或跨工作区提示的画布工作面', async () => {
    const surface = { panelOpen: true, tabId: 'omnimux-workflow:canvas' }
    const clip = { mode: 'canvas', workspaceId: 'ws_test', nodeId: 'node_test', projectId: 'clip_node_test' }
    const view = { kind: 'canvas', extra: { workspaceId: 'ws_test', clip } }
    const bound = harness({ surface, view })
    await bound.run('clip_list')
    await bound.run('clip_get')
    await bound.run('clip_diagnostics')
    await bound.run('clip_edit')
    assert.equal(bound.rpcCalls.length, 0)

    for (const otherView of [null, { ...view, extra: { ...view.extra, workspaceId: 'ws_other' } }]) {
      const unbound = harness({ surface, view: otherView })
      await unbound.run('clip_edit')
      assert.equal(unbound.rpcCalls.length, 0)
    }
  })

  it('产品库工具自动跟随到资产库，RPC payload 带上产品库过滤', async () => {
    const h = harness()
    await h.run('products_list')
    assert.equal(h.rpcCalls.length, 1)
    assert.equal(h.rpcCalls[0].tabId, 'omnimux-assets:library')
    assert.equal(h.rpcCalls[0].view?.filterType, 'product')
  })

  it('同一轮内连续写多个节点只切一次', async () => {
    const h = harness()
    await h.run('workflow_create')
    await h.run('workflow_node_add')
    await h.run('canvas_write_table_node')
    assert.equal(h.rpcCalls.length, 1)
  })

  it('用户手动切走后本轮不再抢画面', async () => {
    const h = harness()
    await h.run('workflow_create') // 自动切到画布
    h.setSurface({ panelOpen: true, tabId: 'omnimux-assets:library' }) // 用户自己切走
    await h.run('workflow_node_add', 2) // 同轮
    assert.equal(h.rpcCalls.length, 1, '接管后不应再切换')
  })

  it('面板收起时不切换；开关关闭时不切换', async () => {
    const collapsed = harness({ surface: { panelOpen: false, tabId: 'omnimux:media-viewer' } })
    await collapsed.run('workflow_create')
    assert.equal(collapsed.rpcCalls.length, 0)

    const disabled = harness({ settings: { allowAutoSurfaceFollow: false } })
    await disabled.run('workflow_create')
    assert.equal(disabled.rpcCalls.length, 0)
  })

  it('非工作面工具不触发，且始终放行下游执行', async () => {
    const h = harness()
    let passed = 0
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => {} } }
    mountSurfaceFollow(ctx, {
      mailbox: { getActiveView: () => ({ ok: true, uiContext: { surface: { panelOpen: true, tabId: 'x' } } }), sendRpc: async () => ({}) },
      getSettings: () => null,
    })
    await handlers.get('tools/execute')(
      { name: 'video_process', turn: 1, agent: { session: { id: 's1' } } },
      async () => { passed += 1; return { isError: false } },
    )
    assert.equal(passed, 1)
    assert.equal(h.rpcCalls.length, 0)
  })

  it('RPC 失败不阻断工具执行', async () => {
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => {} } }
    mountSurfaceFollow(ctx, {
      mailbox: {
        getActiveView: () => ({ ok: true, uiContext: { surface: { panelOpen: true, tabId: 'other' } } }),
        sendRpc: async () => { throw new Error('rpc down') },
      },
      getSettings: () => null,
    })
    let passed = 0
    await handlers.get('tools/execute')(
      { name: 'workflow_create', turn: 1, agent: { session: { id: 's1' } } },
      async () => { passed += 1; return { isError: false } },
    )
    assert.equal(passed, 1)
  })

  it('右栏已展开时生图工具自动跟随切至图像生成，右栏收起时不弹出；文件预览工具不触发跟随', async () => {
    for (const toolName of ['omnimux_image_submit', 'image_generate', 'image_edit']) {
      const openDecision = decideSurfaceFollow({
        follow: { enabled: true, followedTabIds: new Set() },
        toolName,
        turn: 1,
        sessionId: 's1',
        activeTabId: 'omnimux-workflow:canvas',
        panelOpen: true,
      })
      assert.deepEqual(openDecision, { action: 'switch', tabId: 'omnimux:media-viewer' }, `${toolName} 在右栏展开时必须自动跟随`)

      const collapsedDecision = decideSurfaceFollow({
        follow: { enabled: true, followedTabIds: new Set() },
        toolName,
        turn: 1,
        sessionId: 's1',
        activeTabId: 'omnimux-workflow:canvas',
        panelOpen: false,
      })
      assert.deepEqual(collapsedDecision, { action: 'skip', code: 'panel-collapsed' }, `${toolName} 在右栏收起时不得弹出`)

      const h = harness({ surface: { panelOpen: true, tabId: 'omnimux-workflow:canvas' } })
      await h.run(toolName, 3)
      assert.equal(h.rpcCalls.length, 1)
      assert.equal(h.rpcCalls[0].tabId, 'omnimux:media-viewer')
      assert.equal(h.rpcCalls[0].auto, true)
    }

    for (const previewTool of ['display_file', 'read_image']) {
      for (const panelOpen of [true, false]) {
        const decision = decideSurfaceFollow({
          follow: { enabled: true, followedTabIds: new Set() },
          toolName: previewTool,
          turn: 1,
          sessionId: 's1',
          activeTabId: 'omnimux-workflow:canvas',
          panelOpen,
        })
        assert.deepEqual(decision, { action: 'skip', code: 'not-a-surface-tool' }, `${previewTool} 不属于自动跟随工作面`)
      }
    }
  })
})

describe('Surface follow - 独立剪辑受控前台切换', () => {
  const baseFollow = () => ({ enabled: true, followedClipProjects: new Set() })
  const standaloneEditResult = (overrides = {}) => ({
    isError: false,
    value: {
      mode: 'standalone',
      executionMode: 'headless',
      persisted: true,
      validateOnly: false,
      projectId: 'clip_standalone_1',
      ...overrides,
    },
  })

  it('独立工程无头 clip_edit 实际落盘后切至独立视频剪辑页签并携带精确 projectId', async () => {
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => handlers.delete(ev) } }
    const rpcCalls = []
    let current = { panelOpen: true, tabId: 'omnimux-workflow:canvas' }
    const mailbox = {
      getActiveView: (sid) => ({
        ok: true,
        stale: false,
        sessionId: sid || 's1',
        uiContext: { sessionId: sid || 's1', surface: current, view: { kind: 'canvas', extra: { workspaceId: 'ws_empty', canvasState: 'empty', canvasNodeCount: 0 } } },
      }),
      sendRpc: async (payload) => { rpcCalls.push(payload); current = { ...current, tabId: payload.tabId }; return { ok: true, applied: true } },
    }
    mountSurfaceFollow(ctx, { mailbox })

    await handlers.get('tools/execute')(
      { name: 'default_api:clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => standaloneEditResult(),
    )
    assert.equal(rpcCalls.length, 1)
    assert.equal(rpcCalls[0].method, 'open')
    assert.equal(rpcCalls[0].tabId, 'omnimux-clip:studio')
    assert.equal(rpcCalls[0].auto, true)
    assert.equal(rpcCalls[0].view?.clip?.mode, 'standalone')
    assert.equal(rpcCalls[0].view?.clip?.projectId, 'clip_standalone_1')
    assert.equal(rpcCalls[0].meta?.clip?.projectId, 'clip_standalone_1')
    assert.equal(rpcCalls[0].view?.clip?.requestId, rpcCalls[0].requestId)

    // 同轮同工程防抖：再次落盘不重复切换
    await handlers.get('tools/execute')(
      { name: 'clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => standaloneEditResult(),
    )
    assert.equal(rpcCalls.length, 1)

    // 同轮不同独立工程允许切换一次
    await handlers.get('tools/execute')(
      { name: 'clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => standaloneEditResult({ projectId: 'clip_standalone_2' }),
    )
    assert.equal(rpcCalls.length, 2)
    assert.equal(rpcCalls[1].view?.clip?.projectId, 'clip_standalone_2')
  })

  it('clip_edit 开始前视口尚未登记、执行期间连上时，返回后仍完成独立剪辑自动切换', async () => {
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => handlers.delete(ev) } }
    const rpcCalls = []
    let connected = false
    const mailbox = {
      getActiveView: (sid) => (connected
        ? {
            ok: true,
            stale: false,
            sessionId: sid || 's1',
            uiContext: { sessionId: sid || 's1', surface: { panelOpen: true, tabId: 'omnimux-workflow:canvas' } },
          }
        : { ok: true, stale: true, sessionId: sid || 's1', uiContext: null }),
      sendRpc: async (payload) => { rpcCalls.push(payload); return { ok: true, applied: true } },
    }
    mountSurfaceFollow(ctx, { mailbox })

    await handlers.get('tools/execute')(
      { name: 'clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => {
        connected = true
        return standaloneEditResult({ projectId: 'clip_late_viewport' })
      },
    )
    assert.equal(rpcCalls.length, 1)
    assert.equal(rpcCalls[0].tabId, 'omnimux-clip:studio')
    assert.equal(rpcCalls[0].view?.clip?.projectId, 'clip_late_viewport')
  })

  it('严格拦截画布绑定、只读/预演/草稿/无变更提交、错误回执、活跃画布 Portal、后台会话、折叠态与用户接管', () => {
    const base = {
      follow: baseFollow(),
      toolName: 'clip_edit',
      result: standaloneEditResult(),
      turn: 1,
      sessionId: 's1',
      foregroundSessionId: 's1',
      activeTabId: 'omnimux-workflow:canvas',
      activeClipProjectId: null,
      panelOpen: true,
      canvasClipActive: false,
    }

    assert.deepEqual(decideStandaloneClipFollow({ ...base, toolName: 'clip_list' }), { action: 'skip', code: 'not-standalone-clip-write' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, toolName: 'clip_create' }), { action: 'skip', code: 'not-standalone-clip-write' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, result: { isError: true, value: base.result.value } }), { action: 'skip', code: 'tool-error' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, result: standaloneEditResult({ mode: 'canvas' }) }), { action: 'skip', code: 'canvas-bound-clip' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, result: standaloneEditResult({ validateOnly: true, persisted: false }) }), { action: 'skip', code: 'not-persisted-standalone-edit' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, result: standaloneEditResult({ persisted: false }) }), { action: 'skip', code: 'not-persisted-standalone-edit' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, result: standaloneEditResult({ compactedNoop: true, persisted: false }) }), { action: 'skip', code: 'not-persisted-standalone-edit' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, result: standaloneEditResult({ executionMode: 'live' }) }), { action: 'skip', code: 'not-persisted-standalone-edit' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, canvasClipActive: true }), { action: 'skip', code: 'canvas-clip-active' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, panelOpen: false }), { action: 'skip', code: 'panel-collapsed' })
    assert.deepEqual(decideStandaloneClipFollow({ ...base, foregroundSessionId: 's2' }), { action: 'skip', code: 'background-session' })
    assert.deepEqual(
      decideStandaloneClipFollow({ ...base, activeTabId: 'omnimux-clip:studio', activeClipProjectId: 'clip_standalone_1' }),
      { action: 'skip', code: 'already-active' },
    )
    assert.deepEqual(
      decideStandaloneClipFollow({ ...base, follow: { enabled: false, followedClipProjects: new Set() } }),
      { action: 'skip', code: 'disabled' },
    )
    assert.deepEqual(
      decideStandaloneClipFollow({ ...base, follow: { enabled: true, mutedSessionId: 's1', mutedTurn: 1, followedClipProjects: new Set() } }),
      { action: 'skip', code: 'user-took-over' },
    )
    assert.equal(
      decideStandaloneClipFollow({ ...base, activeTabId: 'omnimux-clip:studio', activeClipProjectId: 'clip_other' }).action,
      'switch',
    )
  })

  it('sendRpc 返回未生效时不写入去重或接管状态，stale 视口跳过独立剪辑自动切换', async () => {
    const handlers = new Map()
    const ctx = { on: (ev, fn) => { handlers.set(ev, fn); return () => handlers.delete(ev) } }
    const rpcCalls = []
    let stale = false
    let nextAck = { ok: true, applied: false, code: 'panel-collapsed' }
    const mailbox = {
      getActiveView: (sid) => ({
        ok: true,
        stale,
        sessionId: sid || 's1',
        uiContext: { sessionId: sid || 's1', surface: { panelOpen: true, tabId: 'omnimux-workflow:canvas' } },
      }),
      sendRpc: async (payload) => {
        rpcCalls.push(payload)
        return nextAck
      },
    }
    mountSurfaceFollow(ctx, { mailbox })

    // 首次未生效：不得记录 followedClipProjects / lastAutoTabId
    await handlers.get('tools/execute')(
      { name: 'clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => standaloneEditResult({ projectId: 'clip_retry_ok' }),
    )
    assert.equal(rpcCalls.length, 1)

    // 同轮第二次若生效，仍允许正常切换，也不会因上次未生效误判用户接管
    nextAck = { ok: true, applied: true, code: 'opened' }
    await handlers.get('tools/execute')(
      { name: 'clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => standaloneEditResult({ projectId: 'clip_retry_ok' }),
    )
    assert.equal(rpcCalls.length, 2)

    // 视口已过期时必须跳过自动切换
    stale = true
    await handlers.get('tools/execute')(
      { name: 'clip_edit', turn: 1, agent: { session: { id: 's1' } } },
      async () => standaloneEditResult({ projectId: 'clip_stale_skip' }),
    )
    assert.equal(rpcCalls.length, 2)
  })
})
