import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  IconButton,
  IconCheckOutline16,
  IconCloseOutline16,
  IconCopyOutline16,
  IconRefreshOutline16,
  IconSendOutline16,
  InputField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { isNativeControlMode } from './device-view-model.js'
import {
  AppLaunchIcon,
  DownloadIcon,
  GridViewIcon,
  HomeButtonIcon,
  KeyboardTextIcon,
  PhoneDeviceIcon,
  PhotoPushIcon,
  UnlockIcon,
  UsbIcon,
  WifiIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './icons.jsx'
import { resolvePlatformInfo, SOCIAL_PLATFORMS } from './platforms.js'

const ZOOM_LEVELS = ['compact', 'normal', 'large']

export function DeviceScreenModal({
  open,
  onClose,
  device,
  account = null,
  accounts = [],
  loginSession = null,
  loginConfirming = false,
  onConfirmLogin,
  onCancelLogin,
  publishContext = null,
  onConfirmPublish,
  onDeviceUpdated,
  onNotify,
  t,
}) {
  const baseId = useId()
  const pointerDownRef = useRef(null)
  const frameRef = useRef(null)
  const connectingRef = useRef(false)
  const appPickerRef = useRef(null)
  const fileInputRef = useRef(null)

  const [connecting, setConnecting] = useState(false)
  const [wdaReady, setWdaReady] = useState(Boolean(device?.wdaReady))
  const [activeBackend, setActiveBackend] = useState(device?.activeBackend || null)
  const [controlMode, setControlMode] = useState(device?.controlMode || null)
  const [nativeMediaNotice, setNativeMediaNotice] = useState(false)
  const probeGenRef = useRef(0)
  const [feedMode, setFeedMode] = useState('mjpeg')
  const [streamBust, setStreamBust] = useState(0)
  const [snapTick, setSnapTick] = useState(0)
  const [screenInfo, setScreenInfo] = useState({ width: 390, height: 844 })
  const [activeApp, setActiveApp] = useState(null)
  const [selectedPlatform, setSelectedPlatform] = useState('')
  const [uploadingMedia, setUploadingMedia] = useState(false)
  const [problem, setProblem] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [textInput, setTextInput] = useState('')
  const [loginHandle, setLoginHandle] = useState('')
  const [confirmingLogin, setConfirmingLogin] = useState(false)
  const [publishUrl, setPublishUrl] = useState('')
  const [confirmingPublish, setConfirmingPublish] = useState(false)
  const [zoomPreset, setZoomPreset] = useState('normal')
  const [appPickerOpen, setAppPickerOpen] = useState(false)
  const [textDrawerOpen, setTextDrawerOpen] = useState(false)

  const isConfirmingLogin = Boolean(loginConfirming || confirmingLogin)
  const deviceId = device?.id || account?.deviceId || ''
  const targetPlatform = loginSession?.platform || publishContext?.platform || account?.platform || ''

  const boundPlatforms = useMemo(() => {
    const out = []
    const seen = new Set()
    if (targetPlatform) {
      seen.add(targetPlatform)
      out.push(targetPlatform)
    }
    for (const acc of accounts) {
      if (acc && acc.status !== 'archived' && acc.runtimeKind === 'device' && acc.deviceId === deviceId && acc.platform && !seen.has(acc.platform)) {
        seen.add(acc.platform)
        out.push(acc.platform)
      }
    }
    return out
  }, [accounts, deviceId, targetPlatform])

  const appOptions = useMemo(() => {
    const seen = new Set()
    const items = []
    for (const pid of boundPlatforms) {
      const info = resolvePlatformInfo(pid)
      seen.add(info.id)
      items.push({ value: info.id, label: info.label })
    }
    for (const p of SOCIAL_PLATFORMS) {
      if (seen.has(p.id)) continue
      seen.add(p.id)
      items.push({ value: p.id, label: p.label })
    }
    return items
  }, [boundPlatforms])

  const probeDevice = async () => {
    if (!deviceId) return
    const gen = ++probeGenRef.current
    connectingRef.current = true
    setConnecting(true)
    setProblem('')
    try {
      const res = await api.connectDevice(deviceId)
      if (gen !== probeGenRef.current) return
      const ready = Boolean(res?.wdaReady)
      const nextBackend = res?.activeBackend ?? res?.device?.activeBackend ?? device?.activeBackend ?? null
      const nextMode = nextBackend === 'wda_direct'
        ? null
        : (res?.controlMode ?? res?.device?.controlMode ?? device?.controlMode ?? null)
      const nextIsNative = isNativeControlMode({ activeBackend: nextBackend, controlMode: nextMode })
      setWdaReady(ready)
      setActiveBackend(nextBackend)
      setControlMode(nextMode)
      const sw = Number(res?.screenInfo?.width ?? res?.screenInfo?.screenSize?.width)
      const sh = Number(res?.screenInfo?.height ?? res?.screenInfo?.screenSize?.height)
      if (Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
        setScreenInfo({ width: sw, height: sh })
      }
      if (res?.activeApp) {
        setActiveApp(res.activeApp.bundleId || res.activeApp.name || null)
      }
      setProblem(res?.problem || '')
      setFeedMode(ready && !nextIsNative ? 'mjpeg' : 'snapshot')
      setStreamBust((v) => v + 1)
      setSnapTick((v) => v + 1)
      await onDeviceUpdated?.({ silent: true })
    } catch (err) {
      if (gen !== probeGenRef.current) return
      setWdaReady(false)
      setFeedMode('offline')
      setProblem(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      if (gen === probeGenRef.current) {
        connectingRef.current = false
        setConnecting(false)
      }
    }
  }

  useEffect(() => {
    if (!open || !deviceId) {
      probeGenRef.current += 1
      setAppPickerOpen(false)
      setTextDrawerOpen(false)
      return undefined
    }
    const initialNative = isNativeControlMode(device)
    setWdaReady(Boolean(device?.wdaReady))
    setActiveBackend(device?.activeBackend || null)
    setControlMode(device?.activeBackend === 'wda_direct' ? null : (device?.controlMode || null))
    setNativeMediaNotice(false)
    setFeedMode(device?.wdaReady && !initialNative ? 'mjpeg' : 'snapshot')
    setActiveApp(null)
    setSelectedPlatform(targetPlatform || boundPlatforms[0] || SOCIAL_PLATFORMS[0]?.id || 'tiktok')
    setTextInput('')
    setLoginHandle(account?.handle || '')
    setConfirmingLogin(false)
    setPublishUrl('')
    setZoomPreset('normal')
    setAppPickerOpen(false)
    setTextDrawerOpen(false)
    setStreamBust((v) => v + 1)
    setSnapTick((v) => v + 1)
    void probeDevice()
    return () => {
      probeGenRef.current += 1
    }
  }, [open, deviceId])

  useEffect(() => {
    if (!open || !deviceId || feedMode !== 'snapshot') return undefined
    const timer = setInterval(() => {
      setSnapTick((v) => v + 1)
    }, 1500)
    return () => clearInterval(timer)
  }, [open, deviceId, feedMode])

  useEffect(() => {
    if (!open || !appPickerOpen) return undefined
    const onPointerDown = (e) => {
      if (appPickerRef.current && !appPickerRef.current.contains(e.target)) {
        setAppPickerOpen(false)
      }
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setAppPickerOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, appPickerOpen])

  const sendAction = async (payload) => {
    if (!deviceId || actionBusy) return
    setActionBusy(true)
    try {
      const res = await api.deviceAction(deviceId, payload)
      if (res && feedMode === 'snapshot') {
        setSnapTick((v) => v + 1)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setProblem(msg)
      onNotify?.(msg, true)
    } finally {
      setActionBusy(false)
    }
  }

  const handleLaunchApp = async (explicitPlatform = null) => {
    const plat = explicitPlatform || selectedPlatform || targetPlatform
    if (!deviceId || !plat || actionBusy) return
    setActionBusy(true)
    try {
      const res = await api.launchDeviceApp(deviceId, { platform: plat })
      if (res?.warning) setProblem(res.warning)
      if (res?.bundleId) setActiveApp(res.bundleId)
      if (feedMode === 'snapshot') setSnapTick((v) => v + 1)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setProblem(msg)
      onNotify?.(msg, true)
    } finally {
      setActionBusy(false)
    }
  }

  const handleSaveScreenshot = async () => {
    if (!deviceId || actionBusy) return
    setActionBusy(true)
    try {
      const res = await fetch(api.deviceScreenshotUrl(deviceId, Date.now()), { credentials: 'same-origin' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = `${device?.name || deviceId}-screen-${Date.now()}.png`
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setProblem(msg)
      onNotify?.(msg, true)
    } finally {
      setActionBusy(false)
    }
  }

  const handleImportMediaFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !deviceId) return
    setUploadingMedia(true)
    try {
      const uploaded = await api.uploadPublishMedia(file)
      const mediaHash = uploaded?.media?.sha256 || uploaded?.sha256 || uploaded?.mediaHash
      if (!mediaHash) {
        throw new Error(t('errorOperation'))
      }
      await api.importDeviceMedia(deviceId, { mediaHash })
      setProblem('')
      if (feedMode === 'snapshot') setSnapTick((v) => v + 1)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setProblem(msg)
      onNotify?.(msg, true)
    } finally {
      setUploadingMedia(false)
    }
  }

  const handlePointerDown = (e) => {
    if (!wdaReady || !frameRef.current) return
    pointerDownRef.current = {
      x: e.clientX,
      y: e.clientY,
      time: Date.now(),
    }
  }

  const handlePointerUp = (e) => {
    const start = pointerDownRef.current
    pointerDownRef.current = null
    if (!start || !wdaReady || !frameRef.current) return
    const rect = frameRef.current.getBoundingClientRect()
    if (!rect.width || !rect.height) return

    const clampPoint = (cx, cy) => ({
      x: Math.max(0, Math.min(screenInfo.width, Math.round(((cx - rect.left) / rect.width) * screenInfo.width))),
      y: Math.max(0, Math.min(screenInfo.height, Math.round(((cy - rect.top) / rect.height) * screenInfo.height))),
    })

    const dx = Math.abs(e.clientX - start.x)
    const dy = Math.abs(e.clientY - start.y)
    const ptEnd = clampPoint(e.clientX, e.clientY)
    if (dx < 10 && dy < 10) {
      void sendAction({ action: 'tap', x: ptEnd.x, y: ptEnd.y })
      return
    }
    const ptStart = clampPoint(start.x, start.y)
    const durationMs = Math.max(120, Math.min(1200, Date.now() - start.time))
    void sendAction({
      action: 'swipe',
      startX: ptStart.x,
      startY: ptStart.y,
      endX: ptEnd.x,
      endY: ptEnd.y,
      durationMs,
    })
  }

  const handleSendText = async (mode) => {
    const value = textInput
    if (!value) return
    await sendAction({ action: mode, text: value })
    if (mode === 'type') setTextInput('')
  }

  const handleConfirmPublishClick = async () => {
    if (!publishContext || !onConfirmPublish) return
    setConfirmingPublish(true)
    try {
      await onConfirmPublish({
        recordId: publishContext.recordId,
        accountId: publishContext.accountId || account?.id,
        publishedUrl: publishUrl.trim() || undefined,
      })
      onClose?.()
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setConfirmingPublish(false)
    }
  }

  const handleConfirmLoginClick = async () => {
    const trimmed = loginHandle.trim()
    if (!trimmed || !onConfirmLogin) return
    setConfirmingLogin(true)
    try {
      await onConfirmLogin({ handle: trimmed, displayName: trimmed })
      onClose?.()
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setConfirmingLogin(false)
    }
  }

  const handleCloseClick = () => {
    if (isConfirmingLogin || confirmingPublish) return
    onClose?.()
  }

  const stepZoom = (delta) => {
    setZoomPreset((prev) => {
      const idx = ZOOM_LEVELS.indexOf(prev)
      const next = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, (idx === -1 ? 1 : idx) + delta))
      return ZOOM_LEVELS[next]
    })
  }

  const platInfo = targetPlatform ? resolvePlatformInfo(targetPlatform) : null
  const isNative = isNativeControlMode({ activeBackend, controlMode })
  const currentPlatform = selectedPlatform || targetPlatform || appOptions[0]?.value || 'tiktok'
  const selectedAppLabel = appOptions.find((opt) => opt.value === currentPlatform)?.label || currentPlatform
  const modalTitle = device?.name ? `${t('deviceScreenTitle')} ${device.name}` : t('deviceScreenTitle')

  return (
    <Modal
      open={open}
      onClose={handleCloseClick}
      title={modalTitle}
      headless
      className="omnimux-social-screen-modal"
    >
      <div className="omnimux-social-screen-shell" data-screen-modal="true" data-zoom={zoomPreset}>
        <div className="omnimux-social-screen-topbar">
          <div className="omnimux-social-screen-top-id">
            <h2 className="omnimux-social-screen-title">{device?.name || deviceId || t('deviceScreenTitle')}</h2>
            {device?.transport && (
              <span className="omnimux-social-screen-meta">
                {device.transport === 'wifi' ? <WifiIcon size={13} /> : <UsbIcon size={13} />}
                <span>{device.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')}</span>
              </span>
            )}
            {account?.handle && <span className="omnimux-social-screen-meta">{account.handle}</span>}
            {activeApp ? (
              <span className="omnimux-social-screen-app-tag omnimux-social-mono-inline" data-screen-active-app={activeApp}>
                {activeApp}
              </span>
            ) : (
              platInfo && <span className="omnimux-social-screen-meta">{platInfo.label}</span>
            )}
            {(connecting || feedMode === 'offline') && (
              <Badge variant="warning">
                {connecting ? t('deviceScreenConnecting') : t('deviceStatusWdaMissing')}
              </Badge>
            )}
          </div>

          <div className="omnimux-social-screen-top-actions">
            {isNative ? (
              <span className="omnimux-social-screen-native-pill" data-screen-native-mode="true">
                {t('deviceScreenNativeSnapshotLabel')}
              </span>
            ) : (
              <div className="omnimux-social-screen-seg">
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-screen-seg-btn"
                  data-active={feedMode === 'mjpeg' ? 'true' : 'false'}
                  disabled={!deviceId || connecting || !wdaReady}
                  data-screen-mode="mjpeg"
                  onClick={() => {
                    setStreamBust((v) => v + 1)
                    setFeedMode('mjpeg')
                  }}
                >
                  {t('deviceScreenLiveMjpeg')}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-screen-seg-btn"
                  data-active={feedMode === 'snapshot' ? 'true' : 'false'}
                  disabled={!deviceId || connecting}
                  data-screen-mode="snapshot"
                  onClick={() => {
                    setSnapTick((v) => v + 1)
                    setFeedMode('snapshot')
                  }}
                >
                  {t('deviceScreenSnapshotMode')}
                </Button>
              </div>
            )}

            <div className="omnimux-social-screen-zoom-group">
              <IconButton
                variant="ghost"
                size="xs"
                data-screen-zoom-out="true"
                disabled={zoomPreset === 'compact'}
                aria-label={t('deviceScreenZoomOut')}
                title={t('deviceScreenZoomOut')}
                onClick={() => stepZoom(-1)}
              >
                <ZoomOutIcon size={14} />
              </IconButton>
              <IconButton
                variant="ghost"
                size="xs"
                data-screen-zoom-in="true"
                disabled={zoomPreset === 'large'}
                aria-label={t('deviceScreenZoomIn')}
                title={t('deviceScreenZoomIn')}
                onClick={() => stepZoom(1)}
              >
                <ZoomInIcon size={14} />
              </IconButton>
            </div>

            <IconButton
              variant="ghost"
              size="sm"
              className="omnimux-social-screen-close-btn"
              data-screen-close="true"
              disabled={isConfirmingLogin || confirmingPublish}
              aria-label={t('close')}
              title={t('close')}
              onClick={handleCloseClick}
            >
              <IconCloseOutline16 size={15} />
            </IconButton>
          </div>
        </div>

        <div className="omnimux-social-screen-stage">
          {nativeMediaNotice && (
            <div className="omnimux-social-notice omnimux-social-screen-notice" data-tone="warn" data-screen-native-media-notice="true">
              <span>{t('deviceNativeManualMediaHint')}</span>
            </div>
          )}

          {problem && feedMode !== 'offline' && (
            <div className="omnimux-social-notice omnimux-social-screen-notice" role="status">
              <span>{problem}</span>
            </div>
          )}

          <div className="omnimux-social-screen-stage-row">
            <div className="omnimux-social-screen-phone-col">
              <div className="omnimux-social-screen-chassis">
                <div className="omnimux-social-screen-bezel">
                  <div
                    ref={frameRef}
                    className="omnimux-social-device-frame"
                    onPointerDown={handlePointerDown}
                    onPointerUp={handlePointerUp}
                    role="application"
                    aria-label={t('deviceScreenTitle')}
                  >
                    {feedMode === 'mjpeg' && deviceId && wdaReady && (
                      <img
                        className="omnimux-social-device-feed"
                        src={api.deviceStreamUrl(deviceId, streamBust)}
                        alt={device?.name || t('deviceScreenTitle')}
                        onError={() => setFeedMode('snapshot')}
                      />
                    )}
                    {feedMode === 'snapshot' && deviceId && (
                      <img
                        className="omnimux-social-device-feed"
                        src={api.deviceScreenshotUrl(deviceId, snapTick)}
                        alt={device?.name || t('deviceScreenTitle')}
                        onError={() => {
                          if (connectingRef.current) return
                          setWdaReady(false)
                          setFeedMode('offline')
                        }}
                      />
                    )}
                    {(feedMode === 'offline' || !deviceId) && (
                      <div className="omnimux-social-device-offline-box">
                        <PhoneDeviceIcon size={24} />
                        <span>{(problem && problem !== 'wda-unavailable') ? problem : t('deviceScreenOfflineHint')}</span>
                        <Button variant="secondary" size="xs" loading={connecting} onClick={() => void probeDevice()}>
                          {t('deviceScreenRetryWda')}
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="omnimux-social-screen-bottom-dock" role="toolbar" aria-label={t('deviceQuickControlsAria')}>
                <IconButton
                  variant="ghost"
                  size="sm"
                  className="omnimux-social-screen-dock-btn"
                  disabled={actionBusy || !wdaReady}
                  aria-label={t('deviceScreenHome')}
                  title={t('deviceScreenHome')}
                  onClick={() => void sendAction({ action: 'home' })}
                >
                  <HomeButtonIcon size={15} />
                </IconButton>
                <IconButton
                  variant="ghost"
                  size="sm"
                  className="omnimux-social-screen-dock-btn"
                  disabled={actionBusy || !wdaReady || isNative}
                  aria-label={isNative ? t('deviceNativeWakeUnsupported') : t('deviceScreenWake')}
                  title={isNative ? t('deviceNativeWakeUnsupported') : t('deviceScreenWake')}
                  onClick={() => void sendAction({ action: 'wake' })}
                >
                  <UnlockIcon size={15} />
                </IconButton>
                <IconButton
                  variant="ghost"
                  size="sm"
                  className="omnimux-social-screen-dock-btn"
                  loading={connecting}
                  aria-label={t('deviceScreenRefresh')}
                  title={t('deviceScreenRefresh')}
                  onClick={() => void probeDevice()}
                >
                  <IconRefreshOutline16 size={15} />
                </IconButton>
              </div>
            </div>

            <div
              ref={appPickerRef}
              className="omnimux-social-screen-rail"
              role="toolbar"
              aria-label={t('deviceScreenToolsAria')}
            >
              <Button
                variant="ghost"
                staticScale
                className="omnimux-social-screen-rail-btn"
                data-screen-launch-app="true"
                disabled={actionBusy}
                title={`${t('deviceScreenLaunchApp')} (${selectedAppLabel})`}
                onClick={() => void handleLaunchApp()}
              >
                <span className="omnimux-social-screen-rail-icon" aria-hidden="true">
                  <AppLaunchIcon size={16} />
                </span>
                <span className="omnimux-social-screen-rail-label">{t('deviceScreenLaunchApp')}</span>
              </Button>

              <Button
                variant="ghost"
                staticScale
                className="omnimux-social-screen-rail-btn"
                data-screen-app-picker-toggle="true"
                data-active={appPickerOpen ? 'true' : undefined}
                aria-expanded={appPickerOpen}
                aria-haspopup="menu"
                disabled={actionBusy}
                onClick={() => {
                  setAppPickerOpen((v) => !v)
                  setTextDrawerOpen(false)
                }}
              >
                <span className="omnimux-social-screen-rail-icon" aria-hidden="true">
                  <GridViewIcon size={16} />
                </span>
                <span className="omnimux-social-screen-rail-label">{t('deviceScreenSwitchApp')}</span>
              </Button>

              <Button
                variant="ghost"
                staticScale
                className="omnimux-social-screen-rail-btn"
                data-screen-push-media="true"
                loading={uploadingMedia}
                disabled={actionBusy || uploadingMedia || !deviceId || !wdaReady}
                aria-label={t('deviceScreenPushMediaBtn')}
                title={t('deviceScreenPushMediaBtn')}
                onClick={() => {
                  if (isNative) {
                    setNativeMediaNotice(true)
                    return
                  }
                  fileInputRef.current?.click()
                }}
              >
                {!uploadingMedia && (
                  <span className="omnimux-social-screen-rail-icon" aria-hidden="true">
                    <PhotoPushIcon size={16} />
                  </span>
                )}
                <span className="omnimux-social-screen-rail-label">{t('deviceScreenPushMediaBtn')}</span>
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*"
                className="omnimux-social-hidden-input"
                onChange={handleImportMediaFile}
              />

              <Button
                variant="ghost"
                staticScale
                className="omnimux-social-screen-rail-btn"
                data-screen-save-png="true"
                disabled={actionBusy || !deviceId || !wdaReady}
                aria-label={t('deviceScreenSavePngBtn')}
                title={t('deviceScreenSavePngBtn')}
                onClick={() => void handleSaveScreenshot()}
              >
                <span className="omnimux-social-screen-rail-icon" aria-hidden="true">
                  <DownloadIcon size={16} />
                </span>
                <span className="omnimux-social-screen-rail-label">{t('deviceScreenSavePngBtn')}</span>
              </Button>

              <Button
                variant="ghost"
                staticScale
                className="omnimux-social-screen-rail-btn"
                data-screen-text-toggle="true"
                data-active={textDrawerOpen ? 'true' : undefined}
                aria-expanded={textDrawerOpen}
                disabled={actionBusy || !wdaReady}
                onClick={() => {
                  setTextDrawerOpen((v) => !v)
                  setAppPickerOpen(false)
                }}
              >
                <span className="omnimux-social-screen-rail-icon" aria-hidden="true">
                  <KeyboardTextIcon size={16} />
                </span>
                <span className="omnimux-social-screen-rail-label">{t('deviceScreenTextInputBtn')}</span>
              </Button>

              {appPickerOpen && (
                <div className="omnimux-social-screen-popover" role="menu" data-screen-app-popover="true">
                  {appOptions.map((opt) => {
                    const active = currentPlatform === opt.value
                    return (
                      <Button
                        key={opt.value}
                        variant="ghost"
                        size="sm"
                        staticScale
                        role="menuitemradio"
                        aria-checked={active}
                        className="omnimux-social-screen-app-option"
                        data-active={active ? 'true' : undefined}
                        data-screen-app-option={opt.value}
                        onClick={() => {
                          setSelectedPlatform(opt.value)
                          setAppPickerOpen(false)
                        }}
                      >
                        <span className="omnimux-social-screen-app-option-label">{opt.label}</span>
                        {active && (
                          <span className="omnimux-social-screen-app-option-check" aria-hidden="true">
                            <IconCheckOutline16 size={13} />
                          </span>
                        )}
                      </Button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {textDrawerOpen && (
            <div className="omnimux-social-screen-text-tray" data-screen-text-tray="true">
              <InputField
                id={`${baseId}-type-input`}
                value={textInput}
                placeholder={t('deviceScreenSendTextPlaceholder')}
                disabled={actionBusy || !wdaReady}
                onChange={(e) => setTextInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && textInput) {
                    e.preventDefault()
                    void handleSendText('type')
                  }
                }}
                aria-label={t('deviceScreenSendTextPlaceholder')}
              />
              <IconButton
                variant="outline"
                size="sm"
                disabled={actionBusy || !wdaReady || !textInput}
                aria-label={t('deviceScreenPasteBtn')}
                title={t('deviceScreenPasteBtn')}
                onClick={() => void handleSendText('pasteboard')}
              >
                <IconCopyOutline16 size={14} />
              </IconButton>
              <IconButton
                variant="primary"
                size="sm"
                className="omnimux-social-screen-send-btn"
                disabled={actionBusy || !wdaReady || !textInput}
                aria-label={t('deviceScreenSendBtn')}
                title={t('deviceScreenSendBtn')}
                onClick={() => void handleSendText('type')}
              >
                <IconSendOutline16 size={14} />
              </IconButton>
            </div>
          )}
        </div>

        {(loginSession || publishContext) && (
          <div className="omnimux-social-screen-workflow-bar">
            {loginSession && (
              <div className="omnimux-social-screen-wf-block">
                <span className="omnimux-social-screen-wf-title">{t('loginStateWaitingDevice')}</span>
                <div className="omnimux-social-device-input-row">
                  <InputField
                    id={`${baseId}-login-handle`}
                    value={loginHandle}
                    placeholder={t('deviceLoginConfirmHandlePlaceholder')}
                    disabled={isConfirmingLogin}
                    onChange={(e) => setLoginHandle(e.target.value)}
                    aria-label={t('fieldHandle')}
                  />
                  {onCancelLogin && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isConfirmingLogin}
                      onClick={() => void onCancelLogin()}
                    >
                      {t('cancelLogin')}
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    size="sm"
                    loading={isConfirmingLogin}
                    disabled={!loginHandle.trim()}
                    onClick={() => void handleConfirmLoginClick()}
                  >
                    {t('deviceLoginConfirmBtn')}
                  </Button>
                </div>
              </div>
            )}

            {publishContext && (
              <div className="omnimux-social-screen-wf-block">
                <div className="omnimux-social-notice omnimux-social-screen-notice" data-tone={publishContext.warningCode === 'device_media_import_manual' ? undefined : 'info'}>
                  <span>
                    {publishContext.warningCode === 'device_media_import_manual'
                      ? t('devicePublishManualMediaHint')
                      : t('devicePublishBarHint')}
                  </span>
                </div>
                <div className="omnimux-social-device-input-row">
                  <InputField
                    id={`${baseId}-publish-url`}
                    value={publishUrl}
                    placeholder={t('devicePublishUrlPlaceholder')}
                    disabled={confirmingPublish}
                    onChange={(e) => setPublishUrl(e.target.value)}
                    aria-label={t('devicePublishUrlPlaceholder')}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    loading={confirmingPublish}
                    onClick={() => void handleConfirmPublishClick()}
                  >
                    {t('devicePublishConfirmBtn')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
