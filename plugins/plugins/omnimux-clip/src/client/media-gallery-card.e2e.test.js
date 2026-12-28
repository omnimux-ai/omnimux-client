import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const galleryCssPath = join(clientDir, 'theme', 'media-gallery-card.css')

function extractInjectedCss(bundleText, stylesheetRelPath) {
  const marker = `omnimux-clip-css:${stylesheetRelPath}`
  const idx = bundleText.indexOf(marker)
  assert.notEqual(idx, -1, `Expected stylesheet marker ${marker} in lib/client.js`)
  const tail = bundleText.slice(idx, idx + 320)
  const match = /\.textContent\s*=\s*(["'`])/.exec(tail)
  assert.notEqual(match, null, `Expected textContent assignment after ${marker}`)
  const quote = match[1]
  const literalStart = idx + match.index + match[0].length - 1
  let end = literalStart + 1
  while (end < bundleText.length) {
    const ch = bundleText[end]
    if (ch === '\\') {
      end += 2
      continue
    }
    if (ch === quote) {
      end += 1
      break
    }
    end += 1
  }
  const literal = bundleText.slice(literalStart, end)
  if (quote === '"') return JSON.parse(literal)
  if (quote === "'") {
    return JSON.parse(`"${literal.slice(1, -1).replace(/\\x([0-9a-fA-F]{2})|\\.|"/g, (m, hex) => (hex ? `\\u00${hex}` : m === '"' ? '\\"' : m === "\\'" ? "'" : m))}"`)
  }
  return literal.slice(1, -1).replace(/\\([\\`$])/g, '$1')
}

test('E2E: built lib/client.js injects media-gallery-card.css between dsw-map.css and simple-mode.css with Asset Library 16:10 contain rules', () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')

  const openreelIdx = bundle.indexOf('omnimux-clip-css:openreel/web/index.css')
  const dswIdx = bundle.indexOf('omnimux-clip-css:theme/dsw-map.css')
  const galleryIdx = bundle.indexOf('omnimux-clip-css:theme/media-gallery-card.css')
  const simpleIdx = bundle.indexOf('omnimux-clip-css:simple-mode/simple-mode.css')
  const bridgeIdx = bundle.indexOf('omnimux-clip-css:openreel/web/components/editor/asset-bridge.css')

  assert.notEqual(openreelIdx, -1)
  assert.notEqual(dswIdx, -1)
  assert.notEqual(galleryIdx, -1)
  assert.notEqual(simpleIdx, -1)
  assert.notEqual(bridgeIdx, -1)
  assert.equal(galleryIdx > dswIdx, true, 'media-gallery-card.css must inject strictly after dsw-map.css')
  assert.equal(simpleIdx > galleryIdx, true, 'simple-mode.css must inject strictly after media-gallery-card.css')

  const galleryCss = extractInjectedCss(bundle, 'theme/media-gallery-card.css')
  const ast = postcss.parse(galleryCss, { from: galleryCssPath })

  const declsBySelectorPart = new Map()
  ast.walkRules((rule) => {
    for (const sel of rule.selectors) {
      assert.match(sel, /^\.openreel-studio-root\b/, `Expected .openreel-studio-root scope: ${sel}`)
    }
    rule.walkDecls((decl) => {
      assert.equal(
        /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\(/i.test(decl.value),
        false,
        `Unexpected bare color literal in ${decl.prop}: ${decl.value}`,
      )
      for (const sel of rule.selectors) {
        const bucket = declsBySelectorPart.get(sel) ?? new Map()
        bucket.set(decl.prop, decl.value)
        declsBySelectorPart.set(sel, bucket)
      }
    })
  })

  const thumbDecls = declsBySelectorPart.get('.openreel-studio-root .workspace-media-thumbnail')
  assert.equal(thumbDecls?.get('aspect-ratio'), '16 / 10')

  const imgDecls = declsBySelectorPart.get('.openreel-studio-root .clip-media-card-img')
  assert.equal(imgDecls?.get('object-fit'), 'contain')
  assert.equal(imgDecls?.get('object-position'), 'center')

  const addDecls = declsBySelectorPart.get('.openreel-studio-root .clip-media-add-tile .clip-media-add-tray')
  assert.equal(addDecls?.get('aspect-ratio'), '16 / 10')

  const listImgDecls = declsBySelectorPart.get('.openreel-studio-root .workspace-media-list-thumb-img')
  assert.equal(listImgDecls?.get('object-fit'), 'contain')

  // Verify brother path (AssetLibraryPicker) in built lib/client.js
  const bridgeCss = extractInjectedCss(bundle, 'openreel/web/components/editor/asset-bridge.css')
  const bridgeAst = postcss.parse(bridgeCss)
  let pickerRatio = null
  let pickerObjectFit = null
  let pickerHiddenDisplay = null
  let pickerButtonBoxShadow = null
  bridgeAst.walkRules((rule) => {
    if (rule.selectors.some((s) => s.includes('.clip-library-card-preview') && !s.includes(':is('))) {
      rule.walkDecls('aspect-ratio', (d) => { pickerRatio = d.value })
    }
    if (rule.selectors.some((s) => s.includes('.clip-library-card-preview') && s.includes(':not([hidden])'))) {
      rule.walkDecls('object-fit', (d) => { pickerObjectFit = d.value })
    }
    if (rule.selectors.some((s) => s.includes('.clip-library-card-preview') && s.includes(')[hidden]'))) {
      rule.walkDecls('display', (d) => { pickerHiddenDisplay = d.value })
    }
    if (rule.selectors.some((s) => s.includes('button.clip-library-card.clip-library-card.clip-library-card') && s.includes('[aria-pressed="true"]'))) {
      rule.walkDecls('box-shadow', (d) => { pickerButtonBoxShadow = d.value })
    }
  })
  assert.equal(pickerRatio, '16 / 10')
  assert.equal(pickerObjectFit, 'contain')
  assert.equal(pickerHiddenDisplay, 'none')
  assert.equal(pickerButtonBoxShadow, 'none')
  assert.doesNotMatch(bridgeCss, /object-fit:\s*cover/i)
})
