import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import {
  AVATAR_ACCESSORIES,
  AVATAR_EYES,
  AVATAR_OUTFITS,
  AVATAR_VARIANTS,
  avatarFromSeed,
} from '../avatar.js'
import { AVATAR_SHAPES } from './avatar-shapes.js'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

async function loadModule() {
  const result = await esbuild.build({
    absWorkingDir: here,
    entryPoints: [join(here, 'avatar-art.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/server'],
    nodePaths: [join(here, '../../../..', 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

const { BotAvatar, AVATAR_COMPACT_MAX } = await loadModule()
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const render = (props) => renderToStaticMarkup(React.createElement(BotAvatar, props))
const base = { variant: 'classic', accessory: 'none', outfit: 'none', eye: 'pill' }

test('every variant has a body path and complete anchors inside the 120 unit canvas', () => {
  assert.deepEqual(Object.keys(AVATAR_SHAPES).sort(), [...AVATAR_VARIANTS].sort())
  for (const [id, shape] of Object.entries(AVATAR_SHAPES)) {
    assert.match(shape.path, /^M [\d.]+ [\d.]+ [LCQ] .* Z$/, id)
    for (const key of ['eyeY', 'eyeSpread', 'crownX', 'crownY', 'earLeftX', 'earRightX', 'earY', 'neckY']) {
      assert.equal(typeof shape.anchors[key], 'number', `${id}.${key}`)
    }
    assert.ok(shape.anchors.crownY >= 12 && shape.anchors.neckY <= 90, id)
  }
})

test('every variant, accessory, outfit, and eye renders at full size without throwing', () => {
  for (const variant of AVATAR_VARIANTS) {
    for (const accessory of AVATAR_ACCESSORIES) {
      const html = render({ bot: { color: 'blue' }, dna: { ...base, variant, accessory }, size: 48 })
      assert.match(html, /<svg[^>]*viewBox="10 2 100 100"/)
      assert.match(html, /class="av-body"/)
      assert.equal(html.includes('NaN') || html.includes('undefined'), false, `${variant}/${accessory}`)
    }
  }
  for (const outfit of AVATAR_OUTFITS) {
    assert.equal(render({ bot: {}, dna: { ...base, outfit }, size: 48 }).includes('NaN'), false, outfit)
  }
  for (const eye of AVATAR_EYES) {
    assert.match(render({ bot: {}, dna: { ...base, eye }, size: 48 }), /class="av-eye( av-eye-on-ink)?"/, eye)
  }
})

test('compact sizes drop outfits and detail accessories but keep silhouette-changing ones', () => {
  const compact = AVATAR_COMPACT_MAX
  const full = compact + 1
  const scarf = { ...base, outfit: 'scarf' }
  assert.match(render({ bot: {}, dna: scarf, size: full }), /clip-path/)
  assert.equal(render({ bot: {}, dna: scarf, size: compact }).includes('clip-path'), false)
  const cape = { ...base, outfit: 'cape' }
  assert.match(render({ bot: {}, dna: cape, size: full }), /av-soft/)
  assert.equal(render({ bot: {}, dna: cape, size: compact }).includes('av-soft'), false)

  for (const accessory of ['headphones', 'glasses', 'visor']) {
    const dna = { ...base, accessory }
    assert.equal(render({ bot: {}, dna, size: compact }), render({ bot: {}, dna: base, size: compact }), `${accessory} must vanish when compact`)
  }
  for (const accessory of ['halo', 'antenna', 'crown', 'sprout']) {
    const dna = { ...base, accessory }
    assert.notEqual(render({ bot: {}, dna, size: compact }), render({ bot: {}, dna: base, size: compact }), `${accessory} must survive when compact`)
  }
  assert.match(render({ bot: {}, dna: { ...base, eye: 'happy' }, size: compact }), /<rect/, 'compact eyes stay round for sharpness')
})

test('Bots without an avatar resolve deterministically from their id and expose the tint color', () => {
  const bot = { id: 'bot-legacy', color: 'rose' }
  const html = render({ bot, size: 20 })
  assert.match(html, new RegExp(`data-shape="${avatarFromSeed('bot-legacy').variant}"`))
  assert.match(html, /data-color="rose"/)
  assert.equal(html, render({ bot, size: 20 }), 'rendering is deterministic')
  assert.match(render({ bot: { id: 'x' }, size: 20 }), /data-color="green"/, 'default tint matches the previous avatar')
})

test('a stored avatar code wins over the id fallback', () => {
  const html = render({ bot: { id: 'bot-1', avatar: { shape: 'g1:horn.none.none.pill' } }, size: 20 })
  assert.match(html, /data-shape="horn"/)
})

test('labelled avatars are exposed as images and decorative ones are hidden from assistive tech', () => {
  assert.match(render({ bot: { id: 'a' }, size: 28, label: 'Avatar' }), /role="img" aria-label="Avatar"/)
  assert.match(render({ bot: { id: 'a' }, size: 28 }), /aria-hidden="true"/)
})

test('two avatars on one page never share a clip-path id', () => {
  const html = renderToStaticMarkup(React.createElement('div', null,
    React.createElement(BotAvatar, { bot: {}, dna: { ...base, outfit: 'scarf' }, size: 48 }),
    React.createElement(BotAvatar, { bot: {}, dna: { ...base, outfit: 'stripe' }, size: 48 })))
  const ids = [...html.matchAll(/<clipPath id="([^"]+)"/g)].map(m => m[1])
  assert.equal(ids.length, 2)
  assert.notEqual(ids[0], ids[1])
  assert.equal(ids.every(id => /^omx-av-[A-Za-z0-9]+$/.test(id)), true, 'ids stay valid in url(#id)')
})

test('every av- class drawn by the renderer is styled, and the picker strings exist in zh and en', () => {
  const source = readFileSync(join(here, 'avatar-art.jsx'), 'utf8')
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const used = new Set([...source.matchAll(/\bav-[a-z-]+/g)].map(m => m[0]))
  assert.ok(used.size >= 10)
  for (const cls of used) assert.ok(css.includes(`.omx-avatar .${cls}`), `no style for .${cls}`)

  const keys = ['avatar', 'avatarRandom', 'avatarTabVariant', 'avatarTabAccessory', 'avatarTabOutfit', 'avatarTabEye']
  for (const [group, list] of [['variant', AVATAR_VARIANTS], ['accessory', AVATAR_ACCESSORIES], ['outfit', AVATAR_OUTFITS], ['eye', AVATAR_EYES]]) {
    for (const id of list) keys.push(`avatarOpt_${group}_${id}`)
  }
  for (const key of keys) {
    for (const [name, table] of [['zh', zh], ['en', en]]) {
      assert.equal(typeof table[key], 'string', `${name}.${key}`)
      assert.equal(table[key].includes('·'), false, `${name}.${key} contains a middle dot`)
    }
  }
})
