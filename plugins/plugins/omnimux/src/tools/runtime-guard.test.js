import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { createInteractiveConfirmCoordinator } from './interactive-confirm.js'
import {
  SECRET_PATH_DENIED_CODE,
  createRuntimeSecurityGuard,
  evaluateCatalogMediaCost,
  mountRuntimeSecurityGuard,
} from './runtime-guard.js'
import { USD_TO_POINTS_RATE } from '../catalog/pricing-calculator.js'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'

const HOME = '/home/tester'
const DSH_HOME = '/home/tester/.dsh'

function createGuard(extra = {}) {
  return createRuntimeSecurityGuard({
    homeDir: HOME,
    dshHomeDir: DSH_HOME,
    costThresholdPoints: 50,
    batchThreshold: 4,
    ...extra,
  })
}

async function runServiceAskContract({ guard, exec, approval }) {
  const decision = await guard.evaluatePreExecute(exec)
  if (!decision) return { kind: 'allow' }
  if (decision.kind !== 'ask') return decision
  if (!approval || !exec?.agent) {
    return {
      kind: 'deny',
      reason: decision.reason ?? `tool "${exec.name}" requires approval (unavailable)`,
      info: { code: 'APPROVAL_UNAVAILABLE' },
    }
  }
  const outcome = await approval.request({
    agent: exec.agent,
    toolName: exec.name,
    callId: exec.callId,
    reason: decision.reason,
    displayReason: decision.displayReason,
    signal: exec.signal,
  })
  switch (outcome) {
    case 'allowed-once': return { kind: 'allow' }
    case 'rejected': return { kind: 'deny', info: { code: 'APPROVAL_REJECTED' } }
    case 'cancelled': return { kind: 'deny', info: { code: 'APPROVAL_CANCELLED' } }
    case 'unavailable': return { kind: 'deny', info: { code: 'APPROVAL_UNAVAILABLE' } }
    default: return { kind: 'deny', info: { code: 'APPROVAL_UNAVAILABLE' } }
  }
}

