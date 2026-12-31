import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ANALYTICS_TAB_ID, inject, name } from './index.js'

test('client keeps the legacy tab ID and tracks stage changes without mounting a sidebar or overlay', () => {
  assert.equal(name, 'omnimux-analytics')
  assert.equal(ANALYTICS_TAB_ID, 'omnimux-analytics:library')
  assert.deepEqual(inject, [])
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  assert.match(source, /installStageTracker\(\{\s*target:\s*window\s*\}\)/)
  assert.match(source, /installWorkbenchTabTracker\(\{\s*target:\s*window\s*\}\)/)
  assert.doesNotMatch(source, /locale\.register\s*\(/)
  assert.doesNotMatch(source, /mountSidebarEntry\s*\(/)
  assert.doesNotMatch(source, /registerAnalyticsTab\s*\(/)
  assert.doesNotMatch(source, /slots\.inject\('shell\.overlay'/)
})
