#!/usr/bin/env node
/**
 * Deterministic static gate for official local CLI (ACP) model channels.
 *
 * Enforces Step 0 governance invariants from
 * `plugins/docs/contracts/local-agent-connection.md`:
 *   1. Every ACP entry in `cli-registry.js` declares `sessionMode`,
 *      `defaultContextWindow`, `maxPromptBytes`, `cleanupPolicy`, and `security`.
 *   2. Antigravity's `maxPromptBytes` stays <= 180 KiB (strictly below the
 *      empirically observed ~192 KiB silent tail-truncation limit).
 *   3. The living contract documents implemented vs planned scope and names
 *      every registered ACP brand (`providerId`).
 *   4. `acp-cli.js` keeps `MAX_PROTOCOL_BYTES`, process-group cleanup, and does
 *      not advertise native `fs`/`terminal` capabilities.
 *   5. `acp-channel-contract.test.js` dynamically covers `KNOWN_AGENTS` and
 *      contains no hidden `.skip` / `skip: true` bypasses.
 *
 * Usage:
 *   node plugins/scripts/verify-local-cli-acp-contract.mjs
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { KNOWN_AGENTS } from '../plugins/omnimux/src/agents/cli-registry.js'

export const ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING = 180 * 1024
export const MIN_CONTEXT_WINDOW = 32_000
export const MAX_CONTEXT_WINDOW = 2_000_000
export const MIN_PROMPT_BYTES = 32 * 1024
export const MAX_PROMPT_BYTES = 4 * 1024 * 1024
export const MIN_IDLE_TIMEOUT_MS = 30_000
export const MAX_IDLE_TIMEOUT_MS = 60 * 60_000
export const VALID_SESSION_MODES = Object.freeze(['stateless-replay', 'stateful-delta'])

const CONTRACT_SECTION_HEADING = '## 有状态本地 ACP 模型通道契约'
const KEBAB_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SAFE_CLI_FLAG_RE = /^(?:--safe-mode|--sandbox|--permission-mode)$/

const DEFAULT_PLUGINS_ROOT = fileURLToPath(new URL('..', import.meta.url))

function stripJsComments(source) {
  return String(source ?? '').replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) => ' '.repeat(match.length),
  )
}

function isPositiveIntInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

function hasSafeModeConstraint(acp) {
  if (Array.isArray(acp.safeModes) && acp.safeModes.length > 0) return true
  if (acp.requireSafeMode === true) return true
  if (Array.isArray(acp.args) && acp.args.some((arg) => SAFE_CLI_FLAG_RE.test(String(arg)))) return true
  return false
}

export function validateAcpRegistryEntries(agents = KNOWN_AGENTS) {
  const errors = []
  const list = Array.isArray(agents) ? agents : []
  const acpAgents = list.filter((agent) => agent && typeof agent === 'object' && agent.acp != null)
  if (acpAgents.length === 0) {
    errors.push('cli-registry: no ACP agents registered')
    return { errors, acpAgents }
  }

  const seenProviderIds = new Set()
  for (const agent of acpAgents) {
    const label = String(agent.id || agent.name || 'unknown-agent')
    const acp = agent.acp
    if (!acp || typeof acp !== 'object') {
      errors.push(`cli-registry[${label}]: acp descriptor must be an object`)
      continue
    }

    if (typeof acp.providerId !== 'string' || !KEBAB_ID_RE.test(acp.providerId)) {
      errors.push(`cli-registry[${label}]: acp.providerId must be a non-empty kebab-case string`)
    } else if (seenProviderIds.has(acp.providerId)) {
      errors.push(`cli-registry[${label}]: duplicate acp.providerId "${acp.providerId}"`)
    } else {
      seenProviderIds.add(acp.providerId)
    }

    if (!Array.isArray(acp.args) || acp.args.length === 0 || !acp.args.every((arg) => typeof arg === 'string' && arg.length > 0)) {
      errors.push(`cli-registry[${label}]: acp.args must be a non-empty array of non-empty strings`)
    }

    if (!VALID_SESSION_MODES.includes(acp.sessionMode)) {
      errors.push(`cli-registry[${label}]: acp.sessionMode must be one of ${VALID_SESSION_MODES.join(', ')}`)
    }

    if (!isPositiveIntInRange(acp.defaultContextWindow, MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW)) {
      errors.push(
        `cli-registry[${label}]: acp.defaultContextWindow must be an integer in [${MIN_CONTEXT_WINDOW}, ${MAX_CONTEXT_WINDOW}]`,
      )
    }

    if (!isPositiveIntInRange(acp.maxPromptBytes, MIN_PROMPT_BYTES, MAX_PROMPT_BYTES)) {
      errors.push(
        `cli-registry[${label}]: acp.maxPromptBytes must be an integer in [${MIN_PROMPT_BYTES}, ${MAX_PROMPT_BYTES}]`,
      )
    } else if (agent.id === 'antigravity' && acp.maxPromptBytes > ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING) {
      errors.push(
        `cli-registry[antigravity]: acp.maxPromptBytes (${acp.maxPromptBytes}) exceeds ${ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING} bytes (180 KiB safety ceiling below ~192 KiB silent tail truncation)`,
      )
    }

    const cleanup = acp.cleanupPolicy
    if (!cleanup || typeof cleanup !== 'object') {
      errors.push(`cli-registry[${label}]: acp.cleanupPolicy is required`)
    } else {
      if (!isPositiveIntInRange(cleanup.idleTimeoutMs, MIN_IDLE_TIMEOUT_MS, MAX_IDLE_TIMEOUT_MS)) {
        errors.push(
          `cli-registry[${label}]: acp.cleanupPolicy.idleTimeoutMs must be an integer in [${MIN_IDLE_TIMEOUT_MS}, ${MAX_IDLE_TIMEOUT_MS}]`,
        )
      }
      if (cleanup.killProcessGroup !== true) {
        errors.push(`cli-registry[${label}]: acp.cleanupPolicy.killProcessGroup must be true`)
      }
    }

    const security = acp.security
    if (!security || typeof security !== 'object') {
      errors.push(`cli-registry[${label}]: acp.security is required`)
    } else {
      if (security.allowNativeFs !== false) {
        errors.push(`cli-registry[${label}]: acp.security.allowNativeFs must be false`)
      }
      if (security.allowNativeTerminal !== false) {
        errors.push(`cli-registry[${label}]: acp.security.allowNativeTerminal must be false`)
      }
      if (security.safeModeEnforced !== true) {
        errors.push(`cli-registry[${label}]: acp.security.safeModeEnforced must be true`)
      }
    }

    if (!hasSafeModeConstraint(acp)) {
      errors.push(
        `cli-registry[${label}]: ACP entry must enforce safe mode via safeModes, requireSafeMode: true, or CLI safe flags`,
      )
    }
  }

  return { errors, acpAgents }
}

function extractContractSection(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === CONTRACT_SECTION_HEADING)
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

export function validateAcpContractDoc(markdown, acpAgents) {
  const errors = []
  const section = extractContractSection(markdown)
  if (section === null) {
    errors.push(`contract-doc: missing required section "${CONTRACT_SECTION_HEADING}"`)
    return errors
  }

  if (!section.includes('当前已实现')) {
    errors.push('contract-doc: stateful ACP contract section must distinguish "当前已实现"')
  }
  if (!section.includes('规划中')) {
    errors.push('contract-doc: stateful ACP contract section must distinguish "规划中"')
  }
  if (!section.includes('192') || !section.includes('180')) {
    errors.push('contract-doc: stateful ACP contract section must document the 192 KiB cliff and 180 KiB guard')
  }
  if (!section.includes('contextWindow') && !section.includes('上下文容量')) {
    errors.push('contract-doc: stateful ACP contract section must document contextWindow / 上下文容量')
  }

  for (const agent of acpAgents) {
    const providerId = agent?.acp?.providerId
    const id = agent?.id
    if (providerId && !section.includes(providerId)) {
      errors.push(`contract-doc: missing registered ACP providerId "${providerId}" (${id})`)
    }
    if (id && !section.includes(`\`${id}\``) && !section.includes(id)) {
      errors.push(`contract-doc: missing registered ACP brand id "${id}"`)
    }
  }

  return errors
}

export function validateAcpAdapterSecurityBoundaries(adapterSource) {
  const errors = []
  const code = stripJsComments(adapterSource)

  if (!/\bconst\s+MAX_PROTOCOL_BYTES\b/.test(code) || (code.match(/\bMAX_PROTOCOL_BYTES\b/g) || []).length < 2) {
    errors.push('acp-cli: MAX_PROTOCOL_BYTES must be declared and enforced on protocol I/O')
  }
  if (!/\bfunction\s+signalChildTree\b/.test(code)) {
    errors.push('acp-cli: process-group termination helper signalChildTree must remain present')
  }
  if (!/\bclientCapabilities\s*:\s*\{\s*\}/.test(code)) {
    errors.push('acp-cli: initialize must send empty clientCapabilities ({}) without advertising native fs/terminal')
  }
  if (/\b(?:readTextFile|writeTextFile|terminal)\s*:\s*true\b/.test(code)) {
    errors.push('acp-cli: must not enable native readTextFile, writeTextFile, or terminal capabilities')
  }

  return errors
}

export function validateContractTestSuite(testSource) {
  const errors = []
  const code = stripJsComments(testSource)

  if (!/\bKNOWN_AGENTS\b/.test(code)) {
    errors.push('acp-channel-contract.test.js: must iterate KNOWN_AGENTS so new ACP brands are automatically covered')
  }
  if (/\b(?:test|it|describe)\.skip\s*\(/.test(code) || /\bskip\s*:\s*true\b/.test(code)) {
    errors.push('acp-channel-contract.test.js: must not contain skipped tests (.skip or skip: true)')
  }

  return errors
}

export function runLocalCliAcpContractCheck({ pluginsRoot = DEFAULT_PLUGINS_ROOT, agents = KNOWN_AGENTS } = {}) {
  const { errors, acpAgents } = validateAcpRegistryEntries(agents)
  const contractPath = resolve(pluginsRoot, 'docs/contracts/local-agent-connection.md')
  const adapterPath = resolve(pluginsRoot, 'plugins/omnimux/src/agents/acp-cli.js')
  const contractTestPath = resolve(pluginsRoot, 'plugins/omnimux/src/agents/acp-channel-contract.test.js')

  let contractMarkdown = ''
  let adapterSource = ''
  let contractTestSource = ''

  try {
    contractMarkdown = readFileSync(contractPath, 'utf8')
  } catch (error) {
    errors.push(`contract-doc: failed to read local-agent-connection.md (${error?.code || error?.message})`)
  }
  try {
    adapterSource = readFileSync(adapterPath, 'utf8')
  } catch (error) {
    errors.push(`acp-cli: failed to read acp-cli.js (${error?.code || error?.message})`)
  }
  try {
    contractTestSource = readFileSync(contractTestPath, 'utf8')
  } catch (error) {
    errors.push(`acp-channel-contract.test.js: failed to read contract test suite (${error?.code || error?.message})`)
  }

  if (contractMarkdown) errors.push(...validateAcpContractDoc(contractMarkdown, acpAgents))
  if (adapterSource) errors.push(...validateAcpAdapterSecurityBoundaries(adapterSource))
  if (contractTestSource) errors.push(...validateContractTestSuite(contractTestSource))

  return {
    ok: errors.length === 0,
    errors,
    acpAgentIds: acpAgents.map((agent) => agent.id),
  }
}

const isDirectRun = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  : false

if (isDirectRun) {
  const result = runLocalCliAcpContractCheck()
  if (!result.ok) {
    console.error('verify-local-cli-acp-contract: FAILED')
    for (const err of result.errors) console.error(`  - ${err}`)
    process.exit(1)
  }
  console.log(
    `verify-local-cli-acp-contract: OK (${result.acpAgentIds.length} ACP brands: ${result.acpAgentIds.join(', ')})`,
  )
}
