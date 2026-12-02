import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  OMNIMUX_PLUGIN_CATEGORIES,
  OMNIMUX_PLUGINS_CATALOG,
  PREVIEW_PLUGINS_CATALOG,
} from '../builtin-plugins-catalog.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')

const PHANTOM_PLUGIN_IDS = [
  'omnimux-studio',
  'omnimux-video-preview',
  'omnimux-intercept',
  'omnimux-device',
  'omnimux-apps',
]

test('OMNIMUX_PLUGINS_CATALOG matches app/config/plugin-tiers.json 1:1 with zero phantom or retired plugins', () => {
  const tiersDoc = JSON.parse(readFileSync(join(repoRoot, 'app/config/plugin-tiers.json'), 'utf8')) as {
    tiers: {
      infrastructure: string[]
      preview: string[]
      beta: string[]
      alpha: string[]
      retired: string[]
    }
  }
  const { infrastructure, preview, beta, alpha, retired } = tiersDoc.tiers
  const expectedByTier = new Map<string, 'preview' | 'beta' | 'alpha'>()
  for (const id of preview) expectedByTier.set(id, 'preview')
  for (const id of beta) expectedByTier.set(id, 'beta')
  for (const id of alpha) expectedByTier.set(id, 'alpha')

  const actualIds = OMNIMUX_PLUGINS_CATALOG.map((item) => item.id)
  assert.equal(new Set(actualIds).size, actualIds.length, 'catalog must not contain duplicate IDs')
  assert.deepEqual([...actualIds].sort(), [...expectedByTier.keys()].sort(), 'catalog IDs must equal preview+beta+alpha')

  for (const item of OMNIMUX_PLUGINS_CATALOG) {
    assert.equal(item.tier, expectedByTier.get(item.id), `${item.id} tier must match plugin-tiers.json`)
    assert.equal(existsSync(join(repoRoot, 'plugins/plugins', item.id, 'package.json')), true, `${item.id} must exist in repo`)
    assert.equal(item.titleZh.includes('·'), false, `${item.id} titleZh must not contain middot`)
    assert.equal(item.titleEn.includes('·'), false, `${item.id} titleEn must not contain middot`)
    assert.equal(item.descZh.includes('·'), false, `${item.id} descZh must not contain middot`)
    assert.equal(item.descEn.includes('·'), false, `${item.id} descEn must not contain middot`)
    assert.ok(OMNIMUX_PLUGIN_CATEGORIES.some((cat) => cat.id === item.categoryId), `${item.id} categoryId must exist`)
  }

  for (const phantom of PHANTOM_PLUGIN_IDS) {
    assert.equal(actualIds.includes(phantom), false, `phantom plugin ${phantom} must not exist in catalog`)
  }
  for (const hiddenGroup of [...infrastructure, ...retired]) {
    assert.equal(actualIds.includes(hiddenGroup), false, `non-product/retired entry ${hiddenGroup} must stay out of catalog`)
  }

  assert.deepEqual(
    PREVIEW_PLUGINS_CATALOG.map((item) => item.id).sort(),
    [...preview].sort(),
    'PREVIEW_PLUGINS_CATALOG must match preview tier',
  )

  const columnSrc = readFileSync(join(repoRoot, 'plugins/plugins/omnimux-market/src/client/plugins-column.js'), 'utf8')
  for (const item of OMNIMUX_PLUGINS_CATALOG) {
    assert.ok(columnSrc.includes(`case "${item.iconKey}":`), `plugins-column.js must render icon case "${item.iconKey}"`)
  }
  for (const removedIcon of ['studio', 'video-preview', 'intercept', 'device', 'apps']) {
    assert.equal(columnSrc.includes(`case "${removedIcon}":`), false, `unused icon case "${removedIcon}" must be removed`)
  }
})
