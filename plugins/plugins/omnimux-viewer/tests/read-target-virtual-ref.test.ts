import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { resolveDisplayTarget } from '../src/read-target.ts'

describe('resolveDisplayTarget virtual refs', () => {
  it('resolves @product/... through mediaResolver and unwraps @/abs/path', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viewer-vref-')))
    try {
      const filePath = join(dir, 'hero.png')
      writeFileSync(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

      const seen: string[] = []
      const ctx = {
        get: (name: string) => name === 'mediaResolver'
          ? {
              async resolveReference(ref: string) {
                if (ref === '@product/prd_1') return { ok: true, path: filePath }
                return { ok: false, reason: 'not-managed', unwrappedPath: filePath }
              },
            }
          : undefined,
        fs: {
          async resolve(p: string) {
            seen.push(p)
            return { displayPath: p }
          },
          async stat() {
            return { type: 'file', size: 8 }
          },
        },
        emit() {},
      } as any
      const exec = { agent: { session: { id: 's1', header: { cwd: dir } } } } as any

      const res1 = await resolveDisplayTarget(ctx, exec, '@product/prd_1')
      assert.equal(res1.target.displayPath, filePath)

      const res2 = await resolveDisplayTarget(ctx, exec, `@"${filePath}"`)
      assert.equal(res2.target.displayPath, filePath)
      assert.deepEqual(seen, [filePath, filePath])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('throws FS_NOT_FOUND when a virtual reference fails resolution', async () => {
    const ctx = {
      get: (name: string) => name === 'mediaResolver'
        ? { async resolveReference() { return { ok: false, reason: 'not-found', message: 'product not found' } } }
        : undefined,
      fs: { async resolve() { throw new Error('should not call fs.resolve') } },
      emit() {},
    } as any
    await assert.rejects(
      () => resolveDisplayTarget(ctx, {} as any, '@product/missing'),
      (err: any) => err?.code === 'FS_NOT_FOUND',
    )
  })
})
