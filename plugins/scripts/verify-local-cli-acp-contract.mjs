#!/usr/bin/env node
/**
 * Deterministic static gate for official local CLI (ACP) model channels.
 *
 * Enforces Step 0 governance invariants from
 * `plugins/docs/contracts/local-agent-connection.md`:
 *   1. Every ACP entry in `cli-registry.js` declares `sessionMode`,
 *      `defaultContextWindow`, `maxPromptBytes`, `cleanupPolicy`, and `security`.
 *   2. Antigravity's `maxPromptBytes` stays <= 180 KiB (strictly below the
 *      empirically observed ~192 KiB silent tail-truncation limit), whether
 *      keyed by `agent.id === 'antigravity'` or `acp.providerId === 'antigravity-cli'`.
 *   3. The living contract documents implemented vs planned scope and names
 *      every registered ACP brand (`id` and `providerId`).
 *   4. `acp-cli.js` enforces `MAX_PROTOCOL_BYTES`, keeps process-group cleanup,
 *      cancels permission requests, and sends empty `clientCapabilities: {}` on
 *      `initialize` without enabling native `fs`/`terminal` capabilities.
 *   5. Stateful runtime siblings (`acp-session-pool.js`, `acp-session-store.js`,
 *      `acp-prompt-budget.js`, when present) perform zero sync `fs.*Sync` I/O,
 *      and `acp-session-pool.js` preserves empty `clientCapabilities: {}`,
 *      cancels permission requests, enforces protocol byte limits, and uses
 *      `signalChildTree`.
 *   6. `acp-channel-contract.test.js` imports and iterates `KNOWN_AGENTS` and
 *      contains no skipped, focused, or todo tests.
 *
 * Usage:
 *   node plugins/scripts/verify-local-cli-acp-contract.mjs
 */

import { existsSync, readFileSync } from 'node:fs'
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
export const SAFE_PERMISSION_MODES = Object.freeze(['plan', 'ask', 'read-only'])

const CONTRACT_SECTION_HEADING = '## 有状态本地 ACP 模型通道契约'
const KEBAB_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SAFE_STANDALONE_CLI_FLAGS = new Set(['--safe-mode', '--sandbox'])
const REGEX_PRECEDING_KEYWORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'new', 'yield', 'await', 'else', 'do'])
const DEFAULT_PLUGINS_ROOT = fileURLToPath(new URL('..', import.meta.url))

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function canStartRegex(prevSignificant) {
  if (!prevSignificant) return true
  if (prevSignificant.type === 'punct') {
    return '([,{;:?=!&|+-*%^~<>'.includes(prevSignificant.value)
  }
  if (prevSignificant.type === 'word') {
    return REGEX_PRECEDING_KEYWORDS.has(prevSignificant.value)
  }
  return false
}

/**
 * Single-pass JS/ESM lexer preserving offsets while masking comments and
 * optionally masking string/template/regex literal bodies.
 */
