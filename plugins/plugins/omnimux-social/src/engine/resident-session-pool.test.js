import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { createResidentSessionPool } from './resident-session-pool.js'

function createFakeDriver({ preRunningIds = [], onStop = null } = {}) {
  const running = new Set(preRunningIds)
  const stops = []
  const launches = []
  const windowStates = new Map([...running].map((id) => [id, 'normal']))
  const targetTabs = new Map([...running].map((id) => [id, [`tab_user_${id}`]]))
  let tabSeq = 1

  const makeCdp = (profileId, targetId) => {
    let navHref = 'about:blank'
    const cdp = {
      targetId,
      navUrls: [],
      guardCalls: [],
      async call(method, params = {}) {
        if (method === 'Page.navigate') {
          navHref = params.url
          cdp.navUrls.push(params.url)
        }
        return {}
      },
      async callBrowser(method, params = {}) {
        if (method === 'Target.getTargets') {
          const list = (targetTabs.get(profileId) || []).map((id) => ({ targetId: id, type: 'page', url: 'about:blank' }))
          return { targetInfos: list }
        }
        if (method === 'Target.createTarget') {
          const id = `tab_task_${tabSeq++}`
          const list = targetTabs.get(profileId) || []
          list.push(id)
          targetTabs.set(profileId, list)
          return { targetId: id }
        }
        if (method === 'Target.closeTarget') {
          const list = targetTabs.get(profileId) || []
          targetTabs.set(profileId, list.filter((id) => id !== params.targetId))
          return {}
        }
        return {}
      },
      async evalMain(expr) {
        if (expr.includes('location.href')) return navHref
        return true
      },
      async getWindowInfo() {
        return { windowId: 101, windowState: windowStates.get(profileId) || 'normal', bounds: { left: 20, top: 40, width: 1200, height: 800 } }
      },
      async startBackgroundWindowGuard(opts) {
        cdp.guardCalls.push(opts)
        windowStates.set(profileId, opts.mode === 'offscreen' ? 'normal' : 'minimized')
        return {
          stop: async () => {},
          getEnforceCount: () => 1,
        }
      },
      async dispose() {},
    }
    return cdp
  }

  return {
    running,
    stops,
    launches,
    windowStates,
    targetTabs,
    async launchProfile({ id, background }) {
      launches.push({ id, background })
      const already = running.has(id)
      running.add(id)
      if (!targetTabs.has(id)) targetTabs.set(id, [`tab_init_${id}`])
      if (!windowStates.has(id)) windowStates.set(id, 'normal')
      return { ok: true, id, reused: already }
    },
    async openCdpPage({ profileId, targetId = '' }) {
      const list = targetTabs.get(profileId) || [`tab_init_${profileId}`]
      const picked = targetId || list[list.length - 1]
      return makeCdp(profileId, picked)
    },
    async stopProfile({ id }) {
      running.delete(id)
      targetTabs.delete(id)
      stops.push(id)
      onStop?.(id)
      return { ok: true }
    },
  }
}

const activePools = []
afterEach(async () => {
  while (activePools.length > 0) {
    await activePools.pop().dispose().catch(() => {})
  }
})

