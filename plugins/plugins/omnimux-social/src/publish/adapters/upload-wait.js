import { detectHumanAuthChallenge, readCdpPageSnapshot, sleep } from './common.js'

const DEFAULT_STALL_TIMEOUT_MS = 120_000
const DEFAULT_MAX_TOTAL_MS = 600_000
const DEFAULT_POLL_INTERVAL_MS = 500
const MAX_UPLOAD_TIMEOUT_MS = 1_800_000
const TRANSCODE_OR_CHECK_RE = /(uploading|transcoding|processing|checking|copyright|upload in progress|上传中|转码|处理中|检测中|审核中|版权检查)/i

/**
 * Normalize progress signals extracted from an isolated-world page probe.
 */
function extractProgressSignature(probe = {}) {
  const pct = typeof probe.percent === 'number' && Number.isFinite(probe.percent)
    ? Math.max(0, Math.min(100, Math.round(probe.percent)))
    : null
  const bytes = typeof probe.bytesHint === 'string' ? probe.bytesHint.trim() : ''
  const phaseText = typeof probe.phaseText === 'string' ? probe.phaseText.trim() : ''
  const btnState = probe.buttonState || 'missing'
  return {
    percent: pct,
    key: `${pct ?? ''}|${bytes}|${phaseText}|${btnState}`,
  }
}

/**
 * Classify observed submit button state across enabled / disabled / missing.
 * Pure helper exported for unit testing and shared diagnostics.
 */
export function classifySubmitButtonState(probe = {}) {
  if (probe?.buttonState === 'enabled' && probe?.button) {
    return { ready: true, state: 'enabled', button: probe.button }
  }
  if (probe?.buttonState === 'disabled') {
    const busyHint = TRANSCODE_OR_CHECK_RE.test(String(probe.phaseText || probe.text || ''))
    return {
      ready: false,
      state: 'disabled',
      reasonCode: busyHint ? 'transcoding_or_check_disabled' : 'submit_button_disabled',
      message: busyHint
        ? 'Submit button is disabled while video upload, transcoding, or safety check finishes.'
        : 'Submit button is present but disabled.',
    }
  }
  return {
    ready: false,
    state: 'missing',
    reasonCode: 'submit_button_missing',
    message: 'Submit button did not appear inside creator studio.',
  }
}

function buildProbeExpression({
  selectors = ['button', '[role="button"]'],
  patternSource = '',
  patternFlags = 'i',
  excludeSource = '',
  busyTextSource = '',
  readyHintSource = '',
} = {}) {
  return `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const re = ${patternSource ? `new RegExp(${JSON.stringify(patternSource)}, ${JSON.stringify(patternFlags)})` : 'null'};
    const excludeRe = ${excludeSource ? `new RegExp(${JSON.stringify(excludeSource)}, 'i')` : 'null'};
    const busyRe = ${busyTextSource ? `new RegExp(${JSON.stringify(busyTextSource)}, 'i')` : 'null'};
    const readyRe = ${readyHintSource ? `new RegExp(${JSON.stringify(readyHintSource)}, 'i')` : 'null'};
    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      const st = window.getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
    };
    const isDisabled = (el) => Boolean(
      el.disabled ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.getAttribute('data-disabled') === 'true' ||
      el.getAttribute('data-loading') === 'true' ||
      String(el.className || '').includes('disabled')
    );
    const bodyText = document.body ? String(document.body.innerText || '').slice(0, 4000) : '';
    const pctMatch = bodyText.match(/(?:上传|转码|处理|upload(?:ing)?|process(?:ing)?|progress)?[^\\d\\n]{0,12}(\\d{1,3})\\s*%/i);
    const bytesMatch = bodyText.match(/(\\d+(?:\\.\\d+)?\\s*(?:[KMGT]?B)\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*[KMGT]?B)/i);
    const phaseMatch = bodyText.match(/(?:uploading\\.\\.\\.|transcoding|processing|checking|copyright|正在上传|上传中|转码中|处理中|版权检测|内容检查)[^\\n]{0,40}/i);
    const busyMatched = busyRe
      ? busyRe.test(bodyText)
      : /\\bUploading\\.\\.\\.|0B\\/\\d+|正在上传|上传过程中请不要删除|取消上传|转码中|视频处理中|图片上传中/i.test(bodyText);
    const hasVideoSrc = Boolean(document.querySelector('video') && (document.querySelector('video').currentSrc || document.querySelector('video').src));
    const readyMatched = readyRe ? (readyRe.test(bodyText) || hasVideoSrc) : true;

    const seen = new Set();
    let enabledHit = null;
    let disabledHit = null;
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!isVisible(el)) continue;
        const txt = String(el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
        if (re && !re.test(txt)) continue;
        if (excludeRe && excludeRe.test(txt)) continue;
        const disabled = isDisabled(el);
        const rect = el.getBoundingClientRect();
        const candidate = {
          text: txt,
          disabled,
          tag: el.tagName,
          inputType: String(el.type || '').toLowerCase(),
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
        if (!disabled && !busyMatched) {
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const settledRect = el.getBoundingClientRect();
          enabledHit = {
            ...candidate,
            rect: { left: settledRect.left, top: settledRect.top, width: settledRect.width, height: settledRect.height },
            x: settledRect.left + settledRect.width / 2,
            y: settledRect.top + settledRect.height / 2,
          };
          break;
        }
        if (!disabledHit) disabledHit = candidate;
      }
      if (enabledHit) break;
    }

    return {
      url: String(location.href || ''),
      title: String(document.title || ''),
      text: bodyText,
      percent: pctMatch ? Number(pctMatch[1]) : null,
      bytesHint: bytesMatch ? bytesMatch[1] : '',
      phaseText: phaseMatch ? phaseMatch[0] : (busyMatched ? 'uploading' : ''),
      readyMatched,
      buttonState: enabledHit ? 'enabled' : (disabledHit ? 'disabled' : 'missing'),
      button: enabledHit || disabledHit || null,
    };
  })()`
}

