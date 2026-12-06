import assert from 'node:assert/strict'
import test from 'node:test'
import { zh, en } from './locales.js'
import { buildModelOptions } from './model-options.js'

const makeT = dict => (key, vars) => {
  let str = dict[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) str = str.replaceAll(`{${k}}`, String(v))
  }
  return str
}

test('buildModelOptions filters uninstalled local CLIs, retains current bound model, groups options cleanly, and provides searchText', () => {
  const t = makeT(zh)
  const models = [
    {
      ref: 'deepseek/deepseek-chat',
      id: 'deepseek-chat',
      provider: 'deepseek',
      providerName: 'DeepSeek',
      name: 'DeepSeek Chat',
      isLocalCli: false,
      selectable: true,
    },
    {
      ref: 'openai/gpt-5',
      id: 'gpt-5',
      provider: 'openai',
      providerName: 'OpenAI',
      name: 'GPT-5',
      isLocalCli: false,
      selectable: false,
      needsKey: true,
    },
    {
      ref: 'local-claude-code/sonnet',
      id: 'sonnet',
      provider: 'local-claude-code',
      providerName: 'Claude Code',
      name: 'Sonnet',
      isLocalCli: true,
      localInstalled: true,
      selectable: true,
    },
    {
      ref: 'local-codex-cli/default',
      id: 'default',
      provider: 'local-codex-cli',
      providerName: 'Codex CLI',
      name: 'CLI default',
      isLocalCli: true,
      localInstalled: false,
      selectable: true,
    },
    {
      ref: 'local-codex-cli@work/gpt-5-codex',
      id: 'gpt-5-codex',
      provider: 'local-codex-cli@work',
      providerName: 'Codex CLI (work)',
      name: 'GPT-5 Codex',
      isLocalCli: true,
      localInstalled: true,
      selectable: true,
    },
  ]

  const filtered = buildModelOptions(models, '', t)
  assert.equal(filtered.some(o => o.value === 'local-codex-cli/default'), false, 'uninstalled local CLI must be hidden')
  const cloud = filtered.find(o => o.value === 'deepseek/deepseek-chat')
  assert.equal(cloud?.group, '云端模型')
  assert.equal(cloud?.label, 'DeepSeek Chat')
  assert.equal(cloud?.meta, 'DeepSeek')
  assert.match(cloud?.searchText ?? '', /DeepSeek Chat/)

  const needsKey = filtered.find(o => o.value === 'openai/gpt-5')
  assert.equal(needsKey?.disabled, true)
  assert.match(needsKey?.meta ?? '', /需配置密钥/)

  const localCli = filtered.find(o => o.value === 'local-claude-code/sonnet')
  assert.equal(localCli?.group, '本地 CLI')
  assert.equal(localCli?.meta, 'Claude Code')

  const profileOpt = filtered.find(o => o.value === 'local-codex-cli@work/gpt-5-codex')
  assert.equal(profileOpt?.group, '隔离 Profile')

  // Retaining currently-selected uninstalled CLI & uncatalogued fallback
  const boundUninstalled = buildModelOptions(models, 'local-codex-cli/default', makeT(en))
  const retained = boundUninstalled.find(o => o.value === 'local-codex-cli/default')
  assert.ok(retained)
  assert.equal(retained.group, 'Local CLIs')
  assert.match(retained.meta ?? '', /Missing/)

  const fallback = buildModelOptions(models, 'local-custom-acp/removed', t).find(o => o.value === 'local-custom-acp/removed')
  assert.ok(fallback)
  assert.equal(fallback.group, '本地 CLI')
})
