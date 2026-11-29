import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const patchPath = join(dirname(fileURLToPath(import.meta.url)), '../../cordis.patch.yml')

describe('omnimux session-log-deepseek default policy', () => {
  it('keeps session-log-deepseek mounted with enabled defaulting to false', () => {
    const patches = parse(readFileSync(patchPath, 'utf8'))
    assert.ok(Array.isArray(patches), 'cordis.patch.yml must parse as a YAML sequence')

    const rows = patches.filter(entry => entry && typeof entry === 'object' && entry.id === 'session-log-deepseek')
    assert.ok(rows.length > 0, 'cordis.patch.yml must declare a session-log-deepseek override row')

    const effective = rows.at(-1)
    assert.notEqual(effective.disabled, true, 'session-log-deepseek must stay mounted so the Settings toggle remains accessible')
    assert.deepEqual(effective.config, { enabled: false })
  })
})
