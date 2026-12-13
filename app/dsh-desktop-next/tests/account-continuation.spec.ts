import { afterEach, expect, it, vi } from 'vitest'
import { OnboardingStyleScope, registerDesktopOnboarding } from '../src/client/onboarding.tsx'
import { ONBOARDING_STYLE_ATTRIBUTE } from '../src/client/onboarding-style-scope.ts'

const hooks = vi.hoisted(() => ({ values: [] as unknown[], setters: [] as ReturnType<typeof vi.fn>[], effects: [] as (() => unknown)[], layoutEffects: [] as (() => unknown)[] }))
// Vitest aliases these shared peers to Next's installed copies.
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useCallback: (callback: unknown) => callback,
  useState: () => {
    const setter = vi.fn()
    hooks.setters.push(setter)
    return [hooks.values.shift(), setter]
  },
  useEffect: (effect: () => unknown) => { hooks.effects.push(effect) },
  useLayoutEffect: (effect: () => unknown) => { hooks.layoutEffects.push(effect) },
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({ Button: 'button', Toast: 'official-toast' }))
afterEach(() => { vi.unstubAllGlobals() })

function fixture(signedIn: boolean, required = false, failDismiss = false, overrides = {}) {
  const snapshot = { profile: 'work', required, accountPending: !required, edition: 'desktop', restartPending: false, input: { platform: 'darwin' }, ...overrides }
  hooks.values = [snapshot, '', 0, false, false]; hooks.setters = []; hooks.effects = []
  const bridge = {
    read: vi.fn(async (): Promise<typeof snapshot | null> => snapshot), finish: vi.fn(async () => {}),
    dismissAccount: vi.fn(async () => { if (failDismiss) throw new Error('save failed') }),
    applyPending: vi.fn(async () => {}),
  }
  vi.stubGlobal('window', { dshDesktopSetup: bridge })
  let Component: (props: any) => any = () => null
  const ctx = { slots: {
    inject: (_name: string, callback: () => void) => callback(),
    register: (_options: unknown, component: typeof Component) => { Component = component },
  } }
  const content = vi.fn((..._args: any[]) => 'Original wizard')
  registerDesktopOnboarding(ctx as any, content)
  const openLogin = vi.fn(), renderNext = vi.fn(), renderLoading = vi.fn(() => 'Loading')
  const renderSlot = vi.fn((name: string, owner: unknown, options: { fallback?: unknown }) => ({ name, owner, fallback: options.fallback }))
  const props = { bridge, content, zh: true, accountStatus: (overrides as { accountStatus?: string }).accountStatus ?? (signedIn ? 'credential-stored' : 'signed-out'),
    openLogin, renderNext, renderLoading, renderSlot, renderNavigation: vi.fn(), renderSurface: (value: unknown) => value }
  const result = Component(props)
  const renderWithSnapshot = (value: unknown) => {
    hooks.values = [value, '', 0, false, false]
    return Component(props)
  }
  const renderFallback = () => {
    const fallback = result.props.children[0].fallback
    return fallback.type(fallback.props)
  }
  return { bridge, content, openLogin, result, snapshot, renderNext, renderSlot, renderWithSnapshot, renderFallback }
}

it('hands a Profile with no Desktop setup pending to the runtime slot', async () => {
  const view = fixture(false)
  view.bridge.read.mockResolvedValue(null)
  hooks.effects[0]!()
  await vi.waitFor(() => expect(hooks.setters[0]).toHaveBeenCalledWith(null))
  expect(view.renderWithSnapshot(null).props.children[0]).toMatchObject({ name: 'onboarding.desktop.runtime', fallback: null })
  expect(view.renderSlot).toHaveBeenCalledWith('onboarding.desktop.runtime', expect.objectContaining({
    accountStatus: 'signed-out',
    openLogin: view.openLogin,
  }), { fallback: null })
  expect(view.renderNext).not.toHaveBeenCalled()
})

it('hands an explicitly skipped Desktop setup to the runtime slot', async () => {
  const view = fixture(false, true)
  view.bridge.read.mockResolvedValue({ ...view.snapshot, required: false, accountPending: false })
  await view.content.mock.calls[0]![2]('work')
  expect(view.bridge.finish).toHaveBeenCalledWith('work', undefined)
  expect(hooks.setters[0]).toHaveBeenCalledWith(null)
  expect(view.renderWithSnapshot(null).props.children[0]).toMatchObject({ name: 'onboarding.desktop.runtime', fallback: null })
  expect(view.renderSlot).toHaveBeenCalledWith('onboarding.desktop.runtime', expect.any(Object), { fallback: null })
  expect(view.renderNext).not.toHaveBeenCalled()
})

