/** Continue the official onboarding in the main window after Desktop setup: the account step and a pending restart. */
import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-account/client'
import { Button, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopOnboardingBridge, DesktopOnboardingSnapshot } from '../setup-onboarding-bridge.ts'
import { ONBOARDING_STYLE_ATTRIBUTE } from './onboarding-style-scope.ts'

/**
 * The main window's part of the onboarding bridge. Desktop setup itself runs in the pre-Host shell
 * window, so this window never submits setup choices.
 */
export type SetupNavigation = PropsRuntime<'onboarding.desktop.before'>['renderNavigation']
export type SetupContent = (snapshot: DesktopOnboardingSnapshot, locale: 'zh' | 'en', finish: DesktopOnboardingBridge['finish'], renderNavigation: SetupNavigation) => ReactNode
type AccountContinuationBridge = DesktopOnboardingBridge

type DesktopOnboardingOwner = PropsRuntime<'onboarding.desktop.before'>

// The product continuation adds this callback to the pinned runtime slot's owner props.
interface RuntimeContinuation extends Pick<PropsRuntime<'onboarding.desktop.runtime'>, 'accountStatus' | 'openLogin' | 'renderSurface' | 'renderNavigation'> {
  onRuntimeReady?: () => void
}

function pendingSnapshot(value: DesktopOnboardingSnapshot | null): DesktopOnboardingSnapshot | null {
  return value?.accountPending || value?.restartPending ? value : null
}

/** Mounted onboarding style scopes; the last one to unmount clears the root mark. */
let styleScopes = 0

/** Marks the document root, activating the onboarding-only stylesheet while this element is mounted. */
export function OnboardingStyleScope(): null {
  useLayoutEffect(() => {
    const root = document.documentElement
    styleScopes += 1
    root.setAttribute(ONBOARDING_STYLE_ATTRIBUTE, '')
    return () => {
      styleScopes -= 1
      if (styleScopes === 0) root.removeAttribute(ONBOARDING_STYLE_ATTRIBUTE)
    }
  }, [])
  return null
}

export function registerDesktopOnboarding(ctx: Context, content: SetupContent = () => null): void {
  const bridge = (window as unknown as { dshDesktopSetup?: AccountContinuationBridge }).dshDesktopSetup
  if (!bridge) return
  ctx.slots.inject('onboarding.desktop.before', () => ctx.slots.register({
    name: 'onboarding.desktop.before',
    children: { 'onboarding.desktop.runtime': { kind: 'single', scope: 'root' } },
    inject: () => ({ bridge, content, zh: ctx.locale.getLocale().active.startsWith('zh') }),
  }, DesktopOnboarding))
}

