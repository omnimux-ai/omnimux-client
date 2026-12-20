import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createHttpHandler } from '../http-routes.js'
import { apply, SOCIAL_TOOL_NAMES } from '../index.js'

const tempDirs = []

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-auto-surface-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true, maxRetries: 3 })
  }
})

async function buildSurfaceHarness() {
  const dir = await makeTempDir()
  const registeredTools = new Map()
  const providedServices = new Map()
  const disposeHandlers = []
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    tools: {
      register: (def) => {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
      list: () => [...registeredTools.values()],
    },
    provide: (name, val) => providedServices.set(name, val),
    effect: (fn) => {
      const teardown = fn()
      if (typeof teardown === 'function') disposeHandlers.push(teardown)
    },
    http: { register: () => () => {} },
    get: () => null,
  }

  const plugin = apply(ctx, {
    dshHome: join(dir, 'dsh'),
    home: join(dir, 'home'),
    autoStart: false,
    automationMaxTimerSliceMs: 5_000,
    execFileImpl: async () => ({ stdout: '', stderr: '' }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'application/json']]),
      async json() {
        return { value: { state: 'success' } }
      },
      async arrayBuffer() {
        return Buffer.from([])
      },
    }),
  })
  await plugin.automation.start()

  const http = createHttpHandler(plugin.dispatcher, ctx.logger)
  const dispose = async () => {
    for (const fn of disposeHandlers.reverse()) {
      await fn()
    }
    await new Promise((r) => setTimeout(r, 15))
  }

  return { plugin, http, registeredTools, seam: providedServices.get('omnimuxSocial'), dispose }
}

