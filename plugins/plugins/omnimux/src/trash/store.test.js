import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createAssetTrashService, DEFAULT_RETENTION_DAYS } from './store.js'

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-trash-test-'))
  const managed = join(root, 'managed')
  const outside = join(root, 'outside')
  mkdirSync(managed, { recursive: true })
  mkdirSync(outside, { recursive: true })
  const events = []
  let clock = Date.parse('2026-12-30T10:00:00.000Z')
  const trash = createAssetTrashService({
    home: root,
    now: () => clock,
    hubEvents: { emit: (ev) => events.push(ev) },
  })
  return {
    root,
    managed,
    outside,
    events,
    trash,
    advanceDays: (days) => { clock += days * 86_400_000 },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

describe('AssetTrashService', () => {
  it('stages managed files safely, rejects traversal/symlinks, and restores files losslessly', async () => {
    const env = makeEnv()
    try {
      const assetDir = join(env.managed, 'ast_1')
      mkdirSync(assetDir, { recursive: true })
      const sampleFile = join(assetDir, 'hero.txt')
      writeFileSync(sampleFile, 'hello-asset')
      const secretFile = join(env.outside, 'secret.txt')
      writeFileSync(secretFile, 'top-secret')
      const symlinkFile = join(assetDir, 'escape.txt')
      symlinkSync(secretFile, symlinkFile)

      // Outside trustedRoot is rejected.
      await assert.rejects(
        env.trash.moveToTrash({
          kind: 'local_asset',
          originalId: 'ast_bad',
          title: 'Escape',
          stagedFiles: [{ sourcePath: secretFile }],
          trustedRoot: env.managed,
        }),
        /outside trustedRoot|escapes trustedRoot/,
      )

      const { item } = await env.trash.moveToTrash({
        kind: 'local_asset',
        sourcePlugin: 'omnimux-assets',
        originalId: 'ast_1',
        title: '林晓角色图',
        category: 'character',
        stagedSourceDir: assetDir,
        trustedRoot: env.managed,
        payload: { id: 'ast_1', name: '林晓角色图' },
      })
      assert.equal(item.kind, 'local_asset')
      assert.equal(item.stagedCount, 1, 'symlink must not be staged')

      // Delete original managed copy after staging to simulate real removal.
      rmSync(assetDir, { recursive: true, force: true })

      // Without restorer: fail-closed and preserve item in trash.
      await assert.rejects(env.trash.restore(item.id), /no restorer registered/)
      assert.equal((await env.trash.list()).total, 1)

      // Failing restorer preserves item in trash.
      const unregFail = env.trash.registerRestorer('local_asset', {
        restore: async () => { throw new Error('boom') },
      })
      await assert.rejects(env.trash.restore(item.id), /boom/)
      assert.equal((await env.trash.list()).total, 1)
      unregFail()

      // Working restorer copies staged file back and removes item from trash.
      env.trash.registerRestorer('local_asset', {
        restore: async (record, { stagedDir }) => {
          const content = readFileSync(join(stagedDir, 'dir', 'hero.txt'), 'utf8')
          assert.equal(content, 'hello-asset')
          assert.equal(record.payload.id, 'ast_1')
          return { restoredId: record.originalId }
        },
      })
      const restored = await env.trash.restore(item.id)
      assert.equal(restored.ok, true)
      assert.equal(restored.result.restoredId, 'ast_1')
      assert.equal((await env.trash.list()).total, 0)
      assert.ok(env.events.some((ev) => ev.type === 'omnimux:trash:changed'))
    } finally {
      env.cleanup()
    }
  })

  it('supports default 30-day retention, dynamic recalculation, auto-purge, and never-expire mode', async () => {
    const env = makeEnv()
    try {
      const s0 = await env.trash.getSettings()
      assert.equal(s0.settings.retentionDays, DEFAULT_RETENTION_DAYS)

      const { item: oldItem } = await env.trash.moveToTrash({
        kind: 'creation_page',
        originalId: 'p1',
        title: '旧创作页',
      })
      env.advanceDays(10)
      const { item: newItem } = await env.trash.moveToTrash({
        kind: 'product',
        originalId: 'prod1',
        title: '新商品',
      })

      // Switch to 7 days: oldItem (10d old) must auto-purge immediately, newItem survives.
      const updated = await env.trash.updateSettings({ retentionDays: 7 })
      assert.equal(updated.settings.retentionDays, 7)
      assert.equal(updated.purgedCount, 1)
      const afterShorten = await env.trash.list()
      assert.equal(afterShorten.total, 1)
      assert.equal(afterShorten.items[0].id, newItem.id)
      assert.notEqual(oldItem.id, newItem.id)

      // Never expire clears expiresAt and survives 100 days.
      await env.trash.updateSettings({ retentionDays: 0 })
      env.advanceDays(100)
      const afterNever = await env.trash.list()
      assert.equal(afterNever.total, 1)
      assert.equal(afterNever.items[0].expiresAt, null)

      // Invalid retention rejected.
      await assert.rejects(env.trash.updateSettings({ retentionDays: 12 }), /retentionDays/)

      // Empty trash purges all remaining items.
      const emptied = await env.trash.empty()
      assert.equal(emptied.purgedCount, 1)
      assert.equal((await env.trash.list()).total, 0)
    } finally {
      env.cleanup()
    }
  })

  it('keeps published_app in Trash until ackRestore and rejects array manifest', async () => {
    const env = makeEnv()
    try {
      const manifest = { appId: 'app_demo', metadata: { name: '脚本助手' } }
      const { item } = await env.trash.moveToTrash({
        kind: 'published_app',
        sourcePlugin: 'omnimux-workflow',
        originalId: 'app_demo',
        title: '脚本助手',
        payload: { appId: 'app_demo', manifest },
      })
      const restored = await env.trash.restore(item.id)
      assert.equal(restored.ok, true)
      assert.equal(restored.pendingAck, true)
      assert.deepEqual(restored.clientAction, {
        type: 'restore-published-app',
        appId: 'app_demo',
        manifest,
        trashId: item.id,
      })
      assert.equal((await env.trash.list()).total, 1)

      const acked = await env.trash.ackRestore(item.id)
      assert.equal(acked.ok, true)
      assert.equal((await env.trash.list()).total, 0)

      const { item: badItem } = await env.trash.moveToTrash({
        kind: 'published_app',
        originalId: 'app_bad',
        title: '损坏应用',
        payload: { appId: 'app_bad', manifest: ['not-an-object'] },
      })
      await assert.rejects(() => env.trash.restore(badItem.id), /manifest is missing/)
      assert.equal((await env.trash.list()).total, 1)
    } finally {
      env.cleanup()
    }
  })

  it('fails closed on corrupt index.json and rejects non-string empty kind', async () => {
    const env = makeEnv()
    try {
      const { item } = await env.trash.moveToTrash({
        kind: 'product',
        originalId: 'prd_1',
        title: '保留商品',
      })
      await assert.rejects(() => env.trash.empty({ kind: 123 }), /kind must be a string/)
      assert.equal((await env.trash.list()).total, 1)
      assert.equal((await env.trash.list()).items[0].id, item.id)

      // Fresh service reading a corrupt index.json must fail closed without overwriting it.
      const corruptDir = join(env.root, 'omnimux', 'trash')
      const indexFile = join(corruptDir, 'index.json')
      writeFileSync(indexFile, '{corrupt')
      const reopened = createAssetTrashService({ home: env.root })
      await assert.rejects(() => reopened.list(), /corrupt/)
      await assert.rejects(() => reopened.moveToTrash({ kind: 'product', title: 'X' }), /corrupt/)
      assert.equal(readFileSync(indexFile, 'utf8'), '{corrupt')
    } finally {
      env.cleanup()
    }
  })
})
