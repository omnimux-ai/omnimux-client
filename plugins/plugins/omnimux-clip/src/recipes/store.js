import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { RECIPE_NAME_MAX, validateRecipe } from './schema.js'
import { listClipTemplates } from '../templates/catalog.js'

export const RECIPE_TAG = '复刻配方'
export const RECIPE_FILE_NAME = 'recipe.json'
const LIST_TYPES = ['knowledge', 'custom']
const MAX_LIST = 100
const DESCRIPTION_MAX = 4000

const hasRecipeTag = (asset) => Array.isArray(asset?.tags) && asset.tags.includes(RECIPE_TAG)
const recipeFileOf = (asset) => (asset?.files ?? []).find((file) => file?.id && file.original_name === RECIPE_FILE_NAME)

/** Library failures reach the Agent and HTTP callers as a bounded domain error, never a raw message. */
function libraryFailure(error) {
  if (error instanceof ClipDomainError) return error
  return new ClipDomainError('asset-library-unavailable', `The asset library call failed: ${String(error?.code ?? 'unknown').slice(0, 64)}`)
}

function invalid(errors, warnings = []) {
  return new ClipDomainError('recipe-invalid', `The recipe is invalid: ${errors.slice(0, 5).join('; ')}`, { errors, warnings })
}

function parseRecipe(input) {
  if (typeof input === 'string') {
    try { return JSON.parse(input) } catch { throw invalid(['recipe JSON could not be parsed']) }
  }
  return input
}

/**
 * Recipes are asset-library records: type `knowledge` (or `custom`), tag `复刻配方`,
 * one managed `recipe.json`. Reads and writes go through the narrow `assetLibrary`
 * service only; writes carry the optimistic-lock etag and never force.
 * @param {{ getAssetLibrary?: () => any, getKnownTemplateIds?: () => Promise<Iterable<string>> | Iterable<string> }} deps
 */