describe('omnimux-social Slice 2 dual-surface automation contracts', () => {
  it('exposes /automation/* HTTP routes, 4 social_auto_* tools, and omnimuxSocial seam with shared store and confirm guards', async () => {
    const h = await buildSurfaceHarness()
    try {
      assert.equal(SOCIAL_TOOL_NAMES.length, 15)
      for (const name of ['social_auto_scripts', 'social_auto_plans', 'social_auto_runs', 'social_auto_dicts']) {
        assert.ok(h.registeredTools.has(name), `missing tool ${name}`)
      }

      // 1. Seed two isolated devices + two TikTok accounts (one agent_usable=true, one agent_usable=false)
      const dev = await h.plugin.devicesStore.upsert({
        name: 'iPhone QA',
        udid: 'surf_u1',
        transport: 'wifi',
        host: '127.0.0.1',
      })
      const devLocked = await h.plugin.devicesStore.upsert({
        name: 'iPhone QA Locked',
        udid: 'surf_u2',
        transport: 'wifi',
        host: '127.0.0.1',
      })
      const allowedAcc = await h.plugin.accountsStore.create({
        platform: 'tiktok',
        handle: 'auto_allowed',
        deviceId: dev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: true,
      })
      const lockedAcc = await h.plugin.accountsStore.create({
        platform: 'tiktok',
        handle: 'auto_locked',
        deviceId: devLocked.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: false,
      })

      // 2. Scripts & telemetry via HTTP and Agent tool
      const scriptsHttp = await h.http.dispatch({ method: 'GET', url: '/omnimux/social/automation/scripts' })
      assert.equal(scriptsHttp.status, 200)
      assert.equal(scriptsHttp.body.scripts[0].id, 'tiktok.warmup')
      assert.equal(scriptsHttp.body.status.scriptCount, 1)

      const scriptDetailHttp = await h.http.dispatch({ method: 'GET', url: '/omnimux/social/automation/scripts/tiktok.warmup' })
      assert.equal(scriptDetailHttp.status, 200)
      assert.equal(scriptDetailHttp.body.script.platform, 'tiktok')

      const scriptsTool = await h.registeredTools.get('social_auto_scripts').execute({ action: 'list' })
      assert.equal(scriptsTool.ok, true)
      assert.equal(scriptsTool.scripts.length, 1)

      // 3. Dictionary CRUD + confirm guard + reference protection
      const dictCreateHttp = await h.http.dispatch({
        method: 'POST',
        url: '/omnimux/social/automation/dicts',
        body: { name: 'US Warmup', category: 'warmup_keyword', keywords: ['skincare', 'coffee'] },
      })
      assert.equal(dictCreateHttp.status, 201)
      const dictId = dictCreateHttp.body.dict.id

      const dictDelBlockedHttp = await h.http.dispatch({
        method: 'DELETE',
        url: `/omnimux/social/automation/dicts/${dictId}`,
        body: {},
      })
      assert.equal(dictDelBlockedHttp.status, 400)
      assert.equal(dictDelBlockedHttp.body.error, 'confirmation-required')

      const dictToolPatch = await h.registeredTools.get('social_auto_dicts').execute({
        action: 'update',
        dictId,
        keywords: ['skincare', 'coffee', 'morning routine'],
      })
      assert.equal(dictToolPatch.ok, true)
      assert.equal(dictToolPatch.dict.keywords.length, 3)

      // 4. Plans CRUD, conflict detection, agent_usable=false hard block, and delete confirm guard
      const blockedPlanTool = await h.registeredTools.get('social_auto_plans').execute({
        action: 'create',
        name: 'Should Block',
        scriptId: 'tiktok.warmup',
        accountIds: [lockedAcc.id],
        schedule: { type: 'daily', time: '09:30', timezone: 'Asia/Shanghai' },
      })
      assert.equal(blockedPlanTool.ok, false)
      assert.equal(blockedPlanTool.error, 'account-not-usable')

      const planCreateHttp = await h.http.dispatch({
        method: 'POST',
        url: '/omnimux/social/automation/plans',
        body: {
          name: 'Morning Warmup',
          scriptId: 'tiktok.warmup',
          accountIds: [allowedAcc.id],
          dictIds: [dictId],
          params: { dictId, browseDurationMinutes: { min: 10, max: 15 } },
          schedule: { type: 'daily', time: '09:30', timezone: 'Asia/Shanghai' },
        },
      })
      assert.equal(planCreateHttp.status, 201)
      const planId = planCreateHttp.body.plan.id

      // Reference protection blocks deleting dict referenced by plan
      const refDelHttp = await h.http.dispatch({
        method: 'DELETE',
        url: `/omnimux/social/automation/dicts/${dictId}`,
        body: { confirm: true },
      })
      assert.equal(refDelHttp.status, 409)

      // Conflict detection flags overlap within 30 min
      const conflictHttp = await h.http.dispatch({
        method: 'POST',
        url: '/omnimux/social/automation/plans/conflicts',
        body: {
          accountIds: [allowedAcc.id],
          schedule: { type: 'daily', time: '09:45', timezone: 'Asia/Shanghai' },
        },
      })
      assert.equal(conflictHttp.status, 200)
      assert.equal(conflictHttp.body.conflicts.length, 1)

      // Pause / resume via HTTP
      const pausedHttp = await h.http.dispatch({
        method: 'POST',
        url: `/omnimux/social/automation/plans/${planId}/pause`,
        body: { reason: 'manual pause' },
      })
      assert.equal(pausedHttp.status, 200)
      assert.equal(pausedHttp.body.plan.status, 'paused')

      const resumedHttp = await h.http.dispatch({
        method: 'POST',
        url: `/omnimux/social/automation/plans/${planId}/resume`,
        body: {},
      })
      assert.equal(resumedHttp.status, 200)
      assert.equal(resumedHttp.body.plan.status, 'enabled')

      // 5. Runs: dry_run needs NO confirm; actual run & cancel REQUIRE confirm; agent_usable=false blocks
      const dryRunTool = await h.registeredTools.get('social_auto_runs').execute({
        action: 'run',
        scriptId: 'tiktok.warmup',
        accountIds: [allowedAcc.id],
        dry_run: true,
      })
      assert.equal(dryRunTool.ok, true)
      assert.equal(dryRunTool.dryRun, true)

      const unconfirmedRunHttp = await h.http.dispatch({
        method: 'POST',
        url: '/omnimux/social/automation/runs',
        body: { scriptId: 'tiktok.warmup', accountIds: [allowedAcc.id] },
      })
      assert.equal(unconfirmedRunHttp.status, 400)
      assert.equal(unconfirmedRunHttp.body.error, 'confirmation-required')

      const blockedRunTool = await h.registeredTools.get('social_auto_runs').execute({
        action: 'run',
        scriptId: 'tiktok.warmup',
        accountIds: [lockedAcc.id],
        confirm: true,
      })
      assert.equal(blockedRunTool.ok, false)
      assert.equal(blockedRunTool.error, 'account-not-usable')

      // Actual confirmed run via HTTP returns 202 Accepted when queued
      const runHttp = await h.http.dispatch({
        method: 'POST',
        url: '/omnimux/social/automation/runs',
        body: {
          scriptId: 'tiktok.warmup',
          accountIds: [allowedAcc.id],
          params: { browseDurationMinutes: { min: 1, max: 1 } },
          confirm: true,
        },
      })
      assert.equal(runHttp.status, 202)
      const runId = runHttp.body.run.id

      // Cancel without confirm rejected
      const unconfirmedCancel = await h.registeredTools.get('social_auto_runs').execute({
        action: 'cancel',
        runId,
      })
      assert.equal(unconfirmedCancel.ok, false)
      assert.equal(unconfirmedCancel.error, 'confirmation-required')

      // Seam check & logs endpoint
      const logsHttp = await h.http.dispatch({ method: 'GET', url: `/omnimux/social/automation/runs/${runId}/logs` })
      assert.equal(logsHttp.status, 200)
      assert.equal(Array.isArray(logsHttp.body.logs), true)

      const seamList = await h.seam.manageAutoPlans({ action: 'list' })
      assert.equal(seamList.ok, true)
      assert.equal(seamList.plans.length, 1)

      // run_now requires confirm when not dry_run
      const unconfirmedRunNowTool = await h.registeredTools.get('social_auto_plans').execute({
        action: 'run_now',
        planId,
      })
      assert.equal(unconfirmedRunNowTool.ok, false)
      assert.equal(unconfirmedRunNowTool.error, 'confirmation-required')

      const dryRunNowTool = await h.registeredTools.get('social_auto_plans').execute({
        action: 'run_now',
        planId,
        dry_run: true,
      })
      assert.equal(dryRunNowTool.ok, true)
      assert.equal(dryRunNowTool.dryRun, true)

      // Retry limit 48000 enforcement via tool (and confirm guard)
      const cappedSeed = await h.plugin.automation.runLogStore.createRun({
        scriptId: 'tiktok.warmup',
        status: 'failed',
        manualRetryCount: 5,
        tasks: [{ accountId: allowedAcc.id, deviceId: dev.id, status: 'failed', errorCode: 'wda-unavailable' }],
      })
      const unconfirmedRetryTool = await h.registeredTools.get('social_auto_runs').execute({
        action: 'retry',
        runId: cappedSeed.run.id,
      })
      assert.equal(unconfirmedRetryTool.ok, false)
      assert.equal(unconfirmedRetryTool.error, 'confirmation-required')

      const unconfirmedResumeTool = await h.registeredTools.get('social_auto_runs').execute({
        action: 'resume_human_auth',
        runId: cappedSeed.run.id,
      })
      assert.equal(unconfirmedResumeTool.ok, false)
      assert.equal(unconfirmedResumeTool.error, 'confirmation-required')

      const retryCapTool = await h.registeredTools.get('social_auto_runs').execute({
        action: 'retry',
        runId: cappedSeed.run.id,
        confirm: true,
      })
      assert.equal(retryCapTool.ok, false)
      assert.equal(retryCapTool.error, 'quota-exceeded')
      assert.equal(retryCapTool.details?.errorCode, '48000')

      // Plan delete requires confirm, then dict becomes deletable
      const planDelBlocked = await h.http.dispatch({
        method: 'DELETE',
        url: `/omnimux/social/automation/plans/${planId}`,
        body: {},
      })
      assert.equal(planDelBlocked.status, 400)

      const planDelOk = await h.http.dispatch({
        method: 'DELETE',
        url: `/omnimux/social/automation/plans/${planId}`,
        body: { confirm: true },
      })
      assert.equal(planDelOk.status, 200)

      const dictDelOk = await h.http.dispatch({
        method: 'DELETE',
        url: `/omnimux/social/automation/dicts/${dictId}`,
        body: { confirm: true },
      })
      assert.equal(dictDelOk.status, 200)
    } finally {
      await h.dispose()
    }
  })

  it('rejects cross-site POST writes on /automation/* routes', async () => {
    const h = await buildSurfaceHarness()
    try {
      const rejected = await h.http.dispatch({
        method: 'POST',
        url: '/omnimux/social/automation/dicts',
        secFetchSite: 'cross-site',
        body: { name: 'Bad', keywords: ['test'] },
      })
      assert.equal(rejected.status, 403)
      assert.equal(rejected.body.error, 'not-local')
    } finally {
      await h.dispose()
    }
  })

  it('blocks sibling agent_usable=true account on a device bound to an agent_usable=false account and isolates automation leases from device batch/maintenance', async () => {
    const h = await buildSurfaceHarness()
    try {
      const sharedDev = await h.plugin.devicesStore.upsert({
        name: 'iPhone Shared',
        udid: 'surf_shared_u1',
        transport: 'wifi',
        host: '127.0.0.1',
      })
      const siblingAllowed = await h.plugin.accountsStore.create({
        platform: 'tiktok',
        handle: 'sibling_allowed',
        deviceId: sharedDev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: true,
      })
      await h.plugin.accountsStore.create({
        platform: 'tiktok',
        handle: 'sibling_locked',
        deviceId: sharedDev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: false,
      })

      const blockedSiblingPlan = await h.registeredTools.get('social_auto_plans').execute({
        action: 'create',
        name: 'Blocked Sibling Plan',
        scriptId: 'tiktok.warmup',
        accountIds: [siblingAllowed.id],
        schedule: { type: 'daily', time: '10:00', timezone: 'UTC' },
      })
      assert.equal(blockedSiblingPlan.ok, false)
      assert.equal(blockedSiblingPlan.error, 'account-not-usable')

      const blockedSiblingDryRun = await h.registeredTools.get('social_auto_runs').execute({
        action: 'run',
        scriptId: 'tiktok.warmup',
        accountIds: [siblingAllowed.id],
        dry_run: true,
      })
      assert.equal(blockedSiblingDryRun.ok, false)
      assert.equal(blockedSiblingDryRun.error, 'account-not-usable')

      // Fail-closed planStore error propagation on assertRunAccountsAgentUsable
      const failRun = await h.plugin.automation.runLogStore.createRun({
        planId: 'plan_boom',
        scriptId: 'tiktok.warmup',
        status: 'failed',
        tasks: [{ accountId: siblingAllowed.id, deviceId: sharedDev.id, status: 'failed' }],
      })
      const origGetById = h.plugin.automation.planStore.getById
      h.plugin.automation.planStore.getById = async () => {
        throw new Error('corrupt plan store')
      }
      try {
        const failClosedRes = await h.registeredTools.get('social_auto_runs').execute({
          action: 'cancel',
          runId: failRun.run.id,
          confirm: true,
        })
        assert.equal(failClosedRes.ok, false)
      } finally {
        h.plugin.automation.planStore.getById = origGetById
      }

      // Active automation lease blocks agent batch_actions and maintenance mode
      const isolatedDev = await h.plugin.devicesStore.upsert({
        name: 'iPhone Lease Guard',
        udid: 'surf_lease_u1',
        transport: 'wifi',
        host: '127.0.0.1',
      })
      const isolatedAcc = await h.plugin.accountsStore.create({
        platform: 'tiktok',
        handle: 'lease_guard_acc',
        deviceId: isolatedDev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: true,
      })
      h.plugin.deviceDriver.acquireLease({
        deviceId: isolatedDev.id,
        accountId: isolatedAcc.id,
        purpose: 'automation',
        caller: 'automation',
      })

      const blockedBatch = await h.registeredTools.get('social_devices_manage').execute({
        action: 'batch_actions',
        deviceId: isolatedDev.id,
        actions: [{ action: 'tap', x: 10, y: 10 }],
      })
      assert.equal(blockedBatch.ok, false)
      assert.equal(blockedBatch.error, 'device-busy')

      const blockedMaintenance = await h.registeredTools.get('social_devices_manage').execute({
        action: 'set_maintenance',
        deviceId: isolatedDev.id,
        maintenance: true,
        reason: 'check',
      })
      assert.equal(blockedMaintenance.ok, false)
      assert.equal(blockedMaintenance.error, 'conflict')

      h.plugin.deviceDriver.releaseLease({
        deviceId: isolatedDev.id,
        accountId: isolatedAcc.id,
        caller: 'automation',
      })
    } finally {
      await h.dispose()
    }
  })

  it('keeps social_auto_dicts confirm description scoped to action=delete without run_now', async () => {
    const h = await buildSurfaceHarness()
    try {
      const desc = h.registeredTools.get('social_auto_dicts')?.parameters?.properties?.confirm?.description
      assert.equal(desc, 'Required true for action=delete')
      assert.equal(String(desc).includes('run_now'), false)
    } finally {
      await h.dispose()
    }
  })
})
