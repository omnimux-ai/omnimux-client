import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const nativeUi = new URL('../src/native-ui/', import.meta.url)
const desktopAssets = new URL('../../assets/', import.meta.url)

describe('onboarding preview sources', () => {
  it('uses the drawn tablet without shipping either retired image', () => {
    const onboarding = readFileSync(new URL('onboarding.tsx', nativeUi), 'utf8')
    expect(onboarding).toContain('<div className="next-onboarding-tablet">')
    expect(onboarding).not.toContain('agents-anywhere-tablet.webp')
    expect(existsSync(new URL('assets/agents-anywhere-tablet.webp', nativeUi))).toBe(false)
    expect(existsSync(new URL('desktop-preview.png', desktopAssets))).toBe(false)
    expect(existsSync(new URL('assets/agents-anywhere-phone.webp', nativeUi))).toBe(true)
  })
})