export function scanJsSource(source) {
  const text = String(source ?? '')
  const codeChars = text.split('')
  const noStringChars = text.split('')
  const len = text.length
  let i = 0
  let prev = null
  const templateBraceDepths = []

  const maskRange = (start, end, target) => {
    for (let k = start; k < end; k += 1) {
      if (target[k] !== '\n' && target[k] !== '\r') target[k] = ' '
    }
  }

  while (i < len) {
    const ch = text[i]
    const next = text[i + 1]

    if (ch === '/' && next === '/') {
      const start = i
      i += 2
      while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1
      maskRange(start, i, codeChars)
      maskRange(start, i, noStringChars)
      continue
    }

    if (ch === '/' && next === '*') {
      const start = i
      i += 2
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i = i < len ? i + 2 : len
      maskRange(start, i, codeChars)
      maskRange(start, i, noStringChars)
      continue
    }

    if (ch === '\'' || ch === '"') {
      const quote = ch
      const start = i
      i += 1
      while (i < len) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      maskRange(start + 1, Math.max(start + 1, i - 1), noStringChars)
      prev = { type: 'literal', value: quote }
      continue
    }

    if (ch === '`') {
      const start = i
      i += 1
      let closed = false
      while (i < len) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === '$' && text[i + 1] === '{') {
          maskRange(start + 1, i, noStringChars)
          templateBraceDepths.push(0)
          i += 2
          prev = { type: 'punct', value: '{' }
          closed = true
          break
        }
        if (text[i] === '`') {
          i += 1
          maskRange(start + 1, Math.max(start + 1, i - 1), noStringChars)
          prev = { type: 'literal', value: '`' }
          closed = true
          break
        }
        i += 1
      }
      if (!closed) maskRange(start + 1, len, noStringChars)
      continue
    }

    if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1
      prev = { type: 'punct', value: '{' }
      i += 1
      continue
    }

    if (ch === '}' && templateBraceDepths.length > 0) {
      const depth = templateBraceDepths[templateBraceDepths.length - 1]
      if (depth > 0) {
        templateBraceDepths[templateBraceDepths.length - 1] = depth - 1
        prev = { type: 'punct', value: '}' }
        i += 1
        continue
      }
      // Resume scanning the enclosing template literal segment.
      templateBraceDepths.pop()
      const start = i + 1
      i += 1
      let resumed = false
      while (i < len) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === '$' && text[i + 1] === '{') {
          maskRange(start, i, noStringChars)
          templateBraceDepths.push(0)
          i += 2
          prev = { type: 'punct', value: '{' }
          resumed = true
          break
        }
        if (text[i] === '`') {
          maskRange(start, i, noStringChars)
          i += 1
          prev = { type: 'literal', value: '`' }
          resumed = true
          break
        }
        i += 1
      }
      if (!resumed) maskRange(start, len, noStringChars)
      continue
    }

    if (ch === '/' && canStartRegex(prev)) {
      const start = i
      i += 1
      let inClass = false
      while (i < len && text[i] !== '\n' && text[i] !== '\r') {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === '[') inClass = true
        else if (text[i] === ']') inClass = false
        else if (text[i] === '/' && !inClass) {
          i += 1
          while (i < len && /[a-z]/i.test(text[i])) i += 1
          break
        }
        i += 1
      }
      maskRange(start + 1, Math.max(start + 1, i - 1), noStringChars)
      prev = { type: 'literal', value: '/' }
      continue
    }

    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i
      i += 1
      while (i < len && /[A-Za-z0-9_$]/.test(text[i])) i += 1
      prev = { type: 'word', value: text.slice(start, i) }
      continue
    }

    if (/[0-9]/.test(ch)) {
      while (i < len && /[0-9_a-fA-FxXoObBn.]/.test(text[i])) i += 1
      prev = { type: 'number', value: '0' }
      continue
    }

    prev = { type: 'punct', value: ch }
    i += 1
  }

  return {
    codeOnly: codeChars.join(''),
    codeWithoutStrings: noStringChars.join(''),
  }
}

function isPositiveIntInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

function hasUnsafePermissionModeArg(args) {
  if (!Array.isArray(args)) return null
  for (let i = 0; i < args.length; i += 1) {
    const arg = String(args[i] ?? '')
    if (arg === '--permission-mode') {
      const val = i + 1 < args.length ? String(args[i + 1] ?? '') : ''
      if (!SAFE_PERMISSION_MODES.includes(val)) return val || '(missing value)'
    } else if (arg.startsWith('--permission-mode=')) {
      const val = arg.slice('--permission-mode='.length)
      if (!SAFE_PERMISSION_MODES.includes(val)) return val || '(missing value)'
    }
  }
  return null
}

