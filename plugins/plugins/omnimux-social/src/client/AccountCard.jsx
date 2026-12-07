import { useRef, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Badge,
  Button,
  CopyButton,
  IconButton,
  IconCloseOutline16,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconPlayOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
} from 'dsh-ui-kit'
import {
  ArchiveIcon,
  BrowserWindowIcon,
  FingerprintIcon,
  FolderTagIcon,
  GlobePinIcon,
  ShieldIcon,
} from './icons.jsx'
import { PlatformGlyph, resolvePlatformInfo } from './platforms.js'

function loginBadgeVariant(state) {
  if (state === 'logged_in') return 'success'
  if (state === 'expired' || state === 'suspended') return 'error'
  if (state === 'needs_login') return 'warning'
  return 'neutral'
}

function loginLabel(state, t) {
  if (state === 'logged_in') return t('loginLoggedIn')
  if (state === 'expired') return t('loginExpired')
  if (state === 'suspended') return t('loginSuspended')
  if (state === 'needs_login') return t('loginNeedsLogin')
  return t('loginUnknown')
}

function consistencyBadgeVariant(level) {
  if (level === 'pass') return 'success'
  if (level === 'high') return 'error'
  return 'warning'
}

function consistencyLabel(level, t) {
  if (level === 'pass') return t('consistencyPass')
  if (level === 'high') return t('consistencyHigh')
  return t('consistencyWarn')
}

export function formatPersonaLabel(personaId) {
  const raw = String(personaId || '').trim()
  if (!raw) return null
  if (/mac|darwin/i.test(raw)) return 'macOS'
  if (/win/i.test(raw)) return 'Windows'
  if (/linux/i.test(raw)) return 'Linux'
  return null
}

export function buildAccountCardMenuItems({ account, t, isBusy }) {
  const hasProfile = Boolean(account?.profileId)
  const isRunning = Boolean(account?.profileRunning && hasProfile)
  const items = []

  if (isRunning) {
    items.push({
      id: 'stop_browser',
      label: t('stopBrowser'),
      icon: <IconCloseOutline16 size={14} />,
      disabled: isBusy,
    })
  }
  items.push(
    {
      id: 'probe_login',
      label: t('probeLogin'),
      icon: <IconRefreshOutline16 size={14} />,
      disabled: isBusy || !hasProfile,
    },
    {
      id: 'relogin',
      label: t('reloginClearCookies'),
      icon: <IconPlayOutline16 size={14} />,
      disabled: isBusy,
    },
    { type: 'separator', id: 'sep_env' },
    {
      id: 'details',
      label: t('inspectorTitle'),
      icon: <IconEditOutline16 size={14} />,
      disabled: isBusy,
    },
    {
      id: 'detect_suite',
      label: t('menuFingerprintCheck'),
      icon: <ShieldIcon size={14} />,
      disabled: isBusy || !hasProfile,
    },
    {
      id: 'rerandomize',
      label: t('menuRandomizeFingerprint'),
      icon: <FingerprintIcon size={14} />,
      disabled: isBusy || !hasProfile || isRunning,
    },
    { type: 'separator', id: 'sep_danger' },
    {
      id: 'toggle_archive',
      label: account?.status === 'archived' ? t('menuRestoreAccount') : t('menuArchiveAccount'),
      icon: <ArchiveIcon size={14} />,
      disabled: isBusy,
    },
    {
      id: 'delete',
      label: t('deleteAccount'),
      icon: <IconTrashOutline16 size={14} />,
      danger: true,
      disabled: isBusy,
    },
  )
  return items
}

function stopNestedKey(e) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.stopPropagation()
  }
}

