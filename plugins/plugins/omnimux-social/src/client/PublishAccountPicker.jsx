import { useEffect, useState } from 'react'
import { Button, IconCheckOutline16 } from 'dsh-ui-kit'
import { PlatformGlyph, resolvePlatformBadgeGlyphSize, resolvePlatformBadgeStyle, resolvePlatformInfo } from './platforms.js'

function isValidAvatarSrc(raw) {
  const val = typeof raw === 'string' ? raw.trim() : ''
  if (!val || val.length > 204800) return false
  return /^https?:\/\//i.test(val) || /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(val)
}

function cleanNameCandidate(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text || text === '@') return ''
  return text
}

/**
 * Resolves the human-readable account label, preferring nickname/displayName,
 * falling back to handle, and returning the localized unnamed label when empty.
 */
export function resolveAccountDisplayName(acc, t) {
  const displayName = cleanNameCandidate(acc?.displayName)
  if (displayName) return displayName
  const handle = cleanNameCandidate(acc?.handle)
  if (handle) return handle
  return t('accountUnnamed')
}

/**
 * Maps stored loginState onto uniform dot tone + localized status label.
 */
export function resolveAccountLoginStatus(loginState, t) {
  switch (loginState) {
    case 'logged_in':
      return { tone: 'success', label: t('loginLoggedIn') }
    case 'needs_login':
      return { tone: 'warn', label: t('loginNeedsLogin') }
    case 'expired':
      return { tone: 'error', label: t('loginExpired') }
    case 'suspended':
      return { tone: 'error', label: t('loginSuspended') }
    default:
      return { tone: 'neutral', label: t('loginUnknown') }
  }
}

export function resolveAccountHealth(account, t) {
  if (!account) return { disabled: false, tone: 'neutral', label: t('loginUnknown'), quickAction: null }
  if (account.status === 'archived') {
    return { disabled: true, tone: 'neutral', label: t('statusArchived'), quickAction: null }
  }
  if (account.status === 'paused') {
    return { disabled: true, tone: 'neutral', label: t('statusPaused'), quickAction: 'resume' }
  }
  if (account.loginState === 'expired') {
    return { disabled: false, tone: 'error', label: t('loginExpired'), quickAction: 'login' }
  }
  if (account.loginState === 'suspended') {
    return { disabled: false, tone: 'error', label: t('loginSuspended'), quickAction: 'login' }
  }
  if (account.loginState === 'needs_login') {
    return {
      disabled: false,
      tone: 'warn',
      label: t('loginNeedsLogin'),
      quickAction: 'login',
    }
  }
  const base = resolveAccountLoginStatus(account.loginState, t)
  return { ...base, disabled: false, quickAction: null }
}

function UserSilhouetteGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="5.4" r="2.6" />
      <path d="M3.2 13.4c.8-2.3 2.6-3.4 4.8-3.4s4 1.1 4.8 3.4" />
    </svg>
  )
}

function resolveAvatarInitial(acc, label) {
  const hasNamedSource = Boolean(cleanNameCandidate(acc?.displayName) || cleanNameCandidate(acc?.handle))
  if (!hasNamedSource) return ''
  const stripped = String(label || '').replace(/^@+/, '').trim()
  if (!stripped) return ''
  const first = Array.from(stripped)[0] || ''
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first
}

/**
 * Renders the circular 38x38 account avatar (or monogram/silhouette fallback)
 * with a bottom-right circular platform icon badge.
 */
export function PublishAccountAvatar({ account, label }) {
  const rawAvatar = typeof account?.avatarUrl === 'string' ? account.avatarUrl.trim() : ''
  const avatarSrc = isValidAvatarSrc(rawAvatar) ? rawAvatar : ''
  const [imgError, setImgError] = useState(false)

  useEffect(() => {
    setImgError(false)
  }, [avatarSrc])

  const plat = resolvePlatformInfo(account?.platform)
  const initial = resolveAvatarInitial(account, label)
  const { badgeId, surface, spec, style: badgeStyle } = resolvePlatformBadgeStyle(account?.platform)
  const badgeGlyphSize = resolvePlatformBadgeGlyphSize(spec, 16, 'circle')

  return (
    <span className="omnimux-social-account-avatar-wrap">
      <span className="omnimux-social-account-avatar">
        {avatarSrc && !imgError ? (
          <img
            className="omnimux-social-account-avatar-img"
            src={avatarSrc}
            alt={label}
            loading="lazy"
            onError={() => setImgError(true)}
          />
        ) : (
          <span className="omnimux-social-account-avatar-fallback" aria-hidden="true">
            {initial || <UserSilhouetteGlyph />}
          </span>
        )}
      </span>
      <span
        className="omnimux-social-account-plat-badge"
        style={badgeStyle}
        data-platform-badge={badgeId}
        data-platform-surface={surface}
        title={plat.label}
        aria-hidden="true"
      >
        <PlatformGlyph platform={badgeId} size={badgeGlyphSize} variant="badge" />
      </span>
    </span>
  )
}

/**
 * Streamlined selectable account grid for the publish composer:
 * checkbox, avatar + platform badge, display name, and login status.
 */
export function PublishAccountPicker({ accounts = [], selectedAccountIds = [], onToggleAccount, onQuickAction, t }) {
  return (
    <div className="omnimux-social-pub-account-grid">
      {accounts.map((acc) => {
        const checked = selectedAccountIds.includes(acc.id)
        const displayLabel = resolveAccountDisplayName(acc, t)
        const statusMeta = resolveAccountHealth(acc, t)
        return (
          <div
            key={acc.id}
            className="omnimux-social-account-check"
            data-selected={checked ? 'true' : 'false'}
            data-disabled={statusMeta.disabled ? 'true' : undefined}
            data-account-id={acc.id}
          >
            <label className="omnimux-social-account-check-main">
              <input
                type="checkbox"
                className="omnimux-social-account-input"
                checked={checked}
                disabled={statusMeta.disabled}
                aria-label={displayLabel}
                onChange={() => {
                  if (!statusMeta.disabled) onToggleAccount?.(acc.id)
                }}
              />
              <span className="omnimux-social-account-check-box" aria-hidden="true">
                {checked ? <IconCheckOutline16 size={11} /> : null}
              </span>
              <PublishAccountAvatar account={acc} label={displayLabel} />
              <span className="omnimux-social-account-info">
                <span className="omnimux-social-account-name" title={displayLabel}>
                  {displayLabel}
                </span>
                <span
                  className="omnimux-social-status-dot omnimux-social-account-status"
                  data-tone={statusMeta.tone}
                >
                  <span className="omnimux-social-dot" aria-hidden="true" />
                  <span>{statusMeta.label}</span>
                  {acc.runtimeKind === 'device' && (
                    <span className="omnimux-social-muted-tag">{t('devicePublishMobileTag')}</span>
                  )}
                </span>
              </span>
            </label>
            {statusMeta.quickAction && typeof onQuickAction === 'function' && (
              <Button
                variant="outline"
                size="xs"
                staticScale
                className="omnimux-social-account-quick-btn"
                data-account-quick-action={statusMeta.quickAction}
                onClick={(e) => {
                  e.stopPropagation()
                  onQuickAction(acc, statusMeta.quickAction)
                }}
              >
                {t(statusMeta.quickAction === 'resume' ? 'pubAccountActionResume' : 'pubAccountActionLogin')}
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}
