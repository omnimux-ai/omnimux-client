import { execFile as nodeExecFile } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { SocialError } from '../errors.js'

const execFileAsync = promisify(nodeExecFile)

const LOCAL_MDNS_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.local$/i
const STRICT_IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

const MODEL_NAME_MAP = Object.freeze({
  'iPhone13,1': 'iPhone 12 mini',
  'iPhone13,2': 'iPhone 12',
  'iPhone13,3': 'iPhone 12 Pro',
  'iPhone13,4': 'iPhone 12 Pro Max',
  'iPhone14,2': 'iPhone 13 Pro',
  'iPhone14,3': 'iPhone 13 Pro Max',
  'iPhone14,4': 'iPhone 13 mini',
  'iPhone14,5': 'iPhone 13',
  'iPhone14,7': 'iPhone 14',
  'iPhone14,8': 'iPhone 14 Plus',
  'iPhone15,2': 'iPhone 14 Pro',
  'iPhone15,3': 'iPhone 14 Pro Max',
  'iPhone15,4': 'iPhone 15',
  'iPhone15,5': 'iPhone 15 Plus',
  'iPhone16,1': 'iPhone 15 Pro',
  'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,1': 'iPhone 16 Pro',
  'iPhone17,2': 'iPhone 16 Pro Max',
  'iPhone17,3': 'iPhone 16',
  'iPhone17,4': 'iPhone 16 Plus',
})

export function parseStrictIpv4Octets(raw) {
  if (typeof raw !== 'string') return null
  const match = STRICT_IPV4_RE.exec(raw)
  if (!match) return null
  const octets = []
  for (let i = 1; i <= 4; i += 1) {
    const part = match[i]
    if (part.length > 1 && part.startsWith('0')) return null
    const num = Number(part)
    if (!Number.isInteger(num) || num < 0 || num > 255) return null
    octets.push(num)
  }
  return octets
}

export function isAllowedPrivateLanIpv4(raw) {
  const oct = parseStrictIpv4Octets(raw)
  if (!oct) return false
  const [a, b] = oct
  if (raw === '127.0.0.1') return true
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/**
 * Parse a strict 8-hextet IPv6 address literal (no brackets, no zone IDs, no dotted-quad IPv4 tail).
 * Returns an array of 8 16-bit integer hextets or null if invalid.
 */
export function parseStrictIpv6Hextets(raw) {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  if (!s || /[\s%[\].]/.test(s)) return null
  const dblParts = s.split('::')
  if (dblParts.length > 2) return null

  const parseGroups = (seg) => {
    if (!seg) return []
    const parts = seg.split(':')
    const out = []
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null
      out.push(Number.parseInt(part, 16))
    }
    return out
  }

  if (dblParts.length === 1) {
    const groups = parseGroups(s)
    return groups && groups.length === 8 ? groups : null
  }

  const left = parseGroups(dblParts[0])
  const right = parseGroups(dblParts[1])
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...Array(missing).fill(0), ...right]
}

/**
 * Allow only RFC 4193 IPv6 Unique Local Addresses (`fc00::/7`, e.g. CoreDevice `fd...` tunnels).
 * Rejects loopback `::1`, link-local `fe80::/10`, multicast `ff00::/8`, and global `2000::/3`.
 */
export function isAllowedCoreDeviceIpv6Ula(raw) {
  const hextets = parseStrictIpv6Hextets(raw)
  if (!hextets) return false
  return (hextets[0] & 0xfe00) === 0xfc00
}

export function formatUrlHost(ip) {
  const s = String(ip || '').trim()
  if (s.includes(':') && !s.startsWith('[')) return `[${s}]`
  return s
}

/**
 * Validate a Wi-Fi / LAN device host. Allows strict private IPv4 ranges,
 * loopback `127.0.0.1`, `localhost`, RFC 4193 IPv6 ULA (`fc00::/7`), or `.local` mDNS hostnames.
 * Rejects public IPs, link-local `169.254.0.0/16` / `fe80::/10`, `::1`, credentials, ports, and paths.
 */
