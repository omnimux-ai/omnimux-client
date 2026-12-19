import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Badge, Button, copyToClipboard, DropdownSelect, InputField, ModalDialog, Tabs } from 'dsh-ui-kit'
import { api } from './api.js'
import { CloudIcon, PhoneDeviceIcon, UsbIcon, WifiIcon } from './icons.jsx'

const NO_XCODE_COMMANDS = [
  { key: 'deviceNoXcodeStep1', cmd: 'brew install Derrors/tap/iphone-control' },
  { key: 'deviceNoXcodeStep2', cmd: 'iphone-control setup' },
  { key: 'deviceNoXcodeStep3', cmd: 'iphone-control sign' },
]

function isSamePhysicalDevice(discovered, saved) {
  if (!discovered || !saved) return false
  const dUdid = typeof discovered.udid === 'string' ? discovered.udid.trim().toLowerCase() : ''
  const sUdid = typeof saved.udid === 'string' ? saved.udid.trim().toLowerCase() : ''
  if (dUdid && sUdid && dUdid === sUdid) return true
  const dCore = typeof discovered.coreDeviceId === 'string' ? discovered.coreDeviceId.trim().toLowerCase() : ''
  const sCore = typeof saved.coreDeviceId === 'string' ? saved.coreDeviceId.trim().toLowerCase() : ''
  if (dCore && sCore && dCore === sCore) return true
  const dHost = typeof discovered.potentialHostnames?.[0] === 'string'
    ? discovered.potentialHostnames[0].trim().toLowerCase()
    : ''
  const sHost = typeof saved.host === 'string' ? saved.host.trim().toLowerCase() : ''
  return Boolean(dHost && sHost && dHost === sHost)
}

