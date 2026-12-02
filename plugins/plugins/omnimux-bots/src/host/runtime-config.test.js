import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createRuntimeConfig } from './runtime-config.js'

const require = createRequire(import.meta.url)
const toolsRequire = createRequire(require.resolve('@deepseek-ai/dsh-tools/package.json'))
const promptRequire = createRequire(toolsRequire.resolve('@deepseek-ai/dsh-system-prompt/package.json'))
const { Context } = toolsRequire('@deepseek-ai/cordis')
const { SystemPrompt } = toolsRequire('@deepseek-ai/dsh-system-prompt')
const { createScope } = toolsRequire('@deepseek-ai/dsh-scope')
const { SessionProjectionRegistry } = promptRequire('@deepseek-ai/dsh-session-projection')

test('C16: concurrent selectSessionModel calls serialize and restore agentDefaultModel', async () => {
  let globalDefault = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' }
  const saveLog = []
  const state = { sessionModelSelections: {} }

  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') {
        return {
          currentSelection: () => ({ ...globalDefault }),
          async saveSelection(next) {
            await new Promise(r => setTimeout(r, 5))
            globalDefault = { ...next }
            saveLog.push({ restored: { ...next } })
          },
        }
      }
      return undefined
    },
    sessionController: {
      async selectModel({ sessionId, provider, model, reasoningEffort }) {
        // Simulate DSH firing unawaited global default overwrite
        globalDefault = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
        saveLog.push({ overwrittenByDsh: sessionId, to: { ...globalDefault } })
        await new Promise(r => setTimeout(r, sessionId === 's1' ? 12 : 2))
        return { selected: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) } }
      },
    },
  }

  const rc = createRuntimeConfig(ctx, { getState: () => state })
  await Promise.all([
    rc.selectSessionModel('s1', { provider: 'anthropic', model: 'claude-sonnet', reasoningEffort: 'high' }),
    rc.selectSessionModel('s2', { provider: 'openai', model: 'gpt-5', reasoningEffort: 'medium' }),
  ])

  assert.deepEqual(globalDefault, { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' })
  assert.deepEqual(state.sessionModelSelections.s1.resolved, { provider: 'anthropic', model: 'claude-sonnet', reasoningEffort: 'high' })
  assert.deepEqual(state.sessionModelSelections.s2.resolved, { provider: 'openai', model: 'gpt-5', reasoningEffort: 'medium' })
  assert.equal(saveLog.filter(e => e.restored).length, 2)
})

test('validateAgentPreset verifies omnimux-bot-identity via acquireScope and systemPrompt.assemble and releases lease', async t => {
  const root = new Context()
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  await projFiber
  await promptFiber
  t.after(async () => {
    await promptFiber.dispose()
    await projFiber.dispose()
  })

  root.systemPrompt.section({
    name: 'omnimux-bot-identity',
    order: 10300,
    interpolate: false,
    text: () => '',
  })

  let released = []
  const ownerFiber = root.plugin({ name: 'preset-owner', inject: ['systemPrompt'], apply() {} })
  await ownerFiber
  t.after(() => ownerFiber.dispose())
  const ctx = {
    get(name) {
      if (name === 'systemPrompt') return root.systemPrompt
      if (name === 'agentPresets') {
        return {
          list: async () => [
            { id: 'standard', name: 'Standard' },
            { id: 'full-replace', name: 'Complete Override' },
          ],
          acquireScope: async (id) => {
            const target = { id: `preset:${id}` }
            const scope = createScope(ownerFiber.ctx, target)
            if (id === 'full-replace') {
              scope.ctx.systemPrompt.section({
                name: 'complete-override',
                order: 1,
                complete: true,
                text: 'Replaces everything',
              })
            }
            return {
              key: target,
              async [Symbol.asyncDispose]() {
                await scope.dispose()
                released.push(id)
              },
            }
          },
        }
      }
      return undefined
    },
  }

  const rc = createRuntimeConfig(ctx, { getState: () => ({}) })
  const rows = await rc.listAgentPresets({ fit: true })
  assert.equal(rows[0].broken, undefined)
  assert.match(rows[1].broken, /omnimux-bot-identity/)
  assert.deepEqual(released.sort(), ['full-replace', 'standard'])

  await assert.rejects(() => rc.checkAgentPreset('full-replace'), { code: 'invalid' })
  assert.equal(await rc.checkAgentPreset('standard'), 'standard')
})

