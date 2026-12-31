import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bucketNodeCount, FUNNEL_EVENT_NAMES, parseFunnelEvent } from './funnel-events.js'

test('parses all four funnel event types and strips adversarial PII fields', () => {
  assert.deepEqual(FUNNEL_EVENT_NAMES, [
    'funnel-social-publish',
    'funnel-social-resolution',
    'funnel-clip-export',
    'funnel-workflow-run',
    'funnel-bot-task',
  ])

  const social = parseFunnelEvent({
    event: 'funnel-social-publish',
    platform: 'TikTok',
    publishAction: 'platform_draft',
    status: 'saved_to_platform_draft',
    trigger: 'schedule',
    reasonCode: 'ok_saved',
    durationMs: 4230.6,
    caption: 'secret caption',
    title: 'secret title',
    accountId: 'acc_private_1',
    handle: '@creator',
    mediaPath: '/var/example/video.mp4',
    message: 'error echoing input',
    url: 'https://example.com/private',
  })
  assert.deepEqual(social, {
    name: 'funnel-social-publish',
    data: {
      platform: 'tiktok',
      publishAction: 'platform_draft',
      status: 'saved_to_platform_draft',
      trigger: 'schedule',
      reasonCode: 'ok_saved',
      durationMs: 4231,
    },
  })

  const clip = parseFunnelEvent({
    event: 'funnel-clip-export',
    mode: 'recipe_batch',
    status: 'partial',
    itemCount: 5,
    succeededCount: 4,
    failedCount: 1,
    durationMs: 12000,
    errorCode: 'batch-item-failed',
    projectName: 'Secret campaign',
    outputPath: '/tmp/out.mp4',
  })
  assert.deepEqual(clip, {
    name: 'funnel-clip-export',
    data: {
      mode: 'recipe_batch',
      status: 'partial',
      itemCount: 5,
      succeededCount: 4,
      failedCount: 1,
      durationMs: 12000,
      errorCode: 'batch-item-failed',
    },
  })

  const workflow = parseFunnelEvent({
    event: 'funnel-workflow-run',
    status: 'completed',
    nodeCount: 18,
    trigger: 'agent',
    durationMs: 950,
    workspaceId: 'ws_secret',
    prompt: 'generate ad',
  })
  assert.deepEqual(workflow, {
    name: 'funnel-workflow-run',
    data: {
      status: 'completed',
      nodeCountBucket: '6-20',
      trigger: 'agent',
      durationMs: 950,
    },
  })

  const bot = parseFunnelEvent({
    event: 'funnel-bot-task',
    status: 'failed',
    kind: 'task',
    durationMs: 8000,
    errorCode: 'turn/aborted',
    summary: 'private summary',
    botId: 'bot_123',
  })
  assert.deepEqual(bot, {
    name: 'funnel-bot-task',
    data: {
      status: 'failed',
      kind: 'task',
      durationMs: 8000,
      errorCode: 'turn/aborted',
    },
  })
})

test('drops malformed machine codes, unknown statuses, and non-objects', () => {
  assert.equal(parseFunnelEvent(null), undefined)
  assert.equal(parseFunnelEvent([]), undefined)
  assert.equal(parseFunnelEvent({ event: 'unknown', status: 'done' }), undefined)
  assert.equal(parseFunnelEvent({ event: 'funnel-social-publish', status: 'not_real' }), undefined)
  assert.equal(parseFunnelEvent({ event: 'funnel-clip-export', mode: 'single', status: 'queued' }), undefined)
  assert.equal(parseFunnelEvent({ event: 'funnel-workflow-run', status: 'running' }), undefined)
  assert.equal(parseFunnelEvent({ event: 'funnel-bot-task', status: 'queued' }), undefined)

  const sanitized = parseFunnelEvent({
    event: 'funnel-social-publish',
    platform: 'mystery-network',
    status: 'failed',
    reasonCode: 'Database error at /private/path token=xyz',
    durationMs: -50,
  })
  assert.deepEqual(sanitized, {
    name: 'funnel-social-publish',
    data: {
      platform: 'other',
      publishAction: 'publish',
      status: 'failed',
      trigger: 'unknown',
    },
  })
  const resolution = parseFunnelEvent({
    event: 'funnel-social-resolution',
    platform: 'tiktok',
    publishAction: 'publish',
    resolution: 'confirmed_published',
    trigger: 'manual',
    reason: 'PRIVATE HUMAN NOTE',
  })
  assert.deepEqual(resolution, {
    name: 'funnel-social-resolution',
    data: {
      platform: 'tiktok',
      publishAction: 'publish',
      resolution: 'confirmed_published',
      trigger: 'manual',
    },
  })

  assert.equal(parseFunnelEvent({ event: 'funnel-social-resolution', resolution: 'bogus' }), undefined)
})

test('bucketNodeCount maps raw node counts into coarse privacy buckets', () => {
  assert.equal(bucketNodeCount(0), '0')
  assert.equal(bucketNodeCount(1), '1-5')
  assert.equal(bucketNodeCount(5), '1-5')
  assert.equal(bucketNodeCount(6), '6-20')
  assert.equal(bucketNodeCount(21), '21-50')
  assert.equal(bucketNodeCount(88), '51-100')
  assert.equal(bucketNodeCount(200), '101+')
})
