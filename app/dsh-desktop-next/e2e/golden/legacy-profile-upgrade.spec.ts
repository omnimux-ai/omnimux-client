import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { parse } from 'yaml'
import { LEGACY_OMNIMUX_PROFILE } from '../../src/profiles.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession, type GoldenSandbox } from '../support/electron-harness.ts'
import { LEGACY_PROFILE_LOCALE, seedLegacyOmnimuxProfile, SUPPORTED_LEGACY_BUNDLES } from '../support/legacy-profile-fixture.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

let sandbox: GoldenSandbox | undefined
let gateway: ScriptedGateway | undefined
let session: GoldenElectronSession | undefined

afterEach(async () => {
  try {
    await session?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
  } finally {
    session = undefined
    try {
      await gateway?.close()
    } finally {
      gateway = undefined
      await sandbox?.cleanup()
      sandbox = undefined
    }
  }
})

async function verifySelectedProfile(openSession: GoldenElectronSession): Promise<void> {
  await openSession.dismissPreviewNoticeIfPresent()
  const { page } = openSession
  const rail = page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]')
  const skip = page.getByRole('button', { name: /^(?:跳过|Skip)$/u })
  // An unconfigured model source may still show the product guide after the native Profile is adopted.
  await rail.or(skip).filter({ visible: true }).first().waitFor({ timeout: 30_000 })
  if (await skip.isVisible()) await skip.click({ timeout: 10_000 })
  await rail.locator('[data-omnimux-rail-item="projects"]').waitFor({ timeout: 15_000 })
  await rail.locator('[data-omnimux-rail-item="assets"]').waitFor({ timeout: 15_000 })
  // The rail can appear before the first session. Its onboarding handoff closes
  // open settings, so verify the selected Profile from the restored workbench.
  await page.locator('[data-conversation-session] [data-composer-card] [contenteditable="true"]')
    .first().waitFor({ state: 'visible', timeout: 15_000 })
  await rail.locator('[data-omnimux-rail-item="settings"]').click({ timeout: 15_000 })
  await page.getByRole('menuitem').filter({ hasText: /^(?:设置|Settings)/u }).first().click({ timeout: 10_000 })

  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /^(?:桌面设置|Desktop settings)$/u }).click({ timeout: 15_000 })
  await dialog.getByRole('tab', { name: /^(?:环境数据|Profiles)$/u }).click({ timeout: 10_000 })
  const choices = dialog.getByRole('tabpanel', { name: /^(?:环境数据|Profiles)$/u }).getByRole('radiogroup')
  await choices.getByRole('radio', { name: /^omnimux\b/u, checked: true }).waitFor({ timeout: 15_000 })
}

it('adopts and migrates the legacy OmniMux Profile and keeps it selected after restart', async () => {
  sandbox = createGoldenSandbox('legacy-profile-upgrade')
  const fixture = seedLegacyOmnimuxProfile(sandbox.desktopNextHome)
  gateway = await ScriptedGateway.start()

  for (const boot of ['first-launch', 'restart']) {
    session = await launchGoldenElectron(sandbox, {
      profileMode: 'historical-upgrade',
      gatewayBaseUrl: gateway.baseUrl,
      env: { OMNIMUX_BASE_URL: `${gateway.baseUrl}/v1` },
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    try {
      expect(JSON.parse(readFileSync(fixture.selectionPath, 'utf8'))).toEqual({
        version: 1,
        active: LEGACY_OMNIMUX_PROFILE,
      })
      const manifest = JSON.parse(readFileSync(fixture.manifestPath, 'utf8'))
      expect(manifest.dsh.desktopNextOnboarding).toEqual({ version: 1, outcome: 'skipped' })
      expect(manifest.dsh.profile.bundles).toEqual(SUPPORTED_LEGACY_BUNDLES)
      expect(manifest.dependencies).toEqual({})
      const patches = parse(readFileSync(fixture.patchPath, 'utf8')) as Array<{ id?: string; config?: { preference?: string } }>
      expect(patches.filter(row => row.id === 'locale').map(row => row.config?.preference)).toEqual([LEGACY_PROFILE_LOCALE])
      await verifySelectedProfile(session)
      expect(gateway.getUnexpectedRequests()).toEqual([])
    } catch (error) {
      const artifactDir = await session.captureFailureArtifacts(`legacy-profile-upgrade-${boot}`)
      throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
    }
    await session.close()
    session = undefined
  }
})
