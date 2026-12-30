import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  MAX_CHECKPOINTS_PER_SESSION,
  createRewindCheckpointRegistry,
  mountRewindCheckpoints,
} from './rewind-checkpoints.js'

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-rewind-cp-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('rewind checkpoint registry', () => {
  it('uses async-only fs calls in rewind-checkpoints.js', async () => {
    const source = await readFile(new URL('./rewind-checkpoints.js', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /from 'node:fs'/)
    assert.doesNotMatch(source, /\b(readFileSync|writeFileSync|mkdirSync|renameSync|rmSync|existsSync|readdirSync)\b/)
    assert.match(source, /from 'node:fs\/promises'/)
  })

  it('persists hashed filenames safely, reloads across instances, and caps per-session count', async () => {
    await withTempDir(async (homeDir) => {
      const dangerousSessionId = '../escape/../../session-alpha'
      const reg1 = createRewindCheckpointRegistry({ homeDir })
      reg1.registerProvider({
        id: 'mock-canvas',
        kind: 'workflow-canvas',
        capture: ({ messageId }) => [{
          artifactId: 'ws_1',
          title: 'Canvas 1',
          meta: { version: Number(messageId.replace('m-', '')) },
          payload: { name: 'Canvas 1', nodes: [], edges: [] },
        }],
        describeDiff: (entry) => ({ available: true, changed: true, fromVersion: 99, toVersion: entry.meta.version }),
        restore: (entry) => ({ kind: 'workflow-canvas', id: entry.artifactId, title: entry.title }),
      })

      for (let i = 1; i <= MAX_CHECKPOINTS_PER_SESSION + 5; i++) {
        await reg1.captureForMessage({ sessionId: dangerousSessionId, messageId: `m-${i}`, seq: i * 2 })
      }
      await reg1.flushAll()

      const files = await readdir(join(homeDir, 'omnimux', 'rewind-checkpoints'))
      assert.equal(files.length, 1)
      assert.match(files[0], /^[0-9a-f]{64}\.json$/)

      const reg2 = createRewindCheckpointRegistry({ homeDir })
      assert.equal(await reg2.getCheckpoint(dangerousSessionId, 'm-1'), null)
      const latest = await reg2.getCheckpoint(dangerousSessionId, `m-${MAX_CHECKPOINTS_PER_SESSION + 5}`)
      assert.ok(latest)
      assert.equal(latest.entries[0].meta.version, MAX_CHECKPOINTS_PER_SESSION + 5)
    })
  })

  it('isolates provider failures during capture, diff, and restore without swallowing errors', async () => {
    await withTempDir(async (homeDir) => {
      const warnings = []
      const reg = createRewindCheckpointRegistry({
        homeDir,
        logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
      })
      reg.registerProvider({
        id: 'bad-provider',
        kind: 'broken',
        capture: () => [{ artifactId: 'b-1', title: 'Broken Item', meta: {}, payload: {} }],
        describeDiff: () => ({ available: true, changed: true }),
        restore: () => { throw new Error('disk locked') },
      })
      reg.registerProvider({
        id: 'good-provider',
        kind: 'workflow-canvas',
        capture: () => [{ artifactId: 'w-1', title: 'Main Canvas', meta: { version: 2 }, payload: {} }],
        describeDiff: () => ({ available: true, changed: true, fromVersion: 4, toVersion: 2 }),
        restore: (entry) => ({ kind: 'workflow-canvas', id: entry.artifactId, title: entry.title, newVersion: 5 }),
      })

      await reg.captureForMessage({ sessionId: 'sess-1', messageId: 'm-1', seq: 3 })
      const diff = await reg.describeCheckpointDiff('sess-1', 'm-1')
      assert.equal(diff.hasCheckpoint, true)
      assert.equal(diff.changedCount, 2)

      const outcome = await reg.restoreCheckpoint('sess-1', 'm-1')
      assert.equal(outcome.restored.length, 1)
      assert.equal(outcome.restored[0].id, 'w-1')
      assert.equal(outcome.failed.length, 1)
      assert.equal(outcome.failed[0].id, 'b-1')
      assert.match(outcome.failed[0].reason, /disk locked/)
      assert.ok(warnings.some((w) => w.meta?.providerId === 'bad-provider'))
    })
  })

  it('inherits checkpoints strictly before cut seq onto child session and cleans up listener on dispose', async () => {
    await withTempDir(async (homeDir) => {
      const listeners = new Map()
      const ctx = {
        on(name, fn) {
          listeners.set(name, fn)
          return () => listeners.delete(name)
        },
        effect(fn) {
          fn()
        },
      }
      const mounted = mountRewindCheckpoints(ctx, { homeDir })
      mounted.registerProvider({
        id: 'canvas',
        kind: 'workflow-canvas',
        capture: ({ messageId }) => [{ artifactId: 'ws_a', title: 'A', meta: { messageId }, payload: {} }],
        describeDiff: () => ({ available: true, changed: false }),
        restore: () => ({}),
      })

      await mounted.captureForMessage({ sessionId: 'parent', messageId: 'm1', seq: 2 })
      await mounted.captureForMessage({ sessionId: 'parent', messageId: 'm2', seq: 8 })
      await mounted.captureForMessage({ sessionId: 'parent', messageId: 'm3', seq: 14 })

      const count = await mounted.inheritCheckpoints('parent', 'child', 8)
      assert.equal(count, 1)
      assert.ok(await mounted.getCheckpoint('child', 'm1'))
      assert.equal(await mounted.getCheckpoint('child', 'm2'), null)
      assert.equal(await mounted.getCheckpoint('child', 'm3'), null)

      mounted.dispose()
      assert.equal(listeners.size, 0)
    })
  })
})
