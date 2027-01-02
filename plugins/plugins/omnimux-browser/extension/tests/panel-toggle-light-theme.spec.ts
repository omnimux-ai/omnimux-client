// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const STYLES = readFileSync(resolve(process.cwd(), 'src/panel/styles.css'), 'utf8')

function ruleBody(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const lines = clean.split('\n')
  const at = lines.findIndex((line) => line.trim() === `${selector} {`)
  expect(at, `css rule not found: ${selector}`).toBeGreaterThan(-1)
  const slice = lines.slice(at).join('\n')
  return slice.slice(slice.indexOf('{') + 1, slice.indexOf('}'))
}

describe('settings toggle track light-first contract (#1865)', () => {
  it('defines light-mode colors in the base rules so auto + system light renders crisp tracks', () => {
    const baseTrack = ruleBody(STYLES, '.setting-toggle-control')
    expect(baseTrack).toMatch(/border:\s*1px solid #cbd5e1/)
    expect(baseTrack).toMatch(/background:\s*#e2e8f0/)

    const baseKnob = ruleBody(STYLES, '.setting-toggle-control > span')
    expect(baseKnob).toMatch(/background:\s*#ffffff/)

    const checkedTrack = ruleBody(STYLES, '.setting-toggle-input:checked + .setting-toggle-control')
    expect(checkedTrack).toMatch(/border-color:\s*#09090b/)
    expect(checkedTrack).toMatch(/background:\s*#09090b/)

    const checkedKnob = ruleBody(STYLES, '.setting-toggle-input:checked + .setting-toggle-control > span')
    expect(checkedKnob).toMatch(/background:\s*#ffffff/)
  })

  it('overrides dark colors under both prefers-color-scheme: dark and data-theme="dark" using :where()', () => {
    const clean = STYLES.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(clean).toMatch(/@media \(prefers-color-scheme: dark\)[\s\S]*:where\(:root:not\(\[data-theme="light"\]\)\) \.setting-toggle-control/)
    expect(clean).toMatch(/@media \(prefers-color-scheme: dark\)[\s\S]*:where\(:root:not\(\[data-theme="light"\]\)\) \.setting-toggle-input:checked \+ \.setting-toggle-control/)
    expect(clean).toMatch(/:where\(:root\[data-theme="dark"\]\) \.setting-toggle-control/)
    expect(clean).toMatch(/:where\(:root\[data-theme="dark"\]\) \.setting-toggle-input:checked \+ \.setting-toggle-control/)
    expect(clean).not.toMatch(/:root\[data-theme="light"\] \.setting-toggle-control/)
  })

  it('keeps :focus-visible ring declared after dark overrides', () => {
    const lastDark = STYLES.lastIndexOf(':where(:root[data-theme="dark"]) .setting-toggle-input:checked + .setting-toggle-control > span')
    const focusRule = STYLES.indexOf('.setting-toggle-input:focus-visible + .setting-toggle-control')
    expect(lastDark).toBeGreaterThan(-1)
    expect(focusRule).toBeGreaterThan(lastDark)
  })
})
