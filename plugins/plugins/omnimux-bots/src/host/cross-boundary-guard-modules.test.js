import assert from 'node:assert/strict'
import test from 'node:test'

import * as guardModule from './cross-boundary-guard.js'
import * as guardPaths from './cross-boundary-paths.js'
import { createBoundaryApprovalPolicy } from './cross-boundary-approvals.js'
import { createGlobBoundaryChecker } from './cross-boundary-glob.js'
import { createTerminalGuard } from './cross-boundary-terminal.js'

test('cross-boundary-guard.js preserves exact single export and enforces closed-owner / read-only / list guards', async () => {
  assert.deepEqual(Object.keys(guardModule), ['createCrossBoundaryGuard'])

  const closedGuard = guardModule.createCrossBoundaryGuard({}, {
    privacy: {
      hasOtherProtectedBots: () => false,
      ownerInText: async () => undefined,
      ownerOfPath: async () => undefined,
      ownerOfSession: async () => undefined,
    },
    getState: () => ({ bots: {}, rooms: {} }),
    ownerOf: () => ({ blocked: true }),
    getTeamDir: () => '/tmp/team',
  })

  await assert.rejects(
    () => closedGuard({ name: 'read', agent: { id: 'closed-sess' }, arguments: {} }, undefined),
    { code: 'stale' },
  )

  const protectedHits = []
  const guard = guardModule.createCrossBoundaryGuard({}, {
    privacy: {
      hasOtherProtectedBots: () => true,
      ownerInText: async () => undefined,
      ownerOfPath: async (target) => {
        protectedHits.push(target)
        return target.includes('secret') ? { owner: { id: 'other-bot' }, matched: target } : undefined
      },
      ownerOfSession: async () => undefined,
    },
    getState: () => ({ bots: { main: { id: 'main', workDir: '/tmp/main' } }, rooms: {} }),
    ownerOf: () => undefined,
    getTeamDir: () => '/tmp/team',
  })

  const caller = { bot: { id: 'main', workDir: '/tmp/main' } }
  assert.equal(await guard({ name: 'read', arguments: { file_path: '/tmp/main/ok.txt' } }, caller), undefined)
  assert.equal(protectedHits.some(t => t.includes('ok.txt')), true)

  await assert.rejects(
    () => guard({ name: 'read', arguments: { file_path: '/tmp/secret/key.txt' } }, caller),
    { code: 'forbidden' },
  )

  const wsHook = await guard({ name: 'list_workspace', arguments: {} }, caller)
  assert.equal(typeof wsHook?.after, 'function')
  const filteredWs = await wsHook.after({ value: [{ path: '/tmp/main/ws' }, { path: '/tmp/secret/ws' }] })
  assert.deepEqual(filteredWs.value, [{ path: '/tmp/main/ws' }])
})

test('cross-boundary-paths exposes pure patch, command path, glob regex, hash, and benign system path helpers', () => {
  assert.equal(guardPaths.sha256Hex({ b: 2, a: 1 }), guardPaths.sha256Hex({ a: 1, b: 2 }))
  assert.equal(guardPaths.isBenignReadOnlySystemPath('/dev/null'), true)
  assert.equal(guardPaths.isBenignReadOnlySystemPath('/usr/bin/env'), true)
  assert.equal(guardPaths.isBenignReadOnlySystemPath('/tmp/other'), false)

  const targets = guardPaths.extractPatchTargets([
    '*** Begin Patch',
    '*** Update File: /tmp/a.js',
    '*** Add File: /tmp/b.js',
    '*** End Patch',
  ].join('\n'))
  assert.deepEqual(targets, ['/tmp/a.js', '/tmp/b.js'])

  const cmdPaths = guardPaths.extractCommandPaths('cat /tmp/sample.txt')
  assert.equal(cmdPaths.includes('/tmp/sample.txt'), true)

  const segRe = guardPaths.globSegmentToRegex('file-*.txt')
  assert.equal(segRe.test('file-1.txt'), true)
  assert.equal(segRe.test('file/1.txt'), false)
  assert.equal(guardPaths.isApprovedOutcome('allowed-once'), true)
  assert.equal(guardPaths.isApprovedOutcome('denied'), false)
})