function hasSafeModeConstraint(acp) {
  if (Array.isArray(acp.safeModes) && acp.safeModes.length > 0) return true
  if (acp.requireSafeMode === true) return true
  if (!Array.isArray(acp.args)) return false
  if (acp.args.some((arg) => SAFE_STANDALONE_CLI_FLAGS.has(String(arg)))) return true
  for (let i = 0; i < acp.args.length; i += 1) {
    const arg = String(acp.args[i] ?? '')
    if (arg === '--permission-mode' && i + 1 < acp.args.length && SAFE_PERMISSION_MODES.includes(String(acp.args[i + 1]))) {
      return true
    }
    if (arg.startsWith('--permission-mode=') && SAFE_PERMISSION_MODES.includes(arg.slice('--permission-mode='.length))) {
      return true
    }
  }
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
    } else {
      const badPerm = hasUnsafePermissionModeArg(acp.args)
      if (badPerm !== null) {
        errors.push(
          `cli-registry[${label}]: acp.args --permission-mode must be one of ${SAFE_PERMISSION_MODES.join(', ')} (got ${badPerm})`,
        )
      }
    }

    if (!VALID_SESSION_MODES.includes(acp.sessionMode)) {
      errors.push(`cli-registry[${label}]: acp.sessionMode must be one of ${VALID_SESSION_MODES.join(', ')}`)
    }

    if (!isPositiveIntInRange(acp.defaultContextWindow, MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW)) {
      errors.push(
        `cli-registry[${label}]: acp.defaultContextWindow must be an integer in [${MIN_CONTEXT_WINDOW}, ${MAX_CONTEXT_WINDOW}]`,
      )
    }

    const isAntigravity = agent.id === 'antigravity' || acp.providerId === 'antigravity-cli'
    if (!isPositiveIntInRange(acp.maxPromptBytes, MIN_PROMPT_BYTES, MAX_PROMPT_BYTES)) {
      errors.push(
        `cli-registry[${label}]: acp.maxPromptBytes must be an integer in [${MIN_PROMPT_BYTES}, ${MAX_PROMPT_BYTES}]`,
      )
    } else if (isAntigravity && acp.maxPromptBytes > ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING) {
      errors.push(
        `cli-registry[${label}]: acp.maxPromptBytes (${acp.maxPromptBytes}) exceeds ${ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING} bytes (180 KiB safety ceiling below ~192 KiB silent tail truncation)`,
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
        `cli-registry[${label}]: ACP entry must enforce safe mode via safeModes, requireSafeMode: true, or safe CLI flags`,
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

function containsWholeToken(text, token) {
  const re = new RegExp(`(?<![a-z0-9-])${escapeRegExp(token)}(?![a-z0-9-])`, 'i')
  return re.test(text)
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
    if (providerId && !containsWholeToken(section, providerId)) {
      errors.push(`contract-doc: missing registered ACP providerId "${providerId}" (${id})`)
    }
    if (id && !containsWholeToken(section, id)) {
      errors.push(`contract-doc: missing registered ACP brand id "${id}"`)
    }
  }

  return errors
}

function extractInitializeCallBody(codeOnly) {
  const match = /\bclient\.call\(\s*['"]initialize['"]\s*,\s*\{/.exec(codeOnly)
  if (!match) return null
  const openBrace = match.index + match[0].length - 1
  let depth = 0
  for (let i = openBrace; i < codeOnly.length; i += 1) {
    if (codeOnly[i] === '{') depth += 1
    else if (codeOnly[i] === '}') {
      depth -= 1
      if (depth === 0) return codeOnly.slice(openBrace, i + 1)
    }
  }
  return null
}

function hasSyncFsCall(codeOnly, codeWithoutStrings) {
  if (/\bfrom\s+['"](?:node:)?fs['"]/.test(codeOnly) || /\brequire\(\s*['"](?:node:)?fs['"]\s*\)/.test(codeOnly)) {
    return "import from 'node:fs' (use 'node:fs/promises')"
  }
  const match = /\b(?:readFileSync|writeFileSync|appendFileSync|mkdirSync|rmSync|rmdirSync|unlinkSync|renameSync|existsSync|statSync|lstatSync|fstatSync|statfsSync|readdirSync|opendirSync|realpathSync|mkdtempSync|accessSync|openSync|closeSync|readSync|writeSync|copyFileSync|cpSync|chmodSync|chownSync|symlinkSync|linkSync|readlinkSync|truncateSync|fsyncSync|fdatasyncSync|utimesSync|globSync)\s*\(|\bfs\.[A-Za-z]+Sync\s*\(/.exec(codeWithoutStrings)
  return match ? match[0].trim() : null
}

function hasPermissionCancelHandler(codeOnly) {
  const re = /['"]session\/request_permission['"][\s\S]{0,260}?outcome\s*:\s*\{\s*outcome\s*:\s*['"]cancelled['"]\s*\}/
  return re.test(codeOnly)
}

export function validateAcpAdapterSecurityBoundaries(adapterSource) {
  const errors = []
  const { codeOnly, codeWithoutStrings } = scanJsSource(adapterSource)

  if (!/\bconst\s+MAX_PROTOCOL_BYTES\s*=\s*[0-9_*\s]+/.test(codeWithoutStrings)
    || !/>\s*MAX_PROTOCOL_BYTES\b/.test(codeWithoutStrings)) {
    errors.push('acp-cli: MAX_PROTOCOL_BYTES must be declared as a numeric limit and enforced with a comparison guard')
  }
  if (!/\bfunction\s+signalChildTree\b/.test(codeWithoutStrings)) {
    errors.push('acp-cli: process-group termination helper signalChildTree must remain present')
  }

  const initBody = extractInitializeCallBody(codeOnly)
  if (!initBody || !/\bclientCapabilities\s*:\s*\{\s*\}/.test(initBody)) {
    errors.push('acp-cli: initialize call must send empty clientCapabilities ({}) without advertising native fs/terminal')
  }
  if (!hasPermissionCancelHandler(codeOnly)) {
    errors.push('acp-cli: must cancel incoming session/request_permission requests')
  }

  const syncCall = hasSyncFsCall(codeOnly, codeWithoutStrings)
  if (syncCall) {
    errors.push(`acp-cli: must not use synchronous filesystem I/O (${syncCall})`)
  }

  // Reject any non-false assignment to native fs/terminal capability flags anywhere in live code.
  for (const match of codeWithoutStrings.matchAll(/\b(readTextFile|writeTextFile|terminal)\s*:\s*([^,\}\n]+)/g)) {
    const value = match[2].trim()
    if (value !== 'false') {
      errors.push(`acp-cli: must not enable native capability ${match[1]}: ${value}`)
    }
  }

  return errors
}

export function validateAcpRuntimeModule(fileName, source) {
  const errors = []
  const { codeOnly, codeWithoutStrings } = scanJsSource(source)

  const syncCall = hasSyncFsCall(codeOnly, codeWithoutStrings)
  if (syncCall) {
    errors.push(`${fileName}: must not use synchronous filesystem I/O (${syncCall})`)
  }

  for (const match of codeWithoutStrings.matchAll(/\b(readTextFile|writeTextFile|terminal)\s*:\s*([^,\}\n]+)/g)) {
    const value = match[2].trim()
    if (value !== 'false') {
      errors.push(`${fileName}: must not enable native capability ${match[1]}: ${value}`)
    }
  }

  if (fileName === 'acp-session-pool.js') {
    const initBody = extractInitializeCallBody(codeOnly)
    if (!initBody || !/\bclientCapabilities\s*:\s*\{\s*\}/.test(initBody)) {
      errors.push(`${fileName}: initialize call must send empty clientCapabilities ({}) without advertising native fs/terminal`)
    }
    if (!hasPermissionCancelHandler(codeOnly)) {
      errors.push(`${fileName}: must cancel incoming session/request_permission requests`)
    }
    if (!/>\s*maxProtocolBytes\b/.test(codeWithoutStrings) && !/>\s*MAX_PROTOCOL_BYTES\b/.test(codeWithoutStrings)) {
      errors.push(`${fileName}: must enforce MAX_PROTOCOL_BYTES / maxProtocolBytes comparison guard`)
    }
    if (!/\bsignalChildTree\b/.test(codeWithoutStrings)) {
      errors.push(`${fileName}: must terminate process trees via signalChildTree`)
    }
  }

  return errors
}

export function validateContractTestSuite(testSource) {
  const errors = []
  const { codeOnly, codeWithoutStrings } = scanJsSource(testSource)

  if (!/\bimport\s*\{[^}]*\bKNOWN_AGENTS\b[^}]*\}\s*from\s*['"][^'"]*cli-registry\.js['"]/.test(codeOnly)
    || !/\bKNOWN_AGENTS\b/.test(codeWithoutStrings)) {
    errors.push('acp-channel-contract.test.js: must import and iterate KNOWN_AGENTS from cli-registry.js so new ACP brands are automatically covered')
  }
  if (/\b(?:test|it|describe|t)\.(?:skip|only|todo)\s*\(/.test(codeWithoutStrings)) {
    errors.push('acp-channel-contract.test.js: must not contain skipped, focused, or todo tests (.skip/.only/.todo)')
  }
  // Inspect skip/todo/only option entries including quoted/computed keys and shorthand flags.
  for (const match of codeOnly.matchAll(/(?:\[\s*['"](?:skip|todo|only)['"]\s*\]|\b(?:skip|todo|only))\s*:\s*([^,}\n]+)/g)) {
    const rawValue = match[1].trim()
    if (rawValue !== 'false') {
      errors.push(`acp-channel-contract.test.js: must not pass non-false skip, todo, or only test options (${match[0].trim()})`)
    }
  }
  if (/\{\s*(?:[^{}]*,\s*)?(?:skip|todo|only)\s*(?:,|\})/.test(codeWithoutStrings)) {
    errors.push('acp-channel-contract.test.js: must not use shorthand { skip }, { todo }, or { only } test options')
  }

  return errors
}

export function runLocalCliAcpContractCheck({ pluginsRoot = DEFAULT_PLUGINS_ROOT, agents = KNOWN_AGENTS } = {}) {
  const { errors, acpAgents } = validateAcpRegistryEntries(agents)
  const contractPath = resolve(pluginsRoot, 'docs/contracts/local-agent-connection.md')
  const agentsDir = resolve(pluginsRoot, 'plugins/omnimux/src/agents')
  const adapterPath = resolve(agentsDir, 'acp-cli.js')
  const contractTestPath = resolve(agentsDir, 'acp-channel-contract.test.js')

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

  const requireStatefulSiblings = acpAgents.some((agent) => agent?.acp?.sessionMode === 'stateful-delta')
  for (const fileName of ['acp-session-pool.js', 'acp-session-store.js', 'acp-prompt-budget.js']) {
    const filePath = resolve(agentsDir, fileName)
    if (!existsSync(filePath)) {
      if (requireStatefulSiblings) {
        errors.push(`${fileName}: required stateful runtime module is missing`)
      }
      continue
    }
    try {
      errors.push(...validateAcpRuntimeModule(fileName, readFileSync(filePath, 'utf8')))
    } catch (error) {
      errors.push(`${fileName}: failed to read runtime module (${error?.code || error?.message})`)
    }
  }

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
