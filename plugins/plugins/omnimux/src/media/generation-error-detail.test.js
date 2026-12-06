import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { normalizePricingPayload } from '../catalog/cloud/snapshot.js'
import { OmnimuxError, unwrapAdapterError } from './errors.js'
import { executeOmnimuxMedia } from './execute.js'
import {
  attachGenerationErrorDetail,
  buildHubGenerationErrorDetail,
  parseUpstreamStructuredError,
} from './generation-error-detail.js'

const BASE_ENV = { OMNIMUX_API_KEY: 'sk-fixture-test' }

function withTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-err-detail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 }))
  return dir
}

test('parseUpstreamStructuredError normalizes snake_case and camelCase envelopes without leaking ADAPTER_FAILED', () => {
  const rawJson = JSON.stringify({
    error: {
      code: 'operation_incompatible',
      message: 'unsupported mode',
      details: {
        model_id: 'seedance-2-5',
        channel_group: 'seedance-2-5-480p',
        group_label: '经济版 480p',
        operation_id: 'first_frame',
        supported_operations: ['text_to_video', { id: 'first_last_frame', label: '首尾帧', label_en: 'First-last frame' }],
        suggested_groups: [
          {
            id: 'seedance-2-5-720p',
            label: '标准版 720p',
            wire_group: 'seedance-2-5-720p',
            pricing: {
              billing_mode: 'per_second',
              unit_price_usd: 0.098,
              group_ratio: 1,
              points_estimate: 4.9,
            },
          },
        ],
        pricing: {
          billing_mode: 'per_second',
          points_estimate: 2.4,
          group_ratio: 0.5,
        },
      },
    },
  })

  const parsed = parseUpstreamStructuredError(rawJson)
  assert.ok(parsed)
  assert.equal(parsed.code, 'operation_incompatible')
  assert.equal(parsed.model, 'seedance-2-5')
  assert.equal(parsed.group, 'seedance-2-5-480p')
  assert.equal(parsed.groupLabel, '经济版 480p')
  assert.equal(parsed.operation, 'first_frame')
  assert.equal(parsed.operationLabel, '首帧')
  assert.deepEqual(parsed.supportedOperations, [
    { id: 'text_to_video', label: '文生视频' },
    { id: 'first_last_frame', label: '首尾帧', labelEn: 'First-last frame' },
  ])
  assert.deepEqual(parsed.suggestedGroups, [
    {
      id: 'seedance-2-5-720p',
      label: '标准版 720p',
      wireGroup: 'seedance-2-5-720p',
      pricing: {
        billingMode: 'per_second',
        unitPriceUsd: 0.098,
        groupRatio: 1,
        pointsEstimate: 4.9,
      },
    },
  ])
  assert.deepEqual(parsed.pricing, {
    billingMode: 'per_second',
    pointsEstimate: 2.4,
    groupRatio: 0.5,
  })

  const tiered = parseUpstreamStructuredError({
    error: {
      code: 'operation_incompatible',
      details: {
        model: 'seedance-2-0',
        group: 'seedance-2-0-tiered',
        pricing: {
          quote_kind: 'tiered',
          quote_unit: 'second',
          points_estimate: null,
          points_range: { min: 2.4, max: 4.9 },
          unit_price_range_usd: { min: 0.048, max: 0.098 },
          points_note: '按档位计价',
        },
      },
    },
  })
  assert.deepEqual(tiered?.pricing, {
    pointsEstimate: null,
    quoteKind: 'tiered',
    quoteUnit: 'second',
    pointsRange: { min: 2.4, max: 4.9 },
    unitPriceRangeUsd: { min: 0.048, max: 0.098 },
    pointsNote: '按档位计价',
  })

  const wrapperErr = Object.assign(new Error('Adapter failed'), {
    code: 'ADAPTER_FAILED',
    model: 'internal-wrapper-id',
  })
  assert.equal(parseUpstreamStructuredError(wrapperErr), undefined)
  assert.equal(parseUpstreamStructuredError({ code: 'ADAPTER_FAILED', message: 'bare' }), undefined)
})

