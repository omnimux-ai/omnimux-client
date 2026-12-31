import { createElement, useEffect, useState, useSyncExternalStore } from 'react'
import { mountSessionPrefill } from './session-prefill/mount.js'
/** Registers OmniMux profile in Settings and Apps under 新会话. */
import { NS } from './locales.js'
import { isSharedModelSettingsDetailSubject } from './model-settings-section.js'
import { getSnapshot as getAuthGateSnapshot, setRuntimeChoiceReader, subscribe as subscribeAuthGate } from './auth-gate.js'
import { NativeRuntimeSetup } from './NativeRuntimeSetup.jsx'
import { installSettingsValueReader } from './settings-value-reader.js'
import { getSnapshot as getQuotaGateSnapshot, installQuotaGlobal, subscribe as subscribeQuotaGate } from './quota-gate.js'
import { SidebarUpdateAction } from './SidebarUpdateAction.jsx'
import { getStatusCached } from './api.js'
import { installHubChrome } from './chrome.js'
import { installWorkbenchGlobal } from './workbench.js'
import { STYLES_ID, injectHubStyles } from './styles.js'
import { ensureSidebarGuideScrollChrome, removeSidebarGuideScrollChrome } from './sidebar-guide-scroll.js'
import { HeroBrandMark } from './HeroBrandMark.jsx'
import { installHeroBrandSlot } from './hero-brand.js'
import { installStatsLineShadow } from './stats-line-shadow.js'
import { AttachmentTray } from './attachments/AttachmentTray.tsx'
import { createClipComposer } from './attachments/clipComposer.js'
import { registerClipMentionSource } from './attachments/clipMentionSource.ts'
import { getGlobalAttachmentStore } from '@omnimux/client-shared/attachments-store'
import { registerMaterialMentionSource } from './attachments/materialMentionSource.ts'
import { createEventsClient, installHubEventsGlobal } from './events-client.js'
import { createGenerationFeedback } from './media-viewer/generation-feedback.js'
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store'
import { installWebSocketHmr } from '../hmr/client.js'
import { installComposerAddCapture } from './composer-add/install.js'
import { installComposerAddCommands } from './composer-add/commands.js'
import { createAttachmentAdmission } from './composer-add/attachment-admission.js'
import { AttachmentSubmitBridge } from './composer-add/AttachmentSubmitBridge.jsx'
import { installAgentPresetsI18n } from './agent-presets-i18n.js'
import { installSessionCopyI18n } from './session-copy-i18n.js'
import { installCommandsI18n } from './composer-commands-i18n.js'
import { installExploreMoreMenu } from './explore-more-menu.jsx'
import { installGuideMoreMenu } from './guide-more-menu.jsx'
import { ComposerModeTabs } from './composer-mode/ComposerModeTabs.jsx'
import { ComposerQuickShortcuts, ComposerQuickShortcutControls } from './composer-quick-shortcuts/ComposerQuickShortcuts.jsx'
import { ExpertBootstrapBar } from './composer-quick-shortcuts/ExpertBootstrapBar.jsx'
import { registerLinkTriggerSource } from './attachments/linkTriggerSource.ts'
import { installUserMessageLinkEnhancer } from './attachments/userMessageLinkEnhancer.ts'
import { installUserMessageAttachmentsEnhancer } from './attachments/userMessageAttachmentsEnhancer.ts'
import { installAssistantMessageMediaEnhancer } from './attachments/assistantMessageMediaEnhancer.ts'
import { installPromptFenceGenerate } from './attachments/promptFenceGenerate.ts'
import { getSubmittedCanvasText, subscribeSubmittedCanvasText } from './attachments/useCommentAttachment.ts'
import { getUiContext } from './workbench/context.js'
import { currentSessionId } from './workbench/host-adapter.js'
import { readActiveSkill, subscribeSkillChanged } from '@omnimux/client-shared/skill-event'
import { findReplicateAttachment, shouldReleaseReplicateAttachments } from '@omnimux/client-shared/replicate-linkage'
import { installGlobalReferenceApi } from './reference/index.ts'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { ensureAccentTokens, ensureMotionTokens } from 'dsh-ui-kit/tokens'
import { getCachedPickersChunk, loadPickersChunk, makeLazyPickersView } from './lazy-pickers-loader.js'
import { OMNIMUX_CREATIVE_BRIEF_KIND, getGlobalCreativeBriefStore } from './creative-question/store.js'
import { NeedsYouIsland } from './creative-question/NeedsYouIsland.jsx'
import { OMNIMUX_APPROVAL_KIND, getGlobalInteractiveConfirmStore } from './interactive-confirm/store.js'
import { RewindActionButton } from './rewind/RewindActionButton.jsx'
import { getGlobalRewindStore } from './rewind/store.js'
import { ComposerSwitcherTrigger } from './composer-switcher/ComposerSwitcherTrigger.jsx'
import { ComposerAuthChip } from './composer-switcher/ComposerAuthChip.jsx'

