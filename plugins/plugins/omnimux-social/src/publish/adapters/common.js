import { join } from 'node:path'
import { sanitizeSafeHttpUrl } from '../../redact.js'
import { textsRoughlyMatch } from './text-utils.js'

const AUTH_OR_CAPTCHA_URL_RE = /(\/login|\/signup|\/signin|\/auth|\/i\/flow\/login|\/accounts\/login|\/servicelogin|\/passport|\/account\/access|captcha|verify|two[-_]?factor|2fa|arkose|challenge|checkpoint)/i
const AUTH_OR_CAPTCHA_TEXT_RE = /(captcha|verify you are human|security verification|two[- ]?factor|2fa|verification code|log in to tiktok|sign in to continue|arkose|just a moment|attention required!\s*\|\s*cloudflare|checking your browser|enable javascript and cookies to continue|_wafchallengeid|slardarwaf|扫码登录|安全验证|滑块验证|人机验证)/i
export const ANTI_BOT_CHALLENGE_SELECTOR = '._wafchallengeid, .waforiginalreid, #challenge-form, #cf-challenge-running, .cf-turnstile, iframe[src*="challenges.cloudflare.com"], iframe[src*="arkoselabs"]'

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Poll predicate function until it returns a truthy value or timeout elapses.
 */
export async function waitUntil(predicate, { timeoutMs = 15_000, intervalMs = 400 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastVal = null
  while (Date.now() <= deadline) {
    lastVal = await predicate()
    if (lastVal) return lastVal
    await sleep(intervalMs)
  }
  return lastVal
}

/**
 * Detect login / CAPTCHA / 2FA / anti-bot gates from URL, title, text, or DOM challenge markers.
 */
export function detectHumanAuthChallenge(pageSnapshot = {}) {
  const url = String(pageSnapshot.url || '')
  const title = String(pageSnapshot.title || '')
  const text = String(pageSnapshot.text || pageSnapshot.content || pageSnapshot.bodyText || '')
  const verificationUrl = sanitizeSafeHttpUrl(url)
  if (pageSnapshot.wafMarker || pageSnapshot.wafDetected) {
    return {
      detected: true,
      reasonCode: 'needs_human_auth',
      verificationUrl,
      message: 'Detected anti-bot or verification gate; automation halted cleanly without attempting any bypass.',
    }
  }
  if (AUTH_OR_CAPTCHA_URL_RE.test(url)) {
    return {
      detected: true,
      reasonCode: 'needs_human_auth',
      verificationUrl,
      message: 'Browser landed on platform authentication or verification URL; human completion in the isolated profile window is required.',
    }
  }
  if (AUTH_OR_CAPTCHA_TEXT_RE.test(title) || AUTH_OR_CAPTCHA_TEXT_RE.test(text)) {
    return {
      detected: true,
      reasonCode: 'needs_human_auth',
      verificationUrl,
      message: 'Detected login, 2FA, or CAPTCHA gate; automation halted cleanly without attempting any bypass.',
    }
  }
  return { detected: false }
}

/**
 * Format caption plus hashtags cleanly without duplicating existing `#tags`.
 */
export function buildPublishText(record = {}) {
  const base = String(record.caption || record.title || '').trim()
  const tags = Array.isArray(record.tags)
    ? record.tags
        .map((t) => String(t || '').trim())
        .filter(Boolean)
        .map((t) => (t.startsWith('#') ? t : `#${t}`))
    : []
  const missing = tags.filter((tag) => !base.toLowerCase().includes(tag.toLowerCase()))
  return [base, ...missing].filter(Boolean).join(' ').trim()
}

export async function readCdpPageSnapshot(cdp) {
  if (!cdp) return { url: '', title: '', text: '' }
  try {
    const snap = await cdp.evalMain(`(() => ({
      url: String(location.href || ''),
      title: String(document.title || ''),
      text: document.body ? String(document.body.innerText || '').slice(0, 4000) : '',
      wafMarker: document.querySelector(${JSON.stringify(ANTI_BOT_CHALLENGE_SELECTOR)}) ? 'anti_bot_waf_challenge' : '',
    }))()`)
    return snap || { url: '', title: '', text: '' }
  } catch {
    return { url: '', title: '', text: '' }
  }
}

export async function captureDebugShot(driver, cdp, profileId, tag) {
  if (!driver?.debugDir) return null
  const outPath = join(driver.debugDir, `${tag}-${Date.now()}.jpg`)
  try {
    if (cdp && typeof cdp.captureScreenshot === 'function') {
      await cdp.captureScreenshot(outPath)
      return outPath
    }
    if (typeof driver.captureScreenshot === 'function') {
      await driver.captureScreenshot({ profileId, outPath })
      return outPath
    }
  } catch {
    return null
  }
  return null
}

/**
 * Best-effort JPEG evidence capture from an active CDP page session before teardown.
 * Returns a raw Buffer on success or null on timeout/unsupported session.
 */
export async function captureEvidenceBytes(cdp, { quality = 72, timeoutMs = 4_000 } = {}) {
  if (!cdp || typeof cdp.call !== 'function') return null
  const clampedQ = Math.max(30, Math.min(90, Math.round(Number(quality) || 72)))
  let timer = null
  try {
    const res = await Promise.race([
      cdp.call('Page.captureScreenshot', { format: 'jpeg', quality: clampedQ }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('evidence capture timeout')), Math.max(250, timeoutMs))
      }),
    ])
    const data = res && typeof res.data === 'string' ? res.data : ''
    if (!data) return null
    return Buffer.from(data, 'base64')
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Search across all frames in isolated world for the first visible button-like element matching `patternSource`.
 */
