import { SocialError } from '../errors.js'
import { redactLogLine } from '../redact.js'

const DEFAULT_IDLE_MS = 1_800_000 // 30 minutes
const DEFAULT_MAX_LIVE = 4
const DEFAULT_SWEEP_MS = 60_000
const TASK_TAB_MARKER_PREFIX = 'omx-social-task:'

function clampInt(raw, min, max, fallback) {
  const num = Number(raw)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(num)))
}

/**
 * Shared 30-minute resident background browser session pool:
 * - Coordinates per-profile serial mutex across Analytics and Target collection
 * - Reuses warm background profiles with a durable `window.name` task tab reset to `about:blank`
 * - Enforces background window minimization / offscreen guard without disturbing user-opened windows
 * - Handles LRU eviction, proxy-signature change recycling, idle timeout sweeping, and dispose teardown
 */
export function createResidentSessionPool({
  driver,
  configStore = null,
  now = () => Date.now(),
  logger = undefined,
  sweepIntervalMs = DEFAULT_SWEEP_MS,
  resolvedAutoWindowStrategy = 'minimized',
} = {}) {
  /** @type {Map<string, { profileId: string, ownedByPool: boolean, inUse: boolean, proxySignature: string, taskTargetId: string | null, purpose: string, acquiredCount: number, createdAt: number, lastUsedAt: number }>} */
  const entries = new Map()
  const profileLocks = new Map()
  const activeGuards = new Map()
  let sweepTimer = null
  let disposed = false

  function withProfileLock(profileId, fn) {
    const key = String(profileId || '').trim()
    if (!key) return Promise.resolve().then(fn)
    const prev = profileLocks.get(key) || Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    const tracked = run.finally(() => {
      if (profileLocks.get(key) === tracked) {
        profileLocks.delete(key)
      }
    })
    profileLocks.set(key, tracked)
    return tracked
  }

  async function readPoolSettings() {
    const loaded = configStore && typeof configStore.load === 'function'
      ? await configStore.load().catch(() => ({}))
      : {}
    const residentSessions = loaded?.residentSessions !== false
    const rawIdleSec = Number(loaded?.sessionIdleSeconds)
    const sessionIdleMs = Number.isFinite(rawIdleSec)
      ? (rawIdleSec <= 0 ? 0 : clampInt(rawIdleSec, 60, 7200, 1800) * 1000)
      : DEFAULT_IDLE_MS
    const maxLiveProfiles = clampInt(loaded?.maxLiveProfiles, 1, 6, DEFAULT_MAX_LIVE)
    const rawStrategy = typeof loaded?.backgroundWindowStrategy === 'string'
      ? loaded.backgroundWindowStrategy.trim().toLowerCase()
      : 'auto'
    const windowStrategy = rawStrategy === 'minimized' || rawStrategy === 'offscreen'
      ? rawStrategy
      : (resolvedAutoWindowStrategy === 'offscreen' ? 'offscreen' : 'minimized')
    return { residentSessions, sessionIdleMs, maxLiveProfiles, windowStrategy }
  }

  function ensureSweepTimer() {
    if (disposed || sweepTimer || !(sweepIntervalMs > 0)) return
    sweepTimer = setInterval(() => {
      void collectIdleSessions().catch((err) => {
        logger?.warn?.('omnimux-social: resident session idle sweep warning', {
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      })
    }, sweepIntervalMs)
    sweepTimer.unref?.()
  }

  async function stopEntryProfile(profileId, reason = 'release') {
    const entry = entries.get(profileId)
    if (!entry || !entry.ownedByPool || entry.inUse) return false
    entries.delete(profileId)
    if (typeof driver?.stopProfile === 'function') {
      await driver.stopProfile({ id: profileId }).catch((err) => {
        logger?.warn?.('omnimux-social: resident pool stopProfile warning', {
          profileId,
          reason,
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      })
    }
    return true
  }

  async function evictLruIfNeeded(maxLiveProfiles, excludeProfileId = '') {
    const candidates = [...entries.values()]
      .filter((e) => e.ownedByPool && !e.inUse && e.profileId !== excludeProfileId)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    const liveOwned = [...entries.values()].filter((e) => e.ownedByPool).length
    const needed = Math.max(0, liveOwned - (maxLiveProfiles - (entries.get(excludeProfileId)?.ownedByPool ? 0 : 1)))
    if (needed <= 0) return 0
    let evicted = 0
    for (const candidate of candidates) {
      if (evicted >= needed) break
      if (profileLocks.has(candidate.profileId)) continue
      const stopped = await withProfileLock(candidate.profileId, () => stopEntryProfile(candidate.profileId, 'lru-evict'))
      if (stopped) evicted += 1
    }
    return evicted
  }

  async function collectIdleSessions(nowMs = now()) {
    const settings = await readPoolSettings()
    if (!settings.sessionIdleMs) return 0
    const candidateIds = [...entries.values()]
      .filter((entry) => (
        entry.ownedByPool &&
        !entry.inUse &&
        nowMs - entry.lastUsedAt >= settings.sessionIdleMs
      ))
      .map((entry) => entry.profileId)
    let closed = 0
    for (const pid of candidateIds) {
      if (profileLocks.has(pid)) continue
      const stopped = await withProfileLock(pid, async () => {
        const latest = entries.get(pid)
        if (!latest || !latest.ownedByPool || latest.inUse) return false
        if (now() - latest.lastUsedAt < settings.sessionIdleMs) return false
        return stopEntryProfile(pid, 'idle-timeout')
      })
      if (stopped) closed += 1
    }
    return closed
  }

  async function detachUserInteractive(profileId) {
    const key = String(profileId || '').trim()
    const guard = activeGuards.get(key)
    if (guard) {
      activeGuards.delete(key)
      await guard.stop({ enforceFinal: false }).catch(() => {})
    }
    const entry = entries.get(key)
    if (!entry) return false
    entry.ownedByPool = false
    entry.lastUsedAt = now()
    return true
  }

  function dropProfile(profileId) {
    const key = String(profileId || '').trim()
    activeGuards.delete(key)
    return entries.delete(key)
  }

  async function clearAll() {
    const guards = [...activeGuards.values()]
    activeGuards.clear()
    for (const guard of guards) {
      await guard.stop({ enforceFinal: false }).catch(() => {})
    }
    entries.clear()
    return { ok: true }
  }

  async function releaseProfile(profileId, reason = 'manual-release') {
    const key = String(profileId || '').trim()
    if (!key) return { ok: false, released: false }
    return withProfileLock(key, async () => {
      const released = await stopEntryProfile(key, reason)
      return { ok: true, profileId: key, released }
    })
  }

  async function releaseAll(reason = 'manual-release-all') {
    const targets = [...entries.values()].filter((e) => e.ownedByPool).map((e) => e.profileId)
    let releasedCount = 0
    for (const pid of targets) {
      const res = await releaseProfile(pid, reason)
      if (res.released) releasedCount += 1
    }
    return { ok: true, releasedCount }
  }

  async function openTaskTab({ profileId, background, reuseExistingWindow, preferredTaskTargetId }) {
    let tempTargetId = null
    let persistentTaskTargetId = preferredTaskTargetId || null
    let cdp = null
    let lastCdpError = null
    const captureErr = (stage, err) => {
      if (!err) return
      lastCdpError = err
      logger?.warn?.('omnimux-social: resident pool openCdpPage warning', {
        profileId,
        stage,
        error: redactLogLine(err instanceof Error ? err.message : String(err)),
      })
    }

    if (persistentTaskTargetId) {
      cdp = await driver.openCdpPage({
        profileId,
        background,
        targetId: persistentTaskTargetId,
      }).catch((err) => {
        captureErr('reattach-task-tab', err)
        return null
      })
      if (!cdp) {
        persistentTaskTargetId = null
      }
    }

    if (!cdp) {
      if (reuseExistingWindow || persistentTaskTargetId === null) {
        const controlCdp = await driver.openCdpPage({
          profileId,
          background,
          urlHint: '',
          preferBlank: !reuseExistingWindow,
          createBlankTarget: true,
          createBlankBackground: reuseExistingWindow,
        }).catch((err) => {
          captureErr('open-control-tab', err)
          return null
        })

        if (!controlCdp) {
          return { cdp: null, tempTargetId: null, persistentTaskTargetId: null, error: lastCdpError }
        }

        if (controlCdp.blankTaskTarget === true) {
          cdp = controlCdp
          persistentTaskTargetId = controlCdp.targetId || null
          tempTargetId = reuseExistingWindow ? (controlCdp.createdTargetId || null) : null
        } else if (typeof controlCdp.callBrowser === 'function') {
          let existingTabId = null
          if (!reuseExistingWindow) {
            const targetsRes = await controlCdp.callBrowser('Target.getTargets', {}).catch((err) => {
              captureErr('list-targets', err)
              return null
            })
            const pages = (targetsRes?.targetInfos || []).filter((t) => (
              t?.type === 'page' &&
              !String(t.url || '').startsWith('devtools://') &&
              !String(t.url || '').startsWith('http://fury.invalid/')
            ))
            const blankTab = pages.find((t) => String(t.url || '') === 'about:blank')
            if (blankTab?.targetId) existingTabId = blankTab.targetId
          }

          if (existingTabId) {
            if (controlCdp.targetId === existingTabId) {
              cdp = controlCdp
              persistentTaskTargetId = existingTabId
            } else {
              cdp = await driver.openCdpPage({ profileId, background, targetId: existingTabId }).catch((err) => {
                captureErr('attach-blank-tab', err)
                return null
              })
              if (cdp) {
                persistentTaskTargetId = existingTabId
                await controlCdp.dispose?.().catch((err) => {
                  logger?.debug?.('omnimux-social: resident pool controlCdp dispose warning', {
                    profileId,
                    error: redactLogLine(err instanceof Error ? err.message : String(err)),
                  })
                })
              } else {
                cdp = controlCdp
                persistentTaskTargetId = controlCdp.targetId || null
              }
            }
          } else {
            const created = reuseExistingWindow
              ? await controlCdp.callBrowser('Target.createTarget', { url: 'about:blank', background: true })
                .catch((err) => {
                  logger?.debug?.('omnimux-social: background Target.createTarget fallback', {
                    profileId,
                    error: redactLogLine(err instanceof Error ? err.message : String(err)),
                  })
                  return controlCdp.callBrowser('Target.createTarget', { url: 'about:blank' }).catch((fallbackErr) => {
                    captureErr('create-target', fallbackErr)
                    return null
                  })
                })
              : await controlCdp.callBrowser('Target.createTarget', { url: 'about:blank' }).catch((err) => {
                captureErr('create-target', err)
                return null
              })
            if (created?.targetId) {
              tempTargetId = reuseExistingWindow ? created.targetId : null
              persistentTaskTargetId = created.targetId
              const attached = await driver.openCdpPage({
                profileId,
                background,
                targetId: created.targetId,
              }).catch((err) => {
                captureErr('attach-created-tab', err)
                return null
              })
              if (attached) {
                await controlCdp.dispose?.().catch((err) => {
                  logger?.debug?.('omnimux-social: resident pool controlCdp dispose warning', {
                    profileId,
                    error: redactLogLine(err instanceof Error ? err.message : String(err)),
                  })
                })
                cdp = attached
              } else {
                await controlCdp.callBrowser('Target.closeTarget', { targetId: created.targetId }).catch((err) => {
                  logger?.debug?.('omnimux-social: resident pool closeTarget cleanup warning', {
                    profileId,
                    error: redactLogLine(err instanceof Error ? err.message : String(err)),
                  })
                })
                tempTargetId = null
                persistentTaskTargetId = null
                cdp = controlCdp
              }
            } else {
              cdp = controlCdp
              persistentTaskTargetId = controlCdp.targetId || null
            }
          }
        } else {
          cdp = controlCdp
          persistentTaskTargetId = controlCdp.targetId || null
        }
      }
    }

    if (cdp && typeof cdp.evalMain === 'function') {
      await cdp.evalMain(`(() => { try { window.name = ${JSON.stringify(`${TASK_TAB_MARKER_PREFIX}${profileId}`)}; return true; } catch { return false; } })()`).catch((err) => {
        logger?.debug?.('omnimux-social: resident pool task tab marker skipped', {
          profileId,
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      })
    }
    return { cdp, tempTargetId, persistentTaskTargetId, error: cdp ? null : lastCdpError }
  }

  /**
   * Run `fn(lease)` inside the per-profile serial lock using the resident pool
   * when enabled (`autoClose !== true`).
   */
  async function withSession({
    profileId,
    profile = null,
    headless = true,
    autoClose = 'pool',
    urlHint = '',
    proxySignature = '',
    purpose = 'collect',
    cdpSession = undefined,
    isProfileRunning = undefined,
  } = {}, fn) {
    if (!profileId) {
      throw new SocialError('invalid-input', 'profileId is required')
    }
    return withProfileLock(profileId, async () => {
      if (disposed) {
        throw new SocialError('runtime-unavailable', 'Resident session pool is disposed')
      }
      // Lock active warm entry immediately before any async waits so idle sweeps/LRU cannot evict it
      const existingPreLock = entries.get(profileId) || null
      if (existingPreLock) {
        existingPreLock.inUse = true
        existingPreLock.lastUsedAt = now()
      }
      let settings
      let usePool = false
      let staleEntry = existingPreLock
      try {
        settings = await readPoolSettings()
        usePool = Boolean(settings.residentSessions && autoClose !== true && headless !== false && !cdpSession)
        if (usePool) ensureSweepTimer()

        if (!usePool && headless === false && existingPreLock?.ownedByPool) {
          // Visible foreground run takes ownership cleanly so pool sweeps never minimize/stop user window
          const activeGuard = activeGuards.get(profileId)
          if (activeGuard) {
            activeGuards.delete(profileId)
            await activeGuard.stop({ enforceFinal: false }).catch(() => {})
          }
          entries.delete(profileId)
          staleEntry = null
        }

        if (staleEntry && staleEntry.ownedByPool && proxySignature && staleEntry.proxySignature !== proxySignature) {
          staleEntry.inUse = false
          await stopEntryProfile(profileId, 'proxy-signature-changed')
        }

        if (usePool) {
          await evictLruIfNeeded(settings.maxLiveProfiles, profileId)
        }
      } catch (prepErr) {
        const cur = entries.get(profileId)
        if (cur) cur.inUse = false
        throw prepErr
      }

      const activeEntry = entries.get(profileId) || null
      const hadPoolEntry = Boolean(existingPreLock?.ownedByPool)
      let cdp = cdpSession || null
      let ownsCdp = false
      let reusedExternal = Boolean(
        isProfileRunning ?? (profile?.running === true || profile?.status === 'running'),
      )
      let ownedByPool = activeEntry?.ownedByPool || false
      let tempTargetId = null
      let launchError = null
      let attachError = null
      let windowGuard = null
      let currentTaskTargetId = activeEntry?.taskTargetId || null
      let previousHref = ''
      let orphanStopped = false
      const leaseState = { outcomeStatus: 'ok' }

      if (ownedByPool || (!usePool && headless === false && hadPoolEntry)) {
        reusedExternal = false
      }

      try {
        if (!cdp) {
          if (typeof driver?.launchProfile === 'function') {
            let launched = null
            try {
              launched = await driver.launchProfile({
                id: profileId,
                cdp: true,
                background: headless !== false,
                reuseIfRunning: true,
              })
            } catch (err) {
              launchError = err
              logger?.warn?.('omnimux-social: pool launchProfile failed', {
                profileId,
                error: redactLogLine(err instanceof Error ? err.message : String(err)),
              })
            }

            if (launched?.reused) {
              if (!ownedByPool && !(headless === false && hadPoolEntry)) {
                reusedExternal = true
              }
            } else if (!launchError) {
              // Cold start performed by us: either pool owns it or one-shot will stop it
              reusedExternal = false
              ownedByPool = usePool
              currentTaskTargetId = null
            }

            if (!launchError && typeof driver?.openCdpPage === 'function') {
              const tabRes = await openTaskTab({
                profileId,
                background: headless !== false,
                reuseExistingWindow: reusedExternal,
                preferredTaskTargetId: ownedByPool ? currentTaskTargetId : null,
              })
              cdp = tabRes.cdp
              tempTargetId = tabRes.tempTargetId
              currentTaskTargetId = tabRes.persistentTaskTargetId
              attachError = tabRes.error || null
              ownsCdp = Boolean(cdp)
            }
          } else if (typeof driver?.openCdpPage === 'function') {
            cdp = await driver.openCdpPage({
              profileId,
              background: headless !== false,
              urlHint,
            }).catch((err) => {
              attachError = err
              logger?.warn?.('omnimux-social: resident pool fallback openCdpPage warning', {
                profileId,
                error: redactLogLine(err instanceof Error ? err.message : String(err)),
              })
              return null
            })
            ownsCdp = Boolean(cdp)
          }
        }

        if (!cdp) {
          if (!launchError && !reusedExternal && !cdpSession && typeof driver?.stopProfile === 'function') {
            orphanStopped = true
            await driver.stopProfile({ id: profileId }).catch((err) => {
              logger?.warn?.('omnimux-social: resident pool orphan stopProfile warning', {
                profileId,
                error: redactLogLine(err instanceof Error ? err.message : String(err)),
              })
            })
          }
          const reasonCode = launchError instanceof SocialError && launchError.code
            ? launchError.code
            : 'cdp_unavailable'
          const detailError = launchError || attachError
          const message = detailError instanceof Error && detailError.message
            ? redactLogLine(detailError.message)
            : 'Isolated CDP session unavailable; ensure runtime core is installed and running.'
          return await fn({
            cdp: null,
            cdpError: { reasonCode, message },
            previousHref: '',
            pooled: false,
            reused: reusedExternal,
          })
        }

        if (typeof cdp.evalMain === 'function') {
          previousHref = await cdp.evalMain('String(location.href || "")').catch(() => '')
        }

        let shouldGuardWindow = false
        if (headless !== false && typeof cdp.startBackgroundWindowGuard === 'function') {
          if (ownedByPool || !reusedExternal) {
            shouldGuardWindow = true
          } else if (typeof cdp.getWindowInfo === 'function') {
            const winInfo = await cdp.getWindowInfo().catch(() => null)
            if (winInfo?.windowState === 'minimized') {
              shouldGuardWindow = true
            }
          }
        }

        if (headless === false && typeof cdp.bringToFront === 'function') {
          await cdp.bringToFront().catch(() => {})
        }
        if (shouldGuardWindow) {
          windowGuard = await cdp.startBackgroundWindowGuard({
            mode: settings.windowStrategy,
            intervalMs: 100,
          }).catch(() => null)
          if (windowGuard) {
            activeGuards.set(profileId, windowGuard)
          }
        }

        const nowMs = now()
        if (usePool && ownedByPool) {
          entries.set(profileId, {
            profileId,
            ownedByPool: true,
            inUse: true,
            proxySignature: proxySignature || activeEntry?.proxySignature || '',
            taskTargetId: currentTaskTargetId,
            purpose,
            acquiredCount: (activeEntry?.acquiredCount || 0) + 1,
            createdAt: activeEntry?.createdAt || nowMs,
            lastUsedAt: nowMs,
          })
        }

        return await fn({
          cdp,
          cdpError: null,
          previousHref: String(previousHref || ''),
          pooled: Boolean(usePool && ownedByPool),
          reused: Boolean(reusedExternal || (ownedByPool && Boolean(activeEntry))),
          markStatus: (status) => {
            if (status) leaseState.outcomeStatus = status
          },
        })
      } finally {
        const entry = entries.get(profileId)
        if (entry) {
          entry.inUse = false
          entry.lastUsedAt = now()
          entry.taskTargetId = currentTaskTargetId
        }
        const stillOwnedByPool = Boolean(entry && entry.ownedByPool === true)
        const userDetached = Boolean(entry && entry.ownedByPool === false)
        const shouldKeepResident = Boolean(usePool && stillOwnedByPool && Boolean(cdp) && !disposed && leaseState.outcomeStatus !== 'cdp_error')

        if (windowGuard && activeGuards.get(profileId) === windowGuard) {
          activeGuards.delete(profileId)
          await windowGuard.stop({ enforceFinal: shouldKeepResident && headless !== false }).catch(() => {})
        }

        if (ownsCdp && cdp) {
          if (shouldKeepResident) {
            // Free heavy DOM / video buffers while keeping warm browser & task tab alive
            await cdp.call?.('Page.navigate', { url: 'about:blank' }).catch(() => {})
          } else if (tempTargetId && !userDetached && typeof cdp.callBrowser === 'function') {
            await cdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch(() => {})
          }
          await cdp.dispose?.().catch(() => {})
        }

        if (userDetached) {
          entries.delete(profileId)
        } else if (!shouldKeepResident && !orphanStopped && !cdpSession && !reusedExternal && autoClose !== false) {
          entries.delete(profileId)
          if (headless !== false || leaseState.outcomeStatus !== 'needs_human_auth') {
            if (typeof driver?.stopProfile === 'function') {
              await driver.stopProfile({ id: profileId }).catch(() => {})
            }
          }
        }
      }
    })
  }

  function getSnapshot(nowMs = now()) {
    const items = [...entries.values()]
      .filter((e) => e.ownedByPool)
      .map((e) => ({
        profileId: e.profileId,
        inUse: Boolean(e.inUse),
        purpose: e.purpose,
        acquiredCount: e.acquiredCount,
        createdAt: e.createdAt,
        lastUsedAt: e.lastUsedAt,
        idleSeconds: Math.max(0, Math.floor((nowMs - e.lastUsedAt) / 1000)),
      }))
    return {
      count: items.length,
      sessions: items,
    }
  }

  async function dispose() {
    disposed = true
    if (sweepTimer) {
      clearInterval(sweepTimer)
      sweepTimer = null
    }
    const guards = [...activeGuards.values()]
    activeGuards.clear()
    for (const guard of guards) {
      await guard.stop({ enforceFinal: false }).catch(() => {})
    }
    const pendingLocks = [...profileLocks.values()]
    if (pendingLocks.length > 0) {
      await Promise.race([
        Promise.allSettled(pendingLocks),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ])
    }
    const targets = [...entries.values()].filter((e) => e.ownedByPool).map((e) => e.profileId)
    entries.clear()
    for (const pid of targets) {
      if (typeof driver?.stopProfile === 'function') {
        await driver.stopProfile({ id: pid }).catch((err) => {
          logger?.warn?.('omnimux-social: resident pool dispose stopProfile warning', {
            profileId: pid,
            error: redactLogLine(err instanceof Error ? err.message : String(err)),
          })
        })
      }
    }
  }

  return {
    withProfileLock,
    withSession,
    collectIdleSessions,
    detachUserInteractive,
    dropProfile,
    clearAll,
    releaseProfile,
    releaseAll,
    getSnapshot,
    dispose,
  }
}
