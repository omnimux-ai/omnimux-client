import { createElement, useEffect, useMemo, useState } from 'react'
import { ChecklistActionCardBody } from 'dsh-ui-kit/action-card'
import { Badge, Button } from 'dsh-ui-kit/controls'
import { getPlatformIconSpec } from 'dsh-ui-kit/social-platforms'
import { SOCIAL_CONNECT_ACTION, parseSocialConnectDetails, safeAvatarUrl } from './social-connect-schema.js'

export { SOCIAL_CONNECT_ACTION, parseSocialConnectDetails }
const SELECTABLE_STATUSES = new Set(['active', 'expiring'])
const STYLE_ID = 'omnimux-social-connect-card-styles'
const CARD_CSS = `
.omx-sc-receipt-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-sc-receipt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-sc-receipt-lead {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.omx-sc-receipt-avatar {
  width: 24px;
  height: 24px;
  border-radius: 9999px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  object-fit: cover;
  flex-shrink: 0;
  display: block;
}
.omx-sc-avatar-frame {
  position: relative;
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.omx-sc-avatar-img {
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  object-fit: cover;
  display: block;
}
.omx-sc-plat-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  flex-shrink: 0;
  box-sizing: border-box;
  background: var(--omx-sc-plat-bg, var(--dsw-alias-bg-layer-3));
}
.omx-sc-plat-glyph-light {
  color: var(--dsw-alias-label-primary-foreground);
}
.omx-sc-plat-glyph-dark {
  color: var(--dsw-alias-label-primary);
}
.omx-sc-plat-glyph-inherit {
  color: var(--dsw-alias-label-secondary);
}
.omx-sc-plat-badge-lg {
  width: 40px;
  height: 40px;
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-sc-plat-badge-sm {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 18px;
  height: 18px;
  border: 2px solid var(--dsw-alias-bg-layer-1);
}
.omx-sc-plat-badge-xs {
  width: 24px;
  height: 24px;
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-sc-plat-badge-muted {
  opacity: 0.72;
}
.omx-sc-plat-svg {
  width: calc(var(--omx-sc-plat-scale, 0.68) * 100%);
  height: calc(var(--omx-sc-plat-scale, 0.68) * 100%);
  display: block;
}
.omx-sc-auth-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
`

function ensureCardStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CARD_CSS
  document.head.appendChild(style)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function formatText(template, params) {
  let out = String(template || '')
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v))
    }
  }
  return out
}

function isSafeHttpsUrl(value) {
  return typeof value === 'string' && /^https:\/\//i.test(value.trim())
}

function accountDisplayLabel(acc) {
  const handle = acc.username ? `@${acc.username.replace(/^@/, '')}` : ''
  const title = acc.display_name || acc.name || acc.platform.toUpperCase()
  return handle ? `${title} (${handle})` : title
}

function PlatformIconBadge({ platform, size = 'lg', muted = false }) {
  const spec = getPlatformIconSpec(platform)
  const glyphClass = spec.badgeGlyphColor === 'light'
    ? 'omx-sc-plat-glyph-light'
    : spec.badgeGlyphColor === 'dark'
      ? 'omx-sc-plat-glyph-dark'
      : 'omx-sc-plat-glyph-inherit'
  const cls = [
    'omx-sc-plat-badge',
    `omx-sc-plat-badge-${size}`,
    glyphClass,
    muted ? 'omx-sc-plat-badge-muted' : '',
  ].filter(Boolean).join(' ')
  const badgeBg = spec.badgeBackground || 'var(--dsw-alias-bg-layer-3)'
  const badgeScale = String(spec.badgeGlyphScale ?? 0.68)
  return (
    <span className={cls} style={{ '--omx-sc-plat-bg': badgeBg, '--omx-sc-plat-scale': badgeScale }} aria-hidden="true">
      <svg className="omx-sc-plat-svg" viewBox={spec.badge.viewBox}>
        {spec.badge.elements.map((el, idx) => createElement(el.tag, { key: idx, ...el.attrs }))}
      </svg>
    </span>
  )
}

/**
 * Interactive checklist card body for `omnimux_social_connect_plan`.
 */