export async function findVisibleElementInFrames(cdp, {
  selectors = ['button', '[role="button"]', 'a', '[role="tab"]', '[role="option"]', '[role="menuitem"]', 'tp-yt-paper-item', 'tp-yt-paper-radio-button'],
  patternSource = '',
  patternFlags = 'i',
  excludeSource = '',
  requireEnabled = false,
} = {}) {
  const expr = `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const re = ${patternSource ? `new RegExp(${JSON.stringify(patternSource)}, ${JSON.stringify(patternFlags)})` : 'null'};
    const excludeRe = ${excludeSource ? `new RegExp(${JSON.stringify(excludeSource)}, 'i')` : 'null'};
    const requireEnabled = ${JSON.stringify(Boolean(requireEnabled))};
    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const isDisabled = (el) => Boolean(
      el.disabled ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.getAttribute('data-disabled') === 'true' ||
      String(el.className || '').includes('disabled')
    );
    const seen = new Set();
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!isVisible(el)) continue;
        const txt = String(el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim();
        if (re && !re.test(txt)) continue;
        if (excludeRe && excludeRe.test(txt)) continue;
        const disabled = isDisabled(el);
        if (requireEnabled && disabled) continue;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        let parent = el.parentElement;
        while (parent) {
          const pst = window.getComputedStyle(parent);
          if (/(auto|scroll)/i.test(pst.overflowY) && parent.scrollHeight > parent.clientHeight + 4) {
            const er = el.getBoundingClientRect();
            const pr = parent.getBoundingClientRect();
            if (er.top < pr.top + 8 || er.bottom > pr.bottom - 8) {
              parent.scrollTop += (er.top - pr.top) - Math.max(0, (pr.height - er.height) / 2);
            }
          }
          parent = parent.parentElement;
        }
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        let occluded = false;
        if (typeof document.elementFromPoint === 'function') {
          const inVp = cx >= 0 && cy >= 0 && (window.innerWidth <= 0 || cx <= window.innerWidth) && (window.innerHeight <= 0 || cy <= window.innerHeight);
          if (!inVp) {
            occluded = true;
          } else {
            let topEl = document.elementFromPoint(cx, cy);
            const lbl = typeof el.closest === 'function' ? el.closest('label') : null;
            let hitSelf = false;
            for (let depth = 0; depth < 12 && topEl; depth++) {
              if (topEl === el || el.contains(topEl)) { hitSelf = true; break; }
              if (lbl && lbl.contains(topEl)) { hitSelf = true; break; }
              if (topEl.tagName === 'LABEL' && topEl.control === el) { hitSelf = true; break; }
              if (topEl.shadowRoot && typeof topEl.shadowRoot.elementFromPoint === 'function') {
                const nested = topEl.shadowRoot.elementFromPoint(cx, cy);
                if (!nested || nested === topEl) break;
                topEl = nested;
              } else {
                break;
              }
            }
            occluded = !hitSelf;
          }
        }
        return {
          found: true,
          text: txt,
          disabled,
          occluded,
          tag: el.tagName,
          inputType: String(el.type || '').toLowerCase(),
          ariaChecked: el.getAttribute('aria-checked'),
          checked: Boolean(el.checked),
          rect: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
          x: cx,
          y: cy,
        };
      }
    }
    return null;
  })()`
  const results = await cdp.evalAllFrames(expr)
  const hit = results.find((r) => r?.value?.found)
  return hit ? { ...hit.value, frameId: hit.frameId, frameUrl: hit.frameUrl } : null
}

