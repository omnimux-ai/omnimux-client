import type { Page } from 'playwright'

/** A fresh Alpha.2 session has no editor until a workspace is chosen. Keep any current session intact. */
export async function ensureWorkspaceComposer(page: Page): Promise<void> {
  const timeout = 25_000
  const editor = page.locator('[data-composer-card] [contenteditable="true"]:visible').first()
  const chooser = page.locator('button[aria-haspopup="menu"]:visible').filter({ hasText: /^(?:选择工作区|Choose workspace)$/u })
  await editor.or(chooser).first().waitFor({ state: 'visible', timeout })
  if (await editor.isVisible()) return
  await chooser.click({ timeout })
  await page.getByRole('menuitem', { name: /^(?:默认工作区|Default workspace)$/u }).click({ timeout })
  await editor.waitFor({ state: 'visible', timeout })
}
