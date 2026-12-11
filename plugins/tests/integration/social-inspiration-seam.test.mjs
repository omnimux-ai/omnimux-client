import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { apply as applyInspiration } from '../../plugins/omnimux-inspiration/src/index.js'
import { apply as applySocial } from '../../plugins/omnimux-social/src/index.js'

const tempDirs = []
const disposers = []

afterEach(async () => {
  while (disposers.length > 0) {
    const fn = disposers.pop()
    await Promise.resolve(fn?.()).catch((err) => {
      console.warn('cleanup warning:', err?.message || err)
    })
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeSharedHarness(dshHome) {
  const services = new Map()
  const tools = new Map()
  const routes = []
  const effects = []
  const listeners = []

  const makeCtx = () => ({
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    tools: {
      register: (tool) => tools.set(tool.name, tool),
      get: (name) => tools.get(name),
      list: () => [...tools.values()],
    },
    webServer: {
      register: (route) => {
        routes.push(route)
        return () => {
          const idx = routes.indexOf(route)
          if (idx >= 0) routes.splice(idx, 1)
        }
      },
    },
    provide: (name, value) => { services.set(name, value) },
    get: (name) => services.get(name),
    on: (event, fn) => {
      listeners.push({ event, fn })
      return () => {}
    },
    effect: (factory) => {
      const dispose = factory()
      if (typeof dispose === 'function') effects.push(dispose)
    },
    inject: (deps, cb) => {
      cb({
        get: (name) => (name === 'webServer' ? makeCtx().webServer : services.get(name)),
        webServer: makeCtx().webServer,
        effect: (factory) => {
          const dispose = factory()
          if (typeof dispose === 'function') effects.push(dispose)
        },
        on: (event, fn) => {
          listeners.push({ event, fn })
          return () => {}
        },
      })
    },
  })

  disposers.push(async () => {
    for (const d of effects.splice(0)) {
      await Promise.resolve(d()).catch(() => {})
    }
  })

  async function callHttp(method, url, body) {
    const route = routes.find((r) => url.startsWith(r.path) && r.kind === 'prefix')
    assert.ok(route, `Expected registered HTTP prefix route for ${url}`)
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = Readable.from(payload === '' ? [] : [Buffer.from(payload, 'utf8')])
    req.method = method
    req.url = url
    req.socket = { remoteAddress: '127.0.0.1' }
    req.headers = {
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      ...(payload === '' ? {} : { 'content-type': 'application/json' }),
    }

    const res = new PassThrough()
    let statusCode = 0
    let bodyText = ''
    res.writeHead = function (code) {
      statusCode = code
      return this
    }
    res.on('data', (chunk) => {
      bodyText += chunk.toString('utf8')
    })

    await route.handler(req, res, { sub: 'integration-test' })
    if (!res.writableEnded) {
      await new Promise((resolve) => {
        res.once('finish', resolve)
        res.once('close', resolve)
        setTimeout(resolve, 100)
      })
    }
    return { status: statusCode || res.statusCode, body: bodyText ? JSON.parse(bodyText) : null, dir: dshHome }
  }

  return { services, tools, makeCtx, callHttp }
}

function makeMockSocialDriver() {
  const profiles = []
  let activeUrl = ''
  return {
    getRuntimeStatus: async () => ({
      sidecar: { running: true, userStopped: false },
      agent: { installed: true },
      core: { installed: true },
    }),
    listProfiles: async () => profiles,
    listProxies: async () => [],
    upsertProfile: async (payload) => {
      const created = { id: 'prof_col_1', ...payload }
      profiles.push(created)
      return created
    },
    launchProfile: async ({ id }) => ({ ok: true, id, reused: false }),
    openCdpPage: async () => ({
      createNetworkCapture: () => ({
        start: async () => {},
        stop: async () => {
          if (activeUrl.includes('tiktok.com')) {
            return [{
              json: {
                userInfo: {
                  user: { uniqueId: 'tt_seam', nickname: 'TT Seam Creator', avatarLarger: 'https://cdn.example.com/tt-av.jpg', signature: 'TT seam bio' },
                  stats: { followerCount: 25000, videoCount: 12 },
                },
                itemList: [{
                  id: '741234567890999888',
                  desc: 'Seam TikTok post',
                  createTime: 1733011200,
                  author: { uniqueId: 'tt_seam' },
                  video: { duration: 19000, width: 1080, height: 1920, cover: { url_list: ['https://cdn.example.com/tt-c.jpg'] }, play_addr: { url_list: ['https://cdn.example.com/tt-v.mp4'] } },
                  stats: { playCount: 41000, diggCount: 1900, commentCount: 70, shareCount: 30, collectCount: 95 },
                }],
              },
            }]
          }
          return [{
            json: {
              user: { user_id: '5f3a1b2c3d4e5f60718293a4', nickname: 'XHS Seam Creator', desc: 'XHS seam bio', images: 'https://cdn.example.com/xhs-av.jpg', fans: '3.2万', note_num: 40 },
              notes: [{
                note_id: '674d1234567890abcdef5555',
                display_title: 'Seam XHS Note',
                type: 'normal',
                time: 1733011200000,
                cover: { url_default: 'https://cdn.example.com/xhs-c.jpg' },
                interact_info: { view_count: 15000, liked_count: '880', collected_count: '310' },
              }],
            },
          }]
        },
      }),
      call: async (method, params) => {
        if (method === 'Page.navigate' && params?.url) activeUrl = params.url
        return {}
      },
      evalMain: async () => ({
        url: activeUrl || 'https://www.tiktok.com/@tt_seam',
        title: 'Creator Profile',
        text: 'Works feed',
      }),
      dispose: async () => {},
    }),
    stopProfile: async () => {},
  }
}

async function waitForRivalSettled(callHttp) {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const status = await callHttp('GET', '/omnimux/inspiration/local/rival-accounts/status')
    const data = status.body?.data
    const list = await callHttp('GET', '/omnimux/inspiration/local/rival-accounts')
    const items = list.body?.data?.items || []
    const pending = items.some((row) => row.refresh_state === 'queued' || row.refresh_state === 'running')
    if (data && data.running.length === 0 && data.queued.length === 0 && !pending) {
      return { status: data, listing: list.body.data }
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('Timed out waiting for rival-accounts queue to settle')
}

describe('Real two-plugin integration: omnimux-social <-> omnimux-inspiration', () => {
  for (const order of ['social-first', 'inspiration-first']) {
    it(`resolves omnimuxSocial lazily in "${order}" order, collects TikTok + Xiaohongshu with zero cloud quota, and keeps analyticsStore clean`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'social-insp-seam-'))
      tempDirs.push(root)
      const prevDshHome = process.env.DSH_HOME
      process.env.DSH_HOME = root

      try {
        const harness = makeSharedHarness(root)
        let cloudCalls = 0
        harness.services.set('socialData', {
          fetch: async () => {
            cloudCalls += 1
            throw new Error('Hub socialData must not be called')
          },
        })

        let socialHandle
        const driver = makeMockSocialDriver()
        if (order === 'social-first') {
          socialHandle = applySocial(harness.makeCtx(), {
            releaseChannel: 'development',
            home: root,
            dshHome: root,
            driver,
          })
          applyInspiration(harness.makeCtx())
        } else {
          applyInspiration(harness.makeCtx())
          socialHandle = applySocial(harness.makeCtx(), {
            releaseChannel: 'development',
            home: root,
            dshHome: root,
            driver,
          })
        }

        const ttImport = await harness.callHttp('POST', '/omnimux/inspiration/local/rival-accounts', {
          url: 'https://www.tiktok.com/@tt_seam',
        })
        assert.equal(ttImport.status, 201)
        const xhsImport = await harness.callHttp('POST', '/omnimux/inspiration/local/rival-accounts', {
          url: 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4',
        })
        assert.equal(xhsImport.status, 201)

        const { status, listing } = await waitForRivalSettled(harness.callHttp)
        assert.equal(cloudCalls, 0)
        assert.equal(status.collection_source, 'omnimux-social')
        assert.equal(status.budget_used.global_calls, 0)
        assert.equal(listing.config_summary.collection_source, 'omnimux-social')
        assert.ok(listing.config_summary.supported_platforms.includes('tiktok'))
        assert.ok(listing.config_summary.supported_platforms.includes('xiaohongshu'))

        assert.equal(listing.items.length, 2)
        for (const item of listing.items) {
          assert.equal(item.refresh_state, 'idle', `${item.platform} should succeed`)
          assert.ok(item.post_count >= 1, `${item.platform} should store collected post`)
        }

        // Verify zero target/competitor pollution inside omnimux-social analyticsStore
        const storedAnalytics = await socialHandle.analyticsStore.readAll()
        assert.equal(storedAnalytics.works.length, 0, 'target collection must not pollute analytics works')
        assert.equal(storedAnalytics.snapshots.length, 0, 'target collection must not pollute analytics snapshots')
        assert.equal(Object.keys(storedAnalytics.accountStates || {}).length, 0, 'target collection must not pollute analytics accountStates')
      } finally {
        if (prevDshHome === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = prevDshHome
      }
    })
  }
})