/**
 * Click the first matching visible interactive element via trusted CDP mouse dispatch.
 */
export async function clickMatchingElement(cdp, opts = {}) {
  const hit = await findVisibleElementInFrames(cdp, opts)
  if (!hit) return null
  if (opts.humanize !== false && hit.rect && typeof cdp.clickBox === 'function') {
    await cdp.clickBox(hit.rect, { mode: 'human', tag: hit.tag, inputType: hit.inputType })
  } else {
    await cdp.clickPoint(hit.x, hit.y)
  }
  return hit
}

/**
 * Best-effort dismissal of onboarding/cookie/tip dialogs that block studio interactions.
 */
export async function dismissOptionalModals(cdp, labels = [/^(got it|cancel|not now|skip|dismiss|close|我知道了|知道了|关闭|跳过|稍后再说|暂不开启)$/i]) {
  for (const re of labels) {
    const clicked = await clickMatchingElement(cdp, {
      selectors: ['button', '[role="button"]'],
      patternSource: re.source,
      patternFlags: re.flags || 'i',
      requireEnabled: true,
    })
    if (clicked) {
      await sleep(250)
    }
  }
}

/**
 * Dismiss non-blocking feature-guide popovers inside Xiaohongshu creator studio.
 */
export async function dismissXhsGuidePopovers(cdp, { maxRounds = 3 } = {}) {
  let dismissed = 0
  for (let round = 0; round < maxRounds; round += 1) {
    const clicked = await clickMatchingElement(cdp, {
      selectors: ['.d-popover button.feature-guide__btn', '[class*="feature-guide"] button', '.d-popover button'],
      patternSource: '^(我知道了|知道了|Got it|Skip|跳过)$',
      patternFlags: 'i',
      requireEnabled: true,
    }).catch(() => null)
    if (!clicked) break
    dismissed += 1
    await sleep(200)
  }
  return dismissed
}

/**
 * Click a matching visible element after checking for occlusion (`hit.occluded === true`).
 * If occluded, runs overlay dismissal once and re-queries before clicking via humanized hitbox or point.
 */
export async function clickVerifiedElement(cdp, opts = {}) {
  let hit = await findVisibleElementInFrames(cdp, opts)
  if (!hit) return null
  if (hit.occluded === true) {
    const dismiss = typeof opts.dismissOverlays === 'function' ? opts.dismissOverlays : dismissOptionalModals
    await dismiss(cdp).catch(() => {})
    await sleep(200)
    const reHit = await findVisibleElementInFrames(cdp, opts)
    if (reHit) hit = reHit
  }
  if (opts.humanize !== false && hit.rect && typeof cdp.clickBox === 'function') {
    await cdp.clickBox(hit.rect, { mode: 'human', tag: hit.tag, inputType: hit.inputType })
  } else {
    await cdp.clickPoint(hit.x, hit.y)
  }
  return hit
}

/**
 * Poll across frames + open/closed shadow roots for `<input type="file">` and attach local staged media files.
 */