const OMNIMUX_SOCIAL_TOOLVIEW_KEYS = Object.freeze([
  'omnimux_x_search', 'omnimux_x_posts', 'omnimux_x_tweet',
  'omnimux_tiktok_search', 'omnimux_tiktok_posts', 'omnimux_tiktok_video',
  'omnimux_instagram_search', 'omnimux_instagram_posts', 'omnimux_instagram_post',
  'omnimux_youtube_search', 'omnimux_youtube_posts', 'omnimux_youtube_video',
  'omnimux_social_data', 'omnimux_inspiration_list', 'omnimux_inspiration_get',
])

const chunkCache = new Map()
const chunkPromises = new Map()
function loadHubChunk(spec) {
  if (chunkCache.has(spec)) return Promise.resolve(chunkCache.get(spec))
  let pending = chunkPromises.get(spec)
  if (!pending) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error(`omnimux: lazy chunk loader unavailable for ${spec}`))
    pending = Promise.resolve()
      .then(() => loader(spec))
      .then((mod) => { chunkCache.set(spec, mod); return mod })
      .catch((err) => { chunkPromises.delete(spec); throw err })
    chunkPromises.set(spec, pending)
  }
  return pending
}

function makeLazyHubView(spec, exportName, { fallback = false } = {}) {
  return function LazyHubView(props) {
    const [state, setState] = useState(() => ({ mod: chunkCache.get(spec) ?? null, error: null }))
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      if (state.mod) return undefined
      let cancelled = false
      loadHubChunk(spec)
        .then((mod) => { if (!cancelled) setState({ mod, error: null }) })
        .catch((error) => { if (!cancelled) setState({ mod: null, error }) })
      return () => { cancelled = true }
    }, [state.mod, attempt])
    const Comp = state.mod?.[exportName]
    if (!Comp) {
      if (!fallback) return null
      return createElement(
        'div',
        { role: state.error ? 'alert' : 'status', style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', padding: '24px', color: 'var(--dsw-alias-label-secondary)' } },
        state.error
          ? [createElement('span', { key: 'm' }, '加载失败'), createElement('button', { key: 'r', type: 'button', onClick: () => { setState({ mod: null, error: null }); setAttempt((n) => n + 1) } }, '重试')]
          : null,
      )
    }
    return createElement(Comp, props)
  }
}

const ProfileSection = makeLazyHubView('./client.settings.js', 'ProfileSection', { fallback: true })
const DshPluginsSection = makeLazyHubView('./client.settings.js', 'DshPluginsSection', { fallback: true })
const ReferenceStorageSection = makeLazyHubView('./client.settings.js', 'ReferenceStorageSection', { fallback: true })
const FfmpegSettingsSection = makeLazyHubView('./client.settings.js', 'FfmpegSettingsSection', { fallback: true })
const ModelsSettingsCard = makeLazyHubView('./client.settings.js', 'ModelsSettingsCard', { fallback: true })
const LazySocialToolView = makeLazyPickersView('OmnimuxSocialToolView')
const LazyApprovalComposer = makeLazyPickersView('OmnimuxApprovalComposer')
const LazyRewindConfirmDialog = makeLazyPickersView('RewindConfirmDialog')

function LazySocialConnectActionCard(props) {
  const [state, setState] = useState(() => ({ mod: getCachedPickersChunk(), error: null }))
  useEffect(() => {
    if (state.mod) return undefined
    let cancelled = false
    loadPickersChunk()
      .then((mod) => { if (!cancelled) setState({ mod, error: null }) })
      .catch((error) => {
        console.debug?.('[omnimux:social-connect-card] pickers chunk load failed:', error instanceof Error ? error.message : String(error))
        if (!cancelled) setState({ mod: null, error })
      })
    return () => { cancelled = true }
  }, [state.mod])
  const Comp = state.mod?.SocialConnectActionCard
  if (Comp) return createElement(Comp, props)
  if (state.error) return props.fallback
  return createElement('div', { role: 'status' }, props.summary)
}
function LazyFailedSendRecoveryBar(props) {
  const promptError = typeof props?.useSession === 'function'
    ? (props.useSession((s) => s.promptError) ?? null)
    : (props?.session?.promptError ?? null)
  const active = Boolean(promptError && promptError.op !== 'stop')
  const [mod, setMod] = useState(() => getCachedPickersChunk())
  useEffect(() => {
    if (!active || mod) return undefined
    let cancelled = false
    loadPickersChunk()
      .then((m) => { if (!cancelled) setMod(m) })
      .catch((err) => {
        console.debug?.('[omnimux:failure-recovery] lazy send bar load failed:', err?.message ?? String(err))
      })
    return () => { cancelled = true }
  }, [active, mod])
  if (!active || !mod?.FailedSendRecoveryBar) return null
  return createElement(mod.FailedSendRecoveryBar, props)
}

