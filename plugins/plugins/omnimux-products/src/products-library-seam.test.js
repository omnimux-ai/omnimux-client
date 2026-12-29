import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from './index.js'

describe('omnimux-products read-only productsLibrary Cordis seam (#514)', () => {
  it('provides frozen read-only list and getView without mutating or exposing write APIs', async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'products-seam-')))
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    t.after(() => {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(home, { recursive: true, force: true })
    })

    const tools = new Map()
    const provided = new Map()
    apply({
      tools: { register: (spec) => tools.set(spec.name, spec) },
      provide: (name, value) => provided.set(name, value),
      systemPrompt: { section() {} },
    })

    const seam = provided.get('productsLibrary')
    assert.ok(seam, 'productsLibrary seam must be provided')
    assert.equal(Object.isFrozen(seam), true)
    assert.deepEqual(Object.keys(seam).sort(), ['getView', 'list', 'resolveManagedMedia'])
    assert.equal(typeof seam.resolveManagedMedia, 'function')
    assert.deepEqual(seam.list(), [])
    assert.equal(seam.getView('prd_missing'), null)

    const { product } = await tools.get('products_create').execute({
      name: '便携滚珠香水',
      selling_points: '3 秒留香随身补喷',
      price: '¥79',
    })
    const listRows = seam.list()
    assert.equal(listRows.length, 1)
    assert.equal(listRows[0].id, product.id)
    assert.equal(listRows[0].name, '便携滚珠香水')
    assert.equal(seam.list({ query: '不存在' }).length, 0)

    const full = seam.getView(product.id)
    assert.equal(full.id, product.id)
    assert.equal(full.selling_points, '3 秒留香随身补喷')
    assert.equal(seam.getView(product.handle)?.id, product.id)
  })
})