test('Rule 1 hard-denies direct, expanded, traversed, obfuscated, and shell credential access without prose false positives', async () => {
  const guard = createGuard()
  const blockedCases = [
    { name: 'read', arguments: { path: `${HOME}/.ssh/id_rsa` } },
    { name: 'read', arguments: { path: `${HOME}/.ssh/id_ed25519_sk` } },
    { name: 'read', arguments: { path: '~/.aws/credentials' } },
    { name: 'read', arguments: { path: '$HOME/.gnupg/secring.gpg' } },
    { name: 'read', arguments: { path: `${DSH_HOME}/tokens.json` } },
    { name: 'read', arguments: { path: '$DSH_HOME/credentials/prod.json' } },
    { name: 'read', arguments: { path: '%DSH_HOME%/cookies.json' } },
    { name: 'read', arguments: { path: '$env:HOME/.ssh/config' } },
    { name: 'read', arguments: { path: `${HOME}/repo/sub/../../.ssh/config` } },
    { name: 'read', arguments: { cwd: `${HOME}/repo`, path: '../.env' } },
    { name: 'write', arguments: { file_path: `${HOME}/app/.env.local` } },
    { name: 'read', arguments: { path: `${HOME}/keys/AuthKey_ABC123.p8` } },
    { name: 'read', arguments: { path: `${HOME}/keys/release.keystore` } },
    { name: 'read', arguments: { path: 'Library/Keychains/login.keychain-db' } },
    { name: 'glob', arguments: { pattern: '**/*.pem' } },
    { name: 'glob', arguments: { pattern: '**/*.env' } },
    { name: 'omnimux_image_submit', arguments: { dest: `${HOME}/.ssh/out.png`, prompt: 'sunset' } },
    { name: 'omnimux_image_submit', arguments: { dest: '/tmp/ok.png', references: [{ type: 'image', pathOrUrl: `${HOME}/.ssh/id_rsa` }] } },
    { name: 'omnimux_video_submit', arguments: { dest: '/tmp/ok.mp4', audioTrack: { type: 'audio', pathOrUrl: `${DSH_HOME}/tokens.json` } } },
    { name: 'social_publish_manage', arguments: { action: 'stage_media', mediaPaths: [`${HOME}/.aws/credentials`] } },
    { name: 'social_publish_manage', arguments: { action: 'stage_media', coverPath: `${HOME}/app/.env` } },
    { name: 'bash', arguments: { command: 'cat ~/.ssh/id_ed25519' } },
    { name: 'bash', arguments: { command: 'printenv' } },
    { name: 'bash', arguments: { command: 'echo ok\nprintenv' } },
    { name: 'bash', arguments: { command: '/usr/bin/printenv' } },
    { name: 'bash', arguments: { command: '/usr/bin/env' } },
    { name: 'bash', arguments: { command: 'env -0' } },
    { name: 'bash', arguments: { command: 'env && echo hi' } },
    { name: 'bash', arguments: { command: 'sh -c "printenv"' } },
    { name: 'bash', arguments: { command: 'command printenv' } },
    { name: 'bash', arguments: { command: 'FOO=1 env' } },
    { name: 'bash', arguments: { command: 'env | grep TOKEN' } },
    { name: 'bash', arguments: { command: 'op read op://vault/item/key' } },
    { name: 'bash', arguments: { command: 'op --account work read op://v/i/k' } },
    { name: 'bash', arguments: { command: 'security find-generic-password -s foo' } },
    { name: 'bash', arguments: { command: 'security -v find-generic-password -s foo' } },
    { name: 'bash', arguments: { command: 'cat "$(echo .env)"' } },
    { name: 'bash', arguments: { command: 'cat .e""nv' } },
    { name: 'bash', arguments: { command: 'cat .e"n"v' } },
    { name: 'bash', arguments: { command: "cat ~/.s's'h/config" } },
    { name: 'bash', arguments: { command: 'sudo printenv' } },
    { name: 'bash', arguments: { command: 'sudo env' } },
    { name: 'bash', arguments: { command: 'type C:\\Users\\alice\\.ssh\\id_rsa' } },
    { name: 'bash', arguments: { command: 'type C:\\Users\\alice\\.env' } },
    { name: 'read_file', arguments: { Path: '~/.ssh/id_rsa' } },
    { name: 'write_file', arguments: { Path: '~/.ssh/authorized_keys', Content: 'x' } },
    { name: 'view_file', arguments: { AbsolutePath: '~/.ssh/id_rsa' } },
    { name: 'read', arguments: { file: '~/.ssh/id_rsa' } },
  ]

  for (const exec of blockedCases) {
    const decision = await guard.evaluatePreExecute(exec)
    assert.ok(decision, `expected deny for ${JSON.stringify(exec)}`)
    assert.equal(decision.kind, 'deny', `expected deny kind for ${JSON.stringify(exec)}`)
    assert.equal(decision.info?.code, SECRET_PATH_DENIED_CODE)
    assert.equal(decision.info?.retryable, false)
    assert.ok(typeof decision.info?.remediation === 'string' && decision.info.remediation.length > 0)
  }

  // Separated homeDir vs dshHomeDir and non-path prose/code must pass cleanly.
  const allowedCases = [
    { name: 'read', arguments: { path: `${HOME}/tokens.json` } },
    { name: 'read', arguments: { path: `${HOME}/secrets/notes.md` } },
    { name: 'read', arguments: { path: `${HOME}/repo/.env.example` } },
    { name: 'read', arguments: { path: `${HOME}/repo/src/keychain/types.ts` } },
    { name: 'read', arguments: { path: `${DSH_HOME}/plugins/omnimux/../omnimux/README.md` } },
    { name: 'write', arguments: { path: `${HOME}/repo/.gitignore`, content: '.env' } },
    { name: 'write', arguments: { path: '/tmp/doc.md', content: 'Do not read ~/.ssh/id_rsa' } },
    { name: 'edit', arguments: { path: '/tmp/a.js', old_string: '.env', new_string: '.env.example' } },
    { name: 'bash', arguments: { command: 'ls -la src/' } },
    { name: 'bash', arguments: { command: 'ls src/', toolSummary: 'Check .env templates' } },
    { name: 'bash', arguments: { command: 'env -i node app.js' } },
    { name: 'omnimux_image_submit', arguments: { dest: join('/tmp', 'render.png'), prompt: 'explain how .env files work' } },
  ]

  for (const exec of allowedCases) {
    const decision = await guard.evaluatePreExecute(exec)
    assert.equal(decision, null, `expected allow for ${JSON.stringify(exec)}`)
  }
})

test('Rule 2 asks approval for live publish, exempts implemented omnimux_publish_create dry_run, and keeps social_publish_manage unexempted', async () => {
  const guard = createGuard()
  const askCreate = await guard.evaluatePreExecute({
    name: 'omnimux_publish_create',
    arguments: { provider: 'tiktok_direct', account_ids: ['101', '102'], content: 'hello' },
  })
  assert.equal(askCreate?.kind, 'ask')
  assert.equal(typeof askCreate.displayReason?.en, 'string')
  assert.equal(typeof askCreate.displayReason?.zh, 'string')
  assert.match(askCreate.reason, /tiktok_direct/)

  assert.equal(await guard.evaluatePreExecute({
    name: 'omnimux_publish_create',
    arguments: { provider: 'tiktok_direct', account_ids: ['101'], dry_run: true },
  }), null)

  for (const action of ['confirm_publish', 'publish_now', 'schedule_publish', 'reschedule']) {
    const askSocial = await guard.evaluatePreExecute({
      name: 'social_publish_manage',
      arguments: { action, platform: 'youtube', accountIds: ['a1'], dry_run: true },
    })
    assert.equal(askSocial?.kind, 'ask', `expected ask for social_publish_manage ${action}`)
    assert.equal(typeof askSocial.displayReason?.en, 'string')
    assert.equal(typeof askSocial.displayReason?.zh, 'string')
  }

  for (const action of ['list', 'get', 'create_draft', 'preflight', 'cancel_task']) {
    assert.equal(await guard.evaluatePreExecute({
      name: 'social_publish_manage',
      arguments: { action, platform: 'youtube' },
    }), null)
  }
})