function LazyTurnFailureRecoveryCard(props) {
  const [mod, setMod] = useState(() => getCachedPickersChunk())
  useEffect(() => {
    if (mod) return undefined
    let cancelled = false
    loadPickersChunk()
      .then((m) => { if (!cancelled) setMod(m) })
      .catch((err) => {
        // Keep the minimal fallback error line visible if the lazy chunk fails.
        console.debug?.('[omnimux:failure-recovery] lazy pickers load failed:', err?.message ?? String(err))
      })
    return () => { cancelled = true }
  }, [mod])
  const Comp = mod?.TurnFailureRecoveryCard
  if (Comp) return createElement(Comp, props)
  const turnData = props?.node?.data && typeof props.node.data === 'object' ? props.node.data : props?.node
  const fallbackText = typeof turnData?.message === 'string' && turnData.message.trim()
    ? turnData.message.trim()
    : (typeof props?.t === 'function' ? props.t('failureRecovery.genericTitle') : '')
  return createElement(
    'div',
    { className: 'omx-fr-hist', role: 'status' },
    createElement('div', { className: 'omx-fr-hist-row' },
      createElement('span', { className: 'omx-fr-dot omx-fr-dot--error', 'aria-hidden': 'true' }),
      createElement('span', { className: 'omx-fr-hist-text' }, fallbackText),
    ),
  )
}

function RewindDialogHost({ t, openSession }) {
  const store = getGlobalRewindStore()
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  if (!snapshot?.request) return null
  return createElement(LazyRewindConfirmDialog, {
    request: snapshot.request,
    t,
    openSession,
    store,
  })
}

function QuotaNoticeSuppressor({ dismiss }) {
  useEffect(() => { dismiss?.() }, [dismiss])
  return null
}

function LoginGate(props) {
  const gate = useSyncExternalStore(subscribeAuthGate, getAuthGateSnapshot, getAuthGateSnapshot)
  const [mod, setMod] = useState(() => getCachedPickersChunk())
  const [error, setError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const visible = Boolean(gate?.phase && gate.phase !== 'closed' && gate.phase !== 'checking')
  useEffect(() => {
    if (!visible || mod) return undefined
    let cancelled = false
    loadPickersChunk()
      .then((m) => { if (!cancelled) { setError(null); setMod(m) } })
      .catch((err) => { if (!cancelled) setError(err || new Error('load-failed')) })
    return () => { cancelled = true }
  }, [visible, mod, attempt])
  if (!visible) return null
  if (!mod?.LoginGate) {
    if (!error) return null
    return createElement('div', { role: 'alert', style: { position: 'fixed', bottom: 16, right: 16, zIndex: 9999, padding: '10px 14px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l2)', display: 'flex', gap: 10, alignItems: 'center' } },
      createElement('span', null, '加载失败'),
      createElement('button', { type: 'button', onClick: () => { setError(null); setAttempt((n) => n + 1) } }, '重试'),
    )
  }
  return createElement(mod.LoginGate, props)
}

function QuotaGate(props) {
  const snapshot = useSyncExternalStore(subscribeQuotaGate, getQuotaGateSnapshot, getQuotaGateSnapshot)
  const [mod, setMod] = useState(() => getCachedPickersChunk())
  const [error, setError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const visible = snapshot?.phase === 'open'
  useEffect(() => {
    if (!visible || mod) return undefined
    let cancelled = false
    loadPickersChunk()
      .then((m) => { if (!cancelled) { setError(null); setMod(m) } })
      .catch((err) => { if (!cancelled) setError(err || new Error('load-failed')) })
    return () => { cancelled = true }
  }, [visible, mod, attempt])
  if (!visible) return null
  if (!mod?.QuotaGate) {
    if (!error) return null
    return createElement('div', { role: 'alert', style: { position: 'fixed', bottom: 16, right: 16, zIndex: 9999, padding: '10px 14px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l2)', display: 'flex', gap: 10, alignItems: 'center' } },
      createElement('span', null, '加载失败'),
      createElement('button', { type: 'button', onClick: () => { setError(null); setAttempt((n) => n + 1) } }, '重试'),
    )
  }
  return createElement(mod.QuotaGate, props)
}

function CreativeQuestionComposerGate(props) {
  const [mod, setMod] = useState(() => getCachedPickersChunk())
  const [error, setError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (mod) return undefined
    let cancelled = false
    loadPickersChunk()
      .then((m) => { if (!cancelled) { setError(null); setMod(m) } })
      .catch((err) => { if (!cancelled) setError(err || new Error('load-failed')) })
    return () => { cancelled = true }
  }, [mod, attempt])
  if (!mod?.CreativeQuestionComposer) {
    if (!error) return null
    return createElement(
      'div',
      { role: 'alert', style: { padding: '10px 14px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l2)', display: 'flex', gap: 10, alignItems: 'center' } },
      createElement('span', null, '加载失败'),
      createElement('button', { type: 'button', onClick: () => { setError(null); setAttempt((n) => n + 1) } }, '重试'),
    )
  }
  return createElement(mod.CreativeQuestionComposer, props)
}

function resolveSocialToolViewLocale(props, ctx) {
  const fromProp = typeof props?.locale === 'string' ? props.locale : undefined
  const fromGetter = typeof props?.getLocale === 'function' ? props.getLocale() : undefined
  const runtime = props?.localeRuntime ?? ctx?.locale
  let fromCtx
  try { fromCtx = runtime?.getSnapshot?.()?.active } catch { fromCtx = undefined }
  const fromDom = typeof document !== 'undefined' ? document.documentElement?.lang : undefined
  const candidate = String(fromProp || fromGetter || fromCtx || fromDom || 'zh').trim().toLowerCase()
  return candidate.startsWith('en') ? 'en' : 'zh'
}

function registerSocialToolViews(ctx) {
  if (!ctx?.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') return []
  const disposers = []
  const getLocale = () => resolveSocialToolViewLocale(undefined, ctx)
  for (const key of OMNIMUX_SOCIAL_TOOLVIEW_KEYS) {
    const stop = ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        { name: 'tool.call.toolview', key, id: key, locale: NS, inject: () => ({ localeRuntime: ctx.locale, getLocale }) },
        LazySocialToolView,
      ),
    )
    if (typeof stop === 'function') disposers.push(stop)
  }
  return disposers
}

