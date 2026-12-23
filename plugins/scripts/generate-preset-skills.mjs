#!/usr/bin/env node
/**
 * Generate or verify `omni-agent` / `tiktok-agent` preset skill manifests from
 * the single shelf declaration `presets/omni-agent/preset-shelf.json` plus
 * `plugins/omnimux-market/catalog/index.json`.
 *
 * Usage:
 *   node scripts/generate-preset-skills.mjs          # write generated JSON files
 *   node scripts/generate-preset-skills.mjs --check  # verify byte-exact parity (CI gate)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const SHELF_PATH = join(ROOT, 'presets/omni-agent/preset-shelf.json')
export const CATALOG_PATH = join(ROOT, 'plugins/omnimux-market/catalog/index.json')
export const OMNI_SKILLS_PATH = join(ROOT, 'presets/omni-agent/skills.json')
export const PRESET_SKILLS_PATH = join(ROOT, 'plugins/omnimux-market/catalog/preset-skills.json')

function sortObjectKeys(obj) {
  const out = {}
  for (const key of Object.keys(obj).sort()) {
    out[key] = obj[key]
  }
  return out
}

function resolveRealSkillMd(slug, pluginsRoot = ROOT) {
  const directCandidates = [
    join(pluginsRoot, 'plugins/omnimux-market/catalog/skills', slug, 'SKILL.md'),
    join(pluginsRoot, 'plugins/omnimux-market/skills', slug, 'SKILL.md'),
  ]
  for (const candidate of directCandidates) {
    if (existsSync(candidate)) return candidate
  }
  const pluginsDir = join(pluginsRoot, 'plugins')
  if (existsSync(pluginsDir)) {
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'omnimux-market') continue
      const candidate = join(pluginsDir, entry.name, 'skills', slug, 'SKILL.md')
      if (existsSync(candidate)) return candidate
    }
  }
  return ''
}

function pickString(...values) {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function resolveCoverAsset(cover) {
  if (typeof cover === 'string') return cover
  if (cover && typeof cover === 'object' && typeof cover.asset === 'string') return cover.asset
  return ''
}

/**
 * Pure builder: validates invariants and returns both generated documents.
 * @param {object} shelf
 * @param {object} catalog
 * @param {object} existingPresetMap
 * @param {{ pluginsRoot?: string, skillMdResolver?: (slug: string) => string }} [options]
 */
