/** Exercise the functions shipped by both installed DSH menu bundles, without a real profile. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

function sourceOf(name: string) {
  return readFileSync(createRequire(import.meta.url).resolve(`@deepseek-ai/dsh-client-ui-${name}/client`), 'utf8')
}

it.each([['sidebar', 'more'], ['settings-account', 'settings']])('returns focus to the current visible %s rail trigger', (pkg, item) => {
  const source = sourceOf(pkg)
  // Native Menu also checks returnFocus() before dismissing a portal anchored in an inert drawer.
  const declaration = source.match(/function desktopRailTrigger\(\)\s*\{[^}]+\}/)?.[0]
  expect(source).toContain('returnFocus:desktopRailTrigger')
  expect(declaration).toBeDefined()
  const document = { querySelector: vi.fn() }
  const resolve = runInNewContext(`(${declaration})`, { document })
  const first = {}, replacement = {}
  document.querySelector.mockReturnValueOnce(first).mockReturnValueOnce(replacement).mockReturnValue(null)
  expect(resolve()).toBe(first)
  expect(document.querySelector).toHaveBeenCalledWith(`html[data-omnimux-nav-rail-active="1"] #omnimux-nav-rail [data-omnimux-rail-item="${item}"]`)
  expect(resolve()).toBe(replacement)
  expect(resolve()).toBeNull()
})

function accountReader(getStatus: () => Promise<unknown>) {
  const source = sourceOf('settings-account')
  const account = source.slice(source.indexOf('function omnimuxAuthGlobal('), source.indexOf('async function readOmnimuxAvatar('))
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ logged_in: false }) }))
  const read = runInNewContext(`${account}\nreadOmnimuxStatus`, { window: { __omnimuxAuth: { getStatus } }, fetch })
  return { read, fetch }
}

it.each([true, false])('uses the OmniMux status response body and boolean verification flag (%s)', async verified => {
  const body = { logged_in: verified, display_name: 'Fixture' }
  const getStatus = vi.fn(async () => ({ ok: true, status: 200, body }))
  const { read, fetch } = accountReader(getStatus)
  expect(await read(verified)).toEqual(body)
  expect(getStatus).toHaveBeenCalledWith(verified)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([{ ok: false, body: { logged_in: true } }, { ok: true, body: {} }, null])('rechecks the local Host for unusable bridge responses %j', async result => {
  const { read, fetch } = accountReader(async () => result)
  expect(await read(true)).toEqual({ logged_in: false })
  expect(fetch).toHaveBeenCalledWith('/omnimux/auth/status?verify=1', expect.anything())
})
