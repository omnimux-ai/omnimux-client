import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ESCALATION, installExtraFolders } from './extra-folders.js'

test('extraFolders auto-approves workspace-write file escalations in extraDirs while blocking guarded/private/shell', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-extra-approval-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const workDir = join(root, 'workspace')
  const extraDir = join(root, 'shared-assets')
  const outsideDir = join(root, 'outside')
  const privDir = join(root, 'private-vault')
  const dshHome = join(root, 'dsh-home')
  for (const dir of [workDir, extraDir, outsideDir, privDir, dshHome]) {
    mkdirSync(dir, { recursive: true })
  }

  const state = {
    bots: {
      'bot-1': { id: 'bot-1', name: 'Editor', sessionId: 'sess-1', workDir, extraDirs: [extraDir] },
      'bot-priv': { id: 'bot-priv', name: 'Vault', sessionId: 'sess-p', private: true, workDir: privDir },
    },
    privateArchives: [],
  }
  const owners = new Map([
    ['sess-1', { bot: state.bots['bot-1'], foreground: true }],
    ['sess-p', { bot: state.bots['bot-priv'], foreground: true }],
  ])

  const handlers = new Map()
  const ctx = {
    on(event, fn) {
      const list = handlers.get(event) ?? []
      list.push(fn)
      handlers.set(event, list)
      return () => {}
    },
    get(name) {
      if (name === 'sandboxPolicy') {
        return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workDir }) }
      }
      return undefined
    },
  }

  const ef = installExtraFolders(ctx, {
    getState: () => state,
    ownerOf: id => owners.get(id),
    getTeamDir: () => workDir,
    getDataRoots: () => [dshHome],
  })
  t.after(() => ef.close())

  const [onToolsExecute] = handlers.get('tools/execute')
  const [onApprovalRequest] = handlers.get('approval/request')

  const runWithEscalation = async (sessionId, toolName, args) => {
    const agent = { id: sessionId, session: { id: sessionId, header: { cwd: workDir } } }
    let approvalOutcome
    await onToolsExecute({ agent, name: toolName, callId: 'call-1', arguments: args }, async () => {
      approvalOutcome = await onApprovalRequest(
        { agent, callId: 'call-1', reason: `${ESCALATION} write file` },
        async () => 'fallback-user-prompt',
      )
    })
    return approvalOutcome
  }

  // Allowed in extraDir
  assert.equal(
    await runWithEscalation('sess-1', 'write', {
      file_path: join(extraDir, 'notes.md'),
      sandbox_permissions: 'danger-full-access',
    }),
    'allowed-once',
  )

  // Allowed via apply_patch header target in extraDir
  assert.equal(
    await runWithEscalation('sess-1', 'apply_patch', {
      input: `*** Begin Patch\n*** Update File: ${join(extraDir, 'doc.md')}\n*** End Patch`,
      sandbox_permissions: 'danger-full-access',
    }),
    'allowed-once',
  )

  // Outside extraDirs falls through to user prompt
  assert.equal(
    await runWithEscalation('sess-1', 'edit', {
      file_path: join(outsideDir, 'other.md'),
      sandbox_permissions: 'danger-full-access',
    }),
    'fallback-user-prompt',
  )

  // Guarded DSH home falls through
  assert.equal(
    await runWithEscalation('sess-1', 'write', {
      file_path: join(dshHome, 'config.json'),
      sandbox_permissions: 'danger-full-access',
    }),
    'fallback-user-prompt',
  )

  // Shell escalation never auto-approved
  assert.equal(
    await runWithEscalation('sess-1', 'bash', {
      command: `rm -rf ${extraDir}`,
      sandbox_permissions: 'danger-full-access',
    }),
    'fallback-user-prompt',
  )

  // Private Bot never auto-approved
  assert.equal(
    await runWithEscalation('sess-p', 'write', {
      file_path: join(extraDir, 'secret.md'),
      sandbox_permissions: 'danger-full-access',
    }),
    'fallback-user-prompt',
  )

  // Non-private Bot writing inside a private Bot workDir (even if overlapping) is never auto-approved
  state.bots['bot-1'].extraDirs.push(privDir)
  assert.equal(
    await runWithEscalation('sess-1', 'write', {
      file_path: join(privDir, 'leak.md'),
      sandbox_permissions: 'danger-full-access',
    }),
    'fallback-user-prompt',
  )
})