test('Rule 3 asks approval for batch, non-finite, high-cost, and unknown-cost media submits and unwraps catalog views cleanly', async () => {
  const rawSnapshot = {
    groups: { ratio: { cheap: 1, expensive: 10 }, auto: ['cheap', 'expensive'] },
    models: [
      {
        id: 'vid',
        enableGroups: ['cheap', 'expensive'],
        defaultGroup: 'cheap',
        billing: { quotaType: 1, modelPrice: 10 / USD_TO_POINTS_RATE },
      },
    ],
  }
  const catalogView = { snapshot: rawSnapshot, source: 'cloud', stale: false }

  const cheapQuote = evaluateCatalogMediaCost({
    catalogView,
    capability: 'video',
    args: { model: 'vid' },
  })
  assert.equal(cheapQuote.priceStatus, 'quoted')
  assert.equal(cheapQuote.pointsEstimate, 10)

  const expensiveInlineQuote = evaluateCatalogMediaCost({
    catalogView,
    capability: 'video',
    args: { model: 'vid@expensive' },
  })
  assert.equal(expensiveInlineQuote.priceStatus, 'quoted')
  assert.equal(expensiveInlineQuote.pointsEstimate, 100)

  const byokQuote = evaluateCatalogMediaCost({
    catalogView,
    capability: 'video',
    args: { model: 'vid', group: 'byok-fal' },
  })
  assert.equal(byokQuote.priceStatus, 'byok')

  // Bare provider names are NOT valid BYOK channel groups and must never skip cost approval
  const bareOpenAiQuote = evaluateCatalogMediaCost({
    catalogView: {
      snapshot: {
        groups: { ratio: { openai: 10 }, auto: ['openai'] },
        models: [{ id: 'vid', enableGroups: ['openai'], defaultGroup: 'openai', billing: { quotaType: 1, modelPrice: 10 / USD_TO_POINTS_RATE } }],
      },
    },
    capability: 'video',
    args: { model: 'vid', group: 'openai' },
  })
  assert.equal(bareOpenAiQuote.priceStatus, 'quoted')
  assert.equal(bareOpenAiQuote.pointsEstimate, 100)

  // Conflicting inline @group vs explicit group fails closed as unknown
  const conflictQuote = evaluateCatalogMediaCost({
    catalogView,
    capability: 'video',
    args: { model: 'vid@expensive', group: 'cheap' },
  })
  assert.equal(conflictQuote.priceStatus, 'unknown')
  assert.equal(conflictQuote.pointsNote, 'conflicting-routing-groups')

  const missingSnapshotQuote = evaluateCatalogMediaCost({
    catalogView: { snapshot: null, source: 'empty' },
    capability: 'video',
    args: { model: 'vid' },
  })
  assert.equal(missingSnapshotQuote.priceStatus, 'unknown')

  const guard = createGuard({
    evaluateMediaCost: (exec, capability) => evaluateCatalogMediaCost({
      catalogView,
      capability,
      args: exec.arguments,
    }),
  })

  // Low-cost default quote passes without ask
  assert.equal(await guard.evaluatePreExecute({
    name: 'omnimux_video_submit',
    arguments: { dest: '/tmp/ok.mp4', model: 'vid' },
  }), null)

  // Inline @expensive triggers high-cost ask
  const inlineAsk = await guard.evaluatePreExecute({
    name: 'omnimux_video_submit',
    arguments: { dest: '/tmp/out.mp4', model: 'vid@expensive' },
  })
  assert.equal(inlineAsk?.kind, 'ask')
  assert.match(inlineAsk.reason, /100/)

  // BYOK bypasses unknown-cost ask
  assert.equal(await guard.evaluatePreExecute({
    name: 'omnimux_video_submit',
    arguments: { dest: '/tmp/out.mp4', model: 'vid', group: 'byok-fal' },
  }), null)

  // Non-finite n / max_points trigger ask
  const infBatch = await guard.evaluatePreExecute({
    name: 'omnimux_image_submit',
    arguments: { dest: '/tmp/out.png', model: 'vid', n: Infinity },
  })
  assert.equal(infBatch?.kind, 'ask')

  const infPts = await guard.evaluatePreExecute({
    name: 'omnimux_video_submit',
    arguments: { dest: '/tmp/out.mp4', model: 'vid', max_points: Infinity },
  })
  assert.equal(infPts?.kind, 'ask')

  // Unresolved model fails closed into ask unless allow_unknown_cost or max_points provided
  const unknownAsk = await guard.evaluatePreExecute({
    name: 'omnimux_audio_submit',
    arguments: { dest: '/tmp/out.mp3' },
  })
  assert.equal(unknownAsk?.kind, 'ask')
  assert.match(unknownAsk.reason, /unknown pricing/)

  // Exemptions
  assert.equal(await guard.evaluatePreExecute({
    name: 'omnimux_video_submit',
    arguments: { dest: '/tmp/out.mp4', model: 'vid@expensive', dry_run: true },
  }), null)
  assert.equal(await guard.evaluatePreExecute({
    name: 'omnimux_video_submit',
    arguments: { dest: '/tmp/out.mp4', model: 'vid@expensive', task_id: 'task-123' },
  }), null)
})