it('hands an already signed-in Profile to the runtime slot without showing login', async () => {
  const view = fixture(true)
  expect(view.renderFallback().props.children[0]).toBe('Loading')
  hooks.effects[1]!()
  await vi.waitFor(() => expect(hooks.setters[0]).toHaveBeenCalledWith(null))
  expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('work')
  expect(view.openLogin).not.toHaveBeenCalled()
})

it('retains the continuation if acknowledging an already signed-in Profile fails', async () => {
  const view = fixture(true, false, true)
  view.renderFallback()
  hooks.effects[1]!()
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith('Error: save failed'))
  expect(hooks.setters[0]).not.toHaveBeenCalledWith(null)
  expect(view.openLogin).not.toHaveBeenCalled()
})

it('does not acknowledge an unsigned account or interrupt the original Desktop wizard', () => {
  const view = fixture(false, true)
  expect(view.renderSlot).not.toHaveBeenCalled()
  expect(view.content).toHaveBeenCalledOnce()
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
  expect(view.openLogin).not.toHaveBeenCalled()
})

it('continues Desktop setup in the same renderer without applying or restarting', async () => {
  const view = fixture(false, true)
  const next = { ...view.snapshot, required: false, accountPending: true, restartPending: true }
  view.bridge.read.mockResolvedValue(next)
  await view.content.mock.calls[0]![2]('work', { market: 'disabled' })
  expect(view.bridge.finish).toHaveBeenCalledWith('work', { market: 'disabled' })
  expect(hooks.setters[0]).toHaveBeenCalledWith(next)
  expect(view.bridge.applyPending).not.toHaveBeenCalled()
})

it('retries reading after a successful save without submitting the wizard again', async () => {
  const view = fixture(false, true)
  view.bridge.read.mockRejectedValue(new Error('read failed'))
  await expect(view.content.mock.calls[0]![2]('work', {})).resolves.toBeUndefined()
  expect(hooks.setters[1]).toHaveBeenCalledWith('Error: read failed')
  expect(view.bridge.finish).toHaveBeenCalledOnce()
})

it('keeps Next waiting for its existing Host restart', async () => {
  const view = fixture(false, true, false, { edition: 'next' })
  await view.content.mock.calls[0]![2]('work', {})
  expect(hooks.setters[0]).toHaveBeenCalledWith(undefined)
  expect(view.bridge.read).not.toHaveBeenCalled()
})

it('retains pending application while an already signed-in user continues the runtime flow', async () => {
  const view = fixture(true, false, false, { restartPending: true })
  const next = { ...view.snapshot, accountPending: false }
  view.bridge.read.mockResolvedValue(next)
  view.renderFallback()
  hooks.effects[1]!()
  await vi.waitFor(() => expect(hooks.setters[0]).toHaveBeenCalledWith(next))
  expect(view.bridge.applyPending).not.toHaveBeenCalled()
})

it('applies saved settings only when the user explicitly requests the final restart', async () => {
  const view = fixture(false, false, false, { accountPending: false, restartPending: true })
  expect(view.renderSlot).toHaveBeenCalledWith('onboarding.desktop.runtime', expect.any(Object), { fallback: null })
  expect(view.renderNext).not.toHaveBeenCalled()
  expect(view.bridge.applyPending).not.toHaveBeenCalled()
  expect(view.result.props.children[1].type).toBe('official-toast')
  view.result.props.children[1].props.actions[0].onClick()
  await vi.waitFor(() => expect(view.bridge.applyPending).toHaveBeenCalledExactlyOnceWith('work'))
})

/** Collect every string rendered into a React element tree. */
function text(node: any): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join(' ')
  return text(node.props?.children)
}
/** Find the first element whose props satisfy a predicate. */
function find(node: any, match: (props: any) => boolean): any {
  if (!node || typeof node !== 'object') return undefined
  if (Array.isArray(node)) { for (const child of node) { const hit = find(child, match); if (hit) return hit } return undefined }
  if (node.props && match(node.props)) return node
  return find(node.props?.children, match)
}

it('uses the runtime slot after native setup even with a stored DeepSeek credential', async () => {
  const view = fixture(true, false, false, { edition: 'next' })
  expect(view.result).toMatchObject({ props: { children: [expect.objectContaining({
    name: 'onboarding.desktop.runtime', owner: expect.objectContaining({ onRuntimeReady: expect.any(Function) }),
  }), null] } })
  expect(view.bridge.dismissAccount).not.toHaveBeenCalled()
  const { owner } = view.result.props.children[0]
  owner.onRuntimeReady()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('work'))
  expect(view.openLogin).not.toHaveBeenCalled()
})

