import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { en, zh } from '../locales.js'

const here = dirname(fileURLToPath(import.meta.url))

describe('workflow library local-tab placeholder', () => {
  it('exposes localTab copy in both dictionaries', () => {
    assert.equal(zh['projects.localTab'], '本地项目')
    assert.equal(en['projects.localTab'], 'Local Projects')
  })

  it('ProjectLibraryPage mounts a pressed 本地项目 FilterBar tab', () => {
    const source = readFileSync(join(here, 'ProjectLibraryPage.jsx'), 'utf8')
    assert.match(source, /projects\.localTab/)
    assert.match(source, /resolveInitialTabId\(WORKFLOW_LIBRARY_TAB_ORDER_STORAGE_KEY,\s*WORKFLOW_LIBRARY_TAB_IDS,\s*'local'\)/)
    assert.match(source, /<FilterBar[\s\S]*?omnimux-workflow-library-filter/)
    assert.match(source, /<Tabs[\s\S]*?variant="underline"[\s\S]*?reorderable[\s\S]*?orderStorageKey=\{WORKFLOW_LIBRARY_TAB_ORDER_STORAGE_KEY\}/)
  })

  it('mounts disabled 共创项目（即将上线） tab', () => {
    const source = readFileSync(join(here, 'ProjectLibraryPage.jsx'), 'utf8')
    assert.doesNotMatch(source, /id:\s*'featured'/)
    assert.doesNotMatch(source, /共创项目（即将上线）/)
  })
})
