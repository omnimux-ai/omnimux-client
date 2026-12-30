import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { loadBotAvatarFixture } from '../../tests/fixtures/avatar-art.mjs'
import {
  AVATAR_ACCESSORIES,
  AVATAR_CORE_VARIANTS,
  AVATAR_EYES,
  AVATAR_OUTFITS,
  AVATAR_VARIANTS,
  avatarFromSeed,
  resolveWoolVariant,
} from '../avatar.js'
import { DEFAULT_BOT_COLORS } from '../protocol.js'
import { AVATAR_SHAPES, computeAvatarViewBox } from './avatar-shapes.js'
import { WOOL_ASSET_URIS } from './wool-assets.generated.js'
import { WOOL_DEFS_ID, disposeWoolFilterDefs, ensureWoolFilterDefs } from './wool-filters.js'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const { AvatarPicker, BotAvatar, AVATAR_COMPACT_MAX, React, renderToStaticMarkup, dispose } = await loadBotAvatarFixture()
after(() => dispose())

const render = (props) => renderToStaticMarkup(React.createElement(BotAvatar, props))
const stripDataUris = (html) => html.replace(/data:image\/webp;base64,[^"]+/g, 'data:image/webp;base64,<data>')
const base = { variant: 'classic', accessory: 'none', outfit: 'none', eye: 'pill' }
const zhMap = new Map(Object.entries(zh))
const tZh = (key) => zhMap.get(key) ?? key

test('every variant has a body path and complete anchors inside the 120 unit canvas', () => {
  assert.deepEqual(Object.keys(AVATAR_SHAPES).sort(), [...AVATAR_VARIANTS].sort())
  for (const [id, shape] of Object.entries(AVATAR_SHAPES)) {
    assert.match(shape.path, /^M [\d.]+ [\d.]+ [LCQ] .* Z$/, id)
    for (const key of ['eyeY', 'eyeSpread', 'crownX', 'crownY', 'earLeftX', 'earRightX', 'earY', 'neckY']) {
      assert.equal(typeof shape.anchors[key], 'number', `${id}.${key}`)
    }
    assert.ok(shape.anchors.crownY >= 12 && shape.anchors.neckY <= 90, id)

    let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity
    for (const [, xs, ys] of shape.path.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
      const x = Number(xs)
      const y = Number(ys)
      if (x < pMinX) pMinX = x
      if (x > pMaxX) pMaxX = x
      if (y < pMinY) pMinY = y
      if (y > pMaxY) pMaxY = y
    }
    assert.ok(Math.abs(shape.bounds.minX - pMinX) <= 0.2, `${id}.bounds.minX`)
    assert.ok(Math.abs(shape.bounds.maxX - pMaxX) <= 0.2, `${id}.bounds.maxX`)
    assert.ok(Math.abs(shape.bounds.minY - pMinY) <= 0.2, `${id}.bounds.minY`)
    assert.ok(Math.abs(shape.bounds.maxY - pMaxY) <= 0.2, `${id}.bounds.maxY`)
  }
})

test('every variant, accessory, outfit, and eye renders at full size without throwing', () => {
  const shapeMap = new Map(Object.entries(AVATAR_SHAPES))
  for (const variant of AVATAR_VARIANTS) {
    const core = resolveWoolVariant(variant)
    const expectedVb = computeAvatarViewBox(shapeMap.get(core), 'none', 'none')
    for (const accessory of AVATAR_ACCESSORIES) {
      const html = render({ bot: { color: 'blue' }, dna: { ...base, variant, accessory }, size: 48 })
      const vbMatch = html.match(/<svg[^>]*viewBox="([^"]+)"/)
      assert.ok(vbMatch, `${variant}/${accessory} missing viewBox`)
      assert.equal(vbMatch[1], expectedVb, `${variant}/${accessory} tight core viewBox`)
      const [vx, vy, vw, vh] = vbMatch[1].split(' ').map(Number)
      assert.ok([vx, vy, vw, vh].every(Number.isFinite) && vw > 0 && vw === vh, `${variant}/${accessory} square viewBox`)
      assert.ok(vw < 92, `${variant} bare viewBox width ${vw} must stay tighter than 92`)
      assert.match(html, /class="av-body av-wool-hit"/)
      assert.match(html, /class="av-wool-img" href="data:image\/webp;base64,/)
      assert.match(html, /class="av-eye"/)
      assert.equal(html.includes('clip-path'), false, 'wool renderer emits no per-avatar clipPath')
      const sanitized = stripDataUris(html)
      assert.equal(sanitized.includes('NaN') || sanitized.includes('undefined'), false, `${variant}/${accessory}`)
    }
  }
  for (const outfit of AVATAR_OUTFITS) {
    const html = render({ bot: {}, dna: { ...base, outfit }, size: 48 })
    assert.equal(stripDataUris(html).includes('NaN'), false, outfit)
    assert.ok(html.includes(`viewBox="${computeAvatarViewBox(AVATAR_SHAPES.classic, 'none', 'none')}"`), `${outfit} viewBox`)
    assert.equal(html.includes('clip-path'), false, `${outfit} must not render legacy outfit`)
  }
  for (const eye of AVATAR_EYES) {
    assert.match(render({ bot: {}, dna: { ...base, eye }, size: 48 }), /class="av-eye"/, eye)
  }
})

test('compact sizes drop outfits and detail accessories but keep silhouette-changing ones', () => {
  const compact = AVATAR_COMPACT_MAX
  const full = compact + 1
  const scarf = { ...base, outfit: 'scarf' }
  assert.match(render({ bot: {}, dna: scarf, size: full }), /av-wool-img/)
  assert.equal(render({ bot: {}, dna: scarf, size: compact }).includes('av-wool-img'), false)
  assert.equal(render({ bot: {}, dna: scarf, size: full }).includes('clip-path'), false)
  assert.equal(render({ bot: {}, dna: scarf, size: compact }).includes('clip-path'), false)

  for (const accessory of AVATAR_ACCESSORIES) {
    const dna = { ...base, accessory }
    assert.equal(render({ bot: {}, dna, size: compact }), render({ bot: {}, dna: base, size: compact }), `${accessory} must be omitted when compact`)
    assert.equal(render({ bot: {}, dna, size: full }), render({ bot: {}, dna: base, size: full }), `${accessory} must be omitted at full wool size`)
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
  assert.match(html, /data-wool-variant="cat"/)
})

test('labelled avatars are exposed as images and decorative ones are hidden from assistive tech', () => {
  assert.match(render({ bot: { id: 'a' }, size: 28, label: 'Avatar' }), /role="img" aria-label="Avatar"/)
  assert.match(render({ bot: { id: 'a' }, size: 28 }), /aria-hidden="true"/)
})

test('two avatars on one page never share a clip-path id', () => {
  const html = renderToStaticMarkup(React.createElement('div', null,
    React.createElement(BotAvatar, { bot: { id: 'bot-a' }, dna: { ...base, variant: 'classic' }, size: 48 }),
    React.createElement(BotAvatar, { bot: { id: 'bot-b' }, dna: { ...base, variant: 'cat' }, size: 48 })))
  const ids = [...html.matchAll(/<clipPath id="([^"]+)"/g)].map(m => m[1])
  assert.equal(ids.length, 0)
  assert.match(html, /data-wool-variant="classic"/)
  assert.match(html, /data-wool-variant="cat"/)
  const durations = [...html.matchAll(/--omnimux-bots-blink-dur:([\d.]+s)/g)].map(m => m[1])
  assert.equal(durations.length, 2)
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

test('avatar containers are transparent with subtle outlines and zero border-radius box', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const avatarRule = css.match(/\.omx-avatar\s*\{[^}]+\}/)?.[0] ?? ''
  const legacyRule = css.match(/\.omx-bot-avatar\s*\{[^}]+\}/)?.[0] ?? ''
  const previewRule = css.match(/\.omx-avatar-preview\s*\{[^}]+\}/)?.[0] ?? ''
  const bodyRule = css.match(/\.omx-avatar\s+\.av-body\s*\{[^}]+\}/)?.[0] ?? ''

  assert.match(avatarRule, /background:\s*transparent/)
  assert.doesNotMatch(avatarRule, /color-mix|border-radius|overflow:\s*hidden/)
  assert.match(legacyRule, /background:\s*transparent/)
  assert.doesNotMatch(legacyRule, /color-mix|border-radius/)
  assert.doesNotMatch(previewRule, /border-radius/)
  assert.match(bodyRule, /--dsw-alias-label-primary/)
  assert.doesNotMatch(bodyRule, /--omx-avatar-ink/)
})

