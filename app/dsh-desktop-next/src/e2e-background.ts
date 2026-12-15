/**
 * Non-intrusive background Electron launch mode for macOS/desktop E2E runs.
 *
 * Keeps Electron windows offscreen/unfocused (`accessory` activation policy, hidden Dock,
 * throttled-free background rendering, and suppressed `window.show()`/`focus()`) so
 * automated tests do not steal the user's active desktop focus or screen.
 */

export const E2E_BACKGROUND_ENV = 'OMNIMUX_E2E_BACKGROUND'

export type E2eBackgroundMode = 'off' | 'hidden' | 'inactive'

export const E2E_BACKGROUND_CHROMIUM_SWITCHES = [
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
] as const

export function resolveE2eBackgroundMode(env: NodeJS.ProcessEnv = process.env): E2eBackgroundMode {
  const raw = env[E2E_BACKGROUND_ENV]?.trim().toLowerCase()
  if (raw === '1' || raw === 'true' || raw === 'hidden') return 'hidden'
  if (raw === 'inactive') return 'inactive'
  return 'off'
}

export function resolveHarnessE2eBackgroundMode(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): E2eBackgroundMode {
  if (Object.hasOwn(env, E2E_BACKGROUND_ENV) && env[E2E_BACKGROUND_ENV] !== undefined && env[E2E_BACKGROUND_ENV]!.trim() !== '') {
    return resolveE2eBackgroundMode(env)
  }
  return platform === 'darwin' ? 'hidden' : 'off'
}