test('cross-boundary-approvals and cross-boundary-glob enforce protected text and traversal policies', async () => {
  const policy = createBoundaryApprovalPolicy({
    ctx: {},
    privacy: {
      hasOtherProtectedBots: () => true,
      ownerInText: async (text) => (text.includes('vault-secret')
        ? { owner: { id: 'other-bot' }, kind: 'text', matched: 'vault-secret' }
        : undefined),
      ownerOfPath: async () => undefined,
      isProtectedBot: () => false,
    },
    getState: () => ({ bots: {}, rooms: {} }),
    botOf: () => undefined,
    resolveBotRef: () => undefined,
    pickRoom: () => undefined,
    ownerOf: () => undefined,
    getCoordDb: () => undefined,
    getTeamDir: () => '/tmp/team',
    resolveWorkspacePath: () => undefined,
    getLiveTurnInfo: () => undefined,
    resolveWork: () => undefined,
    needInputWorksFor: () => [],
    warn: () => {},
  })

  await assert.rejects(
    () => policy.assertNoProtectedText('check vault-secret value', { self: 'main', base: '/tmp/team', memo: new Map() }),
    { code: 'forbidden' },
  )

  const checkedText = []
  const globChecker = createGlobBoundaryChecker({
    privacy: {
      hasOtherProtectedBots: () => false,
      ownerOfPath: async () => undefined,
    },
    warn: () => {},
    assertNoProtectedPath: async () => {},
    assertNoProtectedText: async (txt) => { checkedText.push(txt) },
  })

  await globChecker.checkGlobPattern('*.js', '/tmp/team', { self: 'main', memo: new Map() })
  assert.deepEqual(checkedText, ['*.js'])
})

test('cross-boundary-terminal passes non-terminal tools and blocks protected paths and commands inside bash', async () => {
  const checkedPaths = []
  const checkedTexts = []
  const termGuard = createTerminalGuard({
    ctx: {},
    privacy: { hasOtherProtectedBots: () => false, ownerOfPath: async () => undefined },
    warn: () => {},
    resolveAllowedRoots: async () => ['/tmp/main'],
    assertNoProtectedPath: async (target) => {
      checkedPaths.push(target)
      if (target.includes('private-bot')) {
        throw new Error('blocked protected path')
      }
    },
    assertNoProtectedText: async (text) => {
      checkedTexts.push(text)
      if (text.includes('private-bot')) {
        throw new Error('blocked protected command')
      }
    },
    verifyExternalWriteWithToctou: async () => {},
    extractWritePayload: () => undefined,
    checkGlobPattern: async () => {},
  })

  const nonTerminal = await termGuard.guardShellAndTerminalTool({
    name: 'read',
    args: {},
    exec: {},
    caller: { bot: { id: 'main' } },
    self: 'main',
    base: '/tmp/main',
    memo: new Map(),
    isScoped: false,
  })
  assert.deepEqual(nonTerminal, { handled: false, value: undefined })

  const safeBash = await termGuard.guardShellAndTerminalTool({
    name: 'bash',
    args: { command: 'echo ok' },
    exec: { arguments: { command: 'echo ok' } },
    caller: { bot: { id: 'main' } },
    self: 'main',
    base: '/tmp/main',
    memo: new Map(),
    isScoped: false,
  })
  assert.deepEqual(safeBash, { handled: true, value: undefined })

  await assert.rejects(
    () => termGuard.guardShellAndTerminalTool({
      name: 'bash',
      args: { command: 'cat /tmp/private-bot/secret.txt' },
      exec: { arguments: { command: 'cat /tmp/private-bot/secret.txt' } },
      caller: { bot: { id: 'main' } },
      self: 'main',
      base: '/tmp/main',
      memo: new Map(),
      isScoped: false,
    }),
    /blocked protected command/,
  )
  assert.equal(checkedTexts.some(t => t.includes('private-bot')), true)

  await assert.rejects(
    () => termGuard.guardShellAndTerminalTool({
      name: 'bash',
      args: { workdir: '/tmp/private-bot', command: 'pwd' },
      exec: { arguments: { workdir: '/tmp/private-bot', command: 'pwd' } },
      caller: { bot: { id: 'main' } },
      self: 'main',
      base: '/tmp/main',
      memo: new Map(),
      isScoped: false,
    }),
    /blocked protected path/,
  )
  assert.equal(checkedPaths.some(p => p.includes('private-bot')), true)
})