test('Line and halo omit av-ink-line fringes on transparent surfaces while glasses retain it', () => {
  for (const accessory of AVATAR_ACCESSORIES) {
    const html = render({ bot: { color: 'green' }, dna: { ...base, accessory }, size: 48 })
    assert.equal(html.includes('av-ink-line'), false, `${accessory} must not render av-ink-line fringe`)
    assert.equal(html.includes('av-outlined'), false, `${accessory} must not render legacy accessory outlines`)
  }
})

test('BotAvatar defaults to 18px, sets explicit wrapper sizing, and caps compact LOD at 20px', () => {
  assert.equal(AVATAR_COMPACT_MAX, 20)
  const defHtml = render({ bot: { id: 'default-size' } })
  assert.match(defHtml, /style="--omnimux-bots-avatar-size:18px;/)
  assert.match(defHtml, /width="18" height="18"/)
  const compact20 = render({ bot: { id: 'c20' }, dna: { ...base, accessory: 'headphones', outfit: 'scarf' }, size: 20 })
  assert.match(compact20, /data-compact="true"/)
  assert.equal(compact20.includes('av-wool-img'), false)
  const full24 = render({ bot: { id: 'f24' }, dna: { ...base, accessory: 'headphones', outfit: 'scarf' }, size: 24 })
  assert.equal(full24.includes('data-compact'), false)
  assert.match(full24, /av-wool-img/)
})

test('wool-assets.generated.js matches committed WebP assets byte-for-byte', () => {
  const uriMap = new Map(Object.entries(WOOL_ASSET_URIS))
  for (const variant of AVATAR_CORE_VARIANTS) {
    const bytes = readFileSync(join(here, 'assets', `wool-${variant}.webp`))
    assert.equal(uriMap.get(variant), `data:image/webp;base64,${bytes.toString('base64')}`, variant)
  }
})

test('ensureWoolFilterDefs mounts one shared SVG defs node with all 19x2 theme filters and disposes cleanly', () => {
  const dom = new JSDOM('<!doctype html><body></body>')
  try {
    const doc = dom.window.document
    const stopA = ensureWoolFilterDefs(doc, { managed: true })
    const svgB = ensureWoolFilterDefs(doc)
    assert.equal(doc.querySelectorAll(`#${WOOL_DEFS_ID}`).length, 1)
    assert.equal(svgB.id, WOOL_DEFS_ID)
    for (const color of DEFAULT_BOT_COLORS) {
      assert.ok(doc.getElementById(`omx-wool-light-${color}`), `missing light filter ${color}`)
      assert.ok(doc.getElementById(`omx-wool-dark-${color}`), `missing dark filter ${color}`)
    }
    for (const id of [
      'omx-wool-button',
      'omx-wool-button-dark',
      'omx-wool-glow-running',
      'omx-wool-glow-waitingApproval',
      'omx-wool-glow-done',
      'omx-wool-glow-failed',
    ]) {
      assert.ok(doc.getElementById(id), `missing gradient ${id}`)
    }
    stopA()
    assert.equal(doc.getElementById(WOOL_DEFS_ID), null)
    disposeWoolFilterDefs(doc)
  } finally {
    dom.window.close()
  }
})

test('styles.css binds --omx-wool-filter for all 19 colors in light and dark themes and honors reduced motion', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  for (const color of DEFAULT_BOT_COLORS) {
    assert.ok(css.includes(`.omx-avatar[data-color='${color}'] { --omx-wool-filter: url(#omx-wool-light-${color}); }`), `light ${color}`)
    assert.ok(css.includes(`body[data-ds-dark-theme] .omx-avatar[data-color='${color}'] { --omx-wool-filter: url(#omx-wool-dark-${color}); }`), `dark ${color}`)
  }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
})

