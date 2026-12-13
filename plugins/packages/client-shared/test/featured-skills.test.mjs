import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import snapshot, { FEATURED_SKILLS_SNAPSHOT } from '../src/skills/featured-skills.js'

test('featured-skills: exports schema-valid snapshot matching featured-skills.json', () => {
  const raw = JSON.parse(readFileSync(new URL('../src/skills/featured-skills.json', import.meta.url), 'utf8'))
  assert.deepEqual(snapshot, raw)
  assert.equal(FEATURED_SKILLS_SNAPSHOT, snapshot)
  assert.equal(snapshot.schema, 'omnimux.session-guide.featured-skills/v1')
  assert.ok(Array.isArray(snapshot.skills) && snapshot.skills.length > 0)
  assert.ok(Array.isArray(snapshot.categories) && snapshot.categories.length === 6)
})