export function SocialConnectActionCard({ proposal, decision, summary, fallback, act, t }) {
  useEffect(() => { ensureCardStyles() }, [])
  const details = useMemo(() => parseSocialConnectDetails(proposal?.details), [proposal?.details])

  const liveAccounts = useMemo(() => {
    if (Array.isArray(decision?.data?.accounts)) {
      return decision.data.accounts.filter((row) => isPlainObject(row) && typeof row.id === 'string' && typeof row.platform === 'string')
    }
    return details?.accounts ?? []
  }, [decision?.data?.accounts, details?.accounts])

  const [selectedMap, setSelectedMap] = useState(() => {
    const initial = {}
    for (const acc of details?.accounts ?? []) {
      if (SELECTABLE_STATUSES.has(acc.status)) initial[acc.id] = true
    }
    return initial
  })
  const [brokenAvatars, setBrokenAvatars] = useState({})
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState('')

  if (!details) return fallback

  const phase = decision?.phase
  const settled = phase === 'confirmed' || phase === 'dismissed'
  const authUrl = isSafeHttpsUrl(decision?.data?.authUrl) ? decision.data.authUrl.trim() : ''
  const authPlatform = typeof decision?.data?.authPlatform === 'string' ? decision.data.authPlatform : ''

  const coveredPlatforms = new Set(liveAccounts.map((acc) => String(acc.platform || '').toLowerCase()))
  const missingEntries = details.platforms
    .filter((plat) => !coveredPlatforms.has(plat))
    .map((plat) => ({
      id: `missing:${plat}`,
      platform: plat,
      status: 'missing',
      title: plat.toUpperCase(),
    }))

  const selectableIds = liveAccounts
    .filter((acc) => SELECTABLE_STATUSES.has(acc.status))
    .map((acc) => acc.id)
  const selectedIds = selectableIds.filter((id) => Boolean(selectedMap[id]))

  let statusMessage = ''
  let statusTone = 'neutral'
  if (phase === 'dismissed') {
    statusMessage = t('actionCard.social.dismissed')
  } else if (phase === 'confirmed') {
    statusTone = 'success'
    statusMessage = formatText(t('actionCard.social.confirmed'), {
      n: Array.isArray(decision?.data?.selectedAccountIds) ? decision.data.selectedAccountIds.length : 0,
    })
  } else if (phase === 'auth-started' && authUrl) {
    statusTone = 'warning'
    statusMessage = (
      <div className="omx-sc-auth-row">
        <span>{formatText(t('actionCard.social.authStarted'), { platform: authPlatform || details.provider })}</span>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            if (typeof window !== 'undefined' && typeof window.open === 'function') {
              window.open(authUrl, '_blank', 'noopener,noreferrer')
            }
          }}
        >
          {t('actionCard.social.openAuth')}
        </Button>
      </div>
    )
  } else if (phase === 'needs-connect') {
    statusTone = 'warning'
    statusMessage = decision?.data?.errorMessage || t('actionCard.social.needsConnect')
  } else if (phase === 'ready') {
    statusTone = 'success'
    statusMessage = t('actionCard.social.ready')
  } else if (phase === 'failed') {
    statusTone = 'danger'
    statusMessage = decision?.data?.errorMessage || t('actionCard.social.failed')
  }

  const receiptContent = phase === 'confirmed' && Array.isArray(decision?.data?.selectedAccounts)
    ? (
        <ul className="omx-sc-receipt-list">
          {decision.data.selectedAccounts.map((acc) => {
            const avatarSrc = safeAvatarUrl(acc.avatar_url, acc.id)
            const showAvatar = Boolean(avatarSrc) && !brokenAvatars[acc.id]
            return (
              <li key={acc.id} className="omx-sc-receipt-row">
                <span className="omx-sc-receipt-lead">
                  {showAvatar ? (
                    <img
                      className="omx-sc-receipt-avatar"
                      src={avatarSrc}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onError={() => { setBrokenAvatars((prev) => ({ ...prev, [acc.id]: true })) }}
                    />
                  ) : (
                    <PlatformIconBadge platform={acc.platform} size="xs" />
                  )}
                  <span>{accountDisplayLabel(acc)}</span>
                </span>
                <Badge size="sm" variant="success">{t('actionCard.social.receiptSelected')}</Badge>
              </li>
            )
          })}
        </ul>
      )
    : undefined

  const callVerb = async (verb, payload) => {
    setBusy(true)
    setLocalError('')
    try {
      const result = await act(verb, payload)
      if (!result) {
        setLocalError(t('actionCard.social.errorTransport'))
        return
      }
      if (result.status === 'refused' || result.status === 'unconfirmed') {
        setLocalError(formatText(t('actionCard.social.errorRefused'), { reason: result.reason }))
        return
      }
      if (verb === 'connect' && result.status === 'settled' && result.decision?.phase === 'auth-started') {
        const nextUrl = result.decision?.data?.authUrl
        if (isSafeHttpsUrl(nextUrl) && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(nextUrl.trim(), '_blank', 'noopener,noreferrer')
        }
      }
    } catch (err) {
      console.debug?.('[omnimux:social-connect-card] action failed:', verb, err instanceof Error ? err.message : String(err))
      setLocalError(t('actionCard.social.errorTransport'))
    } finally {
      setBusy(false)
    }
  }

  const accountItems = liveAccounts.map((acc) => {
    const isReady = SELECTABLE_STATUSES.has(acc.status)
    const badgeVariant = acc.status === 'active'
      ? 'success'
      : acc.status === 'expiring'
        ? 'warning'
        : 'error'
    const badgeText = acc.status === 'active'
      ? t('actionCard.social.statusActive')
      : acc.status === 'expiring'
        ? t('actionCard.social.statusExpiring')
        : acc.status === 'expired'
          ? t('actionCard.social.statusExpired')
          : t('actionCard.social.statusError')
    const subtitle = acc.status === 'active'
      ? t('actionCard.social.hintActive')
      : acc.status === 'expiring'
        ? t('actionCard.social.hintExpiring')
        : t('actionCard.social.hintExpired')
    const avatarSrc = safeAvatarUrl(acc.avatar_url, acc.id)
    const showAvatar = Boolean(avatarSrc) && !brokenAvatars[acc.id]
    return {
      id: acc.id,
      title: accountDisplayLabel(acc),
      thumbnailShape: 'circle',
      thumbnail: showAvatar ? (
        <span className="omx-sc-avatar-frame">
          <img
            className="omx-sc-avatar-img"
            src={avatarSrc}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => { setBrokenAvatars((prev) => ({ ...prev, [acc.id]: true })) }}
          />
          <PlatformIconBadge platform={acc.platform} size="sm" />
        </span>
      ) : (
        <PlatformIconBadge platform={acc.platform} size="lg" muted={!isReady} />
      ),
      badge: <Badge size="sm" variant={badgeVariant}>{badgeText}</Badge>,
      subtitle,
      checked: isReady && Boolean(selectedMap[acc.id]),
      locked: !isReady,
      extra: !isReady
        ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => { void callVerb('connect', { platform: acc.platform }) }}
            >
              {t('actionCard.social.reconnectBtn')}
            </Button>
          )
        : undefined,
    }
  })

  const missingItems = missingEntries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    thumbnailShape: 'circle',
    thumbnail: <PlatformIconBadge platform={entry.platform} size="lg" muted />,
    badge: <Badge size="sm" variant="error">{t('actionCard.social.statusMissing')}</Badge>,
    subtitle: t('actionCard.social.hintMissing'),
    checked: false,
    locked: true,
    extra: (
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={() => { void callVerb('connect', { platform: entry.platform }) }}
      >
        {t('actionCard.social.connectBtn')}
      </Button>
    ),
  }))

  return (
    <ChecklistActionCardBody
      summary={summary}
      selectionCountLabel={formatText(t('actionCard.social.selectCount'), {
        ready: selectableIds.length,
        selected: selectedIds.length,
      })}
      selectAllLabel={t('actionCard.social.selectAll')}
      clearAllLabel={t('actionCard.social.clearAll')}
      items={[...accountItems, ...missingItems]}
      onToggle={(id, checked) => { setSelectedMap((prev) => ({ ...prev, [id]: checked })) }}
      onToggleAll={(nextAll) => {
        const next = {}
        for (const id of selectableIds) next[id] = nextAll
        setSelectedMap(next)
      }}
      receiptContent={receiptContent}
      statusMessage={statusMessage}
      statusTone={statusTone}
      errorMessage={localError}
      settled={settled}
      busy={busy}
      dismissLabel={t('actionCard.social.dismiss')}
      onDismiss={() => { void callVerb('dismiss') }}
      secondaryAction={{
        label: t('actionCard.social.recheck'),
        loading: busy,
        onClick: () => { void callVerb('recheck') },
      }}
      primaryLabel={formatText(t('actionCard.social.confirm'), { n: selectedIds.length })}
      primaryDisabled={selectedIds.length === 0}
      primaryLoading={busy}
      onPrimary={() => { void callVerb('confirm', { accountIds: selectedIds }) }}
    />
  )
}
