import { useEffect, useId, useState } from 'react'
import { Badge, Button, InputField, ModalDialog, Tabs } from 'dsh-ui-kit'
import { api } from './api.js'
import { PhoneDeviceIcon, UsbIcon, WifiIcon } from './icons.jsx'

export function LocalDeviceConnectModal({
  open,
  onClose,
  onConnected,
  onNotify,
  initialTransport = 'usb',
  toolchain: initialToolchain = null,
  t,
}) {
  const baseId = useId()
  const [tab, setTab] = useState(initialTransport === 'wifi' ? 'wifi' : 'usb')
  const [scanning, setScanning] = useState(false)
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
  const [networkNote, setNetworkNote] = useState('')
  const [exitTag, setExitTag] = useState('')

  const runDiscover = async () => {
    setScanning(true)
    setScanError('')
    try {
      const res = await api.discoverDevices()
      if (res?.toolchain) setToolchain(res.toolchain)
      setDiscovered(Array.isArray(res?.devices) ? res.devices : [])
      setScanWarning(res?.warning || '')
    } catch (err) {
      setScanError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      setScanning(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setTab(initialTransport === 'wifi' ? 'wifi' : 'usb')
    setToolchain(initialToolchain)
    setHost('')
    setWdaPort('8100')
    setMjpegPort('9100')
    setDeviceName('')
    setNetworkNote('')
    setExitTag('')
    setScanError('')
    setAttachingId('')
    void runDiscover()
  }, [open])

  const usbDevices = discovered.filter(
    (d) => d.transport === 'usb' || (!d.transport && d.connectionState === 'connected'),
  )
  const wifiDevices = discovered.filter((d) => d.transport === 'wifi' || Boolean(d.potentialHostnames?.[0]))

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
        networkNote: networkNote.trim() || undefined,
        exitTag: exitTag.trim() || undefined,
        autoConnect: true,
      })
      if (res?.warning) {
        onNotify?.(res.warning, false)
      }
      onConnected?.(res)
      onClose?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setScanError(msg)
      onNotify?.(msg, true)
    } finally {
      setAttachingId('')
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
        networkNote: networkNote.trim() || undefined,
        exitTag: exitTag.trim() || undefined,
        autoConnect: true,
      })
      if (res?.warning) {
        onNotify?.(res.warning, false)
      }
      onConnected?.(res)
      onClose?.()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setScanError(msg)
      onNotify?.(msg, true)
    } finally {
      setSubmitting(false)
    }
  }

  const renderDiscoveredList = (items, transportMode, emptyText) => {
    if (items.length === 0) {
      return (
        <div className="omnimux-social-notice" data-tone="info">
          <span>{emptyText}</span>
        </div>
      )
    }
    return (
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
                    <Badge variant={dev.reachable ? 'success' : 'neutral'}>
                      {dev.reachable ? t('deviceStatusOnline') : t('deviceStatusOffline')}
                    </Badge>
                  </div>
                  <div className="omnimux-social-device-sub">
                    {dev.model && <span>{dev.model}</span>}
                    {shortId && <span className="omnimux-social-mono">{shortId}</span>}
                  </div>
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
                  variant="primary"
                  size="xs"
                  loading={attachingId === key}
                  disabled={submitting || (Boolean(attachingId) && attachingId !== key)}
                  onClick={() => void attachDiscovered(dev, transportMode)}
                >
                  {t('deviceAttachBtn')}
                </Button>
              </div>
            </div>
          )
        })}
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
            {t('cancel')}
          </Button>
          {tab === 'wifi' && (
            <Button
              variant="primary"
              loading={submitting}
              disabled={!host.trim() || Boolean(attachingId)}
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
          ]}
          activeId={tab}
          onChange={(next) => {
            if (submitting || attachingId) return
            setTab(next)
          }}
        />

        <div className="omnimux-social-row omnimux-social-row-end">
          <Button variant="secondary" size="xs" loading={scanning} onClick={() => void runDiscover()}>
            {scanning ? t('deviceScanning') : t('deviceScanBtn')}
          </Button>
        </div>

        {tab === 'usb'
          ? renderDiscoveredList(usbDevices, 'usb', t('deviceUsbEmpty'))
          : renderDiscoveredList(wifiDevices, 'wifi', t('deviceWifiEmpty'))}

        {tab === 'wifi' && (
          <div className="omnimux-social-device-panel">
            <span className="omnimux-social-field-label">{t('deviceWifiManualTitle')}</span>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-host`}>{t('deviceHostLabel')}</label>
              <InputField
                id={`${baseId}-host`}
                value={host}
                placeholder={t('deviceHostPlaceholder')}
                disabled={submitting}
                onChange={(e) => setHost(e.target.value)}
              />
            </div>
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
        )}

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
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-exit-tag`}>{t('deviceExitTagLabel')}</label>
            <InputField
              id={`${baseId}-exit-tag`}
              value={exitTag}
              placeholder={t('deviceExitTagPlaceholder')}
              disabled={submitting}
              onChange={(e) => setExitTag(e.target.value)}
            />
          </div>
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

        <div className="omnimux-social-notice" data-tone="info">
          <span>{t('deviceNoProxyNote')}</span>
        </div>
      </div>
    </ModalDialog>
  )
}
