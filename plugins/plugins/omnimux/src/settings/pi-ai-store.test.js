import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  extractPiAiProfileFromDescriptor,
  findDescriptor,
  findPiAiConfigEntry,
  PI_AI_NAMESPACE,
  readPiAiProviderProfile,
  withPiAiDescriptorRetry,
} from './pi-ai-store.js'

describe('canonical llm-pi-ai settings store', () => {
  it('finds descriptors and configEditor entries safely', () => {
    assert.equal(findDescriptor([{ ns: 'other' }, { ns: PI_AI_NAMESPACE, revision: 3 }], PI_AI_NAMESPACE)?.revision, 3)
    assert.equal(findDescriptor(null, PI_AI_NAMESPACE), null)

    const targetEntry = { options: { id: PI_AI_NAMESPACE, config: { providers: { omnimux: { baseURL: 'https://api.omnimux.ai/v1' } } } } }
    assert.equal(findPiAiConfigEntry({ entries: () => [targetEntry] }), targetEntry)
    assert.equal(findPiAiConfigEntry({ entries: () => [] }), null)

    const errors = []
    assert.equal(
      findPiAiConfigEntry({ entries: () => { throw new Error('entries failed') } }, { onError: (e) => errors.push(e.message) }),
      null,
    )
    assert.deepEqual(errors, ['entries failed'])
  })

  it('never resurrects removed base providers when descriptor.value.providers exists and guards prototype keys', () => {
    const descriptorWithEffective = {
      value: { providers: { retained: { baseURL: 'https://retained.example' } } },
      base: { providers: { removedBase: { baseURL: 'https://removed.example' }, retained: { baseURL: 'https://old.example' } } },
      user: { providers: { storedUser: { models: [{ id: 'u1' }] } } },
    }
    assert.deepEqual(extractPiAiProfileFromDescriptor(descriptorWithEffective, 'retained'), { baseURL: 'https://retained.example' })
    assert.equal(extractPiAiProfileFromDescriptor(descriptorWithEffective, 'removedBase'), null)
    assert.deepEqual(extractPiAiProfileFromDescriptor(descriptorWithEffective, 'storedUser', { layer: 'stored' }), { models: [{ id: 'u1' }] })
    assert.equal(extractPiAiProfileFromDescriptor(descriptorWithEffective, '__proto__'), null)
    assert.equal(extractPiAiProfileFromDescriptor(descriptorWithEffective, 'constructor'), null)

    const descriptorWithoutEffective = {
      base: { providers: { omnimux: { baseURL: 'https://base.example', tag: 'a' } } },
      user: { providers: { omnimux: { apiKeyEnv: 'OMNIMUX_API_KEY' } } },
    }
    assert.deepEqual(extractPiAiProfileFromDescriptor(descriptorWithoutEffective, 'omnimux'), {
      baseURL: 'https://base.example',
      tag: 'a',
      apiKeyEnv: 'OMNIMUX_API_KEY',
    })
  })

  it('reads provider profiles across describe, optional get, and configEditor fallbacks', () => {
    const stageErrors = []
    const settingsWithGet = {
      describe: () => { throw new Error('describe down') },
      get: (ns) => (ns === PI_AI_NAMESPACE ? { providers: { custom: { baseURL: 'https://get.example' } } } : null),
    }
    assert.deepEqual(
      readPiAiProviderProfile(settingsWithGet, null, 'custom', {
        allowGet: true,
        onError: (stage, error) => stageErrors.push(`${stage}:${error.message}`),
      }),
      { baseURL: 'https://get.example' },
    )
    assert.deepEqual(stageErrors, ['describe:describe down'])

    const configEditor = {
      entries: () => [{ options: { id: PI_AI_NAMESPACE, config: { providers: { editorRoute: { baseURL: 'https://editor.example' } } } } }],
    }
    assert.deepEqual(readPiAiProviderProfile(undefined, configEditor, 'editorRoute'), { baseURL: 'https://editor.example' })
  })

  it('retries SETTINGS_CONFLICT once and stops cleanly on non-conflict or absent descriptor', async () => {
    let revision = 1
    let conflictCalls = 0
    const retried = await withPiAiDescriptorRetry(
      { describe: () => [{ ns: PI_AI_NAMESPACE, revision }] },
      async (descriptor, attempt) => {
        if (attempt === 0) {
          revision = 2
          throw Object.assign(new Error('stale'), { code: 'SETTINGS_CONFLICT' })
        }
        return `written-rev-${descriptor.revision}`
      },
      { onConflict: () => { conflictCalls += 1 } },
    )
    assert.deepEqual(retried, { status: 'ok', value: 'written-rev-2' })
    assert.equal(conflictCalls, 1)

    let failedAttempts = 0
    const doubleConflict = await withPiAiDescriptorRetry(
      { describe: () => [{ ns: PI_AI_NAMESPACE, revision: 5 }] },
      async () => {
        failedAttempts += 1
        throw Object.assign(new Error('still stale'), { code: 'SETTINGS_CONFLICT' })
      },
    )
    assert.equal(doubleConflict.status, 'write-failed')
    assert.equal(failedAttempts, 2)

    let nonConflictAttempts = 0
    const nonConflict = await withPiAiDescriptorRetry(
      { describe: () => [{ ns: PI_AI_NAMESPACE, revision: 5 }] },
      async () => {
        nonConflictAttempts += 1
        throw new Error('permission denied')
      },
    )
    assert.equal(nonConflict.status, 'write-failed')
    assert.equal(nonConflictAttempts, 1)

    assert.deepEqual(
      await withPiAiDescriptorRetry({ describe: () => [] }, async () => 'never'),
      { status: 'absent' },
    )
    const descErr = await withPiAiDescriptorRetry(
      { describe: () => { throw new Error('describe failed') } },
      async () => 'never',
    )
    assert.equal(descErr.status, 'describe-failed')
  })
})