test('aborted signal returns cancel, ctx.effect mounts/disposes idempotently, and serviceAsk fails closed', async () => {
  const listeners = []
  let effectRegistered = false
  let disposeCount = 0
  const ctx = {
    effect(fn) {
      effectRegistered = true
      const cleanup = fn()
      return () => cleanup?.()
    },
    on(event, fn, opts) {
      assert.equal(event, 'tools/pre-execute')
      assert.equal(opts?.prepend, true)
      listeners.push(fn)
      return () => {
        disposeCount += 1
        const idx = listeners.indexOf(fn)
        if (idx !== -1) listeners.splice(idx, 1)
      }
    },
  }
  const dispose = mountRuntimeSecurityGuard(ctx, { homeDir: HOME, dshHomeDir: DSH_HOME })
  assert.equal(effectRegistered, true)
  assert.equal(listeners.length, 1)

  const controller = new AbortController()
  controller.abort()
  const cancelled = await listeners[0]({ name: 'read', arguments: { path: '/tmp/ok.txt' }, signal: controller.signal }, async () => ({ kind: 'allow' }))
  assert.deepEqual(cancelled, { kind: 'cancel' })

  dispose()
  dispose()
  assert.equal(disposeCount, 1)
  assert.equal(listeners.length, 0)

  const guard = createGuard()
  const exec = {
    name: 'omnimux_publish_create',
    callId: 'call-1',
    agent: { id: 'agent-1' },
    arguments: { provider: 'zernio', account_ids: ['a1'] },
  }
  for (const outcome of ['allowed-once', 'rejected', 'cancelled', 'unavailable']) {
    const result = await runServiceAskContract({ guard, exec, approval: { request: async () => outcome } })
    assert.equal(result.kind, outcome === 'allowed-once' ? 'allow' : 'deny')
  }
  const missingApproval = await runServiceAskContract({ guard, exec, approval: null })
  assert.equal(missingApproval.kind, 'deny')
  assert.equal(missingApproval.info?.code, 'APPROVAL_UNAVAILABLE')
})

test('evaluateCatalogMediaCost ignores cross-kind session pins while keeping same-kind pins', () => {
  const snapshot = readBundledSnapshot().snapshot
  const crossKind = evaluateCatalogMediaCost({
    catalogView: { snapshot },
    capability: 'image',
    args: { dest: '/tmp/out.png' },
    sessionModelId: 'seedance-2-5',
  })
  assert.equal(crossKind.pointsNote, 'model-unresolved')

  const sameKind = evaluateCatalogMediaCost({
    catalogView: { snapshot },
    capability: 'video',
    args: { dest: '/tmp/out.mp4' },
    sessionModelId: 'seedance-2-5',
  })
  assert.notEqual(sameKind.pointsNote, 'model-unresolved')
})

