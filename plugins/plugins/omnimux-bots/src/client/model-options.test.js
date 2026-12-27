import assert from 'node:assert/strict'
import test from 'node:test'
import { zh, en } from './locales.js'
import { buildAuxiliaryModelOptions, buildModelOptions } from './model-options.js'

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
  assert.equal(profileOpt?.group, '独立配置')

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

test('buildModelOptions converges CLI default placeholders to engine labels for single-default CLIs and localized defaults for multi-model CLIs', () => {
  const models = [
    {
      ref: 'local-grok-cli/default',
      id: 'default',
      provider: 'local-grok-cli',
      providerName: 'Grok Build',
      name: 'CLI default',
      isLocalCli: true,
      localInstalled: true,
      selectable: true,
    },
    {
      ref: 'local-claude-code/default',
      id: 'default',
      provider: 'local-claude-code',
      providerName: 'Claude Code',
      name: 'CLI default',
      isLocalCli: true,
      localInstalled: true,
      selectable: true,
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
  ]

  const zhOpts = buildModelOptions(models, '', makeT(zh))
  const grokZh = zhOpts.find(o => o.value === 'local-grok-cli/default')
  assert.equal(grokZh?.label, 'Grok Build')
  assert.equal(grokZh?.meta, '默认配置')
  assert.match(grokZh?.searchText ?? '', /Grok Build/)

  const claudeDefaultZh = zhOpts.find(o => o.value === 'local-claude-code/default')
  assert.equal(claudeDefaultZh?.label, '默认配置')
  assert.equal(claudeDefaultZh?.meta, 'Claude Code')

  const claudeSonnetZh = zhOpts.find(o => o.value === 'local-claude-code/sonnet')
  assert.equal(claudeSonnetZh?.label, 'Sonnet')
  assert.equal(claudeSonnetZh?.meta, 'Claude Code')

  assert.equal(zhOpts.some(o => o.label === 'CLI default'), false)

  const enOpts = buildModelOptions(models, '', makeT(en))
  const grokEn = enOpts.find(o => o.value === 'local-grok-cli/default')
  assert.equal(grokEn?.label, 'Grok Build')
  assert.equal(grokEn?.meta, 'Default')
  const claudeDefaultEn = enOpts.find(o => o.value === 'local-claude-code/default')
  assert.equal(claudeDefaultEn?.label, 'Default')
  assert.equal(claudeDefaultEn?.meta, 'Claude Code')
})

test('buildModelOptions marks unavailable cloud models and uncatalogued cloud refs cleanly', () => {
  const models = [
    {
      ref: 'deepseek/deepseek-reasoner',
      id: 'deepseek-reasoner',
      provider: 'deepseek',
      providerName: 'DeepSeek',
      name: 'DeepSeek Reasoner',
      isLocalCli: false,
      selectable: false,
      unavailable: true,
    },
  ]

  const zhOpts = buildModelOptions(models, 'openai/gpt-legacy', makeT(zh))
  const unavailableEntry = zhOpts.find(o => o.value === 'deepseek/deepseek-reasoner')
  assert.equal(unavailableEntry?.disabled, true)
  assert.match(unavailableEntry?.meta ?? '', /不可用/)
  const legacyEntry = zhOpts.find(o => o.value === 'openai/gpt-legacy')
  assert.equal(legacyEntry?.group, '云端模型')
  assert.equal(legacyEntry?.meta, '不可用')

  const enOpts = buildModelOptions(models, 'openai/gpt-legacy', makeT(en))
  assert.match(enOpts.find(o => o.value === 'deepseek/deepseek-reasoner')?.meta ?? '', /Unavailable/)
  assert.equal(enOpts.find(o => o.value === 'openai/gpt-legacy')?.meta, 'Unavailable')
})

test('buildAuxiliaryModelOptions excludes local CLIs, retains stale non-local refs, and avoids middle dots', () => {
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
      ref: 'openai/gpt-4.1-mini',
      id: 'gpt-4.1-mini',
      provider: 'openai',
      providerName: 'OpenAI',
      name: 'GPT-4.1 mini',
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
      ref: 'custom/local-flag',
      id: 'local-flag',
      provider: 'custom',
      providerName: 'Custom',
      name: 'Flagged Local',
      isLocal: true,
      selectable: true,
    },
  ]

  const zhOpts = buildAuxiliaryModelOptions(models, 'openai/gpt-old-api', makeT(zh))
  assert.equal(zhOpts[0].value, '')
  assert.equal(zhOpts[0].label, zh.memAuxModelUseBot)
  assert.equal(zhOpts.some(o => o.value.startsWith('local-')), false)
  assert.equal(zhOpts.some(o => o.value === 'custom/local-flag'), false)
  assert.equal(zhOpts.find(o => o.value === 'openai/gpt-4.1-mini')?.disabled, true)
  assert.equal(zhOpts.find(o => o.value === 'openai/gpt-old-api')?.meta, zh.presetBroken)
  for (const opt of zhOpts) {
    assert.equal(`${opt.label} ${opt.meta ?? ''} ${opt.group ?? ''}`.includes('·'), false)
  }

  // Stale local ref must NOT be retained as an auxiliary model option
  const enWithStaleLocal = buildAuxiliaryModelOptions(models, 'local-codex-cli/default', makeT(en))
  assert.equal(enWithStaleLocal.some(o => o.value === 'local-codex-cli/default'), false)
  for (const opt of enWithStaleLocal) {
    assert.equal(`${opt.label} ${opt.meta ?? ''} ${opt.group ?? ''}`.includes('·'), false)
  }
})
