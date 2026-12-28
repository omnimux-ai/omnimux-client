import { installStageTracker } from './stage-tracker.js'

export const name = 'omnimux-analytics'
export const inject = []

export const ANALYTICS_TAB_ID = 'omnimux-analytics:library'

/**
 * Headless telemetry entrypoint for usage metrics (tool calls + top-level stage views).
 * The user-facing multi-platform social analytics dashboard has been absorbed into
 * `omnimux-social` (`tabAnalytics`), so no standalone sidebar row, tab, or dictionary is mounted here.
 *
 * @param {{
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  ctx.effect(
    () => installStageTracker({ target: window }),
    'omnimux-analytics: first-level page tracker',
  )
}
