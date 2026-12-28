import type { Page } from 'playwright'

/** A fresh session needs a workspace. A restored session already has an editor. */
export async function ensureWorkspaceComposer(page: Page): Promise<void> {
  const timeout = 25_000
  const editor = page.locator('[data-composer-card] [contenteditable="true"]:visible').first()
  const chooser = page.locator('button[aria-haspopup="menu"]:visible').filter({ hasText: /^(?:选择工作区|Choose workspace)$/u })
  const defaultWorkspace = page.getByRole('menuitem', { name: /^(?:默认工作区|Default workspace)$/u })
  for (const control of [chooser, defaultWorkspace]) {
    // Restoration can remove the control between the visibility check and
    // Playwright's click. In that case focus the restored editor instead.
    const target = editor.or(control).first()
    await target.waitFor({ state: 'visible', timeout })
    if (await editor.isVisible()) return
    await target.click({ timeout })
  }
  await editor.waitFor({ state: 'visible', timeout })
}
