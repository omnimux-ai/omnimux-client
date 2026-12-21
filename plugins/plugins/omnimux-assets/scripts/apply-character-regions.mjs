#!/usr/bin/env node
/**
 * Apply the reviewed static `character-regions.json` map onto an existing
 * `cloud-catalog/` tree (`index.json`, `all/page-*.json`, `character/**\/page-*.json`,
 * and `manifest.json`), leaving every non-character row and shard untouched.
 *
 * Usage (from plugins/plugins/omnimux-assets):
 *   node scripts/apply-character-regions.mjs
 *   node scripts/apply-character-regions.mjs --regions=scripts/character-regions.json --catalog=cloud-catalog
 */
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHARACTER_DIMENSIONS, DIMENSION_OPTIONS, dimensionFacetsOf } from './build-cloud-assets-catalog.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = resolve(SCRIPT_DIR, '..')
const DEFAULT_REGIONS_PATH = join(SCRIPT_DIR, 'character-regions.json')
const DEFAULT_CATALOG_DIR = join(PLUGIN_ROOT, 'cloud-catalog')

const ALLOWED_REGIONS = new Set(DIMENSION_OPTIONS.region)
const DIMENSION_IDS = CHARACTER_DIMENSIONS.map((row) => row.id)

/** @param {Record<string, string>} rawDims @param {string} [region] */
function orderedDims(rawDims, region) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const id of DIMENSION_IDS) {
    if (id === 'region') {
      if (region) out.region = region
      continue
    }
    const value = rawDims[id]
    if (typeof value === 'string' && value !== '') out[id] = value
  }
  return out
}

/** @param {string} dir @param {string[]} [out] */
function collectPageFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) collectPageFiles(abs, out)
    else if (entry.isFile() && /^page-\d+\.json$/.test(entry.name)) out.push(abs)
  }
  return out.sort()
}

function writeJsonAtomic(filePath, data) {
  const payload = `${JSON.stringify(data)}\n`
  const tmp = `${filePath}.${process.pid}.tmp`
  writeFileSync(tmp, payload, 'utf8')
  renameSync(tmp, filePath)
}

/**
 * @param {{ regionsPath?: string, catalogDir?: string, dryRun?: boolean }} [options]
 */
export function applyCharacterRegions(options = {}) {
  const regionsPath = resolve(options.regionsPath ?? DEFAULT_REGIONS_PATH)
  const catalogDir = resolve(options.catalogDir ?? DEFAULT_CATALOG_DIR)
  const dryRun = options.dryRun === true

  const regions = JSON.parse(readFileSync(regionsPath, 'utf8'))
  if (!regions || typeof regions !== 'object' || Array.isArray(regions)) {
    throw new Error(`character regions map must be a JSON object: ${regionsPath}`)
  }

  for (const [id, region] of Object.entries(regions)) {
    if (typeof region !== 'string' || !ALLOWED_REGIONS.has(region)) {
      throw new Error(`invalid region value for ${id}: ${String(region)}`)
    }
  }

  const indexPath = join(catalogDir, 'index.json')
  const manifestPath = join(catalogDir, 'manifest.json')
  const indexRows = JSON.parse(readFileSync(indexPath, 'utf8'))
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

  const characterRows = indexRows.filter((row) => row.category === 'character')
  const digitalHumanIds = new Set(
    characterRows.filter((row) => row.meta?.dims?.type === 'digital-human').map((row) => row.id),
  )

  for (const id of digitalHumanIds) {
    if (!Object.hasOwn(regions, id)) {
      throw new Error(`missing region annotation for digital-human row: ${id}`)
    }
  }
  for (const id of Object.keys(regions)) {
    if (!digitalHumanIds.has(id)) {
      throw new Error(`region map contains unknown or non-digital-human id: ${id}`)
    }
  }

  let updatedIndexRows = 0
  for (const row of indexRows) {
    if (row.category !== 'character' || !row.meta?.dims) continue
    const region = Object.hasOwn(regions, row.id) ? regions[row.id] : undefined
    row.meta.dims = orderedDims(row.meta.dims, region)
    if (region) updatedIndexRows += 1
  }

  const characterEntry = manifest.categories.find((entry) => entry.id === 'character')
  if (!characterEntry) {
    throw new Error(`manifest is missing character category: ${manifestPath}`)
  }
  const facets = dimensionFacetsOf(characterRows)
  const regionFacet = facets.find((entry) => entry.id === 'region')
  if (!regionFacet || regionFacet.options.length !== ALLOWED_REGIONS.size) {
    throw new Error('region facet must contain all 5 configured options with non-zero counts')
  }
  characterEntry.dimensions = facets

  const pageFiles = [
    ...collectPageFiles(join(catalogDir, 'all')),
    ...collectPageFiles(join(catalogDir, 'character')),
  ]

  let updatedPages = 0
  let updatedPageRows = 0
  const pageUpdates = []
  for (const file of pageFiles) {
    const page = JSON.parse(readFileSync(file, 'utf8'))
    if (!page || !Array.isArray(page.items)) continue
    let changed = false
    for (const row of page.items) {
      if (row.category !== 'character' || !row.meta?.dims) continue
      const region = Object.hasOwn(regions, row.id) ? regions[row.id] : undefined
      const nextDims = orderedDims(row.meta.dims, region)
      if (JSON.stringify(row.meta.dims) !== JSON.stringify(nextDims)) {
        row.meta.dims = nextDims
        changed = true
        if (region) updatedPageRows += 1
      }
    }
    if (changed) {
      pageUpdates.push({ file, page })
      updatedPages += 1
    }
  }

  if (!dryRun) {
    writeJsonAtomic(manifestPath, manifest)
    writeJsonAtomic(indexPath, indexRows)
    for (const { file, page } of pageUpdates) writeJsonAtomic(file, page)
  }

  return {
    totalCharacters: characterRows.length,
    annotatedDigitalHumans: updatedIndexRows,
    updatedPages,
    updatedPageRows,
    regionOptions: regionFacet.options,
    dryRun,
  }
}

function parseCliArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const out = {}
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue
    const eq = arg.indexOf('=')
    if (eq === -1) out[arg.slice(2)] = true
    else out[arg.slice(2, eq)] = arg.slice(eq + 1)
  }
  return out
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2))
  const result = applyCharacterRegions({
    regionsPath: typeof args.regions === 'string' ? args.regions : undefined,
    catalogDir: typeof args.catalog === 'string' ? args.catalog : undefined,
    dryRun: args['dry-run'] === true,
  })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}
