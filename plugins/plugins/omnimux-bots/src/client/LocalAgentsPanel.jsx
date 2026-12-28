import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  CopyButton,
  Divider,
  DropdownSelect,
  EmptyState,
  IconButton,
  IconPlusOutline16,
  IconRefreshOutline14,
  IconTrashOutline16,
  InputField,
} from 'dsh-ui-kit/controls'
import { IconAgentPresetOutlineRegular, IconShieldOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { isImeComposing } from './a11y-helpers.js'
import { errorKey } from './commands.jsx'

const EMPTY_DATA = Object.freeze({
  builtIn: [],
  custom: [],
  profiles: [],
  retiredProfiles: [],
  dirs: [],
  refreshedAt: null,
})
const EMPTY_SUB = () => () => {}
const EMPTY_SNAP = Object.freeze({ readOnly: false, localAgents: EMPTY_DATA })

function parseEnvLines(rawText) {
  const env = {}
  for (const rawLine of String(rawText ?? '').split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) return { error: 'invalid' }
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1)
    if (!key) return { error: 'invalid' }
    env[key] = value
  }
  return { env }
}

export function LocalAgentsPanel(props) {
  if (props?.subject !== undefined && !(props.subject?.kind === 'bundle' && props.subject.pkg?.name === 'omnimux-bots')) {
    return null
  }
  return <LocalAgentsPanelContent {...props} />
}