export const name = 'omnimux'
export const inject = ['slots', 'locale']
// The settings read service is optional: Hosts without ui-settings still mount chrome.

/**
 * Client seam for vertical plugins: single source of truth for the
 * first-level product stage and the workbench split. `installStageGlobal()`
 * installs `window.__omnimuxStage`; `installWorkbenchGlobal()` installs
 * `window.__omnimuxWorkbench`. Vertical plugins read those globals in
 * their own `apply()` instead of shipping a copy or depending on
 * cross-plugin client service ordering. Only the hub installs the chrome
 * style and the document click listener, so concurrent verticals cannot
 * double-register global side-effects (the duplicate-copy race that wedged
 * the page).
 * @param {{
 *   locale: { register: Function, bind: Function },
 *   slots: { inject: Function, register: Function },
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  const t = installHubChrome(ctx)
  registerLinkTriggerSource(ctx)
  registerMaterialMentionSource(ctx)
  installAgentPresetsI18n(ctx)
  installSessionCopyI18n(ctx)
  installCommandsI18n(ctx, primitives)
  // 官方侧栏「更多」菜单（sidebar.panellist.actions）：同一份探索入口清单。
  // 老宿主没有该 seat 时靠 ctx.slots.inject 惰性语义 no-op。
  installExploreMoreMenu(ctx, primitives)
  // 右侧栏引导页「更多工具」菜单（sidebar.right.tab.guide.actions）：动态汇聚已注册扩展页签。
  installGuideMoreMenu(ctx, primitives)
  installQuotaGlobal(typeof window !== 'undefined' ? window : undefined)
  installHeroBrandSlot(ctx, HeroBrandMark)
  installStatsLineShadow(ctx)
  registerSocialToolViews(ctx)
  // Optional session warmup: fill the status cache so the first sidebar
  // click can take the sync short path. Not a startup gate — fire-and-forget,
  // never setState, never block apply().
  void getStatusCached().catch(() => {})
  ctx.effect?.(() => {
    ensureAccentTokens()
    ensureMotionTokens()
    injectHubStyles()
    return () => { document.getElementById(STYLES_ID)?.remove() }
  }, 'omnimux: hub client styles')
  // Keep the official right-sidebar 「开始/guide」 entry list scrollable inside its
  // clipped tab body (see sidebar-guide-scroll.js for the root cause).
  ctx.effect?.(() => {
    ensureSidebarGuideScrollChrome()
    return () => { removeSidebarGuideScrollChrome() }
  }, 'omnimux: sidebar guide scroll')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'omnimux-profile',
    order: 5,
    label: () => t('profile.nav'),
    locale: NS,
    inject: () => ({ t }),
  }, ProfileSection))
  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: 'omnimux-dsh-plugins',
    order: 20,
    label: () => t('dshPlugins.nav'),
    locale: NS,
    inject: () => ({ t }),
  }, DshPluginsSection))
  const omnimuxSubject = (subject) => subject?.kind === 'bundle' && subject.pkg?.name === 'omnimux'
    || subject?.kind === 'row' && subject.pkg?.name === 'omnimux' && subject.row?.rowId === 'omnimux'
    || subject?.kind === 'item' && subject.id === 'omnimux'
  const ffmpegSubject = (subject) => omnimuxSubject(subject)
    || subject?.kind === 'bundle' && ['omnimux-video', 'omnimux-clip', 'omnimux-inspiration', 'omnimux-workflow'].includes(subject.pkg?.name)
    || subject?.kind === 'row' && ['omnimux-video', 'omnimux-clip', 'omnimux-inspiration', 'omnimux-workflow'].includes(subject.pkg?.name)
    || subject?.kind === 'item' && ['omnimux-video', 'omnimux-clip', 'omnimux-inspiration', 'omnimux-workflow'].includes(subject.id)
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section',
    id: 'omnimux-ffmpeg-settings',
    order: 95,
    locale: NS,
    inject: () => ({ t }),
  }, ({ t: translate, subject }) => ffmpegSubject(subject) ? createElement(FfmpegSettingsSection, { t: translate }) : null))
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section',
    id: 'omnimux-reference-storage',
    order: 100,
    locale: NS,
    inject: () => ({ t }),
  }, ({ t: translate, subject }) => omnimuxSubject(subject) ? createElement(ReferenceStorageSection, { t: translate }) : null))
  // DSH 0.2.3+ retires settings.plugins.tab; also expose DshPluginsSection on the
  // omnimux bundle detail page so the read-only inventory stays reachable across versions.
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section',
    id: 'omnimux-dsh-plugins-detail',
    order: 110,
    locale: NS,
    inject: () => ({ t }),
  }, ({ t: translate, subject }) => omnimuxSubject(subject) ? createElement(DshPluginsSection, { t: translate }) : null))
  // Task-model pickers and reference storage both need the `omnimux` config
  // scope, which only exists inside `ctx.inject(['configForms'], …)` — so both
  // their plugins.item card and their plugins.detail.section contribution are
  // registered there, never on the scope-less outer inject.
  if (typeof ctx.inject === 'function') ctx.inject(['configForms'], (formCtx) => {
    formCtx.effect(() => formCtx.configForms.whileServed(['omnimux'], () => formCtx.slots.inject('plugins.item', () => formCtx.slots.register({
      name: 'plugins.item', id: 'omnimux-ffmpeg-settings', order: 95,
      label: () => t('ffmpeg.title'), locale: NS, inject: () => ({ t }),
    }, ({ t: translate, view }) => view === 'summary' ? translate('ffmpeg.summary') : createElement(FfmpegSettingsSection, { t: translate })))), 'omnimux: ffmpeg configuration')
    formCtx.effect(() => formCtx.configForms.whileServed(['omnimux'], () => formCtx.slots.inject('plugins.item', () => formCtx.slots.register({
      name: 'plugins.item', id: 'omnimux-reference-storage', order: 100,
      label: () => t('referenceStorage.title'), locale: NS, inject: () => ({ t }),
    }, ({ t: translate, view }) => view === 'summary' ? translate('referenceStorage.description') : createElement(ReferenceStorageSection, { t: translate })))), 'omnimux: reference storage configuration')
    formCtx.effect(() => formCtx.configForms.whileServed(['omnimux'], () => formCtx.slots.inject('plugins.item', () => formCtx.slots.register({
      name: 'plugins.item', id: 'omnimux-model-settings', order: 90,
      label: () => t('models.settingsTitle'), locale: NS,
      inject: () => ({ t, scope: formCtx.configForms.get('omnimux') }),
    }, ({ t: translate, scope, view }) => view === 'summary' ? translate('models.settingsSummary') : createElement(ModelsSettingsCard, { t: translate, scope })))), 'omnimux: model settings')
    formCtx.effect(() => formCtx.configForms.whileServed(['omnimux'], () => formCtx.slots.inject('plugins.bundle.config', () => formCtx.slots.register({
      name: 'plugins.bundle.config', key: 'omnimux', id: 'omnimux-model-settings', order: 90, locale: NS,
      inject: () => ({ t, scope: formCtx.configForms.get('omnimux') }),
    }, ({ t: translate, scope }) => createElement(ModelsSettingsCard, { t: translate, scope })))), 'omnimux: model settings bundle')
    // The hub bundle page gets this card from `plugins.bundle.config` above;
    // this detail section only covers sibling `omnimux-*` bundles. Matching the
    // hub bundle here mounts the same card twice on one PackageDetail page.
    formCtx.effect(() => formCtx.configForms.whileServed(['omnimux'], () => formCtx.slots.inject('plugins.detail.section', () => formCtx.slots.register({
      name: 'plugins.detail.section', id: 'omnimux-model-settings', order: 90, locale: NS,
      inject: () => ({ t, scope: formCtx.configForms.get('omnimux') }),
    }, ({ t: translate, scope, subject }) => isSharedModelSettingsDetailSubject(subject) ? createElement(ModelsSettingsCard, { t: translate, scope }) : null))), 'omnimux: model settings detail')
    // First-run runtime chooser: the desktop onboarding host provides the
    // native OnboardingSurface and this child slot; the page renders only the
    // one runtime step and returns null after the mode write.
    formCtx.effect(() => formCtx.slots.inject('onboarding.desktop.runtime', () => formCtx.slots.register({
      name: 'onboarding.desktop.runtime',
      id: 'omnimux-native-runtime',
      locale: NS,
      inject: () => ({ t, scope: formCtx.configForms.get('omnimux') }),
    }, NativeRuntimeSetup)), 'omnimux: first-run native runtime')
  })
  // Read existing choices for login compatibility without exposing another
  // model configuration surface. Account/API setup remains on the Host page.
  // The login gate asks this before prompting: a local agent or custom key does
  // not need the official account for generation. Without a readable value the
  // gate keeps its old behaviour and still prompts.
  const readRuntimeChoice = installSettingsValueReader({ ctx, namespace: 'omnimux' })
  if (readRuntimeChoice) setRuntimeChoiceReader(readRuntimeChoice)
  // Unified login gate. It lives on the shell.overlay seat but renders as a
  // transient modal via createPortal(document.body) with a zIndex above every
  // other overlay; it returns null while closed so it never claims a product
  // slot or `data-dsh-product-stage`. Only the hub triggers it (single owner).
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'omnimux-auth-gate',
    order: 30,
    locale: NS,
    inject: () => ({ t }),
  }, LoginGate))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'omnimux-quota-gate',
    order: 31,
    locale: NS,
    inject: () => ({ t }),
  }, QuotaGate))
  const creativeBriefStore = getGlobalCreativeBriefStore()
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'omnimux-needs-you-island',
    order: 32,
    locale: NS,
    inject: () => ({ t }),
  }, NeedsYouIsland))
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    id: 'omnimux-creative-question-composer',
    priority: 0,
    locale: NS,
    select: ({ pendingInteraction }) =>
      pendingInteraction?.kind === OMNIMUX_CREATIVE_BRIEF_KIND ? pendingInteraction : null,
    inject: () => ({ t, store: creativeBriefStore }),
  }, CreativeQuestionComposerGate))
  if (typeof ctx.inject === 'function') {
    ctx.inject(['uiSession'], (uiCtx) => {
      uiCtx.effect(() => creativeBriefStore.attachUiSession(uiCtx.uiSession), 'omnimux: creative brief uiSession')
    })
  }

  // 官方侧边栏底部槽位：设置正上方的更新交互栏
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'omnimux-desktop-updater',
    order: 10,
    locale: NS,
    inject: () => ({ t }),
  }, SidebarUpdateAction))

  const workbench = installWorkbenchGlobal()
  const clipComposer = typeof window !== 'undefined' ? createClipComposer(window, workbench) : undefined
  if (clipComposer) ctx.effect(() => clipComposer.install(), 'omnimux: Clip Composer context')
  registerClipMentionSource(ctx, { workbench, clipComposer, t })
  installGlobalReferenceApi()
  let guideSessions = null
  // Reliable Host `sessions` handle for attachment admission + submit-bridge session
  // identity, decoupled from the command-UI gate (`guideSessions`): the post-send
  // attachment clear must still arm even when `commandUi` is not mounted.
  let hostSessions = null
  let hostModelDirectories = null
  let hostRemote = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions'], (sessionCtx) => {
      sessionCtx.effect(() => {
        hostSessions = sessionCtx.sessions
        return () => { hostSessions = null }
      }, 'omnimux: host sessions handle')
    })
    ctx.inject(['modelDirectories'], (modelCtx) => {
      modelCtx.effect(() => {
        hostModelDirectories = modelCtx.modelDirectories
        return () => { hostModelDirectories = null }
      }, 'omnimux: model directories handle')
    })
    ctx.inject(['remote'], (remoteCtx) => {
      remoteCtx.effect(() => {
        hostRemote = remoteCtx.remote
        return () => { hostRemote = null }
      }, 'omnimux: remote command handle')
    })
  }
  const retryTurn = async (sessionId) => {
    const binding = (hostSessions || guideSessions)?.binding?.(sessionId)
    if (!binding?.session || typeof binding.session.prompt !== 'function') {
      return { ok: false, error: { message: t('failureRecovery.retryUnavailable') } }
    }
    return binding.session.prompt([], 'queue')
  }
  const runCompact = async (sessionId) => {
    const exec = hostRemote?.commands?.execute
    if (typeof exec === 'function') {
      return exec.call(hostRemote.commands, sessionId, '/compact', [])
    }
    const binding = (hostSessions || guideSessions)?.binding?.(sessionId)
    if (typeof binding?.session?.command === 'function') {
      return binding.session.command('/compact')
    }
    return { ok: false, error: { message: t('failureRecovery.compactFailed') } }
  }
  const focusComposer = () => {
    if (typeof document === 'undefined') return
    const target = document.querySelector?.('[data-composer-card] [contenteditable="true"], [data-composer-card] textarea')
    target?.focus?.()
  }
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'turn-error',
    priority: -10,
    locale: NS,
    inject: () => ({
      t,
      getModelDirectories: () => hostModelDirectories,
      retryTurn,
      runCompact,
    }),
  }, LazyTurnFailureRecoveryCard))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'omnimux-failed-send-bar',
    order: 5,
    locale: NS,
    inject: () => ({ t, focusComposer }),
  }, LazyFailedSendRecoveryBar))
  ctx.slots.inject('shell.quota-notice', () => ctx.slots.register({
    name: 'shell.quota-notice',
    id: 'omnimux-quota-notice-suppressor',
    select: (owner) => (owner?.code === 'QUOTA' || owner?.code === 'ACCOUNT_QUOTA' ? true : null),
    priority: -10,
    locale: NS,
  }, QuotaNoticeSuppressor))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'omnimux-composer-mode-tabs',
    order: 115,
    locale: NS,
    inject: () => ({ workbench: window.__omnimuxWorkbench }),
  }, ComposerModeTabs))
  // 输入框**下方**的四条快捷方式：提示语 + 链接胶囊 + 技能一次到位。
  // 只在新对话（空会话）渲染；技能经 `window.__omnimuxSkillLibrary` 通道解析，
  // 解析不到的那条不渲染。
  const createPromptMutator = (sessionId) => (text, span) => {
    const scope = sessionId && guideSessions?.scope(sessionId)
    if (!scope) return false
    return text
      ? scope.bail(scope, 'slash/input-insert-text', { text, span }) === true
      : scope.bail(scope, 'slash/input-consume-token', { guard: { kind: 'span', span } }) === true
  }
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'omnimux-quick-shortcuts',
    order: 105,
    locale: NS,
    inject: (sessionId) => ({
      t,
      mutatePrompt: createPromptMutator(sessionId),
    }),
  }, ComposerQuickShortcuts))
  // 已聘用跨境 SOP 专家（ecom-*）在空白会话下的 3 条首轮起手式引导条；
  // 与 OmniMux 快捷方式和 cordis 创造模式严格互斥（仅在 ecom-* 空白会话渲染）。
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'omnimux-expert-bootstrap',
    order: 106,
    locale: NS,
    inject: (sessionId) => ({
      t,
      mutatePrompt: createPromptMutator(sessionId),
    }),
  }, ExpertBootstrapBar))
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'omnimux-quick-shortcut-controls',
    order: 20,
    locale: NS,
    inject: () => ({ t }),
  }, ComposerQuickShortcutControls))
  // 素材卡槽回到官方输入框内侧。Host 直接把上传回调交给托盘，不再经外侧桥接。
  const attachmentStore = getGlobalAttachmentStore()
  const interactiveConfirmStore = getGlobalInteractiveConfirmStore()
  mountSessionPrefill(ctx)
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'omnimux-session-rewind-dialog',
    order: 33,
    locale: NS,
    inject: () => ({
      t,
      openSession: (sessionId) => {
        const uiWorkspace = ctx.get?.('uiWorkspace')
        if (typeof uiWorkspace?.openSession === 'function') return uiWorkspace.openSession(sessionId)
        const sessions = hostSessions || guideSessions
        if (typeof sessions?.open === 'function') return sessions.open(sessionId)
        return undefined
      },
    }),
  }, RewindDialogHost))
  ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
    name: 'conversation.chat.user-actions',
    id: 'omnimux-session-rewind-action',
    order: 10,
    locale: NS,
    inject: (sessionId) => ({ sessionId, t }),
  }, RewindActionButton))
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    id: 'omnimux-approval-composer',
    priority: 0,
    locale: NS,
    select: ({ pendingInteraction }) => (pendingInteraction?.kind === OMNIMUX_APPROVAL_KIND ? pendingInteraction : null),
    inject: () => ({ store: interactiveConfirmStore, t }),
  }, LazyApprovalComposer))
  if (typeof ctx.inject === 'function') {
    ctx.inject(['uiSession'], (uiSessionCtx) => {
      uiSessionCtx.effect(() => interactiveConfirmStore.attachUiSession(uiSessionCtx.uiSession), 'omnimux: interactive confirm uiSession')
    })
    ctx.inject(['actionCards'], (acCtx) => {
      const actionCards = acCtx.actionCards ?? acCtx.get?.('actionCards')
      if (!actionCards || typeof actionCards.register !== 'function') return
      const registerCard = () => actionCards.register({
        action: 'omnimux_social_connect_plan',
        locale: NS,
        Body: LazySocialConnectActionCard,
      })
      const registerEffect = typeof acCtx.effect === 'function' ? acCtx.effect.bind(acCtx) : ctx.effect?.bind(ctx)
      if (registerEffect) registerEffect(registerCard, 'omnimux: social connect action card')
      else registerCard()
    })
  }
  const attachmentAdmission = createAttachmentAdmission({ getSessions: () => hostSessions || guideSessions, store: attachmentStore })
  ctx.effect(() => () => { attachmentAdmission.dispose() }, 'omnimux: attachment admission')
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'omnimux:attachment-submit', order: 120, locale: NS,
    inject: (sessionId) => ({
      // 附件提交桥的归属判定走统一读数口（#3806）：直读 list.current 在 rc.3 恒 undefined，
      // 会让 `getCurrentSessionId() === sessionId` 永远为假、提交桥静默失效。
      attachmentStore, attachmentAdmission, clipComposer, getCurrentSessionId: () => currentSessionId(hostSessions || guideSessions),
      insertText: (text, span) => {
        const scope = sessionId && guideSessions?.scope(sessionId)
        return scope?.bail(scope, 'slash/input-insert-text', { text, span }) === true
      },
    }),
  }, AttachmentSubmitBridge))
  ctx.effect?.(() => attachmentStore.installGlobalEvents(), 'omnimux: attachment global events')
  // 「复刻爆款视频」技能从底部药丸被移除时，复刻对象一并撤离附件栏。
  // 这里只监听技能通道：附件栏自己不动技能，技能也不动附件，避免形成回环。
  ctx.effect(() => subscribeSkillChanged((skill) => {
    if (!shouldReleaseReplicateAttachments(skill, readActiveSkill())) return
    const sessionId = attachmentStore.getActiveSessionId()
    const stuck = findReplicateAttachment(attachmentStore.getSnapshot(sessionId))
    if (stuck) attachmentStore.removeAttachment(sessionId, stuck.id)
  }), 'omnimux: replicate skill release')
  ctx.slots.inject('conversation.input.attachments', () => ctx.slots.register({
    name: 'conversation.input.attachments',
    id: 'omnimux-attachment-tray',
    priority: -10,
    locale: NS,
    inject: (sessionId) => ({
      getSessions: () => hostSessions || guideSessions,
      clipComposer,
      insertLinkReference: (request) => {
        const scope = sessionId && guideSessions?.scope(sessionId)
        return scope?.bail(scope, 'slash/input-insert-reference', request) === true
      },
    }),
  }, AttachmentTray))
  if (typeof ctx.inject === 'function') {
    ctx.inject(['slots', 'modelDirectories', 'sessions'], (modelScope) => {
      const models = modelScope?.modelDirectories
      const sessions = modelScope?.sessions
      if (!modelScope?.slots || !models || !sessions) return
      modelScope.slots.inject('conversation.input.model', () => modelScope.slots.register({
        name: 'conversation.input.model',
        id: 'omnimux-composer-agent-switcher',
        priority: -10,
        locale: NS,
        inject: (sessionId) => {
          const directory = models.directoryFor(sessionId)
          const address = sessions.subagentAddress(sessionId)
          const available = address === undefined || address.mode === 'continuable'
          return {
            available,
            sessionId,
            directory: directory.store,
            load: () => {
              if (available) directory.load().catch(() => { /* surfaced on store */ })
            },
            select: (selection) => (available
              ? directory.select(selection)
              : Promise.resolve(undefined)),
            refreshCatalog: () => models.refreshCatalog?.(),
            isBlank: () => Boolean(sessions.binding?.(sessionId)?.session?.getSnapshot?.()?.blank),
            t,
          }
        },
      }, ComposerSwitcherTrigger))
      modelScope.slots.inject('conversation.composer.dock', () => modelScope.slots.register({
        name: 'conversation.composer.dock',
        id: 'omnimux-composer-auth-chip',
        order: 20,
        locale: NS,
        inject: (sessionId) => {
          const directory = models.directoryFor(sessionId)
          const address = sessions.subagentAddress(sessionId)
          const available = address === undefined || address.mode === 'continuable'
          return {
            available,
            directory: directory.store,
            refreshCatalog: () => models.refreshCatalog?.(),
            t,
          }
        },
      }, ComposerAuthChip))
    })
  }

  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(() => {
      const eventsClient = createEventsClient({
        // Connection selects the native Host carrier for the desktop document.
        openWebSocket: path => connectionCtx.connection.openWebSocket(path),
      })
      const uninstall = installHubEventsGlobal(eventsClient)
      const unbindConfirmEvents = interactiveConfirmStore.bindEvents(eventsClient)
      const disposeEventService = connectionCtx.reflect?.provide?.('omnimuxHubEventClient', {
        subscribe: eventsClient.subscribe,
      })
      const generationBinding = connectionCtx.inject(['sessions'], (inner) => {
        inner.effect(() => {
          const feedback = createGenerationFeedback({ sessions: inner.sessions, store: getGlobalMediaViewerStore(), getUiContext, eventsClient, getSubmittedCanvasText, subscribeSubmittedCanvasText })
          return () => feedback.dispose()
        }, 'omnimux: canvas generation feedback')
      })
      const hmr = connectionCtx.inject(['loader', 'modules'], hmrCtx => {
        hmrCtx.effect(() => installWebSocketHmr(hmrCtx, eventsClient, document), 'omnimux: HMR client')
      })
      const unbindCreativeBrief = creativeBriefStore.bindEvents(eventsClient)
      eventsClient.connect()
      void creativeBriefStore.syncPending()
      return () => {
        unbindCreativeBrief?.()
        unbindConfirmEvents()
        void hmr.dispose()
        void generationBinding.dispose()
        void disposeEventService?.()
        eventsClient.disconnect()
        uninstall()
      }
    }, 'omnimux: hub event client')
  })
  if (typeof document !== 'undefined') {
    ctx.effect(() => installUserMessageLinkEnhancer(document), 'omnimux: user message link pill enhancer')
    ctx.effect(() => installUserMessageAttachmentsEnhancer(document), 'omnimux: user message attachments enhancer')
    ctx.effect(() => installAssistantMessageMediaEnhancer(document), 'omnimux: assistant message media enhancer')
    ctx.effect(() => installPromptFenceGenerate(document), 'omnimux: prompt fence generate')
    ctx.inject(['commandUi', 'sessions'], (inner) => {
      guideSessions = inner.sessions
      inner.effect(() => {
        const controller = installComposerAddCapture(document, { t, store: attachmentStore, sessions: inner.sessions })
        const stopCommands = installComposerAddCommands(inner, controller)
        return () => {
          stopCommands()
          guideSessions = null
          controller.dispose()
        }
      }, 'omnimux: composer add commands')
    })
  }
}
