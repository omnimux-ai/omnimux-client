import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  detectHumanAuthChallenge,
  dismissOptionalModals,
  fillEditableField,
  findVisibleElementInFrames,
  readCdpPageSnapshot,
  sleep,
  uploadStagedMedia,
  waitUntil,
} from './common.js'

export { detectHumanAuthChallenge }

const VISIBILITY_LABEL_RE = {
  public: /^(everyone|public|所有人|公开)$/i,
  friends: /^(friends|互关好友|好友)$/i,
  private: /^(only you|only me|private|仅自己可见|仅自己|私密)$/i,
  unlisted: /^(only you|only me|private|仅自己可见|仅自己|私密)$/i,
}

async function readTikTokVisibilityCombobox(cdp, { scroll = false } = {}) {
  const queryExpr = (doScroll) => `(() => {
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const btns = Array.from(document.querySelectorAll('button[role="combobox"]')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 10 && r.height > 10;
    });
    for (const btn of btns) {
      const txt = normalize(btn.innerText || btn.textContent || '');
      const labelCtx = normalize(btn.closest('div[class*="view"], div[data-e2e]')?.parentElement?.innerText || '');
      if (/(everyone|followers|friends|only you|only me|private|public|所有人|粉丝|好友|仅自己)/i.test(txt) || /who can see|谁可以看/i.test(labelCtx)) {
        if (${doScroll ? 'true' : 'false'}) {
          btn.scrollIntoView({ block: 'center', inline: 'center' });
        }
        const r = btn.getBoundingClientRect();
        return { found: true, text: txt, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  })()`

  if (scroll) {
    const scrolled = await cdp.evalAllFrames(queryExpr(true))
    if (scrolled.some((r) => r?.value?.found)) {
      await sleep(220)
    }
  }
  const results = await cdp.evalAllFrames(queryExpr(false))
  return results.find((r) => r?.value?.found)?.value || null
}

async function setTikTokVisibility(cdp, visibility = 'private') {
  const targetRe = VISIBILITY_LABEL_RE[visibility] || VISIBILITY_LABEL_RE.private
  const current = await readTikTokVisibilityCombobox(cdp, { scroll: true })
  if (!current) return { ok: false, current: '' }
  if (targetRe.test(current.text)) return { ok: true, current: current.text }

  await cdp.clickPoint(current.x, current.y)
  const optionHit = await waitUntil(
    () => findVisibleElementInFrames(cdp, {
      selectors: ['[role="option"]', '[role="listbox"] button', '[role="listbox"] div[tabindex]'],
      patternSource: targetRe.source,
      patternFlags: targetRe.flags || 'i',
    }),
    { timeoutMs: 4000, intervalMs: 250 },
  )
  if (optionHit) {
    await cdp.clickPoint(optionHit.x, optionHit.y)
  }
  await sleep(300)
  const after = await readTikTokVisibilityCombobox(cdp, { scroll: false })
  return {
    ok: Boolean(optionHit && after && targetRe.test(after.text)),
    current: after?.text || current.text,
  }
}