function LocalAgentsPanelContent({
  botsClient,
  hooks,
  readOnly: readOnlyProp,
  t,
}) {

  const client = botsClient ?? hooks?.bots
  const snapshot = useSyncExternalStore(
    client?.subscribe ?? EMPTY_SUB,
    client?.getSnapshot ?? (() => EMPTY_SNAP),
    () => EMPTY_SNAP,
  )
  const readOnly = readOnlyProp ?? (snapshot?.readOnly === true)
  const fallbackLocal = snapshot?.localAgents && typeof snapshot.localAgents === 'object'
    ? snapshot.localAgents
    : EMPTY_DATA

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busyKey, setBusyKey] = useState()
  const [errorCode, setErrorCode] = useState()
  const [errorDetail, setErrorDetail] = useState()
  const [showUnavailable, setShowUnavailable] = useState(false)

  // Add isolated profile state (collapsed by default)
  const [profileFormOpen, setProfileFormOpen] = useState(false)
  const [profBaseRoute, setProfBaseRoute] = useState('local-codex-cli')
  const [profName, setProfName] = useState('')
  const [profDir, setProfDir] = useState('')
  const [profEnvText, setProfEnvText] = useState('')

  // Add custom ACP CLI state (collapsed by default)
  const [customFormOpen, setCustomFormOpen] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customCommand, setCustomCommand] = useState('')
  const [customArgs, setCustomArgs] = useState('')

  // Confirm delete state
  const [pendingDelete, setPendingDelete] = useState()

  const envFieldId = useId()
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const openProfileBtnRef = useRef(null)
  const openCustomBtnRef = useRef(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (readOnly) {
      setProfileFormOpen(false)
      setCustomFormOpen(false)
    }
  }, [readOnly])

  useEffect(() => {
    if (!client || typeof client.readLocalAgents !== 'function') return
    let cancelled = false
    setLoading(true)
    client.readLocalAgents().then((res) => {
      if (!cancelled && mountedRef.current && res) setData(res)
    }).catch((err) => {
      if (!cancelled) console.debug?.('omnimux-bots: readLocalAgents skipped', err?.code ?? err?.message)
    }).finally(() => {
      if (!cancelled && mountedRef.current) setLoading(false)
    })

    const unsub = typeof client.subscribeLocalAgents === 'function'
      ? client.subscribeLocalAgents((ev) => {
          if (!mountedRef.current || !ev) return
          if (Array.isArray(ev.builtIn) || Array.isArray(ev.custom) || Array.isArray(ev.profiles)) {
            setData(prev => ({ ...(prev ?? EMPTY_DATA), ...ev }))
          }
        })
      : undefined
    return () => {
      cancelled = true
      unsub?.()
    }
  }, [client])

  const view = data ?? fallbackLocal
  const builtIn = Array.isArray(view.builtIn) ? view.builtIn : []
  const availableBuiltIn = builtIn.filter(item => item?.available)
  const missingBuiltIn = builtIn.filter(item => !item?.available)
  const visibleBuiltIn = showUnavailable ? [...availableBuiltIn, ...missingBuiltIn] : availableBuiltIn
  const customList = Array.isArray(view.custom) ? view.custom : []
  const profiles = Array.isArray(view.profiles) ? view.profiles : []

  const profileBaseOptions = [
    { value: 'local-codex-cli', label: 'Codex CLI' },
    { value: 'local-claude-code', label: 'Claude Code' },
  ]

  async function runAction(key, fn) {
    if (inFlightRef.current || busyKey) return
    inFlightRef.current = true
    setBusyKey(key)
    setErrorCode(undefined)
    setErrorDetail(undefined)
    try {
      const next = await fn()
      if (mountedRef.current && next) {
        setData(prev => ({ ...(prev ?? EMPTY_DATA), ...next }))
      }
      return next
    } catch (cause) {
      console.debug?.('omnimux-bots: local-agents action failed', key, cause?.code ?? cause?.message)
      if (mountedRef.current) {
        setErrorCode(cause?.code ?? 'unavailable')
        if (typeof cause?.message === 'string' && cause.message !== cause?.code) {
          setErrorDetail(cause.message)
        }
      }
      return undefined
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setBusyKey(undefined)
    }
  }

  async function handleRefresh() {
    if (typeof client?.refreshLocalAgents !== 'function') return
    await runAction('refresh', () => client.refreshLocalAgents())
  }

  async function handleAddProfile(event) {
    event.preventDefault()
    if (readOnly || !profName.trim() || typeof client?.addLocalProfile !== 'function') return
    const parsedEnv = parseEnvLines(profEnvText)
    if (parsedEnv.error) {
      setErrorCode('local-agent/invalid')
      return
    }
    const res = await runAction('add-profile', () => client.addLocalProfile({
      baseRoute: profBaseRoute,
      name: profName.trim(),
      ...(profDir.trim() ? { configDir: profDir.trim() } : {}),
      ...(Object.keys(parsedEnv.env).length > 0 ? { env: parsedEnv.env } : {}),
    }))
    if (res && mountedRef.current) {
      setProfName('')
      setProfDir('')
      setProfEnvText('')
      setProfileFormOpen(false)
    }
  }

  function closeProfileForm({ restoreFocus = false } = {}) {
    setProfileFormOpen(false)
    setProfName('')
    setProfDir('')
    setProfEnvText('')
    if (restoreFocus) {
      requestAnimationFrame(() => openProfileBtnRef.current?.focus?.())
    }
  }

  async function handleAddCustom(event) {
    event.preventDefault()
    if (readOnly || !customName.trim() || !customCommand.trim() || typeof client?.addCustomLocalAgent !== 'function') return
    const res = await runAction('add-custom', () => client.addCustomLocalAgent({
      name: customName.trim(),
      command: customCommand.trim(),
      args: customArgs.trim(),
    }))
    if (res && mountedRef.current) {
      setCustomName('')
      setCustomCommand('')
      setCustomArgs('')
      setCustomFormOpen(false)
    }
  }

  function closeCustomForm({ restoreFocus = false } = {}) {
    setCustomFormOpen(false)
    setCustomName('')
    setCustomCommand('')
    setCustomArgs('')
    if (restoreFocus) {
      requestAnimationFrame(() => openCustomBtnRef.current?.focus?.())
    }
  }

  async function handleConfirmDelete() {
    if (!pendingDelete || readOnly || busyKey) return
    const target = pendingDelete
    const actionKey = target.kind === 'custom' ? `del:${target.id}` : `del:${target.route}`
    const mutate = target.kind === 'custom'
      ? (typeof client?.removeCustomLocalAgent === 'function' ? () => client.removeCustomLocalAgent(target.id) : undefined)
      : (typeof client?.removeLocalProfile === 'function' ? () => client.removeLocalProfile(target.route) : undefined)
    if (!mutate) return
    const res = await runAction(actionKey, async () => {
      const out = await mutate()
      if (typeof client?.refresh === 'function') await client.refresh()
      return out
    })
    if (res && mountedRef.current) setPendingDelete(undefined)
  }

  const labelText = (key, fallback) => {
    if (typeof t !== 'function') return fallback
    const translated = t(key)
    return translated && translated !== key ? translated : fallback
  }

  return (
    <section className="omx-local-agents-panel" aria-label={labelText('m6CliTitle', 'Local Agents')}>
      {readOnly && <p className="omx-bot-caption">{labelText('readOnlyWindowHint', 'Read-only secondary window.')}</p>}
      {errorCode && (
        <p className="omx-task-error" role="alert">
          {labelText(errorKey(errorCode), errorDetail || 'Action failed.')}
        </p>
      )}

      <div className="omx-team-section-head">
        <span className="omx-task-section-title">{labelText('localCliDetectedTitle', 'Detected Local CLIs')}</span>
        <div className="omx-local-cli-toolbar">
          {missingBuiltIn.length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setShowUnavailable(v => !v)}
            >
              {showUnavailable
                ? labelText('localCliHideMissing', 'Hide unavailable')
                : `${labelText('localCliShowAll', 'Show all')} (${builtIn.length})`}
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            leadingIcon={<IconRefreshOutline14 size={13} />}
            loading={loading || busyKey === 'refresh'}
            disabled={Boolean(busyKey && busyKey !== 'refresh')}
            onClick={() => void handleRefresh()}
          >
            {labelText('localCliRefresh', 'Refresh')}
          </Button>
        </div>
      </div>

      {visibleBuiltIn.length === 0 ? (
        <EmptyState
          compact
          icon={<IconAgentPresetOutlineRegular size={20} />}
          title={labelText('localCliEmptyTitle', 'No local CLIs found on PATH')}
        />
      ) : (
        <div className="omx-archive-list">
          {visibleBuiltIn.map(item => (
            <div key={item.route} className="omx-archive-card">
              <div className="omx-archive-head">
                <div className="omx-archive-title-group">
                  <strong className="omx-task-name">{item.name}</strong>
                  <span className="omx-bot-caption">
                    {item.available ? labelText('localCliReady', 'Ready') : labelText('localCliMissing', 'Missing')}
                  </span>
                  {item.signedIn === true && (
                    <span className="omx-bot-caption">{labelText('localCliSignedIn', 'Signed in')}</span>
                  )}
                  {item.signedIn === false && (
                    <Badge size="sm" variant="warning">{labelText('localCliSignInNeeded', 'Sign in needed')}</Badge>
                  )}
                  {item.version?.short && (
                    <span className="omx-bot-caption omx-bot-mono">{item.version.short}</span>
                  )}
                </div>
                {item.signIn && (
                  <CopyButton
                    size="xs"
                    variant="outline"
                    text={item.signIn}
                    label={labelText('localCliCopySignIn', 'Sign in command')}
                    copiedLabel={labelText('localCliCopied', 'Copied')}
                  />
                )}
              </div>
              <p className="omx-archive-path">{item.executable || item.route}</p>
            </div>
          ))}
        </div>
      )}

      <Divider />

      <div className="omx-team-section-head">
        <span className="omx-task-section-title">
          <IconShieldOutlineRegular size={14} aria-hidden="true" />
          {' '}
          {labelText('localProfilesTitle', 'Isolated Profiles')}
        </span>
        <div className="omx-local-cli-toolbar">
          {profiles.length > 0 && <span className="omx-bot-section-count">{profiles.length}</span>}
          {!profileFormOpen && !readOnly && (
            <Button
              ref={openProfileBtnRef}
              size="xs"
              variant="outline"
              leadingIcon={<IconPlusOutline16 size={12} />}
              disabled={Boolean(busyKey)}
              onClick={() => setProfileFormOpen(true)}
            >
              {labelText('localProfileOpenForm', 'New Profile')}
            </Button>
          )}
        </div>
      </div>

      {profiles.length > 0 && (
        <div className="omx-archive-list">
          {profiles.map(prof => (
            <div key={prof.route} className="omx-archive-card">
              <div className="omx-archive-head">
                <div className="omx-archive-title-group">
                  <strong className="omx-task-name">{prof.name}</strong>
                  <span className="omx-bot-caption omx-bot-mono">{prof.route}</span>
                </div>
                <div className="omx-local-cli-toolbar">
                  {prof.signIn && (
                    <CopyButton
                      size="xs"
                      variant="outline"
                      text={prof.signIn}
                      label={labelText('localCliCopySignIn', 'Sign in command')}
                      copiedLabel={labelText('localCliCopied', 'Copied')}
                    />
                  )}
                  <IconButton
                    size="xs"
                    variant="ghost"
                    disabled={readOnly || Boolean(busyKey)}
                    aria-label={labelText('localCliDelete', 'Delete')}
                    onClick={() => setPendingDelete({ kind: 'profile', route: prof.route, label: prof.name })}
                  >
                    <IconTrashOutline16 size={13} />
                  </IconButton>
                </div>
              </div>
              <p className="omx-archive-path">{prof.configDir}</p>
            </div>
          ))}
        </div>
      )}

      {profileFormOpen && !readOnly && (
        <form
          className="omx-bot-form omx-local-agent-form"
          onSubmit={event => void handleAddProfile(event)}
          onKeyDown={event => {
            if (event.key === 'Escape' && !isImeComposing(event)) {
              event.preventDefault()
              event.stopPropagation()
              closeProfileForm({ restoreFocus: true })
            }
          }}
        >
          <div className="omx-bot-form-grid">
            <div className="omx-bot-field">
              <DropdownSelect
                aria-label={labelText('localProfileEngine', 'CLI Engine')}
                value={profBaseRoute}
                options={profileBaseOptions}
                disabled={readOnly || Boolean(busyKey)}
                onChange={setProfBaseRoute}
              />
            </div>
            <InputField
              aria-label={labelText('localProfileName', 'Profile Name')}
              placeholder={labelText('localProfileNamePlaceholder', 'Profile name (e.g. work)')}
              value={profName}
              maxLength={32}
              disabled={readOnly || Boolean(busyKey)}
              onChange={event => setProfName(event.target.value)}
            />
          </div>
          <InputField
            aria-label={labelText('localProfileDir', 'Config Directory')}
            placeholder={labelText('localProfileDirPlaceholder', 'Optional isolated config path')}
            value={profDir}
            disabled={readOnly || Boolean(busyKey)}
            onChange={event => setProfDir(event.target.value)}
          />
          <div className="omx-bot-field">
            <textarea
              id={envFieldId}
              aria-label={labelText('localProfileEnv', 'Environment Variables')}
              placeholder={labelText('localProfileEnvPlaceholder', 'Optional KEY=VALUE lines')}
              rows={2}
              value={profEnvText}
              disabled={readOnly || Boolean(busyKey)}
              onChange={event => setProfEnvText(event.target.value)}
            />
          </div>
          <div className="omx-bot-form-actions">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busyKey === 'add-profile'}
              onClick={() => closeProfileForm({ restoreFocus: true })}
            >
              {labelText('cancel', 'Cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              leadingIcon={<IconPlusOutline16 size={13} />}
              loading={busyKey === 'add-profile'}
              disabled={readOnly || Boolean(busyKey) || !profName.trim()}
            >
              {labelText('localProfileAddBtn', 'Add Profile')}
            </Button>
          </div>
        </form>
      )}

      <Divider />

      <div className="omx-team-section-head">
        <span className="omx-task-section-title">{labelText('localCustomTitle', 'Custom ACP CLIs')}</span>
        <div className="omx-local-cli-toolbar">
          {customList.length > 0 && <span className="omx-bot-section-count">{customList.length}</span>}
          {!customFormOpen && !readOnly && (
            <Button
              ref={openCustomBtnRef}
              size="xs"
              variant="outline"
              leadingIcon={<IconPlusOutline16 size={12} />}
              disabled={Boolean(busyKey)}
              onClick={() => setCustomFormOpen(true)}
            >
              {labelText('localCustomOpenForm', 'Add Custom CLI')}
            </Button>
          )}
        </div>
      </div>

      {customList.length > 0 && (
        <div className="omx-archive-list">
          {customList.map(entry => (
            <div key={entry.id} className="omx-archive-card">
              <div className="omx-archive-head">
                <div className="omx-archive-title-group">
                  <strong className="omx-task-name">{entry.name}</strong>
                  <span className="omx-bot-caption omx-bot-mono">{entry.route}</span>
                </div>
                <IconButton
                  size="xs"
                  variant="ghost"
                  disabled={readOnly || Boolean(busyKey)}
                  aria-label={labelText('localCliDelete', 'Delete')}
                  onClick={() => setPendingDelete({ kind: 'custom', id: entry.id, label: entry.name })}
                >
                  <IconTrashOutline16 size={13} />
                </IconButton>
              </div>
              <p className="omx-archive-path">{`${entry.command} ${(entry.args ?? []).join(' ')}`.trim()}</p>
            </div>
          ))}
        </div>
      )}

      {customFormOpen && !readOnly && (
        <form
          className="omx-bot-form omx-local-agent-form"
          onSubmit={event => void handleAddCustom(event)}
          onKeyDown={event => {
            if (event.key === 'Escape' && !isImeComposing(event)) {
              event.preventDefault()
              event.stopPropagation()
              closeCustomForm({ restoreFocus: true })
            }
          }}
        >
          <div className="omx-bot-form-grid">
            <InputField
              aria-label={labelText('localCustomName', 'Agent Name')}
              placeholder={labelText('localCustomNamePlaceholder', 'Display name')}
              value={customName}
              maxLength={40}
              disabled={readOnly || Boolean(busyKey)}
              onChange={event => setCustomName(event.target.value)}
            />
            <InputField
              aria-label={labelText('localCustomCommand', 'Command')}
              placeholder={labelText('localCustomCommandPlaceholder', 'Executable path or command')}
              value={customCommand}
              disabled={readOnly || Boolean(busyKey)}
              onChange={event => setCustomCommand(event.target.value)}
            />
          </div>
          <InputField
            aria-label={labelText('localCustomArgs', 'Arguments')}
            placeholder={labelText('localCustomArgsPlaceholder', 'Optional CLI arguments (e.g. --acp)')}
            value={customArgs}
            disabled={readOnly || Boolean(busyKey)}
            onChange={event => setCustomArgs(event.target.value)}
          />
          <div className="omx-bot-form-actions">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busyKey === 'add-custom'}
              onClick={() => closeCustomForm({ restoreFocus: true })}
            >
              {labelText('cancel', 'Cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              leadingIcon={<IconPlusOutline16 size={13} />}
              loading={busyKey === 'add-custom'}
              disabled={readOnly || Boolean(busyKey) || !customName.trim() || !customCommand.trim()}
            >
              {labelText('localCustomAddBtn', 'Add Custom CLI')}
            </Button>
          </div>
        </form>
      )}

      <ConfirmModal
        open={Boolean(pendingDelete)}
        onClose={() => { if (!busyKey) setPendingDelete(undefined) }}
        title={labelText('localRemoveTitle', 'Remove local CLI configuration')}
        message={pendingDelete?.kind === 'profile'
          ? labelText('localRemoveProfileMsg', `Retire isolated profile "${pendingDelete?.label ?? ''}"?`)
          : labelText('localRemoveCustomMsg', `Remove custom CLI "${pendingDelete?.label ?? ''}"?`)}
        confirmLabel={labelText('localCliDelete', 'Delete')}
        cancelLabel={labelText('cancel', 'Cancel')}
        confirmVariant="danger"
        confirmLoading={Boolean(busyKey?.startsWith('del:'))}
        onConfirm={() => void handleConfirmDelete()}
      />
    </section>
  )
}
