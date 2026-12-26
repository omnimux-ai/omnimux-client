import assert from 'node:assert/strict'
import test from 'node:test'

import * as orchestrator from './orchestrator.js'
import * as runtimeMod from './orchestrator-runtime.js'
import { SocialError } from '../errors.js'

test('orchestrator preserves exact 2-symbol public API and isRetryableTask reference identity', () => {
  assert.deepEqual(Object.keys(orchestrator).sort(), [
    'createPublishOrchestrator',
    'isRetryableTask',
  ])
  assert.equal(orchestrator.isRetryableTask, runtimeMod.isRetryableTask)
})

test('orchestrator-runtime pure helpers classify retryability, login validity, targets, summary, and submit errors', () => {
  assert.equal(runtimeMod.isRetryableTask({ status: 'failed' }), true)
  assert.equal(runtimeMod.isRetryableTask({ status: 'draft' }), true)
  assert.equal(runtimeMod.isRetryableTask({ status: 'uncertain' }), false)
  assert.equal(runtimeMod.isRetryableTask({ status: 'failed', ambiguousAfterSubmit: true }), false)
  assert.equal(runtimeMod.isRetryableTask({ status: 'submitting' }), false)

  assert.equal(runtimeMod.isAccountLoginConfirmedInvalid({ loginState: 'expired' }), true)
  assert.equal(runtimeMod.isAccountLoginConfirmedInvalid({ loginState: 'suspended' }), true)
  assert.equal(runtimeMod.isAccountLoginConfirmedInvalid({ loginState: 'needs_login', lastProbedAt: '2026-01-01' }), true)
  assert.equal(runtimeMod.isAccountLoginConfirmedInvalid({ loginState: 'needs_login' }), false)

  assert.equal(
    runtimeMod.buildTaskLabel({ title: 'Launch Video', platform: 'tiktok' }, { handle: '@studio' }),
    '@studio - Launch Video',
  )
  assert.equal(
    runtimeMod.buildTaskLabel({ platform: 'tiktok' }, { id: 't_1', accountId: 'acc_1' }),
    'tiktok acc_1',
  )

  const record = {
    tasks: [
      { id: 't1', status: 'awaiting_confirm' },
      { id: 't2', status: 'uncertain' },
      { id: 't3', status: 'published' },
      { id: 't4', status: 'saved_to_platform_draft' },
    ],
  }
  assert.deepEqual(runtimeMod.selectTargetTasks(record, 't2'), [{ id: 't2', status: 'uncertain' }])
  assert.throws(
    () => runtimeMod.selectTargetTasks(record, 'missing'),
    (err) => err instanceof SocialError && err.code === 'not-found',
  )

  assert.deepEqual(runtimeMod.getSummaryFromRecords([record]), {
    recordsTotal: 1,
    awaitingConfirm: 1,
    uncertain: 1,
    needsHumanAuth: 0,
    published: 1,
    savedToPlatformDraft: 1,
    scheduled: 0,
    pausedSchedule: 0,
    missed: 0,
  })

  const adapter = { studioUrl: 'https://studio.example.com' }
  const clickedErr = Object.assign(new Error('network reset'), { clickDispatched: true })
  assert.deepEqual(
    runtimeMod.classifySubmitError(clickedErr, adapter, {
      uncertainMessagePrefix: 'Publish state became uncertain after single-click submit',
      preserveSocialErrorCode: true,
    }),
    {
      ok: false,
      status: 'uncertain',
      reasonCode: 'post_submit_error',
      studioUrl: 'https://studio.example.com',
      ambiguousAfterSubmit: true,
      message: 'Publish state became uncertain after single-click submit: network reset',
    },
  )

  const socialErr = new SocialError('selector-missing', 'submit button missing')
  assert.equal(
    runtimeMod.classifySubmitError(socialErr, adapter, { preserveSocialErrorCode: true }).reasonCode,
    'selector-missing',
  )
  assert.equal(
    runtimeMod.classifySubmitError(socialErr, adapter, { preserveSocialErrorCode: false }).reasonCode,
    'submit-failed',
  )
})

test('createPublishRuntime owns cancellation controllers, serialized per-account queues, external windows, and timeout clamping', async () => {
  let timeoutSeconds = 30
  let shouldFailConfig = false
  let reusedCount = 0

  const runtime = runtimeMod.createPublishRuntime({
    accountsStore: { async list() { return [] } },
    driver: {
      async launchProfile() {
        reusedCount += 1
        return { reused: reusedCount === 1 }
      },
    },
    recordsStore: { async updateTask() { return { record: { id: 'r1' } } } },
    riskController: {},
    configStore: {
      async load() {
        if (shouldFailConfig) throw new Error('disk busy')
        return { publishUploadTimeoutSeconds: timeoutSeconds }
      },
    },
  })

  assert.equal(await runtime.resolveUploadTimeoutMs(), 120_000)
  timeoutSeconds = 5000
  assert.equal(await runtime.resolveUploadTimeoutMs(), 1_800_000)
  shouldFailConfig = true
  assert.equal(await runtime.resolveUploadTimeoutMs(), 600_000)

  const c1 = new AbortController()
  runtime.registerTaskController('task_1', c1)
  runtime.markTaskCancelled('task_1', { duringSubmit: true })
  assert.equal(runtime.isTaskCancelled('task_1'), true)
  assert.equal(runtime.wasCancelledDuringSubmit('task_1'), true)
  assert.equal(runtime.abortActiveTask('task_1'), true)
  assert.equal(c1.signal.aborted, true)
  runtime.clearTaskCancellation('task_1')
  assert.equal(runtime.isTaskCancelled('task_1'), false)
  assert.equal(runtime.wasCancelledDuringSubmit('task_1'), false)
  runtime.unregisterTaskController('task_1')

  assert.equal(await runtime.probeExternalWindowReuse({ taskId: 'tw_1', profile: { id: 'p1' }, headless: true }), true)
  assert.equal(runtime.consumeExternalWindow('tw_1'), true)
  assert.equal(runtime.consumeExternalWindow('tw_1'), false)

  const order = []
  const first = runtime.enqueueAccountJob('acc_1', async () => {
    order.push('first-start')
    throw new Error('transient boom')
  })
  const second = runtime.enqueueAccountJob('acc_1', async () => {
    order.push('second-ran')
    return 'ok'
  })
  await assert.rejects(first, /transient boom/)
  assert.equal(await second, 'ok')
  assert.deepEqual(order, ['first-start', 'second-ran'])

  const c2 = new AbortController()
  runtime.registerTaskController('task_2', c2)
  await runtime.dispose()
  assert.equal(c2.signal.aborted, true)
  assert.equal(await runtime.enqueueAccountJob('acc_1', async () => 'ignored'), null)
})