function inferPhaseFromProbe(probe = {}) {
  const txt = `${probe.phaseText || ''} ${probe.text || ''}`
  if (/(copyright|check|版权|审核|检查)/i.test(txt)) return 'checking'
  if (/(transcod|process|转码|处理)/i.test(txt)) return 'transcoding'
  if (probe.buttonState === 'enabled') return 'ready'
  return 'uploading'
}

function normalizeProbeSnapshots(frameResults) {
  return (Array.isArray(frameResults) ? frameResults : [])
    .map((r) => r?.value)
    .filter((v) => v && typeof v === 'object')
    .map((v) => (
      v.buttonState
        ? v
        : (typeof v.x === 'number' && typeof v.y === 'number'
            ? { buttonState: v.disabled ? 'disabled' : 'enabled', button: v, text: v.text || '', phaseText: '' }
            : v)
    ))
}

/**
 * Progress-aware dual-threshold upload & submit readiness waiter:
 * - Resets stall timer whenever upload percentage, transferred bytes, transcode state, or network activity advances
 * - Enforces an upper bound (`maxTotalMs`) from config so infinite stalls cannot hang queues
 * - Classifies 3 submit button states (`enabled` / `disabled` / `missing`) and honors AbortSignal
 * - Never enables `Runtime.enable` (runs strictly via isolated-world `evalAllFrames`)
 */
