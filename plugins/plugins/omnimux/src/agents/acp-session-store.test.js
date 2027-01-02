import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAcpSessionStore } from './acp-session-store.js'

test('acp-session-store persists minimal allowlisted metadata atomically and recovers from corrupt JSON', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-acp-store-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  let clock = 1_000
  const store = createAcpSessionStore({ stateDir: dir, now: () => clock })
  assert.equal(await store.load('antigravity-cli', 'sess-1'), null)

  await store.save('antigravity-cli', 'sess-1', {
    cliSessionId: 'cli-abc',
    modelId: 'gemini-4-neon',
    reasoningEffort: 'high',
    systemPromptHash: 'hash-sys',
    deliveredKeys: ['user:h1', 'assistant:h2'],
    lastSentSnapshots: { 'skill-catalog': 'hash-cat' },
    secretToken: 'MUST_NOT_PERSIST',
    rawPrompt: 'MUST_NOT_PERSIST',
  })

  const loaded = await store.load('antigravity-cli', 'sess-1')
  assert.deepEqual(loaded, {
    version: 1,
    providerId: 'antigravity-cli',
    dshSessionId: 'sess-1',
    cliSessionId: 'cli-abc',
    modelId: 'gemini-4-neon',
    reasoningEffort: 'high',
    systemPromptHash: 'hash-sys',
    deliveredKeys: ['user:h1', 'assistant:h2'],
    lastSentSnapshots: { 'skill-catalog': 'hash-cat' },
    updatedAt: 1_000,
  })

  // Confirm raw disk file omits disallowed secret fields.
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json'))
  assert.equal(files.length, 1)
  const rawText = await readFile(join(dir, files[0]), 'utf8')
  assert.equal(rawText.includes('MUST_NOT_PERSIST'), false)

  // Concurrent writes serialize cleanly and leave latest revision intact.
  await Promise.all([
    store.save('antigravity-cli', 'sess-1', { cliSessionId: 'cli-1', deliveredKeys: ['user:1'] }),
    store.save('antigravity-cli', 'sess-1', { cliSessionId: 'cli-2', deliveredKeys: ['user:1', 'user:2'] }),
    store.save('antigravity-cli', 'sess-1', { cliSessionId: 'cli-3', deliveredKeys: ['user:1', 'user:2', 'user:3'] }),
  ])
  const afterRace = await store.load('antigravity-cli', 'sess-1')
  assert.equal(afterRace.cliSessionId, 'cli-3')
  assert.equal(afterRace.deliveredKeys.length, 3)

  // Corrupt JSON degrades cleanly to null.
  await writeFile(join(dir, files[0]), '{not valid json', 'utf8')
  assert.equal(await store.load('antigravity-cli', 'sess-1'), null)
})

test('acp-session-store delete removes metadata and workspace dir; pruneStale clears expired entries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-acp-store-prune-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  let clock = 10_000
  const maxAgeMs = 1_000
  const store = createAcpSessionStore({ stateDir: dir, now: () => clock, maxAgeMs })

  const oldWs = await store.ensureWorkspaceDir('antigravity-cli', 'old-session')
  await store.save('antigravity-cli', 'old-session', { cliSessionId: 'old-cli', deliveredKeys: ['user:1'] })

  clock = 10_800
  const freshWs = await store.ensureWorkspaceDir('antigravity-cli', 'fresh-session')
  await store.save('antigravity-cli', 'fresh-session', { cliSessionId: 'fresh-cli', deliveredKeys: ['user:2'] })

  clock = 11_500
  const pruned = await store.pruneStale()
  assert.equal(pruned, 1)
  assert.equal(await store.load('antigravity-cli', 'old-session'), null)
  await assert.rejects(() => stat(oldWs), { code: 'ENOENT' })
  assert.equal((await store.load('antigravity-cli', 'fresh-session')).cliSessionId, 'fresh-cli')
  assert.ok((await stat(freshWs)).isDirectory())

  await store.delete('antigravity-cli', 'fresh-session')
  assert.equal(await store.load('antigravity-cli', 'fresh-session'), null)
  await assert.rejects(() => stat(freshWs), { code: 'ENOENT' })
})

test('acp-session-store pruneStale preserves a newly created workspace directory without metadata yet', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-acp-store-inflight-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const store = createAcpSessionStore({ stateDir: dir, maxAgeMs: 60_000 })
  const inflightWs = await store.ensureWorkspaceDir('antigravity-cli', 'turn1-inflight')
  const pruned = await store.pruneStale()
  assert.equal(pruned, 0)
  assert.ok((await stat(inflightWs)).isDirectory(), 'in-flight workspace dir must survive pruneStale')
})
