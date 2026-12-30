import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, ConfirmModal, DropdownSelect, EmptyState } from 'dsh-ui-kit'
import {
  ackRestoreTrashItem,
  emptyTrash,
  listTrash,
  purgeTrashItem,
  restoreTrashItem,
  trashPreviewUrl,
  updateTrashSettings,
} from './api.js'

const APP_MANIFESTS_STORAGE_KEY = 'omnimux_apps_manifests'
const TRASH_KINDS = [
  'all',
  'creation_page',
  'local_asset',
  'product',
  'inspiration',
  'project',
  'published_app',
]
const RETENTION_VALUES = [7, 14, 30, 90, 0]

function kindLabel(t, kind) {
  const key = `trash.kind.${kind}`
  const text = t(key)
  return text && text !== key ? text : kind
}

function retentionLabel(t, days) {
  const key = `trash.retention.${days}`
  const text = t(key)
  if (text && text !== key) return text
  return days === 0 ? '永不自动清理' : `${days} 天`
}

function formatDeletedAt(iso) {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatRemainingText(t, expiresAt) {
  if (!expiresAt) return t('trash.neverExpire') || '永不自动清理'
  const remainMs = Date.parse(expiresAt) - Date.now()
  if (!Number.isFinite(remainMs)) return ''
  if (remainMs <= 0) return t('trash.expiringSoon') || '即将清理'
  const hours = Math.ceil(remainMs / 3_600_000)
  if (hours < 24) {
    return (t('trash.remainingHours') || '约 {n} 小时后清理').replace('{n}', String(Math.max(1, hours)))
  }
  const days = Math.ceil(remainMs / 86_400_000)
  return (t('trash.remainingDays') || '{n} 天后清理').replace('{n}', String(days))
}

function applyPublishedAppRestore(clientAction) {
  const appId = clientAction?.appId
  const manifest = clientAction?.manifest
  if (!appId || !manifest || typeof manifest !== 'object') return false
  try {
    const storage = globalThis.localStorage
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return false
    const raw = storage.getItem(APP_MANIFESTS_STORAGE_KEY)
    let map = {}
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
      map = parsed
    }
    map[appId] = manifest
    storage.setItem(APP_MANIFESTS_STORAGE_KEY, JSON.stringify(map))
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('omnimux:apps-manifests-changed'))
      window.dispatchEvent(new Event('omnimux-app-tabs-changed'))
    }
    return true
  } catch {
    return false
  }
}

function TrashGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  )
}

function resolveItemThumb(item) {
  if (!item?.hasPreview) return ''
  if (typeof item.previewUrl === 'string' && item.previewUrl.startsWith('data:image/')) {
    return item.previewUrl
  }
  return trashPreviewUrl(item.id)
}

/**
 * Unified local Asset Trash view mounted under 资产库 / 本地 / 垃圾箱.
 * @param {{
 *   t: (key: string) => string,
 *   query?: string,
 *   onLocalAssetRestored?: () => void,
 * }} props
 */
