import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { createMcpBridge } from './mcp-bridge.js'

describe('DSH social MCP registry', () => {
  const prefix = 'mcp__omnimux-social-browser__'

  it('reads the current DSH root on every status request and counts only this server', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { maxLength: 40 }), membership => {
      const definitions = membership.map((mounted, i) => ({
        name: (mounted ? prefix : 'mcp__omnimux-social-browser-other__') + 'fixture_' + i,
      }))
      const tools = { current: definitions, getAll() { return this.current }, definitions: () => [] }
      const bridge = createMcpBridge({ getToolsService: () => tools })
      const expected = definitions.filter((_, i) => membership[i]).map(tool => tool.name)
      const status = bridge.getStatus()
      assert.deepEqual(status.registeredTools, expected)
      assert.equal(status.liveToolsCount, expected.length)
      assert.equal(status.mountedToolsCount, expected.length)
      tools.current = []
      assert.deepEqual(bridge.getStatus().registeredTools, [])
    }), { seed: 845, numRuns: 50 })
  })

  it('preserves older registry readers when getAll is absent', () => {
    const read = () => [prefix + 'a', { name: prefix + 'b' }, 'unrelated']
    for (const tools of [{ definitions: read }, { schemas: read }, { list: read }]) {
      assert.deepEqual(createMcpBridge({ getToolsService: () => tools }).getStatus().registeredTools,
        [prefix + 'a', prefix + 'b'])
    }
  })

  it('distinguishes a missing tool service from a readable empty registry', () => {
    let tools = null
    const bridge = createMcpBridge({ getToolsService: () => tools })
    bridge.handleManagerStatusEvent('omnimux-social-browser', 'connected')
    assert.equal(bridge.getStatus().state, 'unavailable')
    tools = { getAll: () => [] }
    const status = bridge.getStatus()
    assert.equal(status.state, 'connected')
    assert.equal(status.liveToolsCount, 0)
    assert.equal(status.error, null)
  })

  it('exposes a temporarily unavailable root without breaking registration or caching an empty result', () => {
    const tools = { getAll() { throw new Error('Tool registry is loading') } }
    const bridge = createMcpBridge({ getToolsService: () => tools })
    bridge.handleManagerStatusEvent('omnimux-social-browser', { state: 'connected' })
    const unavailable = bridge.getStatus()
    assert.equal(unavailable.state, 'unavailable')
    assert.match(unavailable.error, /registry/i)
    tools.getAll = () => [{ name: prefix + 'restored' }]
    const recovered = bridge.getStatus()
    assert.equal(recovered.state, 'connected')
    assert.equal(recovered.error, null)
    assert.equal(recovered.liveToolsCount, 1)
  })
})
