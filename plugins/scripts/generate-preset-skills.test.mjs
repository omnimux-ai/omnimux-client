import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import {
  CATALOG_PATH,
  OMNI_SKILLS_PATH,
  PRESET_SKILLS_PATH,
  SHELF_PATH,
  buildPresetOutputs,
  serializeJson,
} from './generate-preset-skills.mjs'

const tempDirs = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('generate-preset-skills: repo outputs stay byte-exact with preset-shelf.json and expose 38 aligned skills', () => {
  const shelf = JSON.parse(readFileSync(SHELF_PATH, 'utf8'))
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
  const presetMap = JSON.parse(readFileSync(PRESET_SKILLS_PATH, 'utf8'))
  const actualOmni = readFileSync(OMNI_SKILLS_PATH, 'utf8')
  const actualPresetMap = readFileSync(PRESET_SKILLS_PATH, 'utf8')

  const { omniDoc, presetMap: expectedMap } = buildPresetOutputs(shelf, catalog, presetMap)
  assert.equal(actualOmni, serializeJson(omniDoc), 'presets/omni-agent/skills.json must match generated output')
  assert.equal(actualPresetMap, serializeJson(expectedMap), 'catalog/preset-skills.json must match generated output')

  assert.equal(omniDoc.skills.length, 38)
  const omniSlugs = omniDoc.skills.map((s) => s.slug)
  const mapOmniSlugs = expectedMap['omni-agent'].skills.map((s) => s.slug)
  const mapTkSlugs = expectedMap['tiktok-agent'].skills.map((s) => s.slug)
  assert.deepEqual(mapOmniSlugs, omniSlugs)
  assert.deepEqual(mapTkSlugs, omniSlugs)

  for (const slug of ['app-social-video', 'ugc-ad-replicate', 'viral-slideshow-replicate', 'short-drama-selling', 'clip-craft']) {
    assert.ok(omniSlugs.includes(slug), `${slug} must be present in generated preset skills`)
  }
  for (const item of [...omniDoc.skills, ...expectedMap['omni-agent'].skills, ...expectedMap['tiktok-agent'].skills]) {
    assert.equal(Object.hasOwn(item, 'installed'), false, `${item.slug} must not hardcode static installed`)
  }
})

test('generate-preset-skills: fails closed on duplicate slugs, missing SKILL.md, and static installed fields', () => {
  const root = mkdtempSync(join(tmpdir(), 'omx-preset-gen-'))
  tempDirs.push(root)
  const skillFile = join(root, 'plugins/omnimux-market/catalog/skills/demo-skill/SKILL.md')
  mkdirSync(join(root, 'plugins/omnimux-market/catalog/skills/demo-skill'), { recursive: true })
  writeFileSync(skillFile, '---\nname: demo-skill\ndescription: demo\n---\n\nbody\n')

  const baseShelf = {
    presetId: 'omni-agent',
    name: 'OmniMux',
    description: 'desc',
    categories: [{ id: '创作视频', name: '创作视频' }],
    entries: [{ slug: 'demo-skill', category: '创作视频', aliases: [] }],
  }
  const baseCatalog = {
    items: [{
      id: 'sk-omx-demo',
      kind: 'skill',
      skill: 'demo-skill',
      titleZh: '示例技能',
      titleEn: 'Demo Skill',
      summaryZh: '示例描述',
      cover: 'catalog/covers/skills/skill-card-1.webp',
      coverIndex: 1,
      downloads: 10,
    }],
  }
  const existingMap = {
    'omni-agent': { presetId: 'omni-agent', name: 'OmniMux', description: 'd', categories: [], skills: [] },
    'tiktok-agent': { presetId: 'tiktok-agent', name: 'TK', description: 'd', categories: [], skills: [] },
    'drama-agent': { presetId: 'drama-agent', name: 'Drama', description: 'keep', categories: [], skills: [{ slug: 'keep-me' }] },
  }

  const ok = buildPresetOutputs(baseShelf, baseCatalog, existingMap, { pluginsRoot: root })
  assert.deepEqual(ok.presetMap['drama-agent'], existingMap['drama-agent'], 'unrelated preset keys must stay untouched')

  assert.throws(
    () => buildPresetOutputs({ ...baseShelf, entries: [...baseShelf.entries, ...baseShelf.entries] }, baseCatalog, existingMap, { pluginsRoot: root }),
    /duplicate slug/i,
  )
  assert.throws(
    () => buildPresetOutputs({ ...baseShelf, entries: [{ slug: 'ghost-skill', category: '创作视频', aliases: [] }] }, baseCatalog, existingMap, { pluginsRoot: root }),
    /real SKILL\.md/i,
  )
  assert.throws(
    () => buildPresetOutputs({ ...baseShelf, entries: [{ slug: 'demo-skill', category: '创作视频', aliases: [], installed: true }] }, baseCatalog, existingMap, { pluginsRoot: root }),
    /must not hardcode installed/i,
  )
})
