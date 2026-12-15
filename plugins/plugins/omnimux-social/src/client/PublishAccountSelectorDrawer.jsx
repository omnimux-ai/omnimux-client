import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Drawer, EmptyState, IconCheckOutline16, SearchField } from 'dsh-ui-kit'
import { PlatformGlyph, resolvePlatformBadgeGlyphSize, resolvePlatformBadgeStyle, SOCIAL_PLATFORMS } from './platforms.js'
import { PublishAccountPicker, resolveAccountDisplayName, resolveAccountHealth } from './PublishAccountPicker.jsx'

function AllPlatformsGlyph({ size = 13 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="4.2" rx="1" />
      <rect x="2" y="9.3" width="12" height="4.2" rx="1" />
    </svg>
  )
}

function IndeterminateDashGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M2 5h6" />
    </svg>
  )
}

/**
 * Right slide-over multi-platform account selector drawer shown before entering
 * or when expanding the left-right publish workspace.
 */
export function PublishAccountSelectorDrawer({
  open,
  active = true,
  accounts = [],
  initialSelectedIds = [],
  onClose,
  onConfirm,
  onOpenAccounts,
  onQuickAction,
  t,
}) {
  const prevOpenRef = useRef(false)
  const selectAllInputRef = useRef(null)

  const activeAccounts = useMemo(
    () => accounts.filter((acc) => acc.status !== 'archived'),
    [accounts],
  )

  const [draftSelectedIds, setDraftSelectedIds] = useState(() => {
    const valid = new Set(activeAccounts.map((a) => a.id))
    return initialSelectedIds.filter((id) => valid.has(id))
  })
  const [activePlatform, setActivePlatform] = useState('all')
  const [platformQuery, setPlatformQuery] = useState('')
  const [accountQuery, setAccountQuery] = useState('')

  useEffect(() => {
    if (!active && open) {
      onClose?.()
    }
  }, [active, open, onClose])

  useEffect(() => {
    const effectiveOpen = Boolean(open && active)
    if (effectiveOpen && !prevOpenRef.current) {
      const valid = new Set(activeAccounts.map((a) => a.id))
      setDraftSelectedIds(initialSelectedIds.filter((id) => valid.has(id)))
      setActivePlatform('all')
      setPlatformQuery('')
      setAccountQuery('')
    }
    prevOpenRef.current = effectiveOpen
  }, [open, active, initialSelectedIds, activeAccounts])

  const platformCounts = useMemo(() => {
    const map = new Map()
    for (const acc of activeAccounts) {
      map.set(acc.platform, (map.get(acc.platform) || 0) + 1)
    }
    return map
  }, [activeAccounts])

  const visiblePlatforms = useMemo(() => {
    const q = platformQuery.trim().toLowerCase()
    const withAccounts = SOCIAL_PLATFORMS.filter((p) => (platformCounts.get(p.id) || 0) > 0)
    const withoutAccounts = SOCIAL_PLATFORMS.filter((p) => (platformCounts.get(p.id) || 0) === 0)
    return [...withAccounts, ...withoutAccounts].filter(
      (p) => !q || p.label.toLowerCase().includes(q) || p.id.toLowerCase().includes(q),
    )
  }, [platformCounts, platformQuery])

  const filteredAccounts = useMemo(() => {
    const q = accountQuery.trim().toLowerCase()
    return activeAccounts.filter((acc) => {
      if (activePlatform !== 'all' && acc.platform !== activePlatform) return false
      if (!q) return true
      const name = resolveAccountDisplayName(acc, t).toLowerCase()
      const handle = String(acc.handle || '').toLowerCase()
      const notes = String(acc.notes || '').toLowerCase()
      return name.includes(q) || handle.includes(q) || notes.includes(q)
    })
  }, [activeAccounts, activePlatform, accountQuery, t])

  const selectableFiltered = useMemo(
    () => filteredAccounts.filter((acc) => !resolveAccountHealth(acc, t).disabled),
    [filteredAccounts, t],
  )
  const selectedSet = useMemo(() => new Set(draftSelectedIds), [draftSelectedIds])
  const allVisibleChecked = selectableFiltered.length > 0 && selectableFiltered.every((acc) => selectedSet.has(acc.id))
  const someVisibleChecked = selectableFiltered.some((acc) => selectedSet.has(acc.id))
  const partialVisibleChecked = someVisibleChecked && !allVisibleChecked

  useEffect(() => {
    if (selectAllInputRef.current) {
      selectAllInputRef.current.indeterminate = partialVisibleChecked
    }
  }, [partialVisibleChecked])

  const toggleDraftAccount = (id) => {
    setDraftSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const toggleSelectAllVisible = () => {
    if (selectableFiltered.length === 0) return
    const next = new Set(draftSelectedIds)
    if (allVisibleChecked) {
      for (const acc of selectableFiltered) next.delete(acc.id)
    } else {
      for (const acc of selectableFiltered) next.add(acc.id)
    }
    setDraftSelectedIds([...next])
  }

  return (
    <Drawer
      open={Boolean(open && active)}
      onClose={onClose}
      title={t('pubDrawerTitle')}
      placement="right"
      width="min(740px, calc(100vw - 32px))"
      className="omnimux-social-acc-drawer"
      footer={
        <div className="omnimux-social-acc-drawer-footer">
          <span className="omnimux-social-char-count">
            {t('pubDrawerSelectedCount').replace('{n}', String(draftSelectedIds.length))}
          </span>
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              data-drawer-confirm-accounts="true"
              disabled={draftSelectedIds.length === 0}
              onClick={() => onConfirm?.(draftSelectedIds)}
            >
              {t('pubDrawerConfirm')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="omnimux-social-acc-drawer-split" data-account-drawer="true">
        <aside className="omnimux-social-acc-drawer-plat-col" aria-label={t('fieldPlatform')}>
          <SearchField
            value={platformQuery}
            onValueChange={setPlatformQuery}
            placeholder={t('pubDrawerSearchPlatforms')}
            aria-label={t('pubDrawerSearchPlatforms')}
            className="omnimux-social-search-full"
          />
          <div className="omnimux-social-acc-drawer-plat-list">
            <Button
              variant="ghost"
              size="sm"
              staticScale
              className="omnimux-social-acc-drawer-plat-btn"
              data-drawer-platform="all"
              data-active={activePlatform === 'all' ? 'true' : 'false'}
              onClick={() => setActivePlatform('all')}
            >
              <span className="omnimux-social-acc-drawer-plat-main">
                <span className="omnimux-social-acc-drawer-plat-icon" data-platform-badge="all" aria-hidden="true">
                  <AllPlatformsGlyph size={13} />
                </span>
                <span>{t('pubDrawerAllPlatforms')}</span>
              </span>
              {activeAccounts.length > 0 && (
                <span className="omnimux-social-char-count">{activeAccounts.length}</span>
              )}
            </Button>

            {visiblePlatforms.length === 0 && platformQuery.trim() ? (
              <EmptyState
                compact
                title={t('pubDrawerEmptyTitle')}
                action={
                  <Button variant="outline" size="xs" onClick={() => setPlatformQuery('')}>
                    {t('pubDrawerClearFilter')}
                  </Button>
                }
              />
            ) : (
              visiblePlatforms.map((plat) => {
                const count = platformCounts.get(plat.id) || 0
                const activePlat = activePlatform === plat.id
                const { badgeId, surface, spec, style: iconStyle } = resolvePlatformBadgeStyle(plat.id)
                const glyphSize = resolvePlatformBadgeGlyphSize(spec, 24, 'circle')
                return (
                  <Button
                    key={plat.id}
                    variant="ghost"
                    size="sm"
                    staticScale
                    className="omnimux-social-acc-drawer-plat-btn"
                    data-drawer-platform={plat.id}
                    data-active={activePlat ? 'true' : 'false'}
                    onClick={() => setActivePlatform(plat.id)}
                  >
                    <span className="omnimux-social-acc-drawer-plat-main">
                      <span
                        className="omnimux-social-acc-drawer-plat-icon"
                        data-platform-badge={badgeId}
                        data-platform-surface={surface}
                        style={iconStyle}
                        aria-hidden="true"
                      >
                        <PlatformGlyph platform={badgeId} size={glyphSize} variant="badge" />
                      </span>
                      <span className="omnimux-social-acc-drawer-plat-label">{plat.label}</span>
                    </span>
                    {count > 0 && (
                      <span className="omnimux-social-char-count">{count}</span>
                    )}
                  </Button>
                )
              })
            )}
          </div>
        </aside>

        <section className="omnimux-social-acc-drawer-right" aria-label={t('pubRailTitle')}>
          <div className="omnimux-social-acc-drawer-toolbar">
            <div className="omnimux-social-row">
              <label
                className="omnimux-social-drawer-select-all"
                data-checked={allVisibleChecked ? 'true' : partialVisibleChecked ? 'mixed' : 'false'}
              >
                <input
                  ref={selectAllInputRef}
                  type="checkbox"
                  className="omnimux-social-account-input"
                  checked={allVisibleChecked}
                  disabled={filteredAccounts.length === 0}
                  onChange={toggleSelectAllVisible}
                />
                <span className="omnimux-social-account-check-box" aria-hidden="true">
                  {allVisibleChecked ? <IconCheckOutline16 size={11} /> : partialVisibleChecked ? <IndeterminateDashGlyph /> : null}
                </span>
                <span>{t('pubSelectAllAccounts')}</span>
              </label>
              {draftSelectedIds.length > 0 && (
                <Button variant="ghost" size="xs" onClick={() => setDraftSelectedIds([])}>
                  {t('pubClearAccounts')}
                </Button>
              )}
            </div>
            <SearchField
              value={accountQuery}
              onValueChange={setAccountQuery}
              placeholder={t('pubDrawerSearchAccounts')}
              aria-label={t('pubDrawerSearchAccounts')}
              className="omnimux-social-acc-drawer-search"
            />
          </div>

          <div className="omnimux-social-acc-drawer-scroll">
            {filteredAccounts.length === 0 ? (
              <EmptyState
                compact
                title={activeAccounts.length === 0 ? t('pubNoPlatformAccounts') : t('pubDrawerEmptyTitle')}
                action={
                  activeAccounts.length === 0 && typeof onOpenAccounts === 'function' ? (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        onClose?.()
                        onOpenAccounts()
                      }}
                    >
                      {t('pubGoAccounts')}
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setActivePlatform('all')
                        setAccountQuery('')
                      }}
                    >
                      {t('pubDrawerClearFilter')}
                    </Button>
                  )
                }
              />
            ) : (
              <PublishAccountPicker
                accounts={filteredAccounts}
                selectedAccountIds={draftSelectedIds}
                onToggleAccount={toggleDraftAccount}
                onQuickAction={onQuickAction}
                t={t}
              />
            )}
          </div>
        </section>
      </div>
    </Drawer>
  )
}