test('unwrapAdapterError keeps structured details on CHANNEL_UNAVAILABLE and ADAPTER_FAILED without leaking wrapper code', () => {
  const upstreamCause = Object.assign(new Error('分组 auto 下模型 gpt-image-2.5 无可用渠道'), {
    details: {
      model: 'gpt-image-2.5',
      group: 'standard',
      operation: 'text_to_image',
      suggested_groups: [{ id: 'economy', label: '经济版', pricing: { points_estimate: 0.01 } }],
    },
  })
  const parsedDetails = parseUpstreamStructuredError(upstreamCause)
  assert.ok(parsedDetails)
  const channelWrapped = unwrapAdapterError({
    code: 'ADAPTER_FAILED',
    message: 'Adapter failed',
    cause: Object.assign(new Error('分组 auto 下模型 gpt-image-2.5 无可用渠道'), { details: parsedDetails }),
  })
  assert.ok(channelWrapped instanceof OmnimuxError)
  assert.equal(channelWrapped.code, 'CHANNEL_UNAVAILABLE')
  assert.equal(channelWrapped.details?.model, 'gpt-image-2.5')
  assert.equal(channelWrapped.details?.suggestedGroups?.[0]?.id, 'economy')
  assert.doesNotMatch(JSON.stringify(channelWrapped), /ADAPTER_FAILED/)

  const genericWrapped = unwrapAdapterError({
    code: 'ADAPTER_FAILED',
    message: 'Adapter failed',
    cause: {
      code: 'ADAPTER_FAILED',
      details: { model: 'seedream-5-0-pro', group: 'standard', operation: 'text_to_image' },
    },
  })
  assert.ok(genericWrapped instanceof OmnimuxError)
  assert.equal(genericWrapped.code, 'ADAPTER_FAILED')
  assert.equal(genericWrapped.details?.model, 'seedream-5-0-pro')
  assert.equal(genericWrapped.details?.code, undefined)
})

test('executeOmnimuxMedia enriches unknown-group, SubmitGuard parameter rejection, and upstream HTTP 4xx structured error', async (t) => {
  const dir = withTempDir(t)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    setCurrentSnapshotResolver(null)
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  })

  const { snapshot } = normalizePricingPayload({
    data: [{
      model_name: 'gpt-image-2.5',
      enable_groups: ['default', 'gpt-image-2.5-economy'],
      group_order: ['default', 'gpt-image-2.5-economy'],
      default_group: '',
    }],
  })
  setCurrentSnapshotResolver(() => ({ snapshot }))

  // 1. lineSelectionRequired -> unknown-group with all enabled groups + real pricing
  await assert.rejects(
    () => executeOmnimuxMedia('image', {
      prompt: 'a studio lamp',
      dest: join(dir, 'no-group.png'),
      model: 'gpt-image-2.5',
      operation: 'text_to_image',
      env: BASE_ENV,
    }),
    (err) => {
      assert.equal(err.code, 'unknown-group')
      assert.equal(err.details?.model, 'gpt-image-2.5')
      assert.equal(err.details?.operation, 'text_to_image')
      assert.ok(Array.isArray(err.details?.suggestedGroups))
      assert.ok(err.details.suggestedGroups.length >= 2)
      assert.ok(err.details.suggestedGroups.some((g) => g.id === 'economy' && g.pricing))
      return true
    },
  )

  // 2. SubmitGuard rejection (standard gpt-image-2.5 rejects resolution=4K) keeps guardCode + enriches suggestedGroups
  await assert.rejects(
    () => executeOmnimuxMedia('image', {
      prompt: 'a studio lamp',
      dest: join(dir, 'guard-reject.png'),
      model: 'gpt-image-2.5',
      group: 'standard',
      operation: 'text_to_image',
      resolution: '4K',
      n: 1,
      env: BASE_ENV,
    }),
    (err) => {
      assert.equal(err.code, 'omnimux-invalid-request')
      assert.ok(err.details?.guardCode)
      assert.equal(err.details?.model, 'gpt-image-2.5')
      assert.equal(err.details?.group, 'standard')
      assert.equal(err.details?.groupLabel, '标准版')
      assert.equal(err.details?.operation, 'text_to_image')
      assert.ok(err.details?.supportedOperations?.some((op) => op.id === 'text_to_image'))
      assert.ok(err.details?.suggestedGroups?.some((g) => g.id === 'economy'))
      return true
    },
  )

  // 3. Companion upstream gateway HTTP 4xx structured error passes through runtime
  await assert.rejects(
    () => executeOmnimuxMedia('image', {
      prompt: 'a studio lamp',
      dest: join(dir, 'upstream-4xx.png'),
      model: 'gpt-image-2.5',
      group: 'standard',
      operation: 'text_to_image',
      resolution: '1K',
      n: 1,
      env: BASE_ENV,
      fetcher: async () => new Response(JSON.stringify({
        error: {
          code: 'upstream_group_rejected',
          message: 'standard line temporarily overloaded',
          details: {
            model: 'gpt-image-2.5',
            group: 'standard',
            operation: 'text_to_image',
            supported_operations: ['text_to_image', 'multi_reference'],
            suggested_groups: [{
              id: 'economy',
              label: '经济版',
              pricing: { billing_mode: 'per_task', points_estimate: 0.01 },
            }],
          },
        },
      }), { status: 422, headers: { 'content-type': 'application/json' } }),
    }),
    (err) => {
      assert.equal(err.code, 'upstream_group_rejected')
      assert.match(err.message, /standard line temporarily overloaded/)
      assert.equal(err.details?.model, 'gpt-image-2.5')
      assert.equal(err.details?.group, 'standard')
      assert.equal(err.details?.suggestedGroups?.[0]?.id, 'economy')
      assert.equal(err.details?.suggestedGroups?.[0]?.pricing?.pointsEstimate, 0.01)
      return true
    },
  )
})

