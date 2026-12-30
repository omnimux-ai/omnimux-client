import { SocialError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import { createCdpPageSession } from './cdp-session.js'

/**
 * Create browser page, window focus, DOM interaction, screenshot, and CDP
 * session methods for PiBrowseDriver.
 */
export function createPiBrowsePages({
  deps,
  ipcClient,
  sidecar,
  logger,
  liveEndpoints,
  callIpc,
  markOfflineIfError,
  resolveWsEndpoint,
  launchProfile,
}) {
  /**
   * Bring a running background fingerprint browser window to the foreground for manual auth/verification.
   */
  async function focusProfile({ id, urlHint = '' } = {}) {
    if (!id) throw new SocialError('invalid-input', 'profile id is required')
    if (!sidecar.getStatus().running) {
      return { ok: false, id, profileId: id, focused: false, reason: 'sidecar-offline' }
    }
    const existing = liveEndpoints.get(id)
    if (existing) {
      liveEndpoints.set(id, { ...existing, background: false })
    }
    if (typeof deps.cdpSessionFactory === 'function') {
      const session = await deps.cdpSessionFactory({
        profileId: id,
        background: false,
        urlHint,
        targetId: existing?.activeTargetId || '',
      }).catch(() => null)
      if (!session) return { ok: false, id, profileId: id, focused: false }
      try {
        const focused = Boolean(await session.bringToFront?.())
        return { ok: focused, id, profileId: id, focused }
      } finally {
        await session.dispose?.().catch(() => {})
      }
    }
    const wsEndpoint = await resolveWsEndpoint(id)
    if (!wsEndpoint) {
      return { ok: false, id, profileId: id, focused: false }
    }
    let session = null
    try {
      session = await createCdpPageSession({
        wsEndpoint,
        background: false,
        urlHint,
        targetId: existing?.activeTargetId || '',
        WebSocketImpl: deps.WebSocketImpl,
        logger,
      })
      const focused = Boolean(await session.bringToFront())
      return { ok: focused, id, profileId: id, focused }
    } catch (err) {
      logger?.warn?.('omnimux-social: focusProfile warning', {
        profileId: id,
        error: err instanceof Error ? err.message : String(err),
      })
      return { ok: false, id, profileId: id, focused: false }
    } finally {
      await session?.dispose?.().catch(() => {})
    }
  }

  async function listOpenPages({ profileId, maxChars = 1500 } = {}) {
    const current = sidecar.getStatus()
    if (!current.running || !profileId) return []
    const res = await ipcClient.call('page.read', { id: profileId, max_chars: maxChars }).catch((err) => {
      markOfflineIfError(err, current.generation)
      logger?.warn?.('omnimux-social: page.read warning', { error: err?.message })
      return null
    })
    if (!res || typeof res !== 'object') return []
    if (Array.isArray(res.pages)) return res.pages
    if (res.url || res.title || res.text || Array.isArray(res.elements)) {
      return [{
        url: String(res.url || ''),
        title: String(res.title || ''),
        text: String(res.text || ''),
        elements: Array.isArray(res.elements) ? res.elements : [],
      }]
    }
    return []
  }

  async function openCdpPage({
    profileId,
    background = true,
    urlHint = '',
    targetId = '',
    createBlankTarget = false,
    preferBlank = false,
    createBlankBackground = false,
  } = {}) {
    if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
    if (!sidecar.getStatus().running) {
      throw new SocialError('sidecar-offline', 'fury-agent sidecar is not running', { profileId })
    }
    const preferredTargetId = createBlankTarget
      ? targetId
      : (targetId || liveEndpoints.get(profileId)?.activeTargetId || '')
    if (typeof deps.cdpSessionFactory === 'function') {
      return deps.cdpSessionFactory({
        profileId,
        background,
        urlHint,
        targetId: preferredTargetId,
        createBlankTarget,
        preferBlank,
        createBlankBackground,
      })
    }
    const maxAttempts = Number.isInteger(deps.cdpConnectRetries) && deps.cdpConnectRetries > 0 ? deps.cdpConnectRetries : 20
    const retryDelayMs = Number.isFinite(Number(deps.cdpConnectDelayMs)) ? Number(deps.cdpConnectDelayMs) : 500
    const maxDurationMs = Number.isFinite(Number(deps.cdpConnectTimeoutMs)) && Number(deps.cdpConnectTimeoutMs) > 0
      ? Number(deps.cdpConnectTimeoutMs)
      : 20_000
    const deadline = Date.now() + maxDurationMs
    let lastErr = null
    let attemptsRun = 0
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      attemptsRun = attempt + 1
      const remainingMs = Math.max(1, deadline - Date.now())
      const wsEndpoint = await resolveWsEndpoint(profileId)
      if (wsEndpoint) {
        try {
          return await createCdpPageSession({
            wsEndpoint,
            background: Boolean(background),
            urlHint,
            targetId: preferredTargetId,
            createBlankTarget,
            preferBlank,
            createBlankBackground,
            attachTimeoutMs: remainingMs,
            WebSocketImpl: deps.WebSocketImpl,
            logger,
          })
        } catch (err) {
          lastErr = err
          const cached = liveEndpoints.get(profileId)
          if (cached) {
            liveEndpoints.set(profileId, { ...cached, wsEndpoint: null })
          }
        }
      } else {
        lastErr = new SocialError(
          'runtime-unavailable',
          `No CDP WebSocket endpoint available for profile "${profileId}" (ensure launch with cdp: true)`,
        )
      }
      if (attempt + 1 >= maxAttempts || Date.now() >= deadline) break
      const waitMs = Math.max(0, Math.min(retryDelayMs, deadline - Date.now()))
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs))
    }
    if (lastErr) {
      logger?.warn?.('omnimux-social: openCdpPage exhausted retries', {
        profileId,
        attempts: attemptsRun,
        error: lastErr instanceof Error ? lastErr.message : String(lastErr),
      })
    }
    throw lastErr
  }

  async function openUrl({ profileId, url, background = false, cdp = true, reuseIfRunning = true, waitUntilLoad = true } = {}) {
    if (!profileId || !url) throw new SocialError('invalid-input', 'profileId and url are required')
    const shouldWaitForLoad = waitUntilLoad !== false
    const launched = await launchProfile({
      id: profileId,
      ...(shouldWaitForLoad ? { url: String(url) } : {}),
      cdp,
      background,
      reuseIfRunning,
    })

    if (!shouldWaitForLoad) {
      let navigatedViaCdp = false
      if (cdp !== false) {
        let navCdp = null
        try {
          navCdp = await openCdpPage({ profileId, background })
          const oldTargetId = navCdp.targetId || null
          const sendTarget = (m, p) => (typeof navCdp.callBrowser === 'function' ? navCdp.callBrowser(m, p) : navCdp.call(m, p))
          const created = await sendTarget('Target.createTarget', { url: String(url) })
          if (created?.targetId) {
            const prev = liveEndpoints.get(profileId) || {}
            liveEndpoints.set(profileId, { ...prev, activeTargetId: created.targetId })
            if (!background) {
              await sendTarget('Target.activateTarget', { targetId: created.targetId }).catch(() => {})
            }
            if (oldTargetId && oldTargetId !== created.targetId) {
              await sendTarget('Target.closeTarget', { targetId: oldTargetId }).catch(() => {})
            }
            navigatedViaCdp = true
          } else {
            await navCdp.call('Page.navigate', { url: String(url) })
            navigatedViaCdp = true
          }
        } catch (err) {
          logger?.warn?.('omnimux-social: openUrl non-blocking CDP navigation fallback to IPC', {
            error: err instanceof Error ? err.message : String(err),
          })
        } finally {
          await navCdp?.dispose?.().catch(() => {})
        }
      }
      if (!navigatedViaCdp) {
        const prev = liveEndpoints.get(profileId)
        if (prev?.activeTargetId) {
          liveEndpoints.set(profileId, { ...prev, activeTargetId: null })
        }
        await callIpc('page.navigate', { id: profileId, url: String(url) }, { timeoutMs: 30_000 }).catch((navErr) => {
          logger?.warn?.('omnimux-social: openUrl fallback page.navigate warning', { error: navErr?.message })
        })
      }
      return { ok: true, profileId, url: String(url), reused: Boolean(launched.reused), launch: launched.launch, pages: [] }
    }

    const prevEndpoint = liveEndpoints.get(profileId)
    if (prevEndpoint?.activeTargetId) {
      liveEndpoints.set(profileId, { ...prevEndpoint, activeTargetId: null })
    }

    if (!launched.reused) {
      try {
        await callIpc('page.navigate', { id: profileId, url: String(url) }, { timeoutMs: 30_000 })
      } catch (err) {
        logger?.warn?.('omnimux-social: openUrl page.navigate retrying after cold launch', { error: err?.message })
        await new Promise((r) => setTimeout(r, deps.cdpConnectDelayMs ?? 400))
        await callIpc('page.navigate', { id: profileId, url: String(url) }, { timeoutMs: 30_000 }).catch((retryErr) => {
          logger?.warn?.('omnimux-social: openUrl page.navigate warning', { error: retryErr?.message })
        })
      }
    }
    const pages = await listOpenPages({ profileId })
    return { ok: true, profileId, url: String(url), reused: Boolean(launched.reused), launch: launched.launch, pages }
  }

  async function readPage({ profileId, url, maxChars = 6000 } = {}) {
    if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
    const current = sidecar.getStatus()
    if (!current.running) return { available: false, pages: [], text: '' }
    const ipcRes = await ipcClient.call('page.read', { id: profileId, max_chars: maxChars }).catch((err) => {
      markOfflineIfError(err, current.generation)
      logger?.warn?.('omnimux-social: readPage page.read warning', { error: err?.message })
      return null
    })
    if (ipcRes && typeof ipcRes === 'object') {
      const page = {
        url: String(ipcRes.url || url || ''),
        title: String(ipcRes.title || ''),
        text: String(ipcRes.text || ''),
        elements: Array.isArray(ipcRes.elements) ? ipcRes.elements : [],
      }
      return {
        available: true,
        pages: Array.isArray(ipcRes.pages) ? ipcRes.pages : [page],
        url: page.url,
        title: page.title,
        text: page.text,
        elements: page.elements,
      }
    }
    if (typeof deps.callMcpTool === 'function') {
      const res = await deps.callMcpTool('fury_read_page', {
        profile_id: profileId,
        ...(url ? { url } : {}),
      }).catch((err) => {
        logger?.warn?.('omnimux-social: readPage mcp warning', { error: err?.message })
        return null
      })
      if (res && typeof res === 'object') {
        return { available: true, pages: [], ...res }
      }
    }
    return {
      available: false,
      pages: [],
      url: url || '',
      title: '',
      text: '',
      elements: [],
    }
  }

  async function clickElement({ profileId, element } = {}) {
    if (!profileId || !element) throw new SocialError('invalid-input', 'profileId and element are required')
    return callIpc('page.click', { id: profileId, element: String(element) })
  }

  async function typeElement({ profileId, element, text = '', submit = false } = {}) {
    if (!profileId || !element) throw new SocialError('invalid-input', 'profileId and element are required')
    return callIpc('page.type', {
      id: profileId,
      element: String(element),
      text: String(text ?? ''),
      submit: Boolean(submit),
    })
  }

  async function captureScreenshot({ profileId, outPath } = {}) {
    if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
    const safeOut = outPath ? validateUserPath(outPath, { label: 'outPath', requireAbsolute: true }) : null
    return callIpc('page.screenshot', {
      id: profileId,
      ...(safeOut ? { out_path: safeOut } : {}),
    })
  }

  return {
    focusProfile,
    listOpenPages,
    openUrl,
    readPage,
    clickElement,
    typeElement,
    captureScreenshot,
    openCdpPage,
  }
}
