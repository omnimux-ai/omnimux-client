import { expect, it, vi } from 'vitest'
import {
  parseScutilProxy,
  parseScutilProxySnapshot,
  readSystemProxyConfiguration,
  readSystemProxySnapshot,
} from '../src/system-proxy-configuration.ts'

/** `scutil --proxy` output: one dictionary whose own keys are indented by two spaces. */
const dictionary = (...lines: string[]): string => `<dictionary> {\n${lines.map(line => `  ${line}\n`).join('')}}\n`
const DIRECT = dictionary('ExceptionsList : <array> {', '  0 : localhost', '  1 : 127.0.0.0/8', '  2 : ::1', '}',
  'HTTPEnable : 0', 'HTTPSEnable : 0', 'SOCKSEnable : 0')

it('reads a dictionary whose proxy switches are all off as no proxy', () => {
  expect(parseScutilProxy(DIRECT)).toBe('none')
  expect(parseScutilProxy(dictionary())).toBe('none')
})

it('reads any switch that can route HTTP or HTTPS as a configuration', () => {
  for (const key of ['HTTPEnable', 'HTTPSEnable', 'SOCKSEnable', 'ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable']) {
    expect(parseScutilProxy(dictionary('HTTPEnable : 0', `${key} : 1`))).toBe('configured')
  }
  expect(parseScutilProxy(dictionary('HTTPEnable : 1', 'HTTPPort : 7897', 'HTTPProxy : 127.0.0.1'))).toBe('configured')
})

it('ignores switches of per-interface scoped dictionaries, as Chromium does', () => {
  expect(parseScutilProxy(dictionary('HTTPEnable : 0', '__SCOPED__ : <dictionary> {', '  en0 : <dictionary> {',
    '    HTTPEnable : 1', '  }', '}'))).toBe('none')
})

it('answers unknown for output it cannot read', () => {
  expect(parseScutilProxy('')).toBe('unknown')
  expect(parseScutilProxy('No proxies\n')).toBe('unknown')
})

it('returns an immediate static probe when no proxy is configured', () => {
  expect(parseScutilProxySnapshot(DIRECT)).toEqual({ configuration: 'none', staticProbe: { notes: [] } })
  expect(parseScutilProxySnapshot(dictionary())).toEqual({ configuration: 'none', staticProbe: { notes: [] } })
})

it('resolves static HTTP and HTTPS proxy dictionaries directly', () => {
  const same = dictionary(
    'ExceptionsList : <array> {',
    '  0 : localhost',
    '  1 : *.local',
    '  2 : *.apple.com',
    '}',
    'HTTPEnable : 1',
    'HTTPPort : 6152',
    'HTTPProxy : 127.0.0.1',
    'HTTPSEnable : 1',
    'HTTPSPort : 6152',
    'HTTPSProxy : 127.0.0.1',
    'ProxyAutoConfigEnable : 0',
    'ProxyAutoDiscoveryEnable : 0',
    'SOCKSEnable : 0',
  )
  expect(parseScutilProxySnapshot(same)).toEqual({
    configuration: 'configured',
    staticProbe: { http: 'http://127.0.0.1:6152', https: 'http://127.0.0.1:6152', disagreed: false, notes: [] },
  })

  const different = dictionary(
    'HTTPEnable : 1',
    'HTTPPort : 6152',
    'HTTPProxy : 127.0.0.1',
    'HTTPSEnable : 1',
    'HTTPSPort : 6153',
    'HTTPSProxy : 127.0.0.1',
  )
  expect(parseScutilProxySnapshot(different)).toEqual({
    configuration: 'configured',
    staticProbe: { http: 'http://127.0.0.1:6152', https: 'http://127.0.0.1:6153', disagreed: true, notes: [] },
  })

  const httpsOnly = dictionary('HTTPSEnable : 1', 'HTTPSPort : 7890', 'HTTPSProxy : 127.0.0.1')
  expect(parseScutilProxySnapshot(httpsOnly)).toEqual({
    configuration: 'configured',
    staticProbe: { https: 'http://127.0.0.1:7890', disagreed: true, notes: [] },
  })

  const ipv6 = dictionary('HTTPEnable : 1', 'HTTPPort : 7890', 'HTTPProxy : ::1', 'HTTPSEnable : 1', 'HTTPSPort : 7890', 'HTTPSProxy : ::1')
  expect(parseScutilProxySnapshot(ipv6)).toEqual({
    configuration: 'configured',
    staticProbe: { http: 'http://[::1]:7890', https: 'http://[::1]:7890', disagreed: false, notes: [] },
  })
})

it('falls back to Chromium when exceptions, dynamic switches, or invalid endpoints appear', () => {
  for (const pattern of ['api.deepseek.com', '*.npmjs.org']) {
    const output = dictionary(
      'ExceptionsList : <array> {',
      `  0 : ${pattern}`,
      '}',
      'HTTPEnable : 1',
      'HTTPPort : 6152',
      'HTTPProxy : 127.0.0.1',
      'HTTPSEnable : 1',
      'HTTPSPort : 6152',
      'HTTPSProxy : 127.0.0.1',
    )
    expect(parseScutilProxySnapshot(output)).toEqual({ configuration: 'configured' })
  }

  for (const key of ['ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable', 'SOCKSEnable']) {
    const output = dictionary(
      'HTTPEnable : 1',
      'HTTPPort : 6152',
      'HTTPProxy : 127.0.0.1',
      `${key} : 1`,
    )
    expect(parseScutilProxySnapshot(output)).toEqual({ configuration: 'configured' })
  }

  expect(parseScutilProxySnapshot(dictionary('HTTPEnable : 1', 'HTTPPort : 99999', 'HTTPProxy : 127.0.0.1'))).toEqual({ configuration: 'configured' })
  expect(parseScutilProxySnapshot(dictionary('HTTPEnable : 1', 'HTTPProxy : 127.0.0.1'))).toEqual({ configuration: 'configured' })
  expect(parseScutilProxySnapshot(dictionary('HTTPEnable : 1', 'HTTPPort : 6152', 'HTTPProxy : http://bad'))).toEqual({ configuration: 'configured' })
})

it('asks scutil on macOS only and never rejects', async () => {
  const run = vi.fn(async () => DIRECT)
  await expect(readSystemProxyConfiguration('darwin', run)).resolves.toBe('none')
  expect(run).toHaveBeenCalledExactlyOnceWith('/usr/sbin/scutil', ['--proxy'])
  await expect(readSystemProxySnapshot('darwin', run)).resolves.toEqual({ configuration: 'none', staticProbe: { notes: [] } })

  run.mockClear()
  for (const platform of ['win32', 'linux'] as const) {
    await expect(readSystemProxyConfiguration(platform, run)).resolves.toBe('unknown')
    await expect(readSystemProxySnapshot(platform, run)).resolves.toEqual({ configuration: 'unknown' })
  }
  expect(run).not.toHaveBeenCalled()

  await expect(readSystemProxyConfiguration('darwin', async () => { throw new Error('timed out') })).resolves.toBe('unknown')
  await expect(readSystemProxySnapshot('darwin', async () => { throw new Error('timed out') })).resolves.toEqual({ configuration: 'unknown' })
})