export async function uploadStagedMedia(cdp, media = [], { timeoutMs = 20_000 } = {}) {
  const files = (Array.isArray(media) ? media : []).map((m) => m?.objectPath).filter(Boolean)
  if (files.length === 0) return { uploaded: false, count: 0 }
  const preferVideo = media.some((m) => m?.kind === 'video')
  const preferImage = !preferVideo && media.some((m) => m?.kind === 'image')
  const inputNode = await waitUntil(
    () => cdp.findFileInput({ preferVideo, preferImage }).catch(() => null),
    { timeoutMs, intervalMs: 500 },
  )
  if (!inputNode?.nodeId) {
    return { uploaded: false, count: 0, error: 'Unable to locate file input element in creator studio DOM/shadow tree' }
  }
  await cdp.setFileInputFiles(inputNode.nodeId, files)
  return { uploaded: true, count: files.length, nodeId: inputNode.nodeId }
}

/**
 * Only attach a cover image to a dedicated image-accepting file input so a video/mixed uploader is never overwritten.
 */
export function isDedicatedImageFileInput(inputNode) {
  if (!inputNode?.nodeId) return false
  const accept = String(inputNode.accept || '').toLowerCase()
  if (!accept) return false
  const hasImage = /\bimage\/|png|jpe?g|webp/i.test(accept)
  const hasVideo = /\bvideo\/|mp4|mov|webm|m4v/i.test(accept)
  return hasImage && !hasVideo
}

/**
 * Best-effort safe cover image upload for video-cover-capable creator studios.
 * Never overwrites a video/mixed file input and never fails the parent draft injection when studio DOM differs.
 */
export async function uploadStagedCover(cdp, cover, {
  triggerSelectors = ['button', '[role="button"]', 'div', 'span'],
  triggerPattern = '',
  confirmSelectors = ['[role="dialog"] button', 'button', '[role="button"]'],
  confirmPattern = '^(完成|确定|保存|done|save)$',
  timeoutMs = 8_000,
} = {}) {
  if (!cover?.objectPath) return { uploaded: false, skipped: true }

  const probeDedicatedImageInput = async () => {
    const strictHit = await cdp.findFileInput({ preferImageOnly: true }).catch(() => null)
    if (strictHit && isDedicatedImageFileInput(strictHit)) return strictHit
    const candidate = await cdp.findFileInput({ preferImage: true }).catch(() => null)
    return isDedicatedImageFileInput(candidate) ? candidate : null
  }

  let inputNode = await waitUntil(probeDedicatedImageInput, {
    timeoutMs: triggerPattern ? 1_200 : timeoutMs,
    intervalMs: 300,
  })

  if (!inputNode && triggerPattern) {
    const clicked = await clickMatchingElement(cdp, {
      selectors: triggerSelectors,
      patternSource: triggerPattern,
      requireEnabled: true,
    }).catch(() => null)
    if (clicked) {
      await sleep(350)
      inputNode = await waitUntil(probeDedicatedImageInput, { timeoutMs, intervalMs: 400 })
    }
  }

  if (!isDedicatedImageFileInput(inputNode)) {
    return { uploaded: false, skipped: true, reason: 'image_cover_input_not_found' }
  }

  await cdp.setFileInputFiles(inputNode.nodeId, [cover.objectPath])
  if (confirmPattern) {
    await sleep(500)
    await clickMatchingElement(cdp, {
      selectors: confirmSelectors,
      patternSource: confirmPattern,
      requireEnabled: true,
    }).catch(() => null)
  }
  return { uploaded: true, nodeId: inputNode.nodeId }
}

/**
 * Locate first visible editable field across frames and clear+insert text reliably via CDP Input APIs.
 */
export async function fillEditableField(cdp, selectors, text) {
  if (!text) return false
  const hit = await findVisibleElementInFrames(cdp, {
    selectors: Array.isArray(selectors) ? selectors : [selectors],
  })
  if (!hit) return false
  await cdp.clearAndInsertText(hit.frameId, hit.x, hit.y, String(text))
  return true
}

/**
 * Fill an editable field, optionally dismiss `#` mention/topic popovers with physical Escape,
 * and verify the written text via isolated-world readback (retrying once on mismatch).
 */
