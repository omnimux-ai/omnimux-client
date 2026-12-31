import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPrivacyToggle } from './privacy-toggle.js'

test('envDisabled hard-locks cloud reporting off even when preference enables it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-privacy-env-'))
  try {
    const prefFile = join(dir, 'desktop-preferences-extra.json')
    await writeFile(prefFile, JSON.stringify({ usageAnalytics: true }))
    let disabledCalls = 0
    const toggle = createPrivacyToggle({ prefFile, envDisabled: true, onDisabled: () => { disabledCalls += 1 } })
    await toggle.refresh()
    assert.equal(toggle.isCloudEnabled(), false)
    assert.equal(disabledCalls, 0)
    toggle.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('flipping usageAnalytics from true to false disables cloud reporting and triggers onDisabled once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-privacy-flip-'))
  try {
    const prefFile = join(dir, 'desktop-preferences-extra.json')
    await writeFile(prefFile, JSON.stringify({ usageAnalytics: true }))
    let disabledCalls = 0
    const toggle = createPrivacyToggle({
      prefFile,
      onDisabled: () => { disabledCalls += 1 },
      log: { warn: () => {} },
    })
    await toggle.refresh()
    assert.equal(toggle.isCloudEnabled(), true)

    await writeFile(prefFile, JSON.stringify({ usageAnalytics: false }))
    await toggle.refresh()
    assert.equal(toggle.isCloudEnabled(), false)
    assert.equal(disabledCalls, 1)

    await toggle.refresh()
    assert.equal(disabledCalls, 1)

    await writeFile(prefFile, JSON.stringify({ usageAnalytics: true }))
    await toggle.refresh()
    assert.equal(toggle.isCloudEnabled(), true)
    toggle.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('missing preference file defaults to enabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-privacy-missing-'))
  try {
    const toggle = createPrivacyToggle({ prefFile: join(dir, 'nonexistent.json') })
    await toggle.refresh()
    assert.equal(toggle.isCloudEnabled(), true)
    toggle.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('remains disabled until initial async preference read completes (no startup race)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-privacy-race-'))
  try {
    const prefFile = join(dir, 'desktop-preferences-extra.json')
    await writeFile(prefFile, JSON.stringify({ usageAnalytics: false }))
    const toggle = createPrivacyToggle({ prefFile })
    assert.equal(toggle.isReady(), false)
    assert.equal(toggle.isCloudEnabled(), false)
    const enabled = await toggle.ready
    assert.equal(toggle.isReady(), true)
    assert.equal(enabled, false)
    assert.equal(toggle.isCloudEnabled(), false)
    toggle.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