export function AccountCard({
  account,
  t,
  busyId,
  onSelect,
  onToggleAgent,
  onLaunchBrowser,
  onStopBrowser,
  onProbeLogin,
  onRelogin,
  onDetectFingerprint,
  onRandomizeFingerprint,
  onToggleArchive,
  onRequestDelete,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const triggerRef = useRef(null)
  const plat = resolvePlatformInfo(account.platform)
  const cons = account.consistency || { level: 'warn', score: 0 }
  const isBusy = busyId === account.id
  const personaLabel = formatPersonaLabel(account.profilePersona)
  const proxyKindLabel = account.proxyKind ? String(account.proxyKind).toUpperCase() : null
  const effectiveMenuOpen = menuOpen && !isBusy
  const menuItems = buildAccountCardMenuItems({ account, t, isBusy })

  const handleMenuSelect = (itemId) => {
    setMenuOpen(false)
    switch (itemId) {
      case 'stop_browser':
        onStopBrowser?.(account)
        break
      case 'probe_login':
        onProbeLogin?.(account)
        break
      case 'relogin':
        onRelogin?.(account)
        break
      case 'details':
        onSelect?.(account)
        break
      case 'detect_suite':
        onDetectFingerprint?.(account)
        break
      case 'rerandomize':
        onRandomizeFingerprint?.(account)
        break
      case 'toggle_archive':
        onToggleArchive?.(account)
        break
      case 'delete':
        onRequestDelete?.(account)
        break
      default:
        break
    }
  }

  return (
    <div
      className="omnimux-social-card omnimux-social-card-interactive omnimux-social-acc-card"
      data-account-id={account.id}
      data-archived={account.status === 'archived' ? 'true' : undefined}
      data-menu-open={effectiveMenuOpen ? 'true' : undefined}
      role="button"
      tabIndex={0}
      aria-label={account.handle}
      onClick={() => onSelect(account)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onSelect(account)
        }
      }}
    >
      <div className="omnimux-social-acc-head">
        <div className="omnimux-social-acc-identity">
          <PlatformGlyph platform={account.platform} size={15} />
          <span className="omnimux-social-acc-handle" title={account.handle}>
            {account.handle}
          </span>
          <span className="omnimux-social-muted-tag">{plat.label}</span>
        </div>
        <div className="omnimux-social-acc-status-wrap">
          {account.profileRunning && (
            <span className="omnimux-social-running-pill">{t('windowRunning')}</span>
          )}
          {account.loginState === 'logged_in' ? (
            <span className="omnimux-social-status-dot" data-tone="success">
              <span className="omnimux-social-dot" aria-hidden="true" />
              <span>{loginLabel(account.loginState, t)}</span>
            </span>
          ) : (
            <Badge variant={loginBadgeVariant(account.loginState)}>
              {loginLabel(account.loginState, t)}
            </Badge>
          )}
        </div>
      </div>

      <div className="omnimux-social-acc-meta">
        <div className="omnimux-social-acc-meta-row">
          <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
            <BrowserWindowIcon size={14} />
          </span>
          <span
            className={`omnimux-social-acc-meta-val${account.profileId ? '' : ' omnimux-social-acc-meta-val-muted'}`}
            title={account.profileName || account.profileId || ''}
          >
            {account.profileName || account.profileId || t('unassigned')}
          </span>
          {personaLabel && (
            <span className="omnimux-social-acc-meta-pill">{personaLabel}</span>
          )}
          {account.profileId && (
            <span
              className="omnimux-social-acc-copy"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={stopNestedKey}
            >
              <CopyButton
                text={account.profileId}
                label=""
                copiedLabel=""
                errorLabel=""
                size="xs"
                variant="ghost"
                staticScale
                aria-label={t('copyProfileId')}
                title={t('copyProfileId')}
              />
            </span>
          )}
        </div>

        <div className="omnimux-social-acc-meta-row">
          <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
            <GlobePinIcon size={14} />
          </span>
          <span
            className={`omnimux-social-acc-meta-val${account.proxyLabel ? '' : ' omnimux-social-acc-meta-val-muted'}`}
            title={account.proxyLabel || ''}
          >
            {account.proxyLabel || t('directProxyShort')}
          </span>
          {proxyKindLabel && (
            <span className="omnimux-social-acc-meta-pill">{proxyKindLabel}</span>
          )}
        </div>

        {account.group && account.group !== 'default' && (
          <div className="omnimux-social-acc-meta-row">
            <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
              <FolderTagIcon size={14} />
            </span>
            <span className="omnimux-social-acc-meta-val" title={account.group}>
              {account.group}
            </span>
          </div>
        )}

        {cons.level !== 'pass' && (
          <div className="omnimux-social-acc-meta-row">
            <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
              <ShieldIcon size={14} />
            </span>
            <Badge variant={consistencyBadgeVariant(cons.level)}>
              {`${consistencyLabel(cons.level, t)} ${cons.score}`}
            </Badge>
          </div>
        )}
      </div>

      <div
        className="omnimux-social-toolbar-row omnimux-social-acc-foot"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={stopNestedKey}
      >
        <div className="omnimux-social-inline-switch-wrap">
          <Button
            variant="ghost"
            size="xs"
            staticScale
            className="omnimux-social-switch"
            role="switch"
            aria-checked={Boolean(account.agent_usable)}
            aria-label={account.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}
            disabled={isBusy}
            data-agent-toggle={account.id}
            onClick={() => onToggleAgent(account, !account.agent_usable)}
          >
            <span className="omnimux-social-switch-thumb" />
          </Button>
          <span>{account.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}</span>
        </div>

        <div className="omnimux-social-acc-actions">
          <span className="omnimux-social-acc-launch-wrap">
            <Button
              variant="secondary"
              size="xs"
              className="omnimux-social-acc-launch-btn"
              disabled={isBusy || !account.profileId}
              onClick={() => onLaunchBrowser(account)}
            >
              {t('openBrowser')}
            </Button>
          </span>
          <Menu
            open={effectiveMenuOpen}
            portal
            dense
            align="end"
            anchorRef={triggerRef}
            returnFocus={() => triggerRef.current}
            items={menuItems}
            onSelect={handleMenuSelect}
            onClose={() => setMenuOpen(false)}
            anchor={(
              <IconButton
                ref={triggerRef}
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-acc-more-btn"
                aria-label={t('accountMoreActions')}
                aria-haspopup="menu"
                aria-expanded={effectiveMenuOpen}
                data-account-menu={account.id}
                disabled={isBusy}
                onClick={() => setMenuOpen((prev) => !prev)}
                onKeyDown={(e) => {
                  if (!isBusy && !menuOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                    e.preventDefault()
                    setMenuOpen(true)
                  }
                }}
              >
                <IconEllipsisOutline16 size={15} />
              </IconButton>
            )}
          />
        </div>
      </div>
    </div>
  )
}