export async function fillEditableFieldVerified(cdp, selectors, text, { dismissEscape = false, retryOnce = true } = {}) {
  if (!text) return { filled: false, verified: false, retried: false }
  const selectorList = Array.isArray(selectors) ? selectors : [selectors]
  const hit = await findVisibleElementInFrames(cdp, { selectors: selectorList })
  if (!hit) return { filled: false, verified: false, retried: false }

  const readFieldValue = async () => {
    const expr = `(() => {
      const sels = ${JSON.stringify(selectorList)};
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const tag = String(el.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA') return String(el.value ?? '');
        return String(el.innerText ?? el.textContent ?? '');
      }
      return null;
    })()`
    try {
      if (typeof cdp.evalInFrame === 'function' && hit.frameId) {
        const val = await cdp.evalInFrame(hit.frameId, expr)
        return typeof val === 'string' ? val : null
      }
      if (typeof cdp.evalMain === 'function') {
        const val = await cdp.evalMain(expr)
        return typeof val === 'string' ? val : null
      }
    } catch {
      return null
    }
    return null
  }

  const sendEscapeIfNeeded = async () => {
    if (!dismissEscape || typeof cdp.call !== 'function') return
    await cdp.call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    }).catch(() => {})
    await cdp.call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    }).catch(() => {})
    await sleep(160)
  }

  const strText = String(text)
  await cdp.clearAndInsertText(hit.frameId, hit.x, hit.y, strText)
  await sendEscapeIfNeeded()
  const firstRead = await readFieldValue()
  if (firstRead === null) {
    return { filled: true, verified: true, retried: false }
  }
  if (textsRoughlyMatch(strText, firstRead)) {
    return { filled: true, verified: true, retried: false }
  }
  if (!retryOnce) {
    return { filled: true, verified: false, retried: false }
  }

  await cdp.clearAndInsertText(hit.frameId, hit.x, hit.y, strText)
  await sendEscapeIfNeeded()
  const secondRead = await readFieldValue()
  if (secondRead === null) {
    return { filled: true, verified: true, retried: true }
  }
  return { filled: true, verified: textsRoughlyMatch(strText, secondRead), retried: true }
}

export const PUBLISH_BUTTON_EXCLUDE_SOURCE = '^(?:发布|立即发布|确认发布|发表|立即投稿|发布笔记|发送|發佈|post|publish|share|submit|post now|continue to post)$'

/**
 * Search across frames for an explicit creator-studio draft button, strictly
 * excluding any publish/post/submit button labels (Fail-Closed).
 */
export async function findPlatformDraftButton(cdp, {
  selectors = ['button', '[role="button"]', 'a', 'div'],
  patternSource = '^(?:存草稿|保存草稿|暂存离开|save draft|save as draft)$',
  patternFlags = 'i',
  excludeSource = PUBLISH_BUTTON_EXCLUDE_SOURCE,
  requireEnabled = true,
} = {}) {
  return findVisibleElementInFrames(cdp, {
    selectors,
    patternSource,
    patternFlags,
    excludeSource,
    requireEnabled,
  })
}

/**
 * Shared clean-room lifecycle builder for all 10 creator platform adapters.
 */
