import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  checkIosHostToolchain,
  discoverLocalIosDevices,
  formatUrlHost,
  isAllowedCoreDeviceIpv6Ula,
  parseDevicectlDevicesPayload,
  resolvePrivateLanHost,
  validateDevicePort,
  validateLanHost,
} from './ios-discovery.js'

describe('ios-discovery security & parsing', () => {
  it('validates LAN hosts with strict SSRF boundaries', () => {
    assert.equal(validateLanHost('192.168.1.88'), '192.168.1.88')
    assert.equal(validateLanHost('10.0.0.15'), '10.0.0.15')
    assert.equal(validateLanHost('172.16.4.12'), '172.16.4.12')
    assert.equal(validateLanHost('studio-iphone.local'), 'studio-iphone.local')
    assert.equal(validateLanHost('127.0.0.1'), '127.0.0.1')
    assert.equal(validateLanHost('localhost'), 'localhost')

    for (const badHost of [
      '',
      '192.168.001.008',
      '0177.0.0.1',
      '0x7f000001',
      '169.254.169.254',
      '8.8.8.8',
      '100.64.0.1',
      'http://192.168.1.88:8100',
      '192.168.1.88:8100',
      'evil.example.com',
      '[::1]',
    ]) {
      assert.throws(() => validateLanHost(badHost), { code: 'invalid-input' })
    }
  })

  it('validates device TCP ports', () => {
    assert.equal(validateDevicePort(8100, 'wdaPort'), 8100)
    assert.equal(validateDevicePort('9100', 'mjpegPort'), 9100)
    for (const badPort of [0, -1, 65536, 'abc', 8100.5]) {
      assert.throws(() => validateDevicePort(badPort, 'wdaPort'), { code: 'invalid-input' })
    }
  })

  it('parses devicectl v5 properties schema and legacy fields while filtering non-physical iOS entries', () => {
    const devices = parseDevicectlDevicesPayload({
      result: {
        devices: [
          {
            identifier: 'CD-001',
            properties: {
              hardware: {
                reality: 'physical',
                platform: 'iOS',
                productType: 'iPhone15,2',
                marketingName: 'iPhone 14 Pro',
                udid: '00008120-TEST-0001',
              },
              connection: {
                transportType: 'wired',
                state: 'connected',
                pairingState: 'paired',
                potentialHostnames: ['00008120-TEST-0001.coredevice.local'],
              },
              software: {
                osVersionNumber: '18.2',
              },
              state: {
                name: 'Studio iPhone',
                developerModeStatus: { enabled: {} },
              },
            },
          },
          {
            identifier: 'CD-SIM',
            properties: {
              hardware: {
                reality: 'virtual',
                platform: 'iOS',
                udid: 'SIM-001',
              },
            },
          },
          {
            identifier: 'CD-LEGACY',
            hardwareProperties: {
              reality: 'physical',
              platform: 'iOS',
              productType: 'iPhone14,5',
              udid: '00008110-TEST-0002',
            },
            connectionProperties: {
              transportType: 'localNetwork',
              tunnelState: 'disconnected',
              pairingState: 'paired',
            },
            deviceProperties: {
              name: 'Spare Phone',
              osVersionNumber: '17.6',
              developerModeStatus: 'enabled',
            },
          },
        ],
      },
    })

    assert.equal(devices.length, 2)
    assert.equal(devices[0].udid, '00008120-TEST-0001')
    assert.equal(devices[0].transport, 'usb')
    assert.equal(devices[0].reachable, true)
    assert.equal(devices[0].developerModeEnabled, true)
    assert.equal(devices[0].osVersion, '18.2')
    assert.equal(devices[1].udid, '00008110-TEST-0002')
    assert.equal(devices[1].transport, 'wifi')
    assert.equal(devices[1].reachable, false)
  })

  it('reports non-macOS unsupported cleanly and merges idevice_id USB discovery with devicectl', async () => {
    const linuxToolchain = await checkIosHostToolchain({ platform: 'linux' })
    assert.equal(linuxToolchain.supported, false)

    const macToolchain = await checkIosHostToolchain({
      platform: 'darwin',
      execFileImpl: async (cmd, args) => {
        if (cmd === 'iproxy') {
          const err = new Error('Usage: iproxy ...')
          err.stdout = 'Usage: iproxy LOCAL_PORT:DEVICE_PORT'
          throw err
        }
        return { stdout: `${cmd} ${args.join(' ')} ok`, stderr: '' }
      },
    })
    assert.equal(macToolchain.supported, true)
    assert.equal(macToolchain.tools.iproxy.available, true)
    assert.equal(macToolchain.tools.devicectl.available, true)

    const result = await discoverLocalIosDevices({
      platform: 'darwin',
      execFileImpl: async (cmd, args) => {
        if (cmd === 'xcrun' && args.includes('--json-output')) {
          const outIdx = args.indexOf('--json-output') + 1
          await writeFile(
            args[outIdx],
            JSON.stringify({
              result: {
                devices: [
                  {
                    identifier: 'CD-WIFI-USB',
                    properties: {
                      hardware: { reality: 'physical', platform: 'iOS', udid: '00008110-USB-01' },
                      connection: { transportType: 'localNetwork', state: 'disconnected', pairingState: 'paired' },
                      state: { name: 'Bench iPhone' },
                    },
                  },
                ],
              },
            }),
          )
          return { stdout: '', stderr: '' }
        }
        if (cmd === 'idevice_id' && args[0] === '-l') {
          return { stdout: '00008110-USB-01\n00008110-USB-02\n', stderr: '' }
        }
        return { stdout: 'ok', stderr: '' }
      },
    })

    assert.equal(result.devices.length, 2)
    const first = result.devices.find((d) => d.udid === '00008110-USB-01')
    const second = result.devices.find((d) => d.udid === '00008110-USB-02')
    assert.equal(first.transport, 'usb')
    assert.equal(first.reachable, true)
    assert.equal(second.source, 'idevice_id')
    assert.equal(second.reachable, true)
  })

  it('supports RFC 4193 IPv6 ULA tunnels for CoreDevice while keeping strict SSRF boundaries', async () => {
    assert.equal(validateLanHost('fd00:1234:5678::1'), 'fd00:1234:5678::1')
    assert.equal(validateLanHost('FC00::1'), 'fc00::1')
    assert.equal(isAllowedCoreDeviceIpv6Ula('fd00:1234:5678::1'), true)
    assert.equal(formatUrlHost('fd00:1234:5678::1'), '[fd00:1234:5678::1]')
    assert.equal(formatUrlHost('192.168.1.10'), '192.168.1.10')

    for (const badIpv6OrTunnel of [
      '2001:db8::1',
      'fe80::1',
      '::1',
      '::ffff:192.168.1.1',
      'fd00::1%en0',
      '198.18.0.10',
      '[fd00::1]',
    ]) {
      assert.throws(() => validateLanHost(badIpv6OrTunnel), { code: 'invalid-input' }, `must reject ${badIpv6OrTunnel}`)
    }

    // CoreDevice .coredevice.local prioritizes family:6 ULA even when A record returns TUN Fake-IP 198.18.x.x
    const lookedUpFamilies = []
    const resolved = await resolvePrivateLanHost('test-iphone.coredevice.local', {
      lookupImpl: async (_host, opts) => {
        lookedUpFamilies.push(opts.family)
        if (opts.family === 4) return [{ address: '198.18.0.10', family: 4 }]
        if (opts.family === 6) return [{ address: 'fd00:1234:5678::1', family: 6 }]
        return []
      },
    })
    assert.equal(resolved.resolvedIp, 'fd00:1234:5678::1')
    assert.equal(resolved.family, 6)
    assert.deepEqual(lookedUpFamilies, [6])

    // Fail-closed if family:6 resolves to non-ULA global IPv6
    await assert.rejects(
      () =>
        resolvePrivateLanHost('evil-iphone.coredevice.local', {
          lookupImpl: async (_host, opts) => (opts.family === 6 ? [{ address: '2001:4860:4860::8888', family: 6 }] : []),
        }),
      { code: 'invalid-input' },
    )

    // Extracts valid tunnelIpAddress and filters public tunnelIPAddress in devicectl payloads
    const parsed = parseDevicectlDevicesPayload({
      result: {
        devices: [
          {
            identifier: 'CD-ULA',
            hardwareProperties: { reality: 'physical', platform: 'iOS', udid: '00008101-ULA-1' },
            connectionProperties: {
              transportType: 'localNetwork',
              tunnelState: 'connected',
              pairingState: 'paired',
              tunnelIPAddress: 'FD00:1234:5678::1',
              localHostnames: ['iPhone.coredevice.local'],
            },
            deviceProperties: { name: 'ULA Phone', developerModeStatus: 'enabled' },
          },
          {
            identifier: 'CD-PUB',
            hardwareProperties: { reality: 'physical', platform: 'iOS', udid: '00008101-PUB-2' },
            connectionProperties: {
              transportType: 'localNetwork',
              tunnelState: 'connected',
              pairingState: 'paired',
              tunnelIPAddress: '8.8.8.8',
            },
            deviceProperties: { name: 'Public Reject', developerModeStatus: 'enabled' },
          },
        ],
      },
    })
    assert.equal(parsed[0].tunnelIpAddress, 'fd00:1234:5678::1')
    assert.deepEqual(parsed[0].potentialHostnames, ['iPhone.coredevice.local'])
    assert.equal(parsed[1].tunnelIpAddress, null)
  })
})
