import { installStageTracker } from './stage-tracker.js'
import { installWorkbenchTabTracker } from './tab-tracker.js'

export const name = 'omnimux-analytics'
export const inject = []

export const ANALYTICS_TAB_ID = 'omnimux-analytics:library'

/**
 * Headless telemetry entrypoint for usage metrics (legacy stage views +
 * active workbench Tab exposure/dwell). The user-facing multi-platform social
 * analytics dashboard lives in `omnimux-social`, so no sidebar row, tab, or
 * dictionary is mounted here.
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
  ctx.effect(
    () => installWorkbenchTabTracker({ target: window }),
    'omnimux-analytics: workbench tab tracker',
  )
}
