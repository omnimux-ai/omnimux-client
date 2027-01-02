import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING,
  runLocalCliAcpContractCheck,
  scanJsSource,
  validateAcpAdapterSecurityBoundaries,
  validateAcpContractDoc,
  validateAcpRegistryEntries,
  validateAcpRuntimeModule,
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

const VALID_ADAPTER_SRC = [
  'const MAX_PROTOCOL_BYTES = 1024',
  'function check(n) { return n > MAX_PROTOCOL_BYTES }',
  'function signalChildTree(c, s) { c.kill(s) }',
  "const perm = (m) => (m === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : null)",
  'async function init(client) { return client.call("initialize", { protocolVersion: 1, clientCapabilities: {} }) }',
].join('\n')

const VALID_TEST_SRC = [
  "import { KNOWN_AGENTS } from './cli-registry.js'",
  'test("ok", () => { assert.ok(KNOWN_AGENTS.length > 0) })',
].join('\n')

test('real repository passes Step 0 local CLI ACP governance gate', () => {
  const result = runLocalCliAcpContractCheck()
  assert.equal(result.ok, true, result.errors.join('\n'))
  assert.deepEqual([...result.acpAgentIds].sort(), ['antigravity', 'cursor', 'grok', 'qwen'])
})

test('scanJsSource preserves URL strings and ignores comment markers inside string literals', () => {
  const sample = 'const url = "https://example.com"; const a = "/*"; const live = 1; const b = "*/"; // real comment\n'
  const { codeOnly, codeWithoutStrings } = scanJsSource(sample)
  assert.match(codeOnly, /https:\/\/example\.com/)
  assert.match(codeOnly, /const live = 1/)
  assert.doesNotMatch(codeOnly, /real comment/)
  assert.doesNotMatch(codeWithoutStrings, /example\.com/)
  assert.match(codeWithoutStrings, /const live = 1/)
})

test('validateAcpRegistryEntries rejects missing contextWindow, invalid sessionMode, missing maxPromptBytes, and duplicate providerId', () => {
  assert.match(validateAcpRegistryEntries([validAgent({ defaultContextWindow: undefined })]).errors.join('\n'), /defaultContextWindow/)
  assert.match(validateAcpRegistryEntries([validAgent({ defaultContextWindow: 1024 })]).errors.join('\n'), /defaultContextWindow/)
  assert.match(validateAcpRegistryEntries([validAgent({ maxPromptBytes: undefined })]).errors.join('\n'), /maxPromptBytes/)
  assert.match(validateAcpRegistryEntries([validAgent({ sessionMode: 'yolo-replay' })]).errors.join('\n'), /sessionMode/)

  const dupA = validAgent({ providerId: 'dup-cli' })
  const dupB = { ...validAgent({ providerId: 'dup-cli' }), id: 'fixture-b' }
  assert.match(validateAcpRegistryEntries([dupA, dupB]).errors.join('\n'), /duplicate acp\.providerId/)
})

test('validateAcpRegistryEntries enforces Antigravity 180 KiB ceiling by id or providerId', () => {
  const overById = { ...validAgent({ maxPromptBytes: 192 * 1024 }), id: 'antigravity' }
  assert.ok(validateAcpRegistryEntries([overById]).errors.some((msg) => msg.includes(String(ANTIGRAVITY_MAX_PROMPT_BYTES_CEILING))))

  const overByProvider = { ...validAgent({ providerId: 'antigravity-cli', maxPromptBytes: 256 * 1024 }), id: 'agy-alt' }
  assert.ok(validateAcpRegistryEntries([overByProvider]).errors.some((msg) => msg.includes('180 KiB')))

  const exactCeiling = { ...validAgent({ providerId: 'antigravity-cli', maxPromptBytes: 180 * 1024 }), id: 'antigravity' }
  assert.deepEqual(validateAcpRegistryEntries([exactCeiling]).errors, [])
})