it('keeps the OmniMux continuation visible when clearing the Desktop handoff fails', async () => {
  const view = fixture(false, false, true, { edition: 'next' })
  view.result.props.children[0].owner.onRuntimeReady()
  await vi.waitFor(() => expect(view.bridge.dismissAccount).toHaveBeenCalledOnce())
  expect(hooks.setters[1]).not.toHaveBeenCalled()
  expect(hooks.setters[0]).toHaveBeenCalledOnce()
  expect(hooks.setters[0]!.mock.calls[0]![0](view.snapshot)).toBeNull()
  expect(hooks.setters[4]).toHaveBeenCalledWith(true)
  expect(view.openLogin).not.toHaveBeenCalled()
})

it('opens the DeepSeek account only from the fallback page', async () => {
  const view = fixture(false)
  const fallback = view.renderFallback()
  expect(text(fallback)).toContain('登录 DeepSeek')
  find(fallback, props => props.variant === 'primary').props.onClick()
  await vi.waitFor(() => expect(view.openLogin).toHaveBeenCalledOnce())
})

it('dismisses the official toast without restarting or discarding saved settings', () => {
  const view = fixture(false, false, false, { accountPending: false, restartPending: true })
  view.result.props.children[1].props.onDone()
  expect(hooks.setters[0]).toHaveBeenCalledWith(null)
  expect(view.bridge.applyPending).not.toHaveBeenCalled()
  expect(view.bridge.finish).not.toHaveBeenCalled()
})

it('activates the onboarding-only styles with Desktop content and its loading state, not the official flow', () => {
  const marked = (node: any) => node?.props?.children?.[1]?.type === OnboardingStyleScope
  expect(marked(fixture(false).renderFallback())).toBe(true)
  expect(marked(fixture(true).renderFallback())).toBe(true)
  expect(marked(fixture(false, true).result)).toBe(true)
  const official = fixture(false, false, false, { accountPending: false, restartPending: true })
  expect(marked(official.result)).toBe(false)
  expect(official.renderWithSnapshot(null).props.children[0]).toMatchObject({ name: 'onboarding.desktop.runtime', fallback: null })
})

it('keeps the root mark until the last onboarding style scope unmounts', () => {
  const attributes = new Set<string>()
  vi.stubGlobal('document', { documentElement: {
    setAttribute: (name: string) => { attributes.add(name) },
    removeAttribute: (name: string) => { attributes.delete(name) },
  } })
  hooks.layoutEffects = []
  expect(OnboardingStyleScope()).toBeNull()
  OnboardingStyleScope()
  const [first, second] = hooks.layoutEffects.map(effect => effect() as () => void)
  expect(attributes.has(ONBOARDING_STYLE_ATTRIBUTE)).toBe(true)
  first!()
  expect(attributes.has(ONBOARDING_STYLE_ATTRIBUTE)).toBe(true)
  second!()
  expect(attributes.has(ONBOARDING_STYLE_ATTRIBUTE)).toBe(false)
})

it('property #493: pending account setup uses the runtime slot until readiness regardless of stored credential or restart status', async () => {
  for (const accountStatus of ['signed-out', 'credential-stored', 'error']) {
    for (const restartPending of [false, true]) {
      for (const failedWrite of [false, true]) {
        const view = fixture(false, false, failedWrite, { edition: 'next', accountStatus, restartPending })
        const next = { ...view.snapshot, accountPending: false }
        view.bridge.read.mockResolvedValue(next)
        const owner = view.result.props.children[0]?.owner
        expect(owner).toEqual(expect.objectContaining({ accountStatus, onRuntimeReady: expect.any(Function) }))
        expect(view.bridge.dismissAccount).not.toHaveBeenCalled()

        owner.onRuntimeReady()
        await vi.waitFor(() => expect(hooks.setters[0]).toHaveBeenCalled())
        expect(view.bridge.dismissAccount).toHaveBeenCalledExactlyOnceWith('work')
        expect(view.openLogin).not.toHaveBeenCalled()
        expect(view.bridge.applyPending).not.toHaveBeenCalled()
        if (failedWrite) {
          expect(hooks.setters[4]).toHaveBeenCalledWith(true)
          expect(hooks.setters[0]!.mock.calls[0]![0](view.snapshot)).toEqual(restartPending ? next : null)
        } else {
          expect(hooks.setters[0]).toHaveBeenCalledWith(restartPending ? next : null)
        }
      }
    }
  }
})
