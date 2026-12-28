/**
 * Read whether the operating system configures any proxy at all, without asking Chromium.
 *
 * `probeSystemProxy` retries a DIRECT answer because a session can answer before its configuration
 * lands (electron#26166). That can only hide a configuration that exists: with no manual proxy, no
 * PAC file and no proxy auto-discovery, the first DIRECT is the answer, and each retry only delays
 * the Host start. macOS is read from the same SystemConfiguration dictionary Chromium uses, through
 * `scutil --proxy`. Other platforms answer `unknown`, which keeps the retries.
 * @module
 */
import { execFile } from 'node:child_process'
import { PROBE_URLS, type DesktopSystemProxyProbe } from './system-proxy-core.ts'
import type { SystemProxyConfiguration } from './system-proxy.ts'

/** Global proxy dictionary switches that can route an HTTP or HTTPS request through a proxy. */
const MACOS_PROXY_SWITCHES = ['HTTPEnable', 'HTTPSEnable', 'SOCKSEnable', 'ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable']
const DYNAMIC_OR_UNROUTABLE_SWITCHES = ['SOCKSEnable', 'ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable']
const SCUTIL_TIMEOUT_MS = 1_000

/** Result of inspecting the operating system's proxy dictionary without touching Chromium. */
export interface SystemProxySnapshot {
  readonly configuration: SystemProxyConfiguration
  readonly staticProbe?: DesktopSystemProxyProbe
}

const PROBE_HOSTNAMES: readonly string[] = PROBE_URLS.map(url => new URL(url).hostname.toLowerCase())

