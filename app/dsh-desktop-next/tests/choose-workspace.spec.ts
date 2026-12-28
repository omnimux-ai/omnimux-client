import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { ensureWorkspaceComposer } from '../e2e/support/choose-workspace.ts'

type Target = 'chooser' | 'default' | 'editor'

// Playwright resolves a locator again for every action. Restore can replace
// a menu control after the visibility check but before that action runs.
function workspace(initial: Target, restoreBefore?: Target, openEditor = true) {
  let visible: Target | undefined = initial
  const clicks: Target[] = []
  function locator(target: Target, alternative?: Target) {
    function assertVisible() {
      if (!visible || (visible !== target && visible !== alternative)) {
        throw new Error(`Waiting for ${target} with ${visible} visible`)
      }
    }
    return {
      target,
      first() { return this },
      filter() { return this },
      or(other: { target: Target }) { return locator(target, other.target) },
      async waitFor() { assertVisible() },
      async isVisible() { return visible === target },
      async click() {
        if (restoreBefore && visible === restoreBefore) visible = 'editor'
        assertVisible()
        clicks.push(visible!)
        if (visible === 'chooser') visible = 'default'
        else if (visible === 'default') visible = openEditor ? 'editor' : undefined
      },
    }
  }
  const page = {
    locator: (selector: string) => locator(selector.includes('contenteditable') ? 'editor' : 'chooser'),
    getByRole: () => locator('default'),
  } as unknown as Page
  return { page, clicks }
}

it('leaves an open session untouched and selects the default workspace only when needed', async () => {
  const active = workspace('editor')
  await ensureWorkspaceComposer(active.page)
  expect(active.clicks).toEqual([])
  const fresh = workspace('chooser')
  await ensureWorkspaceComposer(fresh.page)
  expect(fresh.clicks).toEqual(['chooser', 'default'])
})

it.each(['chooser', 'default'] as const)('keeps a session restored just before clicking %s', async target => {
  const { page, clicks } = workspace('chooser', target)
  await ensureWorkspaceComposer(page)
  expect(clicks).not.toContain(target)
})

it('fails if workspace selection never produces an editor', async () => {
  const { page } = workspace('chooser', undefined, false)
  await expect(ensureWorkspaceComposer(page)).rejects.toThrow('Waiting for editor')
})