test('buildHubGenerationErrorDetail filters alternative groups by operation compatibility', () => {
  const detail = buildHubGenerationErrorDetail({
    code: 'operation-not-allowed',
    modelId: 'seedance-2-5',
    group: 'seedance-2-5-480p',
    operation: 'first_frame',
    contractModel: {
      id: 'seedance-2-5',
      effectiveVideoOperations: {
        'seedance-2-5-480p': [{ id: 'text_to_video', listed: true, label: '文生视频' }],
        'seedance-2-5-720p': [
          { id: 'text_to_video', listed: true, label: '文生视频' },
          { id: 'first_frame', listed: true, label: '首帧' },
        ],
        'seedance-2-5-disabled': [{ id: 'first_frame', listed: true, label: '首帧' }],
      },
    },
    channelGroups: [
      {
        id: 'seedance-2-5-480p',
        wireGroup: 'seedance-2-5-480p',
        label: '经济版 480p',
        enabled: true,
        pricing: { billingMode: 'per_second', pointsEstimate: 2.4 },
      },
      {
        id: 'seedance-2-5-720p',
        wireGroup: 'seedance-2-5-720p',
        label: '标准版 720p',
        enabled: true,
        pricing: { billingMode: 'per_second', pointsEstimate: 4.9 },
      },
      {
        id: 'seedance-2-5-disabled',
        wireGroup: 'seedance-2-5-disabled',
        label: '下线线路',
        enabled: false,
        pricing: { billingMode: 'per_second', pointsEstimate: 1.0 },
      },
    ],
  })

  assert.ok(detail)
  assert.equal(detail.model, 'seedance-2-5')
  assert.equal(detail.group, 'seedance-2-5-480p')
  assert.equal(detail.groupLabel, '经济版 480p')
  assert.equal(detail.operation, 'first_frame')
  assert.equal(detail.operationLabel, '首帧')
  assert.deepEqual(detail.supportedOperations, [{ id: 'text_to_video', label: '文生视频' }])
  assert.deepEqual(detail.suggestedGroups?.map((g) => g.id), ['seedance-2-5-720p'])
  assert.equal(detail.suggestedGroups?.[0]?.pricing?.pointsEstimate, 4.9)

  const err = attachGenerationErrorDetail(new OmnimuxError('test', 'msg', { details: { field: 'x' } }), detail)
  assert.equal(err.details.field, 'x')
  assert.equal(err.details.model, 'seedance-2-5')
})