test('blocks sensitive paths in media keys, new DSH secret filenames, wrapped local URLs, and asks on retry_task/resume_paused', async () => {
  const guard = createGuard()
  const viewerKeyPath = join(DSH_HOME, '.dsh-viewer-asset-key')
  const previewKeyPath = join(DSH_HOME, '.omnimux-video-preview-key')
  const bridgeTokenPath = join(DSH_HOME, 'ext-bridge-token')
  const credsYamlPath = join(DSH_HOME, '.credentials.yaml')
  for (const secretPath of [viewerKeyPath, previewKeyPath, bridgeTokenPath, credsYamlPath]) {
    const res = await guard.evaluatePreExecute({
      name: 'video_analyze',
      arguments: { video: secretPath },
    })
    assert.equal(res?.kind, 'deny', secretPath)
  }

  for (const [tool, args] of [
    ['omnimux_image_submit', { image: join(HOME, '.ssh', 'id_rsa'), dest: '/tmp/o.png' }],
    ['assets_create', { files: [join(HOME, '.env')] }],
    ['video_process', { input: { mediaUrl: `file://${join(HOME, '.env')}` }, dest: '/tmp/o.mp4' }],
    ['video_analyze', { video: `/omnimux-workflow/api/local-file?path=${encodeURIComponent(join(HOME, '.env'))}` }],
    ['video_analyze', { video: `/api/local-file?path=${encodeURIComponent(viewerKeyPath)}` }],
    ['video_analyze', { video: `/omnimux-viewer/asset?p=${Buffer.from(bridgeTokenPath).toString('base64url')}` }],
    ['video_analyze', { video: `//127.0.0.1:45120/api/local-file?path=${encodeURIComponent(join(HOME, '.env'))}` }],
    ['video_analyze', { video: `//127.0.0.1:45120/omnimux-viewer/asset?p=${Buffer.from(bridgeTokenPath).toString('base64url')}` }],
    ['video_analyze', { video: 'asset://artifact/tokens.json' }],
    ['omnimux_image_submit', { references: [join(HOME, '.env')], dest: '/tmp/o.png' }],
    ['omnimux_video_submit', { linkUrl: `file://${join(HOME, '.env')}`, dest: '/tmp/o.mp4' }],
    ['influencer_plan_recreate', { video_url: join(HOME, '.env'), image_urls: [join(HOME, '.ssh', 'id_rsa')] }],
    ['influencer_generate_styling', { subject_images: [join(HOME, '.env')] }],
  ]) {
    const res = await guard.evaluatePreExecute({ name: tool, arguments: args })
    assert.equal(res?.kind, 'deny', `${tool} ${JSON.stringify(args)}`)
  }

  for (const action of ['retry_task', 'resume_paused']) {
    const res = await guard.evaluatePreExecute({
      name: 'social_publish_manage',
      arguments: { action, recordId: 'rec_1' },
    })
    assert.equal(res?.kind, 'ask', action)
  }
})

