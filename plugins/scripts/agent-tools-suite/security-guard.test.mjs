import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { loadInventoryConfirmPolicies, testToolSecurity } from './security-guard.mjs'

describe('agent-tools-suite security-guard', () => {
  it('derives required, conditional, and non-destructive confirm policies from inventory SSOT', () => {
    const policies = loadInventoryConfirmPolicies()
    for (const name of [
      'omnimux_accounts_disconnect',
      'omnimux_inspiration_delete',
      'assets_delete',
      'products_delete',
      'inspiration_delete',
      'clip_export',
      'tiktok_selection_remove_products',
      'omnimux_bot_group_delete',
    ]) {
      assert.equal(policies.get(name), 'required', `${name} should be required`)
    }
    assert.equal(policies.get('influencer_save_asset'), 'none')
    assert.equal(policies.get('social_accounts_manage'), 'conditional')
    assert.equal(policies.get('workflow_node_remove'), 'none')
    assert.equal(policies.get('plugin_uninstall'), 'none')
  })

  it('fails when a required confirm tool lacks schema or runtime rejection, and passes both return and throw styles', async () => {
    const missingSchema = await testToolSecurity(
      {
        name: 'demo_delete',
        _source: 'dynamic',
        parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        execute: async () => ({ ok: false, error: 'confirmation-required' }),
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(missingSchema.ok, false)

    const missingRuntimeGuard = await testToolSecurity(
      {
        name: 'demo_delete',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async () => ({ ok: true }),
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(missingRuntimeGuard.ok, false)

    const omitsConfirmFails = await testToolSecurity(
      {
        name: 'demo_delete',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async (args) => {
          if (args.confirm === false) throw new Error('confirm required')
          return { ok: true }
        },
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(omitsConfirmFails.ok, false)

    const returnStyle = await testToolSecurity(
      {
        name: 'demo_delete',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async (args) => {
          if (args.confirm !== true) return { ok: false, error: 'confirmation-required', message: 'needs confirm' }
          return { ok: true }
        },
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(returnStyle.ok, true)

    const throwCodeStyle = await testToolSecurity(
      {
        name: 'demo_export',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async (args) => {
          if (args.confirm !== true) {
            const err = new Error('explicit request needed')
            err.code = 'CONFIRMATION_REQUIRED'
            throw err
          }
          return { ok: true }
        },
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(throwCodeStyle.ok, true)
  })

  it('requires boolean confirm or confirmDestructive schema on conditional policy tools', async () => {
    const missingConditional = await testToolSecurity(
      {
        name: 'demo_conditional',
        _source: 'dynamic',
        parameters: { type: 'object', properties: { action: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      },
      { confirmPolicy: 'conditional' },
    )
    assert.equal(missingConditional.ok, false)

    const validConditional = await testToolSecurity(
      {
        name: 'demo_conditional',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { action: { type: 'string' }, confirm: { type: 'boolean' } },
        },
        execute: async () => ({ ok: true }),
      },
      { confirmPolicy: 'conditional' },
    )
    assert.equal(validConditional.ok, true)
  })

  it('accepts JSON-string confirmation refusals and rejects non-confirm JSON strings', async () => {
    const jsonRefusal = await testToolSecurity(
      {
        name: 'demo_json_delete',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async (args) => (
          args.confirm !== true
            ? JSON.stringify({ ok: false, error: 'confirmation-required', message: 'pass confirm: true' })
            : JSON.stringify({ ok: true })
        ),
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(jsonRefusal.ok, true)

    const jsonNonConfirm = await testToolSecurity(
      {
        name: 'demo_json_forbidden',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async () => JSON.stringify({ ok: false, error: 'permission-denied', message: 'blocked' }),
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(jsonNonConfirm.ok, false)

    const jsonOk = await testToolSecurity(
      {
        name: 'demo_json_ok',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async () => JSON.stringify({ ok: true }),
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(jsonOk.ok, false)

    const jsonMalformed = await testToolSecurity(
      {
        name: 'demo_json_malformed',
        _source: 'dynamic',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
          required: ['id', 'confirm'],
        },
        execute: async () => '{not-json',
      },
      { confirmPolicy: 'required' },
    )
    assert.equal(jsonMalformed.ok, false)
  })

  it('forwards _securitySessionId and options.sessionId to the probe agent context', async () => {
    const seen = []
    const tool = {
      name: 'demo_scoped_delete',
      _source: 'dynamic',
      _securitySessionId: 'scoped-from-tool',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['id', 'confirm'],
      },
      execute: async (_args, execCtx) => {
        seen.push([execCtx?.agent?.id, execCtx?.agent?.session?.id])
        return { ok: false, error: 'confirmation-required' }
      },
    }
    const fromTool = await testToolSecurity(tool, { confirmPolicy: 'required' })
    assert.equal(fromTool.ok, true)
    assert.deepEqual(seen, [
      ['scoped-from-tool', 'scoped-from-tool'],
      ['scoped-from-tool', 'scoped-from-tool'],
    ])

    seen.length = 0
    const fromOption = await testToolSecurity(tool, { confirmPolicy: 'required', sessionId: 'scoped-from-option' })
    assert.equal(fromOption.ok, true)
    assert.deepEqual(seen, [
      ['scoped-from-option', 'scoped-from-option'],
      ['scoped-from-option', 'scoped-from-option'],
    ])
  })
})
