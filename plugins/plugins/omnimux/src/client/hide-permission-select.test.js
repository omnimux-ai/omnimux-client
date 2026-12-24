import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { HUB_CSS } from './styles.js'

const MARKET_CSS = readFileSync(
  new URL('../../../omnimux-market/src/client/css.js', import.meta.url),
  'utf8',
)

describe('permission-select visibility in composer', () => {
  it('HUB_CSS does not hide the permission preset selector in input bar', () => {
    assert.doesNotMatch(
      HUB_CSS,
      /button\[aria-label\*="访问模式"\]/,
      'HUB_CSS must not hide button by aria-label 访问模式',
    )
    assert.doesNotMatch(
      HUB_CSS,
      /button\[aria-label\*="Access mode"\]/,
      'HUB_CSS must not hide button by aria-label Access mode',
    )
    assert.doesNotMatch(
      HUB_CSS,
      /\[class\*="modes"\]\s*>\s*button/,
      'HUB_CSS must not hide modes toolbar buttons',
    )
  })

  it('omnimux-market CSS does not hide the permission preset selector in input bar', () => {
    assert.doesNotMatch(
      MARKET_CSS,
      /button\[aria-label\*="访问模式"\]/,
      'omnimux-market CSS must not hide button by aria-label 访问模式',
    )
    assert.doesNotMatch(
      MARKET_CSS,
      /button\[aria-label\*="Access mode"\]/,
      'omnimux-market CSS must not hide button by aria-label Access mode',
    )
    assert.doesNotMatch(
      MARKET_CSS,
      /\[class\*="modes"\]\s*>\s*button/,
      'omnimux-market CSS must not hide modes toolbar buttons',
    )
  })

  it('HUB_CSS still contains defensive rules to hide ContextMeter token usage progress ring in composer', () => {
    assert.match(
      HUB_CSS,
      /button\[aria-label\*="上下文已用"\]/,
      'HUB_CSS should hide button by aria-label 上下文已用',
    )
    assert.match(
      HUB_CSS,
      /button\[aria-label\*="context used"\]/,
      'HUB_CSS should hide button by aria-label context used',
    )
    assert.match(
      HUB_CSS,
      /\.JdJrwG_root/,
      'HUB_CSS should include ContextMeter class selector .JdJrwG_root',
    )
  })
})
