import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseGateConfig } from '../gate/config.js'
import { mountOfficial } from './mount.js'

function mountWithRecorder({ isAdmin = true, onRequest = async () => ({ success: true }) } = {}) {
  const registeredTools = new Map()
  const requests = []
  const ctx = {
    tools: {
      register(tool) {
        registeredTools.set(tool.name, tool)
      },
    },
  }
  mountOfficial(ctx, {
    hub: { official: { mount: true }, gate: parseGateConfig(undefined) },
    identity: { require: async () => ({ id: 'u-1', role: isAdmin ? 10 : 1, is_admin: isAdmin }) },
    store: { resolve: async () => 'tok' },
    siteBaseUrl: 'https://omnimux.ai',
    objectParams: (fields) => {
      const required = Object.entries(fields)
        .filter(([, def]) => def && def.required === true)
        .map(([key]) => key)
      return {
        type: 'object',
        properties: fields,
        ...(required.length > 0 ? { required } : {}),
      }
    },
    jsonOut: { type: 'object', render: () => ({ kind: 'text', content: 'ok' }) },
    rethrow: (error) => {
      throw error
    },
    fetcher: async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET' })
      const body = await onRequest({ url: String(url), method: init.method || 'GET' })
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  return { registeredTools, requests }
}

describe('official destructive confirm guards', () => {
  it('omnimux_accounts_disconnect validates provider first, enforces confirm: true before HTTP, and succeeds with confirm: true', async () => {
    const { registeredTools, requests } = mountWithRecorder()
    const tool = registeredTools.get('omnimux_accounts_disconnect')
    assert.ok(tool)
    assert.equal(tool.parameters.properties.confirm.type, 'boolean')
    assert.equal(tool.parameters.properties.confirm.required, true)
    assert.ok(tool.parameters.required.includes('confirm'))

    await assert.rejects(
      () => tool.execute({ id: 'acc_1' }),
      (err) => err.code === 'invalid-provider',
    )
    await assert.rejects(
      () => tool.execute({ id: 'acc_1', provider: 'tiktok_direct' }),
      (err) => err.code === 'confirmation-required',
    )
    await assert.rejects(
      () => tool.execute({ id: 'acc_1', provider: 'tiktok_direct', confirm: false }),
      (err) => err.code === 'confirmation-required',
    )
    assert.equal(requests.length, 0)

    const okRes = await tool.execute({ id: 'acc_1', provider: 'tiktok_direct', confirm: true })
    assert.equal(okRes.success, true)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].method, 'DELETE')
  })

  it('omnimux_inspiration_delete enforces confirm: true before admin/HTTP checks and sends DELETE when confirmed by admin', async () => {
    const nonAdmin = mountWithRecorder({ isAdmin: false })
    const nonAdminTool = nonAdmin.registeredTools.get('omnimux_inspiration_delete')
    assert.ok(nonAdminTool)
    assert.equal(nonAdminTool.parameters.properties.confirm.type, 'boolean')
    assert.equal(nonAdminTool.parameters.properties.confirm.required, true)
    assert.ok(nonAdminTool.parameters.required.includes('confirm'))

    await assert.rejects(
      () => nonAdminTool.execute({ id: 'ins_1' }),
      (err) => err.code === 'confirmation-required',
    )
    await assert.rejects(
      () => nonAdminTool.execute({ id: 'ins_1', confirm: false }),
      (err) => err.code === 'confirmation-required',
    )
    await assert.rejects(
      () => nonAdminTool.execute({ id: 'ins_1', confirm: true }),
      (err) => err.code === 'admin-required',
    )
    assert.equal(nonAdmin.requests.length, 0)

    const admin = mountWithRecorder({ isAdmin: true, onRequest: async () => ({ deleted: true }) })
    const adminTool = admin.registeredTools.get('omnimux_inspiration_delete')
    const okRes = await adminTool.execute({ id: 'ins_1', confirm: true })
    assert.equal(okRes.deleted, true)
    assert.equal(admin.requests.length, 1)
    assert.equal(admin.requests[0].method, 'DELETE')
  })
})