test('validateAcpRegistryEntries rejects unsafe cleanup, native fs/terminal flags, and unsafe --permission-mode values', () => {
  assert.match(
    validateAcpRegistryEntries([validAgent({ cleanupPolicy: { idleTimeoutMs: 600_000, killProcessGroup: false } })]).errors.join('\n'),
    /killProcessGroup/,
  )
  assert.match(
    validateAcpRegistryEntries([validAgent({ security: { allowNativeFs: true, allowNativeTerminal: false, safeModeEnforced: true } })]).errors.join('\n'),
    /allowNativeFs/,
  )
  assert.match(
    validateAcpRegistryEntries([validAgent({ security: { allowNativeFs: false, allowNativeTerminal: true, safeModeEnforced: true } })]).errors.join('\n'),
    /allowNativeTerminal/,
  )
  assert.match(
    validateAcpRegistryEntries([validAgent({ args: ['acp'], safeModes: [], requireSafeMode: false })]).errors.join('\n'),
    /safe mode/,
  )
  assert.match(
    validateAcpRegistryEntries([validAgent({ args: ['acp', '--permission-mode', 'yolo'], safeModes: [], requireSafeMode: false })]).errors.join('\n'),
    /--permission-mode/,
  )
  assert.match(
    validateAcpRegistryEntries([validAgent({ args: ['acp', '--permission-mode=bypassPermissions'], safeModes: [], requireSafeMode: false })]).errors.join('\n'),
    /--permission-mode/,
  )
  assert.deepEqual(
    validateAcpRegistryEntries([validAgent({ args: ['acp', '--permission-mode', 'plan'], safeModes: [], requireSafeMode: false })]).errors,
    [],
  )
})

test('validateAcpContractDoc uses whole-token matching and requires status markers', () => {
  const validDoc = [
    '## 有状态本地 ACP 模型通道契约',
    '### 当前已实现',
    '覆盖 `fixture` (`fixture-cli`)，192 KiB 崖壁对应 180 KiB 上限，声明 contextWindow。',
    '### 规划中',
    '后续切换为有状态增量模式。',
  ].join('\n')
  const agents = [validAgent()]
  assert.deepEqual(validateAcpContractDoc(validDoc, agents), [])

  // providerId "antigravity-cli" must not satisfy missing standalone "antigravity" token.
  const shadowedDoc = validDoc.replace('`fixture` (`fixture-cli`)', '`antigravity-cli`')
  const shadowedErrors = validateAcpContractDoc(shadowedDoc, [{ id: 'antigravity', acp: { providerId: 'antigravity-cli' } }])
  assert.ok(shadowedErrors.some((msg) => msg.includes('brand id "antigravity"')))

  const missingBrand = validateAcpContractDoc(validDoc, [...agents, { id: 'newbrand', acp: { providerId: 'newbrand-cli' } }])
  assert.ok(missingBrand.some((msg) => msg.includes('newbrand-cli')))

  const missingStatus = validateAcpContractDoc('## 有状态本地 ACP 模型通道契约\n`fixture` fixture-cli 192 180 contextWindow', agents)
  assert.ok(missingStatus.some((msg) => msg.includes('当前已实现')))
  assert.ok(missingStatus.some((msg) => msg.includes('规划中')))
})

test('validateAcpAdapterSecurityBoundaries blocks comment-masking bypasses, URL false positives, and non-false capability flags', () => {
  assert.deepEqual(validateAcpAdapterSecurityBoundaries(VALID_ADAPTER_SRC), [])

  const withUrl = `const docUrl = "https://example.com";\n${VALID_ADAPTER_SRC}`
  assert.deepEqual(validateAcpAdapterSecurityBoundaries(withUrl), [])

  const stringCommentBypass = [
    'const MAX_PROTOCOL_BYTES = 1024; function check(n) { return n > MAX_PROTOCOL_BYTES }',
    'function signalChildTree(c, s) { c.kill(s) }',
    'const a = "/*";',
    'async function init(client) { return client.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: !0 }, terminal: Boolean(1) } }) }',
    'const b = "*/";',
    'const decoy = { clientCapabilities: {} }',
  ].join('\n')
  const bypassErrors = validateAcpAdapterSecurityBoundaries(stringCommentBypass)
  assert.ok(bypassErrors.some((msg) => msg.includes('initialize call must send empty clientCapabilities')))
  assert.ok(bypassErrors.some((msg) => msg.includes('readTextFile')))
  assert.ok(bypassErrors.some((msg) => msg.includes('terminal')))

  const stringOnlyLimit = VALID_ADAPTER_SRC.replace('return n > MAX_PROTOCOL_BYTES', 'return "MAX_PROTOCOL_BYTES"')
  assert.ok(validateAcpAdapterSecurityBoundaries(stringOnlyLimit).some((msg) => msg.includes('MAX_PROTOCOL_BYTES')))

  const missingPermissionCancel = VALID_ADAPTER_SRC.replace("session/request_permission", 'other/event')
  assert.ok(validateAcpAdapterSecurityBoundaries(missingPermissionCancel).some((msg) => msg.includes('session/request_permission')))

  const withSyncFs = `${VALID_ADAPTER_SRC}\nreadFileSync('/tmp/a')`
  assert.ok(validateAcpAdapterSecurityBoundaries(withSyncFs).some((msg) => msg.includes('synchronous')))
})

