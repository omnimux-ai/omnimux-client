import assert from 'node:assert/strict'
import test from 'node:test'

test('presets-store: shares one global singleton via Symbol.for across duplicate bundles and isolates sessions', async () => {
  const modA = await import('../src/presets/presets-store.js?dup=a')
  const modB = await import('../src/presets/presets-store.js?dup=b')

  const storeA = modA.getCreativePresetsStore()
  const storeB = modB.getCreativePresetsStore()
  assert.equal(storeA, storeB)

  const sidA = 'session-presets-a'
  const sidB = 'session-presets-b'
  storeA.clearPresets(sidA)
  storeB.clearPresets(sidB)

  let notifications = 0
  const unsub = storeB.subscribe(sidA, () => {
    notifications += 1
  })
  try {
    const hook = { id: 'hook-1', title: 'Hook 1' }
    storeA.setPreset(sidA, 'hook', hook)
    assert.equal(notifications, 1)
    assert.equal(storeB.getSnapshot(sidA).hook, hook)
    assert.equal(storeB.getSnapshot(sidB).hook, null)
    assert.equal(storeB.hasAnyPreset(sidA), true)
    assert.equal(storeB.hasAnyPreset(sidB), false)

    storeB.clearPresets(sidA)
    assert.equal(notifications, 2)
    assert.equal(storeA.hasAnyPreset(sidA), false)
  } finally {
    unsub()
    storeA.clearPresets(sidA)
    storeA.clearPresets(sidB)
  }
})
