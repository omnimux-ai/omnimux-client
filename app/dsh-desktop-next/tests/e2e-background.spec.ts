import { expect, it, vi } from 'vitest'
import {
  buildIsolatedSandboxEnv,
  detachFocusCdpSession,
  enableFocusEmulation,
  type GoldenSandbox,
} from '../e2e/support/electron-harness.ts'
import {
  E2E_BACKGROUND_ENV,
  resolveE2eBackgroundMode,
  resolveHarnessE2eBackgroundMode,
} from '../src/e2e-background.ts'

function mockSandbox(): GoldenSandbox {
  return {
    name: 'e2e-bg-unit',
    rootDir: '/tmp/omnimux-e2e-bg-unit',
    homeDir: '/tmp/omnimux-e2e-bg-unit/home',
    dshHome: '/tmp/omnimux-e2e-bg-unit/dsh-home',
    desktopNextHome: '/tmp/omnimux-e2e-bg-unit/desktop-next',
    tmpDir: '/tmp/omnimux-e2e-bg-unit/tmp',
    cleanup: async () => {},
  }
}

it('resolves explicit OMNIMUX_E2E_BACKGROUND values', () => {
  expect(resolveE2eBackgroundMode({})).toBe('off')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: '' })).toBe('off')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: '0' })).toBe('off')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'false' })).toBe('off')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'off' })).toBe('off')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'unknown' })).toBe('off')

  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: '1' })).toBe('hidden')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'true' })).toBe('hidden')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'hidden' })).toBe('hidden')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: ' HIDDEN ' })).toBe('hidden')

  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'inactive' })).toBe('inactive')
  expect(resolveE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: ' INACTIVE ' })).toBe('inactive')
})

it('defaults the Golden harness to hidden on macOS and off elsewhere unless overridden', () => {
  expect(resolveHarnessE2eBackgroundMode({}, 'darwin')).toBe('hidden')
  expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: '' }, 'darwin')).toBe('hidden')
  expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: '0' }, 'darwin')).toBe('off')
  expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'false' }, 'darwin')).toBe('off')
  expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'off' }, 'darwin')).toBe('off')
  expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'inactive' }, 'darwin')).toBe('inactive')

  for (const platform of ['linux', 'win32'] as const) {
    expect(resolveHarnessE2eBackgroundMode({}, platform)).toBe('off')
    expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: '1' }, platform)).toBe('hidden')
    expect(resolveHarnessE2eBackgroundMode({ [E2E_BACKGROUND_ENV]: 'inactive' }, platform)).toBe('inactive')
  }
})

it('preserves explicit off and inactive overrides through buildIsolatedSandboxEnv and resolveE2eBackgroundMode', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
    const defaultEnv = buildIsolatedSandboxEnv(mockSandbox(), { env: { [E2E_BACKGROUND_ENV]: undefined } })
    expect(defaultEnv[E2E_BACKGROUND_ENV]).toBe('hidden')
    expect(resolveE2eBackgroundMode(defaultEnv)).toBe('hidden')

    for (const offValue of ['0', 'false', 'off']) {
      const offEnv = buildIsolatedSandboxEnv(mockSandbox(), { env: { [E2E_BACKGROUND_ENV]: offValue } })
      expect(E2E_BACKGROUND_ENV in offEnv).toBe(false)
      expect(resolveE2eBackgroundMode(offEnv)).toBe('off')
    }

    const inactiveEnv = buildIsolatedSandboxEnv(mockSandbox(), { env: { [E2E_BACKGROUND_ENV]: 'inactive' } })
    expect(inactiveEnv[E2E_BACKGROUND_ENV]).toBe('inactive')
    expect(resolveE2eBackgroundMode(inactiveEnv)).toBe('inactive')

    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
    const linuxDefaultEnv = buildIsolatedSandboxEnv(mockSandbox(), { env: { [E2E_BACKGROUND_ENV]: undefined } })
    expect(E2E_BACKGROUND_ENV in linuxDefaultEnv).toBe(false)
    expect(resolveE2eBackgroundMode(linuxDefaultEnv)).toBe('off')
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
})

it('detaches CDP session on setup failure and bounds detach timeouts', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const detach = vi.fn().mockResolvedValue(undefined)
    const send = vi.fn().mockRejectedValue(new Error('emulation failed'))
    const session = await enableFocusEmulation(async () => ({ send, detach }), 50)
    expect(session).toBeUndefined()
    expect(send).toHaveBeenCalledWith('Emulation.setFocusEmulationEnabled', { enabled: true })
    expect(detach).toHaveBeenCalledOnce()

    const stuckDetach = vi.fn(() => new Promise<void>(() => {}))
    const started = Date.now()
    await detachFocusCdpSession({ send: vi.fn(), detach: stuckDetach }, 30)
    expect(stuckDetach).toHaveBeenCalledOnce()
    expect(Date.now() - started).toBeLessThan(500)
  } finally {
    warn.mockRestore()
  }
})