export function validateLanHost(rawHost) {
  if (typeof rawHost !== 'string') {
    throw new SocialError('invalid-input', 'Device host must be a non-empty string')
  }
  const host = rawHost.trim()
  if (!host || host.length > 253) {
    throw new SocialError('invalid-input', 'Device host must not be empty')
  }
  if (/[\s\0\r\n@/?#\\[\]%]/.test(host)) {
    throw new SocialError('invalid-input', 'Device host contains forbidden characters or inline port/credentials')
  }
  if (host.toLowerCase() === 'localhost') return 'localhost'
  if (isAllowedCoreDeviceIpv6Ula(host)) {
    return host.toLowerCase()
  }
  if (host.includes(':')) {
    throw new SocialError(
      'invalid-input',
      `Device host "${host}" must be a private LAN IPv4, RFC 4193 IPv6 ULA, localhost, or .local mDNS hostname`,
    )
  }
  const ipv4Octets = parseStrictIpv4Octets(host)
  if (ipv4Octets) {
    if (!isAllowedPrivateLanIpv4(host)) {
      throw new SocialError(
        'invalid-input',
        `Device host "${host}" must be a private LAN IPv4 (10.x, 172.16-31.x, 192.168.x) or 127.0.0.1`,
      )
    }
    return host
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    throw new SocialError('invalid-input', `Numeric IP alias "${host}" is not allowed`)
  }
  if (!LOCAL_MDNS_RE.test(host)) {
    throw new SocialError(
      'invalid-input',
      `Device host "${host}" must be a private LAN IPv4, RFC 4193 IPv6 ULA, localhost, or .local mDNS hostname`,
    )
  }
  return host.toLowerCase()
}

export function validateDevicePort(rawPort, label = 'port') {
  const num = Number(rawPort)
  if (!Number.isInteger(num) || num < 1024 || num > 65535) {
    throw new SocialError('invalid-input', `${label} must be an integer between 1024 and 65535`)
  }
  return num
}

function isAllowedResolvedIp(ip) {
  if (parseStrictIpv4Octets(ip)) return isAllowedPrivateLanIpv4(ip)
  return isAllowedCoreDeviceIpv6Ula(ip)
}

export async function resolvePrivateLanHost(rawHost, { lookupImpl = dnsLookup } = {}) {
  const host = validateLanHost(rawHost)
  if (host === 'localhost') return { host, resolvedIp: '127.0.0.1', family: 4 }
  if (parseStrictIpv4Octets(host)) return { host, resolvedIp: host, family: 4 }
  if (isAllowedCoreDeviceIpv6Ula(host)) return { host, resolvedIp: host, family: 6 }

  const families = host.endsWith('.coredevice.local') ? [6, 4] : [4, 6]
  let lastError = null

  for (const family of families) {
    let records
    try {
      records = await lookupImpl(host, { family, all: true })
    } catch (err) {
      lastError = err
      continue
    }
    const addrs = Array.isArray(records) ? records.map((r) => r?.address).filter(Boolean) : []
    if (addrs.length === 0) continue
    for (const ip of addrs) {
      if (!isAllowedResolvedIp(ip)) {
        throw new SocialError('invalid-input', `Resolved IP "${ip}" for "${host}" is outside private LAN ranges`)
      }
    }
    const resolvedIp = addrs[0]
    const resolvedFamily = parseStrictIpv4Octets(resolvedIp) ? 4 : 6
    return {
      host,
      resolvedIp: resolvedFamily === 6 ? resolvedIp.toLowerCase() : resolvedIp,
      family: resolvedFamily,
    }
  }

  if (lastError) {
    throw new SocialError(
      'device-offline',
      `Unable to resolve local mDNS host "${host}": ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    )
  }
  throw new SocialError('device-offline', `Local mDNS host "${host}" did not resolve to any allowed LAN address`)
}

async function runBinProbe(execFileImpl, bin, args = ['--version'], timeout = 3000) {
  try {
    const { stdout, stderr } = await execFileImpl(bin, args, { timeout })
    return {
      available: true,
      detail: String(stdout || stderr || '').trim().split(/\r?\n/)[0] || null,
    }
  } catch (err) {
    const output = String(err?.stderr || err?.stdout || err?.message || '')
    return {
      available: false,
      error: output || 'Command probe failed',
    }
  }
}

export async function checkIosHostToolchain({ platform = process.platform, execFileImpl = execFileAsync } = {}) {
  const isMac = platform === 'darwin'
  if (!isMac) {
    return {
      supported: false,
      platform,
      reason: 'Local iOS device control requires macOS with Xcode / CoreDevice tools (USB/Wi-Fi WDA).',
      tools: {
        xcrun: { available: false },
        devicectl: { available: false },
        xcodebuild: { available: false },
        iproxy: { available: false },
        idevice_id: { available: false },
      },
    }
  }

  const [xcrun, xcodebuild, iproxy, ideviceId] = await Promise.all([
    runBinProbe(execFileImpl, 'xcrun', ['--version']),
    runBinProbe(execFileImpl, 'xcodebuild', ['-version']),
    runBinProbe(execFileImpl, 'iproxy', ['--version']),
    runBinProbe(execFileImpl, 'idevice_id', ['--version']),
  ])

  const devicectl = xcrun.available
    ? await runBinProbe(execFileImpl, 'xcrun', ['devicectl', '--version'])
    : { available: false, error: 'xcrun unavailable' }

  const iproxyUsable = iproxy.available || /Usage:\s*iproxy/i.test(String(iproxy.error || ''))
  const ideviceUsable = ideviceId.available || /Usage:\s*idevice_id/i.test(String(ideviceId.error || ''))

  return {
    supported: true,
    platform,
    reason: devicectl.available
      ? null
      : 'Xcode Command Line Tools (xcrun devicectl) not detected; install Xcode or switch to Wi-Fi WDA mode.',
    tools: {
      xcrun,
      devicectl,
      xcodebuild,
      iproxy: { ...iproxy, available: iproxyUsable },
      idevice_id: { ...ideviceId, available: ideviceUsable },
    },
  }
}

function readOsVersion(software = {}, deviceProps = {}) {
  if (typeof software?.osVersionNumber === 'string' && software.osVersionNumber.trim()) {
    return software.osVersionNumber.trim()
  }
  if (typeof software?.osVersionNumber?.stringValue === 'string' && software.osVersionNumber.stringValue.trim()) {
    return software.osVersionNumber.stringValue.trim()
  }
  if (typeof deviceProps?.osVersionNumber === 'string' && deviceProps.osVersionNumber.trim()) {
    return deviceProps.osVersionNumber.trim()
  }
  return null
}

function readDeveloperMode(state = {}, deviceProps = {}) {
  if (state?.developerModeStatus && typeof state.developerModeStatus === 'object') {
    if ('enabled' in state.developerModeStatus) return true
    if ('disabled' in state.developerModeStatus) return false
  }
  if (typeof deviceProps?.developerModeStatus === 'string') {
    if (deviceProps.developerModeStatus === 'enabled') return true
    if (deviceProps.developerModeStatus === 'disabled') return false
  }
  return null
}

export function parseDevicectlDevicesPayload(payload) {
  const rawList = Array.isArray(payload?.result?.devices) ? payload.result.devices : []
  const out = []

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const props = item.properties && typeof item.properties === 'object' ? item.properties : {}
    const hw = props.hardware || item.hardwareProperties || {}
    const conn = props.connection || item.connectionProperties || {}
    const sw = props.software || {}
    const state = props.state || {}
    const legacyDev = item.deviceProperties || {}
    const legacyConn = item.connectionProperties || {}

    const reality = String(hw.reality || '').toLowerCase()
    const platformName = String(hw.platform || '').toLowerCase()
    const devType = String(hw.deviceType || '').toLowerCase()
    if (reality && reality !== 'physical') continue
    if (platformName && platformName !== 'ios' && devType !== 'iphone' && devType !== 'ipad') continue

    const udid = String(hw.udid || item.identifier || '').trim()
    if (!udid) continue
    const productType = typeof hw.productType === 'string' ? hw.productType : null
    const model =
      (typeof hw.marketingName === 'string' && hw.marketingName.trim()) ||
      (productType && MODEL_NAME_MAP[productType]) ||
      (typeof hw.deviceType === 'string' && hw.deviceType) ||
      'iPhone'
    const name =
      (typeof state.name === 'string' && state.name.trim()) ||
      (typeof legacyDev.name === 'string' && legacyDev.name.trim()) ||
      model
    const rawTransport = conn.transportType || legacyConn.transportType || 'wired'
    const transport = rawTransport === 'localNetwork' ? 'wifi' : 'usb'
    const connectionState = String(conn.state || legacyConn.tunnelState || 'unknown')
    const pairingState = String(conn.pairingState || legacyConn.pairingState || 'unknown')
    const developerModeEnabled = readDeveloperMode(state, legacyDev)
    const osVersion = readOsVersion(sw, legacyDev)
    const hostnameSet = new Set()
    for (const candidateList of [
      conn.potentialHostnames,
      legacyConn.potentialHostnames,
      conn.localHostnames,
      legacyConn.localHostnames,
    ]) {
      if (!Array.isArray(candidateList)) continue
      for (const h of candidateList) {
        if (typeof h === 'string' && h.trim()) hostnameSet.add(h.trim())
      }
    }
    const potentialHostnames = [...hostnameSet]
    const rawTunnelIp = typeof conn.tunnelIPAddress === 'string'
      ? conn.tunnelIPAddress.trim()
      : typeof legacyConn.tunnelIPAddress === 'string'
        ? legacyConn.tunnelIPAddress.trim()
        : ''
    const tunnelIpAddress = rawTunnelIp && isAllowedResolvedIp(rawTunnelIp)
      ? (parseStrictIpv4Octets(rawTunnelIp) ? rawTunnelIp : rawTunnelIp.toLowerCase())
      : null

    out.push({
      udid,
      coreDeviceId: typeof item.identifier === 'string' ? item.identifier : null,
      name,
      model,
      productType,
      os: 'ios',
      osVersion,
      transport,
      connectionState,
      pairingState,
      developerModeEnabled,
      potentialHostnames,
      tunnelIpAddress,
      reachable: connectionState === 'connected' || connectionState === 'available',
      source: 'devicectl',
    })
  }

  return out
}

export async function discoverLocalIosDevices({
  platform = process.platform,
  execFileImpl = execFileAsync,
  timeoutSeconds = 5,
  logger,
} = {}) {
  const toolchain = await checkIosHostToolchain({ platform, execFileImpl })
  if (!toolchain.supported) {
    return { ok: true, supported: false, toolchain, devices: [] }
  }

  const devicesByUdid = new Map()
  let devicectlError = null

  if (toolchain.tools.devicectl.available) {
    const tmpDir = await mkdtemp(join(tmpdir(), 'omx-ios-devctl-'))
    const jsonPath = join(tmpDir, 'devices.json')
    try {
      await execFileImpl(
        'xcrun',
        ['devicectl', 'list', 'devices', '--timeout', String(Math.max(5, Math.trunc(timeoutSeconds))), '--json-output', jsonPath],
        { timeout: (Math.max(5, Math.trunc(timeoutSeconds)) + 4) * 1000 },
      )
      const raw = await readFile(jsonPath, 'utf8')
      const parsed = JSON.parse(raw)
      for (const dev of parseDevicectlDevicesPayload(parsed)) {
        devicesByUdid.set(dev.udid, dev)
      }
    } catch (err) {
      devicectlError = err instanceof Error ? err.message : String(err)
      logger?.warn?.('omnimux-social: devicectl device discovery warning', { error: devicectlError })
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch((rmErr) => {
        logger?.warn?.('omnimux-social: devicectl temp dir cleanup warning', { error: rmErr?.message })
      })
    }
  }

  if (toolchain.tools.idevice_id.available) {
    try {
      const { stdout } = await execFileImpl('idevice_id', ['-l'], { timeout: 3000 })
      const lines = String(stdout || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      for (const udid of lines) {
        if (!devicesByUdid.has(udid)) {
          devicesByUdid.set(udid, {
            udid,
            coreDeviceId: null,
            name: `iPhone (${udid.slice(-6)})`,
            model: 'iPhone',
            productType: null,
            os: 'ios',
            osVersion: null,
            transport: 'usb',
            connectionState: 'connected',
            pairingState: 'paired',
            developerModeEnabled: null,
            potentialHostnames: [],
            reachable: true,
            source: 'idevice_id',
          })
        } else {
          const existing = devicesByUdid.get(udid)
          if (existing.transport === 'usb' || !existing.reachable) {
            existing.transport = 'usb'
            existing.reachable = true
          }
        }
      }
    } catch (err) {
      logger?.warn?.('omnimux-social: idevice_id fallback warning', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  return {
    ok: true,
    supported: true,
    toolchain,
    ...(devicectlError ? { warning: devicectlError } : {}),
    devices: [...devicesByUdid.values()],
  }
}
