import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStaticRoutes } from './staticRoutes.ts'

test('tryCapabilities caches pre-serialized UTF-8 Buffer with ETag for frozen catalogs and bypasses cache for mutable objects', async () => {
  let catalog = Object.freeze({ fingerprint: 'fp-1', models: [{ id: 'm1' }] })
  const routes = createStaticRoutes({
    pluginRoot: '/tmp',
    gateway: { capabilities: async () => catalog },
  })

  const first = await routes.tryCapabilities('GET', '/omnimux-workflow/api/capabilities', { method: 'GET', url: '/omnimux-workflow/api/capabilities' })
  assert.ok(first && 'rawJson' in first)
  assert.equal(first.status, 200)
  assert.equal(first.cacheControl, 'private, no-store')
  assert.deepEqual(first.body, catalog)
  assert.ok(Buffer.isBuffer(first.rawJson))
  assert.ok(first.etag?.startsWith('"'))
  assert.deepEqual(JSON.parse(first.rawJson.toString('utf8')), catalog)

  const second = await routes.tryCapabilities('GET', '/omnimux-workflow/api/capabilities', { method: 'GET', url: '/omnimux-workflow/api/capabilities' })
  assert.ok(second && 'rawJson' in second)
  assert.equal(second.rawJson, first.rawJson)
  assert.equal(second.etag, first.etag)

  catalog = Object.freeze({ fingerprint: 'fp-2', models: [{ id: 'm2' }] })
  const third = await routes.tryCapabilities('GET', '/omnimux-workflow/api/capabilities', { method: 'GET', url: '/omnimux-workflow/api/capabilities' })
  assert.ok(third && 'rawJson' in third)
  assert.notEqual(third.etag, first.etag)
  assert.deepEqual(JSON.parse(third.rawJson.toString('utf8')), catalog)

  const mutable = { fingerprint: 'fp-3', models: [{ id: 'm3' }] }
  catalog = mutable
  const m1 = await routes.tryCapabilities('GET', '/omnimux-workflow/api/capabilities', { method: 'GET', url: '/omnimux-workflow/api/capabilities' })
  mutable.models[0].id = 'm3-mutated'
  const m2 = await routes.tryCapabilities('GET', '/omnimux-workflow/api/capabilities', { method: 'GET', url: '/omnimux-workflow/api/capabilities' })
  assert.ok(m1 && 'rawJson' in m1 && m2 && 'rawJson' in m2)
  assert.notEqual(m1.etag, m2.etag)
})
