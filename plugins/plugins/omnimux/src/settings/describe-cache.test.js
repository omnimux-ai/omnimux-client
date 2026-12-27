import assert from 'node:assert/strict'
import test from 'node:test'
import {
  describeSettingsCached,
  invalidateDescribeCache,
  markSettingsEventBacked,
} from './describe-cache.js'

test('distinct proxy wrappers sharing ownerContext hit cache and invalidate together', () => {
  const ownerContext = {}
  let calls = 0
  const makeProxy = () => ({
    ownerContext,
    describe() {
      calls += 1
      return [{ ns: 'omnimux', revision: calls }]
    },
  })

  const first = describeSettingsCached(makeProxy())
  const second = describeSettingsCached(makeProxy())
  assert.equal(calls, 1)
  assert.deepEqual(second, first)

  invalidateDescribeCache(makeProxy())
  const third = describeSettingsCached(makeProxy())
  assert.equal(calls, 2)
  assert.equal(third[0].revision, 2)
})

test('distinct proxy wrappers sharing revisions map hit cache when ownerContext is absent', () => {
  const revisions = new Map()
  let calls = 0
  const makeProxy = () => ({
    revisions,
    describe() {
      calls += 1
      return [{ ns: 'llm-pi-ai', revision: calls }]
    },
  })

  describeSettingsCached(makeProxy())
  describeSettingsCached(makeProxy())
  assert.equal(calls, 1)
  invalidateDescribeCache(makeProxy())
  describeSettingsCached(makeProxy())
  assert.equal(calls, 2)
})

test('markSettingsEventBacked extends TTL and still invalidates immediately', async () => {
  const ownerContext = {}
  let calls = 0
  const service = {
    ownerContext,
    describe() {
      calls += 1
      return [{ ns: 'omnimux', revision: calls }]
    },
  }

  markSettingsEventBacked(service)
  describeSettingsCached(service)
  await new Promise((resolve) => setTimeout(resolve, 600))
  describeSettingsCached(service)
  assert.equal(calls, 1)

  invalidateDescribeCache(service)
  describeSettingsCached(service)
  assert.equal(calls, 2)
})

test('plain mock services without ownerContext isolate cache entries and honor short TTL', () => {
  let callsA = 0
  let callsB = 0
  const a = { describe: () => [{ ns: 'a', revision: ++callsA }] }
  const b = { describe: () => [{ ns: 'b', revision: ++callsB }] }

  assert.equal(describeSettingsCached(a)[0].ns, 'a')
  assert.equal(describeSettingsCached(b)[0].ns, 'b')
  assert.equal(callsA, 1)
  assert.equal(callsB, 1)

  describeSettingsCached(a)
  assert.equal(callsA, 1)
  invalidateDescribeCache(a)
  describeSettingsCached(a)
  assert.equal(callsA, 2)
  assert.equal(callsB, 1)
})