export function createTikTokAdapter() {
  return createPlatformPublishAdapter({
    platform: 'tiktok',
    displayName: 'TikTok Creator Studio',
    studioUrl: PLATFORM_STUDIO_URLS.tiktok,
    urlHint: 'tiktok.com',
    supportedModes: ['video', 'image'],
    legacyInjectHook: 'injectTikTokDraft',
    legacySubmitHook: 'submitTikTokPublish',

    async injectCdp({ cdp, record }) {
      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded && Array.isArray(record.media) && record.media.length > 0) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'TikTok upload input missing' }
      }

      // Wait for caption editor and clear any TikTok onboarding popups while video uploads
      const ready = await waitUntil(async () => {
        await dismissOptionalModals(cdp)
        const snap = await readCdpPageSnapshot(cdp)
        if (detectHumanAuthChallenge(snap).detected) return { challenge: true, snap }
        const editorHit = await cdp.evalAllFrames(`(() => {
          const el = document.querySelector('[contenteditable="true"][role="combobox"], [data-e2e*="caption"] [contenteditable="true"]');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return r.width > 20 && r.height > 10;
        })()`)
        if (editorHit.some((r) => r?.value === true)) return { ready: true }
        return null
      }, { timeoutMs: 45_000, intervalMs: 700 })

      if (ready?.challenge) {
        return { status: 'needs_human_auth', reasonCode: 'needs_human_auth', message: 'TikTok verification challenge detected during upload.' }
      }
      if (!ready?.ready) {
        return { status: 'failed', reasonCode: 'studio_not_ready', message: 'TikTok Studio caption editor did not appear after upload.' }
      }

      await dismissOptionalModals(cdp)
      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['[contenteditable="true"][role="combobox"]', '[data-e2e*="caption"] [contenteditable="true"]'], text)
      }

      const visibility = record.visibility || 'private'
      const visResult = await setTikTokVisibility(cdp, visibility)
      if (visibility !== 'public' && !visResult.ok) {
        return {
          status: 'failed',
          reasonCode: 'visibility_guard_failed',
          message: `Could not confirm TikTok visibility "${visibility}" (observed "${visResult.current}")`,
        }
      }

      return {
        visibilitySet: visResult.current,
        message: 'TikTok Studio draft uploaded and verified; ready for single-click confirmation.',
      }
    },

    async submitCdp({ cdp, record, tracker }) {
      await dismissOptionalModals(cdp)

      const visibility = record.visibility || 'private'
      if (visibility !== 'public') {
        const targetRe = VISIBILITY_LABEL_RE[visibility] || VISIBILITY_LABEL_RE.private
        const vis = await readTikTokVisibilityCombobox(cdp, { scroll: true })
        if (!vis || !targetRe.test(vis.text)) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'visibility_guard_failed',
            message: `Refusing submit: expected non-public TikTok visibility "${visibility}", observed "${vis?.text || 'unknown'}"`,
          }
        }
      }

      // Wait until Post button is clickable and upload has settled
      const postBtn = await waitUntil(async () => {
        await dismissOptionalModals(cdp)
        const results = await cdp.evalAllFrames(`(() => {
          const bodyTxt = document.body ? String(document.body.innerText || '') : '';
          if (/\\bUploading\\.\\.\\.|0B\\/\\d+/i.test(bodyTxt)) return null;
          const btn = document.querySelector('button[data-e2e="post_video_button"]') ||
            Array.from(document.querySelectorAll('button')).find((b) => /^(post|发布)$/i.test(String(b.innerText || '').trim()));
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          if (r.width <= 1 || r.height <= 1) return null;
          const disabled = Boolean(btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.getAttribute('data-loading') === 'true');
          if (disabled) return null;
          btn.scrollIntoView({ block: 'center', inline: 'center' });
          const rect = btn.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, text: String(btn.innerText || '').trim() };
        })()`)
        const hit = results.find((r) => r?.value)?.value || null
        if (!hit) return null
        await sleep(180)
        const settled = await cdp.evalAllFrames(`(() => {
          const btn = document.querySelector('button[data-e2e="post_video_button"]') ||
            Array.from(document.querySelectorAll('button')).find((b) => /^(post|发布)$/i.test(String(b.innerText || '').trim()));
          if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return null;
          const rect = btn.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, text: String(btn.innerText || '').trim() };
        })()`)
        return settled.find((r) => r?.value)?.value || hit
      }, { timeoutMs: 40_000, intervalMs: 500 })

      if (!postBtn) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'post_button_unavailable',
          message: 'TikTok Post button remained disabled or unavailable; inspect upload/copyright state.',
        }
      }

      tracker.clickDispatched = true
      await cdp.clickPoint(postBtn.x, postBtn.y)

      // Handle secondary confirmation prompt if TikTok pops one (without clicking Cancel)
      await sleep(1000)
      await clickMatchingElement(cdp, {
        selectors: ['[role="dialog"] button', '.TUXModal button'],
        patternSource: '^(post now|continue to post|立即发布|继续发布)$',
        excludeSource: 'cancel|取消',
        requireEnabled: true,
      })

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        const url = String(snap.url || '').toLowerCase()
        const txt = String(snap.text || '')
        if (detectHumanAuthChallenge(snap).detected) return { challenge: true }
        if (url.includes('/tiktokstudio/content')) return { published: true, publishedUrl: snap.url }
        if (/(being uploaded to tiktok|your video is being uploaded|manage your posts|视频已发布|发布成功)/i.test(txt)) {
          return { published: true, publishedUrl: PLATFORM_MANAGE_URLS.tiktok }
        }
        return null
      }, { timeoutMs: 30_000, intervalMs: 600 })

      if (confirmed?.challenge) {
        return {
          ok: false,
          status: 'uncertain',
          reasonCode: 'post_submit_auth_challenge',
          message: 'Verification gate appeared immediately after Post click; check TikTok Studio manually.',
        }
      }
      if (confirmed?.published) {
        return {
          ok: true,
          status: 'published',
          publishedUrl: confirmed.publishedUrl,
          message: 'TikTok Studio post submitted and confirmed.',
        }
      }
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: 'post_submit_timeout',
        message: 'TikTok Post click dispatched without redirect or upload banner confirmation within 30s.',
      }
    },
  })
}
