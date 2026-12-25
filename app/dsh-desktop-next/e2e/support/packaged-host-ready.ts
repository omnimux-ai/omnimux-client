import type { Page } from 'playwright'
import type { DesktopState } from '../../src/desktop-contract.ts'

// Playwright 1.63 checks the truthiness of an async predicate's Promise before
// it resolves. Poll the resolved IPC result instead, including after onboarding.
export async function waitForPackagedHostReady(page: Page, timeoutMs: number): Promise<DesktopState> {
  const deadline = Date.now() + timeoutMs
  const timeoutError = new Error('Packaged Host readiness timed out')
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError), Math.max(0, timeoutMs))
  })
  try {
    while (Date.now() < deadline) {
      const state = await Promise.race([page.evaluate(() => window.desktopNext?.state()), expired])
      if (state?.phase === 'ready') return state
      if (state?.phase === 'error' || state?.phase === 'recovery') {
        throw new Error(`Packaged Host entered ${state.phase} during startup`)
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(250, deadline - Date.now())))
    }
    throw timeoutError
  } finally {
    clearTimeout(timer)
  }
}