describe('createResidentSessionPool', () => {
  it('reuses a warm resident profile across consecutive acquisitions, engages window guard, resets task tab to about:blank, and expires after 30 min idle', async () => {
    let clock = 1_000_000
    const drv = createFakeDriver()
    const pool = createResidentSessionPool({
      driver: drv,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4, backgroundWindowStrategy: 'auto' }) },
      now: () => clock,
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    const r1 = await pool.withSession({ profileId: 'p1', purpose: 'analytics' }, async (lease) => {
      assert.equal(lease.pooled, true)
      assert.equal(lease.reused, false)
      assert.equal(lease.cdp.guardCalls.length, 1)
      assert.equal(lease.cdp.guardCalls[0].mode, 'minimized')
      await lease.cdp.call('Page.navigate', { url: 'https://www.tiktok.com/@chineseapi' })
      return lease.cdp.targetId
    })

    // Browser stays warm (not stopped) and task tab navigated back to about:blank
    assert.deepEqual(drv.stops, [])
    assert.equal(drv.running.has('p1'), true)
    assert.equal(pool.getSnapshot().count, 1)

    clock += 60_000 // 1 min later -> still well within 30 min TTL
    const r2 = await pool.withSession({ profileId: 'p1', purpose: 'target' }, async (lease) => {
      assert.equal(lease.pooled, true)
      assert.equal(lease.reused, true)
      assert.equal(lease.cdp.targetId, r1)
      return 'ok-reused'
    })
    assert.equal(r2, 'ok-reused')
    assert.equal(drv.stops.length, 0)

    // Advance 31 minutes -> idle sweep reclaims p1
    clock += 31 * 60 * 1000
    const swept = await pool.collectIdleSessions(clock)
    assert.equal(swept, 1)
    assert.deepEqual(drv.stops, ['p1'])
    assert.equal(pool.getSnapshot().count, 0)
  })

  it('evicts oldest idle pool profile on maxLiveProfiles overflow without disturbing user-opened foreground windows', async () => {
    let clock = 500_000
    const drv = createFakeDriver({ preRunningIds: ['user_open'] })
    const pool = createResidentSessionPool({
      driver: drv,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 2 }) },
      now: () => clock,
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    // User-opened profile: must NOT stop, must NOT run WindowGuard when normal
    await pool.withSession({ profileId: 'user_open', isProfileRunning: true }, async (lease) => {
      assert.equal(lease.pooled, false)
      assert.equal(lease.reused, true)
      assert.equal(lease.cdp.guardCalls.length, 0)
    })
    assert.deepEqual(drv.stops, [])

    await pool.withSession({ profileId: 'pool_a' }, async () => {})
    clock += 1000
    await pool.withSession({ profileId: 'pool_b' }, async () => {})
    clock += 1000
    // Adding pool_c must evict oldest pool_a (LRU) and preserve user_open + pool_b
    await pool.withSession({ profileId: 'pool_c' }, async () => {})

    assert.deepEqual(drv.stops, ['pool_a'])
    assert.equal(drv.running.has('user_open'), true)
    assert.equal(drv.running.has('pool_b'), true)
    assert.equal(drv.running.has('pool_c'), true)
  })

  it('serializes concurrent operations on the same profileId across pipelines and recycles on proxy drift', async () => {
    const drv = createFakeDriver()
    const pool = createResidentSessionPool({
      driver: drv,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 }) },
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    const order = []
    await Promise.all([
      pool.withSession({ profileId: 'p_sync', proxySignature: 'px:1', purpose: 'analytics' }, async () => {
        order.push('start-1')
        await new Promise((r) => setTimeout(r, 25))
        order.push('end-1')
      }),
      pool.withSession({ profileId: 'p_sync', proxySignature: 'px:1', purpose: 'target' }, async () => {
        order.push('start-2')
        order.push('end-2')
      }),
    ])
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2'])

    // Proxy signature change must recycle the warm profile cleanly before relaunch
    await pool.withSession({ profileId: 'p_sync', proxySignature: 'px:2', purpose: 'target' }, async (lease) => {
      assert.equal(lease.reused, false)
    })
    assert.deepEqual(drv.stops, ['p_sync'])
  })

  it('honors explicit autoClose: true immediately and releases all pool entries on dispose()', async () => {
    const drv = createFakeDriver()
    const pool = createResidentSessionPool({
      driver: drv,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 }) },
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    await pool.withSession({ profileId: 'p_once', autoClose: true }, async (lease) => {
      assert.equal(lease.pooled, false)
    })
    assert.deepEqual(drv.stops, ['p_once'])

    await pool.withSession({ profileId: 'p_keep' }, async () => {})
    assert.equal(drv.running.has('p_keep'), true)

    await pool.dispose()
    assert.deepEqual(drv.stops, ['p_once', 'p_keep'])
    assert.equal(pool.getSnapshot().count, 0)
  })

  it('detaches active guard cleanly mid-session on interactive handoff and stops orphaned cold launches on CDP attach failure', async () => {
    let guardStopCalls = 0
    let guardEnforceFinals = []
    const navUrls = []
    const drv = {
      running: new Set(),
      stops: [],
      async launchProfile({ id }) {
        this.running.add(id)
        return { ok: true, id, reused: false }
      },
      async openCdpPage({ profileId }) {
        if (profileId === 'p_cdp_fail') return null
        return {
          targetId: 'tab_handoff',
          async call(method, params = {}) {
            if (method === 'Page.navigate') navUrls.push(params.url)
            return {}
          },
          async callBrowser(method) {
            if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'tab_handoff', type: 'page', url: 'about:blank' }] }
            return {}
          },
          async evalMain() { return 'https://www.tiktok.com/' },
          async getWindowInfo() { return { windowId: 1, windowState: 'normal', bounds: {} } },
          async startBackgroundWindowGuard() {
            return {
              stop: async ({ enforceFinal } = {}) => {
                guardStopCalls += 1
                guardEnforceFinals.push(Boolean(enforceFinal))
              },
              getEnforceCount: () => 1,
            }
          },
          async dispose() {},
        }
      },
      async stopProfile({ id }) {
        this.running.delete(id)
        this.stops.push(id)
        return { ok: true }
      },
    }

    const pool = createResidentSessionPool({
      driver: drv,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 }) },
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    // 1) Interactive handoff while resident session is mid-work must stop guard and NOT reset tab to about:blank or stop profile
    await pool.withSession({ profileId: 'p_handoff' }, async (lease) => {
      assert.equal(lease.pooled, true)
      const detached = await pool.detachUserInteractive('p_handoff')
      assert.equal(detached, true)
    })
    assert.equal(guardStopCalls, 1)
    assert.deepEqual(guardEnforceFinals, [false])
    assert.equal(navUrls.includes('about:blank'), false)
    assert.equal(drv.stops.includes('p_handoff'), false)

    // 2) Cold start where openCdpPage fails must stop the launched profile immediately so it does not leak
    let sawCdpError = null
    await pool.withSession({ profileId: 'p_cdp_fail' }, async (lease) => {
      sawCdpError = lease.cdpError
    })
    assert.equal(sawCdpError.reasonCode, 'cdp_unavailable')
    assert.deepEqual(drv.stops, ['p_cdp_fail'])
  })

  it('prevents idle/LRU eviction race during slow acquisition and handles headless=false + needs_human_auth ownership cleanly', async () => {
    let clock = 1_000_000
    const drv = createFakeDriver()
    let slowLoadDelay = 0
    const pool = createResidentSessionPool({
      driver: drv,
      configStore: {
        load: async () => {
          if (slowLoadDelay > 0) await new Promise((r) => setTimeout(r, slowLoadDelay))
          return { residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 }
        },
      },
      now: () => clock,
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    // 1) Warm profile p_race, advance clock past 30 min idle, then re-acquire while sweep races during slow config load
    await pool.withSession({ profileId: 'p_race' }, async () => {})
    clock += 1_900_000
    slowLoadDelay = 30
    const sweepPromise = pool.collectIdleSessions(clock)
    const acquirePromise = pool.withSession({ profileId: 'p_race' }, async (lease) => {
      assert.equal(lease.reused, true)
      return 'acquired'
    })
    const [acqResult, swept] = await Promise.all([acquirePromise, sweepPromise])
    assert.equal(acqResult, 'acquired')
    assert.equal(swept, 0, 'concurrent idle sweep must not evict a profile locked for active acquisition')
    assert.equal(drv.stops.includes('p_race'), false)
    slowLoadDelay = 0

    // 2) Re-acquiring warm profile with headless=false + autoClose=false drops pool ownership permanently
    await pool.withSession({ profileId: 'p_race', headless: false, autoClose: false }, async (lease) => {
      assert.equal(lease.pooled, false)
    })
    assert.equal(pool.getSnapshot().count, 0)
    clock += 2_000_000
    assert.equal(await pool.collectIdleSessions(clock), 0)
    assert.equal(drv.stops.includes('p_race'), false)

    // 3) Visible headless=false + needs_human_auth keeps browser open for human; cold headless=false + ok stops browser
    await pool.withSession({ profileId: 'p_auth', headless: false, autoClose: 'pool' }, async (lease) => {
      lease.markStatus('needs_human_auth')
    })
    assert.equal(drv.stops.includes('p_auth'), false, 'needs_human_auth must leave visible window open for human login')

    await pool.withSession({ profileId: 'p_vis_ok', headless: false, autoClose: 'pool' }, async (lease) => {
      lease.markStatus('ok')
    })
    assert.equal(drv.stops.includes('p_vis_ok'), true, 'completed cold headless=false run must close when autoClose !== false')
  })

  it('uses blankTaskTarget directly in a single attach and surfaces real openCdpPage errors with warning logs', async () => {
    const warnings = []
    const openArgs = []
    const drv = {
      running: new Set(),
      stops: [],
      async launchProfile({ id }) {
        this.running.add(id)
        return { ok: true, id, reused: false }
      },
      async openCdpPage(args) {
        openArgs.push(args)
        if (args.profileId === 'p_err') {
          throw new Error('Timed out connecting to loopback CDP WebSocket')
        }
        return {
          targetId: 't_direct_blank',
          createdTargetId: 't_direct_blank',
          blankTaskTarget: true,
          async call() { return {} },
          async callBrowser() { throw new Error('must not perform second Target.createTarget when blankTaskTarget is true') },
          async evalMain() { return 'about:blank' },
          async getWindowInfo() { return { windowId: 1, windowState: 'minimized', bounds: {} } },
          async startBackgroundWindowGuard() { return { stop: async () => {}, getEnforceCount: () => 0 } },
          async dispose() {},
        }
      },
      async stopProfile({ id }) {
        this.running.delete(id)
        this.stops.push(id)
        return { ok: true }
      },
    }
    const pool = createResidentSessionPool({
      driver: drv,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 }) },
      logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
      sweepIntervalMs: 0,
    })
    activePools.push(pool)

    const tid = await pool.withSession({ profileId: 'p_direct', urlHint: 'x.com' }, async (lease) => {
      assert.equal(lease.pooled, true)
      return lease.cdp.targetId
    })
    assert.equal(tid, 't_direct_blank')
    assert.equal(openArgs.length, 1, 'blankTaskTarget must attach in one openCdpPage call')
    assert.equal(openArgs[0].createBlankTarget, true)
    assert.equal(openArgs[0].urlHint, '')

    let surfaced = null
    await pool.withSession({ profileId: 'p_err' }, async (lease) => {
      surfaced = lease.cdpError
    })
    assert.equal(surfaced.reasonCode, 'cdp_unavailable')
    assert.match(surfaced.message, /Timed out connecting to loopback CDP WebSocket/)
    assert.ok(warnings.some((w) => w.meta?.profileId === 'p_err' && /Timed out/.test(w.meta?.error || '')))
    assert.deepEqual(drv.stops, ['p_err'])
  })
})