test('extraFolders tracks/replaces/disposes registerWritableRoot disposers and catches fsSvc.resolve errors in covered()', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-extra-disposers-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workDir = join(root, 'ws')
  const dirA = join(root, 'dir-a')
  const dirB = join(root, 'dir-b')
  mkdirSync(workDir, { recursive: true })
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })

  const activeGrants = new Map()
  let nextGrantId = 0
  const handlers = new Map()
  const state = {
    bots: {
      'bot-1': { id: 'bot-1', name: 'Editor', sessionId: 'sess-1', workDir, extraDirs: [dirA] },
    },
    privateArchives: [],
  }
  const owners = new Map([['sess-1', { bot: state.bots['bot-1'], foreground: true }]])

  const ctx = {
    on(event, fn) {
      const list = handlers.get(event) ?? []
      list.push(fn)
      handlers.set(event, list)
      return () => {}
    },
    get(name) {
      if (name === 'sandboxPolicy') {
        return {
          resolve: () => ({ mode: 'workspace-write', workspaceRoot: workDir }),
          registerWritableRoot(session, dir) {
            const id = ++nextGrantId
            activeGrants.set(id, { sessionId: session.id, dir })
            return () => { activeGrants.delete(id) }
          },
        }
      }
      if (name === 'fs') {
        return {
          async resolve() {
            throw Object.assign(new Error('name too long'), { code: 'ENAMETOOLONG' })
          },
          processPath: p => p,
          processPathFromHostPath: p => p,
        }
      }
      return undefined
    },
  }

  const ef = installExtraFolders(ctx, {
    getState: () => state,
    ownerOf: id => owners.get(id),
    getTeamDir: () => workDir,
    getDataRoots: () => [join(root, 'dsh')],
  })

  const session = { id: 'sess-1', header: { cwd: workDir } }
  ef.registerWritableRoots(session, [dirA])
  assert.deepEqual([...activeGrants.values()].map(g => g.dir), [dirA])

  // Replacing with dirB disposes dirA's grant
  ef.registerWritableRoots(session, [dirB])
  assert.deepEqual([...activeGrants.values()].map(g => g.dir), [dirB])

  // Clearing with [] disposes dirB's grant
  ef.registerWritableRoots(session, [])
  assert.equal(activeGrants.size, 0)

  // Re-registering and closing disposes remaining grants
  ef.registerWritableRoots(session, [dirA, dirB])
  assert.equal(activeGrants.size, 2)

  // fsSvc.resolve error falls through safely to next() instead of rejecting
  const [onToolsExecute] = handlers.get('tools/execute')
  const [onApprovalRequest] = handlers.get('approval/request')
  const agent = { id: 'sess-1', session }
  let outcome
  await onToolsExecute({
    agent,
    name: 'write',
    callId: 'call-err',
    arguments: { file_path: join(dirA, 'x.md'), sandbox_permissions: 'danger-full-access' },
  }, async () => {
    outcome = await onApprovalRequest(
      { agent, callId: 'call-err', reason: `${ESCALATION} write file` },
      async () => 'fallback-user-prompt',
    )
  })
  assert.equal(outcome, 'fallback-user-prompt')

  ef.close()
  assert.equal(activeGrants.size, 0)
})

