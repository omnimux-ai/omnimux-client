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
