import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button, copyToClipboard, IconButton, IconRefreshOutline16 } from 'dsh-ui-kit'
import { useEffect, useRef, useState } from 'react'
import { api } from './api.js'
import {
  getBoundAccountsForDevice,
  getProfileRemainingHours,
  isDeviceNeedsSigning,
  isNativeControlMode,
  resolveDeviceDisplayState,
} from './device-view-model.js'
import {
  AlertTriangleIcon,
  CheckMiniIcon,
  ExpandWindowIcon,
  HomeButtonIcon,
  InfoCircleIcon,
  MaintenanceWrenchIcon,
  OfflineSlashIcon,
  PhoneDeviceIcon,
  UnlockIcon,
  UsbIcon,
  WifiIcon,
} from './icons.jsx'
import { PlatformBadge } from './platforms.js'

const SIGN_CMD = 'iphone-control sign'

export function DeviceCard({
  device,
  accounts = [],
  tileIndex = 0,
  active = false,
  selected = false,
  selecting = false,
  pausePolling = false,
  busy = false,
  t,
  onFocus,
  onToggleSelect,
  onInspect,
  onOpenScreen,
  onHealthCheck,
  onDiagnose,
  onHome,
  onWake,
  onNotify,
}) {
  const cardRef = useRef(null)
  const popoverRef = useRef(null)
  const [expiryOpen, setExpiryOpen] = useState(false)
  const [screenTick, setScreenTick] = useState(0)
  const [imgFailed, setImgFailed] = useState(false)
  const [inView, setInView] = useState(true)

  const state = resolveDeviceDisplayState(device, t)
  const isNative = isNativeControlMode(device)
  const needsSigning = isDeviceNeedsSigning(device)
  const expiryHours = getProfileRemainingHours(device)
  const displayName = device.name || device.model || device.id
  const isWifi = device.transport === 'wifi'
  const boundAccounts = getBoundAccountsForDevice(device.id, accounts)
  const canPollScreen = Boolean(
    device?.id && device.wdaReady && !imgFailed && (state.key === 'ready' || state.key === 'in_use') && !pausePolling && inView,
  )

  useEffect(() => {
    setImgFailed(false)
    setScreenTick((v) => v + 1)
  }, [device?.id, device?.wdaReady, device?.status])

  useEffect(() => {
    if (typeof IntersectionObserver !== 'function' || !cardRef.current) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        const hit = entries[0]
        setInView(Boolean(hit?.isIntersecting))
      },
      { threshold: 0.1 },
    )
    observer.observe(cardRef.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!canPollScreen) return undefined
    const intervalMs = 3000 + (tileIndex % 4) * 450
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      setScreenTick((v) => v + 1)
    }, intervalMs)
    return () => clearInterval(timer)
  }, [canPollScreen, tileIndex])

  useEffect(() => {
    if (expiryHours === null) setExpiryOpen(false)
  }, [device?.id, expiryHours])

  useEffect(() => {
    setExpiryOpen(false)
  }, [device?.id])

  useEffect(() => {
    if (!expiryOpen) return undefined
    const onDocPointerDown = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        setExpiryOpen(false)
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setExpiryOpen(false)
      }
    }
    document.addEventListener('pointerdown', onDocPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [expiryOpen])

  const handleCopySign = async () => {
    const ok = await copyToClipboard(SIGN_CMD)
    onNotify?.(ok ? t('deviceCmdCopiedOk') : t('deviceDiagCopyFail'), !ok)
  }

  const handleGlassClick = (e) => {
    if ((e.metaKey || e.ctrlKey || e.shiftKey) && onToggleSelect) {
      onToggleSelect(device, Boolean(e.shiftKey))
      return
    }
    onFocus?.(device)
  }

  const renderScreenContent = () => {
    if (state.key === 'needs_action' || state.key === 'maintenance' || state.key === 'offline') {
      const recoveryTitle = state.key === 'needs_action' && needsSigning
        ? t('deviceNeedsSignTitle')
        : state.label
      return (
        <div className="omnimux-social-phone-recovery" data-device-recovery={device.id}>
          <span className="omnimux-social-phone-recovery-icon" aria-hidden="true">
            {state.key === 'maintenance' ? (
              <MaintenanceWrenchIcon size={18} />
            ) : state.key === 'offline' ? (
              <OfflineSlashIcon size={18} />
            ) : (
              <AlertTriangleIcon size={18} />
            )}
          </span>
          <span className="omnimux-social-phone-recovery-title">{recoveryTitle}</span>
          {needsSigning && <span className="omnimux-social-phone-recovery-cmd">{SIGN_CMD}</span>}
          <div className="omnimux-social-phone-recovery-actions">
            <Button
              variant="secondary"
              size="xs"
              className="omnimux-social-phone-recovery-btn"
              data-device-open-diag={device.id}
              onClick={(e) => {
                e.stopPropagation()
                onDiagnose?.(device)
              }}
            >
              {t('deviceOpenDiagBtn')}
            </Button>
            {needsSigning && (
              <Button
                variant="outline"
                size="xs"
                className="omnimux-social-phone-recovery-btn"
                data-device-copy-sign={device.id}
                onClick={(e) => {
                  e.stopPropagation()
                  void handleCopySign()
                }}
              >
                {t('deviceCopyCmdBtn')}
              </Button>
            )}
          </div>
        </div>
      )
    }

    if (device.wdaReady && !imgFailed && screenTick > 0) {
      return (
        <img
          className="omnimux-social-phone-live-img"
          src={api.deviceScreenshotUrl(device.id, screenTick)}
          alt={displayName}
          draggable={false}
          onError={() => setImgFailed(true)}
        />
      )
    }

    return (
      <div className="omnimux-social-phone-standby">
        <span className="omnimux-social-phone-standby-island" aria-hidden="true" />
        <div className="omnimux-social-phone-standby-body">
          {boundAccounts.length > 0 ? (
            <div className="omnimux-social-phone-app-grid" data-count={Math.min(boundAccounts.length, 4)}>
              {boundAccounts.slice(0, 4).map((acc) => (
                <PlatformBadge
                  key={acc.id}
                  platform={acc.platform}
                  size={boundAccounts.length === 1 ? 30 : 22}
                  shape="rounded"
                  showTitle
                />
              ))}
            </div>
          ) : (
            <PhoneDeviceIcon size={24} />
          )}
        </div>
        <span className="omnimux-social-phone-standby-home" aria-hidden="true" />
      </div>
    )
  }

  return (
    <article
      ref={cardRef}
      className="omnimux-social-phone-col"
      data-device-card={device.id}
      data-device-state={state.key}
      data-active={active ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-selecting={selecting ? 'true' : undefined}
    >
      <header className="omnimux-social-phone-caption">
        <div className="omnimux-social-phone-caption-left">
          {onToggleSelect && (
            <Button
              variant="ghost"
              size="xs"
              staticScale
              role="checkbox"
              aria-checked={selected}
              aria-label={`${t('deviceSelectItem')} ${displayName}`}
              data-device-check={device.id}
              className="omnimux-social-circle-check omnimux-social-phone-select-reveal"
              onClick={(e) => {
                e.stopPropagation()
                onToggleSelect(device, Boolean(e.shiftKey))
              }}
            >
              <CheckMiniIcon size={11} />
            </Button>
          )}
          <span
            className="omnimux-social-phone-caption-title"
            title={displayName}
            onClick={handleGlassClick}
          >
            {displayName}
          </span>
        </div>

        <div className="omnimux-social-phone-caption-right">
          {expiryHours !== null ? (
            <div ref={popoverRef} className="omnimux-social-popover-anchor">
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-caption-attn"
                aria-haspopup="dialog"
                aria-expanded={expiryOpen}
                data-device-expiry-trigger={device.id}
                onClick={(e) => {
                  e.stopPropagation()
                  setExpiryOpen((v) => !v)
                }}
              >
                {expiryHours === 0
                  ? t('deviceProfileExpiredShort')
                  : t('deviceProfileExpiryShort').replace('{h}', String(expiryHours))}
              </Button>
              {expiryOpen && (
                <div
                  className="omnimux-social-expiry-popover"
                  role="dialog"
                  aria-label={t('deviceDriverProfileExpiryLabel')}
                  data-device-expiry-popover={device.id}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="omnimux-social-expiry-title">
                    {expiryHours === 0
                      ? t('deviceProfileExpiredPopoverTitle')
                      : t('deviceProfileExpiryPopoverTitle').replace('{h}', String(expiryHours))}
                  </div>
                  <div className="omnimux-social-expiry-cmd">{SIGN_CMD}</div>
                  <div className="omnimux-social-expiry-actions">
                    <Button
                      variant="primary"
                      size="xs"
                      data-device-expiry-copy={device.id}
                      onClick={() => void handleCopySign()}
                    >
                      {t('deviceCopyCmdBtn')}
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      data-device-expiry-diag={device.id}
                      onClick={() => {
                        setExpiryOpen(false)
                        onDiagnose?.(device)
                      }}
                    >
                      {t('deviceOpenDiagBtn')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : state.key === 'needs_action' && needsSigning ? (
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-caption-attn"
              data-device-needs-sign={device.id}
              onClick={(e) => {
                e.stopPropagation()
                onDiagnose?.(device)
              }}
            >
              {t('deviceNeedsSignShort')}
            </Button>
          ) : (
            <Tooltip label={isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')} side="top" delayMs={240}>
              <span className="omnimux-social-phone-meta-icon" aria-hidden="true">
                {isWifi ? <WifiIcon size={12} /> : <UsbIcon size={12} />}
              </span>
            </Tooltip>
          )}
          {typeof device.batteryLevel === 'number' && (
            <span className="omnimux-social-phone-battery">{device.batteryLevel}%</span>
          )}
        </div>
      </header>

      <div
        className="omnimux-social-iphone-chassis"
        data-active={active ? 'true' : undefined}
        onClick={handleGlassClick}
        onDoubleClick={(e) => {
          e.stopPropagation()
          onOpenScreen?.(device)
        }}
      >
        <div className="omnimux-social-iphone-bezel">
          <div className="omnimux-social-iphone-glass">
            {renderScreenContent()}
          </div>
        </div>
      </div>

      <div className="omnimux-social-phone-dock" role="toolbar" aria-label={t('deviceQuickControlsAria')}>
        <IconButton
          variant="ghost"
          size="xs"
          disabled={busy || !device.wdaReady}
          aria-label={t('deviceScreenHome')}
          title={t('deviceScreenHome')}
          data-device-dock-home={device.id}
          onClick={(e) => {
            e.stopPropagation()
            onHome?.(device)
          }}
        >
          <HomeButtonIcon size={14} />
        </IconButton>
        <IconButton
          variant="ghost"
          size="xs"
          disabled={busy || !device.wdaReady || isNative}
          aria-label={isNative ? t('deviceNativeWakeUnsupported') : t('deviceScreenWake')}
          title={isNative ? t('deviceNativeWakeUnsupported') : t('deviceScreenWake')}
          data-device-dock-wake={device.id}
          onClick={(e) => {
            e.stopPropagation()
            onWake?.(device)
          }}
        >
          <UnlockIcon size={14} />
        </IconButton>
        <IconButton
          variant="ghost"
          size="xs"
          disabled={busy}
          aria-label={t('deviceScreenRefresh')}
          title={t('deviceScreenRefresh')}
          data-device-dock-refresh={device.id}
          onClick={(e) => {
            e.stopPropagation()
            setImgFailed(false)
            setScreenTick((v) => v + 1)
            onHealthCheck?.(device)
          }}
        >
          <IconRefreshOutline16 size={14} />
        </IconButton>
        <IconButton
          variant="ghost"
          size="xs"
          disabled={busy}
          data-device-inspect-btn={device.id}
          aria-label={t('inspectAction')}
          title={t('inspectAction')}
          onClick={(e) => {
            e.stopPropagation()
            onInspect?.(device)
          }}
        >
          <InfoCircleIcon size={14} />
        </IconButton>
        <IconButton
          variant="ghost"
          size="xs"
          disabled={busy}
          data-device-screen-btn={device.id}
          aria-label={`${t('deviceExpandScreenBtn')} ${displayName}`}
          title={t('deviceExpandScreenBtn')}
          onClick={(e) => {
            e.stopPropagation()
            onOpenScreen?.(device)
          }}
        >
          <ExpandWindowIcon size={14} />
        </IconButton>
      </div>
    </article>
  )
}
