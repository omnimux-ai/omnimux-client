import assert from 'node:assert/strict'
import test from 'node:test'
import { cloudFilter, cloudManifest, cloudPage, cloudSearch } from './api.js'

test('catalog metadata uses one Host and every page operation carries its manifest version', async (t) => {
  const urls = []
  const prior = globalThis.fetch
  const priorOverride = globalThis.__OMNIMUX_CLOUD_ASSETS_BASE_URL__
  globalThis.__OMNIMUX_CLOUD_ASSETS_BASE_URL__ = 'https://outdated.example/catalog'
  globalThis.fetch = async (url) => {
    urls.push(String(url))
    return Response.json({ items: [] })
  }
  t.after(() => {
    globalThis.fetch = prior
    if (priorOverride === undefined) delete globalThis.__OMNIMUX_CLOUD_ASSETS_BASE_URL__
    else globalThis.__OMNIMUX_CLOUD_ASSETS_BASE_URL__ = priorOverride
  })
  await cloudManifest({ force: true })
  await cloudPage('scene/城市 街景', 1, 'r1')
  await cloudSearch({ q: '卧室', category: 'scene', version: 'r1' })
  await cloudFilter({ tokens: ['female'], version: 'r1' })
  assert.deepEqual(urls, [
    '/omnimux/assets/cloud/manifest.json',
    '/omnimux/assets/cloud/scene/%E5%9F%8E%E5%B8%82%20%E8%A1%97%E6%99%AF/page-0001.json?version=r1',
    '/omnimux/assets/cloud/search?q=%E5%8D%A7%E5%AE%A4&category=scene&version=r1',
    '/omnimux/assets/cloud/filter?dims=female&version=r1',
  ])
})