test('listPermissionPresets handles verify-plugin-load minimal stubs, excludes auto, and gates review and Bot edits', () => {
  // 1. Minimal stub without catalog() (like verify-plugin-load.mjs)
  const stubRc = createRuntimeConfig({
    get: name => (name === 'permissionPresets'
      ? { names: ['read-only', 'ask', 'auto'], defaultPreset: 'read-only', set: () => {} }
      : undefined),
  }, { getState: () => ({}) })

  const stubCatalog = stubRc.listPermissionPresets()
  assert.deepEqual(stubCatalog.options.map(o => o.value), ['read-only', 'ask'])
  assert.throws(() => stubRc.validatePermissionPreset('ask', { actor: 'bot-1' }), { code: 'forbidden' })
  assert.throws(() => stubRc.validatePermissionPreset('auto', { actor: 'user' }), { code: 'invalid' })
  assert.throws(() => stubRc.validatePermissionPreset('review', { actor: 'user' }), { code: 'unavailable' })

  // 2. Full catalog with approval.setPolicy + sandboxPolicy
  const fullRc = createRuntimeConfig({
    get: (name) => {
      if (name === 'permissionPresets') {
        return {
          catalog: () => ({
            defaultPreset: 'ask',
            options: [{ value: 'read-only' }, { value: 'ask' }, { value: 'auto' }],
          }),
          resolve: (v) => v,
        }
      }
      if (name === 'approval') return { setPolicy: () => {} }
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write' }) }
      return undefined
    },
  }, { getState: () => ({}) })

  const fullCatalog = fullRc.listPermissionPresets()
  assert.deepEqual(fullCatalog.options.map(o => o.value), ['read-only', 'ask', 'review'])
  assert.equal(fullRc.validatePermissionPreset('review', { actor: 'user' }), 'review')
})

test('C16: selectSessionModel restores agentDefaultModel via try/finally when selectModel mutates global default and rejects', async () => {
  let globalDefault = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' }
  const restoreCalls = []
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') {
        return {
          currentSelection: () => ({ ...globalDefault }),
          async saveSelection(next) {
            globalDefault = { ...next }
            restoreCalls.push({ ...next })
          },
        }
      }
      return undefined
    },
    sessionController: {
      async selectModel({ provider, model }) {
        globalDefault = { provider, model }
        throw new Error('upstream selectModel error')
      },
    },
  }
  const rc = createRuntimeConfig(ctx, { getState: () => ({ sessionModelSelections: {} }) })
  await assert.rejects(
    () => rc.selectSessionModel('s1', { provider: 'anthropic', model: 'claude-sonnet' }),
    /upstream selectModel error/,
  )
  assert.deepEqual(globalDefault, { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' })
  assert.equal(restoreCalls.length, 1)
})

test('applyPermission("review") succeeds with real DSH PermissionPresetService (workspace-write) and SandboxPolicyService (no setMode)', async () => {
  const presetCalls = []
  const policyCalls = []
  const session = { id: 'sess-review' }
  const agent = { id: 'sess-review', session }
  const knownPresets = new Set(['workspace-write', 'danger-full-access'])

  const ctx = {
    agents: { get: id => (id === 'sess-review' ? agent : undefined) },
    get(name) {
      if (name === 'permissionPresets') {
        return {
          names: ['workspace-write', 'danger-full-access'],
          defaultPreset: 'workspace-write',
          resolve(preset) {
            if (!knownPresets.has(preset)) {
              throw new Error(`permission: unknown preset "${preset}"`)
            }
            return { sandbox: preset, approval: preset === 'workspace-write' ? 'ask' : 'never' }
          },
          set(targetSession, preset) {
            this.resolve(preset)
            presetCalls.push([targetSession, preset])
          },
        }
      }
      if (name === 'sandboxPolicy') {
        // Real DSH SandboxPolicyService has resolve/registerWritableRoot/overrideOf and NO .setMode()
        return { resolve: () => ({ mode: 'workspace-write' }), registerWritableRoot: () => () => {} }
      }
      if (name === 'approval') {
        return {
          setPolicy(targetAgent, policy) {
            policyCalls.push([targetAgent, policy])
          },
        }
      }
      return undefined
    },
  }

  const rc = createRuntimeConfig(ctx, { getState: () => ({}) })
  const applied = await rc.applyPermission({ permission: 'review' }, 'sess-review')
  assert.equal(applied, 'review')
  assert.deepEqual(presetCalls, [[session, 'workspace-write']])
  assert.deepEqual(policyCalls, [[agent, 'ask']])
})
