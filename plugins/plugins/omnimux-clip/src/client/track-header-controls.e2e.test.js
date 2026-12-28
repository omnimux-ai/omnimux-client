import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const trackHeaderCssPath = join(clientDir, 'theme', 'track-header.css')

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

test('E2E: built lib/client.js injects theme/track-header.css between media-gallery-card.css and simple-mode.css with track controls', () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')

  const galleryIdx = bundle.indexOf('omnimux-clip-css:theme/media-gallery-card.css')
  const trackIdx = bundle.indexOf('omnimux-clip-css:theme/track-header.css')
  const simpleIdx = bundle.indexOf('omnimux-clip-css:simple-mode/simple-mode.css')

  assert.notEqual(galleryIdx, -1)
  assert.notEqual(trackIdx, -1)
  assert.notEqual(simpleIdx, -1)
  assert.equal(trackIdx > galleryIdx, true, 'track-header.css must inject strictly after media-gallery-card.css')
  assert.equal(simpleIdx > trackIdx, true, 'simple-mode.css must inject strictly after track-header.css')

  const injectedCss = extractInjectedCss(bundle, 'theme/track-header.css')
  const ast = postcss.parse(injectedCss, { from: trackHeaderCssPath })
  let simpleBtnWidth = null
  let popoverBg = null
  ast.walkRules((rule) => {
    for (const sel of rule.selectors) {
      assert.match(sel, /^\.openreel-studio-root\b/, `Expected .openreel-studio-root scope: ${sel}`)
    }
    rule.walkDecls((decl) => {
      assert.equal(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\(/i.test(decl.value), false)
      if (
        rule.selectors.includes('.openreel-studio-root[data-clip-ui-mode="simple"] .editor-shell:not(.editor-compact) .workspace-track-controls > button.clip-track-action-btn') &&
        decl.prop === 'width'
      ) {
        simpleBtnWidth = decl.value
      }
      if (
        rule.selectors.includes('.openreel-studio-root .clip-track-delete-popover') &&
        decl.prop === 'background'
      ) {
        popoverBg = decl.value
      }
    })
  })
  assert.equal(simpleBtnWidth, '26px')
  assert.ok(popoverBg && popoverBg !== 'transparent', 'Delete confirmation popover background must remain opaque')

  for (const marker of [
    'track-hide-btn',
    'track-mute-btn',
    'track-delete-btn',
    'track-delete-confirm-popover',
    'clip-track-action-btn',
    'Delete {0} track?',
    'Unlock track to delete',
  ]) {
    assert.equal(bundle.includes(marker), true, `Built bundle missing ${marker}`)
  }
  assert.equal(bundle.includes('workspace-track-name block'), false, 'Built bundle must not render workspace-track-name span')
})
