import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { requiresOfficialSignIn } from './runtime-mode.js'
import { SETTINGS_DEFAULTS, parseSettingsSection, SettingsConfig } from './schema.js'

describe('runtime mode and fallback schema', () => {
  it('asks for official sign-in only when the action needs the official account', () => {
    const custom = { runtimeMode: 'key', runtimeKeyEndpoint: 'https://example.test/v1', runtimeKeyModel: 'demo', runtimeKeyVerified: true }
    assert.equal(requiresOfficialSignIn(custom, 'generate'), false)
    assert.equal(requiresOfficialSignIn(custom, 'publish'), true)
    assert.equal(requiresOfficialSignIn(custom, 'accounts'), true)
    assert.equal(requiresOfficialSignIn(custom, 'quota'), true)
    assert.equal(requiresOfficialSignIn(custom, 'inspiration'), true)
    // A local agent or custom key never sees the boot-time / unclassified window;
    // only the named account actions open it for them.
    assert.equal(requiresOfficialSignIn(custom, 'something-else'), false)
    assert.equal(requiresOfficialSignIn(custom, undefined), false)
    // Official mode keeps today's rule: everything prompts, unclassified included.
    assert.equal(requiresOfficialSignIn({}, 'generate'), true)
    assert.equal(requiresOfficialSignIn({ runtimeMode: 'official' }, 'something-else'), true)
  })

  it('strictly defines allowOfficialMediaFallback in schema and sanitizes boolean types', () => {
    assert.equal(SETTINGS_DEFAULTS.allowOfficialMediaFallback, false)
    assert.equal(SettingsConfig.dict.allowOfficialMediaFallback.type, 'boolean')
    assert.equal(SettingsConfig.dict.allowOfficialMediaFallback.default, false)

    // 非布尔类型严格归一化为 fallback (false)
    const parsedString = parseSettingsSection({ allowOfficialMediaFallback: 'true' })
    assert.equal(parsedString.allowOfficialMediaFallback, false)
    const parsedNumber = parseSettingsSection({ allowOfficialMediaFallback: 1 })
    assert.equal(parsedNumber.allowOfficialMediaFallback, false)
    const parsedNull = parseSettingsSection({ allowOfficialMediaFallback: null })
    assert.equal(parsedNull.allowOfficialMediaFallback, false)

    // 合法布尔类型正常保留
    const parsedTrue = parseSettingsSection({ allowOfficialMediaFallback: true })
    assert.equal(parsedTrue.allowOfficialMediaFallback, true)
    const parsedFalse = parseSettingsSection({ allowOfficialMediaFallback: false })
    assert.equal(parsedFalse.allowOfficialMediaFallback, false)
  })
})
