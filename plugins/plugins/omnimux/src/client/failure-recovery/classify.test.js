import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  classifySendError,
  classifyTurnFailure,
  isLatestTurnNode,
  selectAlternateModels,
  unwrapTurnErrorNode,
} from './classify.js'

const SAMPLE_GROUPS = [
  {
    id: 'omnimux',
    name: 'OmniMux Official',
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
      { id: 'gpt-5.2', name: 'GPT-5.2' },
      { id: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
    ],
  },
  {
    id: 'byok-anthropic',
    name: 'Anthropic BYOK',
    models: [
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
    ],
  },
  {
    id: 'openai-codex',
    name: 'Codex CLI',
    models: [
      { id: 'codex-default', name: 'Codex CLI' },
    ],
  },
]

describe('classifyTurnFailure', () => {
  it('maps each failure class accurately using node and Host context', () => {
    assert.equal(
      classifyTurnFailure({ node: { code: 'ACCOUNT_QUOTA', message: 'Quota exceeded' } }).category,
      'quota',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'AUTH', message: '预扣费额度失败' } }).category,
      'quota',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'ACCOUNT_SIGNED_OUT' } }).category,
      'signed_out',
    )
    const byokAuth = classifyTurnFailure({
      node: { code: 'AUTH', message: 'Invalid API key' },
      hostFailure: { channelType: 'byok', byokProvider: 'anthropic', provider: 'byok-anthropic', model: 'claude-sonnet-4-5' },
    })
    assert.equal(byokAuth.category, 'byok_auth')
    assert.equal(byokAuth.byokProvider, 'anthropic')

    assert.equal(
      classifyTurnFailure({ node: { code: 'INVALID_REQUEST', message: 'prompt is too long: maximum context length' } }).category,
      'context_overflow',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'RATE_LIMIT' } }).category,
      'rate_limit',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'SERVER', message: '503 upstream error' }, hostFailure: { status: 503 } }).category,
      'server_error',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'SERVER', message: 'too many requests' }, hostFailure: { status: 429 } }).category,
      'rate_limit',
    )
    assert.equal(
      classifyTurnFailure({
        node: { code: 'SERVER', message: '503 model_not_found: gpt-6.1-sol' },
        hostFailure: { channelType: 'byok', provider: 'byok-openai', model: 'gpt-6.1-sol', status: 503 },
      }).category,
      'model_not_found',
    )
    assert.equal(
      classifyTurnFailure({
        node: { code: 'UNKNOWN_MODEL', message: 'not found' },
        hostFailure: { channelType: 'byok', provider: 'byok-openai', model: 'gpt-6.1-sol', status: 503 },
      }).category,
      'model_not_found',
    )
    assert.equal(
      classifyTurnFailure({
        node: { code: 'CHANNEL_UNAVAILABLE', message: '分组 default 下模型 x 无可用渠道' },
        hostFailure: { channelType: 'official', provider: 'omnimux', model: 'x', status: 503 },
      }).category,
      'channel_unavailable',
    )
    assert.equal(
      classifyTurnFailure({
        node: { code: 'SERVER', message: '无可用渠道' },
        hostFailure: { channelType: 'byok', provider: 'byok-openai', model: 'x', status: 503 },
      }).category,
      'channel_unavailable',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'TIMEOUT' } }).category,
      'transient',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'AUTH' } }).category,
      'auth',
    )
    assert.equal(
      classifyTurnFailure({ node: { code: 'UNKNOWN_ERR', message: 'boom' } }).category,
      'generic',
    )
  })

  it('unwraps real DSH ChatNode<turn-error> wrappers and recognizes canonical DSH failure codes', () => {
    const wrapped = {
      key: 'turn-error:3:42',
      kind: 'turn-error',
      anchorSeq: 42,
      location: { kind: 'turn', turn: { turn: 3 } },
      data: {
        kind: 'turn-error',
        seq: 42,
        turn: 3,
        step: 1,
        code: 'CONTEXT_WINDOW_EXCEEDED',
        message: 'too big',
      },
    }
    assert.equal(unwrapTurnErrorNode(wrapped).code, 'CONTEXT_WINDOW_EXCEEDED')
    assert.equal(classifyTurnFailure({ node: wrapped }).category, 'context_overflow')
    assert.equal(classifyTurnFailure({ node: { data: { code: 'ACCOUNT_TOKEN_INVALID' } } }).category, 'signed_out')
    assert.equal(
      classifyTurnFailure({
        node: { data: { code: 'INVALID_CREDENTIAL' } },
        hostFailure: { channelType: 'byok', provider: 'byok-openai' },
      }).category,
      'byok_auth',
    )
    assert.equal(
      classifyTurnFailure({
        node: { data: { code: 'MISSING_CREDENTIAL' } },
        hostFailure: { channelType: 'byok', provider: 'byok-anthropic' },
      }).category,
      'byok_auth',
    )
    assert.equal(classifyTurnFailure({ node: { data: { code: 'INVALID_CREDENTIAL' } } }).category, 'auth')

    const chatNodes = new Map([
      ['a', { turn: 1 }],
      ['b', { turn: 3 }],
    ])
    assert.equal(
      isLatestTurnNode({ node: { data: { seq: 10, turn: 1 } }, chatOrder: ['a', 'b'], chatNodes }),
      false,
    )
    assert.equal(
      isLatestTurnNode({ node: wrapped, chatOrder: ['a', 'b'], chatNodes }),
      true,
    )
  })
})