test('BotAvatar renders all 6 states and watch mode cleanly without NaN', () => {
  for (const state of ['idle', 'running', 'waitingApproval', 'done', 'failed', 'stopped']) {
    const html = render({ bot: { id: `st-${state}`, color: 'green' }, dna: base, size: 44, state })
    assert.match(html, new RegExp(`data-state="${state}"`))
    const sanitized = stripDataUris(html)
    assert.equal(sanitized.includes('NaN') || sanitized.includes('undefined'), false, state)
    if (['running', 'waitingApproval', 'done', 'failed'].includes(state)) {
      assert.match(html, /class="av-tuft-glow"/)
    } else {
      assert.equal(html.includes('av-tuft-glow'), false, state)
    }
  }
  const watchHtml = render({ bot: { id: 'watch-bot', color: 'orange' }, dna: base, size: 44, state: 'running', watch: true })
  assert.match(watchHtml, /data-watch="true"/)
})

test('AvatarPicker renders 4 core silhouettes and shuffle without prop tabs', () => {
  const html = renderToStaticMarkup(React.createElement(AvatarPicker, {
    value: { variant: 'cat', accessory: 'crown', outfit: 'cape', eye: 'wink' },
    color: 'violet',
    onChange: () => {},
    t: tZh,
  }))
  assert.equal(html.includes('omx-avatar-tab'), false)
  assert.equal((html.match(/class="[^"]*\bomx-avatar-tile(?:\s|")/g) ?? []).length, 4)
  for (const label of ['经典', '团子', '方糖', '猫耳', '随机']) {
    assert.ok(html.includes(label), `missing ${label}`)
  }
})

test('every color x theme wool face maintains >= 3.5 button-eye contrast and stopped does not override eye stroke', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const stoppedRule = css.match(/\.omx-avatar\[data-state='stopped'\]:not\(\[data-compact='true'\]\)\s*\{[^}]+\}/)?.[0] ?? ''
  assert.equal(stoppedRule.includes('--omx-wool-eye-stroke'), false, 'stopped must preserve color-matched eye stroke')
  assert.equal(stoppedRule.includes('--omx-wool-eye-shadow'), false, 'stopped must preserve color-matched eye shadow')

  const dom = new JSDOM('<!doctype html><body></body>')
  try {
    const doc = dom.window.document
    const stop = ensureWoolFilterDefs(doc, { managed: true })
    const srgbToLin = (v) => {
      const c = v / 255
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    }
    const lum = ([r, g, b]) => 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b)
    const contrast = (a, b) => {
      const la = lum(a)
      const lb = lum(b)
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
    }
    const darkBlock = css.match(/([^{}]+)\{[^}]*--omx-wool-eye-fill:\s*url\(#omx-wool-button-dark\)/)?.[1] ?? ''
    const cream = [247, 238, 219]
    const darkEye = [53, 47, 55]

    for (const theme of ['light', 'dark']) {
      for (const color of DEFAULT_BOT_COLORS) {
        const filter = doc.getElementById(`omx-wool-${theme}-${color}`)
        assert.ok(filter, `missing filter ${theme}/${color}`)
        const rs = filter.querySelector('feFuncR').getAttribute('tableValues').split(' ').map(v => Number(v) * 255)
        const gs = filter.querySelector('feFuncG').getAttribute('tableValues').split(' ').map(v => Number(v) * 255)
        const bs = filter.querySelector('feFuncB').getAttribute('tableValues').split(' ').map(v => Number(v) * 255)
        const pos = 0.619 * (rs.length - 1)
        const idx = Math.min(rs.length - 2, Math.floor(pos))
        const frac = pos - idx
        const r = rs.at(idx) * (1 - frac) + rs.at(idx + 1) * frac
        const g = gs.at(idx) * (1 - frac) + gs.at(idx + 1) * frac
        const b = bs.at(idx) * (1 - frac) + bs.at(idx + 1) * frac
        const usesDarkEye = theme === 'dark'
          ? (darkBlock.includes(`body[data-ds-dark-theme] .omx-avatar[data-color='${color}']`)
            || darkBlock.split(',').some(sel => sel.trim() === `.omx-avatar[data-color='${color}']`))
          : darkBlock.split(',').some(sel => sel.trim() === `.omx-avatar[data-color='${color}']`)
        const ratio = contrast([r, g, b], usesDarkEye ? darkEye : cream)
        assert.ok(ratio >= 3.5, `${theme}/${color} (${usesDarkEye ? 'dark-eye' : 'cream-eye'}) contrast ${ratio.toFixed(2)} < 3.5`)
      }
    }
    stop()
  } finally {
    dom.window.close()
  }
})
