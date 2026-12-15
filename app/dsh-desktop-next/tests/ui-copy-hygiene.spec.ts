import { describe, expect, it } from 'vitest'
import { en as desktopSettingsEn, zh as desktopSettingsZh } from '../src/client/desktop-settings-locales.ts'
import { hostStartupLimitTitle, startupNoticeCopy } from '../src/host-startup-limit.ts'
import { resolveDesktopLocale } from '../src/menu-locale.ts'
import { desktopRecoveryCopy } from '../src/recovery-copy.ts'
import { en as marketEn, zh as marketZh } from '../../dsh-community-market/src/client/locales.ts'

const FORBIDDEN_PATTERNS = [
  /·/u,
  /DSH NEXT/u,
  /DSH Desktop/u,
  /DSH 终端/u,
  /DeepSeek Harness/u,
  /Computer Use[（(]Next[）)]/u,
]

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value)
    return out
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out)
    return out
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) collectStrings(entry, out)
  }
  return out
}

describe('UI copy branding and symbol hygiene', () => {
  it('keeps middle dots and upstream brand leaks out of user-facing desktop and market dictionaries', () => {
    const recoveryZh = desktopRecoveryCopy('zh')
    const recoveryEn = desktopRecoveryCopy('en')
    const dynamicSamples = [
      hostStartupLimitTitle(true),
      hostStartupLimitTitle(false),
      startupNoticeCopy({ limit: 180, pending: undefined }, 'zh-CN', 'darwin', true).title,
      startupNoticeCopy({ limit: 180, pending: undefined }, 'en', 'darwin', true).body,
      recoveryZh.confirmFactoryResetBody('/tmp/omnimux-home'),
      recoveryEn.confirmFactoryResetBody('/tmp/omnimux-home'),
      recoveryZh.confirmRollbackBody('2026-12-15'),
      recoveryEn.confirmRollbackBody('2026-12-15'),
      recoveryZh.rollbackSuccess('slot-1'),
      recoveryEn.rollbackSuccess('slot-1'),
    ]
    const allStrings = [
      ...collectStrings(desktopSettingsZh),
      ...collectStrings(desktopSettingsEn),
      ...collectStrings(resolveDesktopLocale('zh-CN').messages),
      ...collectStrings(resolveDesktopLocale('en-US').messages),
      ...collectStrings(recoveryZh),
      ...collectStrings(recoveryEn),
      ...collectStrings(marketZh),
      ...collectStrings(marketEn),
      ...dynamicSamples,
    ]
    const violations = allStrings.filter(text => FORBIDDEN_PATTERNS.some(pattern => pattern.test(text)))
    expect(violations).toEqual([])
  })
})
