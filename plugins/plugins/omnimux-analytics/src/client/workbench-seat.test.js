import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ANALYTICS_TAB_ID, inject, name } from './index.js'
import { en, zh } from './locales.js'

test('client keeps the legacy tab ID and tracks stage changes without mounting a sidebar or overlay', () => {
  assert.equal(name, 'omnimux-analytics')
  assert.equal(ANALYTICS_TAB_ID, 'omnimux-analytics:library')
  assert.deepEqual(inject, ['slots', 'locale'])
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  assert.match(source, /locale\.register\(NS, \{ zh, en \}\)/)
  assert.match(source, /installStageTracker\(\{\s*target:\s*window\s*\}\)/)
  assert.doesNotMatch(source, /mountSidebarEntry\s*\(/)
  assert.doesNotMatch(source, /registerAnalyticsTab\s*\(/)
  assert.doesNotMatch(source, /slots\.inject\('shell\.overlay'/)
})

test('registered analytics dictionaries keep titles, labels and both languages aligned', () => {
  assert.equal(zh.title, '数据分析')
  assert.equal(en.title, 'Analytics')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  const labels = ['title', 'sync.now', 'kpi.er', 'charts.heatmap', 'table.postsTitle', 'empty.no_accounts.action']
  for (const dict of [zh, en]) {
    assert.doesNotMatch(dict['empty.fetch_failed.description'], /后端路由/)
    const entries = new Map(Object.entries(dict))
    for (const key of labels) assert.ok(entries.get(key), `missing ${key}`)
    for (const value of entries.values()) assert.doesNotMatch(value, /·/)
  }
})