test('extraFolders blocks TOCTOU drift during covered/approveFolder and preserves private ask isolation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-extra-toctou-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const workDir = join(root, 'workspace')
  const extraDir = join(root, 'extra')
  const privDir = join(root, 'priv')
  for (const dir of [workDir, extraDir, privDir]) mkdirSync(dir, { recursive: true })

  let policyMode = 'workspace-write'
  const state = {
    bots: {
      'bot-1': { id: 'bot-1', sessionId: 'sess-1', workDir, extraDirs: [extraDir], model: 'gpt-a' },
      'bot-priv': { id: 'bot-priv', sessionId: 'sess-p', private: true, workDir: privDir, extraDirs: [extraDir] },
    },
    switching: {},
  }
  const owners = new Map([
    ['sess-1', { bot: state.bots['bot-1'], foreground: true }],
    ['sess-p', { bot: state.bots['bot-priv'], foreground: true }],
  ])

  let onToolsExecute
  let onApprovalRequest
  let resolveGate
  let enteredResolve
  let approvalRequestGate
  let enteredApprovalRequest
  const resetResolveGate = () => {
    let rel
    let ent
    const p = new Promise((resolve) => { rel = resolve })
    const e = new Promise((resolve) => { ent = resolve })
    resolveGate = { promise: p, release: rel }
    enteredResolve = { promise: e, notify: ent }
  }
  const resetApprovalGate = () => {
    let rel
    let ent
    const p = new Promise((resolve) => { rel = resolve })
    const e = new Promise((resolve) => { ent = resolve })
    approvalRequestGate = { promise: p, release: rel }
    enteredApprovalRequest = { promise: e, notify: ent }
  }
  const approveCalls = []

  const ctx = {
    on(event, fn) {
      if (event === 'tools/execute') onToolsExecute = fn
      if (event === 'approval/request') onApprovalRequest = fn
      return () => {}
    },
    get(name) {
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: policyMode }) }
      if (name === 'fs') return {
        resolve: async (target) => {
          enteredResolve?.notify()
          await resolveGate?.promise
          return target
        },
        processPath: p => p,
        processPathFromHostPath: p => p,
        registerWritableRoot: () => () => {},
      }
      if (name === 'approval') return {
        request: async () => {
          enteredApprovalRequest?.notify()
          return await approvalRequestGate?.promise
        },
      }
      if (name === 'sessionController') return { approveFolder: async (...args) => { approveCalls.push(args) } }
      return undefined
    },
  }

  const ef = installExtraFolders(ctx, {
    getState: () => state,
    ownerOf: sid => owners.get(sid),
    getTeamDir: () => workDir,
    getDataRoots: () => [],
  })

  const agent = { id: 'sess-1', session: { id: 'sess-1', header: { id: 'sess-1', cwd: workDir } } }
  const privAgent = { id: 'sess-p', session: { id: 'sess-p', header: { id: 'sess-p', cwd: privDir } } }

  // 1. Mutate state.switching genuinely mid-flight AFTER covered() awaits fs.resolve + fs.processPath
  resetResolveGate()
  let outcome1
  const run1 = onToolsExecute({
    agent,
    name: 'write',
    callId: 'call-toctou-switch',
    arguments: { file_path: join(extraDir, 'file.txt'), sandbox_permissions: 'danger-full-access' },
  }, async () => {
    const reqP = onApprovalRequest(
      { agent, callId: 'call-toctou-switch', reason: `${ESCALATION} write file` },
      async () => 'fallback-ask',
    )
    await enteredResolve.promise
    state.switching['sess-1'] = true
    resolveGate.release()
    outcome1 = await reqP
  })
  await run1
  assert.equal(outcome1, 'fallback-ask')
  assert.equal(approveCalls.length, 0)
  delete state.switching['sess-1']

  // 2. Mutate bot.model (engine) genuinely mid-flight during covered() async fs.resolve + fs.processPath
  resetResolveGate()
  let outcomeEngine
  const run2 = onToolsExecute({
    agent,
    name: 'write',
    callId: 'call-toctou-engine',
    arguments: { file_path: join(extraDir, 'file2.txt'), sandbox_permissions: 'danger-full-access' },
  }, async () => {
    const reqP = onApprovalRequest(
      { agent, callId: 'call-toctou-engine', reason: `${ESCALATION} write file` },
      async () => 'fallback-engine-drift',
    )
    await enteredResolve.promise
    state.bots['bot-1'].model = 'gpt-b'
    resolveGate.release()
    outcomeEngine = await reqP
  })
  await run2
  assert.equal(outcomeEngine, 'fallback-engine-drift')
  assert.equal(approveCalls.length, 0)
  state.bots['bot-1'].model = 'gpt-a'

  // 3. Mutate owner mid-flight inside approveFolder() while approval.request is suspended -> rejects 'forbidden'
  resetApprovalGate()
  const outsideFolder = join(root, 'outside-grant')
  mkdirSync(outsideFolder, { recursive: true })
  const approveP = ef.approveFolder({ agent, name: 'write', callId: 'call-approve-drift' }, { path: outsideFolder, who: { en: 'Editor', zh: 'Editor' } })
  await enteredApprovalRequest.promise
  owners.set('sess-1', { bot: state.bots['bot-1'], task: { id: 'reassigned-task' } })
  approvalRequestGate.release('allowed-once')
  await assert.rejects(() => approveP, err => err?.code === 'forbidden')
  owners.set('sess-1', { bot: state.bots['bot-1'], foreground: true })

  // 4. Private Bot stays isolated even when extraDirs includes target path and danger-full-access is requested
  let outcomePriv
  await onToolsExecute({
    agent: privAgent,
    name: 'write',
    callId: 'call-priv',
    arguments: { file_path: join(extraDir, 'secret.txt'), sandbox_permissions: 'danger-full-access' },
  }, async () => {
    outcomePriv = await onApprovalRequest(
      { agent: privAgent, callId: 'call-priv', reason: `${ESCALATION} write file` },
      async () => 'ask-user',
    )
  })
  assert.equal(outcomePriv, 'ask-user')
  assert.equal(approveCalls.length, 0)
  policyMode = 'workspace-write'
  ef.close()
})
