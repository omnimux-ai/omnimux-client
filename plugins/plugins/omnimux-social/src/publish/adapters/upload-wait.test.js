import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { classifySubmitButtonState, waitForUploadAndSubmitReady } from './upload-wait.js'

describe('Upload readiness state classifier & dual-threshold waiter', () => {
  it('classifies enabled, disabled (uploading/transcoding vs generic), and missing submit button states', () => {
    const enabled = classifySubmitButtonState({ buttonState: 'enabled', button: { x: 10, y: 20 } })
    assert.equal(enabled.ready, true)
    assert.equal(enabled.state, 'enabled')

    const disabledBusy = classifySubmitButtonState({ buttonState: 'disabled', phaseText: '视频转码中 45%' })
    assert.equal(disabledBusy.ready, false)
    assert.equal(disabledBusy.state, 'disabled')
    assert.equal(disabledBusy.reasonCode, 'transcoding_or_check_disabled')

    const disabledPlain = classifySubmitButtonState({ buttonState: 'disabled', phaseText: '' })
    assert.equal(disabledPlain.ready, false)
    assert.equal(disabledPlain.reasonCode, 'submit_button_disabled')

    const missing = classifySubmitButtonState({ buttonState: 'missing' })
    assert.equal(missing.ready, false)
    assert.equal(missing.state, 'missing')
    assert.equal(missing.reasonCode, 'submit_button_missing')
  })

  it('resets stall timeout on progress & network heartbeats, enforces maxTotalMs ceiling, honors AbortSignal, and never enables Runtime.enable', async () => {
    let clock = 0
    let pollCount = 0
    let runtimeEnabledCalls = 0
    const listeners = new Map()
    const progressEvents = []

    const resProgress = await waitForUploadAndSubmitReady({
      onEvent(name, cb) {
        if (!listeners.has(name)) listeners.set(name, [])
        listeners.get(name).push(cb)
        return () => {}
      },
      async evalMain() {
        return { url: 'https://creator.douyin.com/creator-micro/content/upload', title: 'Studio', text: '' }
      },
      async evalAllFrames() {
        pollCount += 1
        // Simulate slow but advancing upload past stallTimeoutMs=80 (succeeds at clock=120 because progress/network bumps timer)
        if (clock < 40) {
          return [{ frameId: 'f1', value: { buttonState: 'disabled', percent: 25, bytesHint: '5MB/20MB', phaseText: '上传中 25%', text: '' } }]
        }
        if (clock < 80) {
          return [{ frameId: 'f1', value: { buttonState: 'disabled', percent: 70, bytesHint: '14MB/20MB', phaseText: '上传中 70%', text: '' } }]
        }
        if (clock < 110) {
          for (const cb of listeners.get('Network.dataReceived') || []) cb()
          return [{ frameId: 'f1', value: { buttonState: 'disabled', percent: 90, bytesHint: '18MB/20MB', phaseText: '转码中 90%', text: '' } }]
        }
        return [{ frameId: 'f1', value: { buttonState: 'enabled', percent: 100, button: { x: 300, y: 400, text: '发布' }, text: '' } }]
      },
      async call(method) {
        if (method === 'Runtime.enable') runtimeEnabledCalls += 1
        return {}
      },
    }, {
      stallTimeoutMs: 80,
      maxTotalMs: 300,
      pollIntervalMs: 25,
      settleConfirmMs: 10,
      now: () => clock,
      sleepImpl: async (ms) => {
        clock += ms
      },
      onProgress: (ev) => progressEvents.push(ev),
    })

    assert.equal(resProgress.ok, true)
    assert.deepEqual(resProgress.button, { x: 300, y: 400, text: '发布' })
    assert.equal(runtimeEnabledCalls, 0)
    assert.ok(pollCount >= 4)
    assert.equal(progressEvents.at(-1)?.phase, 'ready')

    // Enforces hard maxTotalMs even if percentage keeps advancing
    let capClock = 0
    let capPct = 1
    const resCapped = await waitForUploadAndSubmitReady({
      async evalAllFrames() {
        capPct += 1
        return [{ frameId: 'f1', value: { buttonState: 'disabled', percent: capPct % 99, phaseText: '上传中', text: '' } }]
      },
    }, {
      stallTimeoutMs: 50,
      maxTotalMs: 90,
      pollIntervalMs: 20,
      settleConfirmMs: 0,
      now: () => capClock,
      sleepImpl: async (ms) => {
        capClock += ms
      },
    })
    assert.equal(resCapped.ok, false)
    assert.equal(resCapped.status, 'failed')
    assert.equal(resCapped.reasonCode, 'transcoding_or_check_disabled')

    // Aborts cleanly via AbortSignal
    const ac = new AbortController()
    const resAborted = await waitForUploadAndSubmitReady({
      async evalAllFrames() {
        ac.abort()
        return [{ frameId: 'f1', value: { buttonState: 'disabled', phaseText: '上传中', text: '' } }]
      },
    }, {
      signal: ac.signal,
      stallTimeoutMs: 500,
      maxTotalMs: 500,
      pollIntervalMs: 10,
      settleConfirmMs: 0,
      sleepImpl: async () => {},
    })
    assert.equal(resAborted.ok, false)
    assert.equal(resAborted.status, 'cancelled')
    assert.equal(resAborted.reasonCode, 'cancelled')

    // Detects main-frame CAPTCHA before button click -> needs_human_auth
    const resChallenge = await waitForUploadAndSubmitReady({
      async evalMain() {
        return { url: 'https://www.tiktok.com/verify', title: 'Security check', text: 'Verify you are human captcha' }
      },
      async evalAllFrames() {
        return [{ frameId: 'f1', value: { buttonState: 'enabled', button: { x: 1, y: 1, text: 'Post' } } }]
      },
    }, {
      stallTimeoutMs: 50,
      maxTotalMs: 50,
      settleConfirmMs: 0,
      sleepImpl: async () => {},
    })
    assert.equal(resChallenge.ok, false)
    assert.equal(resChallenge.status, 'needs_human_auth')
  })
})
