import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING,
  runLocalCliAcpContractCheck,
  validateAcpAdapterSecurityBoundaries,
  validateAcpContractDoc,
  validateAcpRegistryEntries,
  validateContractTestSuite,
} from './verify-local-cli-acp-contract.mjs'

function validAgent(overrides = {}) {
  return {
    id: 'fixture',
    name: 'Fixture CLI',
    acp: {
      providerId: 'fixture-cli',
      args: ['acp', '--sandbox'],
      safeModes: ['plan'],
      sessionMode: 'stateless-replay',
      defaultContextWindow: 128_000,
      maxPromptBytes: 180 * 1024,
      cleanupPolicy: { idleTimeoutMs: 600_000, killProcessGroup: true },
      security: { allowNativeFs: false, allowNativeTerminal: false, safeModeEnforced: true },
      ...overrides,
    },
  }
}

test('real repository passes Step 0 local CLI ACP governance gate', () => {
  const result = runLocalCliAcpContractCheck()
  assert.equal(result.ok, true, result.errors.join('\n'))
  assert.deepEqual([...result.acpAgentIds].sort(), ['antigravity', 'cursor', 'grok', 'qwen'])
})

test('validateAcpRegistryEntries rejects missing contextWindow, invalid sessionMode, missing maxPromptBytes, and duplicate providerId', () => {
  const missingWindow = validAgent({ defaultContextWindow: undefined })
  assert.match(validateAcpRegistryEntries([missingWindow]).errors.join('\n'), /defaultContextWindow/)

  const tinyWindow = validAgent({ defaultContextWindow: 1024 })
  assert.match(validateAcpRegistryEntries([tinyWindow]).errors.join('\n'), /defaultContextWindow/)

  const missingBytes = validAgent({ maxPromptBytes: undefined })
  assert.match(validateAcpRegistryEntries([missingBytes]).errors.join('\n'), /maxPromptBytes/)

  const badMode = validAgent({ sessionMode: 'yolo-replay' })
  assert.match(validateAcpRegistryEntries([badMode]).errors.join('\n'), /sessionMode/)

  const dupA = validAgent({ providerId: 'dup-cli' })
  const dupB = { ...validAgent({ providerId: 'dup-cli' }), id: 'fixture-b' }
  assert.match(validateAcpRegistryEntries([dupA, dupB]).errors.join('\n'), /duplicate acp\.providerId/)
})

test('validateAcpRegistryEntries enforces Antigravity 180 KiB prompt ceiling below 192 KiB truncation cliff', () => {
  const overCeiling = { ...validAgent({ maxPromptBytes: 192 * 1024 }), id: 'antigravity' }
  const errors192 = validateAcpRegistryEntries([overCeiling]).errors
  assert.ok(errors192.some((msg) => msg.includes(String(ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING))))

  const overCeiling256 = { ...validAgent({ maxPromptBytes: 256 * 1024 }), id: 'antigravity' }
  assert.ok(validateAcpRegistryEntries([overCeiling256]).errors.some((msg) => msg.includes('180 KiB')))

  const exactCeiling = { ...validAgent({ maxPromptBytes: 180 * 1024 }), id: 'antigravity' }
  assert.deepEqual(validateAcpRegistryEntries([exactCeiling]).errors, [])
})

test('validateAcpRegistryEntries rejects unsafe cleanup and native fs/terminal capability flags', () => {
  const noKillGroup = validAgent({ cleanupPolicy: { idleTimeoutMs: 600_000, killProcessGroup: false } })
  assert.match(validateAcpRegistryEntries([noKillGroup]).errors.join('\n'), /killProcessGroup/)

  const allowFs = validAgent({ security: { allowNativeFs: true, allowNativeTerminal: false, safeModeEnforced: true } })
  assert.match(validateAcpRegistryEntries([allowFs]).errors.join('\n'), /allowNativeFs/)

  const allowTerm = validAgent({ security: { allowNativeFs: false, allowNativeTerminal: true, safeModeEnforced: true } })
  assert.match(validateAcpRegistryEntries([allowTerm]).errors.join('\n'), /allowNativeTerminal/)

  const noSafeGuard = validAgent({ args: ['acp'], safeModes: [], requireSafeMode: false })
  assert.match(validateAcpRegistryEntries([noSafeGuard]).errors.join('\n'), /safe mode/)
})

test('validateAcpContractDoc catches missing brand entries and missing implemented/planned markers', () => {
  const validDoc = [
    '## 有状态本地 ACP 模型通道契约',
    '### 当前已实现',
    '覆盖 `fixture` (`fixture-cli`)，192 KiB 崖壁对应 180 KiB 上限，声明 contextWindow。',
    '### 规划中',
    '后续切换为有状态增量模式。',
  ].join('\n')
  const agents = [validAgent()]
  assert.deepEqual(validateAcpContractDoc(validDoc, agents), [])

  const missingBrand = validateAcpContractDoc(validDoc, [...agents, { id: 'newbrand', acp: { providerId: 'newbrand-cli' } }])
  assert.ok(missingBrand.some((msg) => msg.includes('newbrand-cli')))

  const missingStatus = validateAcpContractDoc('## 有状态本地 ACP 模型通道契约\n`fixture` fixture-cli 192 180 contextWindow', agents)
  assert.ok(missingStatus.some((msg) => msg.includes('当前已实现')))
  assert.ok(missingStatus.some((msg) => msg.includes('规划中')))
})

test('validateAcpAdapterSecurityBoundaries and validateContractTestSuite reject capability leaks and skipped tests', () => {
  const cleanAdapter = [
    'const MAX_PROTOCOL_BYTES = 1024',
    'function check(n) { return n > MAX_PROTOCOL_BYTES }',
    'function signalChildTree(c, s) { c.kill(s) }',
    'const init = { protocolVersion: 1, clientCapabilities: {} }',
  ].join('\n')
  assert.deepEqual(validateAcpAdapterSecurityBoundaries(cleanAdapter), [])

  const leakyAdapter = cleanAdapter.replace('clientCapabilities: {}', 'clientCapabilities: { fs: { readTextFile: true }, terminal: true }')
  const leakyErrors = validateAcpAdapterSecurityBoundaries(leakyAdapter)
  assert.ok(leakyErrors.some((msg) => msg.includes('clientCapabilities')))
  assert.ok(leakyErrors.some((msg) => msg.includes('readTextFile')))

  const missingLimit = cleanAdapter.replace('const MAX_PROTOCOL_BYTES = 1024', 'const LIMIT = 1024')
  assert.ok(validateAcpAdapterSecurityBoundaries(missingLimit).some((msg) => msg.includes('MAX_PROTOCOL_BYTES')))

  assert.deepEqual(validateContractTestSuite('import { KNOWN_AGENTS } from "./cli-registry.js"\ntest("ok", () => {})'), [])
  assert.ok(validateContractTestSuite('test("ok", () => {})').some((msg) => msg.includes('KNOWN_AGENTS')))
  const skipErr = validateContractTestSuite('const x = KNOWN_AGENTS; test.skip("bad", () => {})')
  assert.ok(skipErr.some((msg) => msg.includes('skipped')))
})