export async function waitForUploadAndSubmitReady(cdp, {
  selectors = ['button', '[role="button"]'],
  patternSource = '',
  patternFlags = 'i',
  excludeSource = '',
  busyTextSource = '',
  readyHintSource = '',
  readyFallbackMs = 10_000,
  stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS,
  maxTotalMs = DEFAULT_MAX_TOTAL_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  settleConfirmMs = 150,
  signal = undefined,
  dismissOverlays = null,
  onProgress = null,
  now = () => Date.now(),
  sleepImpl = sleep,
} = {}) {
  if (!cdp || typeof cdp.evalAllFrames !== 'function') {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'submit_button_missing',
      message: 'CDP frame evaluation unavailable.',
    }
  }

  const effectiveMaxTotalMs = Math.max(10, Math.min(MAX_UPLOAD_TIMEOUT_MS, Number(maxTotalMs) || DEFAULT_MAX_TOTAL_MS))
  const effectiveStallMs = Math.min(effectiveMaxTotalMs, Math.max(10, Number(stallTimeoutMs) || DEFAULT_STALL_TIMEOUT_MS))
  const effectivePollMs = Math.max(10, Number(pollIntervalMs) || DEFAULT_POLL_INTERVAL_MS)

  const startMs = now()
  let lastActivityMs = startMs
  let lastSigKey = ''
  let lastReportedPhase = ''
  let lastReportedPct = null
  let unconfirmedReadySinceMs = null
  let lastProbe = { buttonState: 'missing', phaseText: '', text: '' }

  // Optional passive Network activity heartbeat without enabling Runtime.enable
  let offNetwork = null
  if (typeof cdp.onEvent === 'function') {
    const bumpNetworkActivity = () => {
      lastActivityMs = Math.max(lastActivityMs, now())
    }
    const offReq = cdp.onEvent('Network.requestWillBeSent', bumpNetworkActivity)
    const offData = cdp.onEvent('Network.dataReceived', bumpNetworkActivity)
    const offResp = cdp.onEvent('Network.responseReceived', bumpNetworkActivity)
    offNetwork = () => {
      offReq?.()
      offData?.()
      offResp?.()
    }
  }

  const probeExpr = buildProbeExpression({
    selectors,
    patternSource,
    patternFlags,
    excludeSource,
    busyTextSource,
    readyHintSource,
  })

  try {
    while (true) {
      if (signal?.aborted) {
        return {
          ok: false,
          status: 'cancelled',
          reasonCode: 'cancelled',
          message: 'Upload wait cancelled by user.',
        }
      }

      if (typeof dismissOverlays === 'function') {
        await dismissOverlays(cdp).catch(() => {})
      }

      if (signal?.aborted) {
        return {
          ok: false,
          status: 'cancelled',
          reasonCode: 'cancelled',
          message: 'Upload wait cancelled by user.',
        }
      }

      const mainSnap = typeof cdp.evalMain === 'function'
        ? await readCdpPageSnapshot(cdp).catch(() => null)
        : null
      if (mainSnap) {
        const mainChallenge = detectHumanAuthChallenge(mainSnap)
        if (mainChallenge.detected) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            message: mainChallenge.message,
          }
        }
      }

      const frameResults = await cdp.evalAllFrames(probeExpr).catch(() => [])
      const snapshots = normalizeProbeSnapshots(frameResults)

      for (const snap of snapshots) {
        const challenge = detectHumanAuthChallenge(snap)
        if (challenge.detected) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            message: challenge.message,
          }
        }
      }

      const enabledSnap = snapshots.find((s) => s.buttonState === 'enabled' && s.button) || null
      const disabledSnap = snapshots.find((s) => s.buttonState === 'disabled') || null
      const activeSnap = enabledSnap || disabledSnap || snapshots[0] || {
        buttonState: 'missing',
        phaseText: '',
        text: '',
        percent: null,
        bytesHint: '',
      }
      lastProbe = activeSnap

      if (enabledSnap?.button) {
        const requiresReadyHint = Boolean(readyHintSource) && enabledSnap.readyMatched === false
        if (requiresReadyHint) {
          const curCheckMs = now()
          if (unconfirmedReadySinceMs === null) {
            unconfirmedReadySinceMs = curCheckMs
          }
          if (curCheckMs - unconfirmedReadySinceMs < Math.max(0, Number(readyFallbackMs) || 0)) {
            await sleepImpl(effectivePollMs)
            continue
          }
        } else {
          unconfirmedReadySinceMs = null
        }
        if (settleConfirmMs > 0) {
          await sleepImpl(settleConfirmMs)
          if (signal?.aborted) {
            return {
              ok: false,
              status: 'cancelled',
              reasonCode: 'cancelled',
              message: 'Upload wait cancelled by user.',
            }
          }
          const postMainSnap = typeof cdp.evalMain === 'function'
            ? await readCdpPageSnapshot(cdp).catch(() => null)
            : null
          if (postMainSnap) {
            const postChallenge = detectHumanAuthChallenge(postMainSnap)
            if (postChallenge.detected) {
              return {
                ok: false,
                status: 'needs_human_auth',
                reasonCode: 'needs_human_auth',
                message: postChallenge.message,
              }
            }
          }
          const confirmRes = await cdp.evalAllFrames(probeExpr).catch(() => [])
          const settledSnap = normalizeProbeSnapshots(confirmRes)
            .find((v) => v && v.buttonState === 'enabled' && v.button)
          if (settledSnap?.button) {
            onProgress?.({ phase: 'ready', percent: 100, detail: settledSnap.phaseText || '' })
            return { ok: true, button: settledSnap.button, probe: settledSnap }
          }
        } else {
          onProgress?.({ phase: 'ready', percent: 100, detail: enabledSnap.phaseText || '' })
          return { ok: true, button: enabledSnap.button, probe: enabledSnap }
        }
      } else {
        unconfirmedReadySinceMs = null
      }

      const curMs = now()
      const sig = extractProgressSignature(activeSnap)
      if (sig.key !== lastSigKey) {
        lastSigKey = sig.key
        lastActivityMs = curMs
      }

      const phase = inferPhaseFromProbe(activeSnap)
      if (typeof onProgress === 'function' && (phase !== lastReportedPhase || sig.percent !== lastReportedPct)) {
        lastReportedPhase = phase
        lastReportedPct = sig.percent
        onProgress({
          phase,
          percent: sig.percent,
          detail: activeSnap.bytesHint || activeSnap.phaseText || '',
        })
      }

      if (curMs - startMs >= effectiveMaxTotalMs) {
        const classified = classifySubmitButtonState(lastProbe)
        return {
          ok: false,
          status: 'failed',
          reasonCode: classified.state === 'disabled' ? classified.reasonCode : 'upload_timeout',
          message: `Timed out after ${Math.round(effectiveMaxTotalMs / 1000)}s waiting for upload and submit readiness (${classified.reasonCode}).`,
        }
      }

      if (curMs - lastActivityMs >= effectiveStallMs) {
        const classified = classifySubmitButtonState(lastProbe)
        const reasonCode = classified.state === 'disabled' ? classified.reasonCode : 'upload_stalled'
        return {
          ok: false,
          status: 'failed',
          reasonCode,
          message: classified.state === 'disabled'
            ? `${classified.message} (no progress for ${Math.round(effectiveStallMs / 1000)}s)`
            : `Upload stalled without progress for ${Math.round(effectiveStallMs / 1000)}s (${classified.reasonCode}).`,
        }
      }

      await sleepImpl(effectivePollMs)
    }
  } finally {
    offNetwork?.()
  }
}
