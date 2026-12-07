import { DropdownSelect } from 'dsh-ui-kit'
import { MEDIA_SCENARIOS, resolveScenarioBindings } from '../settings/runtime-mode.js'

/** Each saved choice affects one media consumption scenario only. */
export function ScenarioSelection({ t, scope, value, busy, setBusy, setError }) {
  const bindings = resolveScenarioBindings(value)
  const providers = Array.isArray(value.byokProviders) ? value.byokProviders : []
  const change = async (scenario, selected) => {
    if (!scope || typeof scope.set !== 'function' || busy) return
    setBusy(true)
    setError('')
    try {
      const current = scope.getSnapshot()?.value ?? value
      const binding = selected.startsWith('byok:')
        ? { channel: 'byok', provider: selected.slice(5) } : { channel: selected }
      await scope.set('scenarioBindings', { ...resolveScenarioBindings(current), [scenario]: binding })
    } catch (caught) { setError(caught instanceof Error ? caught.message : t('runtime.error')) }
    finally { setBusy(false) }
  }
  const visibleRows = MEDIA_SCENARIOS.map((scenario) => {
    const binding = bindings[scenario]
    const selected = binding.channel === 'byok' ? `byok:${binding.provider}` : binding.channel
    const options = [{ value: 'official', label: t('runtime.official') }]
    for (const provider of providers) {
      if (provider.saveState !== 'pending' && provider.models?.[scenario] && provider.capabilities?.includes(scenario)) {
        options.push({ value: `byok:${provider.provider}`, label: `${provider.provider} / ${provider.models[scenario]}` })
      }
    }
    if (!options.some((option) => option.value === selected)) {
      if (selected === 'pending') {
        options.push({ value: selected, label: t('runtime.needsConfirmation'), disabled: true })
      } else if (selected === 'agent') {
        options.push({ value: selected, label: `${t('runtime.agent')} (${t('models.unavailable')})`, disabled: true })
      } else if (selected.startsWith('byok:')) {
        const isPendingByok = providers.some(
          (provider) => `byok:${provider.provider}` === selected && provider.saveState === 'pending',
        )
        const rawName = selected.slice(5)
        options.push({
          value: selected,
          label: isPendingByok
            ? `${rawName} (${t('runtime.needsConfirmation')})`
            : `${rawName} (${t('models.unavailable')})`,
          disabled: true,
        })
      } else {
        options.push({ value: selected, label: `${selected} (${t('models.unavailable')})`, disabled: true })
      }
    }
    if (options.length <= 1) return null
    return { scenario, selected, options }
  }).filter(Boolean)

  if (visibleRows.length === 0) return null

  return (
    <div className="omnimux-models-card__group-card" data-omnimux-scenario-bindings="">
      {visibleRows.map(({ scenario, selected, options }) => (
        <div key={scenario} className="omnimux-models-card__row">
          <span className="omnimux-models-card__row-label">{t(`runtime.scenario.${scenario}`)}</span>
          <DropdownSelect id={`omnimux-scenario-${scenario}`} aria-label={t(`runtime.scenario.${scenario}`)}
            value={selected} options={options} disabled={busy}
            onChange={(next) => { void change(scenario, next) }} />
        </div>
      ))}
    </div>
  )
}