export function TrashView(props) {
  const { t, query = '', onLocalAssetRestored } = props
  const [kindFilter, setKindFilter] = useState('all')
  const [items, setItems] = useState([])
  const [countsByKind, setCountsByKind] = useState({})
  const [total, setTotal] = useState(0)
  const [retentionDays, setRetentionDays] = useState(30)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [savingSettings, setSavingSettings] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pendingPurge, setPendingPurge] = useState(null)
  const [pendingEmpty, setPendingEmpty] = useState(false)
  const [brokenPreviewIds, setBrokenPreviewIds] = useState(() => new Set())
  const fetchSeqRef = useRef(0)

  const loadTrash = useCallback(async ({ silent = false } = {}) => {
    const seq = ++fetchSeqRef.current
    if (!silent) setLoading(true)
    try {
      const res = await listTrash({ kind: kindFilter, q: query })
      if (seq !== fetchSeqRef.current) return
      if (!res.ok) {
        setError(res.body?.message || res.body?.error || t('trash.loadFailed') || '加载垃圾箱失败，请重试')
        return
      }
      setError('')
      setItems(Array.isArray(res.body?.items) ? res.body.items : [])
      setCountsByKind(res.body?.countsByKind && typeof res.body.countsByKind === 'object' ? res.body.countsByKind : {})
      setTotal(Number(res.body?.total) || 0)
      const nextDays = res.body?.settings?.retentionDays
      if (typeof nextDays === 'number' && RETENTION_VALUES.includes(nextDays)) {
        setRetentionDays(nextDays)
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return
      setError(err instanceof Error ? err.message : (t('trash.loadFailed') || '加载垃圾箱失败，请重试'))
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false)
    }
  }, [kindFilter, query, t])

  useEffect(() => {
    void loadTrash()
  }, [loadTrash])

  useEffect(() => {
    const hubEvents = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    const unsub = hubEvents?.subscribe?.('*', (ev) => {
      if (ev?.type === 'omnimux:trash:changed') {
        void loadTrash({ silent: true })
      }
    })
    return () => {
      if (typeof unsub === 'function') unsub()
    }
  }, [loadTrash])

  const retentionOptions = useMemo(() => RETENTION_VALUES.map((days) => ({
    value: String(days),
    label: retentionLabel(t, days),
  })), [t])

  const handleRetentionChange = async (value) => {
    const nextDays = Number(value)
    if (!RETENTION_VALUES.includes(nextDays) || nextDays === retentionDays) return
    const prevDays = retentionDays
    setRetentionDays(nextDays)
    setSavingSettings(true)
    setNotice('')
    try {
      const res = await updateTrashSettings(nextDays)
      if (!res.ok) {
        setRetentionDays(prevDays)
        setError(res.body?.message || res.body?.error || t('trash.settingsFailed') || '保存清理周期失败，请重试')
        return
      }
      setError('')
      setNotice((t('trash.settingsSaved') || '自动清理周期已更新为{label}').replace('{label}', retentionLabel(t, nextDays)))
      await loadTrash({ silent: true })
    } catch (err) {
      setRetentionDays(prevDays)
      setError(err instanceof Error ? err.message : (t('trash.settingsFailed') || '保存清理周期失败，请重试'))
    } finally {
      setSavingSettings(false)
    }
  }

  const handleRestore = async (item) => {
    if (!item?.id || busyId) return
    setBusyId(item.id)
    setNotice('')
    try {
      const res = await restoreTrashItem(item.id)
      if (!res.ok) {
        setError(res.body?.message || res.body?.error || t('trash.restoreFailed') || '还原失败，请重试')
        return
      }
      if (res.body?.clientAction?.type === 'restore-published-app') {
        const applied = applyPublishedAppRestore(res.body.clientAction)
        if (!applied) {
          setError(t('trash.restoreAppStorageFailed') || '无法写入本地应用清单，请刷新后重试')
          return
        }
        if (res.body?.pendingAck) {
          const ackRes = await ackRestoreTrashItem(item.id)
          if (!ackRes.ok) {
            setError(ackRes.body?.message || ackRes.body?.error || t('trash.restoreFailed') || '还原失败，请重试')
            return
          }
        }
      }
      setError('')
      if (item.kind === 'local_asset') {
        onLocalAssetRestored?.()
      }
      setNotice((t('trash.restored') || '已还原「{title}」').replace('{title}', item.title))
      await loadTrash({ silent: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : (t('trash.restoreFailed') || '还原失败，请重试'))
    } finally {
      setBusyId('')
    }
  }

  const handleConfirmPurge = async () => {
    if (!pendingPurge || busyId) return
    const target = pendingPurge
    setPendingPurge(null)
    setBusyId(target.id)
    setNotice('')
    try {
      const res = await purgeTrashItem(target.id)
      if (!res.ok) {
        setError(res.body?.message || res.body?.error || t('trash.purgeFailed') || '彻底删除失败，请重试')
        return
      }
      setError('')
      setNotice((t('trash.purged') || '已彻底删除「{title}」').replace('{title}', target.title))
      await loadTrash({ silent: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : (t('trash.purgeFailed') || '彻底删除失败，请重试'))
    } finally {
      setBusyId('')
    }
  }

  const handleConfirmEmpty = async () => {
    if (busyId) return
    setPendingEmpty(false)
    setBusyId('__empty__')
    setNotice('')
    try {
      const res = await emptyTrash(kindFilter === 'all' ? undefined : kindFilter)
      if (!res.ok) {
        setError(res.body?.message || res.body?.error || t('trash.emptyFailed') || '清空垃圾箱失败，请重试')
        return
      }
      setError('')
      setNotice(t('trash.emptied') || '垃圾箱已清空')
      await loadTrash({ silent: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : (t('trash.emptyFailed') || '清空垃圾箱失败，请重试'))
    } finally {
      setBusyId('')
    }
  }

  const visibleCountForEmpty = kindFilter === 'all' ? total : (Number(countsByKind[kindFilter]) || 0)

  return (
    <div className="omnimux-trash-view" data-trash-view="true">
      <div className="omnimux-trash-toolbar">
        <div className="omnimux-trash-kinds" role="group" aria-label={t('trash.filterLabel') || '按来源筛选'}>
          {TRASH_KINDS.map((kind) => {
            const count = kind === 'all' ? total : (Number(countsByKind[kind]) || 0)
            const active = kindFilter === kind
            return (
              <Button
                key={kind}
                variant="ghost"
                size="sm"
                className="omnimux-trash-kind-chip"
                aria-pressed={active ? 'true' : 'false'}
                onClick={() => setKindFilter(kind)}
              >
                <span>{kindLabel(t, kind)}</span>
                <span className="omnimux-trash-kind-count">{count}</span>
              </Button>
            )
          })}
        </div>

        <div className="omnimux-trash-controls">
          <div className="omnimux-trash-retention">
            <span className="omnimux-trash-retention-label">{t('trash.retentionLabel') || '自动清理周期'}</span>
            <DropdownSelect
              aria-label={t('trash.retentionLabel') || '自动清理周期'}
              value={String(retentionDays)}
              options={retentionOptions}
              disabled={savingSettings}
              onChange={(val) => { void handleRetentionChange(val) }}
              align="end"
            />
          </div>
          <Button
            variant="danger"
            size="sm"
            disabled={visibleCountForEmpty === 0 || busyId !== ''}
            onClick={() => setPendingEmpty(true)}
          >
            {kindFilter === 'all'
              ? (t('trash.emptyButton') || '清空垃圾箱')
              : (t('trash.emptyKindButton') || '清空当前分类')}
          </Button>
        </div>
      </div>

      {error ? (
        <div className="omnimux-trash-banner omnimux-trash-banner--error" role="alert">
          <span>{error}</span>
          <Button variant="ghost" size="sm" onClick={() => { void loadTrash() }}>
            {t('trash.retry') || '重试'}
          </Button>
        </div>
      ) : null}

      {notice && !error ? (
        <div className="omnimux-trash-banner omnimux-trash-banner--info" role="status">
          <span>{notice}</span>
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="omnimux-trash-list" aria-busy="true">
          {Array.from({ length: 3 }, (_, idx) => (
            <div key={idx} className="omnimux-trash-row omnimux-trash-row--skeleton" aria-hidden="true">
              <div className="omnimux-trash-skeleton-thumb" />
              <div className="omnimux-trash-skeleton-lines">
                <div className="omnimux-trash-skeleton-line omnimux-trash-skeleton-line--title" />
                <div className="omnimux-trash-skeleton-line omnimux-trash-skeleton-line--meta" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="omnimux-trash-empty">
          <EmptyState
            icon={<TrashGlyph />}
            title={query.trim()
              ? (t('trash.emptySearchTitle') || '没有匹配的项目')
              : (t('trash.emptyTitle') || '垃圾箱是空的')}
            description={query.trim()
              ? (t('trash.emptySearchDesc') || '请尝试其他关键词或切换分类。')
              : (t('trash.emptyDesc') || '删除的创作页、本地资产、产品、灵感、项目和 AI 应用会暂存到这里。')}
          />
        </div>
      ) : (
        <div className="omnimux-trash-list" role="list">
          {items.map((item) => {
            const thumb = brokenPreviewIds.has(item.id) ? '' : resolveItemThumb(item)
            const rowBusy = busyId === item.id
            const deletedText = formatDeletedAt(item.deletedAt)
            const remainText = formatRemainingText(t, item.expiresAt)
            return (
              <div key={item.id} className="omnimux-trash-row" role="listitem" data-trash-id={item.id}>
                <div className="omnimux-trash-thumb">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={item.title}
                      onError={() => setBrokenPreviewIds((prev) => new Set(prev).add(item.id))}
                    />
                  ) : (
                    <TrashGlyph />
                  )}
                </div>

                <div className="omnimux-trash-meta">
                  <div className="omnimux-trash-title-line">
                    <span className="omnimux-trash-title" title={item.title}>{item.title}</span>
                    <span className="omnimux-trash-badge">{kindLabel(t, item.kind)}</span>
                  </div>
                  <div className="omnimux-trash-sub-line">
                    {item.subtitle ? <span className="omnimux-trash-subtitle" title={item.subtitle}>{item.subtitle}</span> : null}
                    {deletedText ? <span className="omnimux-trash-time">{t('trash.deletedAtPrefix') || '删除于'} {deletedText}</span> : null}
                    {remainText ? <span className="omnimux-trash-countdown">{remainText}</span> : null}
                  </div>
                </div>

                <div className="omnimux-trash-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyId !== ''}
                    onClick={() => { void handleRestore(item) }}
                  >
                    {rowBusy ? (t('trash.working') || '处理中…') : (t('trash.restore') || '还原')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="omnimux-trash-purge-btn"
                    disabled={busyId !== ''}
                    onClick={() => setPendingPurge(item)}
                  >
                    {t('trash.purge') || '彻底删除'}
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {pendingPurge ? (
        <ConfirmModal
          open
          onClose={() => setPendingPurge(null)}
          title={t('trash.purgeConfirmTitle') || '彻底删除'}
          message={(t('trash.purgeConfirmMessage') || '确定彻底删除「{title}」？删除后无法再从垃圾箱还原。').replace('{title}', pendingPurge.title)}
          confirmLabel={t('trash.purge') || '彻底删除'}
          cancelLabel={t('trash.cancel') || '取消'}
          confirmVariant="danger"
          onConfirm={() => { void handleConfirmPurge() }}
        />
      ) : null}

      {pendingEmpty ? (
        <ConfirmModal
          open
          onClose={() => setPendingEmpty(false)}
          title={kindFilter === 'all'
            ? (t('trash.emptyConfirmTitle') || '清空垃圾箱')
            : (t('trash.emptyKindConfirmTitle') || '清空当前分类')}
          message={(t('trash.emptyConfirmMessage') || '确定彻底删除这 {n} 项内容？删除后无法再从垃圾箱还原。').replace('{n}', String(visibleCountForEmpty))}
          confirmLabel={t('trash.emptyConfirmAction') || '彻底删除'}
          cancelLabel={t('trash.cancel') || '取消'}
          confirmVariant="danger"
          onConfirm={() => { void handleConfirmEmpty() }}
        />
      ) : null}
    </div>
  )
}
