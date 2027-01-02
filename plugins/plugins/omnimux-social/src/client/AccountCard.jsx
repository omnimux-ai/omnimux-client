import { useRef, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Badge,
  Button,
  CopyButton,
  IconButton,
  IconCheckOutline16,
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
  PhoneDeviceIcon,
  ShieldIcon,
} from './icons.jsx'
import { formatGroupLabel, PlatformBadge, resolvePlatformInfo } from './platforms.js'

export function loginBadgeVariant(state) {
  if (state === 'logged_in') return 'success'
  if (state === 'expired' || state === 'suspended') return 'error'
  if (state === 'needs_login') return 'warning'
  return 'neutral'
}

export function loginLabel(state, t) {
  if (state === 'logged_in') return t('loginLoggedIn')
  if (state === 'expired') return t('loginExpired')
  if (state === 'suspended') return t('loginSuspended')
  if (state === 'needs_login') return t('loginNeedsLogin')
  return t('loginUnknown')
}

export function consistencyBadgeVariant(level) {
  if (level === 'pass') return 'success'
  if (level === 'high') return 'error'
  return 'warning'
}

export function consistencyLabel(level, t) {
  if (level === 'pass') return t('consistencyPass')
  if (level === 'high') return t('consistencyHigh')
  return t('consistencyWarn')
}

export function resolveAccountNetStatus(account, networkResult) {
  const currentProxyId = account?.resolvedProxyId || account?.proxyId || null
  const matchedNetworkResult =
    networkResult && (!('proxyId' in networkResult) || (networkResult.proxyId ?? null) === currentProxyId)
      ? networkResult
      : null
  return matchedNetworkResult || (
    typeof account?.proxyLastOk === 'boolean'
      ? {
          status: account.proxyLastOk ? 'ok' : 'failed',
          ok: account.proxyLastOk,
          latencyMs: typeof account.proxyLatencyMs === 'number' ? account.proxyLatencyMs : null,
          exitIp: account.exitIp || null,
          error: account.proxyLastError || null,
        }
      : null
  )
}