test('executeOmnimuxMedia enriches route unknown-group, line_capability_changed, and poll failures for direct callers', async (t) => {
  const dir = withTempDir(t)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    setCurrentSnapshotResolver(null)
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  })

  const effectiveVideoOp = {
    id: 'text_to_video',
    modeKind: 'text_to_video',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [{ slot: 'prompt', type: 'text', required: true }],
    parameters: [
      { name: 'duration', type: 'integer', fixed: 5, default: 5 },
      { name: 'aspect_ratio', type: 'enum', enum: ['16:9'], default: '16:9' },
    ],
    output: { type: 'video', formats: ['mp4'] },
  }
  const firstFrameOp = {
    id: 'first_frame',
    modeKind: 'first_frame',
    gateway_protocol: 'openai_video',
    executable: true,
    inputs: [
      { slot: 'prompt', type: 'text', required: true },
      { slot: 'first_frame', type: 'image', role: 'first_frame', required: true, min: 1, max: 1 },
    ],
    parameters: [
      { name: 'duration', type: 'integer', fixed: 5, default: 5 },
      { name: 'aspect_ratio', type: 'enum', enum: ['adaptive'], default: 'adaptive' },
    ],
    output: { type: 'video', formats: ['mp4'] },
  }
  const { snapshot: effectiveSnapshot } = normalizePricingPayload({
    data: [{
      model_name: 'atlas-fixture-71',
      display_name: 'Atlas Fixture',
      billing_mode: 'per_second',
      model_price: 0.5,
      enable_groups: ['atlas-480p', 'atlas-720p'],
      group_order: ['atlas-480p', 'atlas-720p'],
      default_group: 'atlas-480p',
      contract: {
        family: 'video',
        schemaVersion: '2.0',
        contractVersion: 'fixture-v1',
        gateway_protocol: 'openai_video',
        operations: [effectiveVideoOp, firstFrameOp],
      },
      effective_video: {
        version: 'fixture-effective-v1',
        groups: {
          'atlas-480p': [effectiveVideoOp],
          'atlas-720p': [
            effectiveVideoOp,
            firstFrameOp,
          ],
        },
      },
    }],
    usable_group: {
      'atlas-480p': '经济版 480p',
      'atlas-720p': '标准版 720p',
    },
    group_ratio: {
      'atlas-480p': 1,
      'atlas-720p': 2,
    },
  })
  setCurrentSnapshotResolver(() => ({ snapshot: effectiveSnapshot }))

  // 1a. effectiveVideo model with omitted group (route.js early unknown-group)
  await assert.rejects(
    () => executeOmnimuxMedia('video', {
      model: 'atlas-fixture-71',
      prompt: 'waves on a rocky shore',
      operation: 'text_to_video',
      dest: join(dir, 'effective-missing-group.mp4'),
      env: BASE_ENV,
    }),
    (err) => {
      assert.equal(err.code, 'unknown-group')
      assert.equal(err.details?.model, 'atlas-fixture-71')
      assert.equal(err.details?.operation, 'text_to_video')
      assert.equal(err.details?.supportedOperations, undefined)
      assert.deepEqual(
        err.details?.suggestedGroups?.map((g) => g.id),
        ['atlas-480p', 'atlas-720p'],
      )
      assert.ok(err.details?.suggestedGroups?.every((g) =>
        g.pricing && g.supportedOperations?.some((op) => op.id === 'text_to_video')))
      return true
    },
  )

  // 1b. explicit unknown/excluded group yielding empty channel plan filters suggestedGroups by operation
  await assert.rejects(
    () => executeOmnimuxMedia('video', {
      model: 'atlas-fixture-71',
      group: 'nonexistent-line',
      prompt: 'waves on a rocky shore',
      operation: 'first_frame',
      dest: join(dir, 'unknown-line.mp4'),
      env: BASE_ENV,
    }),
    (err) => {
      assert.equal(err.code, 'unknown-group')
      assert.equal(err.details?.model, 'atlas-fixture-71')
      assert.equal(err.details?.group, 'nonexistent-line')
      assert.equal(err.details?.supportedOperations, undefined)
      assert.deepEqual(err.details?.suggestedGroups?.map((g) => g.id), ['atlas-720p'])
      assert.ok(err.details?.suggestedGroups?.[0]?.pricing)
      assert.ok(err.details?.suggestedGroups?.[0]?.supportedOperations?.some((op) => op.id === 'first_frame'))
      return true
    },
  )

  // 2. assertEffectiveVideoRouteCurrent mismatch during submission enriches line_capability_changed
  let snapshotReadCount = 0
  setCurrentSnapshotResolver(() => {
    snapshotReadCount += 1
    return {
      accountViewKey: snapshotReadCount === 1 ? 'acc-1' : 'acc-2',
      resolveGenerationKey: async () => 'sk-acc',
      snapshot: effectiveSnapshot,
    }
  })
  await assert.rejects(
    () => executeOmnimuxMedia('video', {
      model: 'atlas-fixture-71',
      group: 'atlas-480p',
      operation: 'text_to_video',
      prompt: 'sunset cliffs',
      duration: 5,
      aspectRatio: '16:9',
      dest: join(dir, 'changed-line.mp4'),
      env: BASE_ENV,
    }),
    (err) => {
      assert.equal(err.code, 'unknown-group')
      assert.equal(err.details?.code, 'line_capability_changed')
      assert.equal(err.details?.model, 'atlas-fixture-71')
      assert.equal(err.details?.group, 'atlas-480p')
      assert.equal(err.details?.operation, 'text_to_video')
      assert.ok(err.details?.supportedOperations?.some((op) => op.id === 'text_to_video'))
      assert.ok(err.details?.suggestedGroups?.some((g) => g.id === 'atlas-720p' && g.pricing))
      return true
    },
  )

  // 3. collectMediaTask polling error enriches catalog suggestedGroups even without upstream details
  const { snapshot: imgSnapshot } = normalizePricingPayload({
    data: [{
      model_name: 'gpt-image-2.5',
      enable_groups: ['default', 'gpt-image-2.5-economy'],
      group_order: ['default', 'gpt-image-2.5-economy'],
      default_group: 'default',
    }],
  })
  setCurrentSnapshotResolver(() => ({ snapshot: imgSnapshot }))
  await assert.rejects(
    () => executeOmnimuxMedia('image', {
      taskId: 'task_poll_fail_fixture',
      model: 'gpt-image-2.5',
      group: 'standard',
      operation: 'text_to_image',
      dest: join(dir, 'poll-fail.png'),
      env: BASE_ENV,
      fetcher: async () => new Response(JSON.stringify({
        error: { code: 'upstream_poll_failed', message: 'poll backend unavailable' },
      }), { status: 422, headers: { 'content-type': 'application/json' } }),
    }),
    (err) => {
      assert.equal(err.details?.model, 'gpt-image-2.5')
      assert.equal(err.details?.group, 'standard')
      assert.equal(err.details?.operation, 'text_to_image')
      assert.ok(err.details?.suggestedGroups?.some((g) => g.id === 'economy' && g.pricing))
      return true
    },
  )
})