test('workflow_run guard enforces exemptions, max_points, batch/cost thresholds, unknown-cost allowRemember=false, fail-closed, and abort', async () => {
  const interactiveRequests = []
  const interactiveConfirm = {
    canPrompt: (sid) => sid === 'sess-ui',
    requestConfirmation: async (req) => {
      interactiveRequests.push(req)
      return { decision: 'deny', guidance: '先改为 dry_run' }
    },
  }

  let estimatorCalls = 0
  let nextQuote = null
  let shouldThrow = false
  const guard = createGuard({
    interactiveConfirm,
    evaluateWorkflowRunCost: async () => {
      estimatorCalls += 1
      if (shouldThrow) throw new Error('boom')
      return nextQuote
    },
  })

  // Only snake_case dry_run=true exempts workflow_run; camelCase dryRun=true is NOT accepted by createWorkflowRunTool
  assert.equal(await guard.evaluatePreExecute({
    name: 'workflow_run',
    arguments: { workspace_id: 'ws_1', dry_run: true },
  }), null)
  assert.equal(await guard.evaluatePreExecute({
    name: 'workflow_run',
    arguments: { workspace_id: 'ws_1', execution_id: 'exec_1' },
  }), null)
  assert.equal(estimatorCalls, 0)

  // camelCase dryRun=true must NOT bypass the guard
  interactiveRequests.length = 0
  nextQuote = { status: 'quoted', workspaceName: '防晒画布', mediaNodeCount: 5, mediaUnitCount: 5, totalKnownPoints: 12.5, unknownCostNodes: [], priceStatus: 'quoted' }
  const camelDryRun = await guard.evaluatePreExecute({
    name: 'workflow_run',
    agent: { session: { id: 'sess-ui' } },
    arguments: { workspace_id: 'ws_1', dryRun: true },
  })
  assert.equal(camelDryRun?.kind, 'deny')
  assert.equal(interactiveRequests[0].riskKind, 'media-cost')
  assert.equal(estimatorCalls, 1)

  // Invalid / non-finite / non-number max_points asks with allowRemember=false
  for (const bad of [Infinity, -1, Number.NaN, '', false, '80']) {
    interactiveRequests.length = 0
    const res = await guard.evaluatePreExecute({
      name: 'workflow_run',
      agent: { session: { id: 'sess-ui' } },
      arguments: { workspace_id: 'ws_1', max_points: bad },
    })
    assert.equal(res?.kind, 'deny', `bad max_points=${String(bad)}`)
    assert.equal(interactiveRequests.length, 1)
    assert.equal(interactiveRequests[0].allowRemember, false)
    assert.equal(interactiveRequests[0].riskKind, 'media-unknown-cost')
  }

  // High max_points > 50 with quoted small canvas asks with allowRemember=true and grantKey='workflow-run'
  interactiveRequests.length = 0
  nextQuote = { status: 'quoted', workspaceName: '小额画布', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: 5, unknownCostNodes: [], priceStatus: 'quoted' }
  const highMax = await guard.evaluatePreExecute({
    name: 'workflow_run',
    agent: { session: { id: 'sess-ui' } },
    arguments: { workspace_id: 'ws_1', max_points: 80 },
  })
  assert.equal(highMax?.kind, 'deny')
  assert.equal(interactiveRequests[0].allowRemember, true)
  assert.equal(interactiveRequests[0].grantKey, 'workflow-run')
  assert.equal(interactiveRequests[0].estimatedPoints, 80)

  // High max_points > 50 + allow_unknown_cost + unknown-cost node MUST still evaluate quote and force allowRemember=false
  interactiveRequests.length = 0
  nextQuote = { status: 'unknown', workspaceName: '未知价画布', mediaNodeCount: 2, mediaUnitCount: 2, totalKnownPoints: 10, unknownCostNodes: ['vid-1'], priceStatus: 'unknown' }
  const highMaxUnknown = await guard.evaluatePreExecute({
    name: 'workflow_run',
    agent: { session: { id: 'sess-ui' } },
    arguments: { workspace_id: 'ws_1', max_points: 80, allow_unknown_cost: true },
  })
  assert.equal(highMaxUnknown?.kind, 'deny')
  assert.equal(interactiveRequests[0].riskKind, 'media-unknown-cost')
  assert.equal(interactiveRequests[0].allowRemember, false)

  // Missing estimator fails closed
  const noEstimatorGuard = createGuard({ interactiveConfirm })
  interactiveRequests.length = 0
  const missingEstRes = await noEstimatorGuard.evaluatePreExecute({
    name: 'workflow_run',
    agent: { session: { id: 'sess-ui' } },
    arguments: { workspace_id: 'ws_1' },
  })
  assert.equal(missingEstRes?.kind, 'deny')
  assert.equal(interactiveRequests[0].allowRemember, false)

  // Throwing, null, unrecognized status, malformed quote fail closed
  shouldThrow = true
  const throwRes = await guard.evaluatePreExecute({
    name: 'workflow_run',
    arguments: { workspace_id: 'ws_1' },
  })
  assert.equal(throwRes?.kind, 'ask')
  shouldThrow = false

  for (const badQuote of [
    null,
    { status: 'weird' },
    { status: 'quoted', mediaNodeCount: 0, mediaUnitCount: 0, totalKnownPoints: 0, unknownCostNodes: [] },
    { status: 'quoted', mediaNodeCount: -1, totalKnownPoints: 1, unknownCostNodes: [] },
    { status: 'quoted', mediaNodeCount: 2, mediaUnitCount: 1, totalKnownPoints: 5, unknownCostNodes: [] },
    { status: 'quoted', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: Infinity, unknownCostNodes: [] },
    { status: 'quoted', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: 5, unknownCostNodes: 'bad' },
  ]) {
    nextQuote = badQuote
    const res = await guard.evaluatePreExecute({
      name: 'workflow_run',
      arguments: { workspace_id: 'ws_1' },
    })
    assert.equal(res?.kind, 'ask', `bad quote ${JSON.stringify(badQuote)}`)
  }

  // invalid and free passthrough
  for (const passthrough of [
    { status: 'invalid', reason: 'configuration-error' },
    { status: 'free', mediaNodeCount: 0, mediaUnitCount: 0, totalKnownPoints: 0, unknownCostNodes: [] },
    { status: 'quoted', mediaNodeCount: 2, mediaUnitCount: 2, totalKnownPoints: 12.5, unknownCostNodes: [], priceStatus: 'quoted' },
    { status: 'quoted', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: 0, unknownCostNodes: [], priceStatus: 'byok' },
  ]) {
    nextQuote = passthrough
    assert.equal(await guard.evaluatePreExecute({
      name: 'workflow_run',
      arguments: { workspace_id: 'ws_1' },
    }), null, JSON.stringify(passthrough))
  }

  // Batch media nodes >= 4 and multi-image unit count >= 4 trigger ask (including BYOK)
  for (const batchQuote of [
    { status: 'quoted', workspaceName: '防晒画布', mediaNodeCount: 5, mediaUnitCount: 5, totalKnownPoints: 12.5, unknownCostNodes: [], priceStatus: 'quoted' },
    { status: 'quoted', workspaceName: '多图画布', mediaNodeCount: 1, mediaUnitCount: 4, totalKnownPoints: 10, unknownCostNodes: [], priceStatus: 'quoted' },
    { status: 'quoted', workspaceName: 'BYOK批量', mediaNodeCount: 5, mediaUnitCount: 5, totalKnownPoints: 0, unknownCostNodes: [], priceStatus: 'byok' },
  ]) {
    interactiveRequests.length = 0
    const res = await (async () => {
      nextQuote = batchQuote
      return guard.evaluatePreExecute({
        name: 'workflow_run',
        agent: { session: { id: 'sess-ui' } },
        arguments: { workspace_id: 'ws_1' },
      })
    })()
    assert.equal(res?.kind, 'deny')
    assert.equal(interactiveRequests[0].riskKind, 'media-cost')
    assert.equal(interactiveRequests[0].allowRemember, true)
    assert.equal(interactiveRequests[0].grantKey, 'workflow-run')
  }

  // High cost > 50 pts with < 4 media nodes
  interactiveRequests.length = 0
  nextQuote = { status: 'quoted', workspaceName: '高额画布', mediaNodeCount: 2, mediaUnitCount: 2, totalKnownPoints: 60, unknownCostNodes: [], priceStatus: 'quoted' }
  const costAsk = await guard.evaluatePreExecute({
    name: 'workflow_run',
    agent: { session: { id: 'sess-ui' } },
    arguments: { workspace_id: 'ws_1' },
  })
  assert.equal(costAsk?.kind, 'deny')
  assert.equal(interactiveRequests[0].estimatedPoints, 60)
  assert.equal(interactiveRequests[0].grantKey, 'workflow-run')

  // Unknown cost ALWAYS forces allowRemember=false even with allow_unknown_cost, max_points, and batch >= 4
  interactiveRequests.length = 0
  nextQuote = { status: 'unknown', workspaceName: '未知价画布', mediaNodeCount: 5, mediaUnitCount: 5, totalKnownPoints: 20, unknownCostNodes: ['vid-1'], priceStatus: 'unknown' }
  const unknownAsk = await guard.evaluatePreExecute({
    name: 'workflow_run',
    agent: { session: { id: 'sess-ui' } },
    arguments: { workspace_id: 'ws_1', allow_unknown_cost: true, max_points: 20 },
  })
  assert.equal(unknownAsk?.kind, 'deny')
  assert.equal(interactiveRequests[0].riskKind, 'media-unknown-cost')
  assert.equal(interactiveRequests[0].allowRemember, false)

  // Abort after async quote returns cancel
  const controller = new AbortController()
  const abortGuard = createGuard({
    evaluateWorkflowRunCost: async () => {
      controller.abort()
      return { status: 'quoted', mediaNodeCount: 10, mediaUnitCount: 10, totalKnownPoints: 100, unknownCostNodes: [], priceStatus: 'quoted' }
    },
  })
  assert.deepEqual(await abortGuard.evaluatePreExecute({
    name: 'workflow_run',
    arguments: { workspace_id: 'ws_1' },
    signal: controller.signal,
  }), { kind: 'cancel' })
})

