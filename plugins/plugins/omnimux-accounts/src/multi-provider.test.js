import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './index.js'

function setupHost(seamListImpl) {
  const tmp = mkdtempSync(join(tmpdir(), 'accounts-multi-provider-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  const registered = new Map()
  apply({
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
      },
    },
    get(name) {
      if (name !== 'omnimuxAccounts') return undefined
      return { list: seamListImpl }
    },
  })
  const cleanup = () => {
    if (prevHome !== undefined) process.env.DSH_HOME = prevHome
    else delete process.env.DSH_HOME
    rmSync(tmp, { recursive: true, force: true })
  }
  return { registered, cleanup }
}

test('accounts_list merges tiktok_direct + zernio, normalizes aliases, and attaches seat & lane', async () => {
  const { registered, cleanup } = setupHost(async ({ provider }) => {
    if (provider === 'tiktok_direct') {
      return {
        accounts: [
          {
            id: 'tt-1',
            provider: 'tiktok_direct',
            platform: 'tiktok',
            display_name: 'TikTok Main',
            capabilities: { upload_draft: true, publish_direct: true },
            seat: { id: 7, status: 'frozen', can_renew: true, price_credits: 20, expires_at: '2026-12-01T00:00:00Z' },
          },
        ],
      }
    }
    return {
      accounts: [
        {
          id: 'zn-1',
          provider: 'zernio',
          platform: 'twitter',
          display_name: 'X Brand',
        },
        {
          id: 'zn-2',
          provider: 'zernio',
          platform: 'wechat_channels',
          display_name: 'Video Channel',
        },
      ],
    }
  })

  try {
    const listTool = registered.get('accounts_list')
    const all = await listTool.execute({})
    assert.equal(all.count, 3)
    assert.equal(all.provider_errors, undefined)
    assert.deepEqual(all.accounts.map((a) => [a.id, a.provider, a.platform, a.lane]), [
      ['tt-1', 'tiktok_direct', 'tiktok', 'api'],
      ['zn-1', 'zernio', 'x', 'api'],
      ['zn-2', 'zernio', 'wechat-channels', 'api'],
    ])
    assert.equal(all.accounts[0].seat.status, 'frozen')
    assert.equal(all.accounts[0].seat.price_credits, 20)

    const xOnly = await listTool.execute({ platform: 'twitter' })
    assert.equal(xOnly.count, 1)
    assert.equal(xOnly.accounts[0].id, 'zn-1')

    const zOnly = await listTool.execute({ provider: 'zernio' })
    assert.equal(zOnly.count, 2)
    assert.deepEqual(zOnly.accounts.map((a) => a.id), ['zn-1', 'zn-2'])
  } finally {
    cleanup()
  }
})

test('accounts_list preserves healthy provider rows and surfaces partial failures via provider_errors', async () => {
  const { registered, cleanup } = setupHost(async ({ provider }) => {
    if (provider === 'zernio') {
      throw new Error('zernio upstream timeout')
    }
    return {
      accounts: [
        { id: 'tt-ok', provider: 'tiktok_direct', platform: 'tiktok', display_name: 'Healthy TT' },
      ],
    }
  })

  try {
    const listTool = registered.get('accounts_list')
    const partial = await listTool.execute({})
    assert.equal(partial.count, 1)
    assert.equal(partial.accounts[0].id, 'tt-ok')
    assert.deepEqual(partial.provider_errors, [
      { provider: 'zernio', error: 'zernio upstream timeout' },
    ])
  } finally {
    cleanup()
  }
})

test('accounts_list throws when every queried provider fails or rejects invalid provider', async () => {
  const { registered, cleanup } = setupHost(async ({ provider }) => {
    throw new Error(`${provider} unavailable`)
  })

  try {
    const listTool = registered.get('accounts_list')
    await assert.rejects(() => listTool.execute({}), /tiktok_direct unavailable/)
    await assert.rejects(() => listTool.execute({ provider: 'bogus_provider' }), /invalid-provider/)
  } finally {
    cleanup()
  }
})
