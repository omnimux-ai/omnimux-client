import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { en, zh } from '../locales.js'
import { parseSocialConnectDetails } from './social-connect-schema.js'

describe('omnimux social connect action card client', () => {
  it('keeps zh and en actionCard.social locale keys symmetrical with zero middots', () => {
    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('actionCard.social.')).sort()
    const enKeys = Object.keys(en).filter((k) => k.startsWith('actionCard.social.')).sort()
    assert.ok(zhKeys.length >= 15)
    assert.deepEqual(zhKeys, enKeys)
    for (const key of zhKeys) {
      assert.equal(zh[key].includes('\u00b7'), false, `zh ${key} contains middot`)
      assert.equal(en[key].includes('\u00b7'), false, `en ${key} contains middot`)
    }
  })

  it('validates details cleanly and rejects non-tiktok platforms for tiktok_direct', () => {
    assert.equal(parseSocialConnectDetails({ provider: 'tiktok_direct', platforms: ['instagram'] }), null)
    assert.equal(parseSocialConnectDetails({ provider: 'bad', platforms: ['tiktok'] }), null)
    const parsed = parseSocialConnectDetails({
      provider: 'zernio',
      platforms: ['tiktok', 'instagram'],
      accounts: [{ id: 'a1', platform: 'tiktok', status: 'active', username: 'aura.us' }],
    })
    assert.equal(parsed.platforms.length, 2)
    assert.equal(parsed.accounts.length, 1)
  })

  it('preserves safe https and matching local avatar URLs while stripping unsafe values', () => {
    const parsed = parseSocialConnectDetails({
      provider: 'zernio',
      platforms: ['tiktok', 'instagram'],
      accounts: [
        { id: 'a1', platform: 'tiktok', status: 'active', username: 'aura.us', avatar_url: 'https://cdn.example.com/a1.jpg' },
        { id: 'a2', platform: 'instagram', status: 'active', avatar_url: '/omnimux/accounts/a2/avatar' },
        { id: 'a3', platform: 'instagram', status: 'active', avatar_url: '/omnimux/accounts/other/avatar' },
        { id: 'a4', platform: 'tiktok', status: 'active', avatar_url: 'javascript:alert(1)' },
      ],
    })
    assert.equal(parsed.accounts[0].avatar_url, 'https://cdn.example.com/a1.jpg')
    assert.equal(parsed.accounts[1].avatar_url, '/omnimux/accounts/a2/avatar')
    assert.equal(parsed.accounts[2].avatar_url, '')
    assert.equal(parsed.accounts[3].avatar_url, '')
  })
})
