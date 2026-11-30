import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { RECIPE_SCHEMA } from '../src/recipes/schema.js'

/** Recipe in the shape real R0 output had (free vocabulary, string beat anchors), with generic text. */
export function sampleRecipe(overrides = {}) {
  const segment = (id, role, durationSec, extra = {}) => ({
    id, role, durationSec,
    beatAnchor: 'none',
    shot: { kind: 'live-action', camera: 'wide, handheld', notes: 'generic note' },
    copy: { template: 'Line about {{topic}}.', maxChars: 64 },
    graphics: [],
    transitionOut: { type: 'cut', durationSec: 0 },
    slots: ['scene', 'topic'],
    ...extra,
  })
  return {
    schema: RECIPE_SCHEMA,
    name: '短剧反转带货',
    summary: 'Hook, setup, reveal, reversal, montage and release card for a 23 second vertical promo.',
    source: { kind: 'inspiration', rights: 'reference-only' },
    scope: { categories: ['apparel'], platforms: ['x'], aspect: '9:16', durationSec: { min: 23.2, max: 23.2 }, language: 'en' },
    audio: { voiceover: 'first-person', music: { bpmHint: 70, beatSync: true }, ducking: { enabled: true, amountDb: 8 } },
    captions: { style: 'word-highlight', maxCharsPerLine: 30 },
    segments: [
      segment('hook', 'hook', 2.77),
      segment('setup', 'setup', 6.96),
      segment('reveal', 'product_reveal', 3.37, { shot: { kind: 'product-in-hand' }, slots: ['scene', 'product_media'] }),
      segment('reversal', 'pattern_interrupt', 1.63, { beatAnchor: 0, copy: { template: 'And here we go.', maxChars: 20 }, slots: ['product_media'] }),
      segment('montage', 'product_montage', 6.74, { beatAnchor: 'drop', copy: { template: '', maxChars: 0 }, slots: ['product_media'] }),
      segment('release', 'cta', 1.73, {
        beatAnchor: 'beat',
        graphics: [{ templateId: 'builtin-title-bold-block', params: { headline: '{{release_line}}', size: 64 } }],
        transitionOut: { type: 'none', durationSec: 0 },
        slots: ['product_media', 'release_line'],
      }),
    ],
    slots: [
      { id: 'scene', kind: 'scene', required: true, from: ['user', 'assets'], constraints: { aspect: '9:16' } },
      { id: 'topic', kind: 'text', required: true, from: ['user'], fallback: 'Use a title card.' },
      { id: 'product_media', kind: 'media', required: true, from: ['products', 'user'] },
      { id: 'release_line', kind: 'text', required: true, from: ['products', 'user'], constraints: { maxChars: 30 } },
    ],
    keep: ['Keep the order of hook, setup, reveal, reversal, montage and release.'],
    checks: [
      { atSec: 0.5, expect: 'Hook is established.' },
      { atSec: 9.73, expect: 'Product is recognisable.' },
      { atSec: 23.19, expect: 'Release line is readable.' },
    ],
    ...overrides,
  }
}

/** In-memory stand-in for the narrow `assetLibrary` service, with the same etag and conflict semantics. */
export function createFakeAssetLibrary() {
  const assets = new Map()
  const contents = new Map()
  let counter = 0
  const etagOf = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
  const view = (asset) => ({ ...asset, files: asset.files.map((file) => ({ ...file })) })
  return {
    calls: { write: [], save: [] },
    getAsset: (id) => (assets.has(id) ? view(assets.get(id)) : null),
    listAssets: ({ type, query } = {}) => [...assets.values()]
      .filter((asset) => (!type || asset.type === type) && (!query || `${asset.name} ${asset.description}`.includes(query)))
      .map(view),
    async readTextFile(assetId, fileId) {
      const content = contents.get(`${assetId}/${fileId}`)
      if (content === undefined) throw Object.assign(new Error('missing'), { code: 'path-not-found' })
      return { content, etag: etagOf(content) }
    },
    async writeTextFile(assetId, fileId, subPath, input) {
      this.calls.write.push({ assetId, fileId, expectedEtag: input.expectedEtag, force: input.force })
      const key = `${assetId}/${fileId}`
      const current = etagOf(contents.get(key))
      if (input.expectedEtag !== current) throw Object.assign(new Error('conflict'), { code: 'file-conflict', currentEtag: current })
      contents.set(key, input.content)
      assets.get(assetId).updated_at = new Date(Date.now() + (counter += 1)).toISOString()
      return { etag: etagOf(input.content), size: input.content.length }
    },
    async saveTypedAsset(input) {
      this.calls.save.push(input)
      if ([...assets.values()].some((asset) => asset.name === input.name)) throw Object.assign(new Error('exists'), { code: 'name-conflict' })
      counter += 1
      const id = `ast_${counter}`
      const files = input.files.map((file, index) => ({ id: `fil_${counter}_${index}`, original_name: file.original_name }))
      files.forEach((file, index) => contents.set(`${id}/${file.id}`, readFileSync(input.files[index].real_path, 'utf8')))
      const asset = { id, name: input.name, type: input.type, tags: input.tags ?? [], description: input.description ?? '', files, updated_at: new Date(Date.now() + counter).toISOString() }
      assets.set(id, asset)
      return { asset: view(asset) }
    },
    // test helpers
    putRaw(asset, text) {
      assets.set(asset.id, asset)
      for (const file of asset.files) contents.set(`${asset.id}/${file.id}`, text)
    },
  }
}
