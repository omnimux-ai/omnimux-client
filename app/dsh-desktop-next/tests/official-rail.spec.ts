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

// Invoke the menu callback and hook as shipped, including the installed account bridge.
function mountAccount(logout: () => Promise<unknown>) {
  const source = sourceOf('settings-account')
  const hook = source.slice(source.indexOf('const OMNIMUX_ACCOUNT_EMPTY'), source.indexOf('function AccountMenu('))
  const select = source.slice(source.indexOf('const selectMenuItem='), source.indexOf('const dismissSignInNotice='))
  const requestSignOut = vi.fn()
  const setLogoutNotice = vi.fn()
  const setState = vi.fn()
  const setBusy = vi.fn()
  const avatar = Promise.withResolvers<{ uri: string }>()
  const fetch = vi.fn(async (url: string) => ({ ok: false, json: async () => null, url }))
  const getStatus = vi.fn().mockResolvedValue({ ok: true, body: { logged_in: true, username: 'Fixture' } })
  const readAvatar = vi.fn(() => avatar.promise)
  const menu = runInNewContext(`${hook}
    const omnimux = useOmnimuxAccount()
    ${select}
    ;({ selectMenuItem, omnimux })`, {
    window: { __omnimuxAuth: { getStatus, logout }, addEventListener: vi.fn() },
    react: {
      useState: (value: unknown) => [value, setState],
      useRef: (current: unknown) => ({ current }),
      useEffect: (effect: () => void) => effect(),
      useCallback: (cb: unknown) => cb,
    },
    fetch: (url: string) => url === '/omnimux/avatar' ? { ok: true, json: readAvatar } : fetch(url),
    setOpen: vi.fn(), busy: false, setBusy, setLogoutNotice, requestSignOut,
    beginSignIn: vi.fn(), contactUs: vi.fn(), openSettings: vi.fn(),
  })
  return { menu, getStatus, avatar, readAvatar, setState, setLogoutNotice, requestSignOut, setBusy, fetch }
}

it.each(['response', 'network'])('isolates a failed OmniMux logout (%s) from native sign-out', async kind => {
  const logout = vi.fn(async () => {
    if (kind === 'network') throw new Error('offline')
    return { ok: false, status: 503 }
  })
  const state = mountAccount(logout)
  state.menu.selectMenuItem('omnimux-signout')
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(state.requestSignOut).not.toHaveBeenCalled()
  expect(logout).toHaveBeenCalledOnce()
  expect(state.fetch).not.toHaveBeenCalled()
  expect(state.setLogoutNotice).toHaveBeenCalledOnce()
  expect(state.getStatus).toHaveBeenCalledTimes(2)
  expect(state.getStatus).toHaveBeenLastCalledWith(false)
  expect(state.setBusy).toHaveBeenLastCalledWith(false)
  state.menu.selectMenuItem('signout')
  expect(state.requestSignOut).toHaveBeenCalledOnce()
})

it('does not let a late avatar restore a signed-out account', async () => {
  const logout = vi.fn(async () => ({ ok: true, body: { logged_in: false } }))
  const state = mountAccount(logout)
  await vi.waitFor(() => expect(state.readAvatar).toHaveBeenCalledOnce())
  state.getStatus.mockResolvedValue({ ok: true, body: { logged_in: false } })
  state.menu.selectMenuItem('omnimux-signout')
  await new Promise<void>(resolve => setImmediate(resolve))
  state.avatar.resolve({ uri: 'late' })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(state.setState).toHaveBeenLastCalledWith({ loggedIn: false, avatarUri: null, name: null })
  expect(logout).toHaveBeenCalledOnce()
  expect(state.requestSignOut).not.toHaveBeenCalled()
  expect(state.setLogoutNotice.mock.calls).toEqual([[0]])
})