export function formatNetStatusLabel(netStatus, t) {
  if (!netStatus || netStatus.status === 'skipped') return null
  if (!netStatus.ok) return t('networkFailed')
  if (typeof netStatus.latencyMs === 'number') {
    return t('networkCheckResultLatency').replace('{ms}', String(netStatus.latencyMs))
  }
  return t('networkOk')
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
  const isOfficial = account?.runtimeKind === 'official_api'
  if (isOfficial) {
    return [
      {
        id: 'probe_login',
        label: t('refresh'),
        icon: <IconRefreshOutline16 size={14} />,
        disabled: isBusy,
      },
      {
        id: 'relogin',
        label: t('officialReconnectBtn'),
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
      { type: 'separator', id: 'sep_danger' },
      {
        id: 'delete',
        label: t('officialDisconnectBtn'),
        icon: <IconTrashOutline16 size={14} />,
        danger: true,
        disabled: isBusy,
      },
    ]
  }
  const isDevice = account?.runtimeKind === 'device'
  const hasProfile = Boolean(account?.profileId)
  const hasDevice = Boolean(account?.deviceId)
  const hasProxy = Boolean(account?.resolvedProxyId || account?.proxyId || account?.proxyLabel)
  const isRunning = isDevice
    ? Boolean(hasDevice && account?.deviceLeaseAccountId === account?.id)
    : Boolean(account?.profileRunning && hasProfile)
  const items = []

  if (isRunning) {
    items.push({
      id: 'stop_browser',
      label: isDevice ? t('deviceReleaseLeaseBtn') : t('stopBrowser'),
      icon: <IconCloseOutline16 size={14} />,
      disabled: isBusy,
    })
  }
  items.push(
    {
      id: 'probe_login',
      label: t('probeLogin'),
      icon: <IconRefreshOutline16 size={14} />,
      disabled: isBusy || (isDevice ? !hasDevice : !hasProfile),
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
  )
  if (!isDevice) {
    items.push(
      {
        id: 'check_network',
        label: t('checkNetwork'),
        icon: <GlobePinIcon size={14} />,
        disabled: isBusy || !hasProxy,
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
    )
  }
  items.push(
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

export function SelectionCheckbox({ checked, disabled = false, label, dataProps, onToggle }) {
  const ariaChecked = checked === 'mixed' ? 'mixed' : checked ? 'true' : 'false'
  return (
    <span
      role="checkbox"
      tabIndex={disabled ? -1 : 0}
      aria-checked={ariaChecked}
      aria-disabled={disabled ? 'true' : undefined}
      aria-label={label}
      data-disabled={disabled ? 'true' : undefined}
      className="omnimux-social-checkbox"
      {...dataProps}
      onMouseDown={(e) => {
        if (disabled) return
        if (e.shiftKey) e.preventDefault()
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (disabled) return
        onToggle?.(Boolean(e.shiftKey))
      }}
      onKeyDown={(e) => {
        if (disabled) return
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          onToggle?.(Boolean(e.shiftKey))
        }
      }}
    >
      {ariaChecked === 'true' ? (
        <IconCheckOutline16 size={11} />
      ) : ariaChecked === 'mixed' ? (
        <span className="omnimux-social-checkbox-minus" aria-hidden="true" />
      ) : null}
    </span>
  )
}

export function AccountCard({
  account,
  t,
  busyId,
  busyIds,
  selected = false,
  networkResult = null,
  onSelect,
  onToggleSelect,
  onLaunchBrowser,
  onStopBrowser,
  onProbeLogin,
  onRelogin,
  onCheckNetwork,
  onDetectFingerprint,
  onRandomizeFingerprint,
  onToggleArchive,
  onRequestDelete,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const triggerRef = useRef(null)
  const isOfficial = account?.runtimeKind === 'official_api'
  const isDevice = account?.runtimeKind === 'device'
  const isDeviceRunning = Boolean(isDevice && account?.deviceId && account?.deviceLeaseAccountId === account?.id)
  const plat = resolvePlatformInfo(account.platform)
  const cons = account.consistency || { level: 'warn', score: 0 }
  const isBusy = Boolean(busyIds?.has?.(account.id) || busyId === account.id)
  const personaLabel = formatPersonaLabel(account.profilePersona)
  const proxyKindLabel = account.proxyKind ? String(account.proxyKind).toUpperCase() : null
  const effectiveMenuOpen = menuOpen && !isBusy
  const menuItems = buildAccountCardMenuItems({ account, t, isBusy })
  const currentProxyId = account.resolvedProxyId || account.proxyId || null
  const netStatus = resolveAccountNetStatus(account, networkResult)
  const netLabel = formatNetStatusLabel(netStatus, t)
  const hasDistinctDisplayName = Boolean(
    account.displayName && account.displayName.trim() && account.displayName.trim() !== account.handle,
  )
  const groupLabel = formatGroupLabel(account.group ?? account.groupName, t)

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
      case 'check_network':
        onCheckNetwork?.(account)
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
      data-selected={selected ? 'true' : undefined}
      data-menu-open={effectiveMenuOpen ? 'true' : undefined}
      onClick={(e) => {
        if ((e.metaKey || e.ctrlKey || e.shiftKey) && onToggleSelect) {
          onToggleSelect(account, Boolean(e.shiftKey))
          return
        }
        onSelect(account)
      }}
    >
      <div className="omnimux-social-acc-head">
        <div className="omnimux-social-acc-identity">
          <span className="omnimux-social-acc-lead" data-selectable={onToggleSelect ? 'true' : undefined}>
            <span className="omnimux-social-acc-lead-glyph" role="img" aria-label={plat.label} title={plat.label}>
              <PlatformBadge platform={account.platform} size={20} shape="rounded" />
            </span>
            {onToggleSelect && (
              <span className="omnimux-social-acc-lead-check">
                <SelectionCheckbox
                  checked={selected}
                  label={`${t('selectAccount')} ${account.handle}`}
                  dataProps={{ 'data-account-check': account.id }}
                  onToggle={(shiftKey) => onToggleSelect(account, shiftKey)}
                />
              </span>
            )}
          </span>
          <Button
            variant="ghost"
            size="xs"
            staticScale
            className="omnimux-social-acc-handle"
            title={hasDistinctDisplayName ? account.displayName : account.handle}
          >
            {hasDistinctDisplayName ? account.displayName : account.handle}
          </Button>
          {hasDistinctDisplayName && (
            <span className="omnimux-social-acc-meta-val omnimux-social-acc-meta-val-muted" title={account.handle}>
              {account.handle}
            </span>
          )}
        </div>
        <div className="omnimux-social-acc-status-wrap">
          {isDevice ? (
            isDeviceRunning && <span className="omnimux-social-running-pill">{t('deviceStatusBusy')}</span>
          ) : (
            account.profileRunning && <span className="omnimux-social-running-pill">{t('windowRunning')}</span>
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
        {isOfficial ? (
          <div className="omnimux-social-acc-meta-row">
            <Badge variant="info">{t('runtimeOfficialApi')}</Badge>
            {account.capabilities?.publish_direct && (
              <Badge variant="neutral">{t('officialCapDirectPost')}</Badge>
            )}
            {account.capabilities?.upload_draft !== false && (
              <Badge variant="neutral">{t('officialCapInboxDraft')}</Badge>
            )}
            <Badge variant="neutral">{t('officialCapBasicProfile')}</Badge>
          </div>
        ) : isDevice ? (
          <>
            <div className="omnimux-social-acc-meta-row">
              <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
                <PhoneDeviceIcon size={14} />
              </span>
              <span
                className={`omnimux-social-acc-meta-val${account.deviceId ? '' : ' omnimux-social-acc-meta-val-muted'}`}
                title={account.deviceName || account.deviceId || ''}
              >
                {account.deviceName || account.deviceId || t('deviceUnboundLabel')}
              </span>
              {account.deviceTransport && (
                <span className="omnimux-social-acc-meta-val omnimux-social-acc-meta-val-muted">
                  {account.deviceTransport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')}
                </span>
              )}
              {account.deviceId && (
                account.deviceWdaReady ? (
                  <span className="omnimux-social-muted-tag">{t('deviceStatusOnline')}</span>
                ) : (
                  <span className="omnimux-social-net-pill" data-tone="error">
                    {t('deviceStatusWdaMissing')}
                  </span>
                )
              )}
            </div>

            <div className="omnimux-social-acc-meta-row">
              <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
                <GlobePinIcon size={14} />
              </span>
              <span
                className="omnimux-social-acc-meta-val omnimux-social-acc-meta-val-muted"
                title={account.deviceNetworkNote || account.deviceExitTag || ''}
              >
                {account.deviceNetworkNote || account.deviceExitTag || '—'}
              </span>
            </div>
          </>
        ) : (
          <>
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
                <span className="omnimux-social-acc-meta-val omnimux-social-acc-meta-val-muted">{personaLabel}</span>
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
                <span className="omnimux-social-acc-meta-val omnimux-social-acc-meta-val-muted">{proxyKindLabel}</span>
              )}
              {(account.proxyLabel || currentProxyId) && netLabel && (
                netStatus.ok ? (
                  <span
                    className="omnimux-social-acc-meta-val omnimux-social-acc-meta-val-muted omnimux-social-table-num"
                    data-account-net={account.id}
                    title={netStatus.exitIp || t('networkOk')}
                  >
                    {netLabel}
                  </span>
                ) : (
                  <span
                    className="omnimux-social-net-pill"
                    data-tone="error"
                    data-account-net={account.id}
                    title={netStatus.error || t('networkFailed')}
                  >
                    {netLabel}
                  </span>
                )
              )}
            </div>
          </>
        )}

        <div className="omnimux-social-acc-meta-row">
          <span className="omnimux-social-acc-meta-icon" aria-hidden="true">
            <FolderTagIcon size={14} />
          </span>
          <span className="omnimux-social-acc-meta-val" title={groupLabel}>
            {groupLabel}
          </span>
        </div>

        {!isOfficial && cons.level !== 'pass' && (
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
        <div className="omnimux-social-acc-actions">
          <span className="omnimux-social-acc-launch-wrap">
            {isOfficial ? (
              account.loginState === 'expired' ? (
                <Button
                  variant="primary"
                  size="xs"
                  className="omnimux-social-acc-launch-btn"
                  disabled={isBusy}
                  onClick={() => onRelogin?.(account)}
                >
                  {t('officialReconnectBtn')}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="xs"
                  className="omnimux-social-acc-launch-btn"
                  disabled={isBusy}
                  onClick={() => onProbeLogin?.(account)}
                >
                  {t('refresh')}
                </Button>
              )
            ) : (
              <Button
                variant="secondary"
                size="xs"
                className="omnimux-social-acc-launch-btn"
                disabled={isBusy || (isDevice ? !account.deviceId : !account.profileId)}
                onClick={() => onLaunchBrowser(account)}
              >
                {isDevice ? t('deviceOpenScreenBtn') : t('openBrowser')}
              </Button>
            )}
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
