import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const dswCssPath = join(clientDir, 'theme', 'dsw-map.css')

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

test('E2E: built lib/client.js ships per-session Studio switcher, multi-tab registration, and opaque popover tokens', () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')

  for (const marker of [
    'omnimux-clip:studio-tabs:v1',
    'omnimux-clip:studio-queued:v1',
    'omnimux:clip:open-queued',
    'consume-pending-opens',
    'data-canvas-session-id',
    'openreel-studio-switcher-menu',
    'openreel-studio-scope-filter',
    'selectStudioProject',
  ]) {
    assert.equal(bundle.includes(marker), true, `Built bundle missing ${marker}`)
  }

  const dswCss = extractInjectedCss(bundle, 'theme/dsw-map.css')
  const ast = postcss.parse(dswCss, { from: dswCssPath })
  let menuBg = null
  let foundReducedMotion = false
  ast.walkAtRules('media', (rule) => {
    if (rule.params.includes('prefers-reduced-motion')) foundReducedMotion = true
  })
  ast.walkRules((rule) => {
    if (rule.selectors.includes('.openreel-studio-switcher-menu')) {
      rule.walkDecls('background', (decl) => { menuBg = decl.value })
    }
    rule.walkDecls((decl) => {
      if (rule.selectors.some(s => s.includes('openreel-studio-switcher') || s.includes('openreel-studio-scope') || s.includes('omnimux-clip-existing'))) {
        assert.equal(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\(/i.test(decl.value), false,
          `New switcher CSS must use semantic tokens only: ${decl.prop}: ${decl.value}`)
      }
    })
  })
  assert.ok(menuBg && !/transparent/i.test(menuBg), 'Project switcher popover must have an opaque background')
  assert.equal(foundReducedMotion, true, 'Switcher transitions must honor prefers-reduced-motion')
})
