import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const tsx = readFileSync(join(here, 'Switch.tsx'), 'utf8')
const css = readFileSync(join(here, 'Switch.module.css'), 'utf8')

describe('Switch component contract', () => {
  it('renders an accessible role="switch" button controlled strictly by aria-checked', () => {
    assert.match(tsx, /role="switch"/)
    assert.match(tsx, /aria-checked=\{checked\}/)
    assert.match(tsx, /onChange\?\.\(!checked\)/)
    assert.match(tsx, /type="button"/)
    assert.match(tsx, /aria-hidden="true"/)
  })

  it('uses round corner-shape, accent track tokens, spring thumb motion, and reduced-motion fallback', () => {
    assert.match(css, /corner-shape:\s*round/)
    assert.match(css, /var\(--omnimux-accent-solid/)
    assert.match(css, /var\(--omnimux-accent-on-solid/)
    assert.match(css, /var\(--omnimux-motion-ease-spring/)
    assert.match(css, /var\(--omnimux-motion-dur-spring/)
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
    assert.doesNotMatch(css, /transition:\s*all\b/)
  })

  it('keeps expanded vertical hit area and zero raw hex/rgb/rgba literals', () => {
    assert.match(css, /\.switch::after\s*\{[^}]*inset:\s*-10px\s+-4px/s)
    assert.match(css, /\.sm::after\s*\{[^}]*inset:\s*-11px\s+-4px/s)
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}/)
    assert.doesNotMatch(css, /rgba?\(/)
    assert.doesNotMatch(tsx, /#[0-9a-fA-F]{3,8}/)
    assert.doesNotMatch(tsx, /rgba?\(/)
  })
})