export function DesktopOnboarding({ bridge, content, zh, renderSurface, renderLoading, renderNavigation, renderSlot, accountStatus, openLogin }: PropsRuntime<'onboarding.desktop.before'> & PropsRenderSlots<'onboarding.desktop.runtime'> & {
  bridge: DesktopOnboardingBridge; content: SetupContent; zh: boolean
}) {
  const [snapshot, setSnapshot] = useState<DesktopOnboardingSnapshot | null>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [accountHandoffFailed, setAccountHandoffFailed] = useState(false)
  const surface = (children: ReactNode) => <>{renderSurface(children)}<OnboardingStyleScope /></>
  const loading = () => <>{renderLoading()}<OnboardingStyleScope /></>
  useEffect(() => {
    let disposed = false
    void bridge.read().then(value => {
      if (disposed) return
      setError('')
      setSnapshot(pendingSnapshot(value))
    }).catch(cause => { if (!disposed) setError(String(cause)) })
    return () => { disposed = true }
  }, [bridge, revision])
  const accountProfile = snapshot?.accountPending && !snapshot.required ? snapshot.profile : undefined
  const restartPending = snapshot?.restartPending === true
  const acknowledgeAccount = useCallback(async (runtimeOwnsSetup = false) => {
    if (accountProfile === undefined) return false
    try {
      await bridge.dismissAccount(accountProfile)
      setSnapshot(restartPending ? pendingSnapshot(await bridge.read()) : null)
      return true
    } catch (cause) {
      if (runtimeOwnsSetup) {
        setAccountHandoffFailed(true)
        setSnapshot(current => current?.profile === accountProfile
          ? pendingSnapshot({ ...current, accountPending: false })
          : current)
      } else {
        setError(String(cause))
      }
      return false
    }
  }, [bridge, accountProfile, restartPending])
  const onRuntimeReady = useCallback(() => { void acknowledgeAccount(true) }, [acknowledgeAccount])
  if (error) return surface(<div role="alert" style={{ padding: 48 }}>
    <p>{error}</p><Button onClick={() => { setError(''); setSnapshot(undefined); refresh(value => value + 1) }}>{zh ? '重试' : 'Retry'}</Button>
  </div>)
  if (snapshot === undefined) return loading()
  if (snapshot?.required) return surface(<div className="dshDesktopSetupContent" data-platform={snapshot.input.platform}>{content(snapshot, zh ? 'zh' : 'en', async (profile, selection) => {
    await bridge.finish(profile, selection)
    if (snapshot.edition === 'desktop') {
      try { setSnapshot(pendingSnapshot(await bridge.read())) }
      catch (cause) { setError(String(cause)) }
    }
    else setSnapshot(selection === undefined ? null : undefined)
  }, renderNavigation)}</div>)

  const runtimeOwner: RuntimeContinuation = { accountStatus, openLogin, renderSurface, renderNavigation,
    onRuntimeReady: accountProfile ? onRuntimeReady : undefined }
  const runtime = renderSlot('onboarding.desktop.runtime', runtimeOwner, {
    fallback: accountProfile ? <DesktopAccountFallback profile={accountProfile} zh={zh} accountStatus={accountStatus}
      acknowledge={acknowledgeAccount} openLogin={openLogin} surface={surface} loading={loading} /> : null,
  })

  const apply = async () => {
    if (busy || !snapshot || !bridge.applyPending) return
    setBusy(true)
    try { await bridge.applyPending(snapshot.profile); setSnapshot(null) }
    catch (cause) { setError(String(cause)) }
    finally { setBusy(false) }
  }
  return <>{runtime}{accountHandoffFailed ? <Toast holdMs={8000}
    text={zh ? '无法保存桌面引导状态。' : 'Could not save desktop onboarding progress.'}
    onDone={() => { setAccountHandoffFailed(false) }} /> : restartPending && !accountProfile ? <Toast tone="success" holdMs={8000}
    text={zh ? '桌面设置已保存，下次重启后生效。' : 'Desktop settings saved. They will take effect after restarting.'}
    actions={[{ label: zh ? '立即重启' : 'Restart now', onClick: () => { void apply() } }]}
    onDone={() => { setSnapshot(null) }} /> : null}</>
}

function DesktopAccountFallback({ profile, zh, accountStatus, acknowledge, openLogin, surface, loading }: Pick<DesktopOnboardingOwner, 'accountStatus' | 'openLogin'> & {
  profile: string
  zh: boolean
  acknowledge: () => Promise<boolean>
  surface: (child: ReactNode) => ReactNode
  loading: () => ReactNode
}) {
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (accountStatus === 'credential-stored') void acknowledge()
  }, [accountStatus, acknowledge])
  if (accountStatus === 'credential-stored') return loading()

  const dismiss = async (login: boolean) => {
    if (busy) return
    setBusy(true)
    if (await acknowledge() && login) openLogin()
    setBusy(false)
  }
  return surface(<section className="dshDesktopAccountSetup" aria-labelledby="desktop-account-title" aria-busy={busy}>
    <div>
      <h1 id="desktop-account-title">{zh ? '桌面设置已完成' : 'Desktop setup is complete'}</h1>
      <p>{zh ? `登录 DeepSeek，开始使用 Profile「${profile}」。` : `Sign in to DeepSeek to get started with Profile “${profile}”.`}</p>
      <p>{zh ? '登录后，如当前 Profile 尚未完成官方引导，将继续进行设置。你也可以在登录窗口中选择使用 API Key，或稍后登录。' : 'After sign-in, any unfinished official setup for this Profile will continue. You can also choose an API key in the sign-in dialog, or sign in later.'}</p>
      {accountStatus === 'error' && <p role="alert">{zh ? '暂时无法读取登录状态，可以稍后在账号菜单中登录。' : 'Account status is unavailable. You can sign in later from the account menu.'}</p>}
      <div className="dshDesktopAccountActions">
        <Button variant="primary" disabled={busy || accountStatus !== 'signed-out'} onClick={() => { void dismiss(true) }}>{zh ? '登录 DeepSeek' : 'Sign in to DeepSeek'}</Button>
        <Button variant="outline" disabled={busy} onClick={() => { void dismiss(false) }}>{zh ? '暂时跳过' : 'Not now'}</Button>
      </div>
    </div>
  </section>)
}