describe('selectAlternateModels', () => {
  it('excludes failed model and recommends 3 same-tier alternatives on rate_limit', () => {
    const res = selectAlternateModels({
      groups: SAMPLE_GROUPS,
      failedProvider: 'omnimux',
      failedModel: 'gemini-2.5-pro',
      category: 'rate_limit',
    })
    assert.equal(res.recommended.length, 3)
    assert.ok(res.recommended.every((item) => !(item.provider === 'omnimux' && item.model === 'gemini-2.5-pro')))
    const failedInMore = res.moreGroups[0].items.find((item) => item.model === 'gemini-2.5-pro')
    assert.equal(failedInMore.disabled, true)
  })

  it('filters out blocked official models from recommendations on quota and signed_out', () => {
    for (const category of ['quota', 'signed_out']) {
      const res = selectAlternateModels({
        groups: SAMPLE_GROUPS,
        failedProvider: 'omnimux',
        failedModel: 'claude-sonnet-4-5',
        category,
      })
      assert.ok(res.recommended.length > 0)
      assert.ok(res.recommended.every((item) => item.channelType !== 'official'))
    }
  })

  it('excludes broken BYOK provider from recommended options on byok_auth and prioritizes official', () => {
    const res = selectAlternateModels({
      groups: SAMPLE_GROUPS,
      failedProvider: 'byok-anthropic',
      failedModel: 'claude-sonnet-4-5',
      category: 'byok_auth',
    })
    assert.ok(res.recommended.every((item) => item.provider !== 'byok-anthropic'))
    assert.equal(res.recommended[0].channelType, 'official')
  })

  it('returns empty alternates cleanly when no alternatives exist', () => {
    const res = selectAlternateModels({
      groups: [{ id: 'omnimux', name: 'Official', models: [{ id: 'only', name: 'Only' }] }],
      failedProvider: 'omnimux',
      failedModel: 'only',
      category: 'rate_limit',
    })
    assert.equal(res.recommended.length, 0)
    assert.equal(res.totalAvailable, 0)
  })
})

describe('isLatestTurnNode', () => {
  it('collapses historical turns and keeps latest or continuation turn expanded', () => {
    const chatNodes = new Map([
      ['a', { turn: 1 }],
      ['b', { turn: 2 }],
      ['c', { turn: 3 }],
    ])
    assert.equal(isLatestTurnNode({ node: { seq: 10, turn: 2 }, chatOrder: ['a', 'b', 'c'], chatNodes }), false)
    assert.equal(isLatestTurnNode({ node: { seq: 30, turn: 3 }, chatOrder: ['a', 'b', 'c'], chatNodes }), true)
    assert.equal(isLatestTurnNode({ node: { seq: 10, turn: 2 }, chatOrder: ['a', 'b', 'c'], chatNodes, continuationSeq: 10 }), true)
  })
})

describe('classifySendError', () => {
  it('maps writer-held, attachment-invalid, generic, and null prompt errors', () => {
    assert.equal(classifySendError(null), null)
    assert.equal(classifySendError({ op: 'send', error: { code: 'session/writer-held', message: 'busy' } }).kind, 'busy')
    const att = classifySendError({ op: 'send', error: { code: 'session/attachment-invalid', message: 'too large', details: { reason: 'size' } } })
    assert.equal(att.kind, 'attachment')
    assert.equal(att.reason, 'size')
    assert.equal(classifySendError({ op: 'send', error: { code: 'TRANSPORT', message: 'down' } }).kind, 'rejected')
    assert.equal(classifySendError({ op: 'stop', error: { code: 'TRANSPORT', message: 'cancel failed' } }), null)
  })
})