export function buildPresetOutputs(shelf, catalog, existingPresetMap, options = {}) {
  const pluginsRoot = options.pluginsRoot || ROOT
  const resolveSkillMd = options.skillMdResolver || ((slug) => resolveRealSkillMd(slug, pluginsRoot))

  if (!shelf || typeof shelf !== 'object' || !Array.isArray(shelf.entries) || shelf.entries.length === 0) {
    throw new Error('preset-skills: preset-shelf.json must declare a non-empty entries array')
  }
  if (!Array.isArray(shelf.categories) || shelf.categories.length === 0) {
    throw new Error('preset-skills: preset-shelf.json must declare non-empty categories')
  }
  const categoryIds = new Set(shelf.categories.map((c) => String(c?.id || '').trim()).filter(Boolean))
  const catalogBySlug = new Map(
    (Array.isArray(catalog?.items) ? catalog.items : [])
      .filter((item) => item && item.kind === 'skill' && item.skill)
      .map((item) => [String(item.skill).trim(), item]),
  )

  const seenSlugs = new Set()
  const omniSkills = []
  const marketSkills = []

  for (const entry of shelf.entries) {
    if (!entry || typeof entry !== 'object') {
      throw new Error('preset-skills: entry must be an object')
    }
    if (Object.hasOwn(entry, 'installed') || (entry.override && Object.hasOwn(entry.override, 'installed')) || (entry.fallbackMeta && Object.hasOwn(entry.fallbackMeta, 'installed'))) {
      throw new Error(`preset-skills: entry "${String(entry.slug || '')}" must not hardcode installed`)
    }
    const slug = String(entry.slug || '').trim()
    if (!slug) throw new Error('preset-skills: entry missing slug')
    if (seenSlugs.has(slug)) {
      throw new Error(`preset-skills: duplicate slug "${slug}" in preset-shelf.json`)
    }
    seenSlugs.add(slug)

    const category = String(entry.category || '').trim()
    if (!categoryIds.has(category)) {
      throw new Error(`preset-skills: slug "${slug}" references undeclared category "${category}"`)
    }

    const skillMd = resolveSkillMd(slug)
    if (!skillMd) {
      throw new Error(`preset-skills: slug "${slug}" does not resolve to a real SKILL.md`)
    }
    const skillBody = readFileSync(skillMd, 'utf8').trim()
    if (!skillBody) {
      throw new Error(`preset-skills: SKILL.md for "${slug}" is empty`)
    }

    const cat = catalogBySlug.get(slug)
    const fb = entry.fallbackMeta || {}
    const ov = entry.override || {}
    if (!cat && !entry.fallbackMeta) {
      throw new Error(`preset-skills: slug "${slug}" is missing from catalog/index.json and lacks fallbackMeta`)
    }

    const id = pickString(ov.id, cat?.id, fb.id)
    const titleZh = pickString(ov.titleZh, cat?.titleZh, cat?.title, fb.titleZh, fb.title, slug)
    const titleEn = pickString(ov.titleEn, cat?.titleEn, fb.titleEn, titleZh)
    const name = pickString(ov.name, fb.name, titleZh)
    const title = pickString(ov.title, fb.title, titleZh)
    const description = pickString(ov.description, cat?.summaryZh, cat?.summary, fb.description, fb.summary)
    const summary = pickString(ov.summary, ov.description, cat?.summaryZh, cat?.summary, fb.summary, fb.description)
    const cover = pickString(ov.cover, resolveCoverAsset(cat?.cover), fb.cover)
    const coverIndex = typeof ov.coverIndex === 'number'
      ? ov.coverIndex
      : (typeof cat?.coverIndex === 'number' ? cat.coverIndex : (typeof fb.coverIndex === 'number' ? fb.coverIndex : 0))
    const downloads = typeof ov.downloads === 'number'
      ? ov.downloads
      : (typeof fb.downloads === 'number' ? fb.downloads : (typeof cat?.downloads === 'number' ? cat.downloads : 0))
    const isHot = typeof ov.isHot === 'boolean' ? ov.isHot : Boolean(fb.isHot ?? cat?.isHot)
    const isNew = typeof ov.isNew === 'boolean' ? ov.isNew : Boolean(fb.isNew ?? cat?.isNew)
    const aliases = Array.isArray(entry.aliases) ? entry.aliases.map((a) => String(a)) : []

    if (!id || !description || !cover) {
      throw new Error(`preset-skills: slug "${slug}" is missing required metadata (id/description/cover)`)
    }

    omniSkills.push({
      id,
      slug,
      skill: slug,
      name,
      title,
      titleZh,
      titleEn,
      category,
      description,
      summary,
      aliases,
    })

    marketSkills.push(sortObjectKeys({
      aliases,
      category,
      cover,
      coverIndex,
      description,
      downloads,
      id,
      isHot,
      isNew,
      name,
      skill: slug,
      slug,
      summary,
      title,
      titleEn,
      titleZh,
    }))
  }

  const omniDoc = {
    presetId: String(shelf.presetId || 'omni-agent'),
    name: String(shelf.name || 'OmniMux'),
    description: String(shelf.description || ''),
    categories: shelf.categories,
    skills: omniSkills,
  }

  const nextPresetMap = {}
  const targets = shelf.targets || {
    'omni-agent': { presetId: 'omni-agent', name: omniDoc.name, description: omniDoc.description },
    'tiktok-agent': { presetId: 'tiktok-agent', name: 'TikTok 运营操盘手', description: omniDoc.description },
  }
  for (const [key, value] of Object.entries(existingPresetMap || {})) {
    if (key === 'omni-agent' || key === 'tiktok-agent') {
      const targetMeta = targets[key] || {}
      nextPresetMap[key] = {
        presetId: String(targetMeta.presetId || key),
        name: String(targetMeta.name || value?.name || key),
        description: String(targetMeta.description || value?.description || ''),
        categories: shelf.categories,
        skills: marketSkills,
      }
    } else {
      nextPresetMap[key] = value
    }
  }
  for (const key of ['omni-agent', 'tiktok-agent']) {
    if (!Object.hasOwn(nextPresetMap, key)) {
      const targetMeta = targets[key] || {}
      nextPresetMap[key] = {
        presetId: String(targetMeta.presetId || key),
        name: String(targetMeta.name || key),
        description: String(targetMeta.description || ''),
        categories: shelf.categories,
        skills: marketSkills,
      }
    }
  }

  return { omniDoc, presetMap: nextPresetMap }
}

export function serializeJson(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`
}

function main() {
  const check = process.argv.includes('--check')
  const shelf = JSON.parse(readFileSync(SHELF_PATH, 'utf8'))
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
  const existingPresetMap = JSON.parse(readFileSync(PRESET_SKILLS_PATH, 'utf8'))
  const { omniDoc, presetMap } = buildPresetOutputs(shelf, catalog, existingPresetMap)
  const expectedOmni = serializeJson(omniDoc)
  const expectedPresetMap = serializeJson(presetMap)

  if (check) {
    const mismatches = []
    const actualOmni = existsSync(OMNI_SKILLS_PATH) ? readFileSync(OMNI_SKILLS_PATH, 'utf8') : ''
    const actualPresetMap = existsSync(PRESET_SKILLS_PATH) ? readFileSync(PRESET_SKILLS_PATH, 'utf8') : ''
    if (actualOmni !== expectedOmni) mismatches.push('presets/omni-agent/skills.json')
    if (actualPresetMap !== expectedPresetMap) mismatches.push('plugins/omnimux-market/catalog/preset-skills.json')
    if (mismatches.length) {
      console.error(`generate-preset-skills --check failed; out of sync: ${mismatches.join(', ')}`)
      console.error('Run: node plugins/scripts/generate-preset-skills.mjs')
      process.exit(1)
    }
    console.log(`generate-preset-skills --check: OK (${omniDoc.skills.length} skills synced across omni-agent & tiktok-agent)`)
    return
  }

  writeFileSync(OMNI_SKILLS_PATH, expectedOmni, 'utf8')
  writeFileSync(PRESET_SKILLS_PATH, expectedPresetMap, 'utf8')
  console.log(`generate-preset-skills: wrote ${omniDoc.skills.length} skills to presets/omni-agent/skills.json and catalog/preset-skills.json`)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main()
}
