import assert from 'node:assert/strict'
import test from 'node:test'

test('creative-templates-client: shares generation/cache singleton across duplicate module instances via Symbol.for', async () => {
  const modA = await import('../src/templates/creative-templates-client.js?dup=a')
  const modB = await import('../src/templates/creative-templates-client.js?dup=b')

  modA.resetCreativeTemplates()
  let calls = 0
  const version = 'a'.repeat(64)
  const stubFetch = async () => {
    calls += 1
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          schemaVersion: 1,
          dataVersion: version,
          items: [{ id: 'tpl-1', titleZh: '测试模板', titleEn: 'Test Template', categorySlug: 'ugc' }],
        }
      },
    }
  }

  try {
    const first = await modA.loadCreativeTemplates({ fetchImpl: stubFetch })
    const second = await modB.loadCreativeTemplates({
      fetchImpl: async () => {
        throw new Error('should reuse shared cache across duplicate module instances')
      },
    })
    assert.equal(calls, 1)
    assert.equal(second, first)
    assert.ok(second.some((item) => item.id === 'tpl-1'))

    modB.resetCreativeTemplates()
    await modA.loadCreativeTemplates({ fetchImpl: stubFetch })
    assert.equal(calls, 2, 'resetCreativeTemplates in bundle B invalidates shared cache in bundle A')
  } finally {
    modA.resetCreativeTemplates()
  }
})