test('validateAcpRuntimeModule rejects sync fs I/O, node:fs import, and missing pool boundaries', () => {
  assert.deepEqual(validateAcpRuntimeModule('acp-session-store.js', 'import { readFile } from "node:fs/promises"'), [])
  assert.ok(validateAcpRuntimeModule('acp-session-store.js', 'readFileSync("x")').some((msg) => msg.includes('synchronous')))
  assert.ok(validateAcpRuntimeModule('acp-session-store.js', 'import { copyFileSync } from "node:fs"').some((msg) => msg.includes('synchronous')))
  assert.ok(validateAcpRuntimeModule('acp-session-pool.js', 'const ok = 1').some((msg) => msg.includes('clientCapabilities')))
  const validPool = [
    'async function init(client) { return client.call("initialize", { protocolVersion: 1, clientCapabilities: {} }) }',
    "const perm = (m) => (m === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : null)",
    'function check(n, maxProtocolBytes) { return n > maxProtocolBytes }',
    'function stop(h, c) { h.signalChildTree(c, "SIGKILL") }',
  ].join('\n')
  assert.deepEqual(validateAcpRuntimeModule('acp-session-pool.js', validPool), [])
  const distantPerm = `const a = 'session/request_permission'; ${'const x = 1;\n'.repeat(30)} const b = { outcome: { outcome: 'cancelled' } }`
  assert.ok(validateAcpRuntimeModule('acp-session-pool.js', validPool.replace("const perm = (m) => (m === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : null)", distantPerm)).some((msg) => msg.includes('session/request_permission')))
})

test('validateContractTestSuite rejects all node:test skip/only/todo variants, string-literal KNOWN_AGENTS, and comment-masking bypasses', () => {
  assert.deepEqual(validateContractTestSuite(VALID_TEST_SRC), [])

  const bypassSamples = [
    `${VALID_TEST_SRC}\nconst a = "/*"; test.skip("bad", () => {}); const b = "*/"`,
    `${VALID_TEST_SRC}\ntest("foo", { skip: "not ready" }, () => {})`,
    `${VALID_TEST_SRC}\ntest("foo", { skip: true }, () => {})`,
    `${VALID_TEST_SRC}\ntest("foo", { only: true }, () => {})`,
    `${VALID_TEST_SRC}\ntest("foo", { ['skip']: true }, () => {})`,
    `${VALID_TEST_SRC}\nconst skip = true; test("foo", { skip }, () => {})`,
    `${VALID_TEST_SRC}\ntest("foo", (t) => { t.skip("env") })`,
    `${VALID_TEST_SRC}\ntest("foo", { todo: true }, () => {})`,
    `${VALID_TEST_SRC}\ntest("foo", { todo: "later" }, () => {})`,
    `${VALID_TEST_SRC}\ntest.only("foo", () => {})`,
    'const msg = "KNOWN_AGENTS"; test("empty", () => {})',
  ]
  for (const sample of bypassSamples) {
    assert.ok(validateContractTestSuite(sample).length > 0, `expected rejection for sample: ${sample}`)
  }
})

test('validateContractTestSuite allows explicit false skip, todo, and only options', () => {
  assert.deepEqual(validateContractTestSuite(`${VALID_TEST_SRC}\ntest("explicit false", { skip: false, todo: false, only: false }, () => {})`), [])
})
