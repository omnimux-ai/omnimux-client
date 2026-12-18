import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { containsLeakedSecret } from '../redact.js'
import {
  buildFiveStepDiagnostics,
  createDeviceEventLog,
  diagnoseIosDeviceError,
  IOS_FAILURE_RULES,
} from './diagnostics.js'

describe('device diagnostics & redacted event ring buffer', () => {
  it('classifies all 9 iOS failure categories accurately and scrubs secrets', () => {
    assert.equal(IOS_FAILURE_RULES.length, 9)

    const samples = [
      ['Developer Mode disabled on iPhone', 'developer_mode'],
      ['Please tap Trust This Computer on iPhone to pair', 'untrusted_pairing'],
      ['Untrusted Developer provisioning profile needs verify', 'untrusted_profile'],
      ['Passcode entered required; device is locked', 'device_locked'],
      ['Xcode license agreement must be accepted via xcodebuild -license', 'apple_license'],
      ['Device UDID is not registered in provisioning profile', 'device_not_registered'],
      ['Code signing failed: no signing certificate found', 'missing_cert'],
      ['iOS platform runtime not installed in Xcode', 'missing_ios_platform'],
      ['connect ECONNREFUSED 127.0.0.1:8100 unreachable', 'stale_wda_or_port'],
    ]

    for (const [msg, expectedCode] of samples) {
      const diag = diagnoseIosDeviceError(msg)
      assert.ok(diag, `expected rule match for "${msg}"`)
      assert.equal(diag.code, expectedCode)
      assert.ok(diag.summary.length > 0)
      assert.ok(diag.remediation.length > 0)
    }

    const secretDiag = diagnoseIosDeviceError(
      'ECONNREFUSED with Bearer topsecret_token_12345 and http://user:s3cr3tPass@192.168.1.90:8100/status token=998877',
    )
    assert.equal(secretDiag.code, 'stale_wda_or_port')
    assert.equal(containsLeakedSecret(secretDiag), false)
    assert.equal(secretDiag.rawSnippet.includes('topsecret_token_12345'), false)
    assert.equal(secretDiag.rawSnippet.includes('s3cr3tPass'), false)
    assert.equal(secretDiag.rawSnippet.includes('998877'), false)
  })

  it('builds 5-step diagnostics with ready, needs_action, and offline rollups plus redacted snapshot', () => {
    const ready = buildFiveStepDiagnostics({
      device: {
        id: 'dev_1',
        name: 'Studio 15 Pro',
        model: 'iPhone 15 Pro',
        osVersion: '17.5',
        transport: 'usb',
        udid: '00008130-1234567890ABCDEF',
        host: '127.0.0.1',
        wdaPort: 8100,
        mjpegPort: 9100,
        maintenance: true,
        maintenanceReason: '检查 Bear token=super_secret_token_abc',
        exitTag: 'exit-a',
      },
      toolchain: {
        supported: true,
        platform: 'darwin',
        tools: { devicectl: { available: true }, iproxy: { available: true } },
      },
      discovered: { udid: '00008130-1234567890ABCDEF', trusted: true, reachable: true },
      tunnelState: { wdaAlive: true, mjpegAlive: true, wdaPort: 8100, mjpegPort: 9100 },
      wdaProbe: { ready: true, latencyMs: 18 },
      locked: false,
      batteryLevel: 84,
      activeApp: { bundleId: 'com.zhiliaoapp.musically' },
    })

    assert.equal(ready.overall, 'ready')
    assert.equal(ready.steps.length, 5)
    assert.deepEqual(ready.steps.map((s) => s.status), ['pass', 'pass', 'pass', 'pass', 'pass'])
    assert.equal(ready.batteryLevel, 84)
    assert.equal(containsLeakedSecret(ready.redactedSnapshot), false)
    assert.equal(JSON.stringify(ready.redactedSnapshot).includes('00008130-1234567890ABCDEF'), false)
    assert.equal(JSON.stringify(ready.redactedSnapshot).includes('ABCDEF'), true)

    const needsAction = buildFiveStepDiagnostics({
      device: { id: 'dev_2', transport: 'usb', host: '127.0.0.1', wdaPort: 8101 },
      toolchain: { supported: true, tools: { devicectl: { available: true }, iproxy: { available: true } } },
      discovered: { udid: 'abc', trusted: false, reachable: true },
      tunnelState: { wdaAlive: false },
      wdaProbe: { ready: false, error: 'Device not paired - trust this computer' },
    })
    assert.equal(needsAction.overall, 'needs_action')
    assert.equal(needsAction.problem?.code, 'untrusted_pairing')
    assert.equal(needsAction.steps.find((s) => s.id === 'trust_dev_mode')?.status, 'fail')

    const offline = buildFiveStepDiagnostics({
      device: { id: 'dev_3', transport: 'usb', host: '127.0.0.1', wdaPort: 8102 },
      toolchain: { supported: false, platform: 'win32', tools: { devicectl: { available: false }, iproxy: { available: false } } },
      discovered: null,
      tunnelState: { wdaAlive: false },
      wdaProbe: { ready: false, error: 'ECONNREFUSED 127.0.0.1:8102' },
    })
    assert.equal(offline.overall, 'offline')
    assert.equal(offline.steps[0].status, 'fail')

    const wifiNonMac = buildFiveStepDiagnostics({
      device: { id: 'dev_wifi_win', transport: 'wifi', host: '192.168.1.99', wdaPort: 8100, mjpegPort: 9100 },
      toolchain: { supported: false, platform: 'win32', tools: { devicectl: { available: false }, iproxy: { available: false } } },
      discovered: null,
      tunnelState: null,
      wdaProbe: { ready: true, latencyMs: 12 },
      locked: false,
      batteryLevel: 76,
    })
    assert.equal(wifiNonMac.overall, 'ready')
    assert.equal(wifiNonMac.steps[0].status, 'skip')
  })

  it('caps device event log at 50 items per device and scrubs sensitive entries', () => {
    const log = createDeviceEventLog({ maxPerDevice: 50 })
    for (let i = 1; i <= 55; i += 1) {
      log.record('dev_ring', {
        kind: 'health',
        caller: i % 2 === 0 ? 'agent' : 'ui',
        message: `check #${i} passcode=secret_${i}`,
        detail: { password: 'hidden', token: 'tok_abc', seq: i },
      })
    }

    const events = log.list('dev_ring', 100)
    assert.equal(events.length, 50)
    assert.ok(events[0].message.includes('check #55'))
    assert.ok(events[49].message.includes('check #6'))
    assert.equal(containsLeakedSecret(events), false)
    assert.equal(events[0].detail.password, undefined)
    assert.equal(events[0].detail.token, undefined)
    assert.equal(events[0].detail.seq, 55)

    assert.equal(log.list('dev_ring', 5).length, 5)
    log.clear('dev_ring')
    assert.deepEqual(log.list('dev_ring'), [])
  })
})
