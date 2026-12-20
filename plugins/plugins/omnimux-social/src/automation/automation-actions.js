import { assertAccountAgentUsable, assertDevicesAgentUsable } from '../accounts/permission.js'
import { requireConfirm } from '../../lib/host-kit.js'
import { SocialError } from '../errors.js'

/**
 * Shared domain action layer for automation scripts, keyword dictionaries,
 * self-built scheduled plans, and execution runs/diagnostics.
 * Enforces `agent_usable` ownership checks and `requireConfirm` guards uniformly
 * across HTTP routes, `ctx.tools` (`social_auto_*`), and the `omnimuxSocial` seam.
 */
export function createAutomationActions({
  automation,
  accountsStore,
  devicesStore,
  logger,
} = {}) {
  function requireAutomation() {
    if (!automation) {
      throw new SocialError('runtime-unavailable', 'Automation subsystem is not configured')
    }
    return automation
  }

  async function assertAccountsAgentUsable(accountIds, caller, extraDeviceIds = []) {
    if (caller !== 'agent') return
    const ids = Array.isArray(accountIds) ? accountIds : []
    const cleanIds = ids.map((raw) => (typeof raw === 'string' ? raw.trim() : '')).filter(Boolean)
    const cleanExtraDevices = (Array.isArray(extraDeviceIds) ? extraDeviceIds : [])
      .map((raw) => (typeof raw === 'string' ? raw.trim() : ''))
      .filter(Boolean)
    if (cleanIds.length === 0 && cleanExtraDevices.length === 0) return
    const allAccounts = await accountsStore.list()
    const deviceIds = new Set(cleanExtraDevices)
    for (const accountId of cleanIds) {
      const account = await accountsStore.getById(accountId)
      assertAccountAgentUsable(account, 'agent')
      if ((account?.runtimeKind || 'browser') === 'device' && account?.deviceId) {
        deviceIds.add(String(account.deviceId).trim())
      }
    }
    if (deviceIds.size > 0) {
      assertDevicesAgentUsable(allAccounts, [...deviceIds], 'agent')
    }
  }

  async function assertRunAccountsAgentUsable(run, caller) {
    if (caller !== 'agent' || !run) return
    const accountIds = new Set()
    const deviceIds = new Set()
    for (const task of run.tasks || []) {
      if (task?.accountId) accountIds.add(task.accountId)
      if (task?.deviceId) deviceIds.add(task.deviceId)
    }
    if (run.planId && automation?.planStore) {
      try {
        const plan = await automation.planStore.getById(run.planId)
        for (const accId of plan?.accountIds || []) accountIds.add(accId)
      } catch (err) {
        if (err?.code !== 'not-found') {
          logger?.warn?.('omnimux-social: automation plan permission lookup failed (fail-closed)', {
            planId: run.planId,
            error: err instanceof Error ? err.message : String(err),
          })
          throw err
        }
      }
    }
    await assertAccountsAgentUsable([...accountIds], 'agent', [...deviceIds])
  }

  async function collectTelemetry(auto) {
    const [devices, dicts, enabledPlans] = await Promise.all([
      devicesStore?.list ? devicesStore.list() : [],
      auto.dictStore.list(),
      auto.planStore.list({ status: 'enabled' }),
    ])
    const scripts = auto.scriptRegistry.list()
    const readyDeviceCount = devices.filter((d) => d?.status === 'ready' && d?.wdaReady).length
    return {
      scriptCount: scripts.length,
      readyDeviceCount,
      totalDeviceCount: devices.length,
      dictCount: dicts.length,
      enabledPlanCount: enabledPlans.length,
      scheduler: auto.planScheduler.getStatus(),
    }
  }

  function flattenRunLogs(run) {
    const items = []
    for (const task of run?.tasks || []) {
      for (const entry of task?.logs || []) {
        items.push({
          ...entry,
          taskId: task.id,
          accountId: task.accountId,
          deviceId: task.deviceId ?? null,
        })
      }
    }
    return items.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')))
  }

  async function manageAutoScripts(params = {}) {
    const auto = requireAutomation()
    const action = String(params.action || 'list').trim()
    switch (action) {
      case 'list': {
        const scripts = auto.scriptRegistry.list({
          platform: params.platform,
          targetType: params.targetType,
          tag: params.tag,
        })
        const status = await collectTelemetry(auto)
        return { ok: true, scripts, status }
      }
      case 'get': {
        const script = auto.scriptRegistry.get(params.scriptId)
        return {
          ok: true,
          script: {
            id: script.id,
            name: script.name,
            platform: script.platform,
            targetType: script.targetType,
            version: script.version,
            description: script.description,
            tags: [...(script.tags || [])],
            paramSchema: structuredClone(script.paramSchema || {}),
          },
        }
      }
      case 'status': {
        const status = await collectTelemetry(auto)
        return { ok: true, status }
      }
      default:
        throw new SocialError('invalid-input', `Unknown automation scripts action "${action}"`)
    }
  }

  async function manageAutoPlans(params = {}, opts = {}) {
    const auto = requireAutomation()
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || 'list').trim()

    switch (action) {
      case 'list': {
        const plans = await auto.planStore.list({
          status: params.status && params.status !== 'all' ? params.status : undefined,
          scriptId: params.scriptId,
        })
        return { ok: true, plans, scheduler: auto.planScheduler.getStatus() }
      }
      case 'get': {
        const plan = await auto.planStore.getById(params.planId)
        return { ok: true, plan }
      }
      case 'create': {
        await assertAccountsAgentUsable(params.accountIds, caller)
        const result = await auto.planScheduler.createPlan({
          name: params.name,
          scriptId: params.scriptId,
          targetType: params.targetType,
          accountIds: params.accountIds,
          params: params.params,
          dictIds: params.dictIds,
          schedule: params.schedule,
          stagger: params.stagger,
          status: params.status,
          retryPolicy: params.retryPolicy,
          circuitBreakerThreshold: params.circuitBreakerThreshold,
        })
        return { ok: true, ...result }
      }
      case 'update': {
        const existing = await auto.planStore.getById(params.planId)
        await assertAccountsAgentUsable(existing.accountIds, caller)
        if (Array.isArray(params.accountIds)) {
          await assertAccountsAgentUsable(params.accountIds, caller)
        }
        const patch = {}
        for (const key of [
          'name',
          'scriptId',
          'targetType',
          'accountIds',
          'params',
          'dictIds',
          'schedule',
          'stagger',
          'status',
          'retryPolicy',
          'circuitBreakerThreshold',
        ]) {
          if (params[key] !== undefined) patch[key] = params[key]
        }
        const result = await auto.planScheduler.updatePlan(params.planId, patch)
        return { ok: true, ...result }
      }
      case 'pause': {
        const existing = await auto.planStore.getById(params.planId)
        await assertAccountsAgentUsable(existing.accountIds, caller)
        const plan = await auto.planScheduler.pausePlan(params.planId, params.reason ?? null)
        return { ok: true, plan }
      }
      case 'resume': {
        const existing = await auto.planStore.getById(params.planId)
        await assertAccountsAgentUsable(existing.accountIds, caller)
        const plan = await auto.planScheduler.resumePlan(params.planId)
        return { ok: true, plan }
      }
      case 'run_now': {
        const existing = await auto.planStore.getById(params.planId)
        await assertAccountsAgentUsable(existing.accountIds, caller)
        const dryRun = params.dryRun === true || params.dry_run === true || params.dryRun === 'true' || params.dry_run === 'true'
        if (!dryRun) {
          const guard = requireConfirm(params.confirm, 'auto_plan_run_now')
          if (guard) return guard
        }
        const res = await auto.planScheduler.runPlanNow(params.planId, {
          dryRun,
          idempotencyKey: params.idempotencyKey,
          waitForCompletion: Boolean(params.waitForCompletion),
          caller: caller === 'agent' ? 'agent' : 'automation',
          trigger: params.trigger || (caller === 'agent' ? 'agent' : 'manual'),
        })
        return dryRun
          ? { ok: true, ...res }
          : { ok: true, deduplicated: Boolean(res.deduplicated), run: res.run }
      }
      case 'detect_conflicts': {
        const conflicts = await auto.planScheduler.detectConflicts(
          {
            id: params.planId,
            accountIds: params.accountIds,
            schedule: params.schedule,
            nextRunAt: params.nextRunAt,
          },
          { windowMinutes: Number(params.windowMinutes) > 0 ? Number(params.windowMinutes) : 30 },
        )
        return { ok: true, conflicts }
      }
      case 'delete': {
        const guard = requireConfirm(params.confirm, 'auto_plan_delete')
        if (guard) return guard
        const existing = await auto.planStore.getById(params.planId)
        await assertAccountsAgentUsable(existing.accountIds, caller)
        const res = await auto.planScheduler.deletePlan(params.planId)
        return { ok: true, ...res }
      }
      default:
        throw new SocialError('invalid-input', `Unknown automation plans action "${action}"`)
    }
  }

  async function manageAutoRuns(params = {}, opts = {}) {
    const auto = requireAutomation()
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || 'list').trim()

    switch (action) {
      case 'list': {
        const res = await auto.runLogStore.listRuns({
          planId: params.planId,
          scriptId: params.scriptId,
          status: params.status && params.status !== 'all' ? params.status : undefined,
          limit: params.limit,
          offset: params.offset,
        })
        return { ok: true, ...res }
      }
      case 'get':
      case 'detail': {
        const run = await auto.runLogStore.getRunById(params.runId)
        return { ok: true, run }
      }
      case 'logs': {
        const run = await auto.runLogStore.getRunById(params.runId)
        return { ok: true, run, logs: flattenRunLogs(run) }
      }
      case 'run': {
        const dryRun = params.dryRun === true || params.dry_run === true || params.dryRun === 'true' || params.dry_run === 'true'
        await assertAccountsAgentUsable(params.accountIds, caller)
        if (!dryRun) {
          const guard = requireConfirm(params.confirm, 'auto_run')
          if (guard) return guard
        }
        const res = await auto.runExecutor.enqueueBatch({
          planId: params.planId ?? null,
          scriptId: params.scriptId,
          accountIds: params.accountIds,
          params: params.params ?? {},
          trigger: params.trigger || (caller === 'agent' ? 'agent' : 'manual'),
          caller: caller === 'agent' ? 'agent' : 'automation',
          stagger: params.stagger,
          retryPolicy: params.retryPolicy,
          idempotencyKey: params.idempotencyKey,
          dryRun,
          waitForCompletion: Boolean(params.waitForCompletion),
        })
        return dryRun
          ? { ok: true, ...res }
          : { ok: true, deduplicated: Boolean(res.deduplicated), run: res.run }
      }
      case 'cancel': {
        const guard = requireConfirm(params.confirm, 'auto_run_cancel')
        if (guard) return guard
        const existing = await auto.runLogStore.getRunById(params.runId)
        await assertRunAccountsAgentUsable(existing, caller)
        const res = await auto.runExecutor.cancelRun(params.runId)
        return { ok: true, ...res }
      }
      case 'retry': {
        const guard = requireConfirm(params.confirm, 'auto_run_retry')
        if (guard) return guard
        const existing = await auto.runLogStore.getRunById(params.runId)
        await assertRunAccountsAgentUsable(existing, caller)
        const res = await auto.runExecutor.retryRun(params.runId, {
          caller: caller === 'agent' ? 'agent' : 'automation',
          waitForCompletion: Boolean(params.waitForCompletion),
        })
        return { ok: true, deduplicated: Boolean(res.deduplicated), run: res.run }
      }
      case 'resume_human_auth': {
        const guard = requireConfirm(params.confirm, 'auto_run_resume_human_auth')
        if (guard) return guard
        const existing = await auto.runLogStore.getRunById(params.runId)
        await assertRunAccountsAgentUsable(existing, caller)
        const res = await auto.runExecutor.resumeHumanAuth(params.runId, {
          caller: caller === 'agent' ? 'agent' : 'automation',
          waitForCompletion: Boolean(params.waitForCompletion),
        })
        return { ok: true, deduplicated: Boolean(res.deduplicated), run: res.run }
      }
      default:
        throw new SocialError('invalid-input', `Unknown automation runs action "${action}"`)
    }
  }

  async function manageAutoDicts(params = {}) {
    const auto = requireAutomation()
    const action = String(params.action || 'list').trim()

    switch (action) {
      case 'list': {
        const dicts = await auto.dictStore.list({ category: params.category })
        return { ok: true, dicts }
      }
      case 'get': {
        const dict = await auto.dictStore.getById(params.dictId)
        return { ok: true, dict }
      }
      case 'create': {
        const dict = await auto.dictStore.create({
          name: params.name,
          category: params.category,
          keywords: params.keywords,
          description: params.description,
        })
        return { ok: true, dict }
      }
      case 'update': {
        const patch = {}
        for (const key of ['name', 'category', 'keywords', 'description']) {
          if (params[key] !== undefined) patch[key] = params[key]
        }
        const dict = await auto.dictStore.update(params.dictId, patch)
        return { ok: true, dict }
      }
      case 'delete': {
        const guard = requireConfirm(params.confirm, 'auto_dict_delete')
        if (guard) return guard
        const res = await auto.dictStore.remove(params.dictId)
        return { ok: true, ...res }
      }
      default:
        throw new SocialError('invalid-input', `Unknown automation dicts action "${action}"`)
    }
  }

  return {
    manageAutoScripts,
    manageAutoPlans,
    manageAutoRuns,
    manageAutoDicts,
  }
}