export function createPlatformPublishAdapter({
  platform,
  displayName,
  studioUrl,
  urlHint = '',
  supportedModes = ['video', 'image'],
  supportsPlatformDraft = false,
  legacyInjectHook = null,
  legacySubmitHook = null,
  injectCdp,
  submitCdp,
  saveDraftCdp = null,
}) {
  return {
    platform,
    displayName,
    studioUrl,
    urlHint: urlHint || platform,
    capabilities: Object.freeze({
      automationTier: 'cdp_isolated_world',
      supportedModes,
      supportsPlatformDraft: Boolean(supportsPlatformDraft && typeof saveDraftCdp === 'function'),
    }),

    async inspectSession({ driver, account, profile, record } = {}) {
      const profileId = profile?.id || account?.profileId
      if (!profileId) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'profile-required',
          studioUrl,
          message: 'Account has no bound isolated browser profile.',
        }
      }
      const background = record?.headless !== false
      if (typeof driver?.openUrl === 'function') {
        await driver.openUrl({ profileId, url: studioUrl, background, cdp: true, reuseIfRunning: true })
      }
      const snapshot = typeof driver?.readPage === 'function'
        ? await driver.readPage({ profileId, url: studioUrl })
        : null
      const challenge = detectHumanAuthChallenge(snapshot || {})
      if (challenge.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: challenge.reasonCode,
          ...(challenge.verificationUrl ? { verificationUrl: challenge.verificationUrl } : {}),
          studioUrl,
          message: challenge.message,
        }
      }
      return { ok: true, status: 'preflight', studioUrl, snapshot }
    },

    async injectDraft({ driver, account, profile, record, task, cdpSession, signal, uploadTimeoutMs, onProgress } = {}) {
      const profileId = profile?.id || account?.profileId
      const background = record?.headless !== false
      if (!cdpSession && typeof driver?.openUrl === 'function') {
        await driver.openUrl({ profileId, url: studioUrl, background, cdp: true, reuseIfRunning: true })
      }
      const snapshot = typeof driver?.readPage === 'function'
        ? await driver.readPage({ profileId, url: studioUrl })
        : null
      const challenge = detectHumanAuthChallenge(snapshot || {})
      if (challenge.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: challenge.reasonCode,
          ...(challenge.verificationUrl ? { verificationUrl: challenge.verificationUrl } : {}),
          studioUrl,
          message: challenge.message,
        }
      }

      if (legacyInjectHook && typeof driver?.[legacyInjectHook] === 'function') {
        const res = await driver[legacyInjectHook]({
          profileId,
          studioUrl,
          title: record.title,
          caption: record.caption,
          tags: record.tags,
          media: record.media,
          cover: record.cover || null,
          coverMode: record.coverMode || 'default',
          visibility: record.visibility,
        })
        if (res?.needsHumanAuth) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            studioUrl,
            message: res.message || 'Detected human auth or CAPTCHA prompt during injection.',
          }
        }
        if (res?.ok === false) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: res.reasonCode || 'inject-failed',
            studioUrl,
            message: res.message || `${displayName} draft injection failed before confirmation.`,
          }
        }
        return {
          ok: true,
          status: 'awaiting_confirm',
          injected: true,
          handoffMode: 'dom_injected',
          studioUrl,
          message: res?.message || `${displayName} draft injected; awaiting single-click operator confirmation.`,
        }
      }

      const ownsCdp = cdpSession === undefined && typeof driver?.openCdpPage === 'function'
      const cdp = cdpSession || (ownsCdp
        ? await driver.openCdpPage({ profileId, background, urlHint: urlHint || platform })
        : null)

      if (!cdp) {
        return {
          ok: true,
          status: 'awaiting_confirm',
          injected: false,
          handoffMode: 'browser_assisted',
          studioUrl,
          message: `Opened ${displayName} in isolated browser profile; complete composition before single-click confirmation.`,
        }
      }

      try {
        await sleep(600)
        const cdpSnap = await readCdpPageSnapshot(cdp)
        const cdpChallenge = detectHumanAuthChallenge(cdpSnap)
        if (cdpChallenge.detected) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            ...(cdpChallenge.verificationUrl ? { verificationUrl: cdpChallenge.verificationUrl } : {}),
            studioUrl,
            message: cdpChallenge.message,
          }
        }
        const out = await injectCdp({ cdp, driver, account, profile, record, task, signal, uploadTimeoutMs, onProgress })
        if (out?.status === 'needs_human_auth' || out?.status === 'failed') {
          await captureDebugShot(driver, cdp, profileId, `${platform}-inject-${out.status}`)
          return {
            ok: false,
            status: out.status,
            reasonCode: out.reasonCode || out.status,
            studioUrl,
            message: out.message || `${displayName} inject halted at ${out.status}`,
          }
        }
        return {
          ok: true,
          status: 'awaiting_confirm',
          injected: true,
          handoffMode: 'cdp_isolated_world',
          studioUrl,
          ...out,
        }
      } catch (err) {
        await captureDebugShot(driver, cdp, profileId, `${platform}-inject-err`)
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'inject-failed',
          studioUrl,
          message: err instanceof Error ? err.message : String(err),
        }
      } finally {
        if (ownsCdp) {
          await cdp.dispose().catch(() => {})
        }
      }
    },

    async submitDraft({ driver, account, profile, record, task, cdpSession, signal, uploadTimeoutMs, onProgress } = {}) {
      const profileId = profile?.id || account?.profileId
      const background = record?.headless !== false
      let snapshotBefore = null
      try {
        snapshotBefore = typeof driver?.readPage === 'function'
          ? await driver.readPage({ profileId, url: studioUrl })
          : null
      } catch (err) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'read-page-failed',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: err instanceof Error ? err.message : String(err),
        }
      }
      const challengeBefore = detectHumanAuthChallenge(snapshotBefore || {})
      if (challengeBefore.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          ...(challengeBefore.verificationUrl ? { verificationUrl: challengeBefore.verificationUrl } : {}),
          studioUrl,
          ambiguousAfterSubmit: false,
          message: challengeBefore.message,
        }
      }

      if (legacySubmitHook && typeof driver?.[legacySubmitHook] === 'function') {
        try {
          const res = await driver[legacySubmitHook]({
            profileId,
            studioUrl,
            recordId: record.id,
            visibility: record.visibility,
          })
          if (res?.clickDispatched === true && res?.confirmed !== true) {
            return {
              ok: false,
              status: 'uncertain',
              reasonCode: res.needsHumanAuth ? 'post_submit_auth_challenge' : (res.reasonCode || 'post_submit_ambiguous'),
              studioUrl,
              ambiguousAfterSubmit: true,
              message: res.message || 'Publish click was already dispatched; inspect Creator Studio before resolving record status.',
            }
          }
          if (res?.needsHumanAuth) {
            return {
              ok: false,
              status: 'needs_human_auth',
              reasonCode: 'needs_human_auth',
              studioUrl,
              ambiguousAfterSubmit: false,
              message: res.message || 'Human verification triggered prior to publish submit.',
            }
          }
          if (res?.confirmed === true) {
            return {
              ok: true,
              status: 'published',
              studioUrl,
              publishedUrl: res.publishedUrl || studioUrl,
              ambiguousAfterSubmit: false,
              message: res.message || `${displayName} publish confirmed.`,
            }
          }
          if (res?.uncertain === true || res?.confirmed === false) {
            return {
              ok: false,
              status: 'uncertain',
              reasonCode: res.reasonCode || 'post_submit_ambiguous',
              studioUrl,
              ambiguousAfterSubmit: true,
              message: res.message || 'Publish outcome was ambiguous; inspect Creator Studio before manual resolution.',
            }
          }
          return {
            ok: false,
            status: 'failed',
            reasonCode: res?.reasonCode || 'submit-failed',
            studioUrl,
            ambiguousAfterSubmit: false,
            message: res?.message || `${displayName} submit failed prior to dispatching publish click.`,
          }
        } catch (err) {
          const errText = err instanceof Error ? err.message : String(err)
          const clicked = Boolean(err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false))
          if (clicked) {
            return {
              ok: false,
              status: 'uncertain',
              reasonCode: 'post_submit_error',
              studioUrl,
              ambiguousAfterSubmit: true,
              message: `Publish state became uncertain after single-click submit: ${errText}`,
            }
          }
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'submit-failed',
            studioUrl,
            ambiguousAfterSubmit: false,
            message: errText,
          }
        }
      }

      const ownsCdp = cdpSession === undefined && typeof driver?.openCdpPage === 'function'
      const cdp = cdpSession || (ownsCdp
        ? await driver.openCdpPage({ profileId, background, urlHint: urlHint || platform })
        : null)

      if (!cdp) {
        return {
          ok: false,
          status: 'uncertain',
          reasonCode: 'manual_studio_confirmation_required',
          studioUrl,
          ambiguousAfterSubmit: true,
          message: `Automatic final submit requires CDP attach; verify ${displayName} window and resolve manually.`,
        }
      }

      const tracker = { clickDispatched: false }
      try {
        const res = await submitCdp({ cdp, driver, account, profile, record, task, tracker, signal, uploadTimeoutMs, onProgress })
        if (tracker.clickDispatched && res?.status !== 'published') {
          await captureDebugShot(driver, cdp, profileId, `${platform}-submit-uncertain`)
          return {
            ok: false,
            status: 'uncertain',
            reasonCode: res?.reasonCode || 'post_submit_ambiguous',
            studioUrl,
            ambiguousAfterSubmit: true,
            message: res?.message || `Publish click dispatched on ${displayName} without confirmed success; inspect studio manually.`,
          }
        }
        return {
          studioUrl,
          ambiguousAfterSubmit: false,
          ...res,
        }
      } catch (err) {
        await captureDebugShot(driver, cdp, profileId, `${platform}-submit-err`)
        const errText = err instanceof Error ? err.message : String(err)
        if (tracker.clickDispatched || (err && typeof err === 'object' && err.clickDispatched)) {
          return {
            ok: false,
            status: 'uncertain',
            reasonCode: 'post_submit_error',
            studioUrl,
            ambiguousAfterSubmit: true,
            message: `Publish state became uncertain after single-click submit: ${errText}`,
          }
        }
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'submit-failed',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: errText,
        }
      } finally {
        if (ownsCdp) {
          await cdp.dispose().catch(() => {})
        }
      }
    },

    async savePlatformDraft({ driver, account, profile, record, task, cdpSession, signal, uploadTimeoutMs, onProgress } = {}) {
      if (!supportsPlatformDraft || typeof saveDraftCdp !== 'function') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'platform_draft_unsupported',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: `${displayName} does not support saving directly to creator platform drafts.`,
        }
      }

      const profileId = profile?.id || account?.profileId
      const background = record?.headless !== false
      let snapshotBefore = null
      try {
        snapshotBefore = typeof driver?.readPage === 'function'
          ? await driver.readPage({ profileId, url: studioUrl })
          : null
      } catch (err) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'read-page-failed',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: err instanceof Error ? err.message : String(err),
        }
      }
      const challengeBefore = detectHumanAuthChallenge(snapshotBefore || {})
      if (challengeBefore.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          ...(challengeBefore.verificationUrl ? { verificationUrl: challengeBefore.verificationUrl } : {}),
          studioUrl,
          ambiguousAfterSubmit: false,
          message: challengeBefore.message,
        }
      }

      const ownsCdp = cdpSession === undefined && typeof driver?.openCdpPage === 'function'
      const cdp = cdpSession || (ownsCdp
        ? await driver.openCdpPage({ profileId, background, urlHint: urlHint || platform })
        : null)

      if (!cdp) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'cdp_unavailable',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: `Saving to ${displayName} drafts requires an active isolated CDP session.`,
        }
      }

      const tracker = { clickDispatched: false }
      try {
        const res = await saveDraftCdp({ cdp, driver, account, profile, record, task, tracker, signal, uploadTimeoutMs, onProgress })
        if (tracker.clickDispatched && res?.status !== 'saved_to_platform_draft') {
          await captureDebugShot(driver, cdp, profileId, `${platform}-draft-uncertain`)
          return {
            ok: false,
            status: 'uncertain',
            reasonCode: res?.reasonCode || 'draft_save_ambiguous',
            studioUrl,
            ambiguousAfterSubmit: true,
            message: res?.message || `Save-draft click dispatched on ${displayName} without confirmation.`,
          }
        }
        return {
          studioUrl,
          ambiguousAfterSubmit: false,
          ...res,
        }
      } catch (err) {
        await captureDebugShot(driver, cdp, profileId, `${platform}-draft-err`)
        const errText = err instanceof Error ? err.message : String(err)
        if (tracker.clickDispatched || (err && typeof err === 'object' && err.clickDispatched)) {
          return {
            ok: false,
            status: 'uncertain',
            reasonCode: 'draft_save_error',
            studioUrl,
            ambiguousAfterSubmit: true,
            message: `Draft save became uncertain after click: ${errText}`,
          }
        }
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'draft-save-failed',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: errText,
        }
      } finally {
        if (ownsCdp) {
          await cdp.dispose().catch(() => {})
        }
      }
    },
  }
}
