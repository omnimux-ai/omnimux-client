import { createKeywordDictStore } from './dict-store.js'
import { createPlanScheduler } from './plan-scheduler.js'
import { createPlanStore } from './plan-store.js'
import { createRunExecutor } from './run-executor.js'
import { createRunLogStore } from './run-log-store.js'
import { createDefaultScriptRegistry } from './script-registry.js'

/**
 * Assemble the self-contained local automation subsystem (registry, dict/plan/run stores, executor, scheduler).
 */
export function createSocialAutomationSubsystem({
  paths,
  accountsStore,
  devicesStore,
  deviceDriver,
  riskController,
  progressHub = null,
  logger,
  now = () => Date.now(),
  scriptRegistry: providedRegistry,
  dictStore: providedDictStore,
  planStore: providedPlanStore,
  runLogStore: providedRunLogStore,
  maxTimerSliceMs,
} = {}) {
  const scriptRegistry = providedRegistry ?? createDefaultScriptRegistry()
  const planStore = providedPlanStore ?? createPlanStore({ paths, now })
  const dictStore =
    providedDictStore ??
    createKeywordDictStore({
      paths,
      now,
      isDictReferenced: (dictId) => planStore.findByDictId(dictId),
    })
  const runLogStore = providedRunLogStore ?? createRunLogStore({ paths, now })

  const runExecutor = createRunExecutor({
    scriptRegistry,
    runLogStore,
    dictStore,
    accountsStore,
    devicesStore,
    deviceDriver,
    riskController,
    progressHub,
    logger,
    now,
  })

  const planScheduler = createPlanScheduler({
    planStore,
    runExecutor,
    scriptRegistry,
    dictStore,
    accountsStore,
    logger,
    now,
    ...(maxTimerSliceMs !== undefined ? { maxTimerSliceMs } : {}),
  })

  let started = false
  let disposed = false

  async function start() {
    if (disposed || started) return { alreadyStarted: started, disposed }
    started = true
    const orphaned = await runLogStore.reconcileOrphanedRuns()
    if (disposed) return { aborted: true, orphaned }
    const schedulerResult = await planScheduler.start()
    return {
      ok: true,
      orphaned,
      scheduler: schedulerResult,
    }
  }

  async function dispose({ waitMs = 2000 } = {}) {
    disposed = true
    await planScheduler.stop()
    await runExecutor.dispose({ waitMs })
    return { ok: true }
  }

  return {
    scriptRegistry,
    dictStore,
    planStore,
    runLogStore,
    runExecutor,
    planScheduler,
    start,
    dispose,
  }
}