export function LocalDeviceConnectModal({
  open,
  onClose,
  onConnected,
  onAdded,
  onNotify,
  initialTransport = 'usb',
  toolchain: initialToolchain = null,
  existingDevices = [],
  t,
}) {
  const baseId = useId()
  const [tab, setTab] = useState(initialTransport === 'wifi' ? 'wifi' : 'usb')
  const [scanning, setScanning] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [attachingId, setAttachingId] = useState('')
  const [toolchain, setToolchain] = useState(initialToolchain)
  const [discovered, setDiscovered] = useState([])
  const [scanWarning, setScanWarning] = useState('')
  const [scanError, setScanError] = useState('')

  const [host, setHost] = useState('')
  const [wdaPort, setWdaPort] = useState('8100')
  const [mjpegPort, setMjpegPort] = useState('9100')
  const [deviceName, setDeviceName] = useState('')
  const [deviceGroup, setDeviceGroup] = useState('')
  const [networkNote, setNetworkNote] = useState('')
  const [exitTag, setExitTag] = useState('')
  const [driverBackend, setDriverBackend] = useState('auto')
  const discoverGenRef = useRef(0)

  const runDiscover = async () => {
    const gen = ++discoverGenRef.current
    setScanning(true)
    setScanError('')
    try {
      const res = await api.discoverDevices()
      if (gen !== discoverGenRef.current) return
      if (res?.toolchain) setToolchain(res.toolchain)
      setDiscovered(Array.isArray(res?.devices) ? res.devices : [])
      setScanWarning(res?.warning || '')
    } catch (err) {
      if (gen !== discoverGenRef.current) return
      setScanError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      if (gen === discoverGenRef.current) setScanning(false)
    }
  }

  useEffect(() => {
    if (!open) {
      discoverGenRef.current += 1
      return undefined
    }
    setTab(initialTransport === 'wifi' ? 'wifi' : 'usb')
    setToolchain(initialToolchain)
    setHost('')
    setWdaPort('8100')
    setMjpegPort('9100')
    setDeviceName('')
    setDeviceGroup('')
    setNetworkNote('')
    setExitTag('')
    setDriverBackend('auto')
    setProbeResult(null)
    setScanError('')
    setAttachingId('')
    void runDiscover()
    return () => {
      discoverGenRef.current += 1
    }
  }, [open])

  const usbDevices = discovered.filter(
    (d) => d.transport === 'usb' || (!d.transport && d.connectionState === 'connected'),
  )
  const wifiDevices = discovered.filter((d) => d.transport === 'wifi' || Boolean(d.potentialHostnames?.[0]))

  const usbBuckets = useMemo(() => {
    const readyToAdd = []
    const needsSetup = []
    const alreadyAdded = []
    for (const dev of usbDevices) {
      if (existingDevices.some((saved) => isSamePhysicalDevice(dev, saved))) {
        alreadyAdded.push(dev)
        continue
      }
      const needsTrust =
        dev.trusted === false ||
        dev.developerModeEnabled === false ||
        (dev.pairingState && dev.pairingState !== 'paired')
      if (needsTrust) {
        needsSetup.push(dev)
      } else {
        readyToAdd.push(dev)
      }
    }
    return { readyToAdd, needsSetup, alreadyAdded }
  }, [usbDevices, existingDevices])

  const exitTagConflicts = useMemo(() => {
    const tag = exitTag.trim().toLowerCase()
    if (!tag) return []
    return existingDevices.filter((d) => String(d?.exitTag || '').trim().toLowerCase() === tag)
  }, [exitTag, existingDevices])

  const emitAdded = (res) => {
    onConnected?.(res)
    onAdded?.(res)
  }

  const attachDiscovered = async (dev, transportMode) => {
    const key = dev.udid || dev.coreDeviceId || dev.name || transportMode
    setAttachingId(key)
    setScanError('')
    try {
      const resolvedHost =
        transportMode === 'wifi'
          ? (dev.potentialHostnames?.[0] || host.trim() || undefined)
          : undefined
      const res = await api.registerDevice({
        provider: 'local',
        os: 'ios',
        transport: transportMode,
        udid: dev.udid || undefined,
        coreDeviceId: dev.coreDeviceId || undefined,
        name: deviceName.trim() || dev.name || dev.model || 'iPhone',
        model: dev.model || undefined,
        productType: dev.productType || undefined,
        osVersion: dev.osVersion || undefined,
        host: resolvedHost,
        wdaPort: Number(wdaPort) || 8100,
        mjpegPort: Number(mjpegPort) || 9100,
        group: deviceGroup.trim() || undefined,
        networkNote: networkNote.trim() || undefined,
        exitTag: exitTag.trim() || undefined,
        driverBackend,
        autoConnect: true,
      })
      if (res?.warning) {
        onNotify?.(res.warning, false)
      }
      emitAdded(res)
      onClose?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setScanError(msg)
      onNotify?.(msg, true)
    } finally {
      setAttachingId('')
    }
  }

  const handleProbeWifi = async () => {
    if (!host.trim()) {
      setScanError(t('deviceHostLabel'))
      return
    }
    setProbing(true)
    setScanError('')
    setProbeResult(null)
    try {
      const res = await api.probeDevice({
        transport: 'wifi',
        host: host.trim(),
        wdaPort: Number(wdaPort) || 8100,
        mjpegPort: Number(mjpegPort) || 9100,
      })
      setProbeResult(res)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setScanError(msg)
    } finally {
      setProbing(false)
    }
  }

  const handleManualWifiSubmit = async () => {
    if (!host.trim()) {
      setScanError(t('deviceHostLabel'))
      return
    }
    setSubmitting(true)
    setScanError('')
    try {
      const res = await api.registerDevice({
        provider: 'local',
        os: 'ios',
        transport: 'wifi',
        name: deviceName.trim() || `iPhone (${host.trim()})`,
        host: host.trim(),
        wdaPort: Number(wdaPort) || 8100,
        mjpegPort: Number(mjpegPort) || 9100,
        group: deviceGroup.trim() || undefined,
        networkNote: networkNote.trim() || undefined,
        exitTag: exitTag.trim() || undefined,
        driverBackend,
        autoConnect: true,
      })
      if (res?.warning) {
        onNotify?.(res.warning, false)
      }
      emitAdded(res)
      onClose?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setScanError(msg)
      onNotify?.(msg, true)
    } finally {
      setSubmitting(false)
    }
  }

  const renderDeviceRows = (items, transportMode, { markAdded = false, needsSetupHint = false } = {}) => (
    <div className="omnimux-social-device-list">
      {items.map((dev) => {
        const key = dev.udid || dev.coreDeviceId || dev.name || transportMode
        const shortId = dev.udid ? `${dev.udid.slice(0, 8)}…` : (dev.coreDeviceId || dev.potentialHostnames?.[0] || '')
        return (
          <div key={key} className="omnimux-social-device-row">
            <div className="omnimux-social-device-row-main">
              <span className="omnimux-social-device-icon-box" aria-hidden="true">
                <PhoneDeviceIcon size={16} />
              </span>
              <div className="omnimux-social-device-info">
                <div className="omnimux-social-device-title-row">
                  <span className="omnimux-social-device-name">{dev.name || dev.model || 'iPhone'}</span>
                  {dev.osVersion && <span className="omnimux-social-muted-tag">{`iOS ${dev.osVersion}`}</span>}
                  {markAdded ? (
                    <Badge variant="neutral">{t('deviceAlreadyAddedTag')}</Badge>
                  ) : needsSetupHint ? (
                    <Badge variant="warning">
                      {dev.developerModeEnabled === false ? t('deviceStatusNeedsDevMode') : t('deviceStatusNeedsTrust')}
                    </Badge>
                  ) : (
                    <Badge variant={dev.reachable ? 'success' : 'neutral'}>
                      {dev.reachable ? t('deviceStatusOnline') : t('deviceStatusOffline')}
                    </Badge>
                  )}
                </div>
                <div className="omnimux-social-device-sub">
                  {dev.model && <span>{dev.model}</span>}
                  {dev.controlMode === 'native' && <span>{t('deviceDiscoverNativeTag')}</span>}
                  {dev.controlMode !== 'native' && dev.instanceName && (
                    <span>{t('deviceDiscoverInstanceTag').replace('{name}', dev.instanceName)}</span>
                  )}
                  {shortId && <span className="omnimux-social-mono">{shortId}</span>}
                </div>
                {needsSetupHint && (
                  <div className="omnimux-social-subline">
                    {dev.developerModeEnabled === false ? t('deviceEnableDevModeHint') : t('deviceTrustComputerHint')}
                  </div>
                )}
              </div>
            </div>
            <div className="omnimux-social-device-actions">
              {transportMode === 'wifi' && dev.potentialHostnames?.[0] && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={submitting || Boolean(attachingId)}
                  onClick={() => {
                    setHost(dev.potentialHostnames[0])
                    if (!deviceName.trim() && dev.name) setDeviceName(dev.name)
                  }}
                >
                  {dev.potentialHostnames[0]}
                </Button>
              )}
              <Button
                variant={markAdded ? 'outline' : 'primary'}
                size="xs"
                loading={attachingId === key}
                disabled={markAdded || submitting || (Boolean(attachingId) && attachingId !== key)}
                onClick={() => void attachDiscovered(dev, transportMode)}
              >
                {markAdded ? t('deviceAlreadyAddedTag') : t('deviceAttachBtn')}
              </Button>
            </div>
          </div>
        )
      })}
    </div>
  )

  const renderUsbBuckets = () => {
    if (usbDevices.length === 0) {
      return (
        <div className="omnimux-social-notice" data-tone="info">
          <span>{t('deviceUsbEmpty')}</span>
        </div>
      )
    }
    return (
      <div className="omnimux-social-kv-list">
        {usbBuckets.readyToAdd.length > 0 && (
          <div className="omnimux-social-device-bucket">
            <div className="omnimux-social-field-label">{t('deviceUsbBucketReady')}</div>
            {renderDeviceRows(usbBuckets.readyToAdd, 'usb')}
          </div>
        )}
        {usbBuckets.needsSetup.length > 0 && (
          <div className="omnimux-social-device-bucket">
            <div className="omnimux-social-field-label">{t('deviceUsbBucketNeedsTrust')}</div>
            {renderDeviceRows(usbBuckets.needsSetup, 'usb', { needsSetupHint: true })}
          </div>
        )}
        {usbBuckets.alreadyAdded.length > 0 && (
          <div className="omnimux-social-device-bucket">
            <div className="omnimux-social-field-label">{t('deviceUsbBucketAdded')}</div>
            {renderDeviceRows(usbBuckets.alreadyAdded, 'usb', { markAdded: true })}
          </div>
        )}
      </div>
    )
  }

  return (
    <ModalDialog
      open={open}
      onClose={submitting ? () => {} : onClose}
      title={t('deviceConnectModalTitle')}
      size="md"
      footer={(
        <div className="omnimux-social-row">
          <Button variant="secondary" disabled={submitting} onClick={onClose}>
            {tab === 'wifi' ? t('cancel') : t('close')}
          </Button>
          {tab === 'wifi' && (
            <Button
              variant="primary"
              loading={submitting}
              disabled={!host.trim() || Boolean(attachingId)}
              data-device-wifi-submit="true"
              onClick={() => void handleManualWifiSubmit()}
            >
              {t('deviceAttachBtn')}
            </Button>
          )}
        </div>
      )}
    >
      <div className="omnimux-social-kv-list">
        {toolchain && toolchain.supported === false && (
          <div className="omnimux-social-notice" role="status">
            <span>{t('deviceToolchainWarnTitle')}</span>
          </div>
        )}

        {scanWarning && (
          <div className="omnimux-social-notice" role="status">
            <span>{scanWarning}</span>
          </div>
        )}

        {scanError && (
          <div className="omnimux-social-notice" data-tone="error" role="alert">
            <span>{scanError}</span>
          </div>
        )}

        <Tabs
          items={[
            {
              id: 'usb',
              label: (
                <span className="omnimux-social-provider-pill-main">
                  <UsbIcon size={13} />
                  <span>{t('deviceTabUsb')}</span>
                </span>
              ),
            },
            {
              id: 'wifi',
              label: (
                <span className="omnimux-social-provider-pill-main">
                  <WifiIcon size={13} />
                  <span>{t('deviceTabWifi')}</span>
                </span>
              ),
            },
            {
              id: 'other',
              label: (
                <span className="omnimux-social-provider-pill-main">
                  <CloudIcon size={13} />
                  <span>{t('deviceTabOther')}</span>
                </span>
              ),
            },
          ]}
          activeId={tab}
          onChange={(next) => {
            if (submitting || attachingId) return
            setTab(next)
          }}
        />

        {tab !== 'other' && (
          <div className="omnimux-social-row omnimux-social-row-end">
            <Button variant="secondary" size="xs" loading={scanning} onClick={() => void runDiscover()}>
              {scanning ? t('deviceScanning') : t('deviceScanBtn')}
            </Button>
          </div>
        )}

        {tab === 'usb' && (
          <>
            {renderUsbBuckets()}
            <details className="omnimux-social-disclosure" data-device-noxcode-guide="true">
              <summary>{t('deviceNoXcodeGuideTitle')}</summary>
              <div className="omnimux-social-disclosure-body">
                {NO_XCODE_COMMANDS.map((item) => (
                  <div key={item.cmd} className="omnimux-social-device-cmd-row">
                    <div className="omnimux-social-device-cmd-wrap">
                      <span className="omnimux-social-device-cmd-step">{t(item.key)}</span>
                      <span className="omnimux-social-mono omnimux-social-device-cmd-code">{item.cmd}</span>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      data-copy-cmd={item.cmd}
                      onClick={async () => {
                        const ok = await copyToClipboard(item.cmd)
                        onNotify?.(ok ? t('deviceCmdCopiedOk') : t('deviceDiagCopyFail'), !ok)
                      }}
                    >
                      {t('deviceCopyCmdBtn')}
                    </Button>
                  </div>
                ))}
                <div className="omnimux-social-notice" data-tone="info">
                  <span>{t('deviceNoXcodePrivacyNote')}</span>
                </div>
              </div>
            </details>
          </>
        )}

        {tab === 'wifi' && (
          <>
            {wifiDevices.length === 0 ? (
              <div className="omnimux-social-notice" data-tone="info">
                <span>{t('deviceWifiEmpty')}</span>
              </div>
            ) : (
              renderDeviceRows(wifiDevices, 'wifi')
            )}

            <div className="omnimux-social-device-panel">
              <div className="omnimux-social-list-row">
                <span className="omnimux-social-field-label">{t('deviceWifiManualTitle')}</span>
                <Button
                  variant="outline"
                  size="xs"
                  loading={probing}
                  disabled={!host.trim() || submitting}
                  data-device-probe-btn="true"
                  onClick={() => void handleProbeWifi()}
                >
                  {probing ? t('deviceProbingBtn') : t('deviceProbeBtn')}
                </Button>
              </div>
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-host`}>{t('deviceHostLabel')}</label>
                <InputField
                  id={`${baseId}-host`}
                  value={host}
                  placeholder={t('deviceHostPlaceholder')}
                  disabled={submitting}
                  onChange={(e) => {
                    setHost(e.target.value)
                    setProbeResult(null)
                  }}
                />
              </div>

              {probeResult && (
                <div
                  className="omnimux-social-notice"
                  data-tone={probeResult.wdaReady ? 'info' : 'warn'}
                  data-device-probe-result={probeResult.wdaReady ? 'ready' : 'unreachable'}
                >
                  <span>
                    {probeResult.wdaReady
                      ? t('deviceProbeOkText')
                          .replace('{ip}', probeResult.resolvedIp || probeResult.host || '')
                          .replace('{ms}', String(probeResult.latencyMs ?? 0))
                      : (probeResult.problem || t('deviceProbeFailText'))}
                  </span>
                </div>
              )}

              <details className="omnimux-social-disclosure">
                <summary>{t('deviceAdvancedPortsTitle')}</summary>
                <div className="omnimux-social-device-grid-2">
                  <div className="omnimux-social-field-group">
                    <label className="omnimux-social-field-label" htmlFor={`${baseId}-wda-port`}>{t('deviceWdaPortLabel')}</label>
                    <InputField
                      id={`${baseId}-wda-port`}
                      value={wdaPort}
                      disabled={submitting}
                      onChange={(e) => setWdaPort(e.target.value)}
                    />
                  </div>
                  <div className="omnimux-social-field-group">
                    <label className="omnimux-social-field-label" htmlFor={`${baseId}-mjpeg-port`}>{t('deviceMjpegPortLabel')}</label>
                    <InputField
                      id={`${baseId}-mjpeg-port`}
                      value={mjpegPort}
                      disabled={submitting}
                      onChange={(e) => setMjpegPort(e.target.value)}
                    />
                  </div>
                </div>
              </details>
            </div>
          </>
        )}

        {tab === 'other' ? (
          <div className="omnimux-social-kv-list">
            <div className="omnimux-social-cloud-card" data-device-placeholder="android">
              <div className="omnimux-social-stack-tight">
                <span className="omnimux-social-card-title">{t('deviceOtherAndroidTitle')}</span>
                <span className="omnimux-social-subline">{t('deviceOtherAndroidDesc')}</span>
              </div>
              <Badge variant="neutral">{t('devicePlannedTag')}</Badge>
            </div>
            <div className="omnimux-social-cloud-card" data-device-placeholder="cloud">
              <div className="omnimux-social-stack-tight">
                <span className="omnimux-social-card-title">{t('deviceCloudSectionTitle')}</span>
                <span className="omnimux-social-subline">{t('deviceCloudSectionDesc')}</span>
              </div>
              <Badge variant="neutral">{t('devicePlannedTag')}</Badge>
            </div>
          </div>
        ) : (
          <details className="omnimux-social-disclosure" open={Boolean(exitTagConflicts.length > 0 || deviceName || deviceGroup || exitTag || networkNote || driverBackend !== 'auto')}>
            <summary>{t('deviceOptionalMetaTitle')}</summary>
            <div className="omnimux-social-disclosure-body">
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-driver-backend`}>{t('deviceDriverModeLabel')}</label>
                <div data-device-connect-backend="true">
                  <DropdownSelect
                    id={`${baseId}-driver-backend`}
                    value={driverBackend}
                    options={[
                      { value: 'auto', label: t('deviceDriverBackendAuto') },
                      { value: 'iphone_control', label: t('deviceDriverBackendIphoneControl') },
                      { value: 'wda_direct', label: t('deviceDriverBackendWdaDirect') },
                    ]}
                    disabled={submitting}
                    onChange={setDriverBackend}
                    aria-label={t('deviceDriverModeLabel')}
                  />
                </div>
              </div>
              <div className="omnimux-social-device-grid-2">
                <div className="omnimux-social-field-group">
                  <label className="omnimux-social-field-label" htmlFor={`${baseId}-dev-name`}>{t('deviceNameLabel')}</label>
                  <InputField
                    id={`${baseId}-dev-name`}
                    value={deviceName}
                    placeholder={t('deviceNamePlaceholder')}
                    disabled={submitting}
                    onChange={(e) => setDeviceName(e.target.value)}
                  />
                </div>
                <div className="omnimux-social-field-group">
                  <label className="omnimux-social-field-label" htmlFor={`${baseId}-dev-group`}>{t('deviceGroupLabel')}</label>
                  <InputField
                    id={`${baseId}-dev-group`}
                    value={deviceGroup}
                    placeholder={t('deviceGroupPlaceholder')}
                    disabled={submitting}
                    onChange={(e) => setDeviceGroup(e.target.value)}
                  />
                </div>
              </div>

              <div className="omnimux-social-device-grid-2">
                <div className="omnimux-social-field-group">
                  <label className="omnimux-social-field-label" htmlFor={`${baseId}-exit-tag`}>{t('deviceExitTagLabel')}</label>
                  <InputField
                    id={`${baseId}-exit-tag`}
                    value={exitTag}
                    placeholder={t('deviceExitTagPlaceholder')}
                    disabled={submitting}
                    onChange={(e) => setExitTag(e.target.value)}
                  />
                  {exitTagConflicts.length > 0 && (
                    <span className="omnimux-social-field-hint" data-tone="warn">
                      {t('deviceExitTagInputConflict').replace('{n}', String(exitTagConflicts.length))}
                    </span>
                  )}
                </div>
                <div className="omnimux-social-field-group">
                  <label className="omnimux-social-field-label" htmlFor={`${baseId}-net-note`}>{t('deviceNetworkNoteLabel')}</label>
                  <InputField
                    id={`${baseId}-net-note`}
                    value={networkNote}
                    placeholder={t('deviceNetworkNotePlaceholder')}
                    disabled={submitting}
                    onChange={(e) => setNetworkNote(e.target.value)}
                  />
                </div>
              </div>

              <div className="omnimux-social-notice" data-tone="info">
                <span>{t('deviceNoProxyNote')}</span>
              </div>
            </div>
          </details>
        )}
      </div>
    </ModalDialog>
  )
}
