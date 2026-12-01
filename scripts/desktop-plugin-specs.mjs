import { readPluginTiers } from '../app/scripts/plugin-tiers.mjs'

export function desktopPluginSpecs(dependencies) {
  const { infrastructure, preview, beta } = readPluginTiers()
  const isOmniMux = name => name.startsWith('omnimux')
  const expected = new Set([...infrastructure, ...preview, ...beta].filter(isOmniMux))
  const specs = Object.entries(dependencies ?? {}).filter(([name]) => isOmniMux(name))
  for (const [name] of specs) {
    if (!expected.delete(name)) throw new Error(`unexpected desktop plugin dependency: ${name}`)
  }
  if (expected.size) throw new Error(`missing desktop plugin dependencies: ${[...expected].join(', ')}`)
  return specs.sort(([a], [b]) => a.localeCompare(b))
}