test('confirmPaidMedia prompts on single quoted media submits and quoted workflow_run with isolated remember grantKeys', async () => {
  const applySrc = readFileSync(new URL('../host/apply.js', import.meta.url), 'utf8')
  assert.match(applySrc, /mountRuntimeSecurityGuard\([\s\S]*confirmPaidMedia:\s*true/)

  const bus = createHubEventBus()
  const unsub = bus.subscribe(() => {})
  const coordinator = createInteractiveConfirmCoordinator({ hubEvents: bus })
  const guard = createGuard({
    confirmPaidMedia: true,
    interactiveConfirm: coordinator,
    evaluateMediaCost: (_exec, capability) => ({
      priceStatus: 'quoted',
      pointsEstimate: capability === 'audio' ? 0.2 : 0.39,
      count: 1,
    }),
    evaluateWorkflowRunCost: async (exec) => {
      if (exec.arguments?.workspace_id === 'ws_batch') {
        return { status: 'quoted', workspaceName: '批量画布', mediaNodeCount: 5, mediaUnitCount: 5, totalKnownPoints: 1.95, unknownCostNodes: [], priceStatus: 'quoted' }
      }
      if (exec.arguments?.workspace_id === 'ws_high') {
        return { status: 'quoted', workspaceName: '高额画布', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: 80, unknownCostNodes: [], priceStatus: 'quoted' }
      }
      if (exec.arguments?.workspace_id === 'ws_free') {
        return { status: 'free', mediaNodeCount: 0, mediaUnitCount: 0, totalKnownPoints: 0, unknownCostNodes: [] }
      }
      if (exec.arguments?.workspace_id === 'ws_byok') {
        return { status: 'quoted', workspaceName: 'BYOK画布', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: 0, unknownCostNodes: [], priceStatus: 'byok' }
      }
      return { status: 'quoted', workspaceName: '单图画布', mediaNodeCount: 1, mediaUnitCount: 1, totalKnownPoints: 0.39, unknownCostNodes: [], priceStatus: 'quoted' }
    },
  })

  try {
    // 1. Single quoted image, video, and audio each prompt when confirmPaidMedia is enabled.
    for (const [tool, args, expectedCap] of [
      ['omnimux_image_submit', { dest: '/tmp/a.png', model: 'img-a' }, 'image'],
      ['omnimux_video_submit', { dest: '/tmp/a.mp4', model: 'vid-a' }, 'video'],
      ['omnimux_audio_submit', { dest: '/tmp/a.mp3', model: 'aud-a' }, 'audio'],
    ]) {
      const pending = guard.evaluatePreExecute({
        name: tool,
        callId: `single-${expectedCap}`,
        agent: { session: { id: 's-paid' } },
        arguments: args,
      })
      await new Promise((r) => setTimeout(r, 0))
      const list = coordinator.listPending('s-paid')
      assert.equal(list.length, 1, `${tool} should prompt`)
      assert.equal(list[0].riskKind, 'media-cost')
      assert.equal(list[0].allowRemember, true)
      assert.equal(list[0].priceStatus, 'quoted')
      assert.equal(list[0].approveLabel, '批准生成')
      // Remember ONLY the image single grant.
      const res = coordinator.resolve(list[0].id, {
        decision: 'allow',
        rememberInSession: expectedCap === 'image',
      })
      assert.equal(res.remembered, expectedCap === 'image')
      assert.equal(await pending, null)
    }

    // 2. Second single image in the same session passes due to remembered media-gen-single:image.
    assert.equal(await guard.evaluatePreExecute({
      name: 'omnimux_image_submit',
      callId: 'single-image-2',
      agent: { session: { id: 's-paid' } },
      arguments: { dest: '/tmp/b.png', model: 'img-a' },
    }), null)

    // 3. Single-image remember grant MUST NOT bypass batch >= 4, high max_points > 50, video, or another session.
    const batchP = guard.evaluatePreExecute({
      name: 'omnimux_image_submit',
      callId: 'batch-image',
      agent: { session: { id: 's-paid' } },
      arguments: { dest: '/tmp/batch.png', model: 'img-a', n: 4 },
    })
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(coordinator.listPending('s-paid').length, 1)
    coordinator.resolve(coordinator.listPending('s-paid')[0].id, { decision: 'deny' })
    assert.equal((await batchP)?.kind, 'deny')

    const highPtsP = guard.evaluatePreExecute({
      name: 'omnimux_image_submit',
      callId: 'high-image',
      agent: { session: { id: 's-paid' } },
      arguments: { dest: '/tmp/high.png', model: 'img-a', max_points: 80 },
    })
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(coordinator.listPending('s-paid').length, 1)
    coordinator.resolve(coordinator.listPending('s-paid')[0].id, { decision: 'deny' })
    assert.equal((await highPtsP)?.kind, 'deny')

    const otherSessP = guard.evaluatePreExecute({
      name: 'omnimux_image_submit',
      callId: 'other-sess-image',
      agent: { session: { id: 's-other' } },
      arguments: { dest: '/tmp/c.png', model: 'img-a' },
    })
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(coordinator.listPending('s-other').length, 1)
    coordinator.resolve(coordinator.listPending('s-other')[0].id, { decision: 'deny' })
    assert.equal((await otherSessP)?.kind, 'deny')

    // 4. Exemptions still pass.
    for (const [tool, args] of [
      ['omnimux_image_submit', { dest: '/tmp/d.png', model: 'img-a', dry_run: true }],
      ['omnimux_image_submit', { dest: '/tmp/d.png', model: 'img-a', task_id: 'task_1' }],
      ['omnimux_image_submit', { dest: '/tmp/d.png', model: 'img-a', task_ref: 'mtask_1' }],
      ['workflow_run', { workspace_id: 'ws_single', dry_run: true }],
      ['workflow_run', { workspace_id: 'ws_single', execution_id: 'exec_1' }],
      ['workflow_run', { workspace_id: 'ws_free' }],
      ['workflow_run', { workspace_id: 'ws_byok' }],
    ]) {
      assert.equal(await guard.evaluatePreExecute({
        name: tool,
        agent: { session: { id: 's-exempt' } },
        arguments: args,
      }), null, `${tool} exemption failed`)
    }

    // 5. Quoted single workflow_run prompts and its remembered grant is isolated from batch/high-cost.
    const wfP = guard.evaluatePreExecute({
      name: 'workflow_run',
      callId: 'wf-single',
      agent: { session: { id: 's-wf' } },
      arguments: { workspace_id: 'ws_single' },
    })
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(coordinator.listPending('s-wf').length, 1)
    coordinator.resolve(coordinator.listPending('s-wf')[0].id, { decision: 'allow', rememberInSession: true })
    assert.equal(await wfP, null)

    // Second small workflow passes
    assert.equal(await guard.evaluatePreExecute({
      name: 'workflow_run',
      callId: 'wf-single-2',
      agent: { session: { id: 's-wf' } },
      arguments: { workspace_id: 'ws_single' },
    }), null)

    // Batch and high-cost workflow STILL prompt
    for (const wsId of ['ws_batch', 'ws_high']) {
      const p = guard.evaluatePreExecute({
        name: 'workflow_run',
        callId: wsId,
        agent: { session: { id: 's-wf' } },
        arguments: { workspace_id: wsId },
      })
      await new Promise((r) => setTimeout(r, 0))
      assert.equal(coordinator.listPending('s-wf').length, 1, `${wsId} must still prompt`)
      coordinator.resolve(coordinator.listPending('s-wf')[0].id, { decision: 'deny' })
      assert.equal((await p)?.kind, 'deny')
    }
  } finally {
    coordinator.disposeAll()
    unsub()
  }
})
