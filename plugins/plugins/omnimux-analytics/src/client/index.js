import { NS, en, zh } from './locales.js'
import { installStageTracker } from './stage-tracker.js'

export const name = 'omnimux-analytics'
export const inject = ['slots', 'locale']

export const ANALYTICS_TAB_ID = 'omnimux-analytics:library'

/**
 * Headless telemetry entrypoint for usage metrics (tool calls + top-level stage views).
 * The user-facing multi-platform social analytics dashboard has been absorbed into
 * `omnimux-social` (`tabAnalytics`), so no standalone sidebar row or tab is mounted here.
 *
 * @param {{
 *   locale: { register: Function, bind: Function },
 *   effect?: Function,
 * }} ctx
 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'omnimux-analytics: dictionaries')

  ctx.effect(
    () => installStageTracker({ target: window }),
    'omnimux-analytics: first-level page tracker',
  )
}
