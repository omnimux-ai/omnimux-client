import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  normalizeReasoningPolicy,
  resolveDeclaredReasoning,
  selectAdapterEffort,
  streamTextReply,
} from './stream-reply.js'
import { parseToolModel, resolveSessionModel } from './pinned-lane.js'

function mockSettings(providers) {
  return {
    describe() {
      return [{ ns: 'llm-pi-ai', value: { providers } }]
    },
  }
}

describe('text stream-reply and pinned-lane unit helpers', () => {
  it('normalizeReasoningPolicy accepts unset/inherit/minimal and rejects others', () => {
    assert.equal(normalizeReasoningPolicy(undefined), 'inherit')
    assert.equal(normalizeReasoningPolicy(null), 'inherit')
    assert.equal(normalizeReasoningPolicy(''), 'inherit')
    assert.equal(normalizeReasoningPolicy(' inherit '), 'inherit')
    assert.equal(normalizeReasoningPolicy('minimal'), 'minimal')
    assert.throws(
      () => normalizeReasoningPolicy('max'),
      (err) => err?.code === 'omnimux-invalid-request',
    )
  })

  it('selectAdapterEffort permits only explicitly advertised efforts', () => {
    assert.equal(selectAdapterEffort({ reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }, 'low'), 'low')
    assert.equal(selectAdapterEffort({ reasoning: { efforts: [{ id: 'low' }] } }, 'minimal'), null)
    assert.equal(selectAdapterEffort({ reasoning: {} }, 'low'), null)
    assert.equal(selectAdapterEffort({ reasoning: { efforts: [{ id: 'low' }] } }, undefined), null)
  })

  it('resolveDeclaredReasoning skips off and returns lowest non-off wire effort under minimal', () => {
    const settings = mockSettings({
      omnimux: {
        compat: { supportsReasoningEffort: true },
        models: [
          {
            id: 'gemini-3.8-flash',
            reasoningEfforts: { off: 'none', low: 'low-wire', high: 'high-wire' },
          },
        ],
      },
      blocked: {
        compat: { supportsReasoningEffort: false },
        models: [
          {
            id: 'model-a',
            reasoningEfforts: { minimal: 'minimal-wire' },
          },
        ],
      },
    })
    assert.equal(resolveDeclaredReasoning(settings, 'omnimux', 'gemini-3.8-flash', 'inherit'), null)
    assert.deepEqual(
      resolveDeclaredReasoning(settings, 'omnimux', 'gemini-3.8-flash', 'minimal'),
      { effort: 'low', wire: 'low-wire' },
    )
    assert.equal(resolveDeclaredReasoning(settings, 'blocked', 'model-a', 'minimal'), null)
  })

  it('streamTextReply filters reasoning chunks, prefers authoritative block-end text, and validates failure cases', async () => {
    async function* chunks(items) {
      for (const item of items) yield item
    }

    const reply = await streamTextReply(
      {
        stream: () => chunks([
          { type: 'reasoning-delta', text: 'internal step' },
          { type: 'thinking', text: 'thought' },
          { type: 'text-delta', text: 'Thinking Process: draft preamble' },
          { type: 'block-end', block: { type: 'reasoning', text: 'skip' } },
          { type: 'block-end', block: { type: 'text', text: 'final answer' } },
          { type: 'finish', reason: { kind: 'stop' } },
        ]),
      },
      { provider: 'omnimux', model: 'test-model', prompt: 'hi', system: '', content: [{ type: 'text', text: 'hi' }] },
    )
    assert.deepEqual(reply, { mode: 'live', model: 'test-model', text: 'final answer' })

    let capturedConfig = null
    const downgraded = await streamTextReply(
      {
        async prepareCall(config, _signal, configure) {
          const next = configure({ temp: 0.5 }, { reasoning: { efforts: [{ id: 'low' }] } })
          capturedConfig = { ...config, ...next }
          return {
            config: capturedConfig,
            stream: () => chunks([{ type: 'text-delta', text: 'ok' }]),
          }
        },
        stream: () => chunks([]),
      },
      {
        provider: 'omnimux',
        model: 'test-model',
        prompt: 'hi',
        system: '',
        content: [{ type: 'text', text: 'hi' }],
        reasoningPolicy: 'minimal',
        preferredEffort: 'low',
      },
    )
    assert.equal(capturedConfig?.reasoningEffort, 'low')
    assert.equal(downgraded.reasoningEffort, 'low')

    await assert.rejects(
      () => streamTextReply(
        {
          stream: () => chunks([
            { type: 'reasoning-delta', text: 'hidden thinking' },
            { type: 'finish', reason: { kind: 'stop' } },
          ]),
        },
        { provider: 'omnimux', model: 'test-model', prompt: 'hi', system: '', content: [{ type: 'text', text: 'hi' }] },
      ),
      (err) => err?.code === 'omnimux-invalid-response',
    )

    await assert.rejects(
      () => streamTextReply(
        {
          stream: () => chunks([
            { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } },
          ]),
        },
        { provider: 'omnimux', model: 'test-model', prompt: 'hi', system: '', content: [{ type: 'text', text: 'hi' }] },
      ),
      (err) => err?.code === 'omnimux-failed' && err.message === 'boom',
    )
  })

  it('parseToolModel preserves model colons and resolveSessionModel follows host precedence', () => {
    assert.equal(parseToolModel(null), null)
    assert.equal(parseToolModel('  auto  '), null)
    assert.deepEqual(parseToolModel('nocolon'), { provider: '', model: '' })
    assert.deepEqual(parseToolModel('ollama:llama3.1:8b'), { provider: 'ollama', model: 'llama3.1:8b' })

    const makeAgent = (provider, model) => ({ model: { current: () => ({ provider, model }) } })
    const resolvedFromSession = resolveSessionModel({
      sessionId: 's1',
      agents: {
        get: (id) => (id === 's1' ? makeAgent('p1', 'm1') : null),
        currentInitiator: () => makeAgent('p2', 'm2'),
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'p3', model: 'm3' }) },
    })
    assert.deepEqual(resolvedFromSession, { provider: 'p1', model: 'm1' })

    const resolvedFromInitiator = resolveSessionModel({
      sessionId: '',
      agents: {
        get: () => null,
        currentInitiator: () => makeAgent('p2', 'm2'),
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'p3', model: 'm3' }) },
    })
    assert.deepEqual(resolvedFromInitiator, { provider: 'p2', model: 'm2' })

    const resolvedFromDefault = resolveSessionModel({
      agentDefaultModel: { currentSelection: () => ({ provider: 'p3', model: 'm3' }) },
    })
    assert.deepEqual(resolvedFromDefault, { provider: 'p3', model: 'm3' })
  })
})
