/**
 * Minimum CLI version requirements for newly released Codex and Claude models.
 * Used to surface an inline update prompt and mark unavailable rows as locked
 * without blocking models that the live CLI already serves.
 */
import { isNewerVersion, parseVersion } from './updates.js'

export const CLI_MODEL_REQUIREMENTS = Object.freeze({
  claude: Object.freeze([
    Object.freeze({ id: 'claude-opus-5-6', name: 'Opus 5.6', minVersion: '2.1.354' }),
    Object.freeze({ id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', minVersion: '2.1.354' }),
    Object.freeze({ id: 'claude-fable-5-2', name: 'Fable 5.2', minVersion: '2.1.321' }),
    Object.freeze({ id: 'claude-haiku-5-5', name: 'Haiku 5.5', minVersion: '2.1.293' }),
    Object.freeze({ id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', minVersion: '2.1.284' }),
    Object.freeze({ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }),
  ]),
  codex: Object.freeze([
    Object.freeze({ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', minVersion: '0.177.3' }),
    Object.freeze({ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', minVersion: '0.169.1' }),
    Object.freeze({ id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', minVersion: '0.169.1' }),
    Object.freeze({ id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', minVersion: '0.165.0' }),
    Object.freeze({ id: 'gpt-6-luna', name: 'GPT-6-Luna', minVersion: '0.156.1' }),
  ]),
})

function formatSemver(parsed) {
  return parsed ? `${parsed.major}.${parsed.minor}.${parsed.patch}` : ''
}

function normalizeAvailableIds(availableModelIds) {
  const out = new Set()
  if (!availableModelIds) return out
  for (const item of availableModelIds) {
    const raw = typeof item === 'string' ? item : item?.id
    if (typeof raw === 'string' && raw.trim()) out.add(raw.trim().toLowerCase())
  }
  return out
}

/**
 * Evaluate locked models and required CLI version for `codex` or `claude`.
 * Returns `null` when no upgrade prompt applies or the installed version cannot be parsed.
 *
 * @param {string} agentId
 * @param {string} installedVersion
 * @param {Iterable<string | { id?: string }>} [availableModelIds]
 * @returns {{
 *   agentId: string,
 *   currentVersion: string,
 *   requiredVersion: string,
 *   lockedModels: Array<{ id: string, name: string, minVersion: string }>,
 * } | null}
 */
export function evaluateCliModelRequirements(agentId, installedVersion, availableModelIds = []) {
  const key = typeof agentId === 'string' ? agentId.trim().toLowerCase() : ''
  const requirements = Object.hasOwn(CLI_MODEL_REQUIREMENTS, key) ? CLI_MODEL_REQUIREMENTS[key] : null
  if (!requirements || requirements.length === 0) return null

  const currentParsed = parseVersion(installedVersion)
  if (!currentParsed) return null
  const currentVersion = formatSemver(currentParsed)
  const available = normalizeAvailableIds(availableModelIds)

  const lockedModels = []
  let requiredVersion = ''
  for (const req of requirements) {
    if (available.has(req.id.toLowerCase())) continue
    if (!isNewerVersion(req.minVersion, currentVersion)) continue
    lockedModels.push({ id: req.id, name: req.name, minVersion: req.minVersion })
    if (!requiredVersion || isNewerVersion(req.minVersion, requiredVersion)) {
      requiredVersion = req.minVersion
    }
  }

  if (lockedModels.length === 0) return null
  return {
    agentId: key,
    currentVersion,
    requiredVersion,
    lockedModels,
  }
}
