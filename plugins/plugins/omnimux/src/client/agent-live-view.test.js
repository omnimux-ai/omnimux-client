import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { KNOWN_AGENTS } from '../agents/cli-registry.js'

import {
  AGENT_AUTO_REFRESH_MS,
  AGENT_SKELETON_COUNT,
  agentCardSubtitle,
  agentConnectionBadge,
  agentFastScanUrl,
  agentModelSource,
  agentModelsUrl,
  agentScanUrl,
  agentStatusText,
  agentUpdatesUrl,
  canImportCliAuth,
  countInstalledAgents,
  isAgentSelectable,
  resolveAgentFooterPlan,
  resolveAgentPanelViewState,
  shouldAutoRefresh,
  shouldBackgroundProbeAgent,
} from './agent-live-view.js'

function t(key, params) {
  const map = new Map([
    ['runtime.cliNeedsLogin', '需要登录'],
    ['runtime.unconfigured', '未配置'],
    ['runtime.notDetected', '未检测到程序安装'],
    ['runtime.badgeConnected', '已连接'],
    ['runtime.badgeCliReady', '可复用本机登录'],
    ['runtime.badgeOAuth', '账号授权'],
    ['runtime.badgeCliOnly', '仅本机 CLI'],
    ['runtime.noCliNeeded', '无需安装 CLI，支持账号授权'],
    ['runtime.modelsReadyCount', `${params?.count ?? ''} 个对话模型可用`],
  ])
  return map.get(key) ?? key
}

describe('agentScanUrl', () => {
  it('asks the Host to skip its cache only for an explicit scan', () => {
    assert.equal(agentScanUrl(), '/omnimux/agents')
    assert.equal(agentScanUrl(false), '/omnimux/agents')
    assert.equal(agentScanUrl(true), '/omnimux/agents?refresh=1')
    assert.equal(agentUpdatesUrl(true), '/omnimux/agents/updates?refresh=1')
    assert.equal(agentUpdatesUrl(), '/omnimux/agents/updates')
    assert.equal(agentFastScanUrl(), '/omnimux/agents?models=cached')
    assert.equal(agentFastScanUrl(false), '/omnimux/agents?models=cached')
    assert.equal(agentFastScanUrl(true), '/omnimux/agents?models=cached&refresh=1')
    assert.equal(agentModelsUrl('codex'), '/omnimux/agents/models?id=codex')
    assert.equal(agentModelsUrl('codex', true), '/omnimux/agents/models?id=codex&refresh=1')
    assert.equal(agentModelsUrl('a b/c'), '/omnimux/agents/models?id=a%20b%2Fc')
  })
})

describe('countInstalledAgents', () => {
  it('counts only rows the scan proved installed', () => {
    assert.equal(countInstalledAgents([{ installed: true }, { installed: false }, { installed: true }]), 2)
    assert.equal(countInstalledAgents([]), 0)
    assert.equal(countInstalledAgents(null), 0)
  })
})

describe('agentStatusText', () => {
  it('prefers the live version and explains an unusable CLI', () => {
    assert.equal(agentStatusText(t, { version: 'codex-cli 0.167.0' }), 'codex-cli 0.167.0')
    assert.equal(agentStatusText(t, { version: '' }), '未检测到程序安装')
    assert.equal(agentStatusText(t, { auth: { state: 'signed-out', loginSupported: true } }), '需要登录')
    assert.equal(agentStatusText(t, { auth: { state: 'signed-out', loginSupported: false } }), '未配置')
    assert.equal(agentStatusText(t, { version: '2.5.2', auth: { state: 'signed-in' } }), '2.5.2')
  })
})

describe('agentModelSource', () => {
  it('maps only Host-declared provenances', () => {
    assert.equal(agentModelSource({ modelsSource: 'live' }), 'live')
    assert.equal(agentModelSource({ modelsSource: 'pending' }), 'pending')
    assert.equal(agentModelSource({ modelsSource: 'unavailable' }), 'unavailable')
    assert.equal(agentModelSource({ modelsSource: 'preset' }), '')
    assert.equal(agentModelSource({}), '')
    assert.equal(agentModelSource(null), '')
  })
})

describe('shouldBackgroundProbeAgent', () => {
  it('targets only installed pending non-file ACP CLI rows', () => {
    assert.equal(shouldBackgroundProbeAgent({
      installed: true,
      modelsSource: 'pending',
      auth: { method: 'none' },
      subscription: { usesLocalCli: true },
    }), true)
    assert.equal(shouldBackgroundProbeAgent({
      installed: true,
      cliModelsSource: 'pending',
      auth: { method: 'file' },
      subscription: { usesLocalCli: true },
    }), false)
    assert.equal(shouldBackgroundProbeAgent({
      installed: true,
      modelsSource: 'pending',
      auth: { method: 'command' },
      subscription: { supported: true, usesLocalCli: false },
    }), false)
    assert.equal(shouldBackgroundProbeAgent({
      installed: false,
      modelsSource: 'pending',
      subscription: { usesLocalCli: true },
    }), false)
    assert.equal(shouldBackgroundProbeAgent({
      installed: true,
      modelsSource: 'live',
      cliModelsSource: 'live',
      subscription: { usesLocalCli: true },
    }), false)
  })
})

describe('shouldAutoRefresh', () => {
  it('throttles focus re-scans and never runs while hidden', () => {
    assert.equal(shouldAutoRefresh(0, 1000, 'visible'), true)
    assert.equal(shouldAutoRefresh(0, 1000, 'hidden'), false)
    assert.equal(shouldAutoRefresh(1000, 1000 + AGENT_AUTO_REFRESH_MS - 1), false)
    assert.equal(shouldAutoRefresh(1000, 1000 + AGENT_AUTO_REFRESH_MS), true)
    assert.equal(shouldAutoRefresh(Number.NaN, 1000), true)
  })
})