export function createRecipeStore({ getAssetLibrary, getKnownTemplateIds } = {}) {
  function library() {
    const lib = getAssetLibrary?.()
    if (!lib || typeof lib.listAssets !== 'function' || typeof lib.readTextFile !== 'function') {
      throw new ClipDomainError('asset-library-unavailable', 'The asset library service is not mounted.')
    }
    return lib
  }

  async function validate(input) {
    const known = getKnownTemplateIds ? await getKnownTemplateIds() : undefined
    return validateRecipe(parseRecipe(input), known ? { knownTemplateIds: known } : {})
  }

  async function load(lib, asset) {
    const file = recipeFileOf(asset)
    if (!file) throw new ClipDomainError('recipe-not-found', 'The asset has no recipe.json.')
    let loaded
    try {
      loaded = await lib.readTextFile(asset.id, file.id)
    } catch (error) {
      throw new ClipDomainError('recipe-invalid', `recipe.json cannot be read: ${error?.code ?? 'unreadable'}`, { errors: [String(error?.code ?? 'unreadable')], warnings: [] })
    }
    let parsed
    try { parsed = JSON.parse(loaded.content) } catch { throw invalid(['recipe.json is not valid JSON']) }
    const checked = await validate(parsed)
    return { file, etag: loaded.etag, parsed, checked }
  }

  function findRecipeAsset(lib, assetId) {
    const asset = typeof assetId === 'string' && assetId ? lib.getAsset(assetId) : null
    if (!asset || !hasRecipeTag(asset) || !LIST_TYPES.includes(asset.type) || !recipeFileOf(asset)) {
      throw new ClipDomainError('recipe-not-found', 'No recipe with this assetId exists in the asset library.')
    }
    return asset
  }

  async function list({ query, limit = 50 } = {}) {
    const lib = library()
    const seen = new Set()
    const rows = []
    for (const type of LIST_TYPES) {
      for (const asset of lib.listAssets({ type, ...(query ? { query } : {}) }) ?? []) {
        if (!asset?.id || seen.has(asset.id) || !hasRecipeTag(asset) || !recipeFileOf(asset)) continue
        seen.add(asset.id)
        rows.push(asset)
      }
    }
    rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    const out = []
    for (const asset of rows.slice(0, Math.min(Math.max(limit, 1), MAX_LIST))) {
      const row = { assetId: asset.id, name: asset.name, updatedAt: asset.updated_at }
      try {
        const { checked, etag } = await load(lib, asset)
        Object.assign(row, { etag, valid: checked.ok })
        if (checked.ok) {
          Object.assign(row, {
            summary: checked.recipe.summary,
            segmentCount: checked.recipe.segments.length,
            durationSec: checked.totalDurationSec,
            aspect: checked.recipe.scope.aspect,
          })
        } else row.errors = checked.errors.slice(0, 5)
      } catch (error) {
        Object.assign(row, { valid: false, errors: [error?.message ?? 'unreadable'] })
      }
      out.push(row)
    }
    return { count: out.length, recipes: out }
  }

  async function get(assetId) {
    const lib = library()
    const asset = findRecipeAsset(lib, assetId)
    const { file, etag, parsed, checked } = await load(lib, asset)
    return {
      assetId: asset.id, fileId: file.id, name: asset.name, etag, updatedAt: asset.updated_at,
      valid: checked.ok, errors: checked.errors, warnings: checked.warnings, recipe: parsed,
    }
  }

  async function save({ recipe: input, assetId, expectedEtag, validateOnly = false }) {
    const checked = await validate(input)
    if (!checked.ok) throw invalid(checked.errors, checked.warnings)
    if (validateOnly) return { validateOnly: true, valid: true, warnings: checked.warnings, durationSec: checked.totalDurationSec }
    const lib = library()
    const content = `${JSON.stringify(checked.recipe, null, 2)}\n`

    if (assetId === undefined) {
      if (typeof lib.saveTypedAsset !== 'function') throw new ClipDomainError('asset-library-unavailable', 'The asset library service is not mounted or cannot save assets.')
      const dir = await mkdtemp(join(tmpdir(), 'clip-recipe-'))
      try {
        const path = join(dir, RECIPE_FILE_NAME)
        await writeFile(path, content, { mode: 0o600 })
        let saved
        try {
          saved = await lib.saveTypedAsset({
            name: checked.recipe.name, type: 'knowledge', tags: [RECIPE_TAG], source: 'clip-recipe',
            description: checked.recipe.summary.slice(0, DESCRIPTION_MAX),
            files: [{ real_path: path, original_name: RECIPE_FILE_NAME }],
          })
        } catch (error) {
          if (error?.code === 'name-conflict') throw new ClipDomainError('recipe-conflict', `A recipe or asset named ${checked.recipe.name} already exists.`, { reason: 'name-conflict' })
          throw libraryFailure(error)
        }
        const asset = recipeFileOf(saved.asset) ? saved.asset : lib.getAsset(saved.asset.id)
        const file = recipeFileOf(asset)
        let loaded
        try { loaded = await lib.readTextFile(asset.id, file.id) } catch (error) { throw libraryFailure(error) }
        return { assetId: asset.id, fileId: file.id, name: asset.name, etag: loaded.etag, created: true, warnings: checked.warnings }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    if (typeof expectedEtag !== 'string' || expectedEtag.trim() === '') {
      throw invalid(['expectedEtag is required when updating a recipe; read it with clip_recipes first'])
    }
    if (typeof lib.writeTextFile !== 'function') throw new ClipDomainError('asset-library-unavailable', 'The asset library service is not mounted or cannot write recipe files.')
    const asset = findRecipeAsset(lib, assetId)
    if (asset.name !== checked.recipe.name) {
      throw invalid([`recipe.name must stay ${asset.name} when updating; save a new recipe to rename`])
    }
    const file = recipeFileOf(asset)
    try {
      const written = await lib.writeTextFile(asset.id, file.id, '', { content, expectedEtag })
      return { assetId: asset.id, fileId: file.id, name: asset.name, etag: written.etag, created: false, warnings: checked.warnings }
    } catch (error) {
      if (error?.code === 'file-conflict') {
        throw new ClipDomainError('recipe-conflict', 'The recipe changed since it was read. Read it again and merge your edit.', { reason: 'etag-mismatch', currentEtag: error.currentEtag })
      }
      throw libraryFailure(error)
    }
  }

  return { list, get, save, validate }
}

export { RECIPE_NAME_MAX }

/** Built-in graphic template ids, used only to warn about unknown templateId values. */
export function builtinTemplateIds() {
  return async () => {
    const catalog = await listClipTemplates({ kind: 'graphic' }, {})
    return catalog.graphicTemplates.map((item) => item.id)
  }
}

export function createDefaultRecipeStore({ getAssetLibrary } = {}) {
  return createRecipeStore({ getAssetLibrary, getKnownTemplateIds: builtinTemplateIds() })
}

// One implementation behind both the Agent tools and the HTTP routes.
export async function runRecipeRead(store, args = {}) {
  const action = args.action ?? 'list'
  if (action === 'list') return store.list({ query: args.query, limit: args.limit })
  if (action === 'get') {
    if (typeof args.assetId !== 'string' || !args.assetId) throw ClipDomainError.invalidJson('get requires assetId.')
    return store.get(args.assetId)
  }
  if (action === 'validate') {
    if (typeof args.recipeJson !== 'string' && !(args.recipe && typeof args.recipe === 'object')) {
      throw ClipDomainError.invalidJson('validate requires recipeJson.')
    }
    const checked = await store.validate(args.recipeJson ?? args.recipe)
    return { valid: checked.ok, errors: checked.errors, warnings: checked.warnings, ...(checked.ok ? { durationSec: checked.totalDurationSec } : {}) }
  }
  throw ClipDomainError.invalidJson('action must be list, get or validate.')
}

export function runRecipeSave(store, args = {}) {
  if (typeof args.recipeJson !== 'string' && !(args.recipe && typeof args.recipe === 'object')) {
    throw ClipDomainError.invalidJson('recipeJson is required.')
  }
  return store.save({
    recipe: args.recipeJson ?? args.recipe,
    assetId: args.assetId,
    expectedEtag: args.expectedEtag,
    validateOnly: args.validateOnly === true,
  })
}