function isSwitchEnabled(values: ReadonlyMap<string, string>, key: string): boolean {
  return values.has(key) && values.get(key) !== '0'
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function exceptionMatchesHost(pattern: string, hostname: string): boolean {
  let entry = pattern.trim().toLowerCase()
  if (entry === '') return false
  const host = hostname.toLowerCase()
  if (entry === '*' || entry === host) return true
  // Normalize single-colon host:port entries (non-IPv6) before wildcard/domain matching.
  if (entry.includes(':') && !entry.startsWith('[') && entry.indexOf(':') === entry.lastIndexOf(':')) {
    const colon = entry.indexOf(':')
    if (/^\d{1,5}$/u.test(entry.slice(colon + 1))) entry = entry.slice(0, colon)
    else return false
  }
  // Skip CIDR, literal IPv6, or literal IPv4 entries unless they matched verbatim above.
  if (entry.includes('/') || /^[\d.]+$/u.test(entry) || entry.includes(':')) return false
  if (entry.startsWith('*.')) return host.endsWith(entry.slice(1)) || host === entry.slice(2)
  if (entry.startsWith('.')) return host.endsWith(entry) || host === entry.slice(1)
  if (entry.includes('*') || entry.includes('?')) {
    const regex = new RegExp(`^${entry.split(/([*?])/u).map(part => part === '*' ? '.*' : part === '?' ? '.' : escapeRegExp(part)).join('')}$`, 'u')
    return regex.test(host)
  }
  return host === entry || host.endsWith(`.${entry}`)
}

function staticProxyUrl(rawHost: string | undefined, rawPort: string | undefined): string | undefined {
  const host = rawHost?.trim() ?? ''
  const port = rawPort?.trim() ?? ''
  if (host === '' || /[\s/]/u.test(host) || host.includes('://')) return undefined
  if (!/^\d{1,5}$/u.test(port)) return undefined
  const portNumber = Number(port)
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return undefined
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  const authority = `${formattedHost}:${port}`
  try {
    const parsed = new URL(`http://${authority}`)
    if (parsed.hostname === '') return undefined
  } catch {
    return undefined
  }
  return `http://${authority}`
}

/**
 * Parse the global proxy dictionary `scutil --proxy` prints into both the coarse configuration
 * state and, when only static HTTP/HTTPS proxies apply to the probe URLs, an immediate probe.
 * @param output - the command's standard output.
 * @returns configuration status plus an optional static probe avoiding Chromium's Network Service wait.
 */
export function parseScutilProxySnapshot(output: string): SystemProxySnapshot {
  if (!/^<dictionary> \{$/mu.test(output)) return { configuration: 'unknown' }
  // The dictionary's own keys are indented by two spaces; per-interface `__SCOPED__` entries and
  // array items nest deeper, and Chromium does not read them either.
  const values = new Map([...output.matchAll(/^ {2}([A-Za-z]+) : (.*)$/gmu)].map(match => [match[1]!, match[2]!.trim()]))
  const configured = MACOS_PROXY_SWITCHES.some(key => isSwitchEnabled(values, key))
  if (!configured) return { configuration: 'none', staticProbe: { notes: [] } }
  if (DYNAMIC_OR_UNROUTABLE_SWITCHES.some(key => isSwitchEnabled(values, key))) {
    return { configuration: 'configured' }
  }
  const exceptions: string[] = []
  const lines = output.split(/\r?\n/u)
  let inExceptions = false
  for (const line of lines) {
    if (!inExceptions) {
      if (/^ {2}ExceptionsList : <array> \{$/u.test(line)) inExceptions = true
      continue
    }
    if (/^ {2}\}$/u.test(line)) {
      inExceptions = false
      break
    }
    const item = /^ {4}\d+ : (.*)$/u.exec(line)
    if (item) exceptions.push(item[1]!.trim())
  }
  if (exceptions.some(pattern => PROBE_HOSTNAMES.some(host => exceptionMatchesHost(pattern, host)))) {
    return { configuration: 'configured' }
  }
  const httpEnabled = isSwitchEnabled(values, 'HTTPEnable')
  const httpsEnabled = isSwitchEnabled(values, 'HTTPSEnable')
  const http = httpEnabled ? staticProxyUrl(values.get('HTTPProxy'), values.get('HTTPPort')) : undefined
  const https = httpsEnabled ? staticProxyUrl(values.get('HTTPSProxy'), values.get('HTTPSPort')) : undefined
  if ((httpEnabled && http === undefined) || (httpsEnabled && https === undefined)) {
    return { configuration: 'configured' }
  }
  const answers = new Map<string, string>()
  for (const url of PROBE_URLS) {
    const endpoint = url.startsWith('https:') ? https : http
    if (endpoint !== undefined) answers.set(url, endpoint)
  }
  if (answers.size === 0) return { configuration: 'configured' }
  const disagreed = new Set(answers.values()).size > 1 || answers.size !== PROBE_URLS.length
  return {
    configuration: 'configured',
    staticProbe: {
      ...(http === undefined ? {} : { http }),
      ...(https === undefined ? {} : { https }),
      disagreed,
      notes: [],
    },
  }
}

/**
 * Read the global proxy dictionary `scutil --proxy` prints.
 * @param output - the command's standard output.
 * @returns `none` only for a dictionary whose proxy switches are all absent or 0.
 */
export function parseScutilProxy(output: string): SystemProxyConfiguration {
  return parseScutilProxySnapshot(output).configuration
}

const defaultRun = (file: string, args: readonly string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile(file, args, { encoding: 'utf8', timeout: SCUTIL_TIMEOUT_MS, windowsHide: true },
    (error, stdout) => { if (error) reject(error); else resolve(stdout) })
})

/**
 * Read the operating system's proxy dictionary and, when unambiguous on macOS, resolve the probe directly.
 * @param platform - the running platform.
 * @param run - runs a command and resolves its standard output; injectable for tests.
 * @returns the operating system's snapshot; never rejects.
 */
export async function readSystemProxySnapshot(
  platform: NodeJS.Platform,
  run: (file: string, args: readonly string[]) => Promise<string> = defaultRun,
  argv: readonly string[] = process.argv,
): Promise<SystemProxySnapshot> {
  if (platform !== 'darwin') return { configuration: 'unknown' }
  const hasCliProxyOverride = argv.some(arg =>
    arg === '--proxy-server' || arg.startsWith('--proxy-server=')
    || arg === '--proxy-pac-url' || arg.startsWith('--proxy-pac-url=')
    || arg === '--no-proxy-server'
    || arg === '--proxy-auto-detect'
    || arg === '--proxy-bypass-list' || arg.startsWith('--proxy-bypass-list='),
  )
  try {
    const snapshot = parseScutilProxySnapshot(await run('/usr/sbin/scutil', ['--proxy']))
    return hasCliProxyOverride ? { configuration: snapshot.configuration } : snapshot
  } catch { return { configuration: 'unknown' } }
}

/**
 * Ask the operating system whether it configures any proxy.
 * @param platform - the running platform.
 * @param run - runs a command and resolves its standard output; injectable for tests.
 * @returns the operating system's answer; never rejects.
 */
export async function readSystemProxyConfiguration(
  platform: NodeJS.Platform,
  run: (file: string, args: readonly string[]) => Promise<string> = defaultRun,
): Promise<SystemProxyConfiguration> {
  return (await readSystemProxySnapshot(platform, run)).configuration
}
