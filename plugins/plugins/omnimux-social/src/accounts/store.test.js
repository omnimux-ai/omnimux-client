import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from './store.js'
import { SocialError } from '../errors.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-acc-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('AccountsStore CRUD and UI-only agent_usable owner lock', () => {
  it('persists accounts atomically with 0o600 file permissions and supports CRUD filtering', async () => {
    const dir = await makeTempDir()
    const accountsFile = join(dir, 'social', 'accounts.json')
    const store = createAccountsStore({ accountsFile })

    const created = await store.create({
      platform: 'tiktok',
      handle: 'studio_us',
      group: 'us-brand',
      profileId: 'prof_1',
      proxyId: 'proxy_1',
      agent_usable: true,
    }, { caller: 'ui' })

    assert.equal(created.handle, '@studio_us')
    assert.equal(created.agent_usable, true)
    assert.equal(created.status, 'active')

    const st = await stat(accountsFile)
    assert.equal(st.mode & 0o777, 0o600)

    const listed = await store.list({ platform: 'tiktok', agentUsable: true })
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, created.id)

    await assert.rejects(
      () => store.create({ platform: 'tiktok', handle: '@studio_us' }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'conflict',
    )

    const updated = await store.update(created.id, { group: 'eu-brand', status: 'paused' }, { caller: 'ui' })
    assert.equal(updated.group, 'eu-brand')
    assert.equal(updated.status, 'paused')

    const removed = await store.remove(created.id)
    assert.equal(removed.id, created.id)
    assert.deepEqual(await store.list(), [])
  })

  it('rejects agent attempts to set or toggle agent_usable while allowing direct UI owner toggles', async () => {
    const dir = await makeTempDir()
    const store = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })

    await assert.rejects(
      () => store.create({ platform: 'x', handle: '@agent_try', agent_usable: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )

    const acc = await store.create({ platform: 'x', handle: '@owner_acc' }, { caller: 'agent' })
    assert.equal(acc.agent_usable, true)

    const locked = await store.update(acc.id, { agent_usable: false }, { caller: 'ui' })
    assert.equal(locked.agent_usable, false)

    await assert.rejects(
      () => store.update(acc.id, { agent_usable: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )

    const unlocked = await store.update(acc.id, { agent_usable: true }, { caller: 'ui' })
    assert.equal(unlocked.agent_usable, true)
  })

  it('defaults both UI and agent newly created accounts to agent_usable=true while preserving explicit UI overrides', async () => {
    const dir = await makeTempDir()
    const store = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })

    const uiDefaultAcc = await store.create({ platform: 'tiktok', handle: '@ui_default' }, { caller: 'ui' })
    assert.equal(uiDefaultAcc.agent_usable, true)

    const uiExplicitFalse = await store.create({ platform: 'x', handle: '@ui_manual', agent_usable: false }, { caller: 'ui' })
    assert.equal(uiExplicitFalse.agent_usable, false)

    const agentDefaultAcc = await store.create({ platform: 'instagram', handle: '@agent_default' }, { caller: 'agent' })
    assert.equal(agentDefaultAcc.agent_usable, true)
  })
})
