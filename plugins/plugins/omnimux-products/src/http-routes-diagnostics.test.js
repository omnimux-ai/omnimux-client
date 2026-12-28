import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createProductsDispatcher } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { LinkImportError } from './page-source-fetcher.js'

const tempRoots = []

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop(), { recursive: true, force: true })
  }
})

function makeDispatcher(importFromUrl) {
  const root = mkdtempSync(join(tmpdir(), 'products-diag-'))
  tempRoots.push(root)
  const library = createLibraryStore({
    paths: {
      libraryFile: join(root, 'library.json'),
      mediaDir: join(root, 'media'),
    },
  })
  return createProductsDispatcher({ library, importFromUrl })
}

function postImport(body) {
  return {
    method: 'POST',
    url: '/omnimux/products/import-from-link',
    origin: 'http://127.0.0.1:3210',
    body,
  }
}

describe('ProductsDispatcher import-from-link structured diagnostics', () => {
  it('omits reason for untyped link-import-failed errors while preserving HTTP 502 and error code', async () => {
    const dispatcher = makeDispatcher(async () => {
      throw new LinkImportError('link-import-failed', 'the page responded HTTP 500')
    })
    const failed = await dispatcher.dispatch(postImport({ url: 'https://shop.example.com/p/1' }))
    assert.equal(failed.status, 502)
    assert.equal(failed.body.error, 'link-import-failed')
    assert.equal(failed.body.reason, undefined)
  })

  it('includes structured reason on all five classified link-import-failed errors', async () => {
    for (const reason of ['proxy-blocked', 'site-blocked', 'timeout', 'network-unreachable', 'cloud-unavailable']) {
      const dispatcher = makeDispatcher(async () => {
        throw new LinkImportError('link-import-failed', 'the page could not be read', reason)
      })
      const failed = await dispatcher.dispatch(postImport({ url: 'https://shop.example.com/p/1' }))
      assert.equal(failed.status, 502)
      assert.equal(failed.body.error, 'link-import-failed')
      assert.equal(failed.body.reason, reason)
    }
  })

  it('includes empty-content and invalid-url reasons with their existing HTTP status codes', async () => {
    const emptyDispatcher = makeDispatcher(async () => {
      throw new LinkImportError('link-import-empty', 'no product information was found on the page')
    })
    const emptyRes = await emptyDispatcher.dispatch(postImport({ url: 'https://shop.example.com/p/1' }))
    assert.equal(emptyRes.status, 422)
    assert.equal(emptyRes.body.error, 'link-import-empty')
    assert.equal(emptyRes.body.reason, 'empty-content')

    const invalidDispatcher = makeDispatcher(async () => {
      throw new LinkImportError('invalid-url', 'the page url is not a valid url')
    })
    const invalidRes = await invalidDispatcher.dispatch(postImport({ url: 'https://shop.example.com/p/1' }))
    assert.equal(invalidRes.status, 400)
    assert.equal(invalidRes.body.error, 'invalid-url')
    assert.equal(invalidRes.body.reason, 'invalid-url')
  })
})