test('ADAPTER_FAILED wrapper code and raw transport keys never leak into err.details', async (t) => {
  const dir = withTempDir(t)
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    setCurrentSnapshotResolver(null)
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  })

  // 1. unwrapAdapterError strips wrapper code and raw HTTP transport keys from cause.details
  const unwrapped = unwrapAdapterError({
    code: 'ADAPTER_FAILED',
    message: 'Adapter failed',
    cause: {
      code: 'ADAPTER_FAILED',
      details: {
        code: 'ADAPTER_FAILED',
        model: 'gpt-image-2.5',
        group: 'standard',
        operation: 'text_to_image',
        body: 'raw html body',
      },
    },
  })
  assert.ok(unwrapped instanceof OmnimuxError)
  assert.equal(unwrapped.code, 'ADAPTER_FAILED')
  assert.equal(unwrapped.details?.code, undefined)
  assert.equal(unwrapped.details?.body, undefined)
  assert.equal(unwrapped.details?.model, 'gpt-image-2.5')

  // 2. attachGenerationErrorDetail preserves guard metadata while stripping wrapper code and raw keys
  const merged = attachGenerationErrorDetail(
    new OmnimuxError('ADAPTER_FAILED', 'Adapter failed', {
      details: {
        code: 'ADAPTER_FAILED',
        guardCode: 'parameter_unsupported',
        field: 'resolution',
        body: 'secret-raw-body',
        rawSecret: 'drop-me',
      },
    }),
    buildHubGenerationErrorDetail({ code: 'ADAPTER_FAILED', modelId: 'gpt-image-2.5', group: 'standard' }),
  )
  assert.equal(merged.details?.code, undefined)
  assert.equal(merged.details?.guardCode, 'parameter_unsupported')
  assert.equal(merged.details?.field, 'resolution')
  assert.equal('body' in (merged.details ?? {}), false)
  assert.equal('rawSecret' in (merged.details ?? {}), false)

  // 3. executeOmnimuxMedia HTTP 500 ADAPTER_FAILED keeps ADAPTER_FAILED on err.code without leaking into err.details.code
  const { snapshot } = normalizePricingPayload({
    data: [{
      model_name: 'gpt-image-2.5',
      enable_groups: ['default', 'gpt-image-2.5-economy'],
      group_order: ['default', 'gpt-image-2.5-economy'],
      default_group: 'default',
    }],
  })
  setCurrentSnapshotResolver(() => ({ snapshot }))
  await assert.rejects(
    () => executeOmnimuxMedia('image', {
      prompt: 'a studio lamp',
      dest: join(dir, 'http-500.png'),
      model: 'gpt-image-2.5',
      group: 'standard',
      operation: 'text_to_image',
      resolution: '1K',
      n: 1,
      env: BASE_ENV,
      fetcher: async () => new Response('upstream internal failure', { status: 500 }),
    }),
    (err) => {
      assert.equal(err.code, 'ADAPTER_FAILED')
      assert.equal(err.details?.code, undefined)
      assert.equal(err.details?.model, 'gpt-image-2.5')
      assert.equal(err.details?.group, 'standard')
      assert.ok(err.details?.suggestedGroups?.some((g) => g.id === 'economy' && g.pricing))
      return true
    },
  )
})
