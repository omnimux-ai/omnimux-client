/**
 * Quit-time inspection of interruptible work and armed scheduled reminders for the Electron shell, as upstream
 * Desktop's Host answers it (`apps/desktop-host/src/quit-inspection.ts` with the active-work rule of its
 * `update-tasks.ts`).
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-schedule'

/** What quitting the Host now would affect. */
export interface DesktopQuitInspection {
  /** Running agents, queued messages and live jobs, by upstream Desktop's update-restart rule. */
  readonly activeTasks: boolean
  /** An armed reminder in a loaded session, or anywhere in the Host when preparing an update. */
  readonly scheduledTasks: boolean
}

/**
 * Whether stopping the Host now would interrupt work: a generating or tool-running
 * agent (including subagents and turns waiting for approval), queued inbox
 * messages, or a running or stopping background job.
 * @param liveAgents - Current agent roster.
 * @param jobs - Job registry queried for the global roster and each agent's own jobs.
 * @returns true when any of those conditions holds.
 */
export function hasDesktopActiveTasks(liveAgents: ReturnType<Context['agents']['list']>, jobs: Context['jobs']): boolean {
  return liveAgents.some(agent => agent.status === 'running'
    || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)
    || [undefined, ...liveAgents].some(agent => jobs.list(agent?.id)
      .some(job => job.status === 'running' || job.status === 'stopping'))
}

/**
 * Register the quit inspector on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal makes the inspector reject.
 * @returns Inspector reporting active tasks and reminders. Update handoff inspects the Host-wide
 *   catalog because a timer can activate a Session while the HTTP admission lock is held.
 */
export function installDesktopQuitInspection(ctx: Context): (forUpdate?: boolean) => Promise<DesktopQuitInspection> {
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  return async (forUpdate = false) => {
    if (stopped) throw new Error('desktop quit: Host is stopping')
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop quit: task services are unavailable')
    if (forUpdate) {
      const schedule = ctx.get('schedule')
      const scheduledTasks = schedule !== undefined && (await schedule.list({ active: true, limit: 1 })).total > 0
      if (stopped) throw new Error('desktop quit: Host is stopping')
      return { activeTasks: hasDesktopActiveTasks(agents.list(), jobs), scheduledTasks }
    }
    const liveAgents = agents.list()
    const activeTasks = hasDesktopActiveTasks(liveAgents, jobs)
    let scheduledTasks = false
    for (const agent of liveAgents) {
      const activity = await ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
      if (activity.some(entry => entry.kind === 'schedule')) { scheduledTasks = true; break }
    }
    return { activeTasks, scheduledTasks }
  }
}
