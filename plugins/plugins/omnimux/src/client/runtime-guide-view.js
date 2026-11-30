import { CONSUMPTION_SCENARIOS, resolveScenarioBindings, resolveScenarioChoice } from '../settings/runtime-mode.js'

const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0

/**
 * Whether a legacy model source or a user-saved scenario has been configured.
 * Use the raw user layer to distinguish saved scenario bindings from schema defaults.
 * @param {unknown} settings
 * @param {unknown} [user]
 */
export function hasAnyChannelChoice(settings, user) {
  const input = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}
  if (nonEmpty(input.runtimeMode)) return true
  if (nonEmpty(input.runtimeAgentId)) return true
  if (Array.isArray(input.byokProviders) && input.byokProviders.length > 0) return true
  if (nonEmpty(input.runtimeKeyEndpoint)) return true
  const savedBindings = user && typeof user === 'object' ? user.scenarioBindings : undefined
  if (!savedBindings || typeof savedBindings !== 'object') return false
  const stored = { ...input, scenarioBindings: savedBindings }
  return CONSUMPTION_SCENARIOS.some(scenario => Object.hasOwn(savedBindings, scenario)
    && resolveScenarioChoice(stored, scenario).configured)
}

/** First-run configuration is not an exclusive runtime choice.
 * Official creation keeps its existing sign-in gate; pending scenarios are
 * displayed in settings without blocking other configured scenarios.
 * @param {unknown} settings
 */
export function describeRuntimeGuide(settings) {
  const bindings = resolveScenarioBindings(settings)
  return { visible: !hasAnyChannelChoice(settings), mode: '', pendingScenarios: Object.entries(bindings)
    .filter(([, binding]) => binding.channel === 'pending').map(([scenario]) => scenario) }
}