describe('subscription fusion view helpers', () => {
  it('allows selecting uninstalled agents when subscription OAuth is supported', () => {
    assert.equal(isAgentSelectable({ id: 'codex', installed: false, subscription: { supported: true } }), true)
    assert.equal(isAgentSelectable({ id: 'qwen', installed: false, subscription: { supported: false } }), false)
    assert.equal(isAgentSelectable({ id: 'qwen', installed: true, subscription: { supported: false } }), true)
  })

  it('derives badges, import readiness, and subtitles cleanly without middle dots', () => {
    const connected = {
      id: 'codex',
      installed: false,
      subscription: { supported: true, connected: true, liveModels: ['gpt-6.1-sol', 'gpt-5.6-sol'] },
    }
    assert.deepEqual(agentConnectionBadge(t, connected), { kind: 'connected', label: '已连接' })
    assert.equal(agentCardSubtitle(t, connected), '2 个对话模型可用')

    const importable = {
      id: 'codex',
      installed: true,
      version: 'codex-cli 0.167.0',
      subscription: { supported: true, connected: false, cliImport: { importable: true } },
    }
    assert.equal(canImportCliAuth(importable), true)
    assert.deepEqual(agentConnectionBadge(t, importable), { kind: 'cli-ready', label: '可复用本机登录' })
    assert.equal(agentCardSubtitle(t, importable), 'codex-cli 0.167.0')

    const oauthOnly = {
      id: 'claude',
      installed: false,
      subscription: { supported: true, connected: false, cliImport: { importable: false } },
    }
    assert.equal(canImportCliAuth(oauthOnly), false)
    assert.deepEqual(agentConnectionBadge(t, oauthOnly), { kind: 'oauth', label: '账号授权' })
    assert.equal(agentCardSubtitle(t, oauthOnly), '无需安装 CLI，支持账号授权')
  })
})

describe('resolveAgentPanelViewState', () => {
  it('reserves a skeleton slot per known CLI', () => {
    assert.equal(AGENT_SKELETON_COUNT, KNOWN_AGENTS.length)
  })

  it('derives mutually exclusive loading, error, empty, idle, rescanning, and ready states', () => {
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'loading', scanning: true, agentCount: 0, showEmptyState: true }), 'loading')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'error', scanning: false, agentCount: 0, showEmptyState: true }), 'error')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'ready', scanning: false, agentCount: 0, showEmptyState: true }), 'empty')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'ready', scanning: false, agentCount: 0, showEmptyState: false }), 'idle')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'ready', scanning: false, agentCount: 2, showEmptyState: true }), 'ready')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'ready', scanning: true, agentCount: 2, showEmptyState: true }), 'rescanning')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'loading', scanning: true, agentCount: Number.NaN, showEmptyState: true }), 'loading')
    assert.equal(resolveAgentPanelViewState({ scanPhase: 'ready', scanning: false, agentCount: -1, showEmptyState: true }), 'empty')
  })
})

describe('resolveAgentFooterPlan', () => {
  it('covers unselected, connected, cli-only, cli-importable, oauth-only, empty-method, and active-oauth states', () => {
    assert.deepEqual(
      resolveAgentFooterPlan({ selected: null, selectedOAuth: null }),
      { visible: true, primary: { kind: 'continue' }, secondary: [] },
    )

    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: {
          id: 'codex',
          installed: true,
          subscription: { supported: true, connected: true, oauthMethods: ['browser'] },
        },
        selectedOAuth: null,
      }),
      { visible: true, primary: { kind: 'continue' }, secondary: [] },
    )

    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: { id: 'qwen', installed: true, subscription: { supported: false } },
        selectedOAuth: null,
      }),
      { visible: true, primary: { kind: 'continue' }, secondary: [] },
    )

    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: {
          id: 'codex',
          installed: true,
          subscription: {
            supported: true,
            connected: false,
            oauthMethods: ['browser', 'device_code', 'browser', '  '],
            cliImport: { importable: true },
          },
        },
        selectedOAuth: null,
      }),
      {
        visible: true,
        primary: { kind: 'import' },
        secondary: [
          { kind: 'oauth', method: 'browser' },
          { kind: 'oauth', method: 'device_code' },
        ],
      },
    )

    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: {
          id: 'claude',
          installed: false,
          subscription: {
            supported: true,
            connected: false,
            oauthMethods: ['browser', 'device_code'],
            cliImport: { importable: false },
          },
        },
        selectedOAuth: null,
      }),
      {
        visible: true,
        primary: { kind: 'oauth', method: 'browser' },
        secondary: [{ kind: 'oauth', method: 'device_code' }],
      },
    )

    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: {
          id: 'codex',
          installed: true,
          subscription: { supported: true, connected: false, oauthMethods: [] },
        },
        selectedOAuth: null,
      }),
      { visible: true, primary: { kind: 'continue' }, secondary: [] },
    )

    const activeAttempt = { attemptId: 'att-1', agentId: 'codex', status: 'awaiting_user' }
    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: {
          id: 'codex',
          installed: true,
          subscription: { supported: true, connected: false, oauthMethods: ['browser'], cliImport: { importable: true } },
        },
        selectedOAuth: activeAttempt,
      }),
      { visible: false, primary: null, secondary: [] },
    )
    assert.deepEqual(
      resolveAgentFooterPlan({
        selected: {
          id: 'codex',
          installed: true,
          subscription: { supported: true, connected: true, oauthMethods: ['browser'] },
        },
        selectedOAuth: activeAttempt,
      }),
      { visible: false, primary: null, secondary: [] },
    )
  })
})
