import { useEffect, useId, useRef, useState } from 'react'
import { Badge, Button, InputField, ModalDialog } from 'dsh-ui-kit'
import { api } from './api.js'
import { HomeButtonIcon, PhoneDeviceIcon, UnlockIcon } from './icons.jsx'
import { resolvePlatformInfo } from './platforms.js'

export function DeviceScreenModal({
  open,
  onClose,
  device,
  account = null,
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

  const [connecting, setConnecting] = useState(false)
  const [wdaReady, setWdaReady] = useState(Boolean(device?.wdaReady))
  const [feedMode, setFeedMode] = useState('mjpeg')
  const [streamBust, setStreamBust] = useState(0)
  const [snapTick, setSnapTick] = useState(0)
  const [screenInfo, setScreenInfo] = useState({ width: 390, height: 844 })
  const [problem, setProblem] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [textInput, setTextInput] = useState('')
  const [loginHandle, setLoginHandle] = useState('')
  const [confirmingLogin, setConfirmingLogin] = useState(false)
  const [publishUrl, setPublishUrl] = useState('')
  const [confirmingPublish, setConfirmingPublish] = useState(false)

  const isConfirmingLogin = Boolean(loginConfirming || confirmingLogin)
  const deviceId = device?.id || account?.deviceId || ''
  const targetPlatform = loginSession?.platform || publishContext?.platform || account?.platform || ''

  const probeDevice = async () => {
    if (!deviceId) return
    connectingRef.current = true
    setConnecting(true)
    setProblem('')
    try {
      const res = await api.connectDevice(deviceId)
      const ready = Boolean(res?.wdaReady)
      setWdaReady(ready)
      const sw = Number(res?.screenInfo?.width ?? res?.screenInfo?.screenSize?.width)
      const sh = Number(res?.screenInfo?.height ?? res?.screenInfo?.screenSize?.height)
      if (Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
        setScreenInfo({ width: sw, height: sh })
      }
      setProblem(res?.problem || '')
      setFeedMode(ready ? 'mjpeg' : 'snapshot')
      setStreamBust((v) => v + 1)
      setSnapTick((v) => v + 1)
      await onDeviceUpdated?.({ silent: true })
    } catch (err) {
      setWdaReady(false)
      setFeedMode('offline')
      setProblem(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      connectingRef.current = false
      setConnecting(false)
    }
  }

  useEffect(() => {
    if (!open || !deviceId) return
    setWdaReady(Boolean(device?.wdaReady))
    setFeedMode(device?.wdaReady ? 'mjpeg' : 'snapshot')
    setTextInput('')
    setLoginHandle(account?.handle || '')
    setConfirmingLogin(false)
    setPublishUrl('')
    setStreamBust((v) => v + 1)
    setSnapTick((v) => v + 1)
    void probeDevice()
  }, [open, deviceId])

  useEffect(() => {
    if (!open || !deviceId || feedMode !== 'snapshot') return undefined
    const timer = setInterval(() => {
      setSnapTick((v) => v + 1)
    }, 1500)
    return () => clearInterval(timer)
  }, [open, deviceId, feedMode])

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

  const handleLaunchApp = async () => {
    if (!deviceId || !targetPlatform || actionBusy) return
    setActionBusy(true)
    try {
      const res = await api.launchDeviceApp(deviceId, { platform: targetPlatform })
      if (res?.warning) setProblem(res.warning)
      if (feedMode === 'snapshot') setSnapTick((v) => v + 1)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setProblem(msg)
      onNotify?.(msg, true)
    } finally {
      setActionBusy(false)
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

  const platInfo = targetPlatform ? resolvePlatformInfo(targetPlatform) : null

  return (
    <ModalDialog
      open={open}
      onClose={handleCloseClick}
      title={device?.name ? `${t('deviceScreenTitle')} ${device.name}` : t('deviceScreenTitle')}
      size="lg"
      footer={(
        <div className="omnimux-social-row">
          {loginSession && onCancelLogin && (
            <Button
              variant="outline"
              disabled={isConfirmingLogin}
              onClick={() => void onCancelLogin()}
            >
              {t('cancelLogin')}
            </Button>
          )}
          <Button variant="secondary" disabled={isConfirmingLogin || confirmingPublish} onClick={handleCloseClick}>
            {t('close')}
          </Button>
        </div>
      )}
    >
      <div className="omnimux-social-device-screen-layout">
        <div className="omnimux-social-device-viewport-wrap">
          <div className="omnimux-social-list-row omnimux-social-device-frame-head">
            {feedMode === 'mjpeg' || feedMode === 'snapshot' ? (
              <span className="omnimux-social-status-dot" data-tone={feedMode === 'mjpeg' ? 'success' : 'neutral'}>
                <span className="omnimux-social-dot" aria-hidden="true" />
                <span>
                  {connecting
                    ? t('deviceScreenConnecting')
                    : feedMode === 'mjpeg'
                      ? t('deviceScreenLiveMjpeg')
                      : t('deviceScreenSnapshotMode')}
                </span>
              </span>
            ) : (
              <Badge variant="warning">
                {connecting ? t('deviceScreenConnecting') : t('deviceStatusWdaMissing')}
              </Badge>
            )}
          </div>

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
            {(feedMode === 'offline' || (!deviceId)) && (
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

        <div className="omnimux-social-device-controls">
          <div className="omnimux-social-device-panel">
            <div className="omnimux-social-list-row">
              <div className="omnimux-social-device-title-row">
                <span className="omnimux-social-device-name">{device?.name || deviceId}</span>
                {device?.transport && (
                  <span className="omnimux-social-muted-tag">
                    {device.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')}
                  </span>
                )}
                {account?.handle && <span className="omnimux-social-muted-tag">{account.handle}</span>}
              </div>
              {platInfo && <span className="omnimux-social-muted-tag">{platInfo.label}</span>}
            </div>

            <div className="omnimux-social-device-toolbar">
              {targetPlatform && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={actionBusy}
                  onClick={() => void handleLaunchApp()}
                >
                  {t('deviceScreenLaunchApp')}
                </Button>
              )}
              <Button
                variant="secondary"
                size="xs"
                disabled={actionBusy || !wdaReady}
                onClick={() => void sendAction({ action: 'home' })}
              >
                <HomeButtonIcon size={13} />
                <span>{t('deviceScreenHome')}</span>
              </Button>
              <Button
                variant="secondary"
                size="xs"
                disabled={actionBusy || !wdaReady}
                onClick={() => void sendAction({ action: 'wake' })}
              >
                <UnlockIcon size={13} />
                <span>{t('deviceScreenWake')}</span>
              </Button>
              <Button
                variant="secondary"
                size="xs"
                loading={connecting}
                onClick={() => void probeDevice()}
              >
                {t('deviceScreenRefresh')}
              </Button>
            </div>

            <div className="omnimux-social-device-input-row">
              <InputField
                id={`${baseId}-type-input`}
                value={textInput}
                placeholder={t('deviceScreenSendTextPlaceholder')}
                disabled={actionBusy || !wdaReady}
                onChange={(e) => setTextInput(e.target.value)}
                aria-label={t('deviceScreenSendTextPlaceholder')}
              />
              <Button
                variant="secondary"
                size="xs"
                disabled={actionBusy || !wdaReady || !textInput}
                onClick={() => void handleSendText('pasteboard')}
              >
                {t('deviceScreenPasteBtn')}
              </Button>
              <Button
                variant="primary"
                size="xs"
                disabled={actionBusy || !wdaReady || !textInput}
                onClick={() => void handleSendText('type')}
              >
                {t('deviceScreenSendBtn')}
              </Button>
            </div>
          </div>

          {problem && feedMode !== 'offline' && (
            <div className="omnimux-social-notice" role="status">
              <span>{problem}</span>
            </div>
          )}

          {loginSession && (
            <div className="omnimux-social-device-panel">
              <div className="omnimux-social-list-row">
                <span className="omnimux-social-device-name">{t('loginStateWaitingDevice')}</span>
              </div>
              <div className="omnimux-social-device-input-row">
                <InputField
                  id={`${baseId}-login-handle`}
                  value={loginHandle}
                  placeholder={t('deviceLoginConfirmHandlePlaceholder')}
                  disabled={isConfirmingLogin}
                  onChange={(e) => setLoginHandle(e.target.value)}
                  aria-label={t('fieldHandle')}
                />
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
            <div className="omnimux-social-device-panel">
              <div className="omnimux-social-notice" data-tone={publishContext.warningCode === 'device_media_import_manual' ? undefined : 'info'}>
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
      </div>
    </ModalDialog>
  )
}
