import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ACCENT_CHANGE_EVENT,
  ACCENT_DATA_ATTR,
  ACCENT_PRESET_IDS,
  ACCENT_PRESETS,
  ACCENT_STORAGE_KEY,
  ACCENT_TOKENS_CSS,
  DEFAULT_ACCENT_PRESET,
  applyAccentPreset,
  initAccentPreference,
  isAccentPresetId,
  normalizeAccentPreset,
  readAccentPreset,
  subscribeAccentPreset,
} from './accent.ts'
import {
  L1_SURFACE_ATTR,
  L1_SURFACE_VALUE,
  MATERIAL_TOKENS_CSS,
  MATERIAL_VARS,
} from './materials.ts'

function parseHex(hex) {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function parseRgba(value) {
  const m = value.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/)
  assert.ok(m, `invalid rgb/rgba: ${value}`)
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
}

function compositeOver(fgRgba, bgHex) {
  const [fr, fg, fb, fa] = fgRgba
  const [br, bg, bb] = parseHex(bgHex)
  return [
    Math.round(fr * fa + br * (1 - fa)),
    Math.round(fg * fa + bg * (1 - fa)),
    Math.round(fb * fa + bb * (1 - fa)),
  ]
}

function luminance([r, g, b]) {
  const channel = (v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(rgbA, rgbB) {
  const l1 = luminance(rgbA)
  const l2 = luminance(rgbB)
  const light = Math.max(l1, l2)
  const dark = Math.min(l1, l2)
  return (light + 0.05) / (dark + 0.05)
}

describe('dsh-ui-kit dynamic accent and L1 material theme modules', () => {
  it('enforces WCAG AA >= 4.5:1 across all 4 presets in light and dark over host surfaces', () => {
    assert.equal(DEFAULT_ACCENT_PRESET, 'indigo')
    assert.deepEqual([...ACCENT_PRESET_IDS], ['indigo', 'sky', 'mint', 'coral'])

    const lightHostSurfaces = ['#ffffff', '#fafafa', '#f5f6f7', '#f9fafb']
    const darkHostSurfaces = ['#151517', '#212123', '#1b1b1c', '#232324']

    for (const id of ACCENT_PRESET_IDS) {
      const preset = ACCENT_PRESETS[id]
      assert.ok(preset, `missing preset ${id}`)

      const lightSolidRatio = contrastRatio(parseHex(preset.light.solid), parseHex(preset.light.onSolid))
      assert.ok(lightSolidRatio >= 4.5, `${id} light solid/onSolid contrast ${lightSolidRatio.toFixed(2)} < 4.5`)

      const darkSolidRatio = contrastRatio(parseHex(preset.dark.solid), parseHex(preset.dark.onSolid))
      assert.ok(darkSolidRatio >= 4.5, `${id} dark solid/onSolid contrast ${darkSolidRatio.toFixed(2)} < 4.5`)

      for (const bg of lightHostSurfaces) {
        const composited = compositeOver(parseRgba(preset.light.container), bg)
        const ratio = contrastRatio(parseHex(preset.light.onContainer), composited)
        assert.ok(ratio >= 4.5, `${id} light onContainer on ${bg} contrast ${ratio.toFixed(2)} < 4.5`)
        const ringComposited = compositeOver(parseRgba(preset.light.ring), bg)
        const ringRatio = contrastRatio(ringComposited, parseHex(bg))
        assert.ok(ringRatio >= 3.0, `${id} light ring on ${bg} contrast ${ringRatio.toFixed(2)} < 3.0`)
      }

      for (const bg of darkHostSurfaces) {
        const composited = compositeOver(parseRgba(preset.dark.container), bg)
        const ratio = contrastRatio(parseHex(preset.dark.onContainer), composited)
        assert.ok(ratio >= 4.5, `${id} dark onContainer on ${bg} contrast ${ratio.toFixed(2)} < 4.5`)
        const ringComposited = compositeOver(parseRgba(preset.dark.ring), bg)
        const ringRatio = contrastRatio(ringComposited, parseHex(bg))
        assert.ok(ringRatio >= 3.0, `${id} dark ring on ${bg} contrast ${ringRatio.toFixed(2)} < 3.0`)
      }
    }
  })

  it('emits pure-CSS light/dark cascade selectors so dark theme never clobbers explicit accent presets', () => {
    assert.match(ACCENT_TOKENS_CSS, /body\[data-ds-dark-theme\]/)
    assert.match(ACCENT_TOKENS_CSS, /--omnimux-accent-solid:\s*#4f46e5/)
    assert.match(ACCENT_TOKENS_CSS, /--omnimux-accent-solid:\s*#b0b2ff/)
    for (const id of ACCENT_PRESET_IDS) {
      assert.ok(ACCENT_TOKENS_CSS.includes(`:root[${ACCENT_DATA_ATTR}="${id}"] body[data-ds-dark-theme]`))
      assert.ok(ACCENT_TOKENS_CSS.includes(`:root[${ACCENT_DATA_ATTR}="${id}"] [data-theme="dark"]`))
      assert.ok(ACCENT_TOKENS_CSS.includes(`body[data-ds-dark-theme][${ACCENT_DATA_ATTR}="${id}"]`))
      assert.ok(ACCENT_TOKENS_CSS.includes(`[data-theme="dark"][${ACCENT_DATA_ATTR}="${id}"]`))
    }
  })

  it('handles normalization, storage fallback, event subscription, and init preservation safely', () => {
    assert.equal(isAccentPresetId('indigo'), true)
    assert.equal(isAccentPresetId('coral'), true)
    assert.equal(isAccentPresetId('neon-pink'), false)
    assert.equal(normalizeAccentPreset('invalid'), 'indigo')
    assert.equal(normalizeAccentPreset('mint'), 'mint')

    const map = new Map()
    const memoryStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, v) },
    }
    const attrs = new Map()
    const fakeRoot = {
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => { attrs.set(k, v) },
    }

    assert.equal(readAccentPreset(memoryStorage), 'indigo')
    assert.equal(applyAccentPreset('sky', { root: fakeRoot, storage: memoryStorage }), 'sky')
    assert.equal(attrs.get(ACCENT_DATA_ATTR), 'sky')
    assert.equal(map.get(ACCENT_STORAGE_KEY), 'sky')

    // Preserves already-applied valid attribute instead of overwriting with stored value.
    attrs.set(ACCENT_DATA_ATTR, 'coral')
    assert.equal(initAccentPreference({ root: fakeRoot, storage: memoryStorage }), 'coral')
    assert.equal(attrs.get(ACCENT_DATA_ATTR), 'coral')

    // Storage exceptions fall back cleanly without throwing.
    const warnings = []
    const origWarn = console.warn
    const throwingStorage = {
      getItem() { throw new Error('blocked read') },
      setItem() { throw new Error('blocked write') },
    }
    console.warn = (...args) => warnings.push(args.join(' '))
    try {
      assert.equal(readAccentPreset(throwingStorage), 'indigo')
      assert.equal(applyAccentPreset('mint', { root: fakeRoot, storage: throwingStorage }), 'mint')
      assert.ok(warnings.length >= 2)
    } finally {
      console.warn = origWarn
    }

    // Custom event & storage event subscription
    const origWindow = globalThis.window
    const listeners = new Map()
    const dispatched = []
    globalThis.window = {
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(fn)
      },
      removeEventListener: (type, fn) => { listeners.get(type)?.delete(fn) },
      dispatchEvent: (event) => {
        dispatched.push(event)
        for (const fn of listeners.get(event.type) ?? []) fn(event)
        return true
      },
    }
    try {
      const seen = []
      const unsub = subscribeAccentPreset((preset) => seen.push(preset))
      applyAccentPreset('coral', { root: fakeRoot, storage: null })
      for (const fn of listeners.get('storage') ?? []) {
        fn({ key: ACCENT_STORAGE_KEY, newValue: 'sky' })
        fn({ key: 'other.key', newValue: 'mint' })
      }
      unsub()
      assert.deepEqual(seen, ['coral', 'sky'])
      assert.equal(dispatched[0]?.type, ACCENT_CHANGE_EVENT)
    } finally {
      globalThis.window = origWindow
    }
  })

  it('defines L1 frosted glass CSS tokens with dark overrides and prefers-reduced-transparency fallback', () => {
    assert.equal(L1_SURFACE_ATTR, 'data-omnimux-surface')
    assert.equal(L1_SURFACE_VALUE, 'l1-glass')
    assert.equal(MATERIAL_VARS.l1LightBg, 'rgba(255, 255, 255, 0.78)')
    assert.equal(MATERIAL_VARS.l1DarkBg, 'rgba(27, 27, 29, 0.76)')
    assert.match(MATERIAL_TOKENS_CSS, /--omnimux-surface-l1-backdrop:\s*blur\(20px\)\s+saturate\(180%\)/)
    assert.match(MATERIAL_TOKENS_CSS, /body\[data-ds-dark-theme\]/)
    assert.match(MATERIAL_TOKENS_CSS, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/)
    assert.match(MATERIAL_TOKENS_CSS, /--omnimux-surface-l1-bg:\s*var\(--dsw-alias-bg-base\)/)
    assert.match(MATERIAL_TOKENS_CSS, /--omnimux-surface-l1-backdrop:\s*none/)
  })
})
